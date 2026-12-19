import {getRadioBandKey,radioSlots} from './radios.js?v=1'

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

// Only factory gains belong here. A model never determines operating band.
// Trust configured AP gain. Subscriber overrides require opt-in.
// Normalize brand names and punctuation, never match a partial SKU.
const modelKey = name => String(name || '').toLowerCase().replace(/[-_ ]/g,'')
  .replace(/^ubiquiti/,'').replace(/^airmax/,'')
  .replace(/^powerbeam/,'pbe').replace(/^nanobeam/,'nbe').replace(/^litebeam/,'lbe')
const fixedGains = {
  band5: new Map([
    ['wavelr',22],['wavenano',19],['ltulr',26],['ltuxr',29],
    ['pbe5ac300',22],['pbe5ac400',25],['pbe5ac400iso',25],
    ['pbe5acgen2',25],['pbe5ac400gen2',25],['pbe5acisogen2',25],['pbe5acgen2iso',25],
    ['pbe5ac500',27],['pbe5ac500iso',27],['pbe5ac620',29],
    ['pbem5400',25],['pbem5400iso',25],['nbe5acgen2',19],['nbe5ac19',19],['lbe5acgen2',23],
    ['waveap',12],['waveapmicro',13.5],['waveapgen2',13]
  ]),
  band2: new Map([['pbe2ac400',18]]),
  band3: new Map([['pmp450m',16]])
}

function antenna(device, frequency, configured, isAP = false) {
  const reported = positive(configured) && configured <= 50 ? {gain:configured, fixed:false} : undefined
  if (isAP && reported) return reported
  const band = getRadioBandKey({frequency})
  const gains = fixedGains[band]
  const gain = gains?.get(modelKey(device.model)) ?? (device.product && gains?.get(modelKey(device.product)))
  if (gain) return {gain, fixed:true}
  return reported
}

const validRX = v => Number.isFinite(v) && v < 0 && v >= -150

// EIRP already includes transmitter gain. Only the receiver gain goes here.
function estimate(frequency, distance, eirp, gain, rx, direction, uncertain) {
  if (!positive(eirp) || eirp > 95 || !gain || !validRX(rx)) return
  const source = `${direction} · EIRP ${eirp} dBm + ${gain} dBi RX gain − RX ${rx} dBm`
  return budget(eirp + gain - rx, frequency, distance, source, uncertain)
}

function waveExpected(r) {
  if (!r || r.connected === false) return
  // Pair each linkQuality.idealSignal with its own receiver. Positive
  // shortfall means weaker than expected, matching the excess-loss sort.
  for (const [direction,expectedRX,measuredRX] of [
    ['DL · STA RX', r.remote_ideal_signal, r.remote_signal_combined || r.remote_signal],
    ['UL · AP RX', r.ideal_signal, r.signal_combined || r.signal]
  ]) {
    if (!validRX(expectedRX) || !validRX(measuredRX)) continue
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
  const parent = ap && ap.id === d.parent_id && ap.status === 'online' ? ap : null
  if (d.platform === 'cambium') {
    const f = d.frequency
    if (!positive(f)) return
    // SAS EIRP is per subscriber and includes its antenna, regardless of
    // subscriber family. Power control can reduce actual transmit power.
    if (parent && (!parent.frequency || parent.frequency === f)) {
      const receiver = antenna(parent,f,parent.configured_antenna_gain,true)
      if (receiver) {
        const ul = estimate(f,d.distance,d.sas_eirp,receiver.gain,d.ap_rx,'UL · SAS · power control may reduce TX',true)
        if (ul) return ul
      }
    }
    if (positive(d.distance)) return budget(undefined,f,d.distance,'Frequency and range')
    return
  }

  let baseline
  for (const key of band ? [band] : radioSlots) {
    const rx = d['radio_'+key]
    if (!rx) continue
    const tx = parent?.['radio_'+key]
    const matching = tx && (!rx.id || !tx.id || rx.id === tx.id) &&
      (!rx.frequency || !tx.frequency || rx.frequency === tx.frequency)
    const f = rx.frequency || (matching && tx.frequency)
    // Never use a backup radio's link budget to fill missing 60 GHz data.
    if (positive(f) ? getRadioBandKey({frequency:f}) === 'band60' : key === '60ghz') return waveExpected(rx)
    if (!positive(f) || rx.connected === false) continue
    if (positive(d.distance)) baseline ??= budget(undefined,f,d.distance,'Frequency and range')
    if (!matching || !positive(tx.frequency)) continue
    const sender = antenna(parent,f,tx.antenna?.gain,true)
    const receiver = antenna(d,f,rx.remote_antenna_gain)
    const uncertain = !receiver?.fixed
    // A fixed subscriber can use the AP's reported EIRP or configured
    // transmit gain. Never infer the gain of a replaceable subscriber antenna.
    if (uncertain && !allowUncertain) continue
    const eirp = tx.tx_power_eirp || (positive(tx.tx_power) && sender ? tx.tx_power + sender.gain : undefined)
    const direction = !tx.tx_power_eirp && sender && !sender.fixed
      ? `DL · AP TX ${tx.tx_power} dBm + configured gain ${sender.gain} dBi` : 'DL'
    const dl = estimate(f,d.distance,eirp,receiver?.gain,rx.remote_signal_combined || rx.remote_signal,
      uncertain ? direction + ' · configurable receiver' : direction,uncertain)
    if (dl) return dl
  }
  return baseline
}

export function dashboardBudget(d, state, band) {
  return linkBudget(d, state.getDeviceById?.(d.parent_id), state.columns?.uncertainLoss, band)
}
