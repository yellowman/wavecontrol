import assert from 'node:assert/strict'
import test from 'node:test'
import { reportRowRange, sortReportRows } from '../web/js/report-table.js'
import { formatCompareValue, matchingChainCopies, measuredSpread, performanceView, reportHistorySamples, reportRate, reportTimestamp } from '../web/js/report-data.js'

function snapshot() {
  const stations = [-80, -62, -61, -59, -58, -53, 0].map((signal, i) => ({
    id: i + 2, parent_id: 1, signal, site: 'West', status: i < 5 ? 'online' : 'offline',
    signal_quality: !signal ? 'no_signal' : signal < -70 ? 'poor' : 'good'
  }))
  return {
    report_version: 2,
    coverage: { metrics_devices: 8, missing_metrics: 2, signal_samples: 6 },
    ap_devices: [{ id: 1, site: 'West', status: 'online', measured_clients: 7, poor_clients: 1, poor_pct: 100 / 7 }],
    sta_devices: stations, capacity_risk: [], missing_devices: [{ id: 9 }],
    site_summary: [{ site: 'West', total: 10, metrics: 8, online: 0, offline: 0, unknown: 0 }]
  }
}

test('legacy AP risk and site status use complete saved measurements without changing the snapshot', () => {
  const data = snapshot()
  const before = structuredClone(data)
  const view = performanceView(data)
  assert.deepEqual(data, before)
  assert.equal(view.riskCount, 1)
  assert.equal(view.risk[0].measured_clients, 5)
  assert.equal(view.risk[0].poor_pct, 20)
  assert.deepEqual(view.sites[0], { site: 'West', total: 10, metrics: 8, online: 6, offline: 2, unknown: 2 })
  assert.equal(view.missingCount, 2)
  assert.equal(view.missing.length, 1)
  assert.match(view.notes.join(' '), /saved device rows/)
})

test('incomplete snapshots preserve original risk and explain its limitations', () => {
  const data = snapshot()
  data.sta_devices.pop()
  const view = performanceView(data)
  assert.deepEqual(view.aps, data.ap_devices)
  assert.equal(view.riskCount, 0)
  assert.match(view.notes.join(' '), /Incomplete/)
  data.sta_devices.push(data.sta_devices[0])
  assert.deepEqual(performanceView(data).aps, data.ap_devices)
})

test('current report counts can exceed bounded details and require no reconstruction', () => {
  const data = snapshot()
  data.report_version = 3
  data.summary = { capacity_risk_count: 55 }
  const view = performanceView(data)
  assert.equal(view.riskCount, 55)
  assert.deepEqual(view.notes, [])
  assert.equal(view.aps, data.ap_devices)
  assert.equal(view.sites, data.site_summary)
})

test('chain copies match only on the same station, band and readings', () => {
  const link = { mac: '02:00:00:00:00:ab', band: '2.4 GHz', scope: 'peer', ap_chains: [-50, -70] }
  const copy = { ...link, scope: 'device', mac: link.mac.toUpperCase() }
  assert.equal(matchingChainCopies([link, copy, { ...copy, band: '5 GHz' },
    { ...copy, ap_chains: [-53, -73] }, { ...copy, mac: '' }]), 1)
  assert.equal(measuredSpread({ sta_chains: [], sta_spread_db: 0 }, 'sta'), null)
  assert.equal(measuredSpread({ sta_chains: [-60], sta_spread_db: 0 }, 'sta'), null)
  assert.equal(measuredSpread({ sta_chains: [-60, -60], sta_spread_db: 0 }, 'sta'), 0)
  assert.equal(reportTimestamp('0001-01-01T00:00:00Z'), '')
  assert.equal(reportTimestamp('2026-01-01T00:00:00Z'), '2026-01-01T00:00:00Z')
})

test('large reports sort across all captured rows and keep missing values last', () => {
  const devices = Array.from({ length: 5000 }, (_, id) => ({ id, signal: id % 7 ? -50 - id % 40 : null }))
  for (const direction of ['asc', 'desc']) {
    const sorted = sortReportRows(devices, row => row.signal, 'number', direction)
    const expected = devices.filter(row => row.signal != null)
    expected.sort((a, b) => direction === 'asc' ? a.signal - b.signal : b.signal - a.signal)
    assert.deepEqual(sorted, [...expected, ...devices.filter(row => row.signal == null)])
    assert.equal(devices[0].id, 0)
  }
  assert.deepEqual(sortReportRows(['192.0.2.2', '', '192.0.2.10'], x => x, 'ip', 'desc'), ['192.0.2.10', '192.0.2.2', ''])
  assert.deepEqual(sortReportRows(['', '2026-01-02', '2026-01-01'], x => x, 'date', 'asc'), ['2026-01-01', '2026-01-02', ''])
})

test('report windows include deep rows and the bottom of a filtered table', () => {
  const [start, end] = reportRowRange(5000, 56 * 2500, 500)
  assert.ok(start <= 2500 && end >= 2510 && end - start < 100)
  assert.equal(reportRowRange(5000, 56 * 5000, 500)[1], 5000)
  assert.deepEqual(reportRowRange(1, 56 * 5000, 500), [0, 1])
  assert.deepEqual(reportRowRange(0, 0, 0), [0, 0])
})

test('comparison units follow the measured quantity and distinguish deltas from levels', () => {
  assert.equal(formatCompareValue(12, 'signal_samples'), '12')
  assert.equal(formatCompareValue(3, 'no_signal', true), '3')
  assert.equal(formatCompareValue(-66, 'avg_signal'), '-66.0 dBm')
  assert.equal(formatCompareValue(2, 'avg_signal', true), '2.0 dB')
  assert.equal(formatCompareValue(5, 'threshold_db'), '5 dB')
  assert.equal(formatCompareValue(90, 'uptime'), '90.0%')
  assert.equal(formatCompareValue(-2, 'coverage_pct', true), '-2.0 percentage points')
  assert.equal(formatCompareValue(-2500000, 'total_tx_rate', true), '-2.5 Mbps')
  assert.equal(formatCompareValue(null, 'total_rx_rate', true), '—')
  assert.equal(reportRate(0), '0 bps')
  assert.equal(reportRate(null), '—')
})

test('legacy history can use the live samples envelope while saved arrays stay unchanged', () => {
  const samples = [{ tx_rate: 4 }, { tx_rate: 3 }]
  assert.equal(reportHistorySamples({ count: 2, samples }), samples)
  assert.equal(reportHistorySamples(samples), samples)
  for (const missing of [null, undefined, {}, { samples: null }, { samples: 'none' }]) {
    assert.deepEqual(reportHistorySamples(missing), [])
  }
})
