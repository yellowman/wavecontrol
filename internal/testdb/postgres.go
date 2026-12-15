// Package testdb provides isolated PostgreSQL sessions for integration tests.
package testdb

import (
	"database/sql"
	"os"
	"testing"

	_ "github.com/lib/pq"
)

// Each test uses session-local tables, including on a database with a schema.
func Open(t *testing.T) *sql.DB {
	t.Helper()
	dsn := os.Getenv("WAVECONTROL_TEST_DATABASE")
	if dsn == "" {
		t.Skip("set WAVECONTROL_TEST_DATABASE to run PostgreSQL persistence tests")
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("SET search_path = pg_temp; SET TIME ZONE 'America/Los_Angeles'"); err != nil {
		t.Fatal(err)
	}
	return db
}
