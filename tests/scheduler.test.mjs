import assert from 'node:assert/strict'
import test from 'node:test'
import { matchingTargets, scheduledJobRequest, schedulerTargets } from '../web/js/scheduler.js'

const rows = schedulerTargets([
  { id: 5, hostname: 'Tower 10', site_id: 3 },
  { id: 6, hostname: 'Studio', parent_id: 2, ip_address: '192.0.2.2' },
  { id: 2, hostname: 'Tower 2', site_id: 3 },
  { id: 8, hostname: 'Spare', role: 'sta' }
], [{ id: 3, name: 'Hill', region_id: 4 }], [{ id: 4, name: 'West' }])

test('job targets include stations under their AP and keep unassigned devices searchable', () => {
  const ids = filters => matchingTargets(rows, filters).map(row => row.id)
  assert.deepEqual(ids({ region: '4' }), [2, 6, 5])
  assert.deepEqual(ids({ site: '3', role: 'ap' }), [2, 5])
  assert.deepEqual(ids({ ap: '2' }), [2, 6])
  assert.deepEqual(ids({ role: 'sta', query: ' tower 2 ' }), [6])
  assert.deepEqual(ids({ query: 'STUDIO' }), [6])
  assert.deepEqual(ids({ query: '192.0.2.2' }), [6])
  assert.deepEqual(ids({ site: '0', role: 'sta' }), [8])
})

const fields = { type: 'upgrade', version: '2.7', schedule: 'recurring', time: '2030-06-15T03:00:00Z',
  repeat: '@weekly', fanout: true, force: true }
const now = new Date('2030-06-14T03:00:00Z')
const selected = new Set([2])

test('a scheduled AP upgrade sends the chosen version, repeat, force and station options', () => {
  assert.deepEqual(scheduledJobRequest(fields, selected, now), {
    ids: [2], type: 'upgrade', scheduledAt: '2030-06-15T03:00:00.000Z', repeat: '@weekly',
    params: { firmware_version: '2.7', fanout: true, force: true }
  })
  const single = scheduledJobRequest({ ...fields, schedule: 'later', fanout: false }, selected, now)
  assert.equal(single.repeat, '')
  assert.equal(single.params.fanout, false)
  assert.deepEqual(single.ids, [2])
})

test('switching to an immediate reboot drops hidden upgrade and recurring settings', () => {
  assert.deepEqual(scheduledJobRequest({ ...fields, type: 'reboot', schedule: 'now' }, selected, now), {
    ids: [2], type: 'reboot', params: {}, scheduledAt: now.toISOString(), repeat: ''
  })
})

test('a missing or past date cannot silently run a scheduled job now', () => {
  assert.throws(() => scheduledJobRequest(fields, new Set(), now), /device/)
  assert.throws(() => scheduledJobRequest({ ...fields, version: '' }, selected, now), /firmware/)
  for (const time of ['', 'invalid', now.toISOString(), '2030-06-12T20:30:00Z']) {
    assert.throws(() => scheduledJobRequest({ ...fields, time }, selected, now), /future/)
  }
})
