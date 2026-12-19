import test from 'node:test'
import assert from 'node:assert/strict'
import {drilldownDevices,externalData,channelColumns} from '../web/js/drilldown.js'

test('combined drilldown includes only APs, preserves custom memberships and carrier widths',()=>{
  const bn={id:-1,role:'ap',status:'online',telemetryd:{fresh_rn_count:0},tarana_radios:[{frequency:3650,width:20},{frequency:5900,width:40}]}
  const orphan={id:-2,role:'sta'}
  const ap={id:-3,role:'ap',channel_width:40}
  const native={id:1,hostname:'Tower'}
  const state={devices:[native],telemetry:{devices:[bn,orphan]},pmp:{devices:[ap]},browseDevices:[bn,orphan,ap,native]}
  assert.deepEqual(drilldownDevices(state,'default'),[native,bn,ap])
  assert.deepEqual(drilldownDevices(state,'external'),[bn,ap])
  assert.deepEqual(drilldownDevices(state,'4',[{host:'tower'}]),[native])
  assert.equal(externalData(bn).freq2,'5900/40')
  assert.equal(externalData(bn).user_count,0)
  assert.equal(externalData(ap,5).user_count,null)
  assert.equal(externalData(ap,5).ch_width,40)
})

test('drilldown keeps all reported channels without inventing widths',()=>{
  const device={radio_60ghz:{frequency:60480,channel_width:1080},radio_5ghz:{frequency:5220},radio_6ghz:{frequency:6025,channel_width:40}}
  assert.deepEqual(channelColumns(device),{freq:60480,ch_width:1080,freq2:'5220/—, 6025/40'})
  assert.deepEqual(channelColumns({frequency:3650,channel_width:20}),{freq:3650,ch_width:20,freq2:''})
})

test('color code occupies the network column once, including zero',()=>{
  for (const code of [0,2,110]) {
    const data=externalData({platform:'cambium',color_code:code,eirp:30})
    assert.equal(data.ssid,'CC '+code)
    assert.deepEqual(data.features,['30 dBm'])
  }
  assert.equal(externalData({platform:'cambium'}).ssid,'')
  assert.equal(externalData({telemetryd:{},network_id:'1.2.3'}).ssid,'')
  assert.equal(externalData({telemetryd:{},network_id:'1.2.3',operator_id:'0123'}).ssid,'0123')
})

test('Cambium uses common fixed frame and receiving sync values',()=>{
  const ap={frame_ms:5,dl_ratio:75,sync_status:'Receiving Sync (100.0% Sync pulses received)'}
  assert.equal(externalData(ap).sync,true)
  assert.equal(externalData(ap).frame,'5/75')
  assert.equal(externalData({...ap,frame_ms:2.5,dl_ratio:60}).frame,'2.5/60')
  for (const sync_status of ['Generating Sync - Free Run','Not Receiving Sync',undefined]) {
    assert.equal(externalData({sync_status}).sync,false)
  }
})
