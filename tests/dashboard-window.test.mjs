import test from 'node:test'
import assert from 'node:assert/strict'
import { DashboardWindow } from '../web/js/dashboard-window.js'

test('an overlapping viewport requests only entering rows and keeps the selected host', async () => {
  const rows = [1,2,3,4,5].map(id=>({id,parent_id:1}))
  const requests = []
  const view = new DashboardWindow(async batch=>{
    requests.push(batch.map(r=>r.id))
    return batch.map(r=>({...r,detail:true}))
  },()=>{})
  view.viewport(rows.slice(0,3))
  await view.flush()
  view.select(rows[0])
  view.viewport(rows.slice(2))
  await view.flush()
  assert.deepEqual(requests,[[1,2,3],[4,5]])
  assert.equal(view.display(rows[0]).detail,true)
  assert.equal(view.display(rows[1]).detail,undefined)
  view.select(null)
  view.invalidate(9)
  await view.flush()
  assert.equal(requests.length,2)
  view.invalidate(1)
  await view.flush()
  assert.deepEqual(requests.at(-1),[3,4,5])
  view.clear()
  assert.equal(view.details.size,0)
})

test('late responses cannot fill a replaced window or another session', async()=>{
  const pending=[]
  const view = new DashboardWindow((rows,signal)=>new Promise(resolve=>pending.push({resolve,signal})),()=>{})
  view.viewport([{id:1}])
  const first=view.flush()
  const fresh={id:1}
  view.viewport([fresh])
  assert.ok(pending[0].signal.aborted)
  const second=view.flush()
  pending[1].resolve([{id:1,value:42}])
  await second
  pending[0].resolve([{id:1,value:0}])
  await first
  assert.equal(view.display(fresh).value,42)
  view.clear()
})
