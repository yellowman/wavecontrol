package main

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/cambium"
	"github.com/yellowman/wavecontrol/internal/secrets"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestPMPDiscovery(t *testing.T) {
	db := testdb.Open(t)
	if _, err := db.Exec(`CREATE TEMP TABLE cambium_aps(id SERIAL PRIMARY KEY,ip INET NOT NULL UNIQUE,community TEXT NOT NULL);
 CREATE TEMP TABLE devices(ip_address INET,parent_id INT,managed BOOLEAN)`); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	keys, err := secrets.New(strings.Repeat("a", 64))
	if err != nil {
		t.Fatal(err)
	}
	f, err := newPMP(ctx, db, keys)
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	f.poll = func(ctx context.Context, id int, ip, community string) ([]cambium.Device, error) {
		calls++
		if ip != "192.0.2.1" || community != "private" {
			return nil, errors.New("not AP")
		}
		return []cambium.Device{cambium.AP(id, ip)}, nil
	}
	m := chi.NewRouter()
	h := f.handler(&API{})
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
	good := `{"ip":"192.0.2.1","community":"private"}`
	call(RoleViewer, "POST", "/", good, 403)
	call(RoleCreator, "POST", "/", `{"ip":"127.0.0.1","community":"private"}`, 400)
	call(RoleCreator, "POST", "/", good, 200)
	call(RoleCreator, "POST", "/", good, 409)
	call(RoleViewer, "GET", "/", "", 200)
	call(RoleCreator, "DELETE", "/1", "", 403)
	call(RoleEditor, "PATCH", "/1", `{"ip":"192.0.2.2"}`, 400)
	if calls != 1 {
		t.Fatal("unexpected network request")
	}
	call(RoleEditor, "PATCH", "/1", `{"ip":"192.0.2.1"}`, 200)
	call(RoleEditor, "PATCH", "/1", `{"ip":"192.0.2.1","community":"wrong"}`, 400)
	var raw string
	if err := db.QueryRow("SELECT community FROM cambium_aps WHERE id=1").Scan(&raw); err != nil {
		t.Fatal(err)
	}
	plain, err := keys.Decrypt(raw)
	if err != nil || plain != "private" || !secrets.IsEncrypted(raw) {
		t.Fatal("credential storage")
	}
	call(RoleEditor, "DELETE", "/1", "", 200)
	if len(f.sources) != 0 {
		t.Fatal("AP not removed")
	}
}
