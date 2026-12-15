package stats

import (
	"testing"
	"time"
)

func TestExpiredStationKeepsOnlyInventoryCheckpoint(t *testing.T) {
	const (
		ap        = "02:00:00:00:00:01"
		station   = "02:00:00:00:00:02"
		transient = "02:00:00:00:00:03"
		ip        = "192.0.2.2"
	)
	s := NewStore()
	s.SetStaleTimeout(-time.Second)
	observe := func() {
		s.UpdatePeers(ap, "192.0.2.1", []*PeerStats{{MAC: station, IP: ip, Uptime: 50}, {MAC: transient, IP: ip}})
		s.BindIdentityByMAC(station, ip, 2, 3)
	}
	observe()
	seen := time.Now().Add(-time.Hour)
	s.devices[station].LastSeen = seen
	s.SetStatusByMAC(station, ip, StatusUnknown, "parent_unknown", "", false)
	if removed := s.CleanStale(); removed != 2 || s.GetByMAC(station) != nil {
		t.Fatal("old measurements were retained")
	}
	batch := s.LastSeenBatch()
	if len(batch) != 1 || !batch[station].Equal(seen) {
		t.Fatal("only the previously confirmed inventory station should remain")
	}
	// A later failed AP poll rebinds the child without a new confirmation.
	s.BindIdentityByMAC(station, ip, 2, 3)
	s.SetStatusByMAC(station, ip, StatusUnknown, "parent_unknown", "", false)
	if got := s.GetByMAC(station); got == nil || !got.LastSeen.Equal(seen) || got.Online || got.Uptime != 0 {
		t.Fatal("rebinding lost the outage start or brought back old readings")
	}
	observe()
	s.CleanStale()
	observe()
	if got := s.LastSeenBatch()[station]; !got.After(seen) || !got.Equal(s.GetByMAC(station).LastSeen) {
		t.Fatal("reassociation did not supersede the old timestamp")
	}
	s.CleanStale()
	s.RemoveByMAC(station)
	if len(s.LastSeenBatch()) != 0 {
		t.Fatal("a deleted radio left a checkpoint behind")
	}
}
