package poller

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestPollQueueProgressUnderLoad(t *testing.T) {
	q := newPollQueue()
	// Exceed the old channel size and serve only a fraction each tick.
	jobs := make([]pollJob, 3000)
	for i := range jobs {
		jobs[i].DeviceID = int64(i + 1)
	}
	for i := range jobs {
		if i%50 == 0 {
			q.schedule(jobs)
			waiting, running := q.counts()
			if waiting != len(jobs) || running != 0 {
				t.Fatalf("cycle %d: %d waiting, %d running", i, waiting, running)
			}
		}
		j, manual, ok := q.next()
		if !ok || manual || j.DeviceID != jobs[i].DeviceID {
			t.Fatalf("poll %d: got device %d", i, j.DeviceID)
		}
		q.done(j.DeviceID)
	}
}

func TestPollQueueReplacement(t *testing.T) {
	q := newPollQueue()
	old := []pollJob{{DeviceID: 1}, {DeviceID: 2, MAC: "old"}, {DeviceID: 3}}
	q.schedule(old)
	updated := pollJob{DeviceID: 2, MAC: "replacement"}
	if err := q.refresh(updated); err != nil {
		t.Fatal(err)
	}
	q.schedule(old) // A scan that was already in progress cannot undo a refresh.
	j, manual, _ := q.next()
	if !manual || j.MAC != updated.MAC {
		t.Fatalf("first poll: %d %s", j.DeviceID, j.MAC)
	}

	q.schedule(old)
	for _, mac := range []string{"intermediate", "latest"} {
		if err := q.refresh(pollJob{DeviceID: 2, MAC: mac}); err != nil {
			t.Fatal(err)
		}
	}
	next, manual, _ := q.next()
	if manual || next.DeviceID != 1 {
		t.Fatal("concurrent poll or unfair scheduling")
	}
	if waiting, running := q.counts(); waiting != 2 || running != 2 {
		t.Fatalf("expected one follow-up plus device 3: %d waiting, %d running", waiting, running)
	}
	q.done(2)
	j, manual, _ = q.next()
	if !manual || j.MAC != "latest" {
		t.Fatalf("follow-up: %d %s", j.DeviceID, j.MAC)
	}
	q.done(2)
	q.done(1)
	if waiting, running := q.counts(); waiting != 1 || running != 0 {
		t.Fatal("duplicate work")
	}
}

func TestPollQueueReconcilesInventory(t *testing.T) {
	q := newPollQueue()
	q.schedule([]pollJob{{DeviceID: 1}, {DeviceID: 2, MAC: "old"}})
	q.schedule([]pollJob{{DeviceID: 2, MAC: "new"}})
	j, manual, _ := q.next()
	if manual || j.DeviceID != 2 || j.MAC != "new" {
		t.Fatal("stale job")
	}
	q.schedule([]pollJob{j})
	q.done(j.DeviceID)
	if waiting, running := q.counts(); waiting+running != 0 {
		t.Fatal("scheduled duplicate of running poll")
	}
}

func TestPollQueueShutdown(t *testing.T) {
	q := newPollQueue()
	result := make(chan bool, 1)
	go func() { _, _, ok := q.next(); result <- ok }()
	q.stop()
	select {
	case ok := <-result:
		if ok {
			t.Fatal("work after shutdown")
		}
	case <-time.After(time.Second):
		t.Fatal("worker stuck at shutdown")
	}
	if !errors.Is(q.refresh(pollJob{DeviceID: 1}), context.Canceled) {
		t.Fatal("accepted refresh after shutdown")
	}
}

func TestBackoffRemainsCapped(t *testing.T) {
	p := NewPoller(nil, nil, nil, Config{})
	for i := 0; i < 200; i++ {
		p.recordFailure("192.0.2.1", true)
		cb := p.circuitState["192.0.2.1"]
		if i >= 6 && cb.nextRetry.Sub(cb.lastFail) < maxBackoff {
			t.Fatalf("backoff collapsed after %d failures", i+1)
		}
	}
}

func TestUnreachableRadioRetriesAndRecovers(t *testing.T) {
	p := NewPoller(nil, nil, nil, Config{})
	const ip = "192.0.2.2"
	for i, delay := range []time.Duration{0, 0, time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 15 * time.Minute, 15 * time.Minute} {
		if p.shouldSkip(ip) {
			t.Fatalf("radio still skipped on attempt %d after retry became due", i+1)
		}
		p.recordFailure(ip, true)
		if delay == 0 {
			continue
		}
		cb := p.circuitState[ip]
		if !p.shouldSkip(ip) || cb.nextRetry.Sub(cb.lastFail).Round(time.Second) != delay {
			t.Fatalf("attempt %d: expected %s backoff", i+1, delay)
		}
		// Simulate a scan after the deadline without sleeping in the test.
		cb.nextRetry = time.Now().Add(-time.Second)
	}
	if p.shouldSkip(ip) {
		t.Fatal("stopped retrying at maximum backoff")
	}
	p.recordSuccess(ip)
	p.recordFailure(ip, true)
	if p.shouldSkip(ip) || p.getDeviceStatus(ip, true) != "unknown" {
		t.Fatal("successful poll did not clear the previous failures")
	}
}
