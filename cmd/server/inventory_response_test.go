package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInventoryResponse(t *testing.T) {
	devices := []map[string]any{{"model": strings.Repeat("radio", 500), "id": 1}}
	want := httptest.NewRecorder()
	writeJSON(want, devices)
	for _, tc := range []struct {
		header string
		gzip   bool
	}{
		{"gzip, deflate, br, zstd", true}, {"", false}, {"br", false},
		{"gzip;q=0, *;q=1", false}, {"x-notgzip", false}, {"GZIP; q=0.8", true},
	} {
		t.Run(tc.header, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/devices", nil)
			r.Header.Set("Accept-Encoding", tc.header)
			w := httptest.NewRecorder()
			writeInventory(w, r, devices)
			if (w.Header().Get("Content-Encoding") == "gzip") != tc.gzip || w.Header().Get("Vary") != "Accept-Encoding" || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal(w.Header())
			}
			var body io.Reader = w.Body
			if tc.gzip {
				if w.Body.Len() >= want.Body.Len() {
					t.Fatal("inventory not compressed")
				}
				z, err := gzip.NewReader(body)
				if err != nil {
					t.Fatal(err)
				}
				defer z.Close()
				body = z
			}
			data, err := io.ReadAll(body)
			if err != nil || !bytes.Equal(data, want.Body.Bytes()) {
				t.Fatalf("inventory mismatch: %v", err)
			}
		})
	}
}
