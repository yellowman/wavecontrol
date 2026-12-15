// Report views can use only the rows captured in the saved snapshot.
const rows = value => Array.isArray(value) ? value : []

// The live endpoint wraps its samples with a count. Saved reports use arrays.
export function reportHistorySamples(history) {
  return Array.isArray(history) ? history : rows(history?.samples)
}

export function reportTimestamp(value) {
  return value && !String(value).startsWith('0001-01-01') ? value : ''
}

export function measuredSpread(issue, side) {
  if (rows(issue[`${side}_chains`]).length < 2) return null
  const spread = issue[`${side}_spread_db`]
  return Number.isFinite(spread) ? spread : null
}

// Older reports include a copy of some AP measurements as station
// device findings. Flag exact matches without removing captured rows.
export function matchingChainCopies(issues) {
  const key = issue => JSON.stringify([issue.mac.trim().toLowerCase(), issue.band, issue.ap_chains])
  const comparable = rows(issues).filter(item => item.mac && item.band && rows(item.ap_chains).length >= 2)
  const links = new Set(comparable.filter(item => item.scope === 'peer').map(key))
  return comparable.filter(item => item.scope === 'device' && links.has(key(item))).length
}

function capturedSiteCounts(sites, devices) {
  const counts = new Map()
  for (const device of devices) {
    const name = device.site || 'Unassigned'
    const count = counts.get(name) || { online: 0, offline: 0, total: 0 }
    count.total++
    if (device.status === 'online' || device.status === 'offline') count[device.status]++
    counts.set(name, count)
  }
  return sites.map(site => {
    if (site.online + site.offline + site.unknown === site.total) return site
    const count = counts.get(site.site || 'Unassigned') || { online: 0, offline: 0, total: 0 }
    if (count.total !== site.metrics || count.total > site.total) {
      return { ...site, online: null, offline: null, unknown: null }
    }
    const { online, offline } = count
    return { ...site, online, offline, unknown: site.total - online - offline }
  })
}

function capturedClientCounts(aps, stations, samples) {
  const byParent = new Map()
  let captured = 0
  for (const station of stations) {
    if (!(station.signal < 0 && station.signal > -120)) continue
    captured++
    if (station.status !== 'online') continue
    if (!station.parent_id || !['good', 'fair', 'poor'].includes(station.signal_quality)) return null
    const counts = byParent.get(station.parent_id) || { measured_clients: 0, poor_clients: 0 }
    counts.measured_clients++
    if (station.signal_quality === 'poor') counts.poor_clients++
    byParent.set(station.parent_id, counts)
  }
  if (captured !== samples || aps.some(ap => !ap.id)) return null
  return aps.map(ap => {
    const { measured_clients = 0, poor_clients = 0 } = byParent.get(ap.id) || {}
    const poor_pct = measured_clients ? 100 * poor_clients / measured_clients : 0
    return { ...ap, measured_clients, poor_clients, poor_pct }
  })
}

export function performanceView(data) {
  let aps = rows(data.ap_devices)
  let stations = rows(data.sta_devices)
  if (!aps.length && !stations.length) {
    aps = rows(data.devices).filter(device => !device.is_sta)
    stations = rows(data.devices).filter(device => device.is_sta)
  }
  let sites = rows(data.site_summary)
  let risk = rows(data.capacity_risk)
  let riskCount = data.summary?.capacity_risk_count ?? risk.length
  const missing = rows(data.missing_devices)
  const missingCount = data.coverage?.missing_metrics ?? missing.length
  const notes = []
  const legacy = !(data.report_version >= 3)
  if (legacy) {
    notes.push('These saved rates can include radio capacity and both ends of a link.')
  }
  // Version 2 counted stations without signal in the denominator and
  // omitted site status totals. Reconcile only complete captured rows.
  if (data.report_version === 2) {
    const devices = [...aps, ...stations]
    const complete = devices.length === data.coverage?.metrics_devices &&
      new Set(devices.map(device => device.id)).size === devices.length &&
      devices.every(device => device.id && ['online', 'offline', 'unknown'].includes(device.status))
    if (complete) {
      sites = capturedSiteCounts(sites, devices)
      const corrected = capturedClientCounts(aps, stations, data.coverage.signal_samples)
      if (corrected) {
        aps = corrected
        risk = aps.filter(ap => ap.poor_pct >= 20).sort((a, b) =>
          b.poor_pct - a.poor_pct || String(a.hostname || '').localeCompare(String(b.hostname || '')))
        riskCount = risk.length
      }
      notes.push(corrected
        ? 'Site status and AP risk use the saved device rows. Only online stations with a signal count toward risk.'
        : 'Site status uses the saved device rows. Original AP risk may include stations without a signal.')
    } else {
      notes.push('Incomplete device rows prevent recalculating AP risk and site status.')
    }
  }
  return { aps, stations, sites, risk, riskCount, missing, missingCount, legacy, notes }
}

export function reportRate(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—'
  const rate = Number(value)
  const magnitude = Math.abs(rate)
  if (magnitude >= 1e9) return `${(rate / 1e9).toFixed(1)} Gbps`
  if (magnitude >= 1e6) return `${(rate / 1e6).toFixed(1)} Mbps`
  if (magnitude >= 1e3) return `${(rate / 1e3).toFixed(1)} Kbps`
  return `${rate} bps`
}

export function formatCompareValue(value, key, delta = false) {
  if (!Number.isFinite(value)) return '—'
  if (key.endsWith('_rate')) return reportRate(value)
  if (key.endsWith('_pct') || key === 'uptime') {
    if (!delta) return `${value.toFixed(1)}%`
    return `${value.toFixed(1)} percentage ${Math.abs(value) === 1 ? 'point' : 'points'}`
  }
  if (key === 'avg_signal') return `${value.toFixed(1)} ${delta ? 'dB' : 'dBm'}`
  if (key === 'threshold_db') return `${value} dB`
  return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(2)
}
