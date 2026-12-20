import {dashboardBudget} from './path-loss.js?v=5'
// Both table renderers and both sort modes use these same readings. Always
// prefer combined signal values calculated by the server when available.
export function dashboardName(d) {
  if (d.hostname) return d.hostname
  if (d.product && d.ip_address) return `${d.product} (${d.ip_address})`
  return d.product || d.ip_address || d.mac || ''
}

export function getSignal60GHz(d) {
  return d.radio_60ghz?.signal_combined || d.signal_60ghz || d.radio_60ghz?.signal || 0
}

export function getSTASignal60GHz(d) {
  return d.radio_60ghz?.remote_signal_combined || d.radio_60ghz?.remote_signal || 0
}

// The AP RX and STA RX columns also carry airMAX, airFiber and LTU readings.
export function getSignal5GHz(d) {
  if (d.platform === "cambium") return d.ap_rx || 0
  return d.radio_5ghz?.signal_combined || d.radio_ltu?.signal_combined ||
    d.signal_5ghz || d.signal_ltu || d.signal_airmax ||
    d.radio_5ghz?.signal || d.radio_ltu?.signal || 0
}

// Wave also copies the main radio into the legacy top-level fields. Never
// put its 60 GHz reading (including chains) in the backup radio's column.
function legacyLinkSignal(d) {
  if (d.radio_ltu || d.platform === 'airmax') return d
  if (d.radio_60ghz || d.signal_60ghz || d.radio_5ghz?.id === 'backup' || d.radio_6ghz?.id === 'main') return null
  return d
}

export function stationLinkSource(d) {
  for (const radio of [d.radio_5ghz, d.radio_ltu, legacyLinkSignal(d)]) {
    if (radio?.remote_signal_combined || radio?.remote_signal) return radio
  }
  return null
}

export function getSTASignal5GHz(d) {
  if (d.platform === 'cambium') return d.sta_rx || 0
  const source = stationLinkSource(d)
  return source?.remote_signal_combined || source?.remote_signal || 0
}

export function getSignal5GHzChains(d) {
  if (d.platform === "cambium") return [d.rx_h,d.rx_v]
  if (d.radio_5ghz?.signal_per_chain?.length) return d.radio_5ghz.signal_per_chain
  if (d.radio_ltu?.signal_per_chain?.length) return d.radio_ltu.signal_per_chain
  if (d.signal_per_chain?.length) return d.signal_per_chain
  const signal = d.signal_5ghz || d.signal_ltu || d.signal_airmax
  return signal ? [signal] : []
}

export function getSTASignal5GHzChains(d) {
  if (d.telemetryd) return [] // Carrier RX is not an individual antenna chain.
  if (d.radio_5ghz?.remote_signal_per_chain?.length) return d.radio_5ghz.remote_signal_per_chain
  if (d.radio_ltu?.remote_signal_per_chain?.length) return d.radio_ltu.remote_signal_per_chain
  const legacy = legacyLinkSignal(d)
  if (legacy?.remote_signal_per_chain?.length) return legacy.remote_signal_per_chain
  const signal = d.radio_5ghz?.remote_signal || d.radio_ltu?.remote_signal || legacy?.remote_signal
  return signal ? [signal] : []
}

// Menu, header, row cells and sort keys share the same column definitions.
export const signalColumns = [
  { key: 'sta60', sort: 'sta_60ghz', label: 'STA 60G', downlink: true, band: '60ghz', read: getSTASignal60GHz },
  { key: 'sta5', sort: 'sta_5ghz', label: 'STA RX', downlink: true, band: '5ghz', read: getSTASignal5GHz },
  { key: 'sta5c0', sort: 'sta_5ghz_c0', label: 'STA C0', downlink: true, chain: true, read: d => getSTASignal5GHzChains(d)[0] },
  { key: 'sta5c1', sort: 'sta_5ghz_c1', label: 'STA C1', downlink: true, chain: true, read: d => getSTASignal5GHzChains(d)[1] },
  { key: 'signal60', sort: 'signal_60ghz', label: 'AP 60G', band: '60ghz', read: getSignal60GHz },
  { key: 'signal5', sort: 'signal_5ghz', label: 'AP RX', band: '5ghz', read: getSignal5GHz },
  { key: 'signal5c0', sort: 'signal_5ghz_c0', label: 'AP C0', chain: true, read: d => getSignal5GHzChains(d)[0] },
  { key: 'signal5c1', sort: 'signal_5ghz_c1', label: 'AP C1', chain: true, read: d => getSignal5GHzChains(d)[1] }
]

export function signalQualityForColumn(d, column) {
  if (column.chain) return
  if (column.band === '60ghz') {
    return column.downlink ? d.radio_60ghz?.remote_signal_quality : d.radio_60ghz?.signal_quality
  }
  return column.downlink ? stationLinkSource(d)?.remote_signal_quality :
    d.radio_5ghz?.signal_quality || d.radio_ltu?.signal_quality
}

// A summary may fall back to AP RX. Explicit STA columns never do.
const combinedColumns = signalColumns.filter(column => !column.chain)
export function preferredSignal(d) {
  for (const column of combinedColumns) {
    const signal = column.read(d)
    if (signal) return { signal, band: column.band, quality: signalQualityForColumn(d, column), label: column.label }
  }
  return { signal: d.signal_level || d.signal || 0, band: '5ghz', label: 'Signal' }
}

export function getCapacity(d) {
  return d.capacity_60ghz || d.radio_60ghz?.capacity?.combined ||
    d.capacity_ltu || d.radio_ltu?.capacity?.combined ||
    d.capacity_5ghz || d.radio_5ghz?.capacity?.combined || 0
}

// Extract clean firmware version from full firmware string
// "AFLTU.ar934x.v2.4.0.hash123.date" -> "v2.4.0"
// "GMC.ipq5018.v4.1.0.deda4ab.251212" -> "v4.1.0"
// "XC.qca955x.v8.7.0" -> "v8.7.0"
// "v2.4.0.00017" -> "v2.4.0.00017" (preserve build numbers)
function extractFirmwareVersion(firmware) {
  if (!firmware) return ''

  // Find ".v" to locate version start
  const idx = firmware.indexOf('.v')
  if (idx > 0) {
    firmware = firmware.substring(idx + 1)
  } else if (!firmware.startsWith('v')) {
    // If it doesn't have ".v" or start with "v", return as-is
    // (might be a clean version already)
    return firmware
  }

  // Parse version parts
  if (firmware.startsWith('v')) {
    const parts = firmware.split('.')
    const result = []
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      if (i === 0) {
        result.push(p)
        continue
      }
      // Keep numeric parts, stop at hash/date
      if (p.length > 0 && p[0] >= '0' && p[0] <= '9') {
        // Check if it looks like a hash (6+ hex chars)
        if (p.length >= 6 && /^[0-9a-fA-F]+$/.test(p.substring(0, 6))) {
          break
        }
        result.push(p)
      } else {
        break
      }
    }
    if (result.length >= 2) {
      return result.join('.')
    }
  }

  return firmware
}

// Get display firmware version - extract clean version and strip 'v' prefix
export function getDisplayFirmware(device) {
  let fw = ''
  // Try firmware field first, then firmware_version
  if (device.firmware) fw = device.firmware
  else if (device.firmware_version) fw = device.firmware_version
  else return '-'

  // Extract clean version (removes platform prefix, keeps build numbers)
  fw = extractFirmwareVersion(fw)

  // Strip leading 'v' for cleaner display
  if (fw.startsWith('v')) fw = fw.substring(1)
  return fw
}

// Natural order handles dotted IPv4 addresses, versions and names like AP 2
// and AP 10. A MAC address has fixed-width hexadecimal digits instead.
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const textKeys = {
  hostname: dashboardName,
  ip: d => d.ip_address,
  mac: d => d.mac?.replace(/[:-]/g, '').toLowerCase(),
  product: d => d.product || d.model,
  site: d => d.site_name,
  firmware: getDisplayFirmware
}
const numberKeys = {
  ...Object.fromEntries(signalColumns.map(column => [column.sort, column.read])),
  distance: d => d.distance ?? d.rf_range,
  capacity: getCapacity
}

function valueFor(device, column) {
  if (textKeys[column]) {
    const text = String(textKeys[column](device) ?? '').trim()
    return text && text !== '-' ? text : null
  }
  // Zero is the dashboard's placeholder for an unavailable measurement.
  const value = Number(numberKeys[column](device))
  return Number.isFinite(value) && value !== 0 ? value : null
}

function compareValues(a, b, column, direction) {
  if (a === b) return 0
  if (a == null) return 1
  if (b == null) return -1
  if (column === 'mac') return direction * (a < b ? -1 : 1)
  if (typeof a === 'number') return direction * (a - b)
  return direction * names.compare(a, b)
}

export function compareDashboardNames(a, b) {
  return compareValues(dashboardName(a) || null, dashboardName(b) || null, 'hostname', 1) ||
    a.id - b.id
}

export function isDashboardRoot(device) {
  // A directly managed station already appears at the top level of the tree.
  return !device.parent_id || device.managed
}

// Calculate expensive keys (firmware parsing, per-chain fallback) at most
// once per device during a sort. Ties stay in name order in both directions.
export function dashboardComparator(state) {
  const {sortColumn,sortDirection} = state
  if (!sortColumn) return compareDashboardNames
  const direction = sortDirection === 'desc' ? -1 : 1
  const values = new Map()
  function key(device) {
    if (!values.has(device)) {
      const field = sortColumn === 'fspl' ? 'expected' : sortColumn === 'excessLoss' ? 'excess' : null
      values.set(device,field ? dashboardBudget(device,state)?.[field] ?? null : valueFor(device,sortColumn))
    }
    return values.get(device)
  }
  return (a, b) => compareValues(key(a), key(b), sortColumn, direction) || compareDashboardNames(a, b)
}

// Group only visible rows, using inventory IDs even when AP names repeat.
export function groupDashboardDevices(devices) {
  const roots = devices.filter(isDashboardRoot)
  const children = new Map(roots.map(d => [d.id, []]))
  const ungrouped = []
  for (const device of devices) {
    if (isDashboardRoot(device)) continue
    // A hidden or filtered AP must not cause a visible station to disappear.
    const group = children.get(device.parent_id) || ungrouped
    group.push(device)
  }
  return { roots, children, ungrouped }
}

// Work on a copy. Reordering the inventory itself would corrupt the default
// tree order and make ties depend on which column was clicked previously.
export function sortDashboardDevices(devices, options) {
  const { sortColumn, structuredSort } = options
  const compare = dashboardComparator(options)
  if (sortColumn && !structuredSort) return devices.slice().sort(compare)

  const { roots, children, ungrouped } = groupDashboardDevices(devices)
  if (structuredSort) roots.sort(compareDashboardNames)

  const result = []
  for (const root of roots) {
    result.push(root, ...children.get(root.id).sort(compare))
  }
  return result.concat(ungrouped.sort(compare))
}
