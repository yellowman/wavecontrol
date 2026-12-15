package airmax

import "testing"

func TestRadioFrequencyMHz(t *testing.T) {
	t.Parallel()
	var s Status
	parseWirelessLenient([]byte(`{"center1_freq":"2432"}`), &s.Wireless, "")
	if got := s.RadioFrequencyMHz(); got != 2432 {
		t.Errorf("fallback center frequency = %d MHz, want 2432", got)
	}
	s = Status{Airfiber: &AirfiberInfo{TXFrequency: 11645000, RXFrequency: 11155000}}
	if got := s.RadioFrequencyMHz(); got != 11645 {
		t.Errorf("airFiber TX frequency = %d MHz, want 11645", got)
	}
}
