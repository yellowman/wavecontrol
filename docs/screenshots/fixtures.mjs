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
let index = 0
for (let i = 0; i < 1000; i++) {
  const suffix = String(Math.floor(i / sites.length)+1).padStart(2,"0")
  const site = sites[i % sites.length] + " " + suffix
  const [platform, ap, sta, firmware, frequency, width] = models[(i + Math.floor(i/3)) % models.length]
  const count = 8 + (i+2) % 5
  const parent = index + 1
  for (let j = 0; j <= count; j++) {
    const n = ++index
    const wave = platform === 'wave'
    const online = !j || n % 137 !== 0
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
    return path === 'devices' ? devices : {enabled:true, revision:1, devices}
  }
  return []
}
