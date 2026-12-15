package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestDrilldownHostsUseOnlyCurrentPollResultsPostgres(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`
		CREATE TEMP TABLE devices (id int, hostname text, model text, product text);
		CREATE TEMP TABLE drilldown_hosts (id int, list_id int, host text, device_id int, last_poll timestamp, last_error text);
		INSERT INTO drilldown_hosts VALUES (7,1,'unit.invalid',NULL,NOW(),'legacy');
	`)
	if err != nil {
		t.Fatal(err)
	}
	a := &API{DB: db, Stats: stats.NewStore()}
	router := chi.NewRouter()
	router.Get("/lists/{id}/hosts", a.GetDrilldownHosts)
	check := func(polled bool, message string) {
		t.Helper()
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/lists/1/hosts", nil))
		var hosts []map[string]any
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &hosts) != nil || len(hosts) != 1 || hosts[0]["host"] != "unit.invalid" {
			t.Fatal("expected the saved host")
		}
		_, hasTime := hosts[0]["last_poll"]
		wantError := message != ""
		got, hasError := hosts[0]["last_error"]
		if hasTime != polled || hasError != wantError || (wantError && got != message) {
			t.Fatalf("unexpected runtime status: %v", hosts[0])
		}
	}
	check(false, "")
	a.Stats.BeginDrilldownPoll(1, 7)(errors.New("timeout"))
	check(true, "timeout")
	a.Stats.BeginDrilldownPoll(1, 7)(nil)
	check(true, "")
	a.Stats = stats.NewStore()
	check(false, "")

	// New installations have no legacy poll columns.
	if _, err := db.Exec("ALTER TABLE drilldown_hosts DROP COLUMN last_poll, DROP COLUMN last_error"); err != nil {
		t.Fatal(err)
	}
	check(false, "")
	a.Stats.BeginDrilldownPoll(1, 7)(nil)
	check(true, "")
}
