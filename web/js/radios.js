export const RADIO_BAND_LABELS = {
  band900: '900 MHz',
  band2: '2.4 GHz',
  band3: '3 GHz',
  band5: '5 GHz',
  band6: '6 GHz',
  band11: '11 GHz',
  band16: '16 GHz',
  band24: '24 GHz',
  band60: '60 GHz'
}

// Keep these MHz cutoffs in sync with stats.RadioBandLabel. The legacy slot
// can carry any airMAX/airFiber channel or a second 5 GHz Wave radio.
export function getRadioBandKey(radio) {
  if (radio?.display_band_override) {
    const label = radio.display_band_override.toLowerCase().replaceAll(' ', '')
    const key = Object.keys(RADIO_BAND_LABELS).find(k => label.startsWith(RADIO_BAND_LABELS[k].toLowerCase().replaceAll(' ', '')))
    if (key) return key
  }
  const f = Number(radio?.frequency || radio?.frequency_tx)
  if (f >= 57000) return 'band60'
  if (f >= 23000) return 'band24'
  if (f >= 15000) return 'band16'
  if (f >= 10500) return 'band11'
  if (f >= 5925) return 'band6'
  if (f >= 4900) return 'band5'
  if (f >= 2900) return 'band3'
  if (f >= 1800) return 'band2'
  if (f >= 800 && f < 1000) return 'band900'
  return ''
}

// Named API slots in link priority order. Slot names are not band labels.
export const radioSlots = ['60ghz','ltu','5ghz','6ghz']

export function channels(device) {
  if (device.tarana_radios?.length) return device.tarana_radios.filter(r=>r.frequency)
  const radios = radioSlots.map(slot=>device['radio_'+slot]).filter(r=>r?.frequency)
  return radios.length ? radios : device.frequency ? [device] : []
}
