package cambium

import (
	"strconv"
	"testing"

	"github.com/gosnmp/gosnmp"
)

// Synthetic SNMPv2c responses using public CAMBIUM-PMP80211-MIB OIDs.
// Simulate an agent returning only one row per GetBulk response.
type epmpFixture struct {
	scalars map[string]any
	cells   map[string]any
	moved   bool
	walks   int
}

func (f *epmpFixture) Get(oids []string) (*gosnmp.SnmpPacket, error) {
	res := &gosnmp.SnmpPacket{}
	for _, oid := range oids {
		p := gosnmp.SnmpPDU{Name: oid, Value: f.scalars[oid]}
		if p.Value == nil {
			p.Type = gosnmp.NoSuchObject
		}
		res.Variables = append(res.Variables, p)
	}
	return res, nil
}
func (f *epmpFixture) GetBulk(oids []string, _ uint8, _ uint32) (*gosnmp.SnmpPacket, error) {
	oid := oids[0]
	if oid == stations+"1" {
		f.walks++
	}
	p := gosnmp.SnmpPDU{Name: oid, Type: gosnmp.EndOfMibView}
	if v, ok := f.cells[oid]; ok {
		p = gosnmp.SnmpPDU{Name: oid + ".3", Value: v}
		if f.moved && f.walks == 2 {
			p.Value = []byte("02:00:00:00:01:02")
		}
	}
	return &gosnmp.SnmpPacket{Variables: []gosnmp.SnmpPDU{p}}, nil
}

func sampleEPMP() *epmpFixture {
	const root = ".1.3.6.1.4.1.17713.21."
	f := &epmpFixture{scalars: map[string]any{
		root + "3.8.2.1.0": 1, root + "1.2.10.0": 1, root + "1.1.2.0": 37,
		root + "1.1.13.0": []byte("Tower"), root + "1.1.11.0": []byte("Sector"),
		root + "1.2.1.0": 5735000, root + "3.8.2.5.0": 2, root + "1.1.10.0": 1,
	}, cells: map[string]any{}}
	for k, v := range map[int]any{1: []byte("02:00:00:00:01:01"), 2: 34, 4: -63, 5: -56, 6: 21, 7: 29, 8: 0, 9: 16, 10: "192.0.2.5", 18: []byte("Roof"), 27: "2h", 28: "107.5", 38: "Force 300-16", 43: "4.8"} {
		f.cells[root+"1.2.30.1."+strconv.Itoa(k)] = v
	}
	return f
}

func TestEPMPDiscovery(t *testing.T) {
	ds, err := pollAP(sampleEPMP(), AP(0, "192.0.2.1"))
	if err != nil || len(ds) != 2 {
		t.Fatal(err, ds)
	}
	Bind(ds, 9)
	ap, sm := ds[0], ds[1]
	if ap.Family != "epmp" || ap.Host != "Tower" || ap.Frequency != 5735 || *ap.Width != 40 || ap.SSID != "Sector" || *ap.DLRatio != 75 || ap.Model != "ePMP 3000" {
		t.Fatalf("%+v", ap)
	}
	if sm.Parent != ap.ID || sm.ID != identity(9, sm.MAC) || sm.Index != 34 || sm.Model != "Force 300-16" || sm.Host != "Roof" || sm.Version != "4.8" || sm.IP != "192.0.2.5" || sm.SessionText != "2h" {
		t.Fatalf("%+v", sm)
	}
	if *sm.STARX != -56 || *sm.RX != -63 || *sm.DLSNR != 29 || *sm.ULSNR != 21 || *sm.ULMCS != 0 || *sm.DLMCS != 16 || *sm.DLLink != 107.5 || sm.DL != nil || sm.DLRate != nil {
		t.Fatalf("%+v", sm.Measurements)
	}
}

func TestEPMPValidation(t *testing.T) {
	for _, change := range []func(*epmpFixture){
		func(f *epmpFixture) { f.scalars[mode] = 2 },
		func(f *epmpFixture) { delete(f.scalars, mode) },
		func(f *epmpFixture) { f.scalars[stationCount] = 2 },
		func(f *epmpFixture) { f.moved = true },
		func(f *epmpFixture) { f.cells[stations+"1"] = "00:00:00:00:00:00" },
	} {
		f := sampleEPMP()
		change(f)
		if _, err := pollAP(f, AP(1, "192.0.2.1")); err == nil {
			t.Fatal("accepted inconsistent poll")
		}
	}
	f := sampleEPMP()
	f.cells = map[string]any{stations + "1": []byte{2, 3, 4, 5, 6, 7}, stations + "5": 0}
	ds, err := pollAP(f, AP(1, "192.0.2.1"))
	if err != nil || len(ds) != 2 || ds[1].Host != "02:03:04:05:06:07" || ds[1].STARX != nil || ds[1].RX != nil {
		t.Fatal(ds, err)
	}
	f.cells = nil
	f.scalars[stationCount] = 0
	ds, err = pollAP(f, AP(1, "192.0.2.1"))
	if err != nil || len(ds) != 1 {
		t.Fatal(ds, err)
	}
}

func TestEPMPMACFormats(t *testing.T) {
	for _, s := range []string{"2:0:1:2:A:ff", "020001020aff", "02-00-01-02-0A-FF", "0200.0102.0aff"} {
		if got := epmpMAC(gosnmp.SnmpPDU{Value: []byte(s)}); got != "02:00:01:02:0a:ff" {
			t.Errorf("%s normalized to %s", s, got)
		}
	}
}
