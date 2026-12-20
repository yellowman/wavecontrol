package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/cambium"
	"github.com/yellowman/wavecontrol/internal/secrets"
)

type pmpSource struct {
	id            int
	ip, community string
	cancel        context.CancelFunc
	rows          []cambium.Device
}
type pmpFleet struct {
	ctx      context.Context
	db       *sql.DB
	keys     *secrets.Manager
	mu       sync.RWMutex
	sources  map[int]*pmpSource
	slots    chan struct{}
	revision uint64
	poll     func(context.Context, int, string, string) ([]cambium.Device, error)
}

func newPMP(ctx context.Context, db *sql.DB, keys *secrets.Manager) (*pmpFleet, error) {
	f := &pmpFleet{ctx: ctx, db: db, keys: keys, sources: map[int]*pmpSource{}, slots: make(chan struct{}, 8), poll: cambium.Poll}
	rows, err := db.QueryContext(ctx, `SELECT id,host(ip),community FROM cambium_aps`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		s := new(pmpSource)
		var cipher string
		if err := rows.Scan(&s.id, &s.ip, &cipher); err != nil {
			return nil, err
		}
		s.community, err = keys.Decrypt(cipher)
		if err != nil {
			return nil, err
		}
		s.rows = []cambium.Device{cambium.AP(s.id, s.ip)}
		f.sources[s.id] = s
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, s := range f.sources {
		f.start(s, 0)
	}
	return f, nil
}

func (f *pmpFleet) start(s *pmpSource, delay time.Duration) {
	ctx, cancel := context.WithCancel(f.ctx)
	s.cancel = cancel
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(delay):
			}
			select {
			case <-ctx.Done():
				return
			case f.slots <- struct{}{}:
			}
			ds, err := f.poll(ctx, s.id, s.ip, s.community)
			<-f.slots
			f.mu.Lock()
			if ctx.Err() != nil {
				f.mu.Unlock()
				return
			}
			if err != nil {
				for i := range s.rows {
					d := &s.rows[i]
					d.Status = "unknown"
					d.Reason = err.Error()
					d.Measurements = cambium.Measurements{}
				}
			} else {
				s.rows = ds
			}
			f.revision++
			f.mu.Unlock()
			delay = 30 * time.Second
		}
	}()
}

func (f *pmpFleet) view() map[string]any {
	f.mu.RLock()
	defer f.mu.RUnlock()
	ids := make([]int, 0, len(f.sources))
	for id := range f.sources {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	devices := []cambium.Device{}
	for _, id := range ids {
		devices = append(devices, f.sources[id].rows...)
	}
	return map[string]any{"devices": devices, "revision": f.revision}
}

func (f *pmpFleet) handler(a *API) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == "GET" {
			if a.requireView(w, r) {
				v := f.view()
				rows, ok := dashboardFeed(w, r, v["devices"].([]cambium.Device), func(d cambium.Device) int64 { return d.ID }, compactCambium)
				if !ok {
					return
				}
				v["devices"] = rows
				writeInventory(w, r, v)
			}
			return
		}
		create := r.Method == "POST"
		if create && !a.requireCreate(w, r) || !create && !a.requireEdit(w, r) {
			return
		}
		id, _ := strconv.Atoi(chi.URLParam(r, "id"))
		f.mu.RLock()
		old := f.sources[id]
		f.mu.RUnlock()
		if !create && old == nil {
			http.NotFound(w, r)
			return
		}
		ctx := r.Context()
		if r.Method == "DELETE" {
			f.mu.Lock()
			defer f.mu.Unlock()
			if old != f.sources[id] {
				http.Error(w, "AP changed. Reload and retry.", 409)
				return
			}
			if _, err := f.db.ExecContext(ctx, `DELETE FROM cambium_aps WHERE id=$1`, id); err != nil {
				http.Error(w, "Could not remove AP", 500)
				return
			}
			old.cancel()
			delete(f.sources, id)
			f.revision++
			writeJSON(w, true)
			return
		}
		var req struct {
			IP        string `json:"ip"`
			Community string `json:"community"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil {
			http.Error(w, "Invalid AP configuration", 400)
			return
		}
		addr, err := netip.ParseAddr(strings.TrimSpace(req.IP))
		if err != nil || !addr.Is4() || !addr.IsGlobalUnicast() {
			http.Error(w, "Enter a unicast IPv4 management address", 400)
			return
		}
		ip := addr.String()
		if old != nil && old.ip == ip && req.Community == "" {
			req.Community = old.community
		}
		if strings.TrimSpace(req.Community) == "" || len(req.Community) > 255 || strings.ContainsAny(req.Community, "\x00\r\n") {
			http.Error(w, "Enter a community for this AP address", 400)
			return
		}
		var exists bool
		if err := f.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT FROM cambium_aps WHERE ip=$1 AND id<>$2) OR EXISTS(SELECT FROM devices WHERE ip_address=$1 AND (parent_id IS NULL OR managed))`, ip, id).Scan(&exists); err != nil {
			http.Error(w, "Cannot check inventory", 500)
			return
		}
		if exists {
			http.Error(w, "Address already in inventory", 409)
			return
		}
		select {
		case f.slots <- struct{}{}:
		case <-ctx.Done():
			return
		}
		ds, err := f.poll(ctx, id, ip, req.Community)
		<-f.slots
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		cipher, err := f.keys.Encrypt(req.Community)
		if err != nil {
			http.Error(w, "Cannot encrypt community", 500)
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		if create {
			err = f.db.QueryRowContext(ctx, `INSERT INTO cambium_aps(ip,community) VALUES($1,$2) RETURNING id`, ip, cipher).Scan(&id)
		} else {
			if old != f.sources[id] {
				http.Error(w, "AP changed. Reload and retry.", 409)
				return
			}
			_, err = f.db.ExecContext(ctx, `UPDATE cambium_aps SET ip=$1,community=$2 WHERE id=$3`, ip, cipher, id)
		}
		if err != nil {
			http.Error(w, "Cannot save AP. Check for duplicate addresses.", 409)
			return
		}
		if old != nil {
			old.cancel()
		}
		cambium.Bind(ds, id)
		s := &pmpSource{id: id, ip: ip, community: req.Community, rows: ds}
		f.sources[id] = s
		f.start(s, 30*time.Second)
		f.revision++
		writeJSON(w, map[string]any{"id": id, "hostname": ds[0].Host, "subscribers": len(ds) - 1})
	}
}
