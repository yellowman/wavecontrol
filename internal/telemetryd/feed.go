// Package telemetryd projects the collector's reconciled snapshot into a
// read-only fleet. It never enters the native poller or inventory database.
package telemetryd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type Feed struct {
	endpoint, token, namespace, name string
	client                           *http.Client
	mu                               sync.RWMutex
	latest                           View
	lastSize                         int64 // Used only by the single polling loop. Never retain the response body.
}

type View struct {
	Revision string    `json:"revision"`
	Enabled  bool      `json:"enabled"`
	Problem  string    `json:"problem,omitempty"`
	Updated  time.Time `json:"updated"`
	Streams  int       `json:"streams"`
	Devices  []Device  `json:"devices"`
}

func NewSource(id int, name, base, token string) (*Feed, string, error) {
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, "", errors.New("Enter an HTTP(S) base URL without credentials, query or fragment")
	}
	u.Path = strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/ui")
	u.RawPath = ""
	u.ForceQuery = false
	base = u.String()
	u.Path += "/v1/snapshot"
	u.RawQuery = "metrics=true"
	return &Feed{namespace: fmt.Sprint(id), name: name, endpoint: u.String(), token: token, latest: View{Enabled: true, Problem: "Waiting for telemetryd"},
		client: &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, base, nil
}

func (f *Feed) Run(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		f.refresh(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (f *Feed) fetch(ctx context.Context) (View, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.endpoint, nil)
	if err != nil {
		return View{}, errors.New("Invalid telemetryd request")
	}
	if f.token != "" {
		req.Header.Set("Authorization", "Bearer "+f.token)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Cache-Control", "no-cache")
	res, err := f.client.Do(req)
	if err != nil {
		return View{}, errors.New("Cannot reach telemetryd")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return View{}, fmt.Errorf("telemetryd returned HTTP %d", res.StatusCode)
	}
	// Bound the decompressed response. Never publish a partial inventory.
	const maxSize = 128 << 20
	// Size the next whole-snapshot read from the previous successful one.
	// Chunked responses lack a Content-Length. Cap speculative allocation
	// and keep the independent limit on actual decompressed bytes.
	if res.ContentLength > maxSize {
		return View{}, errors.New("Oversized telemetryd snapshot")
	}
	size := res.ContentLength
	if size <= 0 {
		size = f.lastSize
	}
	var body bytes.Buffer
	if size > 0 {
		body.Grow(int(min(size+size/8+512, 16<<20)))
	}
	n, err := body.ReadFrom(io.LimitReader(res.Body, maxSize+1))
	if err != nil || n > maxSize {
		return View{}, errors.New("Incomplete or oversized telemetryd snapshot")
	}
	var s snapshot
	if json.Unmarshal(body.Bytes(), &s) != nil || s.Summary.Generated.IsZero() || s.BNs == nil || s.RNs == nil || s.Summary.BNs != len(s.BNs) || s.Summary.RNs != len(s.RNs) {
		return View{}, errors.New("Invalid telemetryd snapshot")
	}
	if age := time.Since(s.Summary.Generated); age > 2*time.Minute || age < -2*time.Minute {
		return View{}, errors.New("Check telemetryd snapshot time and collector clock")
	}
	view, err := project(s, f.namespace, f.name)
	if err == nil {
		f.lastSize = n
	}
	return view, err
}

func (f *Feed) refresh(ctx context.Context) {
	v, err := f.fetch(ctx)
	f.mu.Lock()
	defer f.mu.Unlock()
	if err != nil {
		// Keep the last known hierarchy through an outage. Never mutate a slice
		// while an HTTP reader may still be encoding it.
		if f.latest.Problem == "" {
			rows := append([]Device(nil), f.latest.Devices...)
			for i := range rows {
				rows[i].Status = "unknown"
				rows[i].Reason = "Telemetry collector unavailable"
				rows[i].Online = false
				rows[i].Reading = Reading{}
			}
			f.latest.Devices = rows
		}
		f.latest.Problem = err.Error()
		f.latest.Streams = 0
		return
	}
	f.latest = v
}

func (f *Feed) View() View {
	if f == nil {
		return View{}
	}
	f.mu.RLock()
	defer f.mu.RUnlock()
	return f.latest
}
