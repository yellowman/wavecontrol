import test from 'node:test'
import assert from 'node:assert/strict'
import {drilldownDevices,externalData} from '../web/js/drilldown.js'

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
