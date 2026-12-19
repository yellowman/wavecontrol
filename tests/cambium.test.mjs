import assert from 'node:assert/strict'
import test from 'node:test'
import {pmpTargets,pmpDetails,pmpTable} from '../web/js/cambium.js'
import {store} from '../web/js/store.js'
import {getSignal5GHz,getSTASignal5GHz,sortDashboardDevices} from '../web/js/dashboard-sort.js'

const ap = {id:-4503599627370497,platform:'cambium',hostname:'Tower',role:'ap',ip_address:'192.0.2.1',status:'online',frequency:3660}
const sm = {...ap,id:ap.id-1,role:'sta',hostname:'<script>',parent_id:ap.id,ap_rx:-56.5,dl_quality:90,ul_quality:78}
test('bulk input and read-only dashboard integration',()=>{
  assert.deepEqual(pmpTargets(' 192.0.2.1,192.0.2.1\n192.0.2.2\n'),['192.0.2.1','192.0.2.2'])
  store.set({pmp:{devices:[sm,ap]}})
  assert.equal(store.devices.length,0)
  assert.equal(store.getDeviceByIp(ap.ip_address),undefined)
  assert.equal(store.getDeviceById(sm.id),sm)
  assert.deepEqual(store.getSTAs(ap.id),[sm])
  assert.deepEqual(sortDashboardDevices(store.filteredDevices,{structuredSort:true}),[ap,sm])
  assert.equal(getSignal5GHz(sm),-56.5)
  assert.equal(getSTASignal5GHz(sm),0)
  store.setDashboardIncluded('types','cambium',false)
  assert.deepEqual(store.filteredDevices,[])
  store.set({user:null})
  assert.equal(store.getDeviceById(sm.id),undefined)
})
test('quality and details escape device labels and restrict controls',()=>{
  const rows=[ap,sm]
  const table=pmpTable(rows,'tower')
  assert.match(table,/90%.*78%/)
  assert.doesNotMatch(table,/<script>/)
  assert.doesNotMatch(pmpDetails(ap,rows,false),/data-pmp-edit|<script>/)
  assert.match(pmpDetails(ap,rows,true),/data-pmp-edit/)
  assert.doesNotMatch(pmpDetails(sm,rows,true),/data-pmp-edit|<script>/)
})
