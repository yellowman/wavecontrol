package poller

import (
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestDrilldownPollsLeaveMembershipUnchangedPostgres(t *testing.T) {
	db := testdb.Open(t)
	// Use an empty configuration so the poll stops before making any request.
	// A legacy row allows us to detect an accidental write to either column.
	_, err := db.Exec(`
		CREATE TEMP TABLE devices (id int, ip_address inet, parent_id int, username text, password text);
		CREATE TEMP TABLE drilldown_lists (id int, name text, enabled bool, poll_interval int);
		CREATE TEMP TABLE drilldown_hosts (
			id int, list_id int, host text, device_id int, username text, password text,
			last_poll timestamp, last_error text
		);
		INSERT INTO drilldown_lists VALUES (1,'Test',true,30);
		INSERT INTO drilldown_hosts (id, list_id, host, last_error) VALUES (7,1,'unit.invalid','legacy');
	`)
	if err != nil {
		t.Fatal(err)
	}

	p := &Poller{db: db, store: stats.NewStore()}
	for i := 0; i < 2; i++ {
		prev, _ := p.store.DrilldownStatus(7)
		p.pollDrilldownLists(make(map[int]time.Time))
		deadline := time.Now().Add(3 * time.Second)
		for {
			at, msg := p.store.DrilldownStatus(7)
			if at.After(prev) && msg == "no device credentials configured" {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("poll result never reached memory")
			}
			time.Sleep(time.Millisecond)
		}
	}
	var unchanged bool
	if err := db.QueryRow("SELECT last_poll IS NULL AND last_error='legacy' FROM drilldown_hosts WHERE id=7").Scan(&unchanged); err != nil || !unchanged {
		t.Fatalf("poll changed the saved membership: %v", err)
	}
}

func TestDrilldownDropsInactiveSchedulesPostgres(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`CREATE TEMP TABLE drilldown_lists(id int,name text,enabled bool,poll_interval int);
 INSERT INTO drilldown_lists VALUES(1,'active',true,300),(2,'paused',false,300)`)
	if err != nil {
		t.Fatal(err)
	}
	p := &Poller{db: db}
	now := time.Now()
	prev := map[int]time.Time{1: now, 2: now, 3: now}
	p.pollDrilldownLists(prev)
	if len(prev) != 1 || prev[1] != now {
		t.Fatal(prev)
	}
}
