package poller

import (
	"fmt"
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestDisconnectedStationReachesHourlyCheckpointPostgres(t *testing.T) {
	db := testdb.Open(t)
	const sta = "02:00:00:00:00:02"
	const ip = "192.0.2.2"
	if _, err := db.Exec(`CREATE TEMP TABLE devices (mac text, last_seen timestamp)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO devices VALUES ($1, NOW() - INTERVAL '2 hours')`, sta); err != nil {
		t.Fatal(err)
	}
	p := &Poller{db: db, store: stats.NewStore()}
	p.store.UpdatePeers("02:00:00:00:00:01", "192.0.2.1", []*stats.PeerStats{{MAC: sta, IP: ip}})
	p.store.BindIdentityByMAC(sta, ip, 2, 3)
	observed := p.store.GetByMAC(sta).LastSeen
	p.store.SetOfflineByMAC(sta, ip, "not associated")
	p.store.SetStaleTimeout(-time.Second)
	if p.store.CleanStale() != 1 {
		t.Fatal("test did not expire the station")
	}
	p.syncLastSeenToDB()
	var saved time.Time
	if err := db.QueryRow(`SELECT last_seen::timestamptz FROM devices WHERE mac=$1`, sta).Scan(&saved); err != nil {
		t.Fatal(err)
	}
	if saved.Sub(observed).Abs() > time.Microsecond {
		t.Fatal("discarding old station readings lost the final last-seen time before the hourly checkpoint")
	}
}

func TestCheckpointBatchesOnlyWriteNewTimesPostgres(t *testing.T) {
	db := testdb.Open(t)
	// Exercise several SQL batches with recent, older, and never-seen rows.
	_, err := db.Exec(`
	CREATE TEMP TABLE devices (id int, mac text, last_seen timestamp);
	INSERT INTO devices
	SELECT n, '02:00:00:00:' || lpad(to_hex(n/256),2,'0') || ':' || lpad(to_hex(n%256),2,'0'),
	       CASE WHEN n%3=0 THEN NOW()-INTERVAL '20 minutes'
	            WHEN n%3=1 THEN NOW()-INTERVAL '2 hours' END
	FROM generate_series(1,6000) AS n;
	CREATE TEMP TABLE snapshot AS SELECT id,xmin AS version FROM devices;
	`)
	if err != nil {
		t.Fatal(err)
	}
	peers := make([]*stats.PeerStats, 6000)
	for i := range peers {
		peers[i] = &stats.PeerStats{MAC: fmt.Sprintf("02:00:00:00:%02x:%02x", (i+1)/256, (i+1)%256)}
	}
	p := &Poller{db: db, store: stats.NewStore()}
	p.store.UpdatePeers("02:00:00:00:00:00", "192.0.2.1", peers)
	p.syncLastSeenToDB()
	var correct int
	if err := db.QueryRow(`SELECT count(*) FROM devices d JOIN snapshot s USING(id)
		WHERE (d.id%3=0 AND d.xmin=s.version)
			OR (d.id%3<>0 AND d.xmin<>s.version AND d.last_seen>NOW()-INTERVAL '1 minute')`).Scan(&correct); err != nil || correct != len(peers) {
		t.Fatalf("%d rows followed checkpoint policy: %v", correct, err)
	}
	if _, err := db.Exec("CREATE TEMP TABLE saved AS SELECT id,xmin AS version FROM devices"); err != nil {
		t.Fatal(err)
	}
	p.syncLastSeenToDB()
	var rewritten int
	if err := db.QueryRow("SELECT count(*) FROM devices d JOIN saved s USING(id) WHERE d.xmin<>s.version").Scan(&rewritten); err != nil || rewritten != 0 {
		t.Fatalf("%d rows rewritten by duplicate checkpoint: %v", rewritten, err)
	}
}
