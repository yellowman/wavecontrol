package stats

import (
	"errors"
	"testing"
	"time"
)

func TestIdentityWarnings(t *testing.T) {
	store := NewStore()
	w := &store.Mismatches
	m := IdentityMismatch{DeviceID: 1, ExpectedMAC: "02:00:00:00:00:01", ObservedIP: "192.0.2.4",
		ObservedMACs: []string{"02:00:00:00:00:02"}, Source: "wave", ObservedAt: time.Now()}
	w.Record(m)
	m.ObservedMACs[0] = "02:00:00:00:00:03"
	a := w.Get(1)
	if a == nil || a.ObservedMACs[0] != "02:00:00:00:00:02" {
		t.Fatal("stored warning depended on poll buffer")
	}
	a.ObservedMACs[0] = ""
	if w.Get(1).ObservedMACs[0] == "" {
		t.Fatal("reader can mutate observation")
	}
	if NewStore().Mismatches.Get(1) != nil {
		t.Fatal("warning leaked into another process store")
	}
	before := w.Get(1)
	w.Record(m)
	commits := 0
	commit := func() error { commits++; return nil }
	if err := w.CommitIfCurrent(*before, commit); !errors.Is(err, ErrIdentityChanged) || commits > 0 {
		t.Fatal("committed a superseded observation")
	}
	failure := errors.New("write failed")
	if err := w.CommitIfCurrent(m, func() error { return failure }); !errors.Is(err, failure) || w.Get(1) == nil {
		t.Fatal("failed commit lost evidence")
	}
	w.Clear(1)
	if err := w.CommitIfCurrent(m, commit); !errors.Is(err, ErrIdentityChanged) || commits > 0 {
		t.Fatal("committed a cleared warning")
	}
	w.Record(m)
	if err := w.CommitIfCurrent(m, commit); err != nil || w.Get(1) != nil || commits != 1 {
		t.Fatal("valid adoption failed")
	}
}
