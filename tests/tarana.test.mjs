import assert from 'node:assert/strict'
import test from 'node:test'
import { store } from '../web/js/store.js'
import { refreshTaranaRows, taranaDetails, taranaTable, taranaRows, measurementList } from '../web/js/tarana.js'
import { sortDashboardDevices, getSTASignal5GHzChains } from '../web/js/dashboard-sort.js'

const native = { id: 7, role: 'ap', hostname: 'Beta', mac: 'aa', ip_address: '192.0.2.1', status: 'online' }
const bn = { ...native, id: -1, hostname: 'Alpha', collector: 'East', telemetryd: { id: 'site', fresh_rn_count: 1 } }
const rn = { ...bn, id: -2, role: 'sta', parent_id: -1, hostname: 'Zulu', telemetryd: { id: 'subscriber' } }

test('collector rows sort with native inventory and stay out of device actions', () => {
  store.set({devices: [native], telemetry: {enabled:true, devices:[rn,bn]}})
  assert.deepEqual(store.devices,[native])
  assert.equal(store.getDeviceByMac('aa'),native)
  assert.equal(store.getDeviceByIp(native.ip_address),native)
  assert.equal(store.getDeviceById(-2),rn)
  const sorted = structuredSort => sortDashboardDevices(store.filteredDevices, {structuredSort, sortColumn:'hostname',sortDirection:'asc'})
  assert.deepEqual(sorted(false),[bn,native,rn])
  assert.deepEqual(sorted(true),[bn,rn,native])
  store.setBulkSelected(-2,true)
  assert.deepEqual(store.bulkSelectedDeviceIds,[])
  store.setDashboardIncluded('types','tarana',false)
  assert.deepEqual(store.filteredDevices,[native])
  store.set({user:null})
  assert.equal(store.getDeviceById(-2),undefined)
})

test('matches collector and parent and escapes collector fields', () => {
  assert.deepEqual(taranaRows([rn,bn],'east'),[bn,rn])
  assert.deepEqual(taranaRows([rn,bn],'site'),[bn,rn])
  const d = {...rn, hostname:'<script>', collector:'<script>', status_reason:'<script>'}
  for (const view of [taranaTable([d],''),taranaDetails(d,{devices:[d]}),measurementList([{path:'/system/state/name',value:'<script>'}])]) {
    assert.doesNotMatch(view, /<script>/)
    assert.match(view, /&lt;script&gt;/)
  }
})

test('live updates replace expired readings on retained virtual rows', () => {
  const row = {...rn, remote_signal:-73, cpu: 45}
  assert.deepEqual(getSTASignal5GHzChains(row), [])
  const [current] = refreshTaranaRows([row], [{...rn, remote_signal:-61}])
  assert.equal(row,current)
  assert.equal(row.remote_signal,-61)
  assert.equal(row.cpu,undefined)
  refreshTaranaRows([row],[rn])
  assert.equal(row.remote_signal,undefined)
})
