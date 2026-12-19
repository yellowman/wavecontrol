// ITU-R P.525, frequency in MHz and range in metres.
const positive = n => Number.isFinite(n) && n > 0
export function freeSpace(mhz, metres) {
  if (positive(mhz) && positive(metres)) return 20 * Math.log10(4 * Math.PI * mhz * metres / 299.792458)
}

function budget(loss, frequency, distance, source, uncertain = false) {
  const expected = freeSpace(frequency, distance)
  return {loss, expected, frequency, source, uncertain,
    excess: positive(loss) && expected != null ? loss - expected : undefined}
}

export function carrierBudget(r, d) {
  return budget(positive(r.loss) ? r.loss : undefined, r.frequency, d.rf_range, 'Carrier ' + r.id)
}

// Ubiquiti 5 GHz gains in dBi, including the backup radios on Wave.
const fixed = new Map([
  ['Wave-LR',22], ['Wave-Nano',19], ['LTU-LR',26], ['LTU-XR',29],
  ['PowerBeam 5AC 500',27], ['PowerBeam 5AC 500 ISO',27]
])
const aps = new Map([['Wave-AP',12], ['Wave-AP-Micro',13.5], ['Wave-AP-Gen2',13]])

function waveExpected(r) {
  if (!r || r.connected === false) return
  // Pair each linkQuality.idealSignal with its own receiver. Positive
  // shortfall means weaker than expected, matching the excess-loss sort.
  const valid = v => Number.isFinite(v) && v < 0 && v >= -150
  for (const [direction,expectedRX,measuredRX] of [
    ['DL · STA RX', r.remote_ideal_signal, r.remote_signal_combined || r.remote_signal],
    ['UL · AP RX', r.ideal_signal, r.signal_combined || r.signal]
  ]) {
    if (!valid(expectedRX) || !valid(measuredRX)) continue
    return {direction,expectedRX,measuredRX,excess:expectedRX-measuredRX,
      source:`Ubiquiti 60 GHz · ${direction} · expected ${expectedRX} dBm · measured ${measuredRX} dBm`}
  }
}

export function linkBudget(d, ap, allowUncertain = false, band) {
  if (d.role !== 'sta' || (d.status && d.status !== 'online')) return
  if (d.telemetryd) {
    const carriers = (d.tarana_radios || []).map(r => carrierBudget(r,d))
    const worst = carriers.filter(c => c.excess != null).sort((a,b) => b.excess-a.excess)[0]
    if (worst) return worst
    if (positive(d.path_loss)) return budget(d.path_loss, carriers.length === 1 ? carriers[0].frequency : undefined, d.rf_range, 'Reported path loss')
    return carriers.find(c => c.loss) || carriers.find(c => c.expected != null)
  }
  if (band === '60ghz' || (!band && d.radio_60ghz)) return waveExpected(d.radio_60ghz)
  if (!ap || ap.id !== d.parent_id || ap.status !== 'online') return
  if (d.platform === 'cambium') {
    if (ap.model !== 'PMP 450m' || d.model !== 'PMP 450b' ||
        !(d.frequency >= 3550 && d.frequency <= 3700) || !positive(d.sas_eirp) || !(d.ap_rx < 0)) {
      if (positive(d.distance) && positive(d.frequency)) return budget(undefined,d.frequency,d.distance,'Frequency and range')
      return
    }
    // 3 GHz PMP 450m nominal array gain. SAS EIRP already includes SM gain.
    return budget(d.sas_eirp + 16 - d.ap_rx, d.frequency, d.distance,
      `UL · SAS EIRP ${d.sas_eirp} dBm + 16 dBi AP gain − AP RX ${d.ap_rx} dBm · power control may reduce TX`,true)
  }
  for (const key of band ? [band] : ['ltu','5ghz']) {
    const rx = d['radio_'+key], tx = ap['radio_'+key]
    const signal = rx?.remote_signal_combined || rx?.remote_signal
    if (!tx || !(signal < 0) || !positive(tx.frequency) || rx.frequency !== tx.frequency || rx.connected === false) continue
    if (tx.frequency < 4900 || tx.frequency > 6000) continue
    const gain = fixed.get(d.model)
    const apGain = aps.get(ap.model)
    if (!gain || (!apGain && !allowUncertain)) continue
    const configured = apGain || tx.antenna?.gain
    const eirp = tx.tx_power_eirp || (positive(tx.tx_power) && positive(configured) && configured <= 50 ? tx.tx_power + configured : null)
    if (!positive(eirp) || eirp > 95) continue
    return budget(eirp + gain - signal, tx.frequency, d.distance,
      `DL · ${apGain ? '' : 'configured '}AP EIRP ${eirp} dBm + ${gain} dBi STA gain − STA RX ${signal} dBm`,!apGain)
  }
}

export function dashboardBudget(d, state) {
  return linkBudget(d, state.getDeviceById?.(d.parent_id), state.columns?.uncertainLoss)
}
