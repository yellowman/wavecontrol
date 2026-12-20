package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yellowman/wavecontrol/internal/cambium"
	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/telemetryd"
)

func TestDashboardWindowBounds(t *testing.T) {
	for _, tc := range []struct {
		query    string
		external bool
		count    int
	}{
		{"", false, 0}, {"?view=index", false, 0}, {"?view=window&ids=1,20", false, 2},
		{"?view=window&ids=-7,-9", true, 2}, {"?view=window", false, -1},
		{"?view=window&ids=0", false, -1}, {"?view=window&ids=1,-2", false, -1},
		{"?view=window&ids=bad", false, -1}, {"?view=window&ids=" + strings.Repeat("1,", 256) + "2", false, -1},
	} {
		w := httptest.NewRecorder()
		ids, ok := dashboardIDs(w, httptest.NewRequest("GET", "/devices"+tc.query, nil), tc.external)
		if tc.count < 0 {
			if ok || w.Code != 400 {
				t.Error("invalid request accepted", tc.query)
			}
		} else if !ok || len(ids) != tc.count {
			t.Error("wrong window", tc.query)
		}
	}
}
func TestDashboardIndexProjection(t *testing.T) {
	data := map[string]any{"id": 1, "status": "online", "cpu": 99, "alert_notes": "private", "signal_per_chain": []int{-60, -61}, "radio_5ghz": &stats.PeerRadioStats{RemoteSignal: -64, NoiseFloor: -93, Frequency: 5200}}
	b, err := json.Marshal(dashboardIndex(data))
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"cpu", "noise_floor", "alert_notes"} {
		if strings.Contains(string(b), key) {
			t.Fatal("detail in index", key)
		}
	}
	for _, key := range []string{"remote_signal", "frequency", "signal_per_chain", "connected"} {
		if !strings.Contains(string(b), key) {
			t.Fatal("missing sort field", key)
		}
	}
}
func TestDashboardCarrierProjectionDoesNotAlterSource(t *testing.T) {
	n := 100.
	radios := []telemetryd.Radio{{ID: "0", DL: &n, Loss: &n}}
	device := telemetryd.Device{Reading: telemetryd.Reading{Radios: radios}}
	compactTarana(&device)
	if radios[0].DL == nil || device.Radios[0].DL != nil || device.Radios[0].Loss == nil {
		t.Fatal("bad carrier projection")
	}
}

func TestEPMPIndexSignals(t *testing.T) {
	d := cambium.AP(4, "192.0.2.20")
	d.Family = "epmp"
	dl, ul, snr := -65., -67., 20.
	d.STARX, d.RX, d.DLSNR = &dl, &ul, &snr
	compactCambium(&d)
	if d.Family != "epmp" || d.RX != &ul || d.STARX != &dl || d.DLSNR != nil {
		t.Fatal(d)
	}
}
