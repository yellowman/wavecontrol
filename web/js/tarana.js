// Read-only views. The only upstream identifier used in a WaveControl URL
// is the local, negative numeric ID returned by the snapshot.
const html = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const fmt = (x, unit = '') => Number.isFinite(x) ? Number(x.toFixed(2)) + unit : '—'
const date = value => value && !value.startsWith('0001') ? new Date(value).toLocaleString() : '—'
const kind = d => d.role === 'ap' ? 'BN' : 'RN'
const channels = d => (d.tarana_radios || []).filter(r => r.frequency).map(r => fmt(r.frequency)).join(', ')
const link = d => `<button type="button" class="detail-link-button tarana-link" data-tarana-id="${d.id}">${html(d.hostname)}</button>`

export function taranaMatches(d, text) {
  const q = text.trim().toLowerCase()
  return !q || [d.collector, d.hostname, d.mac, d.ip_address, d.telemetryd?.id, d.telemetryd?.parent_bn_id,
    d.serial, d.product, d.network_id, d.sla, d.firmware_version, channels(d)]
    .some(v => v && String(v).toLowerCase().includes(q))
}

export function taranaSummary(feed) {
  const rows = feed.devices || []
  const bn = rows.filter(d => d.role === 'ap').length
  const online = rows.filter(d => d.online).length
  return `<div class="interference-summary"><strong>${bn} BN · ${rows.length - bn} RN</strong>
    <span>${online} online · ${rows.filter(d => d.status === 'offline').length} offline · ${rows.filter(d => d.status === 'unknown').length} unknown</span>
    <span>${feed.streams} streams</span>
    ${feed.problem ? `<strong class="text-warning">${html(feed.problem)}</strong>` : ''}
    <span>Last snapshot · ${date(feed.updated)}</span></div>`
}

export function taranaRows(rows, query = '') {
  const byID = new Map(rows.map(d => [d.id, d]))
  return rows.filter(d => taranaMatches(d, query) ||
    (d.parent_id && byID.has(d.parent_id) && taranaMatches(byID.get(d.parent_id), query)))
    .sort((a,b) => {
      const group = d => (byID.get(d.parent_id) || d).hostname
      return (a.collector || '').localeCompare(b.collector || '') || group(a).localeCompare(group(b)) || a.role.localeCompare(b.role) || a.hostname.localeCompare(b.hostname)
    })
}

export function taranaTable(rows, query, interactive = true) {
  const selected = taranaRows(rows, query)
  if (!selected.length) return '<div class="empty-state">No matching Tarana nodes.</div>'
  const names = new Map(rows.map(d => [d.id, d.hostname]))
  const columns = ['Node', 'Collector', 'Status', 'Parent / fresh RNs', 'DL SNR', 'UL SNR', 'Weakest RN RX', 'Path loss', 'RF range', 'MHz']
  return `<table class="admin-table tarana-table"><thead><tr>${columns.map(c=>`<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${selected.map(d => {
      const values = [
        `<span>${kind(d)} · ${interactive ? link(d) : html(d.hostname)}</span>`,
        html(d.collector),
        `<span title="${html(d.status_reason)}"><span class="status-dot ${html(d.status)}"></span> ${html(d.status)}</span>`,
        d.role === 'ap' ? (d.collector_error ? '—' : d.telemetryd.fresh_rn_count) : html(names.get(d.parent_id) || 'Unassigned'),
        fmt(d.dl_snr,' dB'), fmt(d.ul_snr,' dB'), fmt(d.remote_signal,' dBm'), fmt(d.path_loss,' dB'),
        fmt(d.rf_range), channels(d) || '—'
      ]
      return `<tr class="tarana-${d.role}">${values.map((v,i)=>`<td data-label="${columns[i]}">${v}</td>`).join('')}</tr>`
    }).join('')}</tbody></table>`
}

function section(title, pairs) {
  const fields = pairs.filter(([,v]) => v != null && v !== '' && v !== '—')
  if (!fields.length) return ''
  return `<section><h4>${html(title)}</h4><dl>${fields.map(([name,value])=>
    `<dt>${html(name)}</dt><dd>${html(value)}</dd>`).join('')}</dl></section>`
}

export function taranaDetails(d, feed) {
  const n = d.telemetryd
  const children = (feed.devices || []).filter(row => row.parent_id === d.id)
  const parent = (feed.devices || []).find(row => row.id === d.parent_id)
  return `<div class="detail-header">
    <div class="detail-title"><span class="status-dot ${html(d.status)}"></span><h3>${html(d.hostname)}</h3></div>
    <button type="button" class="panel-close" aria-label="Close details">×</button></div>
    <div class="detail-body tarana-details">
    <strong>${html(d.product)} · Read only</strong>
    ${section('telemetryd', [['Status', d.status], ['Reason', d.status_reason], ['Collector', d.collector], ['Source status', d.collector_error || n.status],
      ['Last seen', date(d.last_seen)], ['First seen', date(n.first_seen_at)], ['Source time', date(n.last_source_timestamp)],
      ['Clock',n.timestamp_quality], ['Node ID',n.id], ['Identity',n.identity_quality], ['Serial',d.serial],
      ['MAC',d.mac], ['Backhaul IP',d.ip_address], ['Firmware',d.firmware_version], ['Network',d.network_id], ['SLA',d.sla]])}
    ${parent ? `<p>Parent BN · ${link(parent)}</p>` : ''}
    ${n.status === 'conflict' ? section('Parent claims',(n.parent_candidates||[]).map(c=>[c.bn_id,date(c.last_seen_at)])) : ''}
    ${d.role==='ap' && !d.collector_error ? section('Connections',[['Streams',n.active_streams],['Reported RNs',n.reported_active_connections],
      ['Fresh RNs',n.fresh_rn_count],['Count difference',n.connection_count_delta]]) : ''}
    ${section('Link', [['Downlink SNR',fmt(d.dl_snr,' dB')],['Uplink SNR',fmt(d.ul_snr,' dB')],['Path loss',fmt(d.path_loss,' dB')],
      ['RF range',fmt(d.rf_range)],['Latency',fmt(d.latency)],['Downlink rate',fmt(d.dl_rate)],['Uplink rate',fmt(d.ul_rate)]])}
    ${(d.tarana_radios||[]).map(r=>section(`Carrier ${r.id}`,[['Frequency',fmt(r.frequency,' MHz')],['Channel width',fmt(r.width,' MHz')],
      ['RX average',fmt(r.rx,' dBm')],['DL potential',fmt(r.dl_capacity)],['UL potential',fmt(r.ul_capacity)],
      ['Max INR',fmt(r.inr,' dB')],['Path loss',fmt(r.loss,' dB')]])).join('')}
    ${section('System',[['Temperature',fmt(d.temperature,' °C')],['CPU peak core',fmt(d.cpu,' %')],['Memory used',fmt(d.ram,' %')],['Uptime',fmt(d.uptime,' s')]])}
    ${section('Installation',[['Latitude',d.gps_lat],['Longitude',d.gps_lon],['Height AGL',d.height_agl],['Azimuth',fmt(d.azimuth,'°')],['Tilt',fmt(d.tilt,'°')]])}
    ${children.length ? `<section><h4>Remote nodes · ${children.length}</h4>${children.map(c=>`<p>${link(c)} · ${html(c.status)}</p>`).join('')}</section>` : ''}
    ${d.online ? '<details class="tarana-metrics"><summary>All current measurements</summary><div></div></details>' : ''}
    </div>`
}

export function measurementList(samples) {
  const groups = new Map()
  for (const m of samples || []) {
    const category = m.path.split('/')[1]
    const title = category + (m.key ? ' · '+m.key : '')
    if (!groups.has(title)) groups.set(title,[])
    groups.get(title).push(m)
  }
  return '<p>Values use collector units. Hover a field for its path, receipt time and clock status.</p>' +
    Array.from(groups, ([title,items]) => `<section><h4>${html(title)}</h4><dl>${items.map(m=>
      `<dt title="${html(m.path)} · ${date(m.received)} · ${html(m.clock)}">${html(m.path.split('/state/').pop().replaceAll('-',' '))}</dt><dd>${html(m.value)}</dd>`
    ).join('')}</dl></section>`).join('')
}

// The virtual table and sort cache retain row references. A snapshot replaces
// all fields, including the absence of readings that have since expired.
export function refreshTaranaRows(previous, incoming) {
  const rows = new Map(previous.map(row => [row.id, row]))
  return incoming.map(next => {
    const row = rows.get(next.id)
    if (!row) return next
    for (const key of Object.keys(row)) {
      if (!Object.hasOwn(next, key)) delete row[key]
    }
    return Object.assign(row, next)
  })
}
