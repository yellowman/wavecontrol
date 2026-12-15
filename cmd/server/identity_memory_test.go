package main

import (
	"testing"

	"github.com/yellowman/wavecontrol/internal/stats"
)

func TestInventoryShowsOnlyCurrentIdentityWarning(t *testing.T) {
	api := &API{Stats: stats.NewStore()}
	m := stats.IdentityMismatch{DeviceID: 4, ExpectedMAC: "02:00:00:00:00:0a", ObservedIP: "192.0.2.3", ObservedMACs: []string{"02:00:00:00:00:0b"}}
	api.Stats.Mismatches.Record(m)
	devices := []map[string]any{
		{"id": int64(4), "mac": "02:00:00:00:00:0A", "ip_address": m.ObservedIP},
		{"id": 4, "mac": m.ExpectedMAC, "ip_address": "192.0.2.4"},
		{"id": 4, "mac": "02:00:00:00:00:0d", "ip_address": m.ObservedIP},
		{"id": 5, "mac": m.ExpectedMAC, "ip_address": m.ObservedIP},
	}
	api.attachIdentityMismatches(devices)
	for i, d := range devices {
		if (d["identity_mismatch"] != nil) != (i == 0) {
			t.Fatalf("wrong warning for inventory row %d", i)
		}
	}
	api.Stats = stats.NewStore()
	if api.identityMismatch(m.DeviceID) != nil {
		t.Fatal("restart restored previous mismatch")
	}
}
