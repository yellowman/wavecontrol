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
test('60 GHz compares matching vendor RX pairs without using geometry, antenna gain or backup radio',async()=>{
  const {lossText,lossSection} = await import('../web/js/radio-display.js')
  const r={remote_signal:-58,remote_ideal_signal:-52,ideal_signal:-60,signal:-59}
  const sta={role:'sta',radio_60ghz:r,distance:5000}
  const b=linkBudget(sta)
  assert.equal(b.excess,6)
  assert.equal(b.expected,undefined)
  assert.match(lossText(b),/expected -52 dBm/)
  assert.doesNotMatch(lossSection(b),/FSPL/)
  r.remote_ideal_signal=0
  assert.equal(linkBudget(sta).excess,-1)
  delete r.signal
  assert.equal(linkBudget(sta),undefined)
  r.remote_ideal_signal=-58
  assert.equal(linkBudget(sta).excess,0)
  r.connected=false
  assert.equal(linkBudget(sta),undefined)
})
test('match DL EIRP to fixed STA gain, same frequency and band only',()=>{
  const ap={id:1,status:'online',model:'Wave-AP',radio_5ghz:{tx_power:27,tx_power_eirp:39,frequency:5200}}
  const sta={role:'sta',parent_id:1,distance:3000,model:'Wave-LR',radio_5ghz:{frequency:5200,remote_signal:-58}}
  assert.equal(linkBudget(sta,ap).loss,119)
  assert.equal(linkBudget({...sta,model:'Rocket'},ap).loss,undefined)
  ap.radio_5ghz.frequency=5240
  assert.equal(linkBudget(sta,ap).loss,undefined)
  const rocket={...ap,model:'Rocket',radio_5ghz:{frequency:5200,tx_power:23,antenna:{gain:15}}}
  const sm={...sta,model:'PowerBeam 5AC 500',radio_5ghz:{frequency:5200,remote_signal:-60}}
  assert.equal(linkBudget(sm,rocket).loss,125)
  assert.equal(linkBudget(sm,rocket).uncertain,false)
  assert.match(linkBudget(sm,rocket).source,/configured gain 15 dBi/)
  assert.equal(linkBudget(sm,rocket,true).loss,125)
})
test('Cambium SAS estimate is marked uncertain and uses AP receive gain only',()=>{
  const ap={id:-1,status:'online',model:'PMP 450m'}
  const sm={role:'sta',parent_id:-1,platform:'cambium',model:'PMP 450b',frequency:3650,distance:1200,ap_rx:-60,sas_eirp:49,channel_width:40}
  assert.equal(linkBudget(sm,ap).uncertain,true)
  assert.equal(linkBudget({...sm,sas_eirp:null},ap).expected,freeSpace(3650,1200))
  assert.equal(linkBudget(sm,ap,true).loss,125)
  assert.equal(linkBudget({...sm,model:'Unlisted'},ap).loss,125)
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
  assert.match(lossSection(b),/≈ 120 dB/)
  assert.equal(lossSection(b).split('≈').length,2)
})

test('dashboard excess loss only prefixes negative readings',async()=>{
  const {lossText} = await import('../web/js/radio-display.js')
  for (const [excess,label] of [[3.2,'3.2'],[-3.2,'-3.2'],[0,'0.0'],[-0.01,'0.0']]) {
    const cell = lossText({excess,uncertain:true},true)
    assert.match(cell,/title="Unverified estimate/)
    assert.equal(cell.split('>')[1],label+' dB</span')
  }
  assert.equal(lossText(null,true),'—')
})

test('unlisted models use frequency for FSPL and optional reported gains for excess loss',()=>{
  const ap={id:1,status:'online',model:'Unlisted AP',radio_6ghz:{id:'sector',frequency:6135,tx_power:19,antenna:{gain:13}}}
  const sta={parent_id:1,role:'sta',distance:800,model:'Unlisted peer',radio_6ghz:{id:'sector',frequency:6135,remote_signal:-58,remote_antenna_gain:18}}
  assert.equal(linkBudget(sta,ap).expected,freeSpace(6135,800))
  assert.equal(linkBudget(sta,ap).loss,undefined)
  assert.equal(linkBudget(sta,ap,true).loss,108)
  assert.equal(linkBudget(sta,ap,true).uncertain,true)
  ap.radio_6ghz.tx_power_eirp=31
  assert.equal(linkBudget(sta,ap,true).loss,107)
  sta.radio_6ghz.id='other'
  assert.equal(linkBudget(sta,ap,true).loss,undefined)
  assert.equal(linkBudget(sta,null).expected,freeSpace(6135,800))
})
test('legacy slots use their actual band and cannot borrow gains from another band',()=>{
  const ap={id:1,status:'online',model:'Wave AP',radio_5ghz:{frequency:2432,tx_power_eirp:38}}
  const sta={role:'sta',parent_id:1,distance:1500,model:'Wave LR',radio_5ghz:{frequency:2432,remote_signal:-66}}
  assert.equal(linkBudget(sta,ap).expected,freeSpace(2432,1500))
  assert.equal(linkBudget(sta,ap,true).loss,undefined)
  ap.radio_5ghz.frequency=sta.radio_5ghz.frequency=5180
  assert.equal(linkBudget(sta,ap).loss,126)
  sta.model='Wave LR Extra'
  assert.equal(linkBudget(sta,ap).loss,undefined)
})
test('configured Cambium AP gain is trusted and cannot cross frequencies',()=>{
  const ap={id:-1,status:'online',frequency:3600,configured_antenna_gain:15}
  const sm={role:'sta',platform:'cambium',parent_id:-1,frequency:3600,distance:500,ap_rx:-60,sas_eirp:46}
  assert.equal(linkBudget(sm,ap).loss,121)
  assert.equal(linkBudget(sm,ap,true).loss,121)
  assert.equal(linkBudget(sm,{...ap,frequency:3620},true).loss,undefined)
})

test('integrated subscribers use factory gain with configured APs or direct EIRP',()=>{
  const tx={frequency:5500,tx_power:20,antenna:{gain:15}}
  const ap={id:1,status:'online',model:'Rocket',radio_5ghz:tx}
  const sta={role:'sta',parent_id:1,distance:1500,radio_5ghz:{frequency:5500,remote_signal:-60,remote_antenna_gain:9}}
  for(const [model,gain] of [
    ['PowerBeam 5AC 400',25],['PBE-5AC-400-ISO',25],['PowerBeam 5AC Gen2',25],
    ['PowerBeam 5AC ISO Gen2',25],['PBE-5AC-400-Gen2',25],['PowerBeam M5 400',25],
    ['PowerBeam 5AC 500 ISO',27],['PBE-5AC-500',27],['PBE-5AC-620',29],
    ['NanoBeam 5AC Gen2',19],['NBE-5AC-19',19],['airMAX LiteBeam 5AC Gen2',23]
  ]){
    const b=linkBudget({...sta,model},ap)
    assert.equal(b.loss,95+gain,model)
    assert.equal(b.excess,b.loss-freeSpace(5500,1500))
    assert.equal(b.uncertain,false)
  }
  assert.equal(linkBudget({...sta,model:'PBE-5AC-400'},{...ap,model:'Wave-AP'}).loss,120)
  sta.model='PBE-5AC-400-custom'
  assert.equal(linkBudget(sta,ap).loss,undefined)
  assert.equal(linkBudget(sta,ap,true).loss,104)
  sta.model='PBE-5AC-400'
  tx.tx_power_eirp=32
  assert.equal(linkBudget(sta,ap).loss,117)
  delete tx.tx_power_eirp
  delete tx.antenna
  assert.equal(linkBudget(sta,ap).loss,undefined)
  assert.equal(linkBudget(sta,ap).expected,freeSpace(5500,1500))
  tx.frequency=sta.radio_5ghz.frequency=2432
  tx.tx_power_eirp=30
  assert.equal(linkBudget(sta,ap).loss,undefined)
  assert.equal(linkBudget({...sta,model:'PowerBeam 2AC 400'},ap).loss,108)
})
