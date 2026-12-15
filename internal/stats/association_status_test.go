package stats

import "testing"

func TestStationStatusRequiresCurrentAPObservation(t *testing.T) {
	const ap = "02:00:00:00:01:01"
	const ip = "192.0.2.1"
	store := NewStore()
	store.Update(ip, &DeviceStats{MAC: ap})
	store.UpdatePeers(ap, ip, []*PeerStats{{MAC: "02:00:00:00:01:02"}})
	if peers := store.GetByMAC(ap).CurrentPeers(); len(peers) != 1 {
		t.Fatal("missing current association")
	}
	for _, tc := range []struct {
		parent DeviceStatus
		reason string
	}{
		{StatusUnknown, "parent_unknown"},
		{StatusOffline, "parent_offline"},
		{StatusUpgrading, "parent_upgrading"},
		{"", "parent_unknown"},
	} {
		store.SetStatusByMAC(ap, ip, tc.parent, "poll_failed", "", false)
		parent := store.GetByMAC(ap)
		if len(parent.CurrentPeers()) != 0 {
			t.Errorf("parent %q still reports live associations", tc.parent)
		}
		if status, reason := MissingPeerStatus(parent.Status); status != StatusUnknown || reason != tc.reason {
			t.Errorf("parent %q yielded %q (%s)", tc.parent, status, reason)
		}
	}
	store.Update(ip, &DeviceStats{MAC: ap})
	store.UpdatePeers(ap, ip, nil)
	status, reason := MissingPeerStatus(store.GetByMAC(ap).Status)
	if status != StatusOffline || reason != "not_associated" {
		t.Fatalf("missing station on a responding AP is %q (%s)", status, reason)
	}
}
