package telemetryd

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSnapshot(t *testing.T) {
	s := snapshot{BNs: []node{{ID: "A", State: "online_observed"}}, RNs: []node{{ID: "R", Parent: "A", State: "online_observed", Metrics: []metric{
		{Path: "/connections/connection/state/dl-snr", Source: "B", Text: "88"},
		{Path: "/connections/connection/state/dl-snr", Source: "A", Text: "34", Age: 3},
		{Path: "/connections/connection/state/dl-snr", Source: "A", Text: "32", Age: 1},
		{Path: "/connections/connection/state/ul-snr", Text: "20", Age: 121},
		{Path: "/connections/connection/radios/radio/state/rx-signal-level/avg", Keys: metricKeys{RadioID: "1"}, Text: "-59"},
		{Path: "/connections/connection/radios/radio/state/rx-signal-level/avg", Keys: metricKeys{RadioID: "2"}, Text: "-65"},
		{Path: "/connections/connection/radios/radio/state/operating-frequency", Keys: metricKeys{RadioID: "2"}, Text: "3560000"},
		{Path: "/connections/connection/secret", Text: "redacted"},
	}}}}
	s.Summary.Generated = time.Now()
	s.Summary.BNs = 1
	s.Summary.RNs = 1
	ch := make(chan int, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/v1/snapshot?metrics=true" || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("unexpected request")
		}
		switch <-ch {
		case 302:
			http.Redirect(w, r, "/unexpected", 302)
		case 500:
			http.Error(w, "redacted", 500)
		default:
			json.NewEncoder(w).Encode(s)
		}
	}))
	defer server.Close()
	f, base, err := NewSource(1, "east", server.URL+"/ui/", "fixture")
	if err != nil || base != server.URL {
		t.Fatal(err)
	}
	refresh := func(status int) View { ch <- status; f.refresh(context.Background()); return f.View() }
	v := refresh(200)
	if v.Problem != "" || len(v.Devices) != 2 {
		t.Fatal(v.Problem)
	}
	d := v.Devices[1]
	if d.ID >= 0 || d.Parent != v.Devices[0].ID || *d.DL != 32 || d.UL != nil || *d.RX != -65 || d.Radios[1].Frequency != 3560 || len(d.Samples) != 4 {
		t.Fatal(d)
	}
	data, _ := json.Marshal(v)
	if strings.Contains(string(data), "redacted") || strings.Contains(string(data), "metrics") {
		t.Fatal("raw metrics leaked")
	}
	for _, status := range []int{302, 500} {
		bad := refresh(status)
		if bad.Problem == "" || bad.Devices[1].Status != "unknown" || bad.Devices[1].DL != nil || !v.Devices[1].Online {
			t.Fatal("outage")
		}
	}
	if !refresh(200).Devices[1].Online {
		t.Fatal("recovery")
	}
	other, _ := project(s, "2", "west")
	if other.Devices[1].ID == d.ID || other.Devices[1].Parent == d.Parent {
		t.Fatal("source collision")
	}
}

func TestRadioResources(t *testing.T) {
	d := Device{Online: true, Role: "ap"}
	d.mapMetrics([]metric{
		{Path: "/platform/state/part-no", Text: "P1"},
		{Path: "/interfaces/interface/ethernet/state/negotiated-port-speed", Keys: metricKeys{Interface: "ex1"}, Text: "SPEED_10GB"},
		{Path: "/connections/global/state/resource-utilization/total/avg", Text: "0"},
		{Path: "/system/clock/state/gps/lock-status", Text: "3", Age: 130},
	})
	if d.Part != "P1" || d.Ports["ex1"] != "10GB" || *d.Utilization != 0 || d.GPSLock != "" {
		t.Fatal(d)
	}
}

func TestSnapshotResourceKeysAndOrdering(t *testing.T) {
	var metrics []metric
	if err := json.Unmarshal([]byte(`[
 {"base_path":"/radios/radio/state/operating-frequency","keys":{"radio-id":"1","extra":"unused"},"value_text":"5140000","age_seconds":4},
 {"base_path":"/radios/radio/state/operating-frequency","keys":{"id":"1"},"value_text":"5700000","age_seconds":1},
 {"base_path":"/radios/radio/state/operating-frequency","keys":{"radio_id":"1"},"value_text":"5820000","age_seconds":1},
 {"base_path":"/interfaces/interface/subinterfaces/subinterface/ipv4/addresses/address/state/prefix-length","keys":{"interface_name":"in-backhaul","address_ip":"192.0.2.42"},"value_text":"24"},
 {"base_path":"/platform/components/component/state/model-name","keys":{"component_name":"sys"},"value_text":"Radio"}
 ]`), &metrics); err != nil {
		t.Fatal(err)
	}
	d := Device{Role: "ap", Online: true}
	d.mapMetrics(metrics)
	if len(d.Radios) != 1 || d.Radios[0].Frequency != 5700 || d.IP != "192.0.2.42" || d.Model != "Radio" || metrics[0].Age != 4 {
		t.Fatal(d)
	}
}
