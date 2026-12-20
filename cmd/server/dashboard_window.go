package main

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/yellowman/wavecontrol/internal/cambium"
	"github.com/yellowman/wavecontrol/internal/stats"
	"github.com/yellowman/wavecontrol/internal/telemetryd"
)

// A window is a bounded list of IDs in the browser's current sort order.
// Never let an invalid or empty list fall through to the full inventory.
func dashboardIDs(w http.ResponseWriter, r *http.Request, external bool) ([]int64, bool) {
	q := r.URL.Query()
	if q.Get("view") != "window" {
		return nil, true
	}
	fields := strings.Split(q.Get("ids"), ",")
	if len(fields) > 256 {
		http.Error(w, "Too many dashboard rows", 400)
		return nil, false
	}
	ids := make([]int64, 0, len(fields))
	for _, field := range fields {
		id, err := strconv.ParseInt(field, 10, 64)
		if err != nil || id == 0 || (id < 0) != external {
			http.Error(w, "Invalid dashboard row", 400)
			return nil, false
		}
		ids = append(ids, id)
	}
	return ids, true
}

// Only fields used for ordering, filtering, search, selection and tree state
// belong here. The browser and the full views share the same sort functions.
var indexFields = []string{
	"id", "hostname", "mac", "ip_address", "parent_id", "role", "managed", "alertable", "alert_silenced_until",
	"product", "model", "platform", "flavor", "firmware", "firmware_version", "site_id", "site_name", "region_name",
	"status", "status_reason", "online", "gps_lat", "gps_lon", "signal", "distance", "signal_60ghz", "signal_ltu", "signal_5ghz", "signal_airmax",
	"remote_signal", "signal_per_chain", "remote_signal_per_chain", "capacity_60ghz", "capacity_ltu", "capacity_5ghz",
}

type indexAntenna struct {
	Gain int `json:"gain"`
}

type indexRadio struct {
	Quality        string        `json:"signal_quality,omitempty"`
	RemoteQuality  string        `json:"remote_signal_quality,omitempty"`
	ID             string        `json:"id,omitempty"`
	Frequency      int           `json:"frequency,omitempty"`
	Band           string        `json:"display_band_override,omitempty"`
	Connected      *bool         `json:"connected,omitempty"`
	TX             int           `json:"tx_power,omitempty"`
	EIRP           int           `json:"tx_power_eirp,omitempty"`
	Antenna        *indexAntenna `json:"antenna,omitempty"`
	Gain           float64       `json:"remote_antenna_gain,omitempty"`
	Signal         int           `json:"signal,omitempty"`
	Combined       int           `json:"signal_combined,omitempty"`
	Chains         []int         `json:"signal_per_chain,omitempty"`
	Ideal          int           `json:"ideal_signal,omitempty"`
	Remote         int           `json:"remote_signal,omitempty"`
	RemoteCombined int           `json:"remote_signal_combined,omitempty"`
	RemoteChains   []int         `json:"remote_signal_per_chain,omitempty"`
	RemoteIdeal    int           `json:"remote_ideal_signal,omitempty"`
}

func dashboardIndex(d map[string]any) map[string]any {
	row := make(map[string]any, 26)
	for _, k := range indexFields {
		if v, ok := d[k]; ok && v != "" {
			row[k] = v
		}
	}
	for _, slot := range []string{"radio_60ghz", "radio_5ghz", "radio_ltu", "radio_6ghz"} {
		switch v := d[slot].(type) {
		case *stats.RadioStats:
			radio := indexRadio{
				ID: v.ID, Frequency: v.Frequency, Band: v.DisplayBandOverride,
				TX: v.TxPower, EIRP: v.TxPowerEIRP, Quality: v.SignalQuality,
				Signal: v.Signal, Combined: v.SignalCombined, Chains: v.SignalPerChain,
			}
			if v.Antenna.Gain > 0 {
				radio.Antenna = &indexAntenna{v.Antenna.Gain}
			}
			row[slot] = radio
		case *stats.PeerRadioStats:
			row[slot] = indexRadio{
				ID: v.ID, Frequency: v.Frequency, Band: v.DisplayBandOverride, Connected: &v.Connected,
				Signal: v.Signal, Combined: v.SignalCombined, Chains: v.SignalPerChain, Ideal: v.IdealSignal,
				Quality: v.SignalQuality, RemoteQuality: v.RemoteSignalQuality,
				Remote: v.RemoteSignal, RemoteCombined: v.RemoteSignalCombined, RemoteChains: v.RemoteSignalPerChain,
				RemoteIdeal: v.RemoteIdealSignal, Gain: v.RemoteAntennaGain,
			}
		}
	}
	return row
}

func dashboardFeed[T any](w http.ResponseWriter, r *http.Request, rows []T, id func(T) int64, compact func(*T)) ([]T, bool) {
	ids, ok := dashboardIDs(w, r, true)
	if !ok {
		return nil, false
	}
	if ids != nil {
		wanted := make(map[int64]bool, len(ids))
		for _, v := range ids {
			wanted[v] = true
		}
		subset := make([]T, 0, len(ids))
		for _, row := range rows {
			if wanted[id(row)] {
				subset = append(subset, row)
			}
		}
		return subset, true
	}
	if r.URL.Query().Get("view") == "index" {
		for i := range rows {
			compact(&rows[i])
		}
	}
	return rows, true
}

func compactCambium(d *cambium.Device) {
	v := d.Measurements
	d.Measurements = cambium.Measurements{SASPower: v.SASPower, RX: v.RX, Horizontal: v.Horizontal, Vertical: v.Vertical, Distance: v.Distance}
	d.STARX = v.STARX
	d.ConfiguredGain = v.ConfiguredGain
	d.Last, d.Width = "", nil
}

func compactTarana(d *telemetryd.Device) {
	v := d.Reading
	d.Reading = telemetryd.Reading{Loss: v.Loss, Range: v.Range, RX: v.RX}
	for _, r := range v.Radios {
		d.Radios = append(d.Radios, telemetryd.Radio{ID: r.ID, Frequency: r.Frequency, Loss: r.Loss})
	}
	d.Last, d.Azimuth, d.Tilt, d.Height = "", nil, nil, nil
}
