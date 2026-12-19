package telemetryd

import (
	"cmp"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"math"
	"net/netip"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

type snapshot struct {
	Summary struct {
		Generated time.Time `json:"generated_at"`
		Streams   int       `json:"active_streams"`
		BNs       int       `json:"bn_count"`
		RNs       int       `json:"rn_count"`
	} `json:"summary"`
	BNs []node `json:"bns"`
	RNs []node `json:"rns"`
}

type node struct {
	ID         string      `json:"id"`
	Host       string      `json:"hostname"`
	Parent     string      `json:"parent_bn_id"`
	MAC        string      `json:"mac_address"`
	State      string      `json:"status"`
	Reason     string      `json:"status_reason"`
	Last       string      `json:"last_seen_at"`
	First      string      `json:"first_seen_at"`
	SourceTime string      `json:"last_source_timestamp"`
	Clock      string      `json:"timestamp_quality"`
	Identity   string      `json:"identity_quality"`
	Active     int         `json:"active_streams"`
	Reported   *int        `json:"reported_active_connections"`
	Fresh      int         `json:"fresh_rn_count"`
	Delta      *int        `json:"connection_count_delta"`
	Candidates []candidate `json:"parent_candidates"`
	Metrics    []metric    `json:"metrics,omitempty"`
}
type candidate struct {
	ID   string `json:"bn_id"`
	Last string `json:"last_seen_at"`
}

// Decode only resource keys used by WaveControl. Arbitrary path keys can
// be numerous and do not need a separate hash table per measurement.
type metricKeys struct {
	RadioID       string `json:"radio_id,omitempty"`
	LegacyRadioID string `json:"radio-id,omitempty"`
	ID            string `json:"id,omitempty"`
	Interface     string `json:"interface_name,omitempty"`
	Component     string `json:"component_name,omitempty"`
	CPU           string `json:"cpu_index,omitempty"`
	Address       string `json:"address_ip,omitempty"`
}

type metric struct {
	Path     string     `json:"base_path"`
	Text     string     `json:"value_text"`
	Keys     metricKeys `json:"keys"`
	Source   string     `json:"source_bn_id"`
	Age      float64    `json:"age_seconds"`
	Received string     `json:"received_at"`
	Clock    string     `json:"timestamp_quality"`
}
type Sample struct {
	Path     string `json:"path"`
	Key      string `json:"key,omitempty"`
	Value    string `json:"value"`
	Received string `json:"received"`
	Clock    string `json:"clock"`
}
type Radio struct {
	Utilization  *float64 `json:"utilization,omitempty"`
	ID           string   `json:"id"`
	Frequency    float64  `json:"frequency,omitempty"`
	Width        *float64 `json:"width,omitempty"`
	RX           *float64 `json:"rx,omitempty"`
	DL           *float64 `json:"dl_capacity,omitempty"`
	UL           *float64 `json:"ul_capacity,omitempty"`
	Interference *float64 `json:"inr,omitempty"`
	Loss         *float64 `json:"loss,omitempty"`
}
type Reading struct {
	Satellites  *float64          `json:"gps_satellites,omitempty"`
	ClockStatus string            `json:"clock_status,omitempty"`
	GPSLock     string            `json:"gps_lock,omitempty"`
	Ports       map[string]string `json:"port_speeds,omitempty"`
	DLPER       *float64          `json:"dl_per,omitempty"`
	ULPER       *float64          `json:"ul_per,omitempty"`
	Utilization *float64          `json:"utilization,omitempty"`
	Samples     []Sample          `json:"-"`
	Latency     *float64          `json:"latency,omitempty"`
	DLRate      *float64          `json:"dl_rate,omitempty"`
	ULRate      *float64          `json:"ul_rate,omitempty"`
	Temperature *float64          `json:"temperature,omitempty"`
	CPU         *float64          `json:"cpu,omitempty"`
	Memory      *float64          `json:"ram,omitempty"`
	Uptime      *float64          `json:"uptime,omitempty"`

	DL     *float64 `json:"dl_snr,omitempty"`
	UL     *float64 `json:"ul_snr,omitempty"`
	Loss   *float64 `json:"path_loss,omitempty"`
	Range  *float64 `json:"rf_range,omitempty"`
	RX     *float64 `json:"remote_signal,omitempty"`
	Radios []Radio  `json:"tarana_radios,omitempty"`
}
type Device struct {
	Part           string   `json:"part_number,omitempty"`
	Collector      string   `json:"collector"`
	CollectorError string   `json:"collector_error,omitempty"`
	SLA            string   `json:"sla,omitempty"`
	Network        string   `json:"network_id,omitempty"`
	Azimuth        *float64 `json:"azimuth,omitempty"`
	Tilt           *float64 `json:"tilt,omitempty"`
	Height         *float64 `json:"height_agl,omitempty"`

	ID       int64    `json:"id"`
	Parent   int64    `json:"parent_id,omitempty"`
	Role     string   `json:"role"`
	Platform string   `json:"platform"`
	Product  string   `json:"product"`
	Host     string   `json:"hostname"`
	MAC      string   `json:"mac"`
	IP       string   `json:"ip_address"`
	Firmware string   `json:"firmware_version,omitempty"`
	Model    string   `json:"model,omitempty"`
	Serial   string   `json:"serial,omitempty"`
	Lat      *float64 `json:"gps_lat,omitempty"`
	Lon      *float64 `json:"gps_lon,omitempty"`
	Status   string   `json:"status"`
	Online   bool     `json:"online"`
	Reason   string   `json:"status_reason"`
	Last     string   `json:"last_seen,omitempty"`
	Source   node     `json:"telemetryd"`
	Reading
}

// Native serial IDs are positive. Keep collector identities independent of
// IP, MAC, poll ordering and collector-local SNMP index assignments.
func identity(kind, id string) int64 {
	sum := sha256.Sum256([]byte("telemetryd/" + kind + "/" + id))
	return -1 - int64(binary.BigEndian.Uint64(sum[:8])>>12)
}

func project(s snapshot, namespace, name string) (View, error) {
	v := View{Enabled: true, Updated: s.Summary.Generated, Streams: s.Summary.Streams, Devices: make([]Device, 0, len(s.BNs)+len(s.RNs))}
	seen := map[int64]bool{}
	for _, kind := range []string{"BN", "RN"} {
		rows := s.BNs
		if kind == "RN" {
			rows = s.RNs
		}
		for _, n := range rows {
			id := identity(namespace+"/"+kind, n.ID)
			if n.ID == "" || seen[id] {
				return View{}, errors.New("Ambiguous telemetryd node identity")
			}
			seen[id] = true
			d := Device{Collector: name, ID: id, Platform: "tarana", Product: "Tarana " + kind, Role: "ap", Host: n.Host, MAC: n.MAC, Status: "unknown", Reason: n.Reason, Last: n.Last, Source: n}
			d.Source.Metrics = nil
			if d.Host == "" {
				d.Host = n.ID
			}
			if kind == "RN" {
				d.Role = "sta"
				parent := identity(namespace+"/BN", n.Parent)
				if n.State != "conflict" && seen[parent] {
					d.Parent = parent
				}
			}
			switch n.State {
			case "online_observed":
				d.Status = "online"
				d.Online = true
			case "offline_reported":
				d.Status = "offline"
			}
			if d.Reason == "" {
				d.Reason = n.State
			}
			d.mapMetrics(n.Metrics)
			if d.Model != "" {
				d.Product += " · " + d.Model
			} else if d.Part != "" {
				d.Product += " · " + d.Part
			}
			if d.Lat == nil || d.Lon == nil || (*d.Lat == 0 && *d.Lon == 0) {
				d.Lat = nil
				d.Lon = nil
			}
			v.Devices = append(v.Devices, d)
		}
	}
	return v, nil
}

// One node may retain several copies of a path after a reconnect or
// frequency change. Prefer the newest observation for each resource.
func (d *Device) mapMetrics(metrics []metric) {
	// Keep the full snapshot intact. Skip unused paths before ordering and
	// move only pointers when ranking observations by age.
	ordered := make([]*metric, 0, len(metrics))
	for i := range metrics {
		m := &metrics[i]
		path := m.Path
		if d.Role == "sta" {
			if !strings.HasPrefix(path, "/connections/connection/") || (m.Source != "" && m.Source != d.Source.Parent) {
				continue
			}
			path = strings.TrimPrefix(path, "/connections/connection")
		}
		if visible[path] && m.Text != "" && len(m.Text) <= 1024 {
			ordered = append(ordered, m)
		}
	}
	slices.SortStableFunc(ordered, func(a, b *metric) int { return cmp.Compare(a.Age, b.Age) })
	type key struct{ path, resource string }
	seen := map[key]bool{}
	radios := map[string]int{}
	for _, m := range ordered {
		p := m.Path
		if d.Role == "sta" {
			p = strings.TrimPrefix(p, "/connections/connection")
		}
		id := ""
		switch {
		case strings.HasPrefix(p, "/radios/radio/"):
			id = m.Keys.RadioID
			if id == "" {
				id = m.Keys.LegacyRadioID
			}
			if id == "" {
				id = m.Keys.ID
			}
		case strings.HasPrefix(p, "/interfaces/"):
			id = m.Keys.Interface
		case strings.HasPrefix(p, "/platform/components/"):
			id = m.Keys.Component
		case strings.HasPrefix(p, "/system/cpus/"):
			id = m.Keys.CPU
		}
		k := key{p, id}
		if seen[k] {
			continue
		}
		seen[k] = true
		x, err := strconv.ParseFloat(m.Text, 64)
		numeric := err == nil && !math.IsNaN(x) && !math.IsInf(x, 0)
		// Keep last-known installation and inventory fields on offline nodes.
		field := p
		if id == "sys" {
			field = strings.Replace(p, "/platform/components/component/", "/platform/", 1)
		}
		switch field {
		case "/platform/state/software-version":
			d.Firmware = m.Text
		case "/platform/state/part-no":
			d.Part = m.Text
		case "/platform/state/model-name":
			d.Model = m.Text
		case "/platform/state/serial-no":
			d.Serial = m.Text
		case "/sla/state/name", "/state/sla-profile":
			d.SLA = m.Text
		case "/radios/global/state/network-id", "/radios/global/state/preferred-network-id":
			d.Network = m.Text
		case "/interfaces/interface/subinterfaces/subinterface/ipv4/addresses/address/state/prefix-length":
			if id == "in-backhaul" {
				if ip, e := netip.ParseAddr(m.Keys.Address); e == nil && !ip.IsUnspecified() {
					d.IP = ip.String()
				}
			}
		case "/system/install/state/latitude":
			if numeric && math.Abs(x) <= 90 {
				d.Lat = &x
			}
		case "/system/install/state/longitude":
			if numeric && math.Abs(x) <= 180 {
				d.Lon = &x
			}
		case "/system/install/state/height-agl":
			if numeric {
				d.Height = &x
			}
		case "/system/install/state/azimuth":
			if numeric {
				d.Azimuth = &x
			}
		case "/system/install/state/tilt":
			if numeric {
				d.Tilt = &x
			}
		}
		if !d.Online || m.Age > 120 || m.Age < 0 {
			continue
		}
		if visible[p] {
			d.Samples = append(d.Samples, Sample{p, id, m.Text, m.Received, m.Clock})
		}
		switch field {
		case "/system/clock/state/gps/lock-status":
			d.GPSLock = m.Text
		case "/system/clock/state/status":
			d.ClockStatus = m.Text
		case "/interfaces/interface/ethernet/state/negotiated-port-speed":
			if id != "" && m.Text != "SPEED_UNKNOWN" {
				if d.Ports == nil {
					d.Ports = make(map[string]string)
				}
				d.Ports[id] = strings.TrimPrefix(m.Text, "SPEED_")
			}
		}
		if !numeric {
			continue
		}
		switch field {
		case "/state/counters/dl-packet-error-rate":
			d.DLPER = &x
		case "/state/counters/ul-packet-error-rate":
			d.ULPER = &x
		case "/system/clock/state/gps/number-of-satellites":
			d.Satellites = &x
		case "/connections/global/state/resource-utilization/total/avg":
			d.Utilization = &x
		case "/state/dl-snr":
			d.DL = &x
		case "/state/ul-snr":
			d.UL = &x
		case "/state/path-loss":
			d.Loss = &x
		case "/state/rf-range":
			if x >= 0 {
				d.Range = &x
			}
		case "/state/counters/dl-rate", "/connections/global/state/dl-subscriber-rate":
			d.DLRate = &x
		case "/state/counters/ul-rate", "/connections/global/state/ul-subscriber-rate":
			d.ULRate = &x
		case "/diag/state/latency/avg":
			d.Latency = &x
		case "/platform/state/temperature/avg":
			d.Temperature = &x
		case "/platform/state/memory/utilized":
			d.Memory = &x
		case "/system/state/uptime":
			d.Uptime = &x
		case "/system/cpus/cpu/state/total/avg":
			if d.CPU == nil || x > *d.CPU {
				d.CPU = &x
			}
		}
		if !strings.HasPrefix(p, "/radios/radio/state/") || !visible[p] {
			continue
		}
		idx, exists := radios[id]
		if !exists {
			idx = len(d.Radios)
			radios[id] = idx
			d.Radios = append(d.Radios, Radio{ID: id})
		}
		r := &d.Radios[idx]
		switch strings.TrimPrefix(p, "/radios/radio/state/") {
		case "resource-utilization/total/avg":
			r.Utilization = &x
		case "operating-frequency":
			if x > 0 {
				r.Frequency = x / 1000
			}
		case "channel-width":
			r.Width = &x
		case "potential-capacity/dl/avg":
			r.DL = &x
		case "potential-capacity/ul/avg":
			r.UL = &x
		case "interference-noise-ratio/max":
			r.Interference = &x
		case "path-loss/instant":
			r.Loss = &x
		case "rx-signal-level/avg":
			if x < 0 && x >= -200 {
				r.RX = &x
			}
		}
	}
	sort.Slice(d.Radios, func(i, j int) bool { return d.Radios[i].ID < d.Radios[j].ID })
	for _, r := range d.Radios {
		if d.Role == "sta" && r.RX != nil && (d.RX == nil || *r.RX < *d.RX) {
			d.RX = r.RX
		}
	}
	sort.Slice(d.Samples, func(i, j int) bool {
		a, b := d.Samples[i], d.Samples[j]
		if a.Path == b.Path {
			return a.Key < b.Key
		}
		return a.Path < b.Path
	})
}
