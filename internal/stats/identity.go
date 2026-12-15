package stats

import (
	"errors"
	"slices"
	"sync"
	"time"
)

// IdentityMismatch describes a poll that reached a different radio at the
// inventory IP. Observations belong to this process, never to a saved report.
type IdentityMismatch struct {
	DeviceID     int64     `json:"device_id"`
	ExpectedMAC  string    `json:"expected_mac"`
	ObservedMACs []string  `json:"observed_macs"`
	ObservedIP   string    `json:"observed_ip"`
	Source       string    `json:"source,omitempty"`
	ObservedAt   time.Time `json:"observed_at"`
	LastError    string    `json:"last_error,omitempty"`
}

type IdentityWarnings struct {
	mu   sync.RWMutex
	byID map[int64]IdentityMismatch
}

func (w *IdentityWarnings) Record(m IdentityMismatch) {
	if m.DeviceID <= 0 || m.ExpectedMAC == "" || m.ObservedIP == "" || len(m.ObservedMACs) == 0 {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.byID == nil {
		w.byID = make(map[int64]IdentityMismatch)
	}
	m.ObservedMACs = slices.Clone(m.ObservedMACs)
	w.byID[m.DeviceID] = m
}

func (w *IdentityWarnings) Get(id int64) *IdentityMismatch {
	w.mu.RLock()
	defer w.mu.RUnlock()
	m, ok := w.byID[id]
	if !ok {
		return nil
	}
	m.ObservedMACs = slices.Clone(m.ObservedMACs)
	return &m
}

func (w *IdentityWarnings) Clear(id int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.byID, id)
}

var ErrIdentityChanged = errors.New("identity observation changed")

// CommitIfCurrent replaces the old row lock on the warning. Only the final
// commit needs to exclude a concurrent poll. Live stats use a separate lock.
func (w *IdentityWarnings) CommitIfCurrent(m IdentityMismatch, commit func() error) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	current, ok := w.byID[m.DeviceID]
	if !ok || current.ExpectedMAC != m.ExpectedMAC || current.ObservedIP != m.ObservedIP ||
		!current.ObservedAt.Equal(m.ObservedAt) || current.Source != m.Source || !slices.Equal(current.ObservedMACs, m.ObservedMACs) {
		return ErrIdentityChanged
	}
	if err := commit(); err != nil {
		return err
	}
	delete(w.byID, m.DeviceID)
	return nil
}
