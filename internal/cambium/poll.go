// Package cambium reads the AP's session and short-interval quality tables.
// Subscriber IP addresses are display metadata, never polling targets.
package cambium

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gosnmp/gosnmp"
)

const (
	aps         = ".1.3.6.1.4.1.161.19.3.1."
	links       = aps + "4.1."
	quality     = aps + "13.1.1."
	description = ".1.3.6.1.2.1.1.1.0"
	name        = ".1.3.6.1.2.1.1.5.0"
	carrier     = aps + "7.37.0"
)

type Device struct {
	Family    string   `json:"family,omitempty"`
	SSID      string   `json:"ssid,omitempty"`
	Model     string   `json:"model,omitempty"`
	Width     *float64 `json:"channel_width,omitempty"`
	Lat       *float64 `json:"gps_lat,omitempty"`
	Lon       *float64 `json:"gps_lon,omitempty"`
	ID        int64    `json:"id"`
	AP        int      `json:"ap_id"`
	Parent    int64    `json:"parent_id,omitempty"`
	Role      string   `json:"role"`
	Platform  string   `json:"platform"`
	Product   string   `json:"product"`
	Host      string   `json:"hostname"`
	IP        string   `json:"ip_address"`
	MAC       string   `json:"mac"`
	Version   string   `json:"firmware_version"`
	Status    string   `json:"status"`
	Reason    string   `json:"status_reason,omitempty"`
	Last      string   `json:"last_seen,omitempty"`
	Frequency float64  `json:"frequency,omitempty"`
	Measurements
}
type Measurements struct {
	EPMPReadings
	SASPower *float64 `json:"sas_eirp,omitempty"`
	Radio
	Index      int      `json:"luid,omitempty"`
	RX         *float64 `json:"ap_rx,omitempty"`
	Horizontal *float64 `json:"rx_h,omitempty"`
	Vertical   *float64 `json:"rx_v,omitempty"`
	SNRH       *float64 `json:"snr_h,omitempty"`
	SNRV       *float64 `json:"snr_v,omitempty"`
	DL         *float64 `json:"dl_quality,omitempty"`
	UL         *float64 `json:"ul_quality,omitempty"`
	LQI        *float64 `json:"lqi,omitempty"`
	Beacon     *float64 `json:"beacon,omitempty"`
	DLMod      *float64 `json:"dl_mod,omitempty"`
	ULMod      *float64 `json:"ul_mod,omitempty"`
	DLRate     *float64 `json:"dl_limit,omitempty"`
	ULRate     *float64 `json:"ul_limit,omitempty"`
	Distance   *float64 `json:"distance,omitempty"`
	Session    *float64 `json:"session_seconds,omitempty"`
	ReRegs     *float64 `json:"reregistrations,omitempty"`
}

func identity(id int, mac string) int64 {
	// Native IDs are positive. The first 52 negative bits belong to telemetryd.
	sum := sha256.Sum256([]byte(fmt.Sprintf("pmp/%d/%s", id, mac)))
	return -(1 << 52) - int64(binary.BigEndian.Uint64(sum[:8])>>12)
}
func AP(id int, ip string) Device {
	return Device{ID: identity(id, ""), AP: id, IP: ip, Host: ip, Platform: "cambium", Role: "ap", Product: "Cambium PMP AP", Status: "unknown"}
}
func text(p gosnmp.SnmpPDU) string {
	if p.Value == nil {
		return ""
	}
	if b, ok := p.Value.([]byte); ok {
		return strings.TrimSpace(strings.TrimRight(string(b), "\x00"))
	}
	return fmt.Sprint(p.Value)
}
func value(p gosnmp.SnmpPDU, min, max, scale float64) *float64 {
	v, err := strconv.ParseFloat(text(p), 64)
	if err != nil || !(v >= min && v <= max) {
		return nil
	}
	v *= scale
	return &v
}

type agent interface {
	Get([]string) (*gosnmp.SnmpPacket, error)
	GetBulk([]string, uint8, uint32) (*gosnmp.SnmpPacket, error)
}

type table map[int]map[int]gosnmp.SnmpPDU

// Fetch only the requested columns. Columns can end at different rows, and
// agents can truncate a GetBulk response to fit their packet size.
func read(c agent, root string, cols ...int) (table, error) {
	rows := table{}
	for _, col := range cols {
		prefix := root + strconv.Itoa(col)
		cursor := prefix
		last := -1
		for {
			res, err := c.GetBulk([]string{cursor}, 0, 12)
			if err != nil || res.Error != gosnmp.NoError || len(res.Variables) == 0 {
				return nil, errors.New("incomplete SNMP table")
			}
			done := false
			for _, p := range res.Variables {
				if p.Type == gosnmp.EndOfMibView || p.Type == gosnmp.NoSuchObject || p.Type == gosnmp.NoSuchInstance || !strings.HasPrefix(p.Name, prefix+".") {
					done = true
					break
				}
				index, err := strconv.Atoi(strings.TrimPrefix(p.Name, prefix+"."))
				if err != nil || index <= last || index > 65535 || len(rows) > 1024 {
					return nil, errors.New("invalid session index")
				}
				last = index
				cursor = p.Name
				if rows[index] == nil {
					rows[index] = map[int]gosnmp.SnmpPDU{}
				}
				rows[index][col] = p
			}
			if done {
				break
			}
		}
	}
	return rows, nil
}

func Poll(ctx context.Context, id int, ip, community string) ([]Device, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	c := &gosnmp.GoSNMP{Target: ip, Port: 161, Version: gosnmp.Version2c, Community: community, Context: ctx, Timeout: 2 * time.Second, Retries: 1}
	if err := c.Connect(); err != nil {
		return nil, errors.New("Cannot reach the AP")
	}
	defer c.Conn.Close()
	return pollAP(c, AP(id, ip))
}

func pollAP(c agent, ap Device) ([]Device, error) {
	res, err := c.Get([]string{description, name, carrier})
	if err != nil || res.Error != gosnmp.NoError {
		return nil, errors.New("No SNMP response. Check the AP address, community and access rules.")
	}
	for _, p := range res.Variables {
		switch p.Name {
		case description:
			ap.Version = text(p)
		case name:
			if s := text(p); s != "" {
				ap.Host = s
			}
		case carrier:
			if v := value(p, 100000, 10000000, 0.001); v != nil {
				ap.Frequency = *v
			}
		}
	}
	desc := " " + strings.ToUpper(ap.Version) + " "
	if !strings.Contains(desc, " CANOPY ") || !strings.Contains(desc, " AP ") {
		return pollEPMP(c, ap)
	}
	// Keep optional radio fields independent of the required session table.
	for _, oids := range radioOIDs {
		if reply, e := c.Get(oids); e == nil && reply.Error == gosnmp.NoError {
			ap.radioInfo(reply.Variables)
		}
	}
	if ap.Lat == nil || ap.Lon == nil || (*ap.Lat == 0 && *ap.Lon == 0) {
		ap.Lat = nil
		ap.Lon = nil
	}
	rows, err := read(c, links, 20, 19, 33, 69, 30, 34, 87, 88, 84, 74, 66, 46, 26, 36, 38)
	if err != nil {
		return nil, err
	}
	models, _ := read(c, links, 90)
	// CBRS SAS EIRP in use is not necessarily instantaneous power under ATPC.
	var cbrs table
	if ap.Frequency >= 3550 && ap.Frequency <= 3700 {
		cbrs, _ = read(c, aps+"14.3.1.", 27)
	}
	for idx, r := range rows {
		r[90] = models[idx][90]
		r[27] = cbrs[idx][27]
	}
	lqi, err := read(c, quality, 2, 3, 6, 4, 7, 10)
	if err != nil {
		return nil, err
	}
	// LUIDs can be reused on a re-registration. Verify ownership at both ends.
	check, err := read(c, links, 20)
	if err != nil {
		return nil, err
	}
	return project(ap, rows, lqi, check)
}
func project(ap Device, rows, lqi, check table) ([]Device, error) {
	ap.Status = "online"
	ap.Last = time.Now().UTC().Format(time.RFC3339Nano)
	result := []Device{ap}
	seen := map[string]bool{}
	for idx, r := range rows {
		if r[20].Value == nil {
			continue
		}
		raw, _ := r[20].Value.([]byte)
		confirmed, _ := check[idx][20].Value.([]byte)
		if len(raw) != 6 || !bytes.Equal(raw, confirmed) {
			return nil, errors.New("AP session changed during poll")
		}
		mac := net.HardwareAddr(raw).String()
		if seen[mac] || mac == "00:00:00:00:00:00" {
			return nil, errors.New("Ambiguous subscriber identity")
		}
		seen[mac] = true
		d := Device{ID: identity(ap.AP, mac), AP: ap.AP, Parent: ap.ID, Role: "sta", Platform: ap.Platform, Product: "Cambium PMP SM", Host: text(r[33]), MAC: mac, Version: text(r[30]), Status: "online", Last: ap.Last, Frequency: ap.Frequency}
		d.Width = ap.Width
		code := text(r[90])
		if model := subscriberModels[code]; model != "" {
			d.Model = model
			d.Product = "Cambium " + model + " SM"
		} else if n, err := strconv.Atoi(code); err == nil && n > 0 {
			d.Product = fmt.Sprintf("Cambium PMP SM (type %d)", n)
		}
		if d.Host == "" {
			d.Host = mac
		}
		if ip, err := netip.ParseAddr(text(r[69])); err == nil && !ip.IsUnspecified() {
			d.IP = ip.String()
		}
		if state := text(r[19]); state != "1" {
			d.Status = "unknown"
			d.Reason = map[string]string{"0": "Idle", "2": "Clearing", "3": "Re-registering", "4": "Authenticating", "5": "Registering", "6": "Not in use"}[state]
			if d.Reason == "" {
				d.Reason = "Session not confirmed"
			}
			if state == "0" || state == "6" {
				d.Status = "offline"
			}
			d.Index = idx
			d.Last = ""
			result = append(result, d)
			continue
		}
		q := lqi[idx]
		// WHISP-APS-MIB reports round-trip nanoseconds, hundredths of a
		// second for TimeTicks and tenths for the minute modulation averages.
		d.Measurements = Measurements{
			SASPower: value(r[27], 1, 65, 1),
			Index:    idx, RX: value(r[34], -150, -1, 1), Horizontal: value(r[87], -150, -1, 1), Vertical: value(r[88], -150, -1, 1),
			SNRH: value(r[84], 0, 100, 1), SNRV: value(r[74], 0, 100, 1),
			Distance: value(r[66], 1, 2000000, 0.149896229), Session: value(r[46], 0, 4294967295, 0.01), ReRegs: value(r[26], 0, 4294967295, 1),
			DLRate: value(r[36], 0, 1e9, .001), ULRate: value(r[38], 0, 1e9, .001),
			DL: value(q[3], 0, 100, 1), UL: value(q[6], 0, 100, 1), LQI: value(q[2], 0, 100, 1), Beacon: value(q[10], 0, 100, 1),
			DLMod: value(q[4], 0, 80, .1), ULMod: value(q[7], 0, 80, .1),
		}
		result = append(result, d)
	}
	sort.Slice(result[1:], func(i, j int) bool { return result[i+1].ID < result[j+1].ID })
	return result, nil
}

// Assign permanent IDs after discovery succeeds and the AP is saved.
func Bind(rows []Device, id int) {
	for i := range rows {
		d := &rows[i]
		d.AP = id
		d.ID = identity(id, "")
		if d.Role == "sta" {
			d.ID = identity(id, d.MAC)
			d.Parent = rows[0].ID
		}
	}
}
