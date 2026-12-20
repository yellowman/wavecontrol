package firmware

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yellowman/wavecontrol/internal/testdb"
)

func TestFirmwareDirectoriesPostgres(t *testing.T) {
	db := testdb.Open(t)
	root := filepath.Join(t.TempDir(), "Wave Control", "firmware")
	if _, err := db.Exec("CREATE TEMP TABLE settings (key text PRIMARY KEY,value text)"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO settings VALUES ('firmware_path',$1)", root); err != nil {
		t.Fatal(err)
	}
	s := &Service{db: db}
	if files, err := s.ListFirmware(); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("reading created firmware directory")
	}
	fw, err := s.SaveFirmware("radio.bin", strings.NewReader("test"))
	if err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(root, "release files")
	if err := os.Mkdir(sub, 0750); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(fw.Path, filepath.Join(sub, fw.Name)); err != nil {
		t.Fatal(err)
	}
	rows, err := s.ListFirmware()
	if err != nil || len(rows) != 1 || rows[0].RelativePath != "release files/radio.bin" {
		t.Fatal(rows, err)
	}
	path, err := s.GetFirmwareFilePath(rows[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "test" {
		t.Fatal(string(data), err)
	}
}
