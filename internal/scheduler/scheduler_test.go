package scheduler

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestExplicitUpgradeTargets(t *testing.T) {
	// Selecting an AP alone must not consult or implicitly include its stations.
	got, err := (&Scheduler{}).upgradeTargets(context.Background(), []int{4, 2, 4}, false)
	if err != nil || !slices.Equal(got, []int{4, 2}) {
		t.Fatalf("got %v, %v", got, err)
	}
}

func TestUpgradeTargetsPostgres(t *testing.T) {
	db := testdb.Open(t)
	if _, err := db.Exec(`CREATE TEMP TABLE devices (id integer PRIMARY KEY, parent_id integer);
		INSERT INTO devices VALUES (1,NULL), (2,1), (3,1), (4,NULL), (5,4), (6,2)`); err != nil {
		t.Fatal(err)
	}
	s := &Scheduler{db: db}
	for _, test := range []struct{ selected, want []int }{
		{[]int{1}, []int{2, 3, 1}},
		{[]int{2}, []int{2}},
		{[]int{3, 1, 2, 4, 5, 1}, []int{3, 2, 1, 5, 4}},
	} {
		got, err := s.upgradeTargets(context.Background(), test.selected, true)
		if err != nil || !slices.Equal(got, test.want) {
			t.Errorf("selected %v: got %v, %v; want %v", test.selected, got, err, test.want)
		}
	}
}

func TestFailedUpgradeIsNotReportedAsCompletedPostgres(t *testing.T) {
	db := testdb.Open(t)
	if _, err := db.Exec(`CREATE TEMP TABLE devices (id integer, ip_address text, mac text, flavor text);
		CREATE TEMP TABLE scheduled_jobs (id integer, status text, error_message text, last_run timestamp,
			progress integer, total_devices integer, completed_devices integer, next_run timestamp);
		INSERT INTO scheduled_jobs (id, status) VALUES (1, 'running')`); err != nil {
		t.Fatal(err)
	}
	s := &Scheduler{db: db, runningCancels: make(map[int]context.CancelFunc)}
	// The target was deleted before its scheduled upgrade. No device I/O.
	s.runJob(context.Background(), ScheduledJob{ID: 1, JobType: JobUpgrade, DeviceIDs: []int{3},
		Parameters: []byte("{}"), RepeatCron: "@daily"})
	var status JobStatus
	var message string
	if err := db.QueryRow("SELECT status, error_message FROM scheduled_jobs WHERE id=1").Scan(&status, &message); err != nil {
		t.Fatal(err)
	}
	if status != StatusFailed || !strings.Contains(message, "1 of 1 upgrades failed") {
		t.Fatalf("got %s, %q", status, message)
	}
}

func TestReloadSettingsWithOccupiedSlotsPostgres(t *testing.T) {
	db := testdb.Open(t)
	if _, err := db.Exec(`CREATE TEMP TABLE settings (key text PRIMARY KEY, value text);
		INSERT INTO settings VALUES ('scheduler_max_concurrent', '2'), ('scheduler_check_interval', '10')`); err != nil {
		t.Fatal(err)
	}
	s := NewScheduler(db, nil, nil, nil)
	if !s.acquireSlot() || !s.acquireSlot() || s.acquireSlot() {
		t.Fatal("initial concurrency limit should be two")
	}

	if _, err := db.Exec(`UPDATE settings SET value='1' WHERE key='scheduler_max_concurrent';
		UPDATE settings SET value='25' WHERE key='scheduler_check_interval'`); err != nil {
		t.Fatal(err)
	}
	s.ReloadSettings()
	select {
	case <-s.intervalChanged:
		if s.GetConcurrencySettings()["check_interval_sec"] != 25 {
			t.Fatal("expected updated check interval")
		}
	default:
		t.Fatal("running scheduler was not notified of interval change")
	}
	s.releaseSlot()
	if s.acquireSlot() {
		t.Fatal("one job is still occupying the only slot")
	}
	s.releaseSlot()
	if !s.acquireSlot() {
		t.Fatal("slot was not released")
	}

	if _, err := db.Exec(`UPDATE settings SET value='2' WHERE key='scheduler_max_concurrent'`); err != nil {
		t.Fatal(err)
	}
	s.ReloadSettings()
	if !s.acquireSlot() || s.acquireSlot() {
		t.Fatal("raising the limit should free one additional slot")
	}
	s.releaseSlot()
	s.releaseSlot()
}
