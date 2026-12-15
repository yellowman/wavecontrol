package main

import "github.com/yellowman/wavecontrol/internal/stats"

type reportLink struct {
	parentID int
	station  string
}

type reportPeers map[reportLink]*stats.PeerStats

// An AP can still have a cached entry for a station that has moved.
// Only join station measurements to the current inventory parent.
func indexReportPeers(inventory []reportInventoryDevice, liveByMAC map[string]*stats.DeviceStats) reportPeers {
	index := make(reportPeers)
	for _, d := range inventory {
		live := liveByMAC[reportMAC(d.MAC)]
		if reportLiveStatus(live) != "online" {
			continue
		}
		for _, peer := range live.Peers {
			if peer == nil {
				continue
			}
			if mac := reportMAC(peer.MAC); mac != "" {
				index[reportLink{d.ID, mac}] = peer
			}
		}
	}
	return index
}

func (peers reportPeers) lookup(d reportInventoryDevice) *stats.PeerStats {
	return peers[reportLink{d.ParentID, reportMAC(d.MAC)}]
}

// Take the band and capacity from the radio that supplied the reading.
// Prefer station receive levels on any active band over AP receive levels.
func reportStationRadio(w stats.WirelessStats, peer *stats.PeerStats) reportRadioMetric {
	var uplink reportRadioMetric
	if peer != nil {
		for _, entry := range getPeerRadioEntries(peer) {
			r := entry.r
			if !r.Active && r != peer.RadioLTU {
				continue
			}
			apRX, staRX := entry.receiverLevels(peer)
			metric := reportRadioMetric{Band: entry.name}
			if r.Capacity != nil {
				metric.Capacity = r.Capacity.Combined
			}
			if validReportSignal(staRX) {
				metric.Signal, metric.HasSignal, metric.Source = staRX, true, "sta_rx"
				return metric
			}
			if !uplink.HasSignal && (validReportSignal(apRX) || uplink.Band == "") {
				metric.Signal, metric.HasSignal = apRX, validReportSignal(apRX)
				if metric.HasSignal {
					metric.Source = "ap_rx"
				}
				uplink = metric
			}
		}
	}
	// A directly polled station measures its own receive level.
	direct := reportPrimaryRadio(w)
	if direct.HasSignal {
		direct.Source = "sta_rx"
		return direct
	}
	if uplink.Band != "" {
		return uplink
	}
	return direct
}

type reportHardware struct {
	cpu, ram       int
	hasCPU, hasRAM bool
	highTemp       bool
}

func reportHardwareReadings(live *stats.DeviceStats, peer *stats.PeerStats) reportHardware {
	var h reportHardware
	switch {
	case len(live.CPU) > 0:
		h.cpu, h.hasCPU = live.CPU[0].Usage, true
	case live.CPUUsage > 0:
		h.cpu, h.hasCPU = int(live.CPUUsage), true
	case peer != nil && len(peer.CPU) > 0:
		h.cpu, h.hasCPU = peer.CPU[0].Usage, true
	}
	switch {
	case live.RAM.Usage > 0 || (live.RAM.Total > 0 && live.MemUsage == 0):
		h.ram, h.hasRAM = live.RAM.Usage, true
	case live.MemUsage > 0:
		h.ram, h.hasRAM = int(live.MemUsage), true
	case peer != nil && (peer.RAM.Usage > 0 || peer.RAM.Total > 0):
		h.ram, h.hasRAM = peer.RAM.Usage, true
	}
	h.highTemp = live.Temperature.CPU > 70 || live.Temperature.Board > 70 || (peer != nil && peer.Temperature > 70)
	return h
}
