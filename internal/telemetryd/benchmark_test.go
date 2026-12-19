package telemetryd

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"testing"
	"time"
)

type fixtureTransport []byte

func (body fixtureTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
}

// Exercise the whole decode and projection pass without network or disk I/O.
func BenchmarkSnapshot(b *testing.B) {
	s := snapshot{BNs: []node{{ID: "parent", State: "online_observed"}}, RNs: []node{}}
	for i := 0; i < 80; i++ {
		n := node{ID: strconv.Itoa(i), Parent: "parent", State: "online_observed"}
		for j := 0; j < 200; j++ {
			n.Metrics = append(n.Metrics, metric{Path: "/connections/connection/radios/radio/state/rx-signal-level/avg", Source: "parent", Text: "-62", Age: float64(200 - j), Keys: metricKeys{RadioID: strconv.Itoa(j % 4)}})
		}
		s.RNs = append(s.RNs, n)
	}
	s.Summary.BNs, s.Summary.RNs, s.Summary.Generated = len(s.BNs), len(s.RNs), time.Now()
	data, err := json.Marshal(s)
	if err != nil {
		b.Fatal(err)
	}
	f, _, _ := NewSource(1, "lab", "https://example.org", "")
	f.client.Transport = fixtureTransport(data)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		v, err := f.fetch(context.Background())
		if err != nil || len(v.Devices) != 81 || len(v.Devices[1].Radios) != 4 {
			b.Fatal(err)
		}
	}
}
