package main

import (
	"bytes"
	"encoding/csv"
	"strings"
	"testing"

	"github.com/yellowman/wavecontrol/internal/stats"
)

func TestNormalizeReportType(t *testing.T) {
	t.Parallel()

	tests := []struct {
		input string
		want  string
		ok    bool
	}{
		{input: "", want: "health", ok: true},
		{input: " Performance ", want: "performance", ok: true},
		{input: "RX_MISMATCH", want: "rx_mismatch", ok: true},
		{input: "unknown", want: "unknown", ok: false},
	}
	for _, test := range tests {
		got, ok := normalizeReportType(test.input)
		if got != test.want || ok != test.ok {
			t.Fatalf("normalizeReportType(%q) = (%q, %v), want (%q, %v)", test.input, got, ok, test.want, test.ok)
		}
	}
}

func TestReportPrimaryRadioUsesFirstRadioWithSignal(t *testing.T) {
	t.Parallel()

	wireless := stats.WirelessStats{
		Radio60GHz: &stats.RadioStats{Name: "60 GHz"},
		Radio6GHz: &stats.RadioStats{
			Name:                "MLO 6 GHz",
			DisplayBandOverride: "6 GHz",
			SignalCombined:      -67,
		},
		Radio5GHz: &stats.RadioStats{Name: "5 GHz", Signal: -58},
	}

	got := reportPrimaryRadio(wireless)
	if got.Band != "6 GHz" {
		t.Fatalf("reportPrimaryRadio band = %q, want 6 GHz", got.Band)
	}
	if got.Signal != -67 || !got.HasSignal {
		t.Fatalf("reportPrimaryRadio signal = %d, hasSignal=%v, want -67/true", got.Signal, got.HasSignal)
	}
}

func TestReportSignalQualityUsesBandThresholds(t *testing.T) {
	t.Parallel()

	tests := []struct {
		signal int
		band   string
		want   string
	}{
		{signal: 0, band: "5 GHz", want: "no_signal"},
		{signal: -60, band: "5 GHz", want: "good"},
		{signal: -66, band: "5 GHz", want: "fair"},
		{signal: -75, band: "5 GHz", want: "poor"},
		{signal: -54, band: "60 GHz", want: "good"},
		{signal: -60, band: "60 GHz", want: "fair"},
		{signal: -70, band: "60 GHz", want: "poor"},
	}
	for _, test := range tests {
		if got := reportSignalQuality(test.signal, test.band); got != test.want {
			t.Errorf("reportSignalQuality(%d, %q) = %q, want %q", test.signal, test.band, got, test.want)
		}
	}
}

func TestWritePerformanceCSVIncludesAPAndSTA(t *testing.T) {
	t.Parallel()

	data := map[string]any{
		"ap_devices": []any{
			map[string]any{
				"hostname": "ap-1", "ip": "192.0.2.1", "site": "North", "product": "Wave AP",
				"platform": "wave60", "band": "60 GHz", "status": "online", "online": true,
				"tx_rate": int64(1000), "rx_rate": int64(2000), "signal": -50, "signal_quality": "good",
			},
		},
		"sta_devices": []any{
			map[string]any{
				"is_sta": true, "hostname": "sta-1", "ip": "192.0.2.2", "site": "North", "parent_hostname": "ap-1",
				"product": "Wave LR", "platform": "wave60", "band": "60 GHz", "status": "online", "online": true,
				"tx_rate": int64(3000), "rx_rate": int64(4000), "signal": -61, "signal_quality": "fair",
			},
		},
	}

	var output bytes.Buffer
	if err := writeReportCSV(&output, "performance", data); err != nil {
		t.Fatalf("writeReportCSV: %v", err)
	}

	rows, err := csv.NewReader(strings.NewReader(output.String())).ReadAll()
	if err != nil {
		t.Fatalf("parse generated CSV: %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("generated CSV has %d rows, want header plus AP and STA", len(rows))
	}
	if rows[1][0] != "AP" || rows[1][1] != "ap-1" {
		t.Fatalf("first data row = %#v, want AP ap-1", rows[1])
	}
	if rows[2][0] != "STA" || rows[2][1] != "sta-1" || rows[2][4] != "ap-1" {
		t.Fatalf("second data row = %#v, want STA sta-1 parent ap-1", rows[2])
	}
}

func TestWriteEmptyDiagnosticCSVStillHasHeader(t *testing.T) {
	t.Parallel()

	for _, reportType := range []string{"chain", "rx_mismatch"} {
		var output bytes.Buffer
		if err := writeReportCSV(&output, reportType, map[string]any{"issues": []any{}}); err != nil {
			t.Fatalf("writeReportCSV(%s): %v", reportType, err)
		}
		rows, err := csv.NewReader(strings.NewReader(output.String())).ReadAll()
		if err != nil {
			t.Fatalf("parse %s CSV: %v", reportType, err)
		}
		if len(rows) != 1 || len(rows[0]) < 5 {
			t.Fatalf("%s empty CSV rows = %#v, want one nontrivial header", reportType, rows)
		}
	}
}

func TestCompareSummary(t *testing.T) {
	t.Parallel()

	got := compareSummary(
		map[string]any{"online": float64(10), "coverage_pct": 80},
		map[string]any{"online": float64(13), "coverage_pct": 95.5},
		[]string{"online", "coverage_pct"},
	)

	online := got["online"].(map[string]any)
	if delta := online["delta"].(float64); delta != 3 {
		t.Fatalf("online delta = %v, want 3", delta)
	}
	coverage := got["coverage_pct"].(map[string]any)
	if delta := coverage["delta"].(float64); delta != 15.5 {
		t.Fatalf("coverage delta = %v, want 15.5", delta)
	}
}

func TestReportRadioBands(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		mhz  int
		want string
	}{
		{915, "900 MHz"},
		{2432, "2.4 GHz"},
		{3650, "3 GHz"},
		{4900, "5 GHz"},
		{5720, "5 GHz"},
		{5925, "6 GHz"},
		{11645, "11 GHz"},
		{16000, "16 GHz"},
		{24100, "24 GHz"},
		{60480, "60 GHz"},
	} {
		// airMAX and airFiber use the same legacy slot regardless of frequency.
		r := &stats.RadioStats{Name: "5GHz", Frequency: tc.mhz, Signal: -72}
		got := reportPrimaryRadio(stats.WirelessStats{Radio5GHz: r})
		if got.Band != tc.want || !got.HasSignal || got.Signal != -72 {
			t.Errorf("%d MHz: got %+v, want %s at -72 dBm", tc.mhz, got, tc.want)
		}
	}
}

func TestReportsUseAssociatedRadioBand(t *testing.T) {
	t.Parallel()
	const apMAC, staMAC = "02:00:00:00:00:01", "02:00:00:00:00:02"
	for _, tc := range []struct {
		name string
		ap   stats.WirelessStats
		peer stats.PeerStats
		want string
	}{
		{
			"airMAX peer without frequency",
			stats.WirelessStats{Radio5GHz: &stats.RadioStats{ID: "ath0", Frequency: 2432}},
			stats.PeerStats{Radio5GHz: &stats.PeerRadioStats{ID: "ath0", Active: true, Signal: -76}},
			"2.4 GHz",
		},
		{
			"MLO second 5 GHz radio in slot 6",
			stats.WirelessStats{Radio6GHz: &stats.RadioStats{ID: "backup", Frequency: 5745, DisplayBandOverride: "5 GHz #2"}},
			stats.PeerStats{Radio6GHz: &stats.PeerRadioStats{ID: "backup", Active: true, Signal: -76}},
			"5 GHz #2",
		},
		{
			"station frequency takes precedence over a different AP frequency",
			stats.WirelessStats{Radio5GHz: &stats.RadioStats{ID: "ath0", Frequency: 5500}},
			stats.PeerStats{Radio5GHz: &stats.PeerRadioStats{ID: "ath0", Frequency: 2432, Active: true, Signal: -76}},
			"2.4 GHz",
		},
		{
			"unknown airMAX band without a matching radio",
			stats.WirelessStats{Radio5GHz: &stats.RadioStats{ID: "other", Frequency: 5500}},
			stats.PeerStats{Radio5GHz: &stats.PeerRadioStats{ID: "ath0", Active: true, Signal: -76}},
			"Radio",
		},
		{
			"no frequency information for legacy Wave slot",
			stats.WirelessStats{},
			stats.PeerStats{Radio60GHz: &stats.PeerRadioStats{ID: "main", Active: true, Signal: -76}},
			"60 GHz",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := stats.NewStore()
			store.Update("192.0.2.1", &stats.DeviceStats{MAC: apMAC, Wireless: tc.ap})
			tc.peer.MAC = staMAC
			store.UpdatePeers(apMAC, "192.0.2.1", []*stats.PeerStats{&tc.peer})

			// Health, performance and device-level chain reports use the STA snapshot.
			sta := store.GetByMAC(staMAC)
			if got := reportPrimaryRadio(sta.Wireless); got.Band != tc.want || got.Signal != -76 {
				t.Errorf("station report got %+v, want %s at -76 dBm", got, tc.want)
			}
			// Peer-level chain and RX mismatch reports use the AP snapshot instead.
			entries := getPeerRadioEntries(store.GetByMAC(apMAC).Peers[0])
			if len(entries) != 1 || entries[0].name != tc.want {
				t.Errorf("peer report got %+v, want one %s entry", entries, tc.want)
			}
		})
	}
}
