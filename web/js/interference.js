import { getRadioBandKey, RADIO_BAND_LABELS, store } from './store.js?v=28'

export const DEFAULT_INTERFERENCE_THRESHOLDS = { warning: 10, critical: 25 }

export function interferenceThresholds(settings = {}) {
  const percent = (value, fallback) => {
    if (value == null || String(value).trim() === '') return fallback
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : fallback
  }
  const warning = percent(settings.interference_warning_pct, DEFAULT_INTERFERENCE_THRESHOLDS.warning)
  const critical = percent(settings.interference_critical_pct, DEFAULT_INTERFERENCE_THRESHOLDS.critical)
  return { warning, critical: Math.max(warning, critical) }
}

export function interferenceLevel(value, { warning, critical }) {
  if (!Number.isFinite(value) || value < 0 || value > 100 || !warning || value < warning) return null
  return value >= critical ? 'critical' : 'warning'
}

// A multi-radio AP counts once, at its highest measured interference.
// The legacy 5 GHz field can also carry a 2.4 GHz or other radio.
const slots = { radio_5ghz: '', radio_6ghz: '6 GHz', radio_60ghz: '60 GHz', radio_ltu: 'LTU' }

export function interferenceSummary(devices, settings) {
  const thresholds = interferenceThresholds(settings)
  const affected = []
  let reporting = 0
  let critical = 0
  for (const ap of devices) {
    if (ap.role !== 'ap' || store.getStatus(ap) !== 'online') continue
    let best
    for (const [key, fallback] of Object.entries(slots)) {
      const radio = ap[key] === undefined ? ap.wireless?.[key] : ap[key]
      const value = radio?.utilization?.interference
      if (!Number.isFinite(value) || value < 0 || value > 100 || (best && value <= best.value)) continue
      const band = RADIO_BAND_LABELS[getRadioBandKey(radio)] || radio.band || fallback
      best = { value, band, linkState: radio.link_state }
    }
    if (!best) continue
    reporting++
    const severity = interferenceLevel(best.value, thresholds)
    if (!severity) continue
    if (severity === 'critical') critical++
    affected.push({ ap, ...best, severity })
  }
  affected.sort((a, b) => b.value - a.value || a.ap.id - b.ap.id)
  return { thresholds, reporting, critical, affected }
}
