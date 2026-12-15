package stats

import (
	"errors"
	"testing"
)

func TestDrilldownResultsAreTransient(t *testing.T) {
	s := NewStore()
	s.BeginDrilldownPoll(1, 10)(errors.New("timeout"))
	start, msg := s.DrilldownStatus(10)
	if start.IsZero() || msg != "timeout" {
		t.Fatal("missing failed poll")
	}
	finish := s.BeginDrilldownPoll(1, 10)
	if finish == nil || s.BeginDrilldownPoll(1, 10) != nil {
		t.Fatal("expected one poll in progress")
	}
	if at, msg := s.DrilldownStatus(10); at != start || msg != "timeout" {
		t.Fatal("incomplete poll replaced the previous result")
	}
	finish(nil)
	if at, msg := s.DrilldownStatus(10); at.Before(start) || msg != "" {
		t.Fatal("success did not clear the previous error")
	}
	if at, msg := NewStore().DrilldownStatus(10); !at.IsZero() || msg != "" {
		t.Fatal("poll result leaked between stores")
	}
}

func TestDrilldownDeletionDuringPoll(t *testing.T) {
	s := NewStore()
	late := s.BeginDrilldownPoll(1, 10)
	s.BeginDrilldownPoll(1, 11)(nil)
	s.BeginDrilldownPoll(2, 12)(nil)
	s.ForgetDrilldownList(1)
	late(errors.New("timeout"))
	for _, id := range []int{10, 11} {
		if at, msg := s.DrilldownStatus(id); !at.IsZero() || msg != "" {
			t.Fatal("deleted list retained poll status")
		}
	}
	if at, _ := s.DrilldownStatus(12); at.IsZero() {
		t.Fatal("unrelated list lost poll status")
	}
	late = s.BeginDrilldownPoll(2, 12)
	s.ForgetDrilldownHost(12)
	late(nil)
	if at, _ := s.DrilldownStatus(12); !at.IsZero() {
		t.Fatal("late result restored a deleted host")
	}
}
