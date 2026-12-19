import assert from 'node:assert/strict'
import test from 'node:test'
import { computeMismatches } from '../web/js/mismatches.js'

const devices = [
  { id: 1, hostname: 'Hill', ip_address: '192.0.2.5', mac: 'AA:00:00:00:00:01', ssid: 'North' },
  { id: 2, hostname: 'Depot', ip_address: '192.0.2.5', mac: 'aa:00:00:00:00:02', ssid: 'West' },
  { id: 3, hostname: 'Ridge', ip_address: '192.0.2.9', mac: 'aa:00:00:00:00:01', ssid: 'South' }
]

test('group inventory addresses before searching so a matching radio keeps its peers', () => {
  for (const term of ['', ' hill ', 'NORTH', '192.0.2.5', 'AA:00:00:00:00:01']) {
    const { duplicateMacGroups, duplicateIPGroups } = computeMismatches(devices, term)
    assert.equal(duplicateMacGroups.length, 1)
    assert.deepEqual(duplicateMacGroups[0].ips, ['192.0.2.5', '192.0.2.9'])
    assert.deepEqual(duplicateMacGroups[0].devices.map(d => d.id), [1, 3])
    assert.equal(duplicateIPGroups.length, 1)
    assert.equal(duplicateIPGroups[0].ip, '192.0.2.5')
    assert.deepEqual(duplicateIPGroups[0].ssids, ['North', 'West'])
    assert.deepEqual(duplicateIPGroups[0].devices.map(d => d.id), [1, 2])
  }
  assert.equal(computeMismatches(devices, 'Ridge').duplicateIPGroups.length, 0)
  assert.equal(computeMismatches(devices, 'Depot').duplicateMacGroups.length, 0)
})

test('an IP collision requires two distinct MACs and missing identifiers never form groups', () => {
  const records = [devices[0], { ...devices[0], id: 4, mac: devices[0].mac.toLowerCase() },
    { id: 5, ip_address: devices[0].ip_address }, { id: 6 }, { id: 7 }]
  const data = computeMismatches(records)
  assert.equal(data.duplicateMacGroups.length, 1)
  assert.equal(data.duplicateIPGroups.length, 0)
  assert.deepEqual(computeMismatches([]), { duplicateMacGroups: [], duplicateIPGroups: [], staParentLoops: [] })
})

test('search both ends of a station parent link and ignore AP and missing parents', () => {
  const parent = { id: 8, hostname: 'Lake', role: 'STA', ip_address: '192.0.2.8' }
  const sta = { id: 9, hostname: 'Loft', role: 'sta', parent_id: 8 }
  const rows = [parent, sta, { id: 10, role: 'ap', parent_id: 8 },
    { id: 11, role: 'sta', parent_id: 10 }, { id: 12, role: 'sta', parent_id: 99 }]
  for (const search of ['', 'lake', 'LOFT', '192.0.2.8']) {
    assert.deepEqual(computeMismatches(rows, search).staParentLoops, [{ sta, parent }])
  }
  assert.deepEqual(computeMismatches(rows, 'unrelated').staParentLoops, [])
})

test('show the largest groups first, then order addresses numerically', () => {
  const records = [23, 23, 10, 10, 10, 3, 3].map((last, i) => ({
    id: i + 1, mac: `02:00:00:00:00:0${i}`, ip_address: `192.0.2.${last}`, ssid: 'Shared'
  }))
  const { duplicateIPGroups } = computeMismatches(records)
  assert.deepEqual(duplicateIPGroups.map(g => g.ip), ['192.0.2.10', '192.0.2.3', '192.0.2.23'])
  assert.deepEqual(duplicateIPGroups[0].ssids, ['Shared'])
})
