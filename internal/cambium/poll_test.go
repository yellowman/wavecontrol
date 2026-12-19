package cambium

import (
	"github.com/gosnmp/gosnmp"
	"testing"
)

func TestSessionIdentityAndSparseQuality(t *testing.T) {
	p := func(v any) gosnmp.SnmpPDU { return gosnmp.SnmpPDU{Value: v} }
	rows := table{
		2: {20: p([]byte{2, 1, 2, 3, 4, 32}), 19: p(1), 33: p([]byte("test")), 34: p([]byte("-65.5")), 46: p(uint32(1234)), 66: p(10000), 69: p("192.0.2.3")},
		3: {20: p([]byte{2, 1, 2, 3, 4, 8}), 19: p(1), 34: p([]byte("NA"))},
		4: {20: p([]byte{2, 1, 2, 3, 4, 9}), 19: p(0), 34: p([]byte("-55"))},
	}
	q := table{3: {3: p(0), 4: p(73), 6: p(92)}}
	ds, err := project(AP(0, "192.0.2.1"), rows, q, rows)
	if err != nil || len(ds) != 4 {
		t.Fatal(err)
	}
	Bind(ds, 42)
	if ds[0].ID != AP(42, "192.0.2.1").ID {
		t.Fatal("unstable AP")
	}
	for _, d := range ds[1:] {
		if d.Parent != ds[0].ID || d.ID >= -(1<<52) || d.ID < -9007199254740991 {
			t.Fatal("unsafe id")
		}
		switch d.Index {
		case 2:
			if d.DL != nil || d.Host != "test" || *d.RX != -65.5 || d.MAC != "02:01:02:03:04:20" || *d.Session != 12.34 || *d.Distance < 1498 || *d.Distance > 1500 || d.IP != "192.0.2.3" {
				t.Fatal(d)
			}
		case 3:
			if *d.DL != 0 || *d.UL != 92 || *d.DLMod < 7.29 || *d.DLMod > 7.31 || d.RX != nil {
				t.Fatal(d)
			}
		case 4:
			if d.RX != nil || d.Status != "offline" {
				t.Fatal(d)
			}
		default:
			t.Fatal("bad index")
		}
	}
	if _, err := project(AP(0, "192.0.2.1"), rows, q, table{}); err == nil {
		t.Fatal("accepted reassigned LUID")
	}
}

func TestRadioAndSubscriberModel(t *testing.T) {
	ap := AP(0, "192.0.2.1")
	ap.radioInfo([]gosnmp.SnmpPDU{
		{Name: box + "1.3.0", Value: "02:00:00:00:00:01"},
		{Name: box + "2.83.0", Value: []byte("40.0")},
		{Name: aps + "12.1.29.0", Value: 0},
		{Name: sysUptime, Value: uint32(150)},
	})
	rows := table{2: {20: {Value: []byte{2, 0, 0, 0, 0, 2}}, 19: {Value: 1}, 90: {Value: 7}}}
	ds, err := project(ap, rows, nil, rows)
	if err != nil || len(ds) != 2 {
		t.Fatal(err)
	}
	Bind(ds, 42)
	if ap.MAC == "" || ds[0].ID != AP(42, ap.IP).ID || *ds[1].Width != 40 || ds[1].Model != "PMP 450b" || *ap.DLUtil != 0 || *ap.Uptime != 1.5 {
		t.Fatal(ds)
	}
}

func TestUnrecognizedProductCode(t *testing.T) {
	ap := AP(1, "192.0.2.1")
	ap.radioInfo([]gosnmp.SnmpPDU{{Name: box + "2.14.0", Value: 17}})
	rows := table{2: {20: {Value: []byte{2, 0, 0, 0, 0, 2}}, 19: {Value: 1}, 90: {Value: 123}}}
	ds, err := project(ap, rows, nil, rows)
	if err != nil || len(ds) != 2 || ds[1].Product != "Cambium PMP SM (type 123)" || ds[1].Model != "" || *ds[0].ConfiguredGain != 17 {
		t.Fatal(ds, err)
	}
}
