const addressOrder = new Intl.Collator(undefined, { numeric: true })
export const deviceIP = device => device.ip_address || device.ip || ''
const deviceMAC = device => (device.mac || '').toLowerCase()
const isStation = device => device?.role?.toLowerCase() === 'sta'

function groupBy(rows, keyOf) {
  const groups = new Map()
  for (const row of rows) {
    const key = keyOf(row)
    if (!key) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  return groups
}

function distinct(rows, field) {
  return [...new Set(rows.map(field).filter(Boolean))]
}

// Search whole groups. Hiding the other end of a conflict would make it
// disappear just when the operator looks up one of the affected radios.
export function computeMismatches(devices, filterText = '') {
  const rows = Array.isArray(devices) ? devices.filter(Boolean) : []
  const query = filterText.trim().toLowerCase()
  const matches = d => !query || [d.hostname, d.name, deviceIP(d), d.mac, d.ssid]
    .some(value => value?.toLowerCase().includes(query))

  function duplicates(keyOf) {
    return [...groupBy(rows, keyOf)]
      .filter(([, members]) => members.length > 1 && members.some(matches))
      .sort(([a, left], [b, right]) => right.length - left.length || addressOrder.compare(a, b))
  }

  const duplicateMacGroups = duplicates(deviceMAC)
    .map(([mac, devices]) => ({ mac, devices, ips: distinct(devices, deviceIP) }))
  const duplicateIPGroups = duplicates(deviceIP)
    .map(([ip, devices]) => ({ ip, devices, macs: distinct(devices, deviceMAC), ssids: distinct(devices, d => d.ssid) }))
    .filter(group => group.macs.length > 1)

  const byId = new Map(rows.map(d => [d.id, d]))
  const staParentLoops = []
  for (const sta of rows) {
    if (!sta.parent_id || !isStation(sta)) continue
    const parent = byId.get(sta.parent_id)
    if (isStation(parent) && (matches(sta) || matches(parent))) staParentLoops.push({ sta, parent })
  }
  return { duplicateMacGroups, duplicateIPGroups, staParentLoops }
}
