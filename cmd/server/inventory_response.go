package main

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// Keep compression scoped to inventory snapshots. Never retain the response
// writer (or its connection) between requests.
var inventoryWriters = sync.Pool{New: func() any {
	z, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
	return z
}}

func acceptsInventoryGzip(h http.Header) bool {
	for _, line := range h.Values("Accept-Encoding") {
		for _, item := range strings.Split(line, ",") {
			name, params, weighted := strings.Cut(item, ";")
			if !strings.EqualFold(strings.TrimSpace(name), "gzip") {
				continue
			}
			if !weighted {
				return true
			}
			key, value, ok := strings.Cut(params, "=")
			q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			return ok && strings.EqualFold(strings.TrimSpace(key), "q") && err == nil && q > 0 && q <= 1
		}
	}
	return false
}

func writeInventory(w http.ResponseWriter, r *http.Request, devices []map[string]any) {
	w.Header().Add("Vary", "Accept-Encoding")
	w.Header().Set("Cache-Control", "no-store")
	if len(devices) == 0 || !acceptsInventoryGzip(r.Header) {
		writeJSON(w, devices)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Encoding", "gzip")
	z := inventoryWriters.Get().(*gzip.Writer)
	z.Reset(w)
	err := json.NewEncoder(z).Encode(devices)
	closeErr := z.Close()
	z.Reset(io.Discard)
	inventoryWriters.Put(z)
	if err != nil || closeErr != nil {
		// Prevent clients from treating a truncated snapshot as a success.
		panic(http.ErrAbortHandler)
	}
}
