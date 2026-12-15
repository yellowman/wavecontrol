import assert from 'node:assert/strict'
import test from 'node:test'
import { getLinkRadio, getRadioBandKey, RADIO_BAND_LABELS, store } from '../web/js/store.js'
import { VirtualTable } from '../web/js/virtual-table.js'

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

test('airMAX focus filters use the matching AP channel for a station without frequency', () => {
  const ap = { id: 1, platform: 'airmax', product: 'Rocket 2AC Prism', radio_5ghz: { id: 'ath0', frequency: 2432 } }
  const sta = { id: 2, platform: 'airmax', parent_id: 1, radio_5ghz: { id: 'ath0', signal: -76 } }
  const other = { ...sta, id: 3, radio_5ghz: { id: 'ath0', frequency: 5500 } }
  store.set({ devices: [ap, sta, other] })
  store.resetDashboardExclusions()
  store.setDashboardExclusion('bands', 'band5', true)
  assert.deepEqual(store.dashboardScopedDevices, [ap, sta])
  store.resetDashboardExclusions()
  store.setDashboardExclusion('bands', 'band2', true)
  assert.deepEqual(store.dashboardScopedDevices, [other])
  assert.equal(sta.radio_5ghz.frequency, undefined)
  assert.equal(getLinkRadio({ ...sta, managed: true }).frequency, undefined)
  assert.equal(getLinkRadio({ ...sta, radio_5ghz: { id: 'another' } }).frequency, undefined)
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
