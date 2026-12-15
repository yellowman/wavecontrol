package poller

import "testing"

func TestPeerPlatform(t *testing.T) {
	for _, tc := range []struct{ firmware, model, parent, want string }{
		{"GMP.v1.2", "AF60-HD", "wave", "wave"},
		{"gp.v1.2", "airFiber", "airmax", "wave"},
		{"MGMP.v1.2", "", "airmax", "wave"},
		{"MW.v1", "Wave MLO", "", "wave"},
		{"v1.2", "AF-60-LR", "wave", "wave"},
		{"", "airFiber 60", "", "wave"},
		{"AF5XHD.v1", "AF5XHD", "airmax", "ltu"},
		{"AFLTUROCKET.v2", "", "", "ltu"},
		{"AF11.v1", "AF11", "", "airmax"},
		{"v4", "airFiber 24", "", "airmax"},
		{"2XC.v1", "", "wave", "airmax"},
		{"", "", "ltu", "ltu"},
	} {
		if got := peerPlatform(extractFlavor(tc.firmware), tc.model, tc.parent); got != tc.want {
			t.Errorf("firmware %q, model %q, parent %q: got %q, want %q", tc.firmware, tc.model, tc.parent, got, tc.want)
		}
	}
}
