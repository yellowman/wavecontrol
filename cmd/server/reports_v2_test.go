package main

import (
	"bytes"
	"context"
	"encoding/csv"
	"strings"
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/testdb"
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

			// The station snapshot carries the associated radio band.
			sta := store.GetByMAC(staMAC)
			if got := reportStationRadio(sta.Wireless, store.GetByMAC(apMAC).Peers[0]); got.Band != tc.want || got.Signal != -76 {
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

func TestPerformanceCountsCurrentReadingsAndAllInventoryStatuses(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	inventory := []reportInventoryDevice{
		{ID: 1, MAC: "A", Hostname: "AP"},
		{ID: 2, MAC: "b", ParentID: 1, LastSeen: now.Add(-time.Hour)},
		{ID: 3, MAC: "c", ParentID: 1, LastSeen: now.Add(-time.Hour)},
		{ID: 4, MAC: "d", ParentID: 1},
		{ID: 5, MAC: "e", ParentID: 1},
		{ID: 6, MAC: "f", ParentID: 1},
		{ID: 7, MAC: "g", ParentID: 1},
		{ID: 8, MAC: "h", ParentID: 1},
	}
	sample := func(signal int) *stats.DeviceStats {
		return &stats.DeviceStats{Status: stats.StatusOnline, LastSeen: now,
			Wireless: stats.WirelessStats{Radio5GHz: &stats.RadioStats{Signal: signal}}}
	}
	live := map[string]*stats.DeviceStats{
		"a": {Status: stats.StatusOnline, CPUUsage: 82},
		"b": sample(-81), "c": sample(-93), "d": sample(-61), "e": sample(-57),
		"f": sample(-59), "g": sample(-60),
	}
	// The offline station retains stale metrics. A seventh station has no snapshot.
	live["c"].Status = stats.StatusOffline
	live["c"].LastSeen = time.Time{}
	live["c"].Wireless.TxRate = 12345
	live["c"].CPUUsage = 100

	data := performanceReportData(now, inventory, live, nil)
	coverage := getMap(data, "coverage")
	if coverage["signal_samples"] != 5 || coverage["metrics_devices"] != 7 || coverage["missing_metrics"] != 1 {
		t.Fatalf("coverage = %#v", coverage)
	}
	site := data["site_summary"].([]map[string]any)[0]
	if site["total"] != 8 || site["online"] != 6 || site["offline"] != 1 || site["unknown"] != 1 ||
		site["metrics"] != 7 || site["signal_samples"] != 5 || site["high_cpu"] != 1 {
		t.Fatalf("site = %#v", site)
	}
	risk := data["capacity_risk"].([]map[string]any)
	if len(risk) != 1 || risk[0]["client_count"] != 7 || risk[0]["measured_clients"] != 5 ||
		risk[0]["poor_clients"] != 1 || risk[0]["poor_pct"] != float64(20) {
		t.Fatalf("expected exactly one of five measured clients at threshold, got %#v", risk)
	}
	stations := data["sta_devices"].([]map[string]any)
	if stations[0]["last_seen"] != now || stations[0]["id"] != 2 {
		t.Fatalf("weakest current sample = %#v", stations[0])
	}
	offline := stations[len(stations)-1]
	if offline["id"] != 3 || offline["signal"] != 0 || offline["tx_rate"] != int64(0) ||
		offline["last_seen"] != inventory[2].LastSeen || offline["signal_quality"] != "no_signal" {
		t.Fatalf("stale metrics or incorrect last seen = %#v", offline)
	}
	if _, ok := data["ap_devices"].([]map[string]any)[0]["last_seen"]; ok {
		t.Error("unseen device has a timestamp")
	}
	if reportLastSeenCSV("0001-01-01T00:00:00Z") != "" || reportLastSeenCSV(now) != now.Format(time.RFC3339) {
		t.Error("last seen CSV failed for a legacy or valid timestamp")
	}
}

func TestPerformanceNoSignalIsNotAClientMeasurement(t *testing.T) {
	t.Parallel()
	inventory := []reportInventoryDevice{{ID: 1, MAC: "ap"}, {ID: 2, MAC: "sta", ParentID: 1}}
	live := map[string]*stats.DeviceStats{
		"ap": {Status: stats.StatusOnline}, "sta": {Status: stats.StatusOnline},
	}
	data := performanceReportData(time.Now(), inventory, live, nil)
	ap := data["ap_devices"].([]map[string]any)[0]
	if ap["measured_clients"] != 0 || ap["poor_pct"] != float64(0) ||
		len(data["capacity_risk"].([]map[string]any)) != 0 || getMap(data, "signal_quality")["no_signal"] != 1 {
		t.Fatalf("expected one station with no measurement, got %#v", ap)
	}
}

func TestChainCSVOnlyShowsMeasuredSpread(t *testing.T) {
	t.Parallel()
	// Legacy snapshots store a zero even when one side has no chain measurements.
	var output bytes.Buffer
	err := writeReportCSV(&output, "chain", map[string]any{"issues": []any{
		map[string]any{"ap_chains": []any{-61, -61}, "ap_spread_db": 0, "sta_chains": []any{}, "sta_spread_db": 0},
	}})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(&output).ReadAll()
	if err != nil || len(rows) != 2 || rows[1][9] != "0" || rows[1][10] != "" || rows[1][12] != "-61 / -61" {
		t.Fatalf("unexpected CSV: %v, %v", rows, err)
	}
}

func TestPerformanceUsesCurrentStationReceiverAndResources(t *testing.T) {
	t.Parallel()
	inventory := []reportInventoryDevice{
		{ID: 1, MAC: "ap"},
		{ID: 2, MAC: "sta", ParentID: 1, IP: "192.0.2.2", Hostname: "Station"},
		{ID: 3, MAC: "old"},
	}
	peer := &stats.PeerStats{MAC: "STA", CPU: []stats.CPUCore{{Usage: 91}}, RAM: stats.RAMStats{Usage: 90},
		Radio60GHz: &stats.PeerRadioStats{Active: true, ID: "main", Signal: -81},
		Radio5GHz:  &stats.PeerRadioStats{Active: true, ID: "backup", Signal: -89, RemoteSignal: -64, RemoteSignalCombined: -61, Capacity: &stats.CapacityStats{Combined: 123}},
	}
	live := map[string]*stats.DeviceStats{
		"ap":  {Status: stats.StatusOnline, Peers: []*stats.PeerStats{nil, peer}},
		"old": {Status: stats.StatusOnline, Peers: []*stats.PeerStats{{MAC: "sta", Radio5GHz: &stats.PeerRadioStats{Active: true, RemoteSignal: -87}}}},
		"sta": {Status: stats.StatusOnline, IP: "192.0.2.99", Wireless: stats.WirelessStats{
			Radio60GHz: &stats.RadioStats{PeerDerived: true, Signal: -81},
		}},
	}
	report := func() map[string]any { return performanceReportData(time.Now(), inventory, live, nil) }
	data := report()
	station := data["sta_devices"].([]map[string]any)[0]
	if station["signal"] != -61 || station["signal_source"] != "sta_rx" || station["band"] != "5 GHz" || station["capacity"] != int64(123) ||
		station["cpu"] != 91 || station["ram"] != 90 || station["ip"] != "192.0.2.2" || len(data["capacity_risk"].([]map[string]any)) != 0 {
		t.Errorf("station = %#v", station)
	}

	// Once backup is inactive only the main uplink is available.
	peer.Radio5GHz.Active = false
	data = report()
	station = data["sta_devices"].([]map[string]any)[0]
	if station["signal"] != -81 || station["signal_source"] != "ap_rx" || station["band"] != "60 GHz" || len(data["capacity_risk"].([]map[string]any)) != 1 {
		t.Errorf("fallback = %#v", station)
	}
	// A stale parent and a station copy must not make the reading current.
	live["ap"].Status = stats.StatusOffline
	station = report()["sta_devices"].([]map[string]any)[0]
	if station["signal"] != 0 || station["signal_source"] != nil || station["cpu"] != nil || station["ram"] != nil {
		t.Errorf("stale reading = %#v", station)
	}
	live["sta"].Wireless.Radio5GHz = &stats.RadioStats{Signal: -60}
	live["sta"].CPU = []stats.CPUCore{{Usage: 0}}
	station = report()["sta_devices"].([]map[string]any)[0]
	if station["signal"] != -60 || station["signal_source"] != "sta_rx" || station["cpu"] != 0 {
		t.Errorf("direct station reading = %#v", station)
	}
}

func TestPerformanceCountsTrafficOnceAndLabelsCapacity(t *testing.T) {
	t.Parallel()
	inventory := []reportInventoryDevice{
		{ID: 2, MAC: "sta", ParentID: 1, Platform: "wave"},
		{ID: 1, MAC: "ap", Platform: "wave"},
		{ID: 3, MAC: "cap", Platform: "airmax"},
		{ID: 4, MAC: "link", ParentID: 3, Platform: "airmax"},
		{ID: 5, MAC: "ltu", Platform: "ltu"},
		{ID: 6, MAC: "peer", ParentID: 5, Platform: "ltu"},
	}
	sample := func(kind string, tx, rx int64) *stats.DeviceStats {
		return &stats.DeviceStats{Status: stats.StatusOnline, Wireless: stats.WirelessStats{RateType: kind, TxRate: tx, RxRate: rx}}
	}
	live := map[string]*stats.DeviceStats{
		"ap": sample(stats.RateThroughput, 100, 50), "sta": sample(stats.RateThroughput, 99, 50),
		"cap": sample(stats.RateCapacity, 8000, 9000), "link": sample(stats.RateLink, 400, 600),
		"ltu": sample("", 0, 0), "peer": sample(stats.RateThroughput, 20, 10),
	}
	data := performanceReportData(time.Now(), inventory, live, nil)
	summary := getMap(data, "summary")
	site := data["site_summary"].([]map[string]any)[0]
	if summary["total_tx_rate"] != int64(120) || summary["total_rx_rate"] != int64(60) || summary["rate_samples"] != 2 ||
		summary["sta_tx_rate"] != int64(119) || summary["ap_tx_rate"] != int64(100) ||
		site["tx_rate"] != int64(120) || site["rx_rate"] != int64(60) || site["rate_samples"] != 2 {
		t.Errorf("summary = %v, site = %v", summary, site)
	}
	platforms := data["platform_breakdown"].(map[string]map[string]any)
	if wave := platforms["wave"]; wave["tx_rate"] != int64(100) || wave["metric_type"] != "throughput" {
		t.Errorf("Wave = %v", wave)
	}
	if ltu := platforms["ltu"]; ltu["tx_rate"] != int64(20) || ltu["metric_type"] != "throughput" {
		t.Errorf("LTU = %v", ltu)
	}
	if cap := platforms["airmax"]; cap["tx_rate"] != int64(8000) || cap["metric_type"] != "capacity" {
		t.Errorf("airMAX = %v", cap)
	}

	// An idle counter is a measurement. A missing counter is not.
	idle := []reportInventoryDevice{{ID: 7, MAC: "idle"}}
	live["idle"] = sample(stats.RateThroughput, 0, 0)
	if got := getMap(performanceReportData(time.Now(), idle, live, nil), "summary")["rate_samples"]; got != 1 {
		t.Errorf("idle = %v", got)
	}
	live["idle"] = sample("", 0, 0)
	if got := getMap(performanceReportData(time.Now(), idle, live, nil), "summary")["rate_samples"]; got != 0 {
		t.Errorf("missing = %v", got)
	}
}

func TestComparisonExcludesUnavailableMeasurements(t *testing.T) {
	t.Parallel()
	first := map[string]any{"rate_samples": 0, "total_tx_rate": 0, "avg_signal": 0, "online": 0}
	second := map[string]any{"rate_samples": 1, "total_tx_rate": 100, "avg_signal": -72, "online": 3, "offline": 1}
	result := compareSummary(first, second, []string{"total_tx_rate", "avg_signal", "online", "offline"})
	if len(result) != 1 || getMap(result, "online")["delta"] != 3.0 {
		t.Fatalf("missing measurements were counted as zero: %v", result)
	}
	first["rate_samples"] = 1
	if value, ok := comparisonMetric(first, "total_tx_rate"); !ok || value != 0 {
		t.Fatalf("idle counter = %v, %v", value, ok)
	}
}

func TestReportComparisonKeepsOnlyComparableChanges(t *testing.T) {
	t.Parallel()
	first := map[string]any{"report_version": 2, "summary": map[string]any{"threshold_db": 5, "total_issues": 16, "total_tx_rate": 8000, "device_count": 5}}
	second := map[string]any{"report_version": 3, "summary": map[string]any{"threshold_db": 8, "total_issues": 12, "total_tx_rate": 2000, "device_count": 6}}
	compare := func(kind string) map[string]any {
		values := compareSummary(getMap(first, "summary"), getMap(second, "summary"), []string{"threshold_db", "total_issues", "total_tx_rate", "device_count"})
		result := map[string]any{"report_type": kind, "summary": values}
		annotateReportComparison(result, first, second)
		return result
	}
	data := compare("performance")
	summary := getMap(data, "summary")
	if getString(data, "comparison_note") == "" || getMap(summary, "total_tx_rate")["delta"] != nil ||
		getMap(summary, "total_tx_rate")["report_2"] != 2000.0 || getMap(summary, "device_count")["delta"] != 1.0 {
		t.Fatalf("mixed versions = %v", data)
	}
	first["report_version"] = 3
	data = compare("chain")
	if getMap(getMap(data, "summary"), "total_issues")["delta"] != nil || getMap(getMap(data, "summary"), "threshold_db")["delta"] != 3.0 {
		t.Fatalf("different thresholds = %v", data)
	}
	getMap(first, "summary")["threshold_db"] = 8
	data = compare("rx_mismatch")
	if getMap(getMap(data, "summary"), "total_issues")["delta"] != -4.0 || getString(data, "comparison_note") != "" {
		t.Fatalf("identical rules = %v", data)
	}
}

func TestReportLastSeenPostgres(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`
		CREATE TEMP TABLE devices (
			id int,hostname text,ip_address inet,mac text,product text,firmware text,
			flavor text,platform text,parent_id int,site_id int,last_seen timestamp
		);
		CREATE TEMP TABLE sites (id int, name text,region_id int);
		CREATE TEMP TABLE regions (id int,name text);
		INSERT INTO devices (id,ip_address,mac,last_seen)
		VALUES (1,'192.0.2.1','02:00:00:00:00:01','2026-01-15 11:20:00'),
		       (2,'192.0.2.2','02:00:00:00:00:02','2026-07-15 11:20:00');
	`)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := (&API{DB: db}).loadReportInventory(context.Background())
	if err != nil || len(rows) != 2 {
		t.Fatalf("load inventory: %d rows, %v", len(rows), err)
	}
	for i, expected := range []string{"2026-01-15T19:20:00Z", "2026-07-15T18:20:00Z"} {
		if got := rows[i].LastSeen.UTC().Format(time.RFC3339); got != expected {
			t.Errorf("last seen %s, want %s", got, expected)
		}
	}
}
