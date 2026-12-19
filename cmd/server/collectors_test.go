package main

import (
	"context"
	"fmt"
	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/secrets"
	"github.com/yellowman/wavecontrol/internal/testdb"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCollectorSettings(t *testing.T) {
	db := testdb.Open(t)
	if _, err := db.Exec(`CREATE TEMP TABLE telemetryd_sources(id SERIAL PRIMARY KEY,name TEXT UNIQUE,endpoint TEXT UNIQUE,enabled BOOLEAN,token TEXT,operator_id TEXT NOT NULL DEFAULT '')`); err != nil {
		t.Fatal(err)
	}
	keys, err := secrets.New(strings.Repeat("a", 64))
	if err != nil {
		t.Fatal(err)
	}
	c, err := newCollectors(context.Background(), db, keys)
	if err != nil {
		t.Fatal(err)
	}
	m := chi.NewRouter()
	h := c.handler(&API{})
	m.Handle("/", h)
	m.Handle("/{id}", h)
	call := func(role, method, path, body string, status int) {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r = r.WithContext(context.WithValue(r.Context(), claimsKey, &Claims{UserID: 1, Roles: []string{role}}))
		w := httptest.NewRecorder()
		m.ServeHTTP(w, r)
		if w.Code != status || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "enc:v1:") {
			t.Fatalf("unexpected response %d", w.Code)
		}
	}
	call(RoleViewer, "GET", "/", "", 403)
	call(RoleAdmin, "POST", "/", `{"name":"one","endpoint":"https://one.example/ui/","token":"private","operator_id":"0123"}`, 200)
	call(RoleAdmin, "POST", "/", `{"name":"two","endpoint":"https://two.example"}`, 200)
	call(RoleAdmin, "GET", "/", "", 200)
	call(RoleAdmin, "PATCH", "/1", `{"name":"one","endpoint":"https://new.example"}`, 400)
	call(RoleAdmin, "PATCH", "/1", `{"name":"east","endpoint":"https://one.example"}`, 200)
	check := func(want string) {
		var value string
		if err := db.QueryRow("SELECT token FROM telemetryd_sources WHERE id=1").Scan(&value); err != nil {
			t.Fatal(err)
		}
		plain, err := keys.Decrypt(value)
		if err != nil || plain != want || want != "" && !secrets.IsEncrypted(value) {
			t.Fatal("token storage")
		}
	}
	check("private")
	if c.sources[0].OperatorID != "0123" {
		t.Fatal("lost operator ID on update")
	}
	call(RoleAdmin, "PATCH", "/1", `{"name":"east","endpoint":"https://one.example","operator_id":"4.2.3"}`, 400)
	restored, err := newCollectors(context.Background(), db, keys)
	if err != nil || restored.sources[0].OperatorID != "0123" {
		t.Fatal("operator ID not restored", err)
	}
	call(RoleAdmin, "PATCH", "/1", `{"name":"east","endpoint":"https://new.example","token":"private2"}`, 200)
	check("private2")
	call(RoleAdmin, "PATCH", "/1", `{"name":"east","endpoint":"https://new.example","clear":true}`, 200)
	check("")
	call(RoleAdmin, "DELETE", "/1", "", 200)
	if len(c.sources) != 1 || c.sources[0].Name != "two" || c.View().Enabled {
		t.Fatal("remove/disable")
	}
}

func TestIndependentCollectors(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	keys, err := secrets.New(strings.Repeat("a", 64))
	if err != nil {
		t.Fatal(err)
	}
	c := &collectors{ctx: ctx, keys: keys}
	for i := 1; i <= 2; i++ {
		id := i
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if id == 2 {
				http.Error(w, "offline", 503)
				return
			}
			fmt.Fprintf(w, `{"summary":{"generated_at":%q,"bn_count":1,"rn_count":0},"bns":[{"id":"A","status":"online_observed"}],"rns":[]}`, time.Now().UTC().Format(time.RFC3339Nano))
		}))
		defer server.Close()
		s := collector{ID: id, OperatorID: "42", Name: fmt.Sprint("site", id), Endpoint: server.URL, Enabled: true}
		c.start(&s)
		c.sources = append(c.sources, s)
	}
	until := time.Now().Add(3 * time.Second)
	for time.Now().Before(until) {
		v := c.View()
		if len(v.Devices) == 1 && v.Devices[0].Online && v.Devices[0].OperatorID == "42" && v.Devices[0].OperatorFallback && v.Devices[0].CollectorError == "" && strings.Contains(v.Problem, "site2 · telemetryd returned HTTP 503") {
			return
		}
		time.Sleep(time.Millisecond * 10)
	}
	t.Fatal("failed source affected the healthy source")
}
