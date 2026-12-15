package poller

import (
	"encoding/json"
	"testing"

	"github.com/yellowman/wavecontrol/internal/airmax"
	"github.com/yellowman/wavecontrol/internal/stats"
)

func TestHistoryExcludesCapacityAndDuplicateLinkRates(t *testing.T) {
	t.Parallel()
	p := &Poller{}
	store := stats.NewStore()
	add := func(ip string, ap *stats.DeviceStats, peers []*stats.PeerStats) {
		store.Update(ip, ap)
		store.UpdatePeers(ap.MAC, ip, peers)
	}
	var status airmax.Status
	err := json.Unmarshal([]byte(`{
        "wireless":{"mode":"ap-ptmp","apmac":"02:00:00:00:00:01","polling":{"dcap":100000,"ucap":30000}},
        "stations":[{"mac":"02:00:00:00:00:02","tx_rate":154,"rx_rate":112}]
    }`), &status)
	if err != nil {
		t.Fatal(err)
	}
	ap, peers := p.convertAirMAXStats(&status), p.convertAirMAXPeers(&status)
	if ap.Wireless.RateType != stats.RateCapacity || ap.Wireless.TxRate != 100000000 || len(peers) != 1 ||
		peers[0].RateType != stats.RateLink || peers[0].TxRate != 154000000 {
		t.Fatalf("rate sources not preserved: %#v, %#v", ap.Wireless, peers)
	}
	add("192.0.2.1", ap, peers)
	store.RecordThroughputSample()

	ap, peers = p.parseStats([]byte(`[{
        "device":{"mac":"02:00:00:00:00:03"},
        "wireless":{
            "linkQuality":{"counters":{"txRate":950,"rxRate":200}},
            "peers":[{"common":{"identification":{"mac":"02:00:00:00:00:04"},"counters":{"txRate":945,"rxRate":198}}}]
        }
    }]`), "wave")
	add("192.0.2.3", ap, peers)
	ap, peers = p.parseStats([]byte(`[{
        "device":{"mac":"02:00:00:00:00:05"},
        "wireless":{
            "peers":[{"common":{"identification":{"mac":"02:00:00:00:00:06"},"counters":{"txRate":50,"rxRate":100}}}]
        }
    }]`), "ltu")
	add("192.0.2.5", ap, peers)
	store.RecordThroughputSample()
	store.SetOfflineByMAC(ap.MAC, "192.0.2.5", "offline")
	store.RecordThroughputSample()
	samples := store.GetThroughputHistory()
	if len(samples) != 3 || samples[0].RateSamples != 0 || samples[0].TxRate != 0 || samples[0].RxRate != 0 ||
		samples[1].TxRate != 1000 || samples[1].RxRate != 300 || samples[1].RateSamples != 2 ||
		samples[2].TxRate != 950 || samples[2].RxRate != 200 || samples[2].RateSamples != 1 {
		t.Fatalf("history = %+v", samples)
	}
}
