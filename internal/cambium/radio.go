package cambium

import (
	"net"
	"strings"

	"github.com/gosnmp/gosnmp"
)

// WHISP-APS-MIB productType identifies the subscriber family, not the
// antenna option. In particular 450b does not imply High Gain.
var subscriberModels = map[string]string{
	"1": "PMP 450 MIMO", "2": "PMP 430 SISO", "3": "PMP 450 SISO", "4": "PTP 450",
	"5": "PMP 450i", "6": "PTP 450i", "7": "PMP 450b", "8": "PTP 450b",
}

const box = ".1.3.6.1.4.1.161.19.3.3."
const sysUptime = ".1.3.6.1.2.1.1.3.0"

var radioOIDs = [][]string{
	{box + "1.266.0", box + "1.3.0", box + "2.83.0", box + "2.14.0", box + "1.35.0", box + "1.288.0", box + "1.303.0", box + "2.88.0", box + "2.89.0", sysUptime},
	{aps + "1.223.0", aps + "3.2.0", aps + "3.3.0", aps + "3.19.0", aps + "12.1.29.0", aps + "12.1.40.0", aps + "10.1.1.2.1", aps + "10.1.1.6.1"},
}

// Live AP readings are discarded together with subscriber statistics on failure.
type Radio struct {
	ConfiguredGain *float64 `json:"configured_antenna_gain,omitempty"`
	Temperature    *float64 `json:"temperature,omitempty"`
	CPU            *float64 `json:"cpu,omitempty"`
	Uptime         *float64 `json:"uptime,omitempty"`
	EIRP           *float64 `json:"eirp,omitempty"`
	Frame          *float64 `json:"frame_ms,omitempty"`
	DLRatio        *float64 `json:"dl_ratio,omitempty"`
	Color          *float64 `json:"color_code,omitempty"`
	Sync           string   `json:"sync_status,omitempty"`
	Source         string   `json:"sync_source,omitempty"`
	Satellites     *float64 `json:"gps_satellites,omitempty"`
	DLUtil         *float64 `json:"dl_util,omitempty"`
	ULUtil         *float64 `json:"ul_util,omitempty"`
}

func (ap *Device) radioInfo(vars []gosnmp.SnmpPDU) {
	for _, p := range vars {
		if p.Value == nil || p.Type == gosnmp.NoSuchObject || p.Type == gosnmp.NoSuchInstance {
			continue
		}
		switch p.Name {
		case box + "1.266.0":
			if model := text(p); model != "" {
				ap.Model = model
				ap.Product = "Cambium " + model + " AP"
			}
		case box + "1.3.0":
			if mac, err := net.ParseMAC(text(p)); err == nil && len(mac) == 6 {
				ap.MAC = mac.String()
			}
		case box + "2.14.0":
			// External antenna configuration is not a factory-confirmed gain.
			ap.ConfiguredGain = value(p, 1, 50, 1)
		case box + "2.83.0":
			ap.Width = value(p, 1, 200, 1)
		case box + "1.35.0":
			ap.Temperature = value(p, -80, 160, 1)
		case box + "1.288.0":
			ap.CPU = value(p, 0, 100, 1)
		case box + "1.303.0":
			ap.EIRP = value(p, -50, 100, 1)
		case box + "2.88.0":
			ap.Lat = value(p, -90, 90, 1)
		case box + "2.89.0":
			ap.Lon = value(p, -180, 180, 1)
		case sysUptime:
			ap.Uptime = value(p, 0, 4294967295, .01)
		case aps + "1.223.0":
			if n := value(p, 0, 1, 1); n != nil {
				ms := 2.5 + 2.5*(*n)
				ap.Frame = &ms
			}
		case aps + "3.2.0":
			ap.Source = strings.TrimSpace(text(p))
		case aps + "3.3.0":
			ap.Sync = strings.TrimSpace(text(p))
		case aps + "3.19.0":
			ap.Satellites = value(p, 0, 256, 1)
		case aps + "12.1.29.0":
			ap.DLUtil = value(p, 0, 100, 1)
		case aps + "12.1.40.0":
			ap.ULUtil = value(p, 0, 100, 1)
		case aps + "10.1.1.2.1":
			ap.DLRatio = value(p, 1, 99, 1)
		case aps + "10.1.1.6.1":
			ap.Color = value(p, 0, 254, 1)
		}
	}
}
