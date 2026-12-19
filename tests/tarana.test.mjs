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

test('traffic and potential capacity stay distinct, including idle and incomplete carriers',()=>{
  const d={role:'sta',telemetryd:{},dl_rate:7220,ul_rate:0,tarana_radios:[
    {id:0,dl_capacity:120000,ul_capacity:35000},{id:1,dl_capacity:55000,ul_capacity:9000}]}
  const panel = taranaDetails(d,{})
  assert.match(panel,/Traffic<\/th><td>7.22<\/td><td>0<\/td>/)
  assert.match(panel,/Potential capacity<\/th><td>175<\/td><td>44<\/td>/)
  assert.doesNotMatch(panel,/Est\. rate/)
  delete d.tarana_radios[1].ul_capacity
  assert.match(taranaDetails(d,{}),/Potential capacity<\/th><td>175<\/td><td><\/td>/)
})

test('host rates follow the actual source even on the same platform', async()=>{
  const {deviceRates} = await import('../web/js/radio-display.js')
  const d={platform:'airmax',tx_rate:90000000,rx_rate:2000}
  assert.equal(deviceRates(d),'')
  assert.match(deviceRates({...d,rate_type:'link_rate'}),/Link rate<\/th><td>90<\/td><td>&lt;0.01/)
  assert.match(deviceRates({...d,rate_type:'capacity'}),/DL<.*UL<[\s\S]*Capacity/)
  assert.match(deviceRates({...d,rate_type:'throughput'}),/TX<.*RX<[\s\S]*Traffic/)
})
