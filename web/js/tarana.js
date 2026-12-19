// Read-only views. The only upstream identifier used in a WaveControl URL
// is the local, negative numeric ID returned by the snapshot.
import {rateTable,html,fmt,section,lossText,lossMeter,lossSection} from './radio-display.js?v=7'
import {linkBudget,carrierBudget} from './path-loss.js?v=5'

const worstFirst = (a,b) => (linkBudget(b)?.excess ?? -Infinity) - (linkBudget(a)?.excess ?? -Infinity)
const utilization = v => Number.isFinite(v) ? fmt(v*100,'%') : '—'
const mbps = v => Number.isFinite(v) ? v/1000 : undefined

function taranaRates(d) {
  const radios = d.tarana_radios || []
  // A partial sum would make a missing carrier look like a capacity drop.
  const total = key => radios.length && radios.every(r=>Number.isFinite(r[key]))
    ? mbps(radios.reduce((sum,r)=>sum+r[key],0)) : undefined
  return rateTable([
    ['Traffic',mbps(d.dl_rate),mbps(d.ul_rate)],
    ['Potential capacity',total('dl_capacity'),total('ul_capacity')]
  ])
}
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
      return (a.collector || '').localeCompare(b.collector || '') || group(a).localeCompare(group(b)) || a.role.localeCompare(b.role) || worstFirst(a,b) || a.hostname.localeCompare(b.hostname)
    })
}

export function taranaTable(rows, query, interactive = true) {
  const selected = taranaRows(rows, query)
  if (!selected.length) return '<div class="empty-state">No matching Tarana nodes.</div>'
  const names = new Map(rows.map(d => [d.id, d.hostname]))
  const columns = ['Node', 'Collector', 'Status', 'Parent / fresh RNs', 'Excess loss', 'Path loss', 'DL SNR', 'UL SNR', 'Weakest RN RX', 'RF range', 'MHz / width']
  return `<table class="admin-table tarana-table"><thead><tr>${columns.map(c=>`<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${selected.map(d => {
      const values = [
        `<span>${kind(d)} · ${interactive ? link(d) : html(d.hostname)}</span>`,
        html(d.collector),
        `<span title="${html(d.status_reason)}"><span class="status-dot ${html(d.status)}"></span> ${html(d.status)}</span>`,
        d.role === 'ap' ? (d.collector_error ? '—' : d.telemetryd.fresh_rn_count) : html(names.get(d.parent_id) || 'Unassigned'),
        lossText(linkBudget(d)), fmt(d.path_loss,' dB'), fmt(d.dl_snr,' dB'), fmt(d.ul_snr,' dB'), fmt(d.remote_signal,' dBm'),
        fmt(d.rf_range/1000,' km'), (d.tarana_radios || []).map(r=>fmt(r.frequency)+' / '+fmt(r.width)).join(', ') || '—'
      ]
      return `<tr class="tarana-${d.role}">${values.map((v,i)=>`<td data-label="${columns[i]}">${v}</td>`).join('')}</tr>`
    }).join('')}</tbody></table>`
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
    ${parent ? `<p>Parent BN · ${link(parent)}</p>` : ''}
    ${taranaRates(d)}
    ${lossSection(linkBudget(d),true)}
    ${section('Downlink · RN RX', [['Weakest carrier',fmt(d.remote_signal,' dBm')],['SNR',fmt(d.dl_snr,' dB')]])}
    ${section('Uplink · BN RX', [['SNR',fmt(d.ul_snr,' dB')]])}
    ${section('Link',[['Distance',fmt(d.rf_range/1000,' km')],['Reported loss',fmt(d.path_loss,' dB')],['Utilization',utilization(d.utilization)]])}
    ${(d.tarana_radios||[]).map(r=>{
      const b = carrierBudget(r,d)
      return section(`Carrier ${r.id}`,[['Frequency',fmt(r.frequency,' MHz')],['Channel width',fmt(r.width,' MHz')],
        ['RX average',fmt(r.rx,' dBm')],['Reported path loss',fmt(b.loss,' dB')],['Modeled FSPL',fmt(b.expected,' dB')],
        ['Potential capacity DL',fmt(mbps(r.dl_capacity),' Mbps')],['Potential capacity UL',fmt(mbps(r.ul_capacity),' Mbps')]],b.loss ? lossMeter(b) : '')
    }).join('')}
    ${children.length ? `<section><h4>Remote nodes · ${children.length}</h4>${children.sort(worstFirst).map(c=>`<div class="radio-child">${link(c)} ${c.online ? lossMeter(linkBudget(c)) : html(c.status)}</div>`).join('')}</section>` : ''}
    ${section('Tarana diagnostics', [['Latency (raw)',fmt(d.latency)],['DL PER (raw)',d.dl_per],['UL PER (raw)',d.ul_per],
      ...(d.tarana_radios||[]).flatMap(r=>[[`Carrier ${r.id} max INR`,fmt(r.inr,' dB')],[`Carrier ${r.id} use`,utilization(r.utilization)]])])}
    ${section('Timing and ports',[['GPS satellites',d.gps_satellites],['GPS lock code',d.gps_lock],['Clock status',d.clock_status],...Object.entries(d.port_speeds||{})])}
    ${n.status === 'conflict' ? section('Parent claims',(n.parent_candidates||[]).map(c=>[c.bn_id,date(c.last_seen_at)])) : ''}
    ${d.role==='ap' && !d.collector_error ? section('Connections',[['Streams',n.active_streams],['Reported RNs',n.reported_active_connections],
      ['Fresh RNs',n.fresh_rn_count],['Count difference',n.connection_count_delta]]) : ''}
    ${section('System',[['Temperature',fmt(d.temperature,' °C')],['CPU peak core',fmt(d.cpu,' %')],['Memory used',fmt(d.ram,' %')],['Uptime',fmt(d.uptime,' s')]])}
    ${section('Installation',[['Latitude',d.gps_lat],['Longitude',d.gps_lon],['Height AGL',d.height_agl],['Azimuth',fmt(d.azimuth,'°')],['Tilt',fmt(d.tilt,'°')]])}
    ${section('telemetryd', [['Status', d.status], ['Reason', d.status_reason], ['Collector', d.collector], ['Source status', d.collector_error || n.status],
      ['Last seen', date(d.last_seen)], ['First seen', date(n.first_seen_at)], ['Source time', date(n.last_source_timestamp)],
      ['Clock',n.timestamp_quality], ['Node ID',n.id], ['Identity',n.identity_quality], ['Serial',d.serial],['Part number',d.part_number],
      ['MAC',d.mac], ['Backhaul IP',d.ip_address], ['Firmware',d.firmware_version], ['Network',d.network_id], ['SLA',d.sla]])}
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
