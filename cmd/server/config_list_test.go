package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestBackupListingsAreReadOnlyPostgres(t *testing.T) {
	db := testdb.Open(t)
	root := filepath.Join(t.TempDir(), "backups")
	if _, err := db.Exec(`CREATE TEMP TABLE settings (key text PRIMARY KEY, value text);
		CREATE TEMP TABLE devices (id integer, ip_address inet, parent_id integer, hostname text, product text);
		INSERT INTO devices VALUES (7, '192.0.2.1', NULL, 'Radio', NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO settings VALUES ('backup_dir',$1)", root); err != nil {
		t.Fatal(err)
	}
	api := &API{DB: db}
	router := chi.NewRouter()
	router.Get("/configs", api.ListAllConfigs)
	router.Get("/devices/{id}/configs", api.ListConfigs)
	check := func(count int) {
		t.Helper()
		for _, path := range []string{"/configs", "/devices/7/configs"} {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r = r.WithContext(context.WithValue(r.Context(), claimsKey, &Claims{UserID: 1, Roles: []string{RoleViewer}}))
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			var items []struct{ Path string }
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &items) != nil || items == nil || len(items) != count {
				t.Fatalf("%s: status %d, expected %d backup rows, got %s", path, w.Code, count, w.Body.String())
			}
			if count == 1 && items[0].Path != "192.0.2.1/device.cfg" {
				t.Fatalf("%s: unexpected relative path %q", path, items[0].Path)
			}
		}
	}
	check(0)
	if _, err := os.Stat(root); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("reading an empty list should leave the missing root alone")
	}
	if err := os.Mkdir(root, 0750); err != nil {
		t.Fatal(err)
	}
	initial, err := os.Stat(root)
	if err != nil {
		t.Fatal(err)
	}
	check(0)
	dir := filepath.Join(root, "192.0.2.1")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal("a list request created a device directory", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "device.cfg"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	check(1)
	after, err := os.Stat(root)
	if err != nil || (runtime.GOOS != "windows" && initial.Mode().Perm() != after.Mode().Perm()) {
		t.Fatal("a list request changed the backup directory")
	}
}
