const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const number = (v,unit='') => Number.isFinite(v) ? Number(v.toFixed(2)) + unit : '—'
const pct = v => number(v,'%')
const power = v => number(v,' dBm')
const link = d => `<button type="button" class="detail-link-button tarana-link" data-pmp-id="${d.id}">${escape(d.hostname)}</button>`
const distance = d => number(d.distance / 1000,' km')
const status = d => `<span class="status-dot ${escape(d.status)}"></span> ${escape(d.status_reason || d.status)}`

export function pmpTargets(input) {
  return [...new Set(input.split(/[\n,]/).map(ip=>ip.trim()).filter(Boolean))]
}

export function pmpTable(devices,filter='') {
  const match = d => [d.hostname,d.ip_address,d.mac,d.firmware_version,d.frequency].some(v=>String(v||'').toLowerCase().includes(filter))
  const groups = new Map(devices.filter(d=>d.role==='ap').map(d=>[d.id,[]]))
  for (const d of devices) groups.get(d.parent_id)?.push(d)
  const columns = ['Radio','Session','DL quality','UL quality','DL mod','UL mod','AP RX','Distance']
  const rows = []
  for (const ap of devices.filter(d=>d.role==='ap').sort((a,b)=>a.hostname.localeCompare(b.hostname))) {
    const all = groups.get(ap.id)
    const selected = match(ap) ? all : all.filter(match)
    if (!match(ap) && !selected.length) continue
    rows.push(`<tr class="tarana-ap"><td colspan="8">${link(ap)} · ${escape(ap.ip_address)} · ${number(ap.frequency,' MHz')} · ${status(ap)} · ${all.filter(d=>d.status==='online').length}/${all.length} in session</td></tr>`)
    selected.sort((a,b)=>(a.dl_quality??101)-(b.dl_quality??101)||a.hostname.localeCompare(b.hostname))
    for (const d of selected) {
      const values = [link(d),status(d),pct(d.dl_quality),pct(d.ul_quality),number(d.dl_mod,'×'),number(d.ul_mod,'×'),power(d.ap_rx),distance(d)]
      rows.push(`<tr>${values.map((v,i)=>`<td data-label="${columns[i]}">${v}</td>`).join('')}</tr>`)
    }
  }
  return rows.length ? `<table class="admin-table tarana-table"><thead><tr>${columns.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p>No matching Cambium radios.</p>'
}

export function pmpDetails(d,devices,edit) {
  const parent = devices.find(p=>p.id===d.parent_id)
  const children = devices.filter(p=>p.parent_id===d.id)
  const fields = [
    ['IP address',d.ip_address],['MAC',d.mac],['Software',d.firmware_version],
    ['Frequency',number(d.frequency,' MHz')],['Last seen',d.last_seen && new Date(d.last_seen).toLocaleString()],
    ['Session ID',d.luid],['Session time',number(d.session_seconds/3600,' h')],['Re-registrations',d.reregistrations],
    ['DL quality',pct(d.dl_quality)],['UL quality',pct(d.ul_quality)],['Link quality',pct(d.lqi)],['Beacons',pct(d.beacon)],
    ['DL modulation',number(d.dl_mod,'×')],['UL modulation',number(d.ul_mod,'×')],
    ['DL session rate',number(d.dl_limit,' Mbps')],['UL session rate',number(d.ul_limit,' Mbps')],
    ['AP RX',power(d.ap_rx)],['AP RX horizontal',power(d.rx_h)],['AP RX vertical',power(d.rx_v)],
    ['AP SNR horizontal',number(d.snr_h,' dB')],['AP SNR vertical',number(d.snr_v,' dB')],['Est. distance',distance(d)]
  ]
  return `<div class="detail-header"><div class="detail-title"><h3>${escape(d.hostname)}</h3></div>
    <button type="button" class="panel-close" aria-label="Close details">×</button></div>
    <div class="detail-body tarana-details"><strong>${escape(d.product)}</strong><p>${status(d)}</p>
    ${parent ? `<p>Access point · ${link(parent)}</p>` : ''}
    <dl>${fields.filter(([,v])=>v!==''&&v!=null&&v!=='—').map(([k,v])=>`<dt>${k}</dt><dd>${escape(v)}</dd>`).join('')}</dl>
    ${d.role==='ap' && edit ? `<button type="button" class="btn btn-secondary" data-pmp-edit="${d.id}">Edit AP</button>
      <button type="button" class="btn btn-secondary" data-pmp-remove="${d.id}">Remove AP</button>` : ''}
    ${children.length ? `<h4>Subscribers · ${children.length}</h4>${children.map(c=>`<p>${link(c)} · ${status(c)}</p>`).join('')}` : ''}
    </div>`
}
