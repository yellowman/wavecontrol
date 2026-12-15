package main

import (
	"slices"
	"sort"
	"time"

	"github.com/yellowman/wavecontrol/internal/stats"
)

// Diagnostic reports share the same inventory and link identities. A peer
// can advertise a service IP that differs from its management address.
func diagnosticReportData(kind string, threshold int, inventory []reportInventoryDevice, liveByMAC map[string]*stats.DeviceStats) map[string]any {
	inventoryByMAC := make(map[string]reportInventoryDevice, len(inventory))
	for _, device := range inventory {
		if mac := reportMAC(device.MAC); mac != "" {
			inventoryByMAC[mac] = device
		}
	}
	report := diagnosticReport{threshold: threshold, issues: make([]map[string]any, 0)}
	covered := 0
	for _, device := range inventory {
		live := liveByMAC[reportMAC(device.MAC)]
		if live == nil {
			continue
		}
		covered++
		if reportLiveStatus(live) != "online" {
			continue
		}
		device.fillIdentity(live.Hostname, live.IP)
		if kind == "chain" {
			report.checkDeviceRadios(device, live.Wireless)
		}
		for _, peer := range live.Peers {
			if peer == nil {
				continue
			}
			sta := inventoryByMAC[reportMAC(peer.MAC)]
			if sta.ParentID != 0 && sta.ParentID != device.ID {
				// A cached peer list on the previous AP can outlive a move.
				continue
			}
			if sta.MAC == "" {
				sta.MAC = peer.MAC
			}
			sta.fillIdentity(peer.Hostname, peer.IP)
			if sta.Site == "" {
				sta.Site = device.Site
			}
			for _, entry := range getPeerRadioEntries(peer) {
				if kind == "chain" {
					r := entry.r
					remote, noise := r.RemoteSignalPerChain, r.RemoteNoiseFloor
					if len(remote) == 0 && peerSummaryMatchesRadio(peer, r) {
						remote, noise = peer.RemoteSignalPerChain, peer.RemoteNoiseFloor
					}
					report.checkChains(sta, &device, entry.name,
						sanitizeReportSignalChains(r.SignalPerChain, r.NoiseFloor),
						sanitizeReportSignalChains(remote, noise))
				} else {
					apRX, staRX := entry.receiverLevels(peer)
					report.checkReceiveLevels(device, sta, entry.name, apRX, staRX)
				}
			}
		}
	}

	rank := "spread_db"
	if kind == "rx_mismatch" {
		rank = "delta_db"
	}
	sort.SliceStable(report.issues, func(i, j int) bool {
		a, b := report.issues[i], report.issues[j]
		if left, right := getInt64(a, rank), getInt64(b, rank); left != right {
			return left > right
		}
		for _, key := range []string{"hostname", "ap_hostname", "sta_hostname", "mac", "band"} {
			if left, right := getString(a, key), getString(b, key); left != right {
				return left < right
			}
		}
		return false
	})

	data := baseReportData(kind, time.Now().UTC())
	data["summary"] = report.summary(kind)
	data["coverage"] = reportCoverage(len(inventory), covered, report.samples)
	data["issues"] = report.issues
	return data
}

func (d *reportInventoryDevice) fillIdentity(hostname, ip string) {
	if d.Hostname == "" {
		d.Hostname = hostname
	}
	if d.IP == "" {
		d.IP = ip
	}
}

// Wave copies the main radio onto the peer. Older airMAX and LTU peers
// may report station chains only at this level.
func peerSummaryMatchesRadio(peer *stats.PeerStats, r *stats.PeerRadioStats) bool {
	if r.ID == "main" {
		return true
	}
	if r.ID == "backup" {
		return false
	}
	return r == peer.RadioLTU || (r == peer.Radio5GHz && peer.Radio60GHz == nil && peer.Radio6GHz == nil && peer.RadioLTU == nil)
}

type diagnosticReport struct {
	threshold int
	samples   int
	issues    []map[string]any
}

func (report *diagnosticReport) checkDeviceRadios(device reportInventoryDevice, w stats.WirelessStats) {
	for _, entry := range []struct {
		label string
		radio *stats.RadioStats
	}{
		{"60 GHz", w.Radio60GHz}, {"6 GHz", w.Radio6GHz}, {"5 GHz", w.Radio5GHz}, {"LTU", w.RadioLTU},
	} {
		r := entry.radio
		// The AP's peer record already includes both ends of this link.
		// The station copy can also be older than that peer record.
		if r == nil || r.PeerDerived {
			continue
		}
		report.checkChains(device, nil, radioBandLabel(r, entry.label),
			sanitizeReportSignalChains(r.SignalPerChain, r.NoiseFloor), nil)
	}
}

func (report *diagnosticReport) checkChains(device reportInventoryDevice, ap *reportInventoryDevice, band string, local, remote []int) {
	if len(local) < 2 && len(remote) < 2 {
		return
	}
	report.samples++
	apSpread, staSpread := signalChainSpread(local), signalChainSpread(remote)
	side := chainMismatchSide(apSpread, staSpread, report.threshold)
	if side == "none" {
		return
	}
	row := map[string]any{
		"scope": "device", "mismatch_side": "device", "band": band,
		"hostname": device.DisplayName(), "ip": device.IP, "site": device.Site, "mac": device.MAC,
		"affected_ip": device.IP, "parent_hostname": "", "parent_ip": "",
		"ap_chains": local, "sta_chains": remote,
		"spread_db": max(apSpread, staSpread),
	}
	if ap != nil {
		row["scope"], row["mismatch_side"] = "peer", side
		row["parent_hostname"], row["parent_ip"] = ap.DisplayName(), ap.IP
		if device.IP == "" {
			row["affected_ip"] = ap.IP
		}
	} else {
		row["sta_chains"] = []int{}
	}
	if len(local) >= 2 {
		row["ap_spread_db"] = apSpread
	}
	if len(remote) >= 2 {
		row["sta_spread_db"] = staSpread
	}
	if len(local) > 0 {
		row["ap_min_signal"], row["ap_max_signal"] = slices.Min(local), slices.Max(local)
	}
	if len(remote) > 0 {
		row["sta_min_signal"], row["sta_max_signal"] = slices.Min(remote), slices.Max(remote)
	}
	report.issues = append(report.issues, row)
}

func (report *diagnosticReport) checkReceiveLevels(ap, sta reportInventoryDevice, band string, apRX, staRX int) {
	if !validReportSignal(apRX) || !validReportSignal(staRX) {
		return
	}
	report.samples++
	delta, stronger := apRX-staRX, "ap_rx"
	if delta < 0 {
		delta, stronger = -delta, "sta_rx"
	}
	if delta <= report.threshold {
		return
	}
	affectedIP := sta.IP
	if affectedIP == "" {
		affectedIP = ap.IP
	}
	report.issues = append(report.issues, map[string]any{
		"band": band, "site": sta.Site, "mac": sta.MAC, "affected_ip": affectedIP,
		"ap_hostname": ap.DisplayName(), "ap_ip": ap.IP, "ap_rx": apRX,
		"sta_hostname": sta.DisplayName(), "sta_ip": sta.IP, "sta_rx": staRX,
		"delta_db": delta, "stronger_side": stronger,
	})
}

func (report *diagnosticReport) summary(kind string) map[string]any {
	summary := map[string]any{"threshold_db": report.threshold, "total_issues": len(report.issues)}
	if kind == "chain" {
		counts := make(map[string]int)
		for _, issue := range report.issues {
			counts[getString(issue, "mismatch_side")]++
		}
		summary["device_issues"] = counts["device"]
		summary["peer_issues"] = len(report.issues) - counts["device"]
		summary["ap_only_issues"], summary["sta_only_issues"], summary["both_issues"] = counts["ap_only"], counts["sta_only"], counts["both"]
	} else {
		apStronger := 0
		for _, issue := range report.issues {
			if issue["stronger_side"] == "ap_rx" {
				apStronger++
			}
		}
		summary["ap_stronger_issues"], summary["sta_stronger_issues"] = apStronger, len(report.issues)-apStronger
	}
	return summary
}
