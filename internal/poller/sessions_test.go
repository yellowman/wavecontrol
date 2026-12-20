package poller

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yellowman/wavecontrol/internal/airmax"
	"github.com/yellowman/wavecontrol/internal/stats"
)

// The mock radio closes every TCP connection. A new transport for each
// poll must still be able to read the AP without another login.
func TestRadioSessionsAcrossConnections(t *testing.T) {
	for _, kind := range []string{"wave", "airmax"} {
		t.Run(kind, func(t *testing.T) {
			var logins, reads, fault atomic.Int32
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Connection", "close")
				switch r.URL.Path {
				case "/api/v1.0/user/login", "/api/auth":
					n := logins.Add(1)
					if kind == "wave" {
						w.Header().Set("X-Auth-Token", fmt.Sprint(n))
					} else {
						http.SetCookie(w, &http.Cookie{Name: "AIROS_SESSIONID", Value: fmt.Sprint(n), Path: "/", Secure: true})
					}
					fmt.Fprint(w, "{}")
				case "/api/v1.0/statistics", "/status.cgi":
					reads.Add(1)
					got := r.Header.Get("X-Auth-Token")
					if c, e := r.Cookie("AIROS_SESSIONID"); e == nil {
						got = c.Value
					}
					if got != fmt.Sprint(logins.Load()) {
						t.Errorf("wrong login for status request")
						w.WriteHeader(401)
						return
					}
					switch fault.Load() {
					case 1:
						w.WriteHeader(503)
						return
					case 2:
						fault.Store(0)
						w.WriteHeader(401)
						return
					case 3:
						fault.Store(0)
						fmt.Fprint(w, "<html><form action='/login.cgi'></form></html>")
						return
					case 4:
						w.WriteHeader(403)
						return
					}
					if kind == "wave" {
						fmt.Fprint(w, "[{}]")
					} else {
						fmt.Fprint(w, "{\"host\":{}}")
					}
				default:
					t.Errorf("unexpected request %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer srv.Close()
			p := &Poller{}
			job := pollJob{DeviceID: 1, IP: strings.TrimPrefix(srv.URL, "https://"), Platform: kind, Username: "operator", Password: "test"}
			poll := func() error {
				s := p.sessions.acquire(sessionTarget{id: job.DeviceID}, job, nil)
				defer s.mu.Unlock()
				tr := srv.Client().Transport.(*http.Transport).Clone()
				defer tr.CloseIdleConnections()
				if kind == "airmax" {
					c := airmax.NewClientWithTransport(job.IP, 3*time.Second, tr)
					_, _, err := s.air.Read(c, func() error { return c.Login(job.Username, job.Password) })
					return err
				}
				c := &http.Client{Transport: tr, Timeout: 3 * time.Second}
				_, _, err := p.waveStats(s, c, srv.URL, func() (string, error) { return p.login(c, srv.URL, job.Username, job.Password) })
				return err
			}
			var wg sync.WaitGroup
			for i := 0; i < 6; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					if err := poll(); err != nil {
						t.Error(err)
					}
				}()
			}
			wg.Wait()
			if logins.Load() != 1 || reads.Load() != 6 {
				t.Fatalf("logins=%d reads=%d", logins.Load(), reads.Load())
			}
			fault.Store(1)
			if poll() == nil {
				t.Fatal("expected server failure")
			}
			fault.Store(0)
			if err := poll(); err != nil || logins.Load() != 1 {
				t.Fatal("server failure caused a login", err)
			}
			for _, code := range []int32{2, 3} {
				fault.Store(code)
				if err := poll(); err != nil || logins.Load() != code {
					t.Fatalf("failed to renew expired login: %v, count=%d", err, logins.Load())
				}
			}
			job.Password = "changed"
			if err := poll(); err != nil || logins.Load() != 4 {
				t.Fatal("retained login after credential change", err)
			}
			fault.Store(4)
			if poll() == nil || logins.Load() != 5 {
				t.Fatal("persistent rejection must stop after one renewal")
			}
		})
	}
}

func TestSessionIsolationAndCleanup(t *testing.T) {
	var cache pollSessions
	job := pollJob{IP: "192.0.2.3", MAC: "02:00:00:00:00:01"}
	key := sessionTarget{id: 15}
	first := cache.acquire(key, job, nil)
	first.token = "local"
	first.mu.Unlock()
	other := cache.acquire(sessionTarget{id: 15, drilldown: job.IP}, job, nil)
	if other.token != "" {
		t.Fatal("shared across poll sources")
	}
	other.mu.Unlock()
	job.MAC = "02:00:00:00:00:02"
	moved := cache.acquire(key, job, nil)
	if moved.token != "" {
		t.Fatal("shared across devices")
	}
	moved.token = "new"
	moved.mu.Unlock()
	changed := cache.acquire(key, job, []Credential{{Username: "new"}})
	if changed.token != "" {
		t.Fatal("ignored fallback credential change")
	}
	cache.prune(time.Now().Add(time.Hour))
	if len(cache.entries) != 1 {
		t.Fatal("unexpected eviction of active poll")
	}
	changed.mu.Unlock()
	cache.prune(time.Now().Add(time.Hour))
	if len(cache.entries) != 0 {
		t.Fatal("stale login retained")
	}
}

func TestDrilldownConnections(t *testing.T) {
	var live, opened, logins atomic.Int32
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1.0/user/login":
			logins.Add(1)
			w.Header().Set("X-Auth-Token", "test-login")
		case "/api/v1.0/statistics":
			if r.Header.Get("X-Auth-Token") != "test-login" {
				t.Error("missing authentication")
			}
			fmt.Fprint(w, "[{}]")
		default:
			fmt.Fprint(w, "{}")
		}
	}))
	srv.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		switch state {
		case http.StateNew:
			live.Add(1)
			opened.Add(1)
		case http.StateClosed:
			live.Add(-1)
		}
	}
	srv.StartTLS()
	defer srv.Close()
	p := &Poller{store: stats.NewStore()}
	for i := 0; i < 5; i++ {
		if err := p.pollDrilldownHost(strings.TrimPrefix(srv.URL, "https://"), "operator", "example", 3); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(2 * time.Second)
		for live.Load() != 0 && time.Now().Before(deadline) {
			time.Sleep(time.Millisecond)
		}
		if live.Load() != 0 {
			t.Fatal("poll left an idle socket")
		}
	}
	if logins.Load() != 1 || opened.Load() != 5 {
		t.Fatalf("logins=%d connections=%d", logins.Load(), opened.Load())
	}
}
