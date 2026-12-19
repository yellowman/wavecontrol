export const html = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
export const fmt = (x, unit = '') => Number.isFinite(x) ? Number(x.toFixed(2)) + unit : '—'

export function meter(value, kind = 'quality', compact = false) {
  if (!Number.isFinite(value)) return '—'
  const loss = kind === 'loss'
  const count = loss ? 1 + [3,6,10,15].filter(limit => value <= limit).length
    : Math.max(0, Math.min(5, Math.ceil(value / 20)))
  const label = (loss && value > 0 ? '+' : '') + fmt(value, loss ? ' dB' : '%')
  const hint = loss ? 'Excess loss versus expected · lower is better · 5/4/3/2 bars through 3/6/10/15 dB, 1 above'
    : 'Quality · one bar per 20%'
  return `<span class="radio-reading" title="${hint} · ${label}"><span class="signal-bars radio-meter" aria-hidden="true">${
    Array.from({length:5}, (_,i) => `<span class="signal-bar${i<count?' active':''}"></span>`).join('')
  }</span>${compact ? '' : label}</span>`
}

export function lossText(b, compact = false) {
  if (b?.excess == null) return '—'
  const tip = b.expectedRX != null ? b.source : [b.source,fmt(b.frequency,' MHz'),'Path loss '+fmt(b.loss,' dB'),'Modeled FSPL '+fmt(b.expected,' dB')].join(' · ')
  const value = b.excess.toFixed(1).replace(/^-0\.0$/, '0.0')
  if (compact) {
    const note = b.uncertain ? 'Unverified estimate · ' : ''
    return `<span title="${note}${html(tip)}">${value} dB</span>`
  }
  return `<span title="${html(tip)}">${b.uncertain ? '≈' : ''}${Number(value)>0 ? '+' : ''}${value} dB</span>`
}

export function lossMeter(b) {
  if (!b?.loss) return '—'
  const tip = [b.source,fmt(b.frequency,' MHz'),'Loss '+fmt(b.loss,' dB'),'Modeled FSPL '+fmt(b.expected,' dB')].join(' · ')
  const value = b.excess == null ? '—' : meter(b.excess,'loss')
  return `<span title="${html(tip)}">${value}</span>`
}

export function lossSection(b, reported = false) {
  if (b?.expectedRX != null) {
    return section('Ubiquiti 60 GHz · '+b.direction,[
      ['Expected RX',fmt(b.expectedRX,' dBm')],['Measured RX',fmt(b.measuredRX,' dBm')],
      ['Excess loss',fmt(b.excess,' dB')]
    ],meter(b.excess,'loss'))
  }
  if (!b?.loss && b?.expected == null) return ''
  return section('Path loss',[
    ['Modeled FSPL',fmt(b.expected,' dB')],
    [reported ? 'Reported path loss' : 'Estimated path loss',(b.uncertain && b.loss ? '≈ ' : '') + fmt(b.loss,' dB')],
    ['Excess loss',fmt(b.excess,' dB')],['Frequency',fmt(b.frequency,' MHz')],
    [b.uncertain ? 'Unverified estimate' : 'Source',b.source]
  ],b.excess == null ? '' : lossMeter(b))
}

export function section(title, pairs, reading = '') {
  const fields = pairs.filter(([,v]) => v != null && v !== '' && v !== '—')
  if (!fields.length && !reading) return ''
  return `<section class="radio-card"><h4>${html(title)}${reading}</h4><dl>${fields.map(([name,value])=>
    `<dt>${html(name)}</dt><dd>${html(value)}</dd>`).join('')}</dl></section>`
}

// Values in Mbps. Keep device counters in their native TX/RX perspective
// unless the source explicitly identifies downlink and uplink.
export function rateTable(rows, directions = ['DL','UL']) {
  const visible = rows.filter(([,a,b]) => Number.isFinite(a) || Number.isFinite(b))
  if (!visible.length) return ''
  const cell = n => !Number.isFinite(n) ? '' : n > 0 && n < .01 ? '&lt;0.01' : fmt(n)
  return `<table class="radio-rates"><thead><tr><th scope="col">Mbps</th>${directions.map(dir=>`<th scope="col">${html(dir)}</th>`).join('')}</tr></thead>
    <tbody>${visible.map(([label,a,b])=>`<tr><th scope="row">${html(label)}</th><td>${cell(a)}</td><td>${cell(b)}</td></tr>`).join('')}</tbody></table>`
}

export function deviceRates(device) {
  const label = {throughput:'Traffic',capacity:'Capacity',link_rate:'Link rate'}[device.rate_type]
  if (!label) return ''
  const mbps = v => Number.isFinite(v) ? v / 1e6 : undefined
  return rateTable([[label,mbps(device.tx_rate),mbps(device.rx_rate)]],
    device.rate_type === 'capacity' ? ['DL','UL'] : ['TX','RX'])
}
