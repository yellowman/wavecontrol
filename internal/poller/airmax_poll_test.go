package poller

import (
	"encoding/json"
	"testing"

	"github.com/yellowman/wavecontrol/internal/airmax"
	"github.com/yellowman/wavecontrol/internal/stats"
)

func TestAirMAXStationChannels(t *testing.T) {
	t.Parallel()
	const sample = `{
		"wireless":{"mode":"ap-ptmp", "apmac":"02:00:00:00:00:01", "frequency":2432},
		"stations":[
			{"mac":"02:00:00:00:00:02", "signal":-76},
			{"mac":"02:00:00:00:00:03", "signal":-72, "frequency":"2437"},
			{"mac":"02:00:00:00:00:04", "signal":-74, "txfrequency":2412000}
		]
	}`
	var status airmax.Status
	if err := json.Unmarshal([]byte(sample), &status); err != nil {
		t.Fatal(err)
	}
	p := &Poller{}
	ap := p.convertAirMAXStats(&status)
	if radio := ap.Wireless.Radio5GHz; radio == nil || radio.Frequency != 2432 || radio.Name != "2.4 GHz" {
		t.Fatalf("AP radio = %+v", radio)
	}
	peers := p.convertAirMAXPeers(&status)
	store := stats.NewStore()
	store.Update("192.0.2.1", ap)
	store.UpdatePeers(ap.MAC, "192.0.2.1", peers)
	for i, want := range []int{2432, 2437, 2412} {
		sta := store.GetByMAC(status.Stations[i].MAC)
		if sta == nil || sta.Wireless.Radio5GHz == nil {
			t.Fatalf("missing station radio %d", i)
		}
		if got := sta.Wireless.Radio5GHz.Frequency; got != want {
			t.Errorf("station %d frequency = %d MHz, want %d", i, got, want)
		}
	}
}
