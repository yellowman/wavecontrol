package poller

import (
	"net"
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestStationInventoryChanges(t *testing.T) {
	old := stationFields{ip: "192.0.2.12", hostname: "Unit", model: "AF60", flavor: "GMP", platform: "wave", firmware: "v1", ssid: "Test"}
	for _, same := range []stationFields{{}, old, {ip: old.ip}, {model: old.model, ssid: old.ssid}} {
		if old.changed(same) || old.changedNetwork(same) {
			t.Fatalf("unchanged or partial peer must keep inventory: %+v", same)
		}
	}
	for _, changed := range []stationFields{{ip: "192.0.2.21"}, {hostname: "New"}, {model: "Wave"}, {platform: "ltu"}, {flavor: "MGMP"}, {firmware: "v2"}, {ssid: "New"}} {
		if !old.changed(changed) || old.changedNetwork(changed) != (changed.ssid != "") {
			t.Fatalf("lost inventory change: %+v", changed)
		}
	}
	if (stationFields{}).changedNetwork(old) {
		t.Fatal("learning the first SSID is not a move")
	}
}

func TestStationInventoryWritesPostgres(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`
		CREATE TEMP TABLE devices (
			id SERIAL PRIMARY KEY, mac varchar(17) UNIQUE, ip_address inet NOT NULL,
			hostname varchar(128), model varchar(32), platform varchar(16), flavor varchar(16), firmware varchar(128),
			role varchar(8), managed boolean DEFAULT false, alertable boolean,
			parent_id integer, parent_mac varchar(17), ssid varchar(64), site_id integer, last_seen timestamp
		);
		INSERT INTO devices (mac, ip_address, role, ssid, site_id, platform)
		VALUES ('02:00:00:00:00:01', '192.0.2.1', 'ap', 'First', 7, 'wave');
	`)
	if err != nil {
		t.Fatal(err)
	}
	p := &Poller{db: db, store: stats.NewStore()}
	const ap = "02:00:00:00:00:01"
	peers := []*stats.PeerStats{
		{MAC: "02:00:00:00:00:02", IP: "192.0.2.3", Hostname: "First", Model: "AF60", FirmwareFull: "GMP.v1", Firmware: "v1"},
		{MAC: "02:00:00:00:00:03", IP: "192.0.2.3", Hostname: "Second", Model: "Wave", FirmwareFull: "GMP.v1", Firmware: "v1"},
	}
	poll := func() {
		ips := p.store.UpdatePeers(ap, "192.0.2.1", peers)
		p.updateSTAsInDB(1, peers, ips)
	}
	version := func(mac string) string {
		t.Helper()
		var result string
		if err := db.QueryRow("SELECT xmin::text FROM devices WHERE mac=$1", mac).Scan(&result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	poll()
	first, second := version(peers[0].MAC), version(peers[1].MAC)
	if _, err := db.Exec("UPDATE devices SET ssid='' WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		poll()
	}
	if version(peers[0].MAC) != first || version(peers[1].MAC) != second {
		t.Fatal("shared IP and omitted AP SSID rewrote station inventory")
	}
	peers[0].IP = "192.0.2.8"
	peers[0].Hostname = "Updated"
	poll()
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM devices WHERE hostname='Updated' AND ip_address='192.0.2.8'
		AND site_id=7 AND ssid='First' AND platform='wave' AND flavor='GMP'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("lost real change or cleared the site (%d): %v", n, err)
	}
	if version(peers[1].MAC) != second {
		t.Fatal("rewrote the other station")
	}
	if _, err := db.Exec("UPDATE devices SET ssid='Second' WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	poll()
	if err := db.QueryRow("SELECT count(*) FROM devices WHERE site_id IS NULL AND ssid='Second'").Scan(&n); err != nil || n != 2 {
		t.Fatalf("real network move must clear old sites (%d): %v", n, err)
	}
	poll() // inherit the new parent site
	first = version(peers[0].MAC)
	poll()
	p.syncLastSeenToDB()
	if first != version(peers[0].MAC) {
		t.Fatal("recently seen station was checkpointed again")
	}
	if _, err := db.Exec("UPDATE devices SET last_seen=NOW()-INTERVAL '2 hours' WHERE role='sta'"); err != nil {
		t.Fatal(err)
	}
	p.syncLastSeenToDB()
	var seen time.Time
	if err := db.QueryRow("SELECT last_seen::timestamptz FROM devices WHERE mac=$1", peers[0].MAC).Scan(&seen); err != nil || time.Since(seen).Abs() > time.Minute {
		t.Fatalf("missing hourly last-seen checkpoint: %v", err)
	}
	first = version(peers[0].MAC)
	p.syncLastSeenToDB()
	if first != version(peers[0].MAC) {
		t.Fatal("checkpoint without new data rewrote a row")
	}
}

func TestMissingMACNeedsUniqueManagementIPPostgres(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`CREATE TEMP TABLE devices (mac text, ip_address inet, role text);
		INSERT INTO devices VALUES
		('02:00:00:00:00:01','192.0.2.1','ap'),
		('02:00:00:00:00:02','192.0.2.2','sta'),
		('02:00:00:00:00:03','192.0.2.2','sta'),
		('02:00:00:00:00:04','192.0.2.4','sta'),
		('02:00:00:00:00:05','192.0.2.205','sta')`)
	if err != nil {
		t.Fatal(err)
	}
	_, prefix, err := net.ParseCIDR("192.0.2.0/25")
	if err != nil {
		t.Fatal(err)
	}
	p := &Poller{db: db, mgmtPrefixes: []*net.IPNet{prefix}}
	peers := []*stats.PeerStats{nil, {IP: "192.0.2.1"}, {IP: "192.0.2.2"}, {IP: "192.0.2.4"}, {IP: "192.0.2.205"}, {IP: "192.0.2.4", MAC: "02:00:00:00:00:06"}}
	p.enrichPeersWithMAC(peers)
	for i, want := range []string{"", "", "02:00:00:00:00:04", "", "02:00:00:00:00:06"} {
		if peers[i+1].MAC != want {
			t.Errorf("peer %d: MAC %q, want %q", i+1, peers[i+1].MAC, want)
		}
	}
}
