import assert from 'node:assert/strict'
import test from 'node:test'
import { interferenceLevel, interferenceSummary, interferenceThresholds } from '../web/js/interference.js'

const radio = (interference, frequency = 5200) => ({ utilization: { interference }, frequency })
const ap = (id, value) => ({ id, role: 'ap', status: 'online', radio_5ghz: radio(value) })

test('a reading counts only when it reaches the configured warning threshold', () => {
  const settings = { interference_warning_pct: '12.5', interference_critical_pct: '40' }
  const data = [0, 10, 12.49, 12.5, 39.99, 40, 100].map((value, i) => ap(i, value))
  const result = interferenceSummary(data, settings)
  assert.equal(result.reporting, 7)
  assert.equal(result.critical, 2)
  assert.deepEqual(result.affected.map(row => [row.value, row.severity]), [
    [100, 'critical'], [40, 'critical'], [39.99, 'warning'], [12.5, 'warning']
  ])
  assert.equal(interferenceLevel(11, interferenceThresholds(settings)), null)
  assert.equal(interferenceLevel(11, interferenceThresholds()), 'warning')
  assert.equal(interferenceSummary(data, { interference_warning_pct: '0' }).affected.length, 0)
})

test('ignore stale AP samples, stations and invalid percentages', () => {
  const data = [
    { ...ap(1, 40), status: 'offline' }, { ...ap(2, 40), status: 'unknown' },
    { ...ap(3, 70), role: 'sta' }, { ...ap(4, 60), radio_5ghz: null, wireless: { radio_5ghz: radio(60) } },
    ...[undefined, null, '23', -1, 101, NaN, Infinity].map((value, i) => ap(i+5, value))
  ]
  assert.equal(interferenceSummary(data).reporting, 0)
})

test('count each AP once and identify the band from the worst radio, including legacy slots', () => {
  const data = [
    { ...ap(1, 14), radio_6ghz: radio(30, 6025) },
    { id: 2, role: 'ap', online: true, wireless: { radio_5ghz: radio(11, 2437) } }
  ]
  const result = interferenceSummary(data)
  assert.deepEqual(result.affected.map(row => [row.ap.id, row.band, row.value]), [
    [1, '6 GHz', 30], [2, '2.4 GHz', 11]
  ])
  data[0].radio_6ghz = radio(0, 6025)
  data[0].radio_5ghz = radio(4)
  assert.equal(interferenceSummary(data).affected.length, 1)
})
