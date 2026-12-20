const sites = ['Alder Ridge', 'Birch Hill', 'Cedar Flats', 'Dry Creek', 'Elk Bluff',
  'Fern Hollow', 'Granite Pass', 'Heron Lake', 'Juniper Peak', 'Kestrel Point',
  'Larch Valley', 'Maple Bend', 'North Fork', 'Ponderosa', 'Quartz Hill']
const stations = ['Orchard', 'Mill', 'Lodge', 'Garden', 'Quarry', 'Depot', 'Barn',
  'Cabin', 'Vineyard', 'Ranch', 'Farm', 'Trailhead', 'Nursery', 'Landing', 'Lookout']
const models = [
  ['wave', 'Wave AP', 'Wave Nano', 'v4.1.0', 60480, 2160],
  ['airmax', 'Rocket Prism 5AC', 'PowerBeam 5AC 400', 'v8.7.12', 5745, 40],
  ['ltu', 'LTU Rocket', 'LTU Pro', 'v2.4.0', 5660, 50]
]
const ago = seconds => new Date(Date.now() - seconds * 1000).toISOString()
const fleet = {devices: [], cambium: [], telemetryd: []}
// Each group of ten sites has 70 native stations, 10 RNs and 20 SMs.
const subscribers = [10,11,12,10,10,10,8,9,11,9]

function addExternal(row, family, signal, slot) {
  const client = row.role === 'sta'
  row.id *= -1
  if (client) row.parent_id *= -1
  delete row.config
  if (family !== 'epmp') delete row.ssid
  const variation = (Math.abs(row.id)*7 + row.site_id*3) % 11
  if (family === 'tarana') {
    const loss = client ? Math.round(32.45 + 20*Math.log10(3625*row.distance/1000)) + variation : 0
    const carriers = [3625,3665].map((frequency,id) => ({
      id, frequency, width:40,
      ...(client && {rx:signal+id, loss:loss-id, dl_capacity:225000-variation*5000, ul_capacity:52000})
    }))
    Object.assign(row, {
      platform:'tarana', product:client ? 'Tarana RN · 30-0152-001.3.2' : 'Tarana BN · G1',
      collector:'Valley', network_id:'4.7.2', firmware_version:'4.7.2',
      telemetryd:{id:'demo-'+Math.abs(row.id), fresh_rn_count:client ? 0 : row.peer_count},
      tarana_radios:carriers, utilization:(variation+3)/50,
      ...(client && {remote_signal:signal, rf_range:row.distance, path_loss:loss,
        dl_snr:32-variation, ul_snr:31-variation, dl_rate:7210+slot*611, ul_rate:270+slot*96})
    })
    fleet.telemetryd.push(row)
  } else {
    const epmp = family === 'epmp'
    const model = epmp ? (client ? 'Force 300-25' : 'ePMP 3000') : (client ? 'PMP 450b SM' : 'PMP 450m AP')
    Object.assign(row, {
      platform:'cambium', family, product:'Cambium '+model, firmware_version:epmp ? '4.7.1' : '24.1',
      frequency:epmp ? 5745 : 5800, channel_width:epmp ? 40 : 20,
      ...(client && {ap_rx:signal-2, luid:slot+1, session_seconds:row.uptime})
    })
    if (client) delete row.uptime
    if (epmp) {
      const mcs = Math.min(16, Math.round((signal+94)/2))
      delete row.distance
      if (client) Object.assign(row, {sta_rx:signal, dl_snr:signal+94, ul_snr:signal+92,
        dl_mcs:mcs, ul_mcs:mcs-1, dl_link_mbps:15*mcs})
    } else if (client) {
      Object.assign(row, {dl_quality:99-variation, ul_quality:100-variation%6,
        dl_mod:variation>6 ? 6 : 8, ul_mod:6, rx_h:signal-5, rx_v:signal-6,
        beacon:100, lqi:99-variation, reregistrations:variation%3,
        snr_h:signal+87, snr_v:signal+86, dl_limit:100, ul_limit:25})
    } else {
      Object.assign(row, {color_code:variation+1, frame_ms:5, dl_ratio:75,
        sync_status:'Receiving Sync (100.0% Sync pulses received)'})
    }
    fleet.cambium.push(row)
  }
  row.model = row.product
  row.firmware = row.firmware_version
}

let index = 0
for (let i = 0; i < 1000; i++) {
  const suffix = String(Math.floor(i / sites.length)+1).padStart(2,"0")
  const site = sites[i % sites.length] + " " + suffix
  const [platform, ap, sta, firmware, frequency, width] = models[(i + Math.floor(i/3)) % models.length]
  const count = subscribers[i%10]
  const parent = index + 1
  for (let j = 0; j <= count; j++) {
    const n = ++index
    const wave = platform === 'wave'
    const online = !j || n % 137 !== 0 || [4,5].includes(i%10)
    const signal = -46 - Math.floor(30 * Math.sin(n*13.11)**4)
    const distance = j ? 450 + n * 731 % (wave ? 1900 : 2650) : 0
    const angle = j * 2.4 + i
    const product = j ? sta : ap
    const ssid = site.replaceAll(' ', '')
    const row = {
      id: n, parent_id: j ? parent : null,
      role: j ? 'sta' : 'ap', hostname: j ? site.split(' ')[0] + ' ' + stations[j-1] + " " + suffix : site,
      site_name: site, site_id: i+1, product, model: product, firmware, platform, ssid,
      ip_address: "10." + Math.floor(i/250) + "." + (i%250+1) + "." + (j+1),
      mac: "02:00:00:00:" + Math.floor(n/256).toString(16).padStart(2,"0") + ":" + (n%256).toString(16).padStart(2,"0"),
      online, status: online ? 'online' : 'offline', last_seen: ago(online ? n%25 : 7200),
      distance, uptime: 98765 + (n%460)*7123, peer_count: j ? 1 : count,
      gps_lat: 47.3 + (12-Math.floor(i/40))*.062 + Math.sin(i*4)*.011 + distance*Math.sin(angle)/111000,
      gps_lon: -120.4 + (i%40-20)*.098 + Math.cos(i*4)*.013 + distance*Math.cos(angle)/75400,
      config: {mode:j?'sta':'ap', net_mode:'ptmp', frame_mode:'fixed', frame_len:5, dl_ratio:75, gps_sync:true, ssid}
    }
    const family = {3:'tarana',4:'pmp',5:'epmp'}[i%10]
    if (family) {
      addExternal(row, family, signal, j)
      continue
    }
    const radio = {frequency, channel_width:width, tx_power:18, antenna:{gain:j?25:19}}
    const mbps = (wave ? 740 : 110) + n*37 % (wave ? 550 : 140)
    if (j) Object.assign(radio, {
      signal:signal-2, signal_combined:signal-2, remote_signal:signal, remote_signal_combined:signal,
      signal_per_chain:[signal-4,signal-6], remote_signal_per_chain:[signal-3,signal-4],
      remote_antenna_gain:19, noise_floor:-93, remote_noise_floor:-92,
      capacity:{combined:mbps*1e6, dl:mbps*7e5, ul:mbps*3e5},
      ...(wave ? {remote_ideal_signal:signal+1+n%6} : {})
    })
    row[wave?'radio_60ghz':platform==='ltu'?'radio_ltu':'radio_5ghz'] = radio
    fleet.devices.push(row)
  }
}

export function mock(url) {
  const path = url.pathname.slice('/api/wavecontrol/'.length)
  if (path === 'me') return {id:1, username:'operator', roles:['administrator']}
  if (path === "alerts/summary") return {open:0}
  if (path === "quality/thresholds") return {}
  if (path === 'reports') return Array.from({length:22}, (_, i) => ({
    id:142-i, type:['health','inventory','performance','chain','rx_mismatch'][i%5],
    created_by_username:'operator', device_count:fleet.devices.length, created_at:ago(3600+i*21600)
  }))
  if (path.startsWith('devices/')) return fleet.devices.find(d => d.id === Number(path.split('/')[1])) || {}
  if (Object.hasOwn(fleet,path)) {
    const ids = url.searchParams.get('ids')?.split(',').map(Number)
    const devices = fleet[path].filter(d => !ids || ids.includes(d.id))
    return path === 'devices' ? devices : {enabled:true, revision:1, streams:100, updated:ago(4), devices}
  }
  return []
}
