package stats

import "strings"

const (
	fiveGHzStartMHz = 4900
	sixGHzStartMHz  = 5925
)

// Is5GHzFrequency requires a known channel. The Radio5GHz slot also carries
// airMAX and airFiber signals from other bands.
func Is5GHzFrequency(mhz int) bool {
	return mhz >= fiveGHzStartMHz && mhz < sixGHzStartMHz
}

// RadioBandLabel uses the operating frequency, not the legacy radio slot.
// The dashboard uses the same band cutoffs. Explicit labels distinguish, for
// example, a second 5 GHz MLO radio carried in the 6 GHz slot.
func RadioBandLabel(mhz int, override, fallback string) string {
	if label := strings.TrimSpace(override); label != "" {
		return label
	}
	switch {
	case mhz >= 57000:
		return "60 GHz"
	case mhz >= 23000:
		return "24 GHz"
	case mhz >= 15000:
		return "16 GHz"
	case mhz >= 10500:
		return "11 GHz"
	case mhz >= sixGHzStartMHz:
		return "6 GHz"
	case mhz >= fiveGHzStartMHz:
		return "5 GHz"
	case mhz >= 2900:
		return "3 GHz"
	case mhz >= 1800:
		return "2.4 GHz"
	case mhz >= 800 && mhz < 1000:
		return "900 MHz"
	default:
		return fallback
	}
}
