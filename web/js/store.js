// Simple reactive store for waveControl

const listeners = []

// Indexes for O(1) updates on large datasets (avoid O(n) array scans per WebSocket message)
let telemetryById = new Map()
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
    if (d?.ip_address) {
      const ip = d.ip_address
      deviceByIp.set(ip, deviceByIp.has(ip) ? undefined : d)
    }
    if (d && d.id !== undefined && d.id !== null) deviceById.set(d.id, d)
    if (d && d.mac) deviceByMac.set(String(d.mac).toLowerCase(), d)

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

export const DASHBOARD_OPTIONS = {
  types: {
    airmax: 'airMAX', airfiber: 'airFiber', ltu: 'LTU', wave60: 'Wave 60',
    waveMlo5: 'Wave MLO5', waveMlo6: 'Wave MLO6', tarana: 'Tarana', cambium: 'Cambium PMP', other: 'Other'
  },
  bands: { ...RADIO_BAND_LABELS, unknown: 'Unknown' }
}

const DASHBOARD_SCOPE_STORAGE_KEY = 'wavecontrol.dashboardInclusions.v1'

function dashboardOptions(group, included) {
  return Object.fromEntries(Object.keys(DASHBOARD_OPTIONS[group]).map(key => [key, included]))
}

function defaultDashboardInclusions() {
  return { types: dashboardOptions('types', true), bands: dashboardOptions('bands', true) }
}

function loadDashboardInclusions() {
  const selected = defaultDashboardInclusions()
  try {
    const raw = localStorage.getItem(DASHBOARD_SCOPE_STORAGE_KEY)
    // Older browsers saved the options that were off. New options start on.
    const saved = JSON.parse(raw ?? localStorage.getItem('wavecontrol.dashboardExclusions.v1'))
    for (const group of Object.keys(selected)) {
      for (const key of Object.keys(selected[group])) {
        const value = saved?.[group]?.[key]
        if (typeof value === 'boolean') selected[group][key] = raw === null ? !value : value
      }
    }
  } catch (_) {}
  return selected
}

function saveDashboardInclusions(selected) {
  try {
    localStorage.setItem(DASHBOARD_SCOPE_STORAGE_KEY, JSON.stringify(selected))
  } catch (_) {}
}

// Each operator has a local hide list. A renamed radio or a new IP keeps
// its inventory ID. Switching accounts must not hide someone else's radios.
function hiddenRadioKey(user) {
  return `wavecontrol.hiddenRadios.v1.${user.id ?? user.username}`
}

function loadHiddenRadioIds(user) {
  if (!user) return new Set()
  try {
    const ids = JSON.parse(localStorage.getItem(hiddenRadioKey(user)))
    if (Array.isArray(ids)) return new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0))
  } catch (_) {}
  return new Set()
}

function saveHiddenRadioIds(user, ids) {
  if (!user) return
  try {
    localStorage.setItem(hiddenRadioKey(user), JSON.stringify([...ids]))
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
  if (device.platform === 'cambium') return 'cambium'
  if (device.telemetryd) return 'tarana'
  const product = String(device?.product || '').toLowerCase()
  const model = String(device?.model || '').toLowerCase()
  const platform = String(device?.platform || '').toLowerCase()
  const flavor = String(device?.flavor || '').toLowerCase()
  const text = [product, model, platform, flavor].join(' ')

  if (text.includes('mlo6')) return 'waveMlo6'
  if (text.includes('mlo5')) return 'waveMlo5'
  if (/^(gmc|gmp|mgmp|gp)$/.test(flavor) || /\b(?:af|airfiber)[ -]?60/.test(text)) return 'wave60'
  if (text.includes('airfiber') || /\baf(2|3|5|11|24|24hd|5u|5x|5xhd)\b/.test(text) || text.includes('11fx')) return 'airfiber'
  if (text.includes('ltu')) return 'ltu'
  if (text.includes('wave')) return 'wave60'
  if (text.includes('airmax') || /(rocket|powerbeam|nanobeam|litebeam|prism|nanostation|airgrid|loco)/.test(text) || flavor === 'xc' || flavor === 'wa') return 'airmax'
  return ''
}

function getDeviceBands(device) {
  const set = new Set()
  if (device.platform === 'cambium') {
    const band = getRadioBandKey(device)
    if (band) set.add(band)
    return set
  }
  if (device.telemetryd) {
    for (const radio of device.tarana_radios || []) {
      const band = getRadioBandKey(radio)
      if (band) set.add(band)
    }
    return set
  }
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
    if (/wave|60ghz|60 g|\b(?:af|airfiber)[ -]?60/.test(text) && !text.includes('mlo')) set.add('band60')
    if (/mlo6/.test(text)) set.add('band6')
  }
  return set
}

function isDashboard(page) {
  return page === 'dashboard' || page === 'devices'
}

// Only classify a device when the corresponding group has a filter.
// A multi-band device matches any of its selected bands.
function dashboardFilter() {
  if (!isDashboard(state.currentPage)) return null
  const { dashboardInclusions: { types, bands }, hiddenRadioIds, reviewingHiddenRadios } = state
  if (reviewingHiddenRadios) return device => hiddenRadioIds.has(device.id)
  const filterTypes = Object.values(types).includes(false)
  const filterBands = Object.values(bands).includes(false)
  if (!filterTypes && !filterBands && !hiddenRadioIds.size) return null
  return device => {
    if (hiddenRadioIds.has(device.id)) return false
    if (filterTypes && !types[detectDeviceType(device) || 'other']) return false
    if (!filterBands) return true
    const available = getDeviceBands(device)
    if (!available.size) return bands.unknown
    for (const band of available) {
      if (bands[band]) return true
    }
    return false
  }
}

function getDashboardScopedDevices(devices = state.devices) {
  const matches = dashboardFilter()
  return matches ? devices.filter(matches) : devices
}


const defaultColumns = {
  status: true,
  name: true,
  ip: true,
  mac: false,  // Hidden by default, but searchable
  // Station receive (downlink) first, then AP receive (uplink).
  sta60: true,
  sta5: true,      // Shared airMAX, airFiber, LTU and Wave 5 GHz columns
  sta5c0: false,
  sta5c1: false,
  signal60: true,
  signal5: true,
  signal5c0: false,
  signal5c1: false,
  product: true,
  site: true,
  dir: false,         // Directional RF diagnosis (DL/UL)
  fspl: true,
  loss: true,
  uncertainLoss: false,
  health: false,      // Signal quality bars
  distance: true,
  capacity: true,
  firmware: true
}

const allStatuses = { online: true, offline: true, unknown: true }

let state = {
  user: null,
  settings: {},
  devices: [],
  pmp: { devices: [] },
  telemetry: { enabled: false, devices: [] },
  devicesVersion: 0, // Increments when devices array changes
  selectedDevice: null,
  bulkSelected: new Set(), // Persists across virtual row recycling/live updates
  currentPage: 'dashboard',
  filters: { ...allStatuses },
  searchQuery: '',
  treeFilter: '', // Filter for tree and map
  mismatchesFilter: '',
  mismatchExpanded: {},
  treeExpanded: {}, // { deviceId: true/false }
  structuredSort: false, // Column clicks sort the whole dashboard by default.
  sortColumn: null, // Without a column, keep the familiar AP/STA tree.
  sortDirection: 'asc',
  groupBy: null, // null, 'site', 'region'
  columns: { ...defaultColumns }, // visible columns
  dashboardInclusions: loadDashboardInclusions(),
  hiddenRadioIds: new Set(),
  reviewingHiddenRadios: false,
  dashboardBeforeReview: null,
  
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
  if (getStatus(device) === 'online') return ''
  return device.status_reason ?? device.db_status_reason ?? device.last_error ?? ''
}

const statusReasons = new Map([
  ['parent_offline', 'Parent AP offline'],
  ['parent_unknown', 'Parent AP status unknown'],
  ['parent_upgrading', 'Parent AP upgrading'],
  ['mac_mismatch', 'Device MAC differs from inventory'],
  ['not_associated', 'Station absent from the AP peer list'],
  ['status_failed', 'Status request failed'],
  ['stats_failed', 'Statistics request failed'],
  ['auth_failed', 'Sign-in failed'],
  ['auth_401', 'Sign-in failed'],
  ['auth_403', 'Sign-in denied'],
  ['timeout', 'Poll timed out'],
  ['unreachable', 'Device unreachable'],
  ['reboot_requested', 'Reboot requested']
])

function statusExplanation(device) {
  const reason = getStatusReason(device)
  return statusReasons.get(reason) || reason
}

// A WebSocket message can describe a failed poll. Its send time alone
// cannot establish when the expected radio was last seen.
export function liveStatusPatch(stats, timestamp) {
  const patch = {}
  const status = stats.status || stats.db_status ||
    (typeof stats.online === 'boolean' ? (stats.online ? 'online' : 'offline') : '')
  if (status) {
    patch.status = patch.db_status = status
    patch.online = status === 'online'
  }
  if (status || 'status_reason' in stats || 'db_status_reason' in stats) {
    const reason = status === 'online' ? '' : stats.status_reason ?? stats.db_status_reason ?? ''
    patch.status_reason = patch.db_status_reason = reason
  }
  if (patch.online) {
    patch.identity_mismatch = null
    patch.last_error = ''
  } else if (Object.prototype.hasOwnProperty.call(stats, 'identity_mismatch')) {
    patch.identity_mismatch = stats.identity_mismatch || null
  }
  if (stats.last_seen) patch.last_seen = stats.last_seen
  else if (patch.online) {
    const seen = stats.timestamp ?? timestamp
    if (typeof seen === 'number') patch.last_seen = new Date(seen * 1000).toISOString()
  }
  return patch
}

export const store = {
  get user() { return state.user },
  // Native targets and collector nodes never share the mutation or polling indexes.
  get devices() { return state.devices },
  get pmp() { return state.pmp },
  get telemetry() { return state.telemetry },
  get browseDevices() {
    return state.telemetry.devices.length || state.pmp.devices.length ? state.devices.concat(state.telemetry.devices, state.pmp.devices) : state.devices
  },
  get devicesVersion() { return state.devicesVersion },
  get selectedDevice() { return state.selectedDevice },
  get bulkSelectedDeviceIds() { return Array.from(state.bulkSelected) },
  get currentPage() { return state.currentPage },
  get filters() { return state.filters },
  get searchQuery() { return state.searchQuery },
  get treeFilter() { return state.treeFilter },
  get dashboardInclusions() { return state.dashboardInclusions },
  get hiddenRadioCount() { return state.hiddenRadioIds.size },
  get reviewingHiddenRadios() { return state.reviewingHiddenRadios },
  get treeExpanded() { return state.treeExpanded },
  get structuredSort() { return state.structuredSort },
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
  statusExplanation,

  // Fast lookup helpers (used by WebSocket handlers)
  getDeviceByIp(ip) { return deviceByIp.get(ip) },
  getDeviceById(id) { return id < 0 ? telemetryById.get(id) : deviceById.get(id) },
  getDeviceByMac(mac) { return deviceByMac.get(String(mac || '').toLowerCase()) },
  statsTarget(id, mac, ip, previousMac) {
    const row = id ? this.getDeviceById(id) : undefined
    if (mac) {
      const current = String(row?.mac || '').toLowerCase()
      if (row && (!current || current === String(mac).toLowerCase() || current === String(previousMac || '').toLowerCase())) return row
      return this.getDeviceByMac(mac)
    }
    return id ? row : this.getDeviceByIp(ip)
  },
  reindexDevices() { rebuildDeviceIndexes(state.devices) },
  invalidateChildIndex() { childIndexDirty = true },
  
  set(updates) {
    const next = { ...state, ...updates }
    if (updates.user === null) next.telemetry = { enabled: false, devices: [] }
    if (updates.user === null) next.pmp = { devices: [] }
    if (next.telemetry !== state.telemetry || next.pmp !== state.pmp) {
      telemetryById = new Map(next.telemetry.devices.concat(next.pmp.devices).map(d => [d.id, d]))
      if (next.selectedDevice < 0 && !telemetryById.has(next.selectedDevice)) next.selectedDevice = null
    }
    if (updates.user !== undefined) {
      next.hiddenRadioIds = loadHiddenRadioIds(next.user)
      next.reviewingHiddenRadios = false
    }
    // Increment version when devices array changes
    if (updates.devices !== undefined) {
      next.devicesVersion = state.devicesVersion + 1
      rebuildDeviceIndexes(next.devices)
      const validIDs = new Set((Array.isArray(next.devices) ? next.devices : []).map(d => Number(d.id)))
      next.bulkSelected = new Set(Array.from(state.bulkSelected).filter(id => validIDs.has(id)))
      // A removed radio must not leave the view stuck on an empty hide list.
      if (next.hiddenRadioIds.size) {
        const ids = [...next.hiddenRadioIds].filter(id => validIDs.has(id))
        if (ids.length !== next.hiddenRadioIds.size) next.hiddenRadioIds = new Set(ids)
      }
    }
    if (!next.hiddenRadioIds.size || !isDashboard(next.currentPage)) next.reviewingHiddenRadios = false
    if (updates.hiddenRadioIds !== undefined) saveHiddenRadioIds(next.user, next.hiddenRadioIds)
    const changedView = next.reviewingHiddenRadios !== state.reviewingHiddenRadios
    const changedScope = next.dashboardInclusions !== state.dashboardInclusions ||
      next.hiddenRadioIds !== state.hiddenRadioIds || next.filters !== state.filters
    state = next
    if (changedView) {
      // A radio can also match a type, band or status filter. Let the operator
      // review the entire hide list without losing their dashboard settings.
      if (state.reviewingHiddenRadios) {
        const { filters, sortColumn, sortDirection, structuredSort, treeFilter } = state
        state.dashboardBeforeReview = { filters, sortColumn, sortDirection, structuredSort, treeFilter }
        state.filters = { ...allStatuses }
        state.treeFilter = ''
      } else {
        Object.assign(state, state.dashboardBeforeReview)
        state.dashboardBeforeReview = null
      }
      state.bulkSelected = new Set()
      state.selectedDevice = null
    } else if (changedScope && isDashboard(state.currentPage)) {
      // Avoid keeping an invisible target checked for a later bulk operation.
      const matches = dashboardFilter()
      const inScope = id => {
        const device = this.getDeviceById(id)
        return device && state.filters[getStatus(device)] !== false && (!matches || matches(device))
      }
      if (state.selectedDevice && !inScope(state.selectedDevice)) state.selectedDevice = null
      if (state.bulkSelected.size) state.bulkSelected = new Set([...state.bulkSelected].filter(inScope))
    }
    if (updates.dashboardInclusions !== undefined) {
      saveDashboardInclusions(state.dashboardInclusions)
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
    if (!Number.isSafeInteger(deviceID) || deviceID <= 0) return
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

  setDashboardIncluded(group, key, included) {
    const selected = state.dashboardInclusions
    const choices = key === null
      ? dashboardOptions(group, included)
      : { ...selected[group], [key]: included }
    this.set({ dashboardInclusions: { ...selected, [group]: choices } })
  },

  resetDashboardInclusions() {
    this.set({ dashboardInclusions: defaultDashboardInclusions() })
  },

  setRadiosHidden(ids, hidden) {
    const hiddenRadioIds = new Set(state.hiddenRadioIds)
    for (const id of ids) {
      if (hidden && deviceById.has(id)) hiddenRadioIds.add(id)
      else if (!hidden) hiddenRadioIds.delete(id)
    }
    this.set({ hiddenRadioIds })
  },

  restoreAllRadios() {
    this.set({ hiddenRadioIds: new Set() })
  },

  toggleHiddenRadios() {
    this.set({ reviewingHiddenRadios: !state.reviewingHiddenRadios })
  },

  get dashboardFiltered() {
    const { types, bands } = state.dashboardInclusions
    return state.hiddenRadioIds.size > 0 || Object.values(types).includes(false) || Object.values(bands).includes(false)
  },

  isExcludedFromDashboard(device) {
    const matches = dashboardFilter()
    return !!(device && matches && !matches(device))
  },

  get dashboardScopedDevices() {
    return getDashboardScopedDevices()
  },

  // A hidden AP must not take its unselected stations out of the tree.
  get aps() {
    const devices = getDashboardScopedDevices()
    const visibleIds = devices !== state.devices
      ? new Set(devices.map(d => d.id)) : null
    return devices.filter(d => !d.parent_id || d.managed || (visibleIds && !visibleIds.has(d.parent_id)))
  },

  // Polling and diagnostics must still process every station.
  getInventorySTAs(apId) {
    if (childIndexDirty) rebuildChildIndex(state.devices)
    return childrenByParentId.get(apId) || []
  },

  getSTAs(apId) {
    if (apId < 0) return getDashboardScopedDevices(state.telemetry.devices.concat(state.pmp.devices).filter(d => d.parent_id === apId))
    return getDashboardScopedDevices(this.getInventorySTAs(apId))
  },

  // Helper: Get filtered devices based on status filters
  get filteredDevices() {
    const scoped = getDashboardScopedDevices(this.browseDevices)
    return scoped.filter(d => {
      const status = getStatus(d)
      if (status === 'online' && !state.filters.online) return false
      if (status === 'offline' && !state.filters.offline) return false
      if (status === 'unknown' && !state.filters.unknown) return false
      return true
    })
  },
  
  // Header totals always cover the complete inventory, including hidden radios.
  get counts() {
    return this.statusSummary.counts
  },

  get statusSummary() {
    const counts = { online: 0, offline: 0, unknown: 0 }
    const reasons = new Map()
    for (const device of this.browseDevices) {
      const status = getStatus(device)
      if (status === 'online') counts.online++
      else if (status === 'offline') counts.offline++
      else {
        counts.unknown++
        const label = (device.platform === "cambium" && "Cambium · " + device.status_reason) || (device.telemetryd && ('Tarana · ' + (device.collector_error || device.telemetryd.status))) || statusReasons.get(device.status_reason ?? device.db_status_reason) ||
          (status === 'upgrading' ? 'Upgrading' : 'No confirmed reading')
        reasons.set(label, (reasons.get(label) || 0) + 1)
      }
    }
    const breakdown = Array.from(reasons).sort((a, b) => b[1] - a[1])
      .map(([label, count]) => `${count} · ${label}`)
    return { counts, unknownTitle: ['Unknown status', ...breakdown].join('\n') }
  },

  // The initial expanded state depends on the size of the inventory.
  setExpanded(deviceId, value) {
    const expanded = { ...state.treeExpanded }
    expanded[deviceId] = value
    state = { ...state, treeExpanded: expanded }
    listeners.forEach(fn => fn(state))
  }
}