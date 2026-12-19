package stats

import (
	"testing"
	"time"
)

func TestFlapsRequireConfirmedOutage(t *testing.T) {
	s := NewStore()
	const ip = "192.0.2.5"
	const first = "02:00:00:00:00:06"
	const second = "02:00:00:00:00:07"
	s.TrackStabilityByMAC(first, ip, "First", StatusOnline, 123)
	s.TrackStabilityByMAC(second, ip, "Second", StatusOnline, 456)
	s.TrackStabilityByMAC(first, ip, "", StatusUnknown, 0)
	if len(s.GetFlappingDevices(1)) != 0 {
		t.Fatal("unknown counted as a flap")
	}
	s.TrackStabilityByMAC(first, ip, "", StatusOffline, 0)
	s.TrackStabilityByMAC(first, ip, "", StatusOffline, 0)
	events := s.GetFlappingDevices(1)
	if len(events) != 1 || events[0].MAC != first || events[0].Hostname != "First" || events[0].Flaps1h != 1 {
		t.Fatal("one confirmed outage belongs to the first radio only")
	}
	s.TrackStabilityByMAC(second, ip, "Second", StatusUnknown, 0)
	s.TrackStabilityByMAC(second, ip, "Second", StatusOnline, 30)
	if len(s.GetFlappingDevices(1)) != 2 || s.stability[second].Reboots1h != 1 || s.stability[second].Flaps1h != 0 {
		t.Fatal("second radio reboot lost or misattributed")
	}
}

func TestStabilityEventsExpireWithoutNewSamples(t *testing.T) {
	s := NewStore()
	now := time.Now()
	s.stability["test"] = &StabilityStats{
		Flaps1h: 3, FlapTimes: []time.Time{now.Add(-25 * time.Hour), now.Add(-2 * time.Hour), now.Add(-2 * time.Minute)},
		Reboots1h: 1, RebootTimes: []time.Time{now.Add(-26 * time.Hour)},
	}
	st := s.GetStabilityStats()[0]
	if st.Flaps1h != 1 || st.Flaps24h != 2 || st.Reboots1h != 0 || st.Reboots24h != 0 || len(s.GetFlappingDevices(2)) != 0 {
		t.Fatal("stale stability event in current window")
	}
}

func TestPruneOnlyExpiredStabilityHistory(t *testing.T) {
	s := NewStore()
	old := time.Now().Add(-48 * time.Hour)
	s.stability["old"] = &StabilityStats{LastSeen: old, FlapTimes: []time.Time{old}}
	s.stability["recent"] = &StabilityStats{LastSeen: old, FlapTimes: []time.Time{time.Now()}}
	s.stability["active"] = &StabilityStats{LastSeen: old}
	s.devices["active"] = &DeviceStats{}
	s.CleanStale()
	if s.stability["old"] != nil || s.stability["recent"] == nil || s.stability["active"] == nil {
		t.Fatal(s.stability)
	}
}
