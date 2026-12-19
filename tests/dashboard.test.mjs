import assert from 'node:assert/strict'
import test from 'node:test'
import { getLinkRadio, getRadioBandKey, liveStatusPatch, RADIO_BAND_LABELS, store } from '../web/js/store.js'
import { VirtualTable } from '../web/js/virtual-table.js'
import { preferredSignal, signalColumns, sortDashboardDevices } from '../web/js/dashboard-sort.js'

test('a failed poll cannot advance last seen and recovery clears the previous reason', () => {
  const device = { status: 'online', last_seen: '2026-01-01T00:00:00Z' }
  Object.assign(device, liveStatusPatch({
    online: false, status: 'unknown', db_status: 'offline', status_reason: 'mac_mismatch', identity_mismatch: {device_id: 9}
  }, 1770000000))
  assert.equal(device.identity_mismatch.device_id, 9)
  assert.equal(device.last_seen, '2026-01-01T00:00:00Z')
  assert.equal(store.getStatus(device), 'unknown')
  assert.equal(store.statusExplanation(device), 'Device MAC differs from inventory')
  assert.deepEqual(liveStatusPatch({ peer_count: 0 }, 1770000001), {})
  Object.assign(device, liveStatusPatch({ status: 'online' }, 1770000002))
  assert.equal(device.last_seen, new Date(1770000002000).toISOString())
  assert.equal(device.identity_mismatch, null)
  assert.equal(device.db_status_reason, '')
  assert.equal(store.getStatusReason(device), '')
})

test('the Unknown badge explains all devices, including filtered stations', async () => {
  const { store } = await import('../web/js/store.js?reasons')
  store.set({ devices: [
    { id: 1, status: 'unknown', status_reason: 'mac_mismatch' },
    { id: 2, status: 'unknown', status_reason: 'parent_unknown' },
    { id: 3, status: 'unknown', status_reason: 'parent_unknown' },
    { id: 4, status: 'unknown', status_reason: 'parent_offline' },
    { id: 5, status: 'offline', status_reason: 'not_associated' },
    { id: 6, status: 'online', db_status_reason: 'timeout' }
  ] })
  store.setRadiosHidden([2], true)
  const { counts, unknownTitle } = store.statusSummary
  assert.deepEqual(counts, { online: 1, offline: 1, unknown: 4 })
  assert.match(unknownTitle, /2 · Parent AP status unknown/)
  assert.match(unknownTitle, /1 · Parent AP offline/)
  assert.match(unknownTitle, /1 · Device MAC differs from inventory/)
  assert.doesNotMatch(unknownTitle, /timed out/)
})

test('dashboard labels follow the channel across legacy slots', () => {
  for (const [frequency, label] of [
    [915, '900 MHz'], [2432, '2.4 GHz'], [3650, '3 GHz'], [5720, '5 GHz'],
    [5925, '6 GHz'], [11645, '11 GHz'], [16000, '16 GHz'], [24100, '24 GHz'], [60480, '60 GHz']
  ]) {
    const key = getRadioBandKey({ frequency, name: '5GHz' })
    assert.equal(RADIO_BAND_LABELS[key], label)
  }
  assert.equal(getRadioBandKey({ frequency_tx: 2432 }), 'band2')
  assert.equal(getRadioBandKey({ display_band_override: '5 GHz #2' }), 'band5')
  assert.equal(getRadioBandKey({}), '')
})

test('dashboard includes every category by default and matches any selected band within selected types', async () => {
  const { store, DASHBOARD_OPTIONS } = await import('../web/js/store.js?include')
  const dual = { id: 1, platform: 'wave', radio_5ghz: { frequency: 5500 }, radio_60ghz: { frequency: 60480 } }
  const single = { id: 2, parent_id: 1, platform: 'airmax', radio_5ghz: { frequency: 5500 } }
  const unclassified = { id: 3 }
  const devices = [dual, single, unclassified]
  store.set({ devices })
  for (const [group, options] of Object.entries(DASHBOARD_OPTIONS)) {
    for (const key of Object.keys(options)) assert.equal(store.dashboardInclusions[group][key], true)
  }
  assert.deepEqual(store.filteredDevices, devices)
  store.setDashboardIncluded('bands', 'band5', false)
  assert.deepEqual(store.filteredDevices, [dual, unclassified])
  store.setDashboardIncluded('bands', 'unknown', false)
  assert.deepEqual(store.filteredDevices, [dual])
  store.setDashboardIncluded('bands', null, false)
  assert.deepEqual(store.filteredDevices, [])
  store.setDashboardIncluded('bands', 'band5', true)
  assert.deepEqual(store.filteredDevices, [dual, single])
  store.setDashboardIncluded('types', null, false)
  assert.deepEqual(store.filteredDevices, [])
  store.setDashboardIncluded('types', 'airmax', true)
  assert.deepEqual(store.aps, [single])
  store.setDashboardIncluded('bands', null, true)
  assert.deepEqual(store.filteredDevices, [single])
  store.set({ currentPage: 'map' })
  assert.deepEqual(store.filteredDevices, devices)
})

test('AF60 stations use the Wave 60 selection even with an older airMAX inventory label', async () => {
  const { store } = await import('../web/js/store.js?af60')
  const station = { id: 1, platform: 'airmax', model: 'AF60-HD', flavor: 'GMP' }
  const other = { id: 2, platform: 'airmax', model: 'AF11', flavor: 'AF11' }
  store.set({ devices: [station, other] })
  store.setDashboardIncluded('types', 'airmax', false)
  assert.deepEqual(store.filteredDevices, [station, other])
  store.setDashboardIncluded('types', 'wave60', false)
  assert.deepEqual(store.filteredDevices, [other])
  store.resetDashboardInclusions()
  store.setDashboardIncluded('bands', null, false)
  store.setDashboardIncluded('bands', 'band60', true)
  assert.deepEqual(store.filteredDevices, [station])
})

test('airMAX band selections use the matching AP channel for a station without frequency', () => {
  const ap = { id: 1, platform: 'airmax', product: 'Rocket 2AC Prism', radio_5ghz: { id: 'ath0', frequency: 2432 } }
  const sta = { id: 2, platform: 'airmax', parent_id: 1, radio_5ghz: { id: 'ath0', signal: -76 } }
  const other = { ...sta, id: 3, radio_5ghz: { id: 'ath0', frequency: 5500 } }
  store.set({ devices: [ap, sta, other] })
  store.resetDashboardInclusions()
  store.setDashboardIncluded('bands', 'band5', false)
  assert.deepEqual(store.dashboardScopedDevices, [ap, sta])
  store.resetDashboardInclusions()
  store.setDashboardIncluded('bands', 'band2', false)
  assert.deepEqual(store.dashboardScopedDevices, [other])
  assert.equal(sta.radio_5ghz.frequency, undefined)
  assert.equal(getLinkRadio({ ...sta, managed: true }).frequency, undefined)
  assert.equal(getLinkRadio({ ...sta, radio_5ghz: { id: 'another' } }).frequency, undefined)
})

test('hiding radios filters the dashboard without changing inventory, status totals or live station lookups', () => {
  const ap = { id: 1, online: true }
  const sta = { id: 2, parent_id: 1, online: true }
  const other = { id: 3, parent_id: 1, online: false }
  const devices = [ap, sta, other]
  store.resetDashboardInclusions()
  store.set({ devices, currentPage: 'dashboard', selectedDevice: 2, sortColumn: 'hostname', sortDirection: 'desc' })
  store.setBulkSelected(2, true)
  store.setBulkSelected(3, true)
  store.setRadiosHidden([2, 2, 99], true)
  assert.equal(store.hiddenRadioCount, 1)
  assert.deepEqual(store.filteredDevices, [ap, other])
  assert.deepEqual(store.getSTAs(1), [other])
  assert.deepEqual(store.getInventorySTAs(1), [sta, other])
  assert.deepEqual(store.bulkSelectedDeviceIds, [3])
  assert.equal(store.selectedDevice, null)
  assert.deepEqual(store.counts, { online: 2, offline: 1, unknown: 0 })

  store.setRadiosHidden([1], true)
  assert.deepEqual(store.aps, [other])
  store.toggleHiddenRadios()
  assert.deepEqual(store.filteredDevices, [ap, sta])
  assert.deepEqual(store.bulkSelectedDeviceIds, [])
  store.setRadiosHidden([1], false)
  assert.deepEqual(store.aps, [sta])
  store.setBulkSelected(2, true)
  store.setRadiosHidden([2], false)
  assert.equal(store.reviewingHiddenRadios, false)
  assert.deepEqual(store.bulkSelectedDeviceIds, [])
  assert.deepEqual(store.filteredDevices, devices)
  assert.equal(store.sortColumn, 'hostname')
  assert.equal(store.sortDirection, 'desc')
})

test('review shows every hidden radio and restores the working sort and filters on exit', async () => {
  const { store } = await import('../web/js/store.js?review')
  const radio = { id: 7, online: false, platform: 'airmax', radio_5ghz: { frequency: 2432 } }
  const other = { id: 9, online: true }
  const filters = { online: true, offline: false, unknown: true }
  store.set({ devices: [radio, other], currentPage: 'devices', treeFilter: 'tower', filters,
    sortColumn: 'signal_5ghz', sortDirection: 'desc', structuredSort: true })
  store.setRadiosHidden([7], true)
  store.setDashboardIncluded('types', 'airmax', false)
  store.setDashboardIncluded('bands', 'band2', false)
  assert.deepEqual(store.filteredDevices, [other])
  assert.equal(store.dashboardFiltered, true)
  store.toggleHiddenRadios()
  assert.deepEqual(store.filteredDevices, [radio])
  assert.equal(store.treeFilter, '')
  store.set({ sortColumn: 'ip', sortDirection: 'asc', structuredSort: false })
  store.toggleHiddenRadios()
  assert.equal(store.structuredSort, true)
  assert.equal(store.sortColumn, 'signal_5ghz')
  assert.equal(store.sortDirection, 'desc')
  assert.equal(store.treeFilter, 'tower')
  assert.deepEqual(store.filters, filters)
  assert.equal(store.hiddenRadioCount, 1)

  store.toggleHiddenRadios()
  store.set({ currentPage: 'map' })
  assert.equal(store.reviewingHiddenRadios, false)
  assert.deepEqual(store.dashboardScopedDevices, [radio, other])
  store.set({ currentPage: 'dashboard' })
  store.restoreAllRadios()
  assert.equal(store.dashboardInclusions.types.airmax, false)
  assert.equal(store.dashboardInclusions.bands.band2, false)
  assert.equal(store.hiddenRadioCount, 0)
  store.setRadiosHidden([9], true)
  store.resetDashboardInclusions()
  assert.equal(store.hiddenRadioCount, 1)
  assert.deepEqual(store.dashboardScopedDevices, [radio])
  store.restoreAllRadios()
  assert.equal(store.dashboardFiltered, false)
  assert.deepEqual(store.dashboardScopedDevices, [radio, other])
})

function mockStorage(t) {
  const storage = new Map()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })

  return storage
}

test('old exclusions start unchecked and new selections survive reloads', async t => {
  const storage = mockStorage(t)
  storage.set('wavecontrol.dashboardExclusions.v1', JSON.stringify({
    types: { airmax: true, wave60: false, obsolete: true }, bands: { band2: true }
  }))
  const first = (await import('../web/js/store.js?legacy')).store
  const { types, bands } = first.dashboardInclusions
  assert.equal(types.airmax, false)
  assert.equal(types.wave60, true)
  assert.equal(types.obsolete, undefined)
  assert.equal(bands.band2, false)
  assert.equal(bands.unknown, true)
  first.resetDashboardInclusions()
  first.setDashboardIncluded('types', 'ltu', false)
  const reload = (await import('../web/js/store.js?includeReload')).store
  assert.deepEqual(reload.dashboardInclusions, first.dashboardInclusions)
  assert.equal(reload.dashboardInclusions.types.ltu, false)
  assert.equal(reload.dashboardInclusions.types.airmax, true)
})

test('hide lists survive a reload by inventory ID, stay local to each account and ignore removed radios', async t => {
  mockStorage(t)
  const user = { id: 11 }
  const devices = [{ id: 7, hostname: 'old', ip_address: '192.0.2.1' }, { id: 8 }]
  const first = (await import('../web/js/store.js?first')).store
  first.set({ user, devices })
  first.setRadiosHidden([7], true)
  first.toggleHiddenRadios()
  first.set({ user: null, devices: [] })

  const reloaded = (await import('../web/js/store.js?reload')).store
  const renamed = { id: 7, hostname: 'new', ip_address: '192.0.2.99' }
  reloaded.set({ user: { id: 12 }, devices: [renamed, devices[1]] })
  assert.equal(reloaded.hiddenRadioCount, 0)
  reloaded.set({ user })
  assert.equal(reloaded.reviewingHiddenRadios, false)
  assert.deepEqual(reloaded.filteredDevices, [devices[1]])
  reloaded.toggleHiddenRadios()
  assert.deepEqual(reloaded.filteredDevices, [renamed])
  reloaded.set({ devices: [devices[1]] })
  assert.equal(reloaded.reviewingHiddenRadios, false)
  assert.equal(reloaded.hiddenRadioCount, 0)
  assert.deepEqual(reloaded.filteredDevices, [devices[1]])
})

test('virtual rows use the page viewport below both sticky headers', t => {
  globalThis.window = { innerHeight: 760 }
  t.after(() => { delete globalThis.window })
  const table = new VirtualTable({ rowHeight: 40, bufferSize: 5 })
  table.data = new Array(6000)
  table.thead = { getBoundingClientRect: () => ({ bottom: 120 }) }
  table.tbody = { getBoundingClientRect: () => ({ top: 120 - 3000 * 40 }) }
  table._updateViewport()
  table._calculateBufferRange()
  assert.equal(table.viewportHeight, 640)
  assert.equal(table.bufferStart, 2995)
  assert.equal(table.bufferEnd, 3022)

  // Host details can extend beyond the last row.
  table.tbody.getBoundingClientRect = () => ({ top: -250000 })
  table._updateViewport()
  table._calculateBufferRange()
  assert.equal(table.bufferStart, 5995)
  assert.equal(table.bufferEnd, 6000)
})

function sortedIds(devices, sortColumn, sortDirection = 'asc', structuredSort = false) {
  return sortDashboardDevices(devices, { sortColumn, sortDirection, structuredSort }).map(d => d.id)
}

test('downlink is visible first and sorts independently of uplink in both modes', () => {
  assert.deepEqual(signalColumns.filter(c => store.columns[c.key]).map(c => c.label),
    ['STA 60G', 'STA RX', 'AP 60G', 'AP RX'])
  assert.deepEqual(signalColumns.map(c => c.key),
    ['sta60', 'sta5', 'sta5c0', 'sta5c1', 'signal60', 'signal5', 'signal5c0', 'signal5c1'])
  const ap = { id: 1, hostname: 'AP' }
  const a = { id: 2, parent_id: 1, hostname: 'A',
    radio_5ghz: { signal_combined: -50, remote_signal: -84, remote_signal_combined: -81, remote_signal_quality: 'poor' } }
  const b = { id: 3, parent_id: 1, hostname: 'B', radio_ltu: { signal_combined: -86, remote_signal: -51 } }
  const c = { id: 4, parent_id: 1, hostname: 'C', signal_airmax: -65 }
  const devices = [ap, b, c, a]
  assert.deepEqual(preferredSignal(a), { signal: -81, band: '5ghz', label: 'STA RX', quality: 'poor' })
  assert.equal(preferredSignal(b).signal, -51)
  assert.equal(preferredSignal(c).label, 'AP RX')
  assert.deepEqual(sortedIds(devices, 'sta_5ghz'), [2, 3, 1, 4])
  assert.deepEqual(sortedIds(devices, 'signal_5ghz'), [3, 4, 2, 1])
  assert.deepEqual(sortedIds(devices, 'sta_5ghz', 'desc', true), [1, 3, 2, 4])
  assert.deepEqual(sortedIds(devices, 'signal_5ghz', 'desc', true), [1, 2, 4, 3])
})

test('downlink summaries keep the selected band and never duplicate the main radio on backup', () => {
  const wave = {
    id: 1, radio_60ghz: { id: 'main', signal: -70, signal_quality: 'poor',
      remote_signal_combined: -51, remote_signal_quality: 'good' },
    radio_5ghz: { id: 'backup', signal: -48 },
    remote_signal: -51, remote_signal_per_chain: [-52, -54]
  }
  const legacy = { id: 2, platform: 'airmax', remote_signal: -74, remote_signal_per_chain: [-78, -76] }
  assert.deepEqual(preferredSignal(wave), { signal: -51, band: '60ghz', label: 'STA 60G', quality: 'good' })
  for (const key of ['sta_5ghz', 'sta_5ghz_c0', 'sta_5ghz_c1']) {
    assert.deepEqual(sortedIds([wave, legacy], key, 'desc'), [2, 1])
  }
  wave.radio_5ghz.remote_signal_combined = -69
  wave.radio_5ghz.remote_signal_quality = 'fair'
  assert.deepEqual(sortedIds([wave, legacy], 'sta_5ghz', 'desc'), [1, 2])
  delete wave.radio_60ghz.remote_signal_combined
  delete wave.remote_signal
  assert.deepEqual(preferredSignal(wave), { signal: -69, band: '5ghz', label: 'STA RX', quality: 'fair' })
  delete wave.radio_5ghz.remote_signal_combined
  assert.deepEqual(preferredSignal(wave), { signal: -70, band: '60ghz', label: 'AP 60G', quality: 'poor' })
  assert.equal(preferredSignal({}).signal, 0)
})

test('whole-dashboard sorting uses the displayed values and puts blanks last in either direction', () => {
  // IDs, model prefixes and fallback fields deliberately disagree with the visible values.
  const a = {
    id: 2, hostname: 'AP 2', ip_address: '10.0.2.200', mac: '00:11:22:33:44:10',
    model: 'Wave 2', site_name: 'Site 2', firmware: 'ZZ.cpu.v8.9.0.abcdef', firmware_version: '10',
    radio_5ghz: {
      signal_combined: -78, signal_per_chain: [-80, -85],
      remote_signal_combined: -82, remote_signal_per_chain: [-84, -89]
    },
    signal_5ghz: -40, remote_signal: -43, radio_60ghz: { signal: -73, remote_signal: -70 },
    distance: 830, capacity_5ghz: 91000000
  }
  const b = {
    id: 1, parent_id: 2, hostname: 'ap 10', ip_address: '10.0.10.1', mac: '00:11:22:33:44:1a',
    product: 'Wave 10', site_name: 'site 10', firmware: 'AA.cpu.v8.10.0.abcdef', firmware_version: '1',
    radio_ltu: {
      signal_combined: -52, signal_per_chain: [-55, -57],
      remote_signal_combined: -57, remote_signal_per_chain: [-61, -62]
    },
    signal_60ghz: -49, radio_60ghz: { remote_signal: -50 }, distance: 2048, capacity_ltu: 104000000
  }
  const blank = { id: 3, parent_id: 2, signal_5ghz: 0, signal_60ghz: 0, distance: 0, capacity_60ghz: 0 }
  const devices = Object.freeze([blank, b, a])
  for (const column of [
    'hostname', 'ip', 'mac', 'product', 'site', 'firmware', 'signal_60ghz', 'sta_60ghz',
    'signal_5ghz', 'signal_5ghz_c0', 'signal_5ghz_c1', 'sta_5ghz', 'sta_5ghz_c0',
    'sta_5ghz_c1', 'distance', 'capacity'
  ]) {
    assert.deepEqual(sortedIds(devices, column), [2, 1, 3], column)
    assert.deepEqual(sortedIds(devices, column, 'desc'), [1, 2, 3], column)
  }
})

test('structured sorting keeps APs alphabetical, separates groups by ID and retains every visible radio', () => {
  const devices = [
    { id: 1, hostname: 'Tower 10' },
    { id: 2, hostname: 'Tower 2' },
    { id: 3, hostname: 'Tower 2' },
    { id: 4, hostname: 'North', parent_id: 1, signal_5ghz: -56 },
    { id: 5, hostname: 'South', parent_id: 1, signal_5ghz: -80 },
    { id: 6, hostname: 'East', parent_id: 2, signal_5ghz: -67 },
    { id: 7, hostname: 'West', parent_id: 2, signal_5ghz: -70 },
    { id: 8, hostname: 'West', parent_id: 2 },
    { id: 9, hostname: 'Direct', parent_id: 2, managed: true, signal_5ghz: -66 }
  ]
  assert.deepEqual(sortedIds(devices, 'signal_5ghz'), [5, 7, 6, 9, 4, 2, 3, 1, 8])
  assert.deepEqual(sortedIds(devices, 'signal_5ghz', 'asc', true), [9, 2, 7, 6, 8, 3, 1, 5, 4])
  assert.deepEqual(sortedIds(devices, 'signal_5ghz', 'desc', true), [9, 2, 6, 7, 8, 3, 1, 4, 5])
  assert.deepEqual(sortedIds(devices, 'hostname', 'desc', true), [9, 2, 7, 8, 6, 3, 1, 5, 4])
  assert.deepEqual(sortedIds(devices, null), [1, 4, 5, 2, 6, 7, 8, 3, 9])
  const withoutAP = devices.filter(d => d.id !== 2)
  assert.deepEqual(sortedIds(withoutAP, 'signal_5ghz', 'asc', true), [9, 3, 1, 5, 4, 7, 6, 8])

  devices[3].parent_id = 2
  devices[3].signal_5ghz = -92
  assert.deepEqual(sortedIds(devices, 'signal_5ghz', 'asc', true), [9, 2, 4, 7, 6, 8, 3, 1, 5])
})

test('shared addresses never choose a station for a live update', () => {
  const before = store.devices
  const a = { id: 11, mac: '02:00:00:00:00:0a', ip_address: '192.0.2.8', parent_id: 1 }
  const b = { id: 12, mac: '02:00:00:00:00:0b', ip_address: a.ip_address, parent_id: 1, managed: true }
  const c = { id: 13, mac: '02:00:00:00:00:0c', ip_address: '192.0.2.9' }
  try {
    store.set({ devices: [a, b, c] })
    assert.equal(store.statsTarget(null, '', a.ip_address), undefined)
    assert.equal(store.statsTarget(null, '', c.ip_address), c)
    assert.equal(store.statsTarget(11, b.mac, a.ip_address), b)
    assert.equal(store.statsTarget(11, '02:00:00:00:00:0d', a.ip_address), undefined)
    assert.equal(store.statsTarget(11, '02:00:00:00:00:0d', a.ip_address, a.mac), a)
    assert.equal(store.statsTarget(15, '', c.ip_address), undefined)
    assert.deepEqual(store.getInventorySTAs(1), [a])
    store.invalidateChildIndex()
    assert.deepEqual(store.getInventorySTAs(1), [a])
  } finally {
    store.set({ devices: before })
  }
})

test('scroll windows cover the viewport and limit row creation on long jumps',()=>{
  const table = new VirtualTable({rowHeight:40})
  table.data = new Array(6500)
  table.viewportHeight = 735
  const range = (first,jump=false)=>{
    table.scrollTop = first*40
    table._calculateBufferRange(jump)
    assert.ok(table.bufferStart <= first)
    assert.ok(table.bufferEnd >= Math.min(6500,Math.ceil(first+735/40)))
    return [table.bufferStart,table.bufferEnd]
  }
  assert.deepEqual(range(161),range(162))
  const [start,end]=range(3800.9,true)
  assert.ok(end-start<55)
  range(6499.5,true)
})

test('virtual refreshes retain unchanged rows, stripe parity and current click data',t=>{
  let y=4000, clicked, writes=0
  const nodes=[]
  globalThis.window={innerHeight:720}
  globalThis.document={activeElement:null,createElement:()=>({
    dataset:{},style:{},classList:{contains:()=>false},
    toggleAttribute(name,value){this[name]=value},
    addEventListener(name,fn){this[name]=fn},
    get nextElementSibling(){return nodes[nodes.indexOf(this)+1]},
    set innerHTML(html){writes++},
    remove(){nodes.splice(nodes.indexOf(this),1)}
  })}
  t.after(()=>{delete globalThis.window;delete globalThis.document})
  const table=new VirtualTable({rowHeight:40,renderRow:d=>d.label,onRowClick:d=>{clicked=d}})
  table.thead={getBoundingClientRect:()=>({bottom:120})}
  table.tbody={
    style:{},getBoundingClientRect:()=>({top:120-y}),
    get firstElementChild(){return nodes[0]},
    insertBefore(row,next){nodes.splice(next ? nodes.indexOf(next) : nodes.length,0,row)}
  }
  const devices=Array.from({length:600},(_,id)=>({id,label:String(id)}))
  table.setData(devices)
  const original=table.rowCache.get(101).element
  y+=9*40
  table._onScroll()
  assert.equal(table.rowCache.get(101).element,original)
  assert.equal(original['data-alt'],true)
  const before=writes
  const refreshed=devices.map(d=>({...d}))
  table.setData(refreshed)
  assert.equal(writes,before)
  original.click({})
  assert.equal(clicked,refreshed[101])
  table.updateById(101,{label:'updated'})
  clearTimeout(table.updateTimer)
  table._flushUpdates()
  assert.equal(writes,before+1)
})
