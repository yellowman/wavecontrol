// Simple reactive store for waveControl

const listeners = []

// Indexes for O(1) updates on large datasets (avoid O(n) array scans per WebSocket message)
let deviceByIp = new Map()   // ip_address -> device object (fallback only)
let deviceById = new Map()   // id -> device object (preferred)
let deviceByMac = new Map()  // mac (lowercase) -> device object (preferred when id missing)

let childrenByParentId = new Map() // parent_id -> [STA devices]
let childIndexDirty = true

function rebuildDeviceIndexes(devices) {
  deviceByIp = new Map()
  deviceById = new Map()
  deviceByMac = new Map()
  childrenByParentId = new Map()
  childIndexDirty = false

  if (!Array.isArray(devices)) return

  for (const d of devices) {
    if (d && d.ip_address) deviceByIp.set(d.ip_address, d)
    if (d && d.id !== undefined && d.id !== null) deviceById.set(d.id, d)
    if (d && d.mac) deviceByMac.set(String(d.mac).toLowerCase(), d)

    if (d && d.parent_id) {
      const pid = d.parent_id
      let kids = childrenByParentId.get(pid)
      if (!kids) {
        kids = []
        childrenByParentId.set(pid, kids)
      }
      kids.push(d)
    }
  }
}

function rebuildChildIndex(devices) {
  childrenByParentId = new Map()
  childIndexDirty = false
  if (!Array.isArray(devices)) return
  for (const d of devices) {
    // Managed devices (added via Add IP / Bulk) should appear at the root level,
    // even if they have a parent_id (i.e. they are STAs).
    if (d && d.parent_id && !d.managed) {
      const pid = d.parent_id
      let kids = childrenByParentId.get(pid)
      if (!kids) {
        kids = []
        childrenByParentId.set(pid, kids)
      }
      kids.push(d)
    }
  }
}


// Default visible columns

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

const DASHBOARD_SCOPE_STORAGE_KEY = 'wavecontrol.dashboardExclusions.v1'

function defaultDashboardExclusions() {
  return {
    types: {
      airmax: false,
      airfiber: false,
      ltu: false,
      wave60: false,
      waveMlo5: false,
      waveMlo6: false
    },
    bands: Object.fromEntries(Object.keys(RADIO_BAND_LABELS).map(key => [key, false]))
  }
}

function loadDashboardExclusions() {
  try {
    const raw = localStorage.getItem(DASHBOARD_SCOPE_STORAGE_KEY)
    if (!raw) return defaultDashboardExclusions()
    const parsed = JSON.parse(raw)
    const defaults = defaultDashboardExclusions()
    return {
      types: { ...defaults.types, ...(parsed?.types || {}) },
      bands: { ...defaults.bands, ...(parsed?.bands || {}) }
    }
  } catch (_) {
    return defaultDashboardExclusions()
  }
}

function saveDashboardExclusions(exclusions) {
  try {
    localStorage.setItem(DASHBOARD_SCOPE_STORAGE_KEY, JSON.stringify(exclusions))
  } catch (_) {}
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

// Older API snapshots omit the channel on airMAX peers. Only use the
// associated AP when the station has no channel of its own.
export function getLinkRadio(device) {
  const radio = device?.radio_5ghz
  if (!radio || radio.frequency || device.platform !== 'airmax' || !device.parent_id || device.managed) return radio
  const parent = deviceById.get(device.parent_id)?.radio_5ghz
  if (!parent?.frequency || (radio.id && parent.id && radio.id !== parent.id)) return radio
  return { ...radio, frequency: parent.frequency }
}

function detectDeviceType(device) {
  const product = String(device?.product || '').toLowerCase()
  const model = String(device?.model || '').toLowerCase()
  const platform = String(device?.platform || '').toLowerCase()
  const flavor = String(device?.flavor || '').toLowerCase()
  const text = [product, model, platform, flavor].join(' ')

  if (text.includes('mlo6')) return 'waveMlo6'
  if (text.includes('mlo5')) return 'waveMlo5'
  if (text.includes('airfiber') || /\baf(2|3|5|11|24|24hd|5u|5x|5xhd)\b/.test(text) || text.includes('11fx')) return 'airfiber'
  if (text.includes('ltu')) return 'ltu'
  if (text.includes('wave')) return 'wave60'
  if (text.includes('airmax') || /(rocket|powerbeam|nanobeam|litebeam|prism|nanostation|airgrid|loco)/.test(text) || flavor === 'xc' || flavor === 'wa') return 'airmax'
  return ''
}

function getDeviceBands(device) {
  const set = new Set()
  for (const radio of [device?.radio_60ghz, device?.radio_6ghz, getLinkRadio(device), device?.radio_ltu]) {
    const key = getRadioBandKey(radio)
    if (key) set.add(key)
  }
  const product = String(device?.product || '').toLowerCase()
  const model = String(device?.model || '').toLowerCase()
  const text = `${product} ${model}`
  if (set.size === 0) {
    if (/\b24\b|24hd|airfiber 24/.test(text)) set.add('band24')
    if (/\b16\b|airfiber 16/.test(text)) set.add('band16')
    if (/\b11\b|11fx|airfiber 11/.test(text)) set.add('band11')
    if (/\b3\b|3ghz|airfiber 3/.test(text)) set.add('band3')
    if (/900/.test(text)) set.add('band900')
    if (/\b2\b|2\.4|2ghz|2ac|\bm2\b/.test(text) || /^2(xc|wa)$/i.test(device?.flavor)) set.add('band2')
    if (/5ac|5x|5u|5ghz|5 g|mlo5/.test(text)) set.add('band5')
    if (!set.size && /rocket|powerbeam|nanobeam|litebeam/.test(text)) set.add('band5')
    if (/wave|60ghz|60 g/.test(text) && !text.includes('mlo')) set.add('band60')
    if (/mlo6/.test(text)) set.add('band6')
  }
  return set
}

function hasActiveDashboardExclusions(exclusions) {
  const ex = exclusions || defaultDashboardExclusions()
  return Object.values(ex.types || {}).some(Boolean) || Object.values(ex.bands || {}).some(Boolean)
}

function shouldApplyDashboardExclusions() {
  return ['dashboard', 'devices'].includes(state.currentPage) && hasActiveDashboardExclusions(state.dashboardExclusions)
}

function isExcludedFromDashboard(device, exclusions = state.dashboardExclusions) {
  if (!device) return false
  const ex = exclusions || defaultDashboardExclusions()
  const typeKey = detectDeviceType(device)
  if (typeKey && ex.types?.[typeKey]) return true
  const bands = getDeviceBands(device)
  for (const band of bands) {
    if (ex.bands?.[band]) return true
  }
  return false
}

function getDashboardScopedDevices(devices = state.devices) {
  const list = Array.isArray(devices) ? devices : []
  if (!shouldApplyDashboardExclusions()) return list
  return list.filter(d => !isExcludedFromDashboard(d))
}


const defaultColumns = {
  status: true,
  name: true,
  ip: true,
  mac: false,  // Hidden by default, but searchable
  product: true,
  site: true,
  signal60: true,   // AP 60GHz
  sta60: false,     // STA 60GHz - what STA receives from AP
  // Shared airMAX, airFiber, LTU and Wave 5 GHz signal columns.
  signal5: true,      // AP RX (MRC) - what AP receives from STA
  signal5c0: false,   // AP RX Chain 0
  signal5c1: false,   // AP RX Chain 1
  sta5: false,        // STA RX (MRC) - what STA receives from AP
  sta5c0: false,      // STA RX Chain 0
  sta5c1: false,      // STA RX Chain 1
  dir: false,         // Directional RF diagnosis (DL/UL)
  health: false,      // Signal quality bars
  distance: true,
  capacity: true,
  firmware: true
}

let state = {
  user: null,
  settings: {},
  devices: [],
  devicesVersion: 0, // Increments when devices array changes
  selectedDevice: null,
  bulkSelected: new Set(), // Persists across virtual row recycling/live updates
  currentPage: 'dashboard',
  filters: {
    online: true,
    offline: true,
    unknown: true
  },
  searchQuery: '',
  treeFilter: '', // Filter for tree and map
  mismatchesFilter: '',
  mismatchExpanded: {},
  treeExpanded: {}, // { deviceId: true/false }
  sortColumn: null, // null = hierarchical/tree view
  sortDirection: 'asc',
  groupBy: null, // null, 'site', 'region'
  columns: { ...defaultColumns }, // visible columns
  dashboardExclusions: loadDashboardExclusions(),
  
  // Drilldown lists
  drilldownLists: [],
  selectedDrilldownList: 'default',
  editingDrilldownListId: null
}

function getStatus(device) {
  // Prefer computed/live status (server may mark STA offline when not associated)
  if (device.status) return device.status

  // Fallback to DB status when we don't have a computed status
  const dbStatus = device.db_status

  if (device.online === true) return 'online'
  if (device.online === false) {
    // If DB explicitly says unknown, keep unknown; otherwise treat as offline.
    if (dbStatus === 'unknown') return 'unknown'
    return 'offline'
  }

  return dbStatus || 'unknown'
}

function getStatusReason(device) {
  // Prefer computed status_reason, then DB status reason, then last_error.
  return device.status_reason || device.db_status_reason || device.last_error || '';
}

export const store = {
  get user() { return state.user },
  get devices() { return state.devices },
  get devicesVersion() { return state.devicesVersion },
  get selectedDevice() { return state.selectedDevice },
  get bulkSelectedDeviceIds() { return Array.from(state.bulkSelected) },
  get currentPage() { return state.currentPage },
  get filters() { return state.filters },
  get dashboardExclusions() { return state.dashboardExclusions },
  get searchQuery() { return state.searchQuery },
  get treeExpanded() { return state.treeExpanded },
  get sortColumn() { return state.sortColumn },
  get sortDirection() { return state.sortDirection },
  get groupBy() { return state.groupBy },
  get columns() { return state.columns },
  get drilldownLists() { return state.drilldownLists },
  get selectedDrilldownList() { return state.selectedDrilldownList },
  get editingDrilldownListId() { return state.editingDrilldownListId },
  
  // Setters for drilldown (for direct assignment)
  set drilldownLists(val) { state.drilldownLists = val },
  set selectedDrilldownList(val) { state.selectedDrilldownList = val },
  set editingDrilldownListId(val) { state.editingDrilldownListId = val },
  
  getStatus,
  getStatusReason,

  // Fast lookup helpers (used by WebSocket handlers)
  getDeviceByIp(ip) { return deviceByIp.get(ip) },
  getDeviceById(id) { return deviceById.get(id) },
  getDeviceByMac(mac) { return deviceByMac.get(String(mac || '').toLowerCase()) },
  reindexDevices() { rebuildDeviceIndexes(state.devices) },
  invalidateChildIndex() { childIndexDirty = true },
  
  set(updates) {
    const next = { ...state, ...updates }
    // Increment version when devices array changes
    if (updates.devices !== undefined) {
      next.devicesVersion = state.devicesVersion + 1
      rebuildDeviceIndexes(next.devices)
      const validIDs = new Set((Array.isArray(next.devices) ? next.devices : []).map(d => Number(d.id)))
      next.bulkSelected = new Set(Array.from(state.bulkSelected).filter(id => validIDs.has(id)))
    }
    state = next
    if (updates.dashboardExclusions !== undefined) {
      saveDashboardExclusions(state.dashboardExclusions)
    }
    listeners.forEach(fn => fn(state))
  },
  
  toggleColumn(col) {
    const columns = { ...state.columns }
    columns[col] = !columns[col]
    state = { ...state, columns }
    listeners.forEach(fn => fn(state))
  },

  isBulkSelected(id) {
    return state.bulkSelected.has(Number(id))
  },

  setBulkSelected(id, selected) {
    const deviceID = Number(id)
    if (!Number.isFinite(deviceID)) return
    const bulkSelected = new Set(state.bulkSelected)
    if (selected) bulkSelected.add(deviceID)
    else bulkSelected.delete(deviceID)
    state = { ...state, bulkSelected }
  },

  clearBulkSelection() {
    if (state.bulkSelected.size === 0) return
    state = { ...state, bulkSelected: new Set() }
  },
  
  on(fn) {
    listeners.push(fn)
    return () => {
      const i = listeners.indexOf(fn)
      if (i >= 0) listeners.splice(i, 1)
    }
  },
  
  // Alias for on() - subscribe with oldState tracking
  subscribe(fn) {
    let oldState = { ...state }
    return this.on((newState) => {
      fn(newState, oldState)
      oldState = { ...newState }
    })
  },
  
  
  // Backwards-compatible helpers used by some UI code
  getState() {
    return state;
  },
  
  setState(partial) {
    this.set(partial);
  },

setDashboardExclusion(group, key, value) {
  const dashboardExclusions = {
    ...state.dashboardExclusions,
    [group]: {
      ...(state.dashboardExclusions?.[group] || {}),
      [key]: !!value
    }
  }
  this.set({ dashboardExclusions })
},

resetDashboardExclusions() {
  this.set({ dashboardExclusions: defaultDashboardExclusions() })
},

get dashboardExclusionCount() {
  const ex = state.dashboardExclusions || defaultDashboardExclusions()
  return [...Object.values(ex.types || {}), ...Object.values(ex.bands || {})].filter(Boolean).length
},

isExcludedFromDashboard(device) {
  return isExcludedFromDashboard(device)
},

get dashboardScopedDevices() {
  return getDashboardScopedDevices(state.devices)
},
  
  // Helper: Get top-level devices for the dashboard tree.
  //
  // Normally, APs are top-level (parent_id is null) and STAs are nested.
  // If a device is explicitly managed (added via Add IP / Add Bulk),
  // we keep it top-level even if it has a parent_id.
  get aps() {
    return getDashboardScopedDevices(state.devices).filter(d => !d.parent_id || d.managed)
  },
  
  // Helper: Get STAs for an AP
  getSTAs(apId) {
    if (childIndexDirty) rebuildChildIndex(state.devices)
    const kids = childrenByParentId.get(apId) || []
    return shouldApplyDashboardExclusions() ? kids.filter(d => !isExcludedFromDashboard(d)) : kids
  },
  
  // Helper: Get filtered devices based on status filters
  get filteredDevices() {
    const scoped = getDashboardScopedDevices(state.devices)
    return scoped.filter(d => {
      const status = getStatus(d)
      if (status === 'online' && !state.filters.online) return false
      if (status === 'offline' && !state.filters.offline) return false
      if (status === 'unknown' && !state.filters.unknown) return false
      return true
    })
  },
  
  // Header fleet totals are global and must not change when the Dashboard's
  // optional type/band exclusions are active. Those exclusions affect only
  // Dashboard rendering; every page reports the same complete-inventory totals.
  get counts() {
    const counts = { online: 0, offline: 0, unknown: 0 }
    const devices = Array.isArray(state.devices) ? state.devices : []
    devices.forEach(d => {
      const status = getStatus(d)
      if (status === 'online') counts.online++
      else if (status === 'offline') counts.offline++
      else counts.unknown++
    })
    return counts
  },
  
  // Toggle tree node expansion
  toggleExpanded(deviceId) {
    const expanded = { ...state.treeExpanded }
    expanded[deviceId] = expanded[deviceId] === false ? true : false
    state = { ...state, treeExpanded: expanded }
    listeners.forEach(fn => fn(state))
  },
  
  setExpanded(deviceId, value) {
    const expanded = { ...state.treeExpanded }
    expanded[deviceId] = value
    state = { ...state, treeExpanded: expanded }
    listeners.forEach(fn => fn(state))
  }
}