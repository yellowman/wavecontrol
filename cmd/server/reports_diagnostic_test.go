package main

import (
	"testing"

	"github.com/yellowman/wavecontrol/internal/stats"
)

func TestDiagnosticReportCountsEachLinkOnce(t *testing.T) {
	t.Parallel()
	const apMAC, staMAC = "02:00:00:00:00:a1", "02:00:00:00:00:b2"
	inventory := []reportInventoryDevice{
		{ID: 1, MAC: apMAC, Hostname: "AP", IP: "192.0.2.1", Site: "West"},
		{ID: 2, MAC: " 02:00:00:00:00:B2 ", Hostname: "Station", IP: "192.0.2.2", ParentID: 1},
		{ID: 3, MAC: "missing"},
	}
	store := stats.NewStore()
	store.Update("192.0.2.1", &stats.DeviceStats{MAC: apMAC, Wireless: stats.WirelessStats{
		Radio5GHz: &stats.RadioStats{ID: "ath0", Frequency: 2432},
	}})
	store.UpdatePeers(apMAC, "192.0.2.1", []*stats.PeerStats{{
		MAC: staMAC, IP: "192.0.2.99",
		Radio5GHz: &stats.PeerRadioStats{ID: "ath0", Active: true,
			SignalPerChain: []int{-86, -78}, SignalCombined: -77,
			RemoteSignalPerChain: []int{-77, -63}, RemoteSignalCombined: -63},
	}})
	live := reportStatsByMAC(store)
	if !live[staMAC].Wireless.Radio5GHz.PeerDerived {
		t.Fatal("expected a station copy of the AP measurement")
	}
	for _, kind := range []string{"chain", "rx_mismatch"} {
		data := diagnosticReportData(kind, 5, inventory, live)
		issues := data["issues"].([]map[string]any)
		coverage := getMap(data, "coverage")
		if len(issues) != 1 || coverage["signal_samples"] != 1 || coverage["missing_metrics"] != 1 {
			t.Fatalf("%s: issues %v, coverage %v", kind, issues, coverage)
		}
		issue := issues[0]
		if issue["affected_ip"] != "192.0.2.2" || issue["site"] != "West" || issue["band"] != "2.4 GHz" {
			t.Errorf("%s: identity = %v", kind, issue)
		}
		if kind == "chain" {
			if issue["hostname"] != "Station" || issue["scope"] != "peer" || issue["mismatch_side"] != "both" || issue["spread_db"] != 14 {
				t.Errorf("link = %v", issue)
			}
		} else if issue["sta_hostname"] != "Station" || issue["stronger_side"] != "sta_rx" || issue["delta_db"] != 14 {
			t.Errorf("RX = %v", issue)
		}
		if got := getMap(diagnosticReportData(kind, 14, inventory, live), "summary")["total_issues"]; got != 0 {
			t.Errorf("%s flagged an issue equal to its configured threshold", kind)
		}
	}
}

func TestDiagnosticReportDropsOldParentsAndKeepsIndependentMeasurements(t *testing.T) {
	t.Parallel()
	inventory := []reportInventoryDevice{
		{ID: 1, MAC: "old"}, {ID: 2, MAC: "new", IP: "192.0.2.2"},
		{ID: 3, MAC: "sta", ParentID: 2}, {ID: 4, MAC: "offline"},
	}
	peer := &stats.PeerStats{MAC: "sta", Radio5GHz: &stats.PeerRadioStats{
		Signal: -58, RemoteSignal: -78, SignalPerChain: []int{-58, 0, -65},
	}}
	ap := func(status stats.DeviceStatus) *stats.DeviceStats {
		return &stats.DeviceStats{Status: status, Peers: []*stats.PeerStats{nil, peer}}
	}
	live := map[string]*stats.DeviceStats{
		"old": ap(stats.StatusOnline), "new": ap(stats.StatusOnline),
		"sta": {Status: stats.StatusOnline, Wireless: stats.WirelessStats{
			Radio5GHz: &stats.RadioStats{PeerDerived: true, SignalPerChain: []int{-76, -62}},
			Radio6GHz: &stats.RadioStats{SignalPerChain: []int{-91, -75}},
		}},
		"offline": {Status: stats.StatusOffline, Wireless: stats.WirelessStats{
			Radio5GHz: &stats.RadioStats{SignalPerChain: []int{-80, -64}},
		}},
	}
	chain := diagnosticReportData("chain", 5, inventory, live)
	rows := chain["issues"].([]map[string]any)
	if len(rows) != 2 || rows[0]["scope"] != "device" || rows[0]["band"] != "6 GHz" ||
		rows[1]["mismatch_side"] != "ap_only" || rows[1]["affected_ip"] != "192.0.2.2" || rows[1]["spread_db"] != 7 {
		t.Errorf("chain rows = %v", rows)
	}
	rx := diagnosticReportData("rx_mismatch", 8, inventory, live)
	rows = rx["issues"].([]map[string]any)
	if len(rows) != 1 || rows[0]["affected_ip"] != "192.0.2.2" || rows[0]["stronger_side"] != "ap_rx" {
		t.Errorf("RX rows = %v", rows)
	}
}

func TestDiagnosticReportDoesNotBorrowMainReadingsForBackup(t *testing.T) {
	t.Parallel()
	inventory := []reportInventoryDevice{{ID: 1, MAC: "ap"}}
	peer := &stats.PeerStats{MAC: "sta", IP: "192.0.2.3",
		RemoteSignalPerChain: []int{-80, -68}, RemoteSignalCombined: -68,
		Radio60GHz: &stats.PeerRadioStats{ID: "main", Signal: -50},
		Radio5GHz:  &stats.PeerRadioStats{ID: "backup", Signal: -52},
	}
	live := map[string]*stats.DeviceStats{"ap": {Status: stats.StatusOnline, Peers: []*stats.PeerStats{peer}}}
	for _, kind := range []string{"chain", "rx_mismatch"} {
		data := diagnosticReportData(kind, 8, inventory, live)
		rows := data["issues"].([]map[string]any)
		if len(rows) != 1 || rows[0]["band"] != "60 GHz" || rows[0]["affected_ip"] != "192.0.2.3" ||
			getMap(data, "coverage")["signal_samples"] != 1 {
			t.Errorf("%s rows = %v", kind, rows)
		} else if kind == "chain" && rows[0]["mismatch_side"] != "sta_only" {
			t.Errorf("unexpected side: %v", rows)
		}
	}
}
