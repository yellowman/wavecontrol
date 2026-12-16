// Prepare the searchable inventory only when opening New job. Each row is a
// real target, so a site or an AP filter cannot silently add device IDs.
export function schedulerTargets(devices, sites, regions) {
  const index = rows => new Map(rows.map(row => [Number(row.id), row]))
  const byId = index(devices)
  const bySite = index(sites)
  const byRegion = index(regions)
  const nameOf = device => device.hostname || device.ip_address || device.mac || `Device #${device.id}`
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return Array.from(byId, ([id, device]) => {
    const parentId = Number(device.parent_id) || 0
    const parent = byId.get(parentId)
    const siteId = Number(device.site_id || parent?.site_id) || 0
    const site = bySite.get(siteId)
    const regionId = Number(site?.region_id) || 0
    const siteName = site?.name || device.site_name || parent?.site_name || 'Unassigned'
    const parentName = parent ? nameOf(parent) : ''
    const name = nameOf(device)
    const role = parentId || device.role === 'sta' ? 'sta' : 'ap'
    const search = [name, device.ip_address, device.mac, device.product, parentName,
      siteName, byRegion.get(regionId)?.name].join(' ').toLowerCase()
    return { id, name, address: device.ip_address || device.mac, parentId, parentName, role, siteId, siteName, regionId, search }
  }).filter(row => Number.isSafeInteger(row.id) && row.id > 0)
    .sort((a, b) => order.compare(a.siteName, b.siteName) ||
      order.compare(a.parentName || a.name, b.parentName || b.name) ||
      a.parentId - b.parentId || order.compare(a.name, b.name) || a.id - b.id)
}

export function matchingTargets(rows, { query = '', role, region, site, ap }) {
  const term = query.trim().toLowerCase()
  return rows.filter(row =>
    (!role || row.role === role) &&
    (!region || row.regionId === Number(region)) &&
    (!site || row.siteId === Number(site)) &&
    (!ap || (row.parentId || row.id) === Number(ap)) &&
    (!term || row.search.includes(term)))
}

export function scheduledJobRequest(fields, selection, now = new Date()) {
  const ids = [...selection]
  if (!ids.length) throw new Error('Select at least one device.')
  const { type, version, schedule, time, repeat, fanout, force } = fields
  if (type === 'upgrade' && !version) throw new Error('Choose a firmware version.')
  const date = schedule === 'now' ? now : new Date(time)
  if (!Number.isFinite(date.getTime()) || (schedule !== 'now' && date <= now)) {
    throw new Error('Choose a future date and time.')
  }
  const params = type === 'upgrade' ? { firmware_version: version, fanout, force } : {}
  return { ids, type, params, scheduledAt: date.toISOString(), repeat: schedule === 'recurring' ? repeat : '' }
}
