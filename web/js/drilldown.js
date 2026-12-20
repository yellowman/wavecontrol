import {channels} from './radios.js?v=1'

export function channelColumns(d) {
  const [primary,...others] = channels(d)
  const width = r => r?.channel_width || r?.width || undefined
  return {
    freq: primary?.frequency,
    ch_width: width(primary) ?? (d.channel_width || undefined),
    freq2: others.map(r=>r.frequency+'/'+(width(r) ?? '—')).join(', ')
  }
}

export const views = {default:'All APs', external:'Tarana + Cambium', tarana:'Tarana', cambium:'Cambium', native:'Ubiquiti'}

export function drilldownDevices(state, view, hosts = []) {
  if (!Object.hasOwn(views,view)) {
    const ids = new Set(hosts.map(h=>Number(h.device_id)).filter(Boolean))
    const names = new Set(hosts.filter(h=>!h.device_id && h.host).map(h=>h.host.toLowerCase()))
    return state.browseDevices.filter(d=>ids.has(d.id) || names.has(d.ip_address?.toLowerCase()) || names.has(d.hostname?.toLowerCase()))
  }
  const native = state.devices.filter(d=>!d.parent_id)
  const tarana = state.telemetry.devices.filter(d=>d.role==='ap')
  const cambium = state.pmp.devices.filter(d=>d.role==='ap')
  if (view==='external') return tarana.concat(cambium)
  if (view==='default') return native.concat(tarana,cambium)
  return {native,tarana,cambium}[view]
}

export function externalData(d, active) {
  const carriers = d.tarana_radios || []
  const users = d.telemetryd ? d.telemetryd.fresh_rn_count : active
  const features = []
  const ssid = d.color_code != null ? 'CC '+d.color_code : d.ssid ?? d.network_id ?? ''
  if (d.eirp != null) features.push(d.eirp+' dBm')
  if (d.utilization != null) features.push(Math.round(100*d.utilization)+'% use')
  if (carriers.length) features.push(carriers.length+' carriers')
  return {
    host:d.ip_address, radio_name:d.hostname, radio_type:d.product || d.model,
    ssid, user_count:d.role==='ap' && d.status==='online' ? users : null,
    ...channelColumns(d), mode:d.telemetryd ? (d.role==='ap'?'BN':'RN') : (d.role==='ap'?'AP':'SM'),
    frame:d.frame_ms && d.dl_ratio ? d.frame_ms+'/'+d.dl_ratio : '',
    sync:/^receiving sync\b/i.test(d.sync_status?.trim() || ''), features,
    firmware:d.firmware_version
  }
}
