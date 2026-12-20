import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { mock } from './fixtures.mjs'
import { tile } from './terrain.mjs'

const profile = await mkdtemp(tmpdir() + '/wave-preview-')
const browser = spawn(process.env.WAVECONTROL_CHROMIUM || 'chrome', [
  '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'
], {stdio:'ignore'})
const exited = new Promise(resolve => browser.on('close', resolve))
browser.on('error', err => console.error(err.message))
const width = 1920, height = 1080
const web = new URL('../../web/', import.meta.url)
let signedIn = false

async function until(test) {
  for (let i=0; i<150; i++) {
    const result = await test()
    if (result) return result
    await delay(100)
  }
  throw Error('Timed out waiting for ' + test)
}

async function response(request) {
  const url = new URL(request.url)
  if (url.host === 'tile.openstreetmap.org') return [200,'image/svg+xml',tile(url.pathname)]
  if (url.host !== 'localhost') throw Error(url.host)
  if (url.pathname.startsWith('/api/wavecontrol/')) {
    return signedIn ? [200,'application/json',JSON.stringify(mock(url))] : [401,'application/json','{}']
  }
  const file = new URL('.' + (url.pathname === '/' ? '/index.html' : url.pathname), web)
  if (!file.href.startsWith(web.href)) throw Error('Invalid path')
  const mime = {html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml',png:'image/png',woff2:'font/woff2'}
  return [200,mime[file.pathname.split('.').pop()],await readFile(file)]
}

async function run() {
  const info = await until(() => readFile(profile+'/DevToolsActivePort','utf8').catch(()=>null))
  const targets = await (await fetch('http://127.0.0.1:'+info.split('\n')[0]+'/json/list')).json()
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl)
  await new Promise(resolve => ws.onopen = resolve)
  let id = 0
  const tasks = new Map()
  function call(method,params={}) {
    return new Promise((resolve,reject) => {
      tasks.set(++id,{resolve,reject})
      ws.send(JSON.stringify({method,params,id}))
    })
  }
  ws.onmessage = async e => {
    const m = JSON.parse(e.data)
    if (m.id) {
      const task = tasks.get(m.id)
      tasks.delete(m.id)
      if (m.error) task.reject(Error(m.error.message))
      else task.resolve(m.result)
    } else if (m.method === 'Fetch.requestPaused') {
      const {requestId,request} = m.params
      const [responseCode,value,content] = await response(request).catch(err=>{
        console.warn(err.message)
        return [404,'text/plain','']
      })
      await call('Fetch.fulfillRequest',{requestId,responseCode,body:Buffer.from(content).toString('base64'),
        responseHeaders:[{name:'Content-Type',value:value||'application/octet-stream'}]})
    } else if (m.method === 'Runtime.exceptionThrown') console.error(m.params.exceptionDetails.exception?.description)
  }
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate',{expression,returnByValue:true})
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description)
    return result.result.value
  }
  const click = selector => evaluate('document.querySelector('+JSON.stringify(selector)+').click()')
  async function capture(name) {
    await delay(850)
    const text = await evaluate('document.body.innerText')
    if (/\b(undefined|NaN)\b/i.test(text)) throw Error(name+' contains invalid values')
    if (name === 'quality' && !/700\s+APs\s+700\s+online\s+7000\s+clients/i.test(text.replaceAll(',', ''))) {
      throw Error('Check fleet totals ' + text.slice(text.indexOf('Signal Levels'), text.indexOf('Signal Levels')+350))
    }
    const labels = {
      drilldown:['Tarana BN', 'PMP 450m', 'ePMP 3000'],
      tarana:['100 BN', '1000 RN', 'Potential capacity', 'Reported path loss'],
      pmp:['200 APs', '2000 subscribers', 'PMP 450b SM', 'Session limit'],
      epmp:['Force 300-25', 'MCS code', 'Link rate']
    }
    for (const label of labels[name] || []) {
      if (!text.toLowerCase().includes(label.toLowerCase())) throw Error(name+' missing '+label)
    }
    console.log('Capturing',name)
    if (await evaluate('document.documentElement.scrollWidth > innerWidth')) throw Error(name+' overflows')
    const {data} = await call('Page.captureScreenshot')
    const png = Buffer.from(data,'base64')
    if (png.length < 12000) throw Error('Empty screenshot')
    await writeFile(new URL(name+'.png',import.meta.url),png)
  }
  await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  await call('Runtime.enable')
  await call('Fetch.enable',{patterns:[{urlPattern:'*'}]})
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.WebSocket = class {
      readyState = 1
      constructor() { setTimeout(() => this.onopen?.(), 10) }
      close() {}
      send() {}
    }
  `})
  await call('Page.navigate',{url:'http://localhost/'})
  await until(()=>evaluate('document.body?.innerText.includes("SIGN IN")'))
  await capture('login')
  signedIn = true
  await call('Page.reload')
  await until(()=>evaluate('!!document.querySelector(".tree-toggle[data-id]")'))
  await click('.tree-toggle[data-id="1"]:not(.expanded)')
  await capture('dashboard')
  await click('tr[data-id="4"] .cell-name')
  await capture('dashboard-host-pane')
  await click('#detailPanel .panel-close')
  await evaluate('window.L?.Map.addInitHook(function(){ window.previewMap=this })')
  for (const page of ['drilldown','associations','reports','map']) {
    await click('.header-tabs [data-page="'+page+'"]')
    if (page === 'associations') {
      await until(()=>evaluate('!!document.querySelector(".assoc-row")'))
      await click('.assoc-row')
      await capture('quality')
      await click('[data-tab="tarana"]')
      await until(()=>evaluate('!!document.querySelector(".tarana-sta [data-tarana-id]")'))
      await click('.tarana-sta [data-tarana-id]')
      await capture('tarana')
      await click('#detailPanel .panel-close')
      await click('[data-tab="cambium"]')
      for (const family of ['pmp','epmp']) {
        if (family === 'epmp') {
          await evaluate(`
            const input = document.querySelector('#assocSearch')
            input.value = 'ePMP'
            input.dispatchEvent(new Event('input', {bubbles:true}))
          `)
          await until(()=>evaluate('!!document.querySelector(".tarana-ap")?.innerText.includes("ePMP")'))
        }
        await click('.tarana-results tr:not(.tarana-ap) [data-pmp-id]')
        await capture(family)
        await click('#detailPanel .panel-close')
      }
      continue
    }
    if (page === 'drilldown') {
      await until(()=>evaluate('!!document.querySelector("#drilldownTable tbody tr")'))
      await click('#drilldownTable th[data-col="host"]')
    }
    if (page === 'reports') await until(()=>evaluate('document.body.innerText.includes("Network Health")'))
    if (page==="map") {
      await until(()=>evaluate('!!window.previewMap?.attributionControl'))
      await evaluate(`
        previewMap.attributionControl.setPrefix("Fictional terrain")
        previewMap.eachLayer(layer => {
          if (layer.options.attribution) previewMap.attributionControl.removeAttribution(layer.options.attribution)
        })
        previewMap.setView([47.3,-120.4],12,{animate:false})
        true
      `)
      await until(()=>evaluate('document.querySelectorAll(".leaflet-tile-loaded").length > 10'))
    }
    await capture(page)
  }
  await call('Browser.close')
}
try { await run() } finally {
  if (browser.exitCode === null) browser.kill()
  await exited
  await rm(profile,{recursive:true,force:true})
}
