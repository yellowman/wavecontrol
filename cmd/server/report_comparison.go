package main

import "slices"

// Saved reports from older releases may omit metrics. A missing count,
// an unmeasured average and an explicit zero have different meanings.
func comparisonMetric(row map[string]any, key string) (float64, bool) {
	switch row[key].(type) {
	case int, int64, float64:
	default:
		return 0, false
	}
	value := getFloat64(row, key)
	switch key {
	case "avg_signal":
		return value, value < 0 && value > -120
	case "total_tx_rate", "total_rx_rate":
		return value, row["rate_samples"] == nil || getInt64(row, "rate_samples") > 0
	}
	return value, true
}

func compareSummary(old, current map[string]any, keys []string) map[string]any {
	result := make(map[string]any)
	for _, key := range keys {
		a, okA := comparisonMetric(old, key)
		b, okB := comparisonMetric(current, key)
		if okA && okB {
			result[key] = map[string]any{"report_1": a, "report_2": b, "delta": b - a}
		}
	}
	return result
}

// Keep both captured values visible when the definition changed. A
// numerical delta in those cases could suggest a change in the network.
func annotateReportComparison(result, first, second map[string]any) {
	oldA, oldB := getInt64(first, "report_version") < 3, getInt64(second, "report_version") < 3
	mixed := oldA != oldB
	suppress := func(section string, keys ...string) {
		for key, entry := range getMap(result, section) {
			if key == "threshold_db" || (len(keys) > 0 && !slices.Contains(keys, key)) {
				continue
			}
			if item, ok := entry.(map[string]any); ok {
				item["delta"] = nil
			}
		}
	}
	switch getString(result, "report_type") {
	case "performance":
		if mixed {
			result["comparison_note"] = "The snapshots use different traffic and signal calculations. A dash marks changes that cannot be compared."
			suppress("summary", "total_tx_rate", "total_rx_rate", "avg_signal")
			suppress("coverage", "signal_samples")
			suppress("signal_quality")
		} else if oldA {
			result["comparison_note"] = "Both saved rate totals can include radio capacity and both ends of a link."
		}
	case "health":
		if mixed {
			result["comparison_note"] = "The snapshots use different signal and hardware measurements. A dash marks changes that cannot be compared."
			suppress("link_quality")
			suppress("system_health")
			suppress("coverage", "signal_samples")
		}
	case "chain", "rx_mismatch":
		thresholdA, okA := comparisonMetric(getMap(first, "summary"), "threshold_db")
		thresholdB, okB := comparisonMetric(getMap(second, "summary"), "threshold_db")
		if mixed || !okA || !okB || thresholdA != thresholdB {
			result["comparison_note"] = "The diagnostic rules or thresholds differ or are unavailable. Finding counts are shown without a change value."
			suppress("summary")
		} else if oldA && getString(result, "report_type") == "chain" {
			result["comparison_note"] = "These older snapshots can count a peer measurement again as a device finding."
		}
	}
}
