import assert from 'node:assert/strict'
import test from 'node:test'
import { VirtualTable } from '../web/js/virtual-table.js'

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
