package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestQualityThresholdsPostgres(t *testing.T) {
	db := testdb.Open(t)
	if _, err := db.Exec(`CREATE TEMP TABLE settings (key text PRIMARY KEY, value text);
		INSERT INTO settings VALUES ('interference_warning_pct','13.5'),('smtp_username','example')`); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	(&API{DB: db}).QualityThresholds(w, httptest.NewRequest(http.MethodGet, "/quality/thresholds", nil))
	var settings map[string]string
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &settings) != nil ||
		len(settings) != 2 || settings["interference_warning_pct"] != "13.5" || settings["interference_critical_pct"] != "25" {
		t.Fatal("expected only the two quality thresholds, using defaults for missing values")
	}
}
