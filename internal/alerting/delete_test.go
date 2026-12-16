package alerting

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestDeleteOneAlertPostgres(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`
		CREATE TEMP TABLE alerts (id int PRIMARY KEY, rule_id int, device_id int, status text);
		CREATE TEMP TABLE alert_notification_outbox (alert_id int REFERENCES alerts(id) ON DELETE CASCADE, status text);
		INSERT INTO alerts VALUES (1,5,8,'resolved'),(2,5,8,'acknowledged'),(3,5,9,'active'),(4,NULL,9,'resolved');
		INSERT INTO alert_notification_outbox VALUES (1,'sent'),(1,'sent'),(2,'failed'),(3,'sending');
	`)
	if err != nil {
		t.Fatal(err)
	}
	key, other := stateKey(5, 8), stateKey(5, 9)
	now := time.Now()
	m := &Manager{db: db, states: map[string]*AlertState{key: {Notified: true}, other: {Notified: true}}, lastNotified: map[string]time.Time{key: now, other: now}}
	ctx := context.Background()
	check := func(alerts, deliveries int) {
		t.Helper()
		var a, d int
		if err := db.QueryRow("SELECT (SELECT count(*) FROM alerts),(SELECT count(*) FROM alert_notification_outbox)").Scan(&a, &d); err != nil || a != alerts || d != deliveries {
			t.Fatalf("alerts=%d deliveries=%d: %v", a, d, err)
		}
	}
	if err := m.DeleteAlert(ctx, 3); !errors.Is(err, ErrDeliveryInProgress) {
		t.Fatalf("deleted during send: %v", err)
	}
	check(4, 4)
	if summary, err := m.Summary(ctx); err != nil || summary.Open != 2 || summary.ByRule[5] != 2 {
		t.Fatalf("wrong open counts: %+v %v", summary, err)
	}
	if err := m.DeleteAlert(ctx, 1); err != nil {
		t.Fatal(err)
	}
	check(3, 2)
	if m.states[key] == nil {
		t.Fatal("deleting history cleared the newer alert")
	}
	if err := m.DeleteAlert(ctx, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing alert: %v", err)
	}
	if err := m.DeleteAlert(ctx, 2); err != nil {
		t.Fatal(err)
	}
	check(2, 1)
	if summary, err := m.Summary(ctx); err != nil || summary.Open != 1 || summary.ByRule[5] != 1 {
		t.Fatalf("stale count after deletion: %+v %v", summary, err)
	}
	if m.states[key] != nil || m.states[other] == nil || !m.lastNotified[key].Equal(now) {
		t.Fatal("lost cooldown or changed unrelated state")
	}
	if err := m.DeleteAlert(ctx, 4); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE alert_notification_outbox SET status='sent'"); err != nil {
		t.Fatal(err)
	}
	if err := m.DeleteAlert(ctx, 3); err != nil {
		t.Fatal(err)
	}
	if m.states[other] != nil {
		t.Fatal("active state left behind after deletion")
	}
	check(0, 0)
	if summary, err := m.Summary(ctx); err != nil || summary.Open != 0 || summary.ByRule == nil || len(summary.ByRule) != 0 {
		t.Fatalf("expected empty summary: %+v %v", summary, err)
	}
}
