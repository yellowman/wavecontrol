import test from 'node:test'
import assert from 'node:assert/strict'
import {freeSpace,linkBudget} from '../web/js/path-loss.js'
import {sortDashboardDevices} from '../web/js/dashboard-sort.js'
import {taranaDetails} from '../web/js/tarana.js'
import {pmpDetails} from '../web/js/cambium.js'

test('P.525 uses metres and MHz and preserves negative and zero excess',()=>{
  const base = freeSpace(5000,1000)
  assert.ok(Math.abs(base-106.43)<0.01)
  assert.equal(freeSpace(5000,0),undefined)
  assert.equal(freeSpace(0,1000),undefined)
  const rn = {id:-1,role:'sta',telemetryd:{},rf_range:1000,tarana_radios:[
    {frequency:5000,loss:base,inr:15,id:'<test>'},{frequency:6000,loss:base+1}]}
  assert.equal(linkBudget(rn).excess,0)
  const far = {...rn,id:-2,rf_range:2000}
  assert.ok(linkBudget(far).excess < -6)
  assert.deepEqual(sortDashboardDevices([{},rn,far],{sortColumn:'excessLoss',sortDirection:'asc'}),[far,rn,{}])
  const view = taranaDetails(rn,{})
  assert.doesNotMatch(view,/<test>/)
  assert.ok(view.indexOf('Modeled FSPL')<view.indexOf('max INR'))
})
test('match DL EIRP to fixed STA gain, same frequency and band only',()=>{
  const ap={id:1,status:'online',model:'Wave-AP',radio_60ghz:{tx_power:20,tx_power_eirp:44,frequency:68040}}
  const sta={role:'sta',parent_id:1,distance:3000,model:'Wave-LR',radio_60ghz:{frequency:68040,remote_signal:-58}}
  assert.equal(linkBudget(sta,ap).loss,148)
  assert.equal(linkBudget({...sta,model:'Rocket'},ap),undefined)
  ap.radio_60ghz.frequency=69120
  assert.equal(linkBudget(sta,ap),undefined)
  const rocket={...ap,model:'Rocket',radio_5ghz:{frequency:5200,tx_power:23,antenna:{gain:15}}}
  const sm={...sta,model:'PowerBeam 5AC 500',radio_5ghz:{frequency:5200,remote_signal:-60}}
  assert.equal(linkBudget(sm,rocket),undefined)
  assert.equal(linkBudget(sm,rocket,true).loss,125)
})
test('Cambium SAS estimate is marked uncertain and uses AP receive gain only',()=>{
  const ap={id:-1,status:'online',model:'PMP 450m'}
  const sm={role:'sta',parent_id:-1,platform:'cambium',model:'PMP 450b',frequency:3650,distance:1200,ap_rx:-60,sas_eirp:49,channel_width:40}
  assert.equal(linkBudget(sm,ap).uncertain,true)
  assert.equal(linkBudget({...sm,sas_eirp:null},ap).expected,freeSpace(3650,1200))
  assert.equal(linkBudget(sm,ap,true).loss,125)
  assert.equal(linkBudget({...sm,model:'PMP 100'},ap,true).loss,undefined)
  assert.match(pmpDetails(sm,[ap],false),/40 MHz/)
})

test('FSPL sorts without power and bars stay in the detail panel', async()=>{
  const {lossText,lossSection} = await import('../web/js/radio-display.js')
  const ap={id:-1,status:'online',model:'PMP 450m'}
  const near={id:-2,role:'sta',parent_id:-1,platform:'cambium',model:'PMP 450b',frequency:3650,distance:1200}
  const far={...near,id:-3,distance:2400}
  const state={getDeviceById:()=>ap,sortColumn:'fspl',sortDirection:'asc'}
  assert.deepEqual(sortDashboardDevices([ap,far,near],state),[near,far,ap])
  assert.match(lossSection(linkBudget(near,ap)),/Modeled FSPL/)
  const b=linkBudget({...near,sas_eirp:49,ap_rx:-55},ap)
  assert.match(lossText(b),/≈/)
  assert.doesNotMatch(lossText(b),/signal-bar/)
  assert.match(lossSection(b),/signal-bar/)
  assert.match(lossSection(b),/Estimated path loss/)
})
