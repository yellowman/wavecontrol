package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/secrets"
	"github.com/yellowman/wavecontrol/internal/telemetryd"
)

type collector struct {
	OperatorID string    `json:"operator_id"`
	ID         int       `json:"id"`
	Name       string    `json:"name"`
	Endpoint   string    `json:"endpoint"`
	Enabled    bool      `json:"enabled"`
	HasToken   bool      `json:"has_token"`
	Problem    string    `json:"problem,omitempty"`
	Updated    time.Time `json:"updated"`
	Nodes      int       `json:"nodes"`
	cipher     string
	feed       *telemetryd.Feed
	cancel     context.CancelFunc
}

type collectors struct {
	mu      sync.RWMutex
	ctx     context.Context
	db      *sql.DB
	keys    *secrets.Manager
	sources []collector
}

func newCollectors(ctx context.Context, db *sql.DB, keys *secrets.Manager) (*collectors, error) {
	c := &collectors{ctx: ctx, db: db, keys: keys}
	rows, err := db.QueryContext(ctx, `SELECT id,name,endpoint,enabled,token,operator_id FROM telemetryd_sources ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var s collector
		if err := rows.Scan(&s.ID, &s.Name, &s.Endpoint, &s.Enabled, &s.cipher, &s.OperatorID); err != nil {
			return nil, err
		}
		c.sources = append(c.sources, s)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range c.sources {
		c.start(&c.sources[i])
	}
	return c, nil
}

func (c *collectors) start(s *collector) {
	s.HasToken = s.cipher != ""
	if !s.Enabled {
		return
	}
	token, err := c.keys.Decrypt(s.cipher)
	if err != nil {
		s.Problem = "Replace unreadable token"
		return
	}
	f, _, err := telemetryd.NewSource(s.ID, s.Name, s.Endpoint, token)
	if err != nil {
		s.Problem = err.Error()
		return
	}
	ctx, cancel := context.WithCancel(c.ctx)
	s.feed, s.cancel = f, cancel
	go f.Run(ctx)
}

func (c *collectors) View() telemetryd.View {
	c.mu.RLock()
	defer c.mu.RUnlock()
	var out telemetryd.View
	var problems []string
	for _, s := range c.sources {
		if !s.Enabled {
			continue
		}
		out.Enabled = true
		v := s.feed.View()
		if s.Problem != "" {
			v.Problem = s.Problem
		}
		if v.Problem != "" {
			problems = append(problems, s.Name+" · "+v.Problem)
		}
		out.Streams += v.Streams
		if v.Updated.After(out.Updated) {
			out.Updated = v.Updated
		}
		out.Revision += fmt.Sprintf("%d/%d/%s,", s.ID, v.Updated.UnixNano(), s.OperatorID)
		for _, d := range v.Devices {
			d.CollectorError = v.Problem
			if d.OperatorID == "" && s.OperatorID != "" {
				d.OperatorID = s.OperatorID
				d.OperatorFallback = true
			}
			out.Devices = append(out.Devices, d)
		}
	}
	out.Problem = strings.Join(problems, " · ")
	return out
}

func (c *collectors) handler(a *API) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.requireAdmin(w, r) {
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if r.Method == http.MethodGet {
			c.mu.RLock()
			list := append([]collector{}, c.sources...)
			c.mu.RUnlock()
			for i, s := range list {
				if s.feed != nil {
					v := s.feed.View()
					list[i].Nodes = len(v.Devices)
					list[i].Problem = v.Problem
					list[i].Updated = v.Updated
				}
			}
			writeJSON(w, list)
			return
		}
		var req struct {
			OperatorID *string `json:"operator_id"`
			Name       string  `json:"name"`
			Endpoint   string  `json:"endpoint"`
			Enabled    bool    `json:"enabled"`
			Token      string  `json:"token"`
			Clear      bool    `json:"clear"`
		}
		if r.Method != http.MethodDelete {
			dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
			dec.DisallowUnknownFields()
			if dec.Decode(&req) != nil {
				http.Error(w, "Invalid collector configuration", 400)
				return
			}
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		ctx := r.Context()
		var old collector
		idx := -1
		if r.Method != http.MethodPost {
			id, _ := strconv.Atoi(chi.URLParam(r, "id"))
			for i, s := range c.sources {
				if s.ID == id {
					idx = i
					old = s
					break
				}
			}
			if idx < 0 {
				http.NotFound(w, r)
				return
			}
		}
		if r.Method == http.MethodDelete {
			if _, err := c.db.ExecContext(ctx, `DELETE FROM telemetryd_sources WHERE id=$1`, old.ID); err != nil {
				http.Error(w, "Could not remove collector", 500)
				return
			}
			if old.cancel != nil {
				old.cancel()
			}
			c.sources = append(c.sources[:idx], c.sources[idx+1:]...)
			writeJSON(w, true)
			return
		}
		s := collector{ID: old.ID, Name: strings.TrimSpace(req.Name), Enabled: req.Enabled, cipher: old.cipher}
		token := strings.TrimSpace(req.Token)
		if s.Name == "" || len(s.Name) > 100 || len(req.Endpoint) > 1024 || len(token) > 4096 || strings.ContainsAny(token, " \r\n\t") || req.Clear && token != "" {
			http.Error(w, "Check the collector name, URL and token", 400)
			return
		}
		_, base, err := telemetryd.NewSource(s.ID, s.Name, strings.TrimSpace(req.Endpoint), "")
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		s.Endpoint = base
		if req.OperatorID != nil {
			s.OperatorID = strings.TrimSpace(*req.OperatorID)
			if s.OperatorID != "" && !telemetryd.ValidOperatorID(s.OperatorID) {
				http.Error(w, "Operator ID must contain only digits (up to 32)", 400)
				return
			}
		} else if old.Endpoint == base {
			s.OperatorID = old.OperatorID
		}
		if req.Clear {
			s.cipher = ""
		} else if token != "" {
			s.cipher, err = c.keys.Encrypt(token)
			if err != nil {
				http.Error(w, "Cannot encrypt token", 500)
				return
			}
		} else if old.HasToken && s.Endpoint != old.Endpoint {
			http.Error(w, "Re-enter or clear the token when changing servers", 400)
			return
		}
		if idx < 0 {
			err = c.db.QueryRowContext(ctx, `INSERT INTO telemetryd_sources(name,endpoint,enabled,token,operator_id) VALUES($1,$2,$3,$4,$5) RETURNING id`, s.Name, s.Endpoint, s.Enabled, s.cipher, s.OperatorID).Scan(&s.ID)
		} else {
			_, err = c.db.ExecContext(ctx, `UPDATE telemetryd_sources SET name=$1,endpoint=$2,enabled=$3,token=$4,operator_id=$5 WHERE id=$6`, s.Name, s.Endpoint, s.Enabled, s.cipher, s.OperatorID, s.ID)
		}
		if err != nil {
			http.Error(w, "Cannot save collector. Check for duplicate names or URLs.", 409)
			return
		}
		if old.cancel != nil {
			old.cancel()
		}
		c.start(&s)
		if idx < 0 {
			c.sources = append(c.sources, s)
		} else {
			c.sources[idx] = s
		}
		writeJSON(w, s)
	}
}
