package cambium

import (
	"errors"
	"net"
	"net/netip"
	"sort"
	"strings"

	"time"

	"github.com/gosnmp/gosnmp"
)

// CAMBIUM-PMP80211-MIB. The AP's connectedSTA table is indexed by
// a transient row number. The association ID is a separate column.
const (
	epmp         = ".1.3.6.1.4.1.17713.21."
	system       = epmp + "1.1."
	wireless     = epmp + "3.8.2."
	mode         = wireless + "1.0"
	stationCount = epmp + "1.2.10.0"
	stations     = epmp + "1.2.30.1."
)

type EPMPReadings struct {
	STARX       *float64 `json:"sta_rx,omitempty"`
	DLSNR       *float64 `json:"dl_snr,omitempty"`
	ULSNR       *float64 `json:"ul_snr,omitempty"`
	DLMCS       *float64 `json:"dl_mcs,omitempty"`
	ULMCS       *float64 `json:"ul_mcs,omitempty"`
	DLLink      *float64 `json:"dl_link_mbps,omitempty"`
	SessionText string   `json:"session_time,omitempty"`
}

func epmpMAC(p gosnmp.SnmpPDU) string {
	raw, _ := p.Value.([]byte)
	var mac net.HardwareAddr
	if len(raw) == 6 {
		mac = raw
	} else {
		s := text(p)
		// DisplayString permits 11..17 characters, including unpadded octets.
		if parts := strings.Split(strings.ReplaceAll(s, "-", ":"), ":"); len(parts) == 6 {
			for i, part := range parts {
				if len(part) == 1 {
					parts[i] = "0" + part
				}
			}
			s = strings.Join(parts, ":")
		} else if len(s) == 12 {
			s = s[:4] + "." + s[4:8] + "." + s[8:]
		}
		mac, _ = net.ParseMAC(s)
	}
	if len(mac) != 6 || mac[0]&1 != 0 || mac.String() == "00:00:00:00:00:00" {
		return ""
	}
	return mac.String()
}

func pollEPMP(c agent, ap Device) ([]Device, error) {
	res, err := c.Get([]string{mode, stationCount})
	if err != nil || res.Error != gosnmp.NoError {
		return nil, errors.New("Cannot verify Cambium AP mode")
	}
	var isAP bool
	var count *float64
	for _, p := range res.Variables {
		switch p.Name {
		case mode:
			isAP = text(p) == "1"
		case stationCount:
			count = value(p, 0, 1024, 1)
		}
	}
	if !isAP {
		return nil, errors.New("Expected a Cambium PMP or ePMP access point")
	}
	ap.Product = "Cambium ePMP AP"
	ap.Family = "epmp"
	ap.Frequency = 0
	// Firmware varies in the optional status objects it exposes.
	for _, oids := range [][]string{
		{system + "1.0", system + "13.0", system + "5.0", system + "11.0", sysUptime, system + "2.0"},
		{epmp + "1.2.1.0", wireless + "5.0", system + "9.0", system + "18.0", system + "19.0", system + "10.0"},
	} {
		if reply, e := c.Get(oids); e == nil && reply.Error == gosnmp.NoError {
			for _, p := range reply.Variables {
				ap.epmpInfo(p)
			}
		}
	}
	if ap.Lat == nil || ap.Lon == nil || (*ap.Lat == 0 && *ap.Lon == 0) {
		ap.Lat, ap.Lon = nil, nil
	}
	rows, err := read(c, stations, 1)
	if err != nil {
		return nil, err
	}
	if count != nil && int(*count) != len(rows) {
		return nil, errors.New("ePMP subscriber count does not match the connected SM table")
	}
	if len(rows) == 0 && count == nil {
		return nil, errors.New("Cannot verify the ePMP connected SM table")
	}
	if len(rows) > 0 {
		fields, err := read(c, stations, 2, 4, 5, 6, 7, 8, 9, 10, 18, 27, 28, 38, 43)
		if err != nil {
			return nil, err
		}
		for i, r := range rows {
			for k, p := range fields[i] {
				r[k] = p
			}
		}
		check, err := read(c, stations, 1)
		if err != nil {
			return nil, err
		}
		if len(check) != len(rows) {
			return nil, errors.New("ePMP sessions changed during poll")
		}
		for i, r := range rows {
			if epmpMAC(r[1]) != epmpMAC(check[i][1]) {
				return nil, errors.New("ePMP sessions changed during poll")
			}
		}
	}
	ap.Status = "online"
	ap.Last = time.Now().UTC().Format(time.RFC3339Nano)
	result := []Device{ap}
	seen := map[string]bool{}
	for _, r := range rows {
		mac := epmpMAC(r[1])
		if mac == "" || seen[mac] {
			return nil, errors.New("Invalid or duplicate ePMP subscriber MAC")
		}
		seen[mac] = true
		d := Device{
			ID: identity(ap.AP, mac), AP: ap.AP, Parent: ap.ID, Role: "sta",
			Platform: ap.Platform, Family: ap.Family, Product: "Cambium ePMP SM",
			Model: text(r[38]), Host: text(r[18]), MAC: mac, Version: text(r[43]),
			Status: "online", Last: ap.Last, Frequency: ap.Frequency, Width: ap.Width, SSID: ap.SSID,
		}
		if d.Model != "" {
			d.Product = "Cambium " + d.Model
		}
		if d.Host == "" {
			d.Host = mac
		}
		if ip, e := netip.ParseAddr(text(r[10])); e == nil && !ip.IsUnspecified() {
			d.IP = ip.String()
		}
		if aid := value(r[2], 1, 65535, 1); aid != nil {
			d.Index = int(*aid)
		}
		d.RX = value(r[4], -150, -1, 1)
		d.STARX = value(r[5], -150, -1, 1)
		d.ULSNR = value(r[6], -30, 100, 1)
		d.DLSNR = value(r[7], -30, 100, 1)
		d.ULMCS = value(r[8], 0, 255, 1)
		d.DLMCS = value(r[9], 0, 255, 1)
		d.SessionText = text(r[27])
		d.DLLink = value(r[28], 0, 1e6, 1)
		result = append(result, d)
	}
	sort.Slice(result[1:], func(i, j int) bool { return result[i+1].ID < result[j+1].ID })
	return result, nil
}

func (ap *Device) epmpInfo(p gosnmp.SnmpPDU) {
	if p.Value == nil || p.Type == gosnmp.NoSuchObject || p.Type == gosnmp.NoSuchInstance {
		return
	}
	switch p.Name {
	case system + "1.0":
		if s := text(p); s != "" {
			ap.Version = s
		}
	case system + "2.0":
		switch text(p) {
		case "10":
			ap.Model = "ePMP 2000"
		case "37", "40":
			ap.Model = "ePMP 3000"
		case "43", "44":
			ap.Model = "ePMP 3000L"
		case "62":
			ap.Model = "ePMP MP 3000"
		}
		if ap.Model != "" {
			ap.Product = "Cambium " + ap.Model
		}
	case system + "13.0":
		if s := text(p); s != "" {
			ap.Host = s
		}
	case system + "5.0":
		ap.MAC = epmpMAC(p)
	case system + "11.0":
		ap.SSID = text(p)
	case system + "9.0":
		ap.ConfiguredGain = value(p, 0, 60, 1)
	case system + "18.0":
		ap.Lat = value(p, -90, 90, 1)
	case system + "19.0":
		ap.Lon = value(p, -180, 180, 1)
	case sysUptime:
		ap.Uptime = value(p, 0, 4294967295, .01)
	case epmp + "1.2.1.0":
		if f := value(p, 2000, 8000, 1); f != nil {
			ap.Frequency = *f
		} else if f := value(p, 2000000, 8000000, .001); f != nil {
			ap.Frequency = *f
		}
	case wireless + "5.0":
		if width := map[string]float64{"1": 20, "2": 40, "3": 10, "4": 5, "5": 80, "6": 160}[text(p)]; width > 0 {
			ap.Width = &width
		}
	case system + "10.0":
		if ratio := map[string]float64{"1": 75, "2": 50, "3": 30, "35": 35, "40": 40, "45": 45, "55": 55, "60": 60, "65": 65, "70": 70}[text(p)]; ratio > 0 {
			ap.DLRatio = &ratio
		}
	}
}
