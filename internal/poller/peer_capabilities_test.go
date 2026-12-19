package poller

import (
	"github.com/yellowman/wavecontrol/internal/airmax"
	"testing"
)

func TestUnknownRadioIDAndPeerGain(t *testing.T) {
	raw := []byte(`[{"wireless":{"radios":[{"id":"sector-2","frequency":6100,"channelWidth":40}],
 "peers":[{"common":{"identification":{"mac":"02:00:00:00:00:01","model":"Unlisted"}},
 "local":[{"id":"sector-2","connected":true}],
 "remote":[{"id":"sector-2","antenna":{"gain":19.5},"linkQuality":{"signal":-61}}]}]}}]`)
	for _, enabled := range []bool{false, true} {
		p := &Poller{waveMLOMultiRadio: enabled}
		ds, peers := p.parseStats(raw, "wave")
		r := ds.Wireless.Radio6GHz
		if r == nil || r.Frequency != 6100 || r.ChannelWidth != 40 || len(peers) != 1 {
			t.Fatalf("missing radio or peer with MLO=%t", enabled)
		}
		pr := peers[0].Radio6GHz
		if pr == nil || pr.RemoteAntennaGain != 19.5 || pr.RemoteSignal != -61 {
			t.Fatal(pr)
		}
	}
}
func TestAirMAXRemoteGain(t *testing.T) {
	p := &Poller{}
	ds := &airmax.Status{Stations: []airmax.Station{{MAC: "02:00:00:00:00:01", Remote: &airmax.RemoteInfo{AntennaGain: 23}}}}
	peers := p.convertAirMAXPeers(ds)
	if len(peers) != 1 || peers[0].Radio5GHz.RemoteAntennaGain != 23 {
		t.Fatal(peers)
	}
}
