import {html as escape,fmt as number,section,meter,lossSection} from './radio-display.js?v=1'
import {linkBudget,freeSpace} from './path-loss.js?v=1'
const pct = v => number(v,'%')
const power = v => number(v,' dBm')
const link = d => `<button type="button" class="detail-link-button tarana-link" data-pmp-id="${d.id}">${escape(d.hostname)}</button>`
const distance = d => number(d.distance / 1000,' km')
const status = d => `<span class="status-dot ${escape(d.status)}"></span> ${escape(d.status_reason || d.status)}`

export function pmpTargets(input) {
  return [...new Set(input.split(/[\n,]/).map(ip=>ip.trim()).filter(Boolean))]
}

export function pmpTable(devices,filter='') {
  const match = d => [d.hostname,d.ip_address,d.mac,d.firmware_version,d.product,d.frequency,d.channel_width].some(v=>String(v||'').toLowerCase().includes(filter))
  const groups = new Map(devices.filter(d=>d.role==='ap').map(d=>[d.id,[]]))
  for (const d of devices) groups.get(d.parent_id)?.push(d)
  const columns = ['Radio','Session','DL quality','UL quality','DL mod','UL mod','AP RX','Distance']
  const rows = []
  for (const ap of devices.filter(d=>d.role==='ap').sort((a,b)=>a.hostname.localeCompare(b.hostname))) {
    const all = groups.get(ap.id)
    const selected = match(ap) ? all : all.filter(match)
    if (!match(ap) && !selected.length) continue
    rows.push(`<tr class="tarana-ap"><td colspan="8">${link(ap)} · ${escape(ap.ip_address)} · ${number(ap.frequency,' MHz')} / ${number(ap.channel_width,' MHz')} · ${status(ap)} · ${all.filter(d=>d.status==='online').length}/${all.length} in session</td></tr>`)
    selected.sort((a,b)=>(a.dl_quality??101)-(b.dl_quality??101)||a.hostname.localeCompare(b.hostname))
    for (const d of selected) {
      const values = [link(d),status(d),meter(d.dl_quality),meter(d.ul_quality),number(d.dl_mod,'×'),number(d.ul_mod,'×'),power(d.ap_rx),distance(d)]
      rows.push(`<tr>${values.map((v,i)=>`<td data-label="${columns[i]}">${v}</td>`).join('')}</tr>`)
    }
  }
  return rows.length ? `<table class="admin-table tarana-table"><thead><tr>${columns.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p>No matching Cambium radios.</p>'
}

export function pmpDetails(d,devices,edit,allowUncertain = false) {
  const parent = devices.find(p=>p.id===d.parent_id)
  const children = devices.filter(p=>p.parent_id===d.id)
  const budget = linkBudget(d,parent,allowUncertain)
  const direction = (title,quality,mod,limit,extra) => section(title,[
    ...extra,['Quality',pct(quality)],['Modulation',number(mod,'×')],['Session limit',number(limit,' Mbps')]
  ],Number.isFinite(quality) ? meter(quality,'quality',true) : '')
  return `<div class="detail-header"><div class="detail-title"><h3>${escape(d.hostname)}</h3></div>
    <button type="button" class="panel-close" aria-label="Close details">×</button></div>
    <div class="detail-body tarana-details"><strong>${escape(d.product)}</strong><p>${status(d)}</p>
    ${parent ? `<p>Access point · ${link(parent)}</p>` : ''}
    ${direction('Downlink · SM RX',d.dl_quality,d.dl_mod,d.dl_limit,[['Frame use · 1 min',pct(d.dl_util)]])}
    ${direction('Uplink · AP RX',d.ul_quality,d.ul_mod,d.ul_limit,[
      ['Signal',power(d.ap_rx)],['Horizontal',power(d.rx_h)],['Vertical',power(d.rx_v)],
      ['SNR horizontal',number(d.snr_h,' dB')],['SNR vertical',number(d.snr_v,' dB')],['Frame use · 1 min',pct(d.ul_util)]])}
    ${section('Radio',[['Frequency',number(d.frequency,' MHz')],['Channel width',number(d.channel_width,' MHz')],
      ['Distance',distance(d)],['Free space',budget ? null : number(freeSpace(d.frequency,d.distance),' dB')],['EIRP',power(d.eirp)]])}
    ${lossSection(budget)}
    ${children.length ? `<h4>Subscribers · ${children.length}</h4>${children.sort((a,b)=>(a.dl_quality??101)-(b.dl_quality??101)).map(c=>`<div class="radio-child">${link(c)} ${c.dl_quality != null ? meter(c.dl_quality) : status(c)}</div>`).join('')}` : ''}
    ${section('Cambium diagnostics',[['Link quality',pct(d.lqi)],['Beacons',pct(d.beacon)],['Session ID',d.luid],
      ['Session time',number(d.session_seconds/3600,' h')],['Re-registrations',d.reregistrations],['SAS EIRP',power(d.sas_eirp)],
      ['Color code',d.color_code],['Frame',number(d.frame_ms,' ms')],['Downlink ratio',pct(d.dl_ratio)],
      ['Sync',d.sync_status],['Source',d.sync_source],['GPS satellites',d.gps_satellites]])}
    ${section('System',[['Temperature',number(d.temperature,' °C')],['CPU',pct(d.cpu)],['Uptime',number(d.uptime/3600,' h')],
      ['IP address',d.ip_address],['MAC',d.mac],['Software',d.firmware_version],['Last seen',d.last_seen && new Date(d.last_seen).toLocaleString()]])}
    ${d.role==='ap' && edit ? `<button type="button" class="btn btn-secondary" data-pmp-edit="${d.id}">Edit AP</button>
      <button type="button" class="btn btn-secondary" data-pmp-remove="${d.id}">Remove AP</button>` : ''}
    </div>`
}
