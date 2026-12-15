package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestBrowserResponseDefaults(t *testing.T) {
	const policy = "default-src 'self'; connect-src 'self' https://example.com"
	h := securityHeadersWithCSP(policy)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	for _, tc := range []struct{ url, socket, caching string }{
		{"https://example.com/api/wavecontrol/devices", "wss://example.com", "no-store"},
		{"http://example.com:8080/api/wavecontrol/ping", "ws://example.com:8080", "no-store"},
		{"https://example.com/js/app.js", "wss://example.com", ""},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.url, nil))
		for key, want := range map[string]string{
			"Cache-Control":                tc.caching,
			"Content-Security-Policy":      "default-src 'self'; connect-src 'self' " + tc.socket + " https://example.com",
			"Cross-Origin-Opener-Policy":   "same-origin",
			"Cross-Origin-Resource-Policy": "same-origin",
			"Referrer-Policy":              "strict-origin-when-cross-origin",
		} {
			if got := w.Header().Get(key); got != want {
				t.Errorf("%s %s = %q, want %q", tc.url, key, got, want)
			}
		}
	}
}

func TestAPIRequestBudgets(t *testing.T) {
	h := limitAPIBody(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			http.Error(w, "limit", http.StatusRequestEntityTooLarge)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tc := range []struct {
		path string
		size int64
		want int
	}{
		{"settings", 256, http.StatusNoContent},
		{"devices/bulk-add", apiBodyLimit + 1, http.StatusRequestEntityTooLarge},
		{"firmware", apiBodyLimit + 1, http.StatusNoContent},
		{"firmware", firmwareBodyLimit + 1, http.StatusRequestEntityTooLarge},
	} {
		r := httptest.NewRequest(http.MethodPost, "/api/wavecontrol/"+tc.path, strings.NewReader("data"))
		r.ContentLength = tc.size
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("%s size %d: response %d", tc.path, tc.size, w.Code)
		}
	}
}

func TestClientBudgetReportsWhenToRetry(t *testing.T) {
	h := rateLimiter(1, time.Minute)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	for _, want := range []int{http.StatusNoContent, http.StatusTooManyRequests} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
		if w.Code != want {
			t.Fatalf("got %d, want %d", w.Code, want)
		}
		if want == http.StatusTooManyRequests && w.Header().Get("Retry-After") == "" {
			t.Fatal("missing retry time")
		}
	}
}
