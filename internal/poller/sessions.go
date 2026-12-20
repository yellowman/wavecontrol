package poller

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/yellowman/wavecontrol/internal/airmax"
)

// Keep only authentication state between polls. Each worker releases the
// transport when its poll finishes, so idle sockets do not scale with AP count.
type pollSessions struct {
	mu      sync.Mutex
	entries map[sessionTarget]*pollSession
}

type sessionTarget struct {
	id        int64
	drilldown string // custom hosts are independent of inventory credentials
}

type pollSession struct {
	mu             sync.Mutex
	used           time.Time // guarded by pollSessions.mu
	identity       [32]byte
	waveURL, token string
	air            airmax.StatusSession
}

// Serialize a manual refresh with a scheduled poll of the same radio. Bind
// authentication to the current endpoint and credential set without keeping
// another copy of the passwords.
func (c *pollSessions) acquire(key sessionTarget, job pollJob, creds []Credential) *pollSession {
	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[sessionTarget]*pollSession)
	}
	s := c.entries[key]
	if s == nil {
		s = &pollSession{}
		c.entries[key] = s
	}
	s.used = time.Now()
	c.mu.Unlock()
	s.mu.Lock()
	h := sha256.New()
	fmt.Fprintf(h, "%q %q %q %q %q", job.IP, job.MAC, job.Platform, job.Username, job.Password)
	for _, cred := range creds {
		fmt.Fprintf(h, " %q %q", cred.Username, cred.Password)
	}
	var id [32]byte
	h.Sum(id[:0])
	if s.identity != id {
		s.clear()
		s.identity = id
	}
	return s
}

func (s *pollSession) clear() {
	s.token, s.waveURL = "", ""
	s.air = airmax.StatusSession{}
}

func (c *pollSessions) prune(now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, s := range c.entries {
		if now.Sub(s.used) > 15*time.Minute && s.mu.TryLock() {
			delete(c.entries, k)
			s.mu.Unlock()
		}
	}
}

// Return an empty token only on login failure. A failed statistics request
// keeps the current session unless the radio explicitly rejects it.
func (p *Poller) waveStats(s *pollSession, client *http.Client, baseURL string, login func() (string, error)) (string, []byte, error) {
	if s.token != "" && s.waveURL == baseURL {
		data, err := p.fetchStats(client, baseURL, s.token)
		if !errors.Is(err, errSessionExpired) {
			return s.token, data, err
		}
	}
	s.token, s.waveURL = "", ""
	token, err := login()
	if err != nil {
		return "", nil, err
	}
	data, err := p.fetchStats(client, baseURL, token)
	if err == nil {
		s.token, s.waveURL = token, baseURL
	}
	return token, data, err
}
