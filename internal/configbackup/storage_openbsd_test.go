package configbackup

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

// Keep restrictions local to a subprocess. Ask the kernel for ordinary
// syscall errors in the test so a regression identifies the failing operation.
func TestBackupStorageOpenBSD(t *testing.T) {
	const rootVar = "WAVECONTROL_TEST_BACKUP_ROOT"
	if root := os.Getenv(rootVar); root != "" {
		if err := unix.Pledge("stdio rpath wpath cpath inet dns error", ""); err != nil {
			t.Fatal(err)
		}
		if _, _, err := ResolveExisting(root, "previous.cfg"); err != nil {
			t.Fatal(err)
		}
		dir, err := EnsureDir(root, "site", "radio")
		if err != nil {
			t.Fatal(err)
		}
		file, err := Write(dir, "device", []byte("test"))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := ReadExisting(root, file); err != nil {
			t.Fatal(err)
		}
		return
	}

	root := filepath.Join(t.TempDir(), "backups")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "previous.cfg"), []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestBackupStorageOpenBSD$")
	cmd.Env = append(os.Environ(), rootVar+"="+root)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
}
