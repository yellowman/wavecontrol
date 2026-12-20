package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/yellowman/wavecontrol/internal/configbackup"
)

func TestInstalledWorkingDirectory(t *testing.T) {
	root := filepath.Join(t.TempDir(), "Wave Control")
	web := filepath.Join(root, "app", "web")
	if err := os.MkdirAll(web, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(web, "index.html"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(cwd); err != nil {
			t.Fatal(err)
		}
	})
	if err := configureWorkingDirectory(root, web); err != nil {
		t.Fatal(err)
	}
	if !fileExists(filepath.Join(web, "index.html")) {
		t.Fatal("cannot find packaged web assets")
	}
	if _, err := configbackup.EnsureDir("backups", "192.0.2.1"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "backups", "192.0.2.1")); err != nil {
		t.Fatal(err)
	}
}
