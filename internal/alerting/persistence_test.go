package alerting

import (
	"context"
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestPendingAndRepeatedAlertsNeedNoDatabase(t *testing.T) {
	// A nil DB makes an unexpected database call fail immediately.
	m := &Manager{states: make(map[string]*AlertState)}
	now := time.Now()
	rule := Rule{ID: 7, DurationSeconds: 60}
	ds := &stats.DeviceStats{DeviceID: 3}
	key := stateKey(7, 3)
	m.handleTriggered(rule, ds, 1, now)
	m.handleTriggered(rule, ds, 2, now.Add(time.Second))
	if s := m.states[key]; s == nil || s.Notified || !s.FirstTriggeredAt.Equal(now) {
		t.Fatal("lost pending timer")
	}
	m.handleResolved(context.Background(), key, rule, 3, "cleared before duration")
	if len(m.states) != 0 {
		t.Fatal("pending state remained after condition cleared")
	}
	m.states[key] = &AlertState{RuleID: 7, DeviceID: 3, Notified: true}
	m.handleTriggered(rule, ds, 3, now.Add(time.Hour))
	if m.discardPending(key) {
		t.Fatal("missing data cleared an open alert")
	}
}

func TestAlertLifecyclePostgres(t *testing.T) {
	db := testdb.Open(t)
	// No alert_states table. No delivery workers are started in this test.
	if _, err := db.Exec(`
		CREATE TEMP TABLE settings (key text, value text);
		CREATE TEMP TABLE devices (
		  id int,role text,parent_id int,managed bool,alertable bool,alert_silenced_until timestamptz,
		  created_at timestamp,last_seen timestamp,site_id int,ip_address inet,mac text,hostname text
		);
		CREATE TEMP TABLE alert_rules (
		  id int,name text,enabled bool,scope text,scope_id int,target_role text,require_alertable bool,
		  metric text,operator text,threshold numeric,duration_seconds int,severity text,
		  notify_channels text[],notify_emails text[],webhook_url text,notify_recovery bool,
		  cooldown_seconds int,updated_at timestamptz
		);
		CREATE TEMP TABLE alerts (
		  id serial,rule_id int,device_id int,metric text,value numeric,threshold numeric,message text,
		  severity text,status text default 'active',triggered_at timestamptz default now(),
		  acknowledged_at timestamptz,acknowledged_by int,resolved_at timestamptz,notified_at timestamptz,
		  notify_error text,recovery_notified_at timestamptz,recovery_notify_error text
		);
		CREATE TEMP TABLE alert_notification_outbox (
		  id serial,alert_id int,channel text,event text,payload jsonb,status text default 'pending',
		  attempts int default 0,next_attempt_at timestamptz,last_error text,updated_at timestamptz,
		  unique(alert_id,channel,event)
		);
		INSERT INTO devices VALUES (1,'ap',NULL,true,true,NULL,now()-interval '30 days',
		  now()-interval '20 minutes',1,'192.0.2.1','02:00:00:00:00:01','Test AP');
		INSERT INTO alert_rules VALUES (1,'Test outage',true,'all',NULL,'ap',true,
		   'offline_duration','gt',60,120,'warning','{zabbix}','{}',NULL,true,600,now()-interval '1 day');
	`); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	store := stats.NewStore()
	const mac = "02:00:00:00:00:01"
	const ip = "192.0.2.1"
	store.BindIdentityByMAC(mac, ip, 1, 1)
	store.SetStatusByMAC(mac, ip, stats.StatusOffline, "timeout", "", false)
	start := func() *Manager {
		t.Helper()
		m, err := NewManager(db, store, nil)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	m := start()
	key := stateKey(1, 1)
	m.Evaluate(ctx)
	timer := m.states[key]
	if timer == nil || timer.Notified {
		t.Fatal("missing pending timer")
	}
	if err := m.Reload(); err != nil || m.states[key] != timer {
		t.Fatalf("configuration reload lost pending state: %v", err)
	}
	m = start()
	if m.states[key] != nil {
		t.Fatal("pending timer survived restart")
	}
	m.Evaluate(ctx)
	if m.states[key] == nil {
		t.Fatal("pending condition not rediscovered")
	}
	m.states[key].FirstTriggeredAt = time.Now().Add(-3 * time.Minute)
	m.Evaluate(ctx)
	assertRows := func(status string, deliveries int) string {
		t.Helper()
		var count, out int
		var got, version string
		if err := db.QueryRow(`SELECT status, xmin::text, (SELECT count(*) FROM alerts),
			(SELECT count(*) FROM alert_notification_outbox) FROM alerts WHERE id=1`).Scan(&got, &version, &count, &out); err != nil {
			t.Fatal(err)
		}
		if count != 1 || got != status || out != deliveries {
			t.Fatalf("occurrences=%d status=%s deliveries=%d", count, got, out)
		}
		return version
	}
	v := assertRows("active", 1)
	m = start()
	m.Evaluate(ctx)
	if v != assertRows("active", 1) {
		t.Fatal("unchanged condition rewrote alert")
	}
	if err := m.AcknowledgeAlert(1, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE alert_notification_outbox SET status='sent'"); err != nil {
		t.Fatal(err)
	}
	v = assertRows("acknowledged", 1)
	store.SetStatusByMAC(mac, ip, stats.StatusUnknown, "waiting", "", false)
	m = start()
	m.Evaluate(ctx)
	store.SetStatusByMAC(mac, ip, stats.StatusOffline, "timeout", "", false)
	m.Evaluate(ctx)
	if v != assertRows("acknowledged", 1) {
		t.Fatal("restart or unknown status altered an acknowledged occurrence")
	}
	store.SetStatusByMAC(mac, ip, stats.StatusOnline, "", "", true)
	m.Evaluate(ctx)
	assertRows("resolved", 2)
	m = start()
	if m.states[key] != nil || m.lastNotified[key].IsZero() {
		t.Fatal("recovery or cooldown lost across restart")
	}
}
