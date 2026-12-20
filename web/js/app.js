import {radioOverlay} from './map-radios.js?v=1'
import {views,drilldownDevices,externalData,channelColumns} from './drilldown.js?v=6'
import {linkBudget} from './path-loss.js?v=5'
import {lossText} from './radio-display.js?v=7'
import { pmpTable, pmpTargets } from './cambium.js?v=11'
import { refreshTaranaRows, taranaMatches, taranaSummary, taranaTable } from './tarana.js?v=13'
import { api, auth, ws, sync } from './api.js?v=30'
import { store, liveStatusPatch } from './store.js?v=32'
import { DEFAULT_INTERFERENCE_THRESHOLDS, interferenceSummary } from './interference.js?v=7'
import { computeMismatches, deviceIP } from './mismatches.js?v=1'
import { matchingTargets, scheduledJobRequest, schedulerTargets } from './scheduler.js?v=1'
import { preferredSignal } from './dashboard-sort.js?v=10'
import { bindReportRows, reportWindowThreshold, sortReportRows } from './report-table.js?v=1'
import { formatCompareValue, matchingChainCopies, measuredSpread, performanceView, reportHistorySamples, reportRate, reportTimestamp } from './report-data.js?v=3'
import { radioWindow, renderDevices, renderTree, scheduleDashboardOrderUpdate, renderLogs, renderDeviceDetail, scrollToDevice, updateDashboardSelection, renderDirectionalCell, showToast,
         showJobPanel, hideJobPanel, toggleJobPanel, updateJobProgress, updateJobStatus,
         addJobEvent, startTrackedJob, trackJob, getActiveJobCount, cleanupVirtualTable, refreshDeviceTableRow } from './components.js?v=103'
import { 
  wsBatcher, shouldUseVirtualTable, setUpdateCountsCallback, setVirtualBatchFlushCallback, refreshVirtualRowClasses
} from './virtual-integration.js?v=43'

const remoteSignalFields = [
  'remote_signal', 'remote_signal_combined', 'remote_signal_per_chain', 'remote_signal_quality', 'remote_noise_floor'
]

// Debounced renderTree - prevents excessive re-renders with many devices
let renderTreeTimeout = null
let deviceMembershipRenderTimeout = null
let antennaLiveUpdateCallback = null

function debouncedRenderTree(filter = '') {
  clearTimeout(renderTreeTimeout)
  renderTreeTimeout = setTimeout(() => {
    renderTree(filter || store.treeFilter || '')
  }, 100)
}

function scheduleDeviceMembershipRender() {
  clearTimeout(deviceMembershipRenderTimeout)
  deviceMembershipRenderTimeout = setTimeout(() => {
    deviceMembershipRenderTimeout = null
    if (!['dashboard', 'devices'].includes(store.currentPage)) return

    renderCurrentPage()
  }, 250)
}

// HTML escaping to prevent XSS from device-controlled fields
function escapeHTML(str) {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Escape for use in HTML attributes
function escapeAttr(str) {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}


// Unified modal behavior for both static and dynamically-created dialogs.
// Existing call sites can continue toggling the `hidden` class; the observer
// supplies focus management, scroll locking, backdrop/escape dismissal and
// accessibility semantics consistently across the application.
const modalRuntime = {
  visible: new Set(),
  previousFocus: new WeakMap(),
  syncQueued: false
}

function getModalElement(value) {
  if (!value) return null
  if (value instanceof HTMLElement) return value.classList.contains('modal') ? value : value.closest('.modal')
  return document.getElementById(String(value))
}

function modalFocusableElements(modal) {
  if (!modal) return []
  return Array.from(modal.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter(el => !el.closest('.hidden') && el.getClientRects().length > 0)
}

function enhanceModal(modal) {
  if (!modal || !modal.classList.contains('modal')) return
  const content = modal.querySelector(':scope > .modal-content') || modal.querySelector('.modal-content')
  if (!content) return

  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  content.setAttribute('role', 'document')
  if (!content.hasAttribute('tabindex')) content.tabIndex = -1

  const heading = modal.querySelector('.modal-header h1, .modal-header h2, .modal-header h3, .modal-header h4')
  if (heading) {
    if (!heading.id) heading.id = `${modal.id || 'wavecontrol-modal'}-title`
    modal.setAttribute('aria-labelledby', heading.id)
  } else if (!modal.hasAttribute('aria-label')) {
    modal.setAttribute('aria-label', 'Dialog')
  }

  modal.querySelectorAll('.modal-close').forEach(button => {
    if (button.tagName === 'BUTTON' && !button.getAttribute('type')) button.type = 'button'
    if (!button.getAttribute('aria-label')) button.setAttribute('aria-label', 'Close dialog')
    button.setAttribute('title', button.getAttribute('title') || 'Close')
  })
  modal.dataset.modalEnhanced = 'true'
}

function topVisibleModal() {
  const visible = Array.from(document.querySelectorAll('.modal:not(.hidden)'))
    .filter(modal => getComputedStyle(modal).display !== 'none')
  return visible.at(-1) || null
}

function focusModal(modal) {
  if (!modal || modal.classList.contains('hidden')) return
  const preferred = modal.querySelector('[data-modal-initial-focus]')
  const autofocus = modal.querySelector('[autofocus]')
  const focusable = modalFocusableElements(modal)
  const target = preferred || autofocus || focusable[0] || modal.querySelector('.modal-content')
  target?.focus({ preventScroll: true })
}

function syncModalRuntime() {
  modalRuntime.syncQueued = false
  const visibleNow = new Set(
    Array.from(document.querySelectorAll('.modal:not(.hidden)'))
      .filter(modal => getComputedStyle(modal).display !== 'none')
  )

  document.querySelectorAll('.modal').forEach(enhanceModal)

  for (const modal of visibleNow) {
    if (modalRuntime.visible.has(modal)) continue
    const active = document.activeElement
    if (active instanceof HTMLElement && !modal.contains(active)) {
      modalRuntime.previousFocus.set(modal, active)
    }
    requestAnimationFrame(() => focusModal(modal))
  }

  for (const modal of modalRuntime.visible) {
    if (visibleNow.has(modal)) continue
    const previous = modalRuntime.previousFocus.get(modal)
    modalRuntime.previousFocus.delete(modal)
    if (visibleNow.size === 0 && previous instanceof HTMLElement && previous.isConnected) {
      requestAnimationFrame(() => previous.focus({ preventScroll: true }))
    }
  }

  modalRuntime.visible = visibleNow
  document.body.classList.toggle('modal-open', visibleNow.size > 0)
}

function scheduleModalRuntimeSync() {
  if (modalRuntime.syncQueued) return
  modalRuntime.syncQueued = true
  queueMicrotask(syncModalRuntime)
}

function openModalElement(value) {
  const modal = getModalElement(value)
  if (!modal) return null
  enhanceModal(modal)
  modal.classList.remove('hidden')
  scheduleModalRuntimeSync()
  return modal
}

function closeModalElement(value) {
  const modal = getModalElement(value)
  if (!modal) return
  modal.classList.add('hidden')
  scheduleModalRuntimeSync()
}

let activeDecisionDialog = null

function finishActiveDecisionDialog(result) {
  if (typeof activeDecisionDialog === 'function') activeDecisionDialog(result)
}

function showConfirmDialog(message, options = {}) {
  finishActiveDecisionDialog(false)

  const {
    title = 'Confirm action',
    eyebrow = 'Confirmation required',
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    tone = 'danger',
    calloutTitle = tone === 'danger' ? 'This action may be destructive.' : 'Review this action before continuing.'
  } = options

  const modal = document.createElement('div')
  modal.className = 'modal hidden'
  modal.dataset.modalBackdrop = 'static'
  modal.dataset.modalEscape = 'false'
  modal.innerHTML = `
    <div class="modal-content modal-confirm-card">
      <div class="modal-header">
        <div class="modal-heading">
          <span class="modal-eyebrow"></span>
          <h3></h3>
          <p class="modal-subtitle">Confirm the details below before WaveControl proceeds.</p>
        </div>
        <button type="button" class="modal-close" aria-label="Cancel and close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="modal-callout ${tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : ''}">
          <span class="modal-callout-icon" aria-hidden="true">!</span>
          <div>
            <strong class="modal-dialog-callout-title"></strong>
            <p class="modal-dialog-message"></p>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-dialog-cancel data-modal-initial-focus></button>
        <button type="button" class="btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-dialog-confirm></button>
      </div>
    </div>
  `

  modal.querySelector('.modal-eyebrow').textContent = eyebrow
  modal.querySelector('h3').textContent = title
  modal.querySelector('.modal-dialog-callout-title').textContent = calloutTitle
  modal.querySelector('.modal-dialog-message').textContent = String(message || '')
  modal.querySelector('[data-dialog-cancel]').textContent = cancelText
  modal.querySelector('[data-dialog-confirm]').textContent = confirmText
  document.body.appendChild(modal)

  return new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      if (activeDecisionDialog === finish) activeDecisionDialog = null
      closeModalElement(modal)
      modal.remove()
      resolve(Boolean(result))
    }
    activeDecisionDialog = finish
    modal.querySelector('.modal-close').addEventListener('click', () => finish(false), { once: true })
    modal.querySelector('[data-dialog-cancel]').addEventListener('click', () => finish(false), { once: true })
    modal.querySelector('[data-dialog-confirm]').addEventListener('click', () => finish(true), { once: true })
    openModalElement(modal)
  })
}

function showInputDialog(options = {}) {
  finishActiveDecisionDialog(null)

  const {
    title = 'Enter a value',
    eyebrow = 'Input required',
    message = '',
    label = 'Value',
    value = '',
    placeholder = '',
    inputType = 'text',
    multiline = false,
    rows = 5,
    min,
    max,
    required = false,
    confirmText = 'Continue',
    cancelText = 'Cancel',
    helpText = '',
    validate
  } = options

  const modal = document.createElement('div')
  modal.className = 'modal hidden'
  modal.dataset.modalBackdrop = 'static'
  modal.dataset.modalEscape = 'false'
  modal.innerHTML = `
    <div class="modal-content">
      <div class="modal-header">
        <div class="modal-heading">
          <span class="modal-eyebrow"></span>
          <h3></h3>
          <p class="modal-subtitle modal-input-dialog-copy"></p>
        </div>
        <button type="button" class="modal-close" aria-label="Cancel and close">&times;</button>
      </div>
      <div class="modal-body">
        <div class="modal-section">
          <div class="form-group">
            <label for="wavecontrolDialogInput"></label>
            <div class="modal-input-host"></div>
            <small class="form-hint modal-input-help"></small>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-dialog-cancel></button>
        <button type="button" class="btn btn-primary" data-dialog-confirm></button>
      </div>
    </div>
  `

  modal.querySelector('.modal-eyebrow').textContent = eyebrow
  modal.querySelector('h3').textContent = title
  modal.querySelector('.modal-input-dialog-copy').textContent = message
  modal.querySelector('label').textContent = label
  modal.querySelector('.modal-input-help').textContent = helpText
  modal.querySelector('[data-dialog-cancel]').textContent = cancelText
  modal.querySelector('[data-dialog-confirm]').textContent = confirmText

  const input = document.createElement(multiline ? 'textarea' : 'input')
  input.id = 'wavecontrolDialogInput'
  if (!multiline) input.type = inputType
  if (multiline) input.rows = rows
  input.value = String(value ?? '')
  input.placeholder = placeholder
  input.required = Boolean(required)
  input.dataset.modalInitialFocus = ''
  if (min !== undefined && !multiline) input.min = String(min)
  if (max !== undefined && !multiline) input.max = String(max)
  modal.querySelector('.modal-input-host').appendChild(input)
  document.body.appendChild(modal)

  return new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      if (activeDecisionDialog === finish) activeDecisionDialog = null
      closeModalElement(modal)
      modal.remove()
      resolve(result)
    }
    const accept = () => {
      input.setCustomValidity('')
      if (!input.reportValidity()) return
      if (typeof validate === 'function') {
        const validationResult = validate(input.value)
        if (validationResult !== true && validationResult !== undefined && validationResult !== '') {
          input.setCustomValidity(typeof validationResult === 'string' ? validationResult : 'Enter a valid value.')
          input.reportValidity()
          return
        }
      }
      finish(input.value)
    }
    activeDecisionDialog = finish
    modal.querySelector('.modal-close').addEventListener('click', () => finish(null), { once: true })
    modal.querySelector('[data-dialog-cancel]').addEventListener('click', () => finish(null), { once: true })
    modal.querySelector('[data-dialog-confirm]').addEventListener('click', accept)
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !multiline) {
        event.preventDefault()
        accept()
      }
    })
    openModalElement(modal)
  })
}


// Shared component modules are loaded before this entrypoint, so expose the
// application dialog service once initialization reaches this point. Event
// handlers call these functions later, after the full modal runtime is ready.
window.waveControlConfirm = showConfirmDialog
window.waveControlInput = showInputDialog

const modalObserver = new MutationObserver(mutations => {
  if (mutations.some(mutation => mutation.type === 'childList' ||
      (mutation.type === 'attributes' && mutation.target instanceof HTMLElement && mutation.target.classList.contains('modal')))) {
    scheduleModalRuntimeSync()
  }
})
modalObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
document.querySelectorAll('.modal').forEach(enhanceModal)
scheduleModalRuntimeSync()

document.addEventListener('mousedown', event => {
  const modal = event.target instanceof HTMLElement && event.target.classList.contains('modal') ? event.target : null
  if (modal && modal.dataset.modalBackdrop !== 'static') closeModalElement(modal)
})

document.addEventListener('keydown', event => {
  const modal = topVisibleModal()
  if (!modal) return
  if (event.key === 'Escape' && modal.dataset.modalEscape !== 'false') {
    event.preventDefault()
    closeModalElement(modal)
    return
  }
  if (event.key !== 'Tab') return

  const focusable = modalFocusableElements(modal)
  if (focusable.length === 0) {
    event.preventDefault()
    modal.querySelector('.modal-content')?.focus()
    return
  }
  const first = focusable[0]
  const last = focusable.at(-1)
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
})

// Route UI actions through one delegated listener so generated markup never needs
// inline event handlers.  This keeps the script CSP meaningful and centralizes
// validation of data attributes before privileged actions are invoked.
function positiveInt(value) {
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-wc-action]')
  if (!target) return

  const action = target.dataset.wcAction
  const deviceId = positiveInt(target.dataset.deviceId)
  const listId = positiveInt(target.dataset.listId)
  const hostId = positiveInt(target.dataset.hostId)

  event.preventDefault()

  switch (action) {
    case 'close-modal': {
      const modalId = target.dataset.modalId
      closeModalElement(modalId || target.closest('.modal'))
      break
    }
    case 'select-device':
      if (deviceId) window.selectDevice?.(deviceId)
      break
    case 'download-config':
      if (target.dataset.path) window.downloadConfig?.(target.dataset.path)
      break
    case 'restore-config':
      if (deviceId && target.dataset.path) await window.restoreConfig?.(deviceId, target.dataset.path)
      break
    case 'create-drilldown-list':
      await window.createDrilldownList?.()
      break
    case 'add-drilldown-host':
      await window.addDrilldownHost?.()
      break
    case 'edit-drilldown-list':
      if (listId) await window.editDrilldownList?.(listId, target.dataset.listName || '')
      break
    case 'delete-drilldown-list':
      if (listId) await window.deleteDrilldownList?.(listId)
      break
    case 'remove-drilldown-host':
      if (listId && hostId) await window.removeDrilldownHost?.(listId, hostId)
      break
    case 'open-device-ui':
      if (deviceId) {
        const opened = window.open(`/api/wavecontrol/open-ui?device_id=${deviceId}`, '_blank', 'noopener')
        if (opened) opened.opener = null
      }
      break
    case 'refresh-device':
      if (deviceId) await window.refreshDevice?.(deviceId)
      break
    case 'reboot-device':
      if (deviceId) await window.rebootDevice?.(deviceId)
      break
    case 'learn-replacement-mac':
      if (deviceId) await window.learnReplacementMAC?.(deviceId)
      break
    case 'show-upgrade-modal':
      if (deviceId) await window.showUpgradeModal?.(deviceId)
      break
    case 'silence-device': {
      const seconds = positiveInt(target.dataset.seconds)
      if (deviceId && seconds) await window.updateDeviceAlerting?.(deviceId, { silence_seconds: seconds })
      break
    }
    case 'clear-device-silence':
      if (deviceId) await window.updateDeviceAlerting?.(deviceId, { clear_silence: true })
      break
    case 'edit-alert-notes':
      if (deviceId) await window.editDeviceAlertNotes?.(deviceId)
      break
    case 'backup-device-config':
      if (deviceId) await window.backupDeviceConfig?.(deviceId)
      break
    case 'show-device-backups':
      if (deviceId) await window.showDeviceBackups?.(deviceId)
      break
  }
})

document.addEventListener('change', async (event) => {
  const target = event.target.closest('[data-wc-change]')
  if (!target) return

  const deviceId = positiveInt(target.dataset.deviceId)
  const listId = positiveInt(target.dataset.listId)
  switch (target.dataset.wcChange) {
    case 'toggle-alertable':
      if (deviceId) await window.updateDeviceAlerting?.(deviceId, { alertable: Boolean(target.checked) })
      break
    case 'toggle-drilldown-list':
      if (listId) await window.toggleDrilldownList?.(listId, Boolean(target.checked))
      break
  }
})

// Convert JSON password array to one-per-line for display
function parsePasswordsForDisplay(jsonStr) {
  try {
    const arr = JSON.parse(jsonStr || '[]')
    return Array.isArray(arr) ? arr.join('\n') : ''
  } catch {
    return ''
  }
}

// Convert one-per-line passwords to JSON array for storage
function passwordsToJSON(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  return JSON.stringify(lines)
}

// Parse JSON array of prefixes for display (one per line)
function parsePrefixesForDisplay(jsonStr) {
  try {
    const arr = JSON.parse(jsonStr || '[]')
    return Array.isArray(arr) ? arr.join('\n') : ''
  } catch {
    return ''
  }
}

// Convert one-per-line prefixes to JSON array for storage
function prefixesToJSON(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0)
  return JSON.stringify(lines)
}

// Initialize theme
function initTheme() {
  const saved = localStorage.getItem('theme') || 'dark'
  document.documentElement.dataset.theme = saved
}
initTheme()

// Theme toggle
document.getElementById('themeToggle')?.addEventListener('click', () => {
  const html = document.documentElement
  const next = html.dataset.theme === 'dark' ? 'light' : 'dark'
  html.dataset.theme = next
  localStorage.setItem('theme', next)
})

// Jobs panel toggle
document.getElementById('jobPanelBtn')?.addEventListener('click', () => {
  toggleJobPanel()
})

// Update job badge count
function updateJobBadge() {
  const count = getActiveJobCount()
  const badge = document.getElementById('jobBadge')
  const btn = document.getElementById('jobPanelBtn')
  if (badge) {
    badge.textContent = count > 0 ? count : ''
  }
  if (btn) {
    btn.classList.toggle('has-active', count > 0)
  }
}

// Listen for job changes from components.js
window.addEventListener('jobsChanged', updateJobBadge)

// Update body class based on auth state
function updateAuthClass() {
  if (store.user) {
    document.body.classList.remove('not-authed')
  } else {
    document.body.classList.add('not-authed')
  }
}

// Update nav visibility based on user role
function updateNavVisibility() {
  const isAdmin = store.user?.roles?.includes('administrator')
  const settingsLink = document.querySelector('a[data-page="settings"]')
  if (settingsLink) {
    settingsLink.style.display = isAdmin ? '' : 'none'
  }
}

// Only radio views need to wait for the inventory. Leave independent views
// mounted when it arrives so navigation, form edits and scroll position survive.
let inventoryState = 'loading'
let inventoryLoad
let inventoryRequest
const fleetPages = new Set(['associations','drilldown','config'])
const inventoryPages = new Set(['dashboard','devices','map',...fleetPages])

function setInventoryState(state) {
  inventoryState = state
  for (const el of document.querySelectorAll('.header-status,.header-search,.sidebar-controls')) {
    el.inert = state !== 'ready'
  }
  if (state !== 'ready') {
    for (const id of ['countOnline','countOffline','countUnknown']) document.getElementById(id).textContent = '…'
    document.getElementById('deviceTree').textContent = state === 'loading' ? 'Loading radios…' : 'Radios unavailable'
  }
}

function renderInventoryWait(main, page) {
  const label = document.querySelector(`.header-tabs [data-page="${page}"]`)?.textContent.trim() || 'Dashboard'
  if (inventoryState === 'loading') {
    main.innerHTML = '<div class="inventory-status" role="status"></div>'
    main.firstElementChild.textContent = `Loading radios for ${label}…`
  } else {
    main.innerHTML = '<div class="inventory-status" role="alert">Could not load radios. <button type="button" class="btn btn-secondary">Try again</button></div>'
    main.querySelector('button').onclick = () => { inventoryLoad = loadInventory(store.user) }
  }
}

async function init() {
  let me
  try {
    me = await api.me({ handleAuthFailure: false })
  } catch (e) {
    auth.clear()
    store.set({ user: null })
    showLoginPage()
    updateAuthClass()
    return
  }
  store.set({ user: me, currentPage: 'dashboard' })
  updateNavVisibility()
  updateAuthClass()
  inventoryLoad = loadInventory(me)
  refreshUltraDebugBadge()
  refreshAlertNavBadge()
}

async function loadInventory(me) {
  inventoryRequest?.abort()
  const controller = inventoryRequest = new AbortController()
  const signal = controller.signal
  clearTimeout(telemetryTimer)
  clearTimeout(pmpTimer)
  ++pmpRequest
  radioWindow.clear()
  // Keep full websocket bursts off the connection until a fleet view is ready.
  ws.setWindowed(true)
  api.windowed = !fleetPages.has(store.currentPage)
  setInventoryState('loading')
  if (inventoryPages.has(store.currentPage)) renderCurrentPage()
  try {
    const [devices, settings, telemetry, pmp] = await Promise.all([
      api.devices(signal),
      api.get('/quality/thresholds').catch(() => ({})),
      api.inventory('telemetryd',signal).catch(() => null),
      api.inventory('cambium',signal).catch(() => null)
    ])
    if (signal.aborted || store.user !== me) return
    if (!Array.isArray(devices)) throw new Error('Invalid inventory response')
    store.set({
      pmp: { ...pmp, devices: pmp?.devices || [] },
      telemetry: { ...telemetry, devices: telemetry?.devices || [] },
      settings: settings || {},
      devices
    })
    setInventoryState('ready')
    updateCounts()
    renderTree()
    if (inventoryPages.has(store.currentPage)) renderCurrentPage()
    scheduleTelemetryRefresh(me)
    pmpTimer = setTimeout(() => refreshPMP(me), pmp ? 30000 : 3000)
    ws.setWindowed(api.windowed)
    if (!ws.socket) {
      ws.connect()
      ws.startPing()
    }
    lastFullReconcileAt = Date.now()
    setUpdateCountsCallback(updateCounts)
    setVirtualBatchFlushCallback(() => {
      scheduleDashboardOrderUpdate()
      try {
        antennaLiveUpdateCallback?.()
      } catch (e) {
        console.warn('antenna live update failed', e)
      }
    })
  } catch (e) {
    if (signal.aborted || store.user !== me) return
    console.error('Inventory load failed', e)
    setInventoryState('failed')
    if (inventoryPages.has(store.currentPage)) renderCurrentPage()
  }
}

async function requireInventory() {
  await inventoryLoad
  if (inventoryState !== 'ready') throw new Error('Reload radios from Dashboard and try again.')
}

// Poll the WaveControl memory cache independently of native radio updates.
let telemetryTimer
function scheduleTelemetryRefresh(user, delay = 30000) {
  clearTimeout(telemetryTimer)
  const request = inventoryRequest
  telemetryTimer = setTimeout(async () => {
    if (store.user !== user) return
    let feed
    try {
      feed = await api.inventory('telemetryd')
    } catch {
      // A timed-out browser request must not leave radios green indefinitely.
      feed = { ...store.telemetry, problem: 'WaveControl telemetry unavailable', streams: 0,
        devices: store.telemetry.devices.map(d => ({
          id: d.id, parent_id: d.parent_id, hostname: d.hostname, platform: d.platform, product: d.product,
          mac: d.mac, ip_address: d.ip_address, role: d.role, gps_lat: d.gps_lat, gps_lon: d.gps_lon,
          collector: d.collector, collector_error: 'Telemetry unavailable', telemetryd: d.telemetryd, last_seen: d.last_seen, status: 'unknown', status_reason: 'Telemetry unavailable'
        })) }
    }
    if (store.user !== user || inventoryRequest !== request) return
    scheduleTelemetryRefresh(user, feed.problem?.includes("Waiting for telemetryd") ? 3000 : 30000)
    if (feed.revision === store.telemetry.revision && feed.enabled === store.telemetry.enabled && feed.problem === store.telemetry.problem) return
    const previous = store.telemetry.devices
    const devices = feed.devices || []
    const changed = feed.problem !== store.telemetry.problem || previous.length !== devices.length || devices.some((d,i) =>
      ['id','parent_id','hostname','status','collector','ip_address'].some(k => d[k] !== previous[i][k]))
    store.set({ telemetry: { ...feed, devices: refreshTaranaRows(previous, devices) } })
    radioWindow.refresh('tarana')
    if (store.currentPage === 'drilldown') renderDrilldownBody()
    if (changed) { renderTree(store.treeFilter); updateCounts() }
    if (['dashboard','devices'].includes(store.currentPage)) {
      if (changed || store.dashboardFiltered) renderDevices(document.getElementById('app'))
      else {
        for (const d of devices) refreshDeviceTableRow(d.id)
        scheduleDashboardOrderUpdate()
      }
    }
    if (store.currentPage === 'associations' && window.assocCurrentTab === 'tarana') renderAssociationsContent()
    if (store.currentPage === 'reports') renderTaranaReport()
    if (store.currentPage === 'map') initMap()
  }, delay)
}

document.addEventListener('click', event => {
  const link = event.target.closest('[data-tarana-id]')
  if (!link) return
  const id = Number(link.dataset.taranaId)
  if (id < 0 && store.getDeviceById(id)?.telemetryd) window.selectDevice(id)
}, true)

// Refresh device list from API
async function refreshDevices() {
  try {
    const devices = await api.devices()
    store.set({ devices: Array.isArray(devices) ? devices : [] })
    lastFullReconcileAt = Date.now()
    updateCounts()
    renderTree()
    scheduleAssociationsRefresh('refreshDevices')
  } catch (e) {
    console.error('Failed to refresh devices:', e)
  }
}

// Track last time we received a realtime update via WebSocket.
// Used to avoid disruptive full refresh polls while WS is healthy.
let lastRealtimeUpdateAt = 0

const deviceRealtimeAt = new Map()
let lastFullReconcileAt = 0
let authSyncInFlight = false
let selectedDeviceSyncInFlight = false

const FORCE_FULL_RECONCILE_MS = 120000
const SELECTED_DEVICE_SYNC_MS = 30000
const WS_SILENT_RECONNECT_MS = 70000
const AUTH_SYNC_CHECK_MS = 60000
const AUTH_STALE_CHECK_MS = 180000
const AUTO_LOGOUT_STALE_MS = 360000

function markDeviceRealtime(deviceId) {
  if (deviceId !== undefined && deviceId !== null) {
    deviceRealtimeAt.set(deviceId, Date.now())
  }
}

function getLastServerSyncAt() {
  const s = sync.getState()
  return Math.max(s.lastHttpAt || 0, s.lastWsAt || 0, s.lastPongAt || 0, s.lastAuthOkAt || 0)
}

function forceClientLogout(reason = 'Session is no longer synchronized with the server') {
  try { ws.disconnect() } catch (_) {}
  auth.clear()
  store.set({ user: null, devices: [], selectedDevice: null })
  updateAuthClass()
  showLoginPage()
  try { showToast(reason, 'warning') } catch (_) {}
}

window.addEventListener('wavecontrol-auth-failure', () => {
  if (store.user) forceClientLogout('Session ended. Please sign in again.')
})

async function reconcileSelectedDevice(force = false) {
  if (selectedDeviceSyncInFlight || !store.user || !networkOk) return
  const detailPanel = document.getElementById('detailPanel')
  if (!detailPanel || detailPanel.classList.contains('hidden')) return
  const selectedId = store.selectedDevice
  if (!selectedId || selectedId < 0) return

  const lastForDevice = deviceRealtimeAt.get(selectedId) || 0
  if (!force && lastForDevice && (Date.now() - lastForDevice) < SELECTED_DEVICE_SYNC_MS) return

  selectedDeviceSyncInFlight = true
  try {
    const fresh = await api.device(selectedId)
    if (!fresh || fresh.id === undefined || fresh.id === null) return
    const current = store.getDeviceById(fresh.id)
    if (!current || store.selectedDevice !== selectedId) return
    if (api.windowed) {
      Object.assign(radioWindow.display(current),fresh)
      updateDetailPanel(current)
      markDeviceRealtime(current.id)
      return
    }

    const oldIp = current.ip_address
    const oldParent = current.parent_id
    Object.assign(current, fresh)
    if (fresh.ip_address && fresh.ip_address !== oldIp) store.reindexDevices()
    if ((oldParent || null) !== (fresh.parent_id || null)) {
      store.invalidateChildIndex()
      renderTree()
    }
    updateDeviceRow(current.id, current.ip_address || oldIp, fresh)
    updateCounts()
    updateDetailPanel(current)
    scheduleAssociationsRefresh('selected_device_sync')
    markDeviceRealtime(current.id)
  } catch (e) {
    console.warn('selected device reconcile failed', e)
  } finally {
    selectedDeviceSyncInFlight = false
  }
}

async function runSyncWatchdog() {
  if (!store.user) return

  if (auth.isExpired()) {
    forceClientLogout('Session expired. Please sign in again.')
    return
  }

  const now = Date.now()
  const lastSyncAt = getLastServerSyncAt()
  const syncState = sync.getState()
  const wsOpen = ws?.socket && ws.socket.readyState === WebSocket.OPEN

  // If the socket looks connected but has gone silent, force a reconnect.
  const lastWsSignal = Math.max(syncState.lastWsAt || 0, syncState.lastPongAt || 0, syncState.wsConnectedAt || 0)
  if (wsOpen && lastWsSignal && (now - lastWsSignal) > WS_SILENT_RECONNECT_MS) {
    console.warn('WebSocket appears stale; reconnecting')
    try { ws.disconnect() } catch (_) {}
    ws.connect()
    ws.startPing()
  }

  // Periodically revalidate auth when we have not heard from the server recently.
  if (!authSyncInFlight && (!lastSyncAt || (now - lastSyncAt) > AUTH_STALE_CHECK_MS)) {
    authSyncInFlight = true
    try {
      sync.markAuthCheck()
      await api.me()
      sync.markAuthOK()
    } catch (e) {
      // request() handles 401 by redirecting; only keep our own fallback for non-401 cases.
      console.warn('auth sync check failed', e)
    } finally {
      authSyncInFlight = false
    }
  }

  // If we are still not synchronized after retries, fail closed.
  if (networkOk && lastSyncAt && (now - lastSyncAt) > AUTO_LOGOUT_STALE_MS) {
    forceClientLogout('This tab lost synchronization with the server. Please sign in again.')
    return
  }

  // Keep the open detail panel converged even if one device misses a WS patch.
  await reconcileSelectedDevice(false)
}

// Handle websocket messages
ws.on(msg => {
  if (msg.type === 'stats_changed') {
    if (api.windowed && !document.hidden) radioWindow.invalidate(msg.device_id)
    return
  }
  if (msg.type === 'stats_update' && (api.windowed || inventoryState !== 'ready')) return
  // Only log non-stats messages to reduce console spam
  if (msg.type !== 'stats_update') {
    console.log('WS received:', msg.type, msg)
  }

  // Record realtime device updates (used by pollDevices to avoid disruptive refreshes)
  if (msg && (msg.type === 'stats_update' || msg.type === 'device_update' || msg.type === 'device_add')) {
    lastRealtimeUpdateAt = Date.now()
  }
  try {
    switch (msg.type) {
      case 'pong':
        // Keepalive acknowledgement; sync tracking is handled in api.js.
        break

      case 'stats_update':
        // Update device in store with new stats
        // Identity: prefer device_id, then device_mac, then device_ip (fallback only)
        const rawStats = msg.data
        const deviceId = msg.device_id
        const deviceMac = msg.device_mac || rawStats?.mac
        const deviceIp = msg.device_ip
        
        // Safety check - skip if no data or no usable identity
        if (!rawStats || (!deviceId && !deviceMac && !deviceIp)) {
          console.warn('WS stats_update missing data or device identity (device_id/device_mac/device_ip)')
          break
        }
        
        // Flatten stats to match device format expected by table.
        // IMPORTANT: treat stats_update as a *patch*. Many error/edge-case updates only
        // include a handful of fields. Never overwrite existing device fields with
        // undefined.
        const updatedDevice = {
          uptime: rawStats.uptime,
          power_time: rawStats.power_time,
          peer_count: rawStats.peer_count,
          temperature: rawStats.temperature?.cpu,
          cpu: rawStats.cpu,
          ram: rawStats.ram,
          interfaces: rawStats.interfaces,
          network: rawStats.network,
          live_stats: rawStats
        }

        Object.assign(updatedDevice, liveStatusPatch(rawStats, msg.timestamp))
        if (rawStats.mac) updatedDevice.mac = rawStats.mac
        if (rawStats.last_error) updatedDevice.last_error = rawStats.last_error

        if (typeof rawStats.last_seen_ts === 'number') updatedDevice.last_seen_ts = rawStats.last_seen_ts

        // Remove any undefined keys so we never clobber existing device state.
        for (const k in updatedDevice) {
          if (updatedDevice[k] === undefined) delete updatedDevice[k]
        }
        
        // Only update hostname if websocket provides one (don't overwrite DB value with empty)
        if (rawStats.hostname) {
          updatedDevice.hostname = rawStats.hostname
        }
        
        // Flatten GPS
        if (rawStats.gps?.fix && (rawStats.gps.lat || rawStats.gps.lon)) {
          updatedDevice.gps_lat = rawStats.gps.lat
          updatedDevice.gps_lon = rawStats.gps.lon
        }
        
        // Flatten radio stats and add full radio objects for detail panel
        // Use signal_combined (MRC computed server-side) for sorting/display
        if (rawStats.wireless?.radio_60ghz) {
          const r60 = rawStats.wireless.radio_60ghz
          updatedDevice.signal_60ghz = r60.signal_combined || r60.signal || null
          updatedDevice.radio_60ghz = r60
          if (r60.capacity) {
            updatedDevice.capacity_60ghz = r60.capacity.combined
          }
        }
        if (rawStats.wireless?.radio_5ghz) {
          const r5 = rawStats.wireless.radio_5ghz
          updatedDevice.signal_5ghz = r5.signal_combined || r5.signal || null
          updatedDevice.radio_5ghz = r5
          if (r5.capacity) {
            updatedDevice.capacity_5ghz = r5.capacity.combined
          }
          if (r5.signal_per_chain) {
            updatedDevice.signal_per_chain = r5.signal_per_chain
          }
        }
        if (rawStats.wireless?.radio_ltu) {
          const rLtu = rawStats.wireless.radio_ltu
          updatedDevice.radio_ltu = rLtu
          // Use server-computed signal values (Go handles RSSI-to-dBm conversion and MRC combining)
          // signal_combined is pre-computed server-side, never compute MRC in JavaScript
          updatedDevice.signal_ltu = rLtu.signal_combined || rLtu.signal || null
          if (rLtu.capacity) {
            updatedDevice.capacity_ltu = rLtu.capacity.combined
          }
        }
        
        // Service uptime from wireless
        if (rawStats.wireless?.service_uptime) {
          updatedDevice.service_uptime = rawStats.wireless.service_uptime
        }
        
        if (rawStats.wireless) {
          updatedDevice.rate_type = rawStats.wireless.rate_type || ''
          updatedDevice.tx_rate = rawStats.wireless.tx_rate
          updatedDevice.rx_rate = rawStats.wireless.rx_rate
        }
        
        // Link score
        if (rawStats.wireless?.link_score) {
          updatedDevice.link_score = rawStats.wireless.link_score
        }
        
        // Wireless config (waveai, auto freq, frame mode, etc)
        if (rawStats.config) {
          updatedDevice.config = rawStats.config
        }
        
        // Only update if we have devices loaded
        if (!store.devices || store.devices.length === 0) {
          console.warn('WS stats_update: no devices in store yet')
          break
        }
        
        const target = store.statsTarget(deviceId, deviceMac, deviceIp, rawStats.old_mac)
        if (!target) break

        // If this is an AP update, propagate peer-derived updates to STA rows.
        // This keeps STA metrics/status fresh in real time without requiring
        // a full /api/devices refresh (which would reset the virtual scroll).
        const applyAPPeerUpdates = (apDevice, useVT) => {
          if (!apDevice || apDevice.role !== 'ap') return

          const apStatus = updatedDevice.status || store.getStatus(apDevice)
          const peers = apStatus === 'online' && Array.isArray(rawStats.peers) ? rawStats.peers : null
          const peerCount = (typeof rawStats.peer_count === 'number') ? rawStats.peer_count : null

          // Nothing to do if we have no peer info and the AP is online.
          if (!peers && peerCount === null && apStatus === 'online') return

          const peerMacs = new Set()

          // Update STAs present in the peer list
          if (peers) {
            for (const peer of peers) {
              if (!peer) continue
              const peerMac = peer.mac ? String(peer.mac).toLowerCase() : ''
              if (!peerMac) continue

              peerMacs.add(peerMac)

              const sta = store.getDeviceByMac(peerMac)
              if (!sta || sta.parent_id !== apDevice.id || sta.managed) continue

              const staUpdate = {
                online: true,
                status: 'online',
                db_status: 'online',
                status_reason: '',
                db_status_reason: '',
              }

              // Basic metrics
              if (typeof peer.distance === 'number') staUpdate.distance = peer.distance
              staUpdate.rate_type = peer.rate_type || ''
              if (typeof peer.tx_rate === 'number') staUpdate.tx_rate = peer.tx_rate
              if (typeof peer.rx_rate === 'number') staUpdate.rx_rate = peer.rx_rate
              if (typeof peer.uptime === 'number') staUpdate.uptime = peer.uptime
              if (typeof peer.power_time === 'number') staUpdate.power_time = peer.power_time
              if (typeof peer.service_uptime === 'number') staUpdate.service_uptime = peer.service_uptime
              if (typeof peer.net_mode === 'string') staUpdate.net_mode = peer.net_mode
              if (typeof peer.carrier_drop === 'number') staUpdate.carrier_drop = peer.carrier_drop

              // AirMAX-style signal fields
              if (typeof peer.signal === 'number') staUpdate.signal_airmax = peer.signal
              // Peer radio snapshots omit absent readings. Clear the old
              // summary so it cannot fill a newly missing downlink.
              if (peer.radio_5ghz || peer.radio_ltu || peer.radio_60ghz || peer.signal != null || peer.remote_signal != null || peer.remote_signal_combined != null) {
                for (const field of remoteSignalFields) staUpdate[field] = peer[field] ?? null
              }

              // GPS
              if (peer.gps) {
                if (typeof peer.gps.lat === 'number') staUpdate.gps_lat = peer.gps.lat
                if (typeof peer.gps.lon === 'number') staUpdate.gps_lon = peer.gps.lon
              }

              // Radio metrics
              const r60 = peer.radio_60ghz
              if (r60) {
                staUpdate.radio_60ghz = r60
                const s = (typeof r60.signal_combined === 'number' && r60.signal_combined !== 0) ? r60.signal_combined : r60.signal
                if (typeof s === 'number') staUpdate.signal_60ghz = s
                if (r60.capacity && typeof r60.capacity.combined === 'number') staUpdate.capacity_60ghz = r60.capacity.combined
              }

              const r5 = peer.radio_5ghz
              if (r5) {
                staUpdate.radio_5ghz = r5
                const s = (typeof r5.signal_combined === 'number' && r5.signal_combined !== 0) ? r5.signal_combined : r5.signal
                if (typeof s === 'number') staUpdate.signal_5ghz = s
                if (r5.capacity && typeof r5.capacity.combined === 'number') staUpdate.capacity_5ghz = r5.capacity.combined
              }

              const rltu = peer.radio_ltu
              if (rltu) {
                staUpdate.radio_ltu = rltu
                const s = (typeof rltu.signal_combined === 'number' && rltu.signal_combined !== 0) ? rltu.signal_combined : rltu.signal
                if (typeof s === 'number') staUpdate.signal_ltu = s
                if (rltu.capacity && typeof rltu.capacity.combined === 'number') staUpdate.capacity_ltu = rltu.capacity.combined
              }

              Object.assign(sta, staUpdate)
              if (useVT) {
                wsBatcher.add(sta.id, staUpdate)
              } else {
                updateDeviceRow(sta.id, sta.ip_address, staUpdate)
              }

                markDeviceRealtime(sta.id)
              if (store.selectedDevice && sta.id === store.selectedDevice) {
                updateDetailPanel(sta)
              }
            }
          }

          // Mark child STAs not currently associated
          const shouldMarkMissing = !!peers || peerCount === 0 || apStatus !== 'online'
          if (!shouldMarkMissing) return

          const children = store.getInventorySTAs(apDevice.id)
          for (const sta of children) {
            const m = sta.mac ? String(sta.mac).toLowerCase() : ''
            if (m && peerMacs.has(m)) continue

            // If we don't have the peer list and peer_count isn't explicitly 0, avoid guessing.
            if (!peers && peerCount !== 0 && apStatus === 'online') continue

            const missingUpdate = { online: false }
            if (apStatus === 'online') {
              missingUpdate.db_status = 'offline'
              missingUpdate.status_reason = 'not_associated'
            } else {
              missingUpdate.db_status = 'unknown'
              missingUpdate.status_reason = `parent_${apStatus}`
            }

            missingUpdate.status = missingUpdate.db_status
            missingUpdate.db_status_reason = missingUpdate.status_reason
            Object.assign(sta, missingUpdate)
            if (useVT) {
              wsBatcher.add(sta.id, missingUpdate)
            } else {
              updateDeviceRow(sta.id, sta.ip_address, missingUpdate)
            }

            markDeviceRealtime(sta.id)
            if (store.selectedDevice && sta.id === store.selectedDevice) {
              updateDetailPanel(sta)
            }
          }
        }

        // Fast path for large datasets: update the device object in place (O(1)) and let
        // the virtual table batcher handle DOM updates. Avoid store.set() per message.
        if (shouldUseVirtualTable()) {
          const oldMac = target.mac
          Object.assign(target, updatedDevice)
          if (target.mac !== oldMac) store.reindexDevices()
          markDeviceRealtime(target.id)
          // Batch DOM updates - flushes after 100ms
          wsBatcher.add(target.id, updatedDevice)

          // If this is an AP update, also update child STAs from the peer list
          applyAPPeerUpdates(target, true)

          // Incremental update of detail panel if this device is selected
          if (store.selectedDevice && target.id === store.selectedDevice) {
            updateDetailPanel(target)
          }
          // Derived views (e.g., Quality) are not row-based; ensure they refresh.
          scheduleAssociationsRefresh('stats_update')
          break
        }

        // Small datasets update immediately from the same identity lookup.
        Object.assign(target, updatedDevice)
        markDeviceRealtime(target.id)
        store.set({ devices: store.devices })
        applyAPPeerUpdates(target, false)
        updateDeviceRow(target.id, deviceIp, updatedDevice)
        // Update counts (cheap operation)
        updateCounts()
        // Refresh aggregate views as well as individual rows.
        scheduleAssociationsRefresh('stats_update')

        // Incremental update of detail panel if this device is selected
        if (store.selectedDevice && target.id === store.selectedDevice) {
          updateDetailPanel(target)
        }
        
        // For map page with GPS changes, just update the marker position (not full re-render)
        // Map updates are handled separately via updateMapMarker if needed
        break
      
    case 'device_update': {
      // Poller-driven metadata updates (e.g., STA roaming parent changes).
      // Historically this handler re-fetched /api/devices, which is extremely expensive
      // on large installs and can trigger HTTP rate limiting. Prefer applying the patch
      // in-place when the message contains an id.

      const patch = msg.data || {}

      // If we don't have an id, fall back to a full refresh (should be rare).
      if (!patch || !patch.id) {
        api.devices().then(newDevices => {
          const devices = Array.isArray(newDevices) ? newDevices : []
          store.set({ devices })
          debouncedRenderTree()
          if (['dashboard', 'devices', 'drilldown'].includes(store.currentPage)) {
            renderCurrentPage()
          }
          updateCounts()
        })
        break
      }

      const dev = store.getDeviceById(patch.id)
      if (!dev) {
        // Unknown id - refresh once to resync.
        api.devices().then(newDevices => {
          const devices = Array.isArray(newDevices) ? newDevices : []
          store.set({ devices })
          debouncedRenderTree()
          if (['dashboard', 'devices', 'drilldown'].includes(store.currentPage)) {
            renderCurrentPage()
          }
          updateCounts()
        })
        break
      }

      const oldIp = dev.ip_address
      const oldParent = dev.parent_id
      const oldManaged = dev.managed
      const oldHostname = dev.hostname
      const oldSite = dev.site_name

      Object.assign(dev, patch)
      Object.assign(radioWindow.display(dev),patch)
      markDeviceRealtime(dev.id)

      // Keep STA child index accurate for the Quality page and other hierarchy views
      const moved = dev.parent_id !== oldParent || dev.managed !== oldManaged
      if (moved) {
        store.invalidateChildIndex()
        scheduleDeviceMembershipRender()
      }

      const hierarchyChanged = moved ||
        (patch.hostname !== undefined && patch.hostname !== oldHostname) ||
        (patch.site_name !== undefined && patch.site_name !== oldSite)

      if (shouldUseVirtualTable()) {
        // Keep IP index correct if the key changed (rare)
        if (patch.ip_address && patch.ip_address !== oldIp) {
          store.reindexDevices()
        }
        // Update any visible row without re-rendering the entire table
        wsBatcher.add(dev.id, patch)
        if (hierarchyChanged) debouncedRenderTree()
        if (store.selectedDevice && dev.id === store.selectedDevice) {
          updateDetailPanel(dev)
        }
        // Derived views (e.g., Quality) may need a re-render even when using virtual tables.
        scheduleAssociationsRefresh('device_update')
        break
      }

      // Non-virtual table: notify listeners + update the specific row.
      store.set({ devices: store.devices })
      updateDeviceRow(dev.id, dev.ip_address || oldIp, patch)
      if (hierarchyChanged) debouncedRenderTree()
      if (store.currentPage === 'drilldown') {
        renderDrilldownBody()
      }
      scheduleAssociationsRefresh('device_update')
      break
    }
      
    case 'device_add':
      // New device discovered - add to list and refresh
      const newDevice = msg.data
      if (newDevice) {
        const currentDevices = store.devices
        
        // Check if already exists (by MAC)
        if (!currentDevices.some(d => d.mac === newDevice.mac)) {
          store.set({ devices: [...currentDevices, newDevice] })
          debouncedRenderTree()
          scheduleDeviceMembershipRender()
          
          // Show toast notification
          const name = newDevice.hostname || newDevice.ip_address || newDevice.mac
          showToast(`Discovered new STA: ${name}`, 'info')
          
          // Update counts
          updateCounts()
        }
      }
      break
      
    case 'job_update':
      // Update job panel with status change
      console.log('WS job_update:', msg.data)
      if (msg.data) {
        updateJobStatus(msg.data)
        updateJobBadge()
        const status = msg.data.status
        const jobId = msg.data.job_id
        // Also show toast for key status changes
        if (status === 'completed') {
          showToast(`Job completed`, 'success')
        } else if (status === 'failed') {
          showToast(`Job failed: ${msg.data.error_message || 'Unknown error'}`, 'error')
        }
      }
      break
      
    case 'job_progress':
      // Update progress bar in job panel
      console.log('WS job_progress:', msg.data)
      if (msg.data) {
        updateJobProgress(msg.data)
        updateJobBadge()
      }
      break
      
    case 'job_event':
      // Add event to job's event log
      console.log('WS job_event:', msg.data)
      if (msg.data) {
        addJobEvent(msg.data)
      }
      break
  }
  } catch (e) {
    console.error('WebSocket handler error:', e)
  }
})

// Incremental update of one device using the canonical dashboard row renderer.
// The tree still gets a tiny targeted patch, but table cells/classes are rebuilt
// from the authoritative in-memory device object in both table modes.
function updateDeviceRow(id, ip, data) {
  const fullDevice = (id !== undefined && id !== null)
    ? store.getDeviceById(id)
    : (ip ? store.getDeviceByIp(ip) : null)

  const statusVal = store.getStatus(fullDevice || data)
  const treeSelector = (id !== undefined && id !== null)
    ? `.tree-node[data-id="${id}"]`
    : (ip ? `.tree-node[data-ip="${ip}"]` : null)

  if (treeSelector) {
    document.querySelectorAll(treeSelector).forEach(node => {
      const statusDot = node.querySelector('.tree-status')
      if (statusDot && !statusDot.classList.contains(statusVal)) {
        statusDot.className = `tree-status ${statusVal}`
      }
      if (data.hostname) {
        const label = node.querySelector('.tree-label')
        if (label && label.textContent !== data.hostname) label.textContent = data.hostname
      }
    })
  }

  if (!fullDevice) return
  refreshDeviceTableRow(fullDevice.id)
  scheduleDashboardOrderUpdate()

  // Directional diagnosis on an AP depends on its STA state, so refresh the
  // parent row as well when a child changes.
  if (fullDevice.parent_id) refreshDeviceTableRow(fullDevice.parent_id)
}

// Incremental update of detail panel - updates values without full re-render
function updateDetailPanel(device) {
  const panel = document.getElementById('detailPanel')
  if (!panel || panel.classList.contains('hidden')) return

  // Re-render the detail panel for the selected device. This keeps identity fields
  // (e.g., firmware) and radio stats in sync with websocket updates.
  const prevScrollTop = panel.scrollTop
  try {
    renderDeviceDetail(panel, device)
  } catch (e) {
    console.warn('updateDetailPanel render error:', e)
    return
  }
  // Preserve scroll position so updates feel smooth while reading.
  panel.scrollTop = prevScrollTop
}

// Update info pane without full re-render
function updateInfoPane(device) {
  const pane = document.querySelector('.device-info-pane')
  if (!pane) return
  
  // Update individual values
  const updateValue = (selector, value) => {
    const el = pane.querySelector(selector)
    if (el) el.textContent = value
  }
  
  // Status
  const statusDot = pane.querySelector('.status-dot')
  if (statusDot) {
    const status = store.getStatus(device)
    statusDot.className = `status-dot ${status}`
    statusDot.title = store.statusExplanation(device)
  }
  
  // Uptime
  const uptime = device.uptime || 0
  const days = Math.floor(uptime / 86400)
  const hours = Math.floor((uptime % 86400) / 3600)
  const mins = Math.floor((uptime % 3600) / 60)
  const uptimeStr = uptime ? `${days}d ${hours}h ${mins}m` : '-'
  pane.querySelectorAll('.info-item').forEach(item => {
    const label = item.querySelector('.info-label')
    const value = item.querySelector('.info-value')
    if (!label || !value) return
    
    const labelText = label.textContent
    switch (labelText) {
      case 'Uptime':
        value.textContent = uptimeStr
        break
      case 'Peers':
        value.textContent = device.peer_count || 0
        break
      case '60GHz Signal':
        if (device.signal_60ghz) {
          value.textContent = `${device.signal_60ghz} dBm`
          const quality = device.radio_60ghz?.signal_quality
          value.className = `info-value ${quality ? `signal-${quality}` : getSignalClass60(device.signal_60ghz)}`
        }
        break
      case '5GHz Signal':
        const sig5 = get5GHzCombined(device)
        if (sig5) {
          value.textContent = `${sig5} dBm`
          const quality = device.radio_5ghz?.signal_quality || device.radio_ltu?.signal_quality
          value.className = `info-value ${quality ? `signal-${quality}` : getSignalClass5(sig5)}`
        }
        break
    }
  })
}

// ============================================
// Unified Signal Quality Thresholds
// ============================================
// All signal quality determinations should use these thresholds
const SIGNAL_THRESHOLDS = {
  // 60GHz (Wave)
  '60ghz': {
    good: -55,    // > -55 dBm
    fair: -65,    // -55 to -65 dBm
    // poor: < -65 dBm
  },
  // 5GHz (Wave backup, LTU, airMAX)
  '5ghz': {
    good: -62,    // > -62 dBm
    fair: -70,    // -62 to -70 dBm
    // poor: < -70 dBm
  }
}

// Get signal quality level: 'good', 'fair', 'poor', or '' if no signal
function getSignalQuality(level, band = '5ghz') {
  if (!level || level === 0) return ''
  const thresholds = SIGNAL_THRESHOLDS[band] || SIGNAL_THRESHOLDS['5ghz']
  if (level > thresholds.good) return 'good'
  if (level > thresholds.fair) return 'fair'
  return 'poor'
}

// Get CSS class for signal level (4-tier for dashboard display)
function getSignalClass(level, band = '5ghz') {
  if (!level || level === 0) return ''
  const thresholds = SIGNAL_THRESHOLDS[band] || SIGNAL_THRESHOLDS['5ghz']
  // 4-tier: excellent (well above good), good, fair, poor
  const excellentOffset = band === '60ghz' ? 5 : 5  // 5dB above good threshold
  if (level >= thresholds.good + excellentOffset) return 'signal-excellent'
  if (level > thresholds.good) return 'signal-good'
  if (level > thresholds.fair) return 'signal-fair'
  return 'signal-poor'
}

// Convenience wrappers for backward compatibility
function getSignalClass60(level) {
  return getSignalClass(level, '60ghz')
}

function getSignalClass5(level) {
  return getSignalClass(level, '5ghz')
}

// Get threshold description for legend display
function getThresholdLabel(band = '5ghz') {
  const t = SIGNAL_THRESHOLDS[band] || SIGNAL_THRESHOLDS['5ghz']
  return {
    good: `>${t.good}`,
    fair: `${t.fair} to ${t.good}`,
    poor: `<${t.fair}`
  }
}

function get5GHzChains(device) {
  if (device.radio_5ghz?.signal_per_chain?.length > 0) return device.radio_5ghz.signal_per_chain
  if (device.radio_ltu?.signal_per_chain?.length > 0) return device.radio_ltu.signal_per_chain
  if (device.signal_per_chain?.length > 0) return device.signal_per_chain
  return []
}

// Get combined 5GHz signal - uses server-computed value (Go handles MRC combining)
// IMPORTANT: Signal combining (MRC) is done server-side in Go to avoid
// repeated Math.pow/log10 calls in JavaScript. This function only retrieves
// the pre-computed value.
function get5GHzCombined(device) {
  // Prefer signal_combined (pre-computed by Go using MRC formula)
  if (device.radio_5ghz?.signal_combined) return device.radio_5ghz.signal_combined
  if (device.radio_ltu?.signal_combined) return device.radio_ltu.signal_combined
  // Fallback to legacy signal fields if signal_combined not present
  return device.signal_5ghz || device.signal_ltu || device.signal_airmax || 0
}

// Show login page
function showLoginPage() {
  inventoryRequest?.abort()
  radioWindow.clear()
  disposeMap()
  cleanupVirtualTable()
  updateBodyPageClass(null)
  const main = document.getElementById('app')
  main.innerHTML = `
    <div class="login-page">
      <div class="login-container">
        <div class="login-logo">
          <img src="waveControl_wordmark.svg" alt="waveControl" />
        </div>
        <div class="login-box">
          <div class="form-group">
            <label>Username</label>
            <input type="text" id="loginUsername" placeholder="Username" autocomplete="username" />
          </div>
          <div class="form-group">
            <label>Password</label>
            <input type="password" id="loginPassword" placeholder="password" autocomplete="current-password" />
          </div>
          <button class="login-btn" id="loginBtn">SIGN IN</button>
          <div class="login-error" id="loginError"></div>
        </div>
      </div>
      <footer class="login-footer">
        <span>waveControl &copy; ${new Date().getFullYear()}</span>
      </footer>
    </div>
  `
  
  const loginBtn = document.getElementById('loginBtn')
  const loginError = document.getElementById('loginError')
  const usernameInput = document.getElementById('loginUsername')
  const passwordInput = document.getElementById('loginPassword')
  
  let loginInProgress = false
  
  async function doLogin() {
    // Prevent double submission
    if (loginInProgress) return
    
    const username = usernameInput.value.trim()
    const password = passwordInput.value
    
    if (!username || !password) {
      loginError.textContent = 'Enter username and password'
      return
    }
    
    loginInProgress = true
    loginBtn.disabled = true
    loginBtn.textContent = 'SIGNING IN...'
    loginError.textContent = ''
    
    try {
      await api.login(username, password)
    } catch (e) {
      loginError.textContent = e.message || 'Login failed'
      loginBtn.disabled = false
      loginBtn.textContent = 'SIGN IN'
      loginInProgress = false
      return
    }
	    
	    // Force a full re-bootstrap so all pages start from fresh API data and
	    // no in-memory/UI state leaks across sessions.
	    loginBtn.textContent = 'Loading…'
	    location.reload()
	    return
  }
  
  loginBtn.addEventListener('click', doLogin)
  passwordInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !loginInProgress) doLogin()
  })
  usernameInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') passwordInput.focus()
  })
  
  usernameInput.focus()
}

// Update status counts in header
function updateCounts() {
  if (inventoryState !== 'ready') return
  const { counts, unknownTitle } = store.statusSummary
  document.getElementById('countOnline').textContent = counts.online
  document.getElementById('countOffline').textContent = counts.offline
  const unknown = document.getElementById('countUnknown')
  unknown.textContent = counts.unknown
  unknown.parentElement.title = unknownTitle
  document.getElementById('filterUnknown').setAttribute('aria-description', unknownTitle)
}

// ===== Live Updates for Derived Pages =====
// Some pages (notably Quality/Associations) are derived/aggregated views over the
// underlying per-device state. The WebSocket updates the store, but those pages
// must re-render their derived view to avoid stale UI.
//
// IMPORTANT: We debounce these re-renders and preserve scroll position to avoid
// the "jumping"/"refresh" feel.
let __assocDirty = false
let __assocRefreshTimer = null
let __assocLastRefreshAt = 0

function scheduleAssociationsRefresh() {
  const state = store.getState()
  if (state.currentPage !== 'associations') return

  __assocDirty = true
  if (__assocRefreshTimer) return

  // Rendering the Quality view can be expensive on large installs.
  // Keep it "live" while open, but clamp refresh frequency.
  const now = Date.now()
  const minIntervalMs = 2000
  const delay = Math.max(200, minIntervalMs - (now - __assocLastRefreshAt))

  __assocRefreshTimer = setTimeout(() => {
    __assocRefreshTimer = null
    if (!__assocDirty) return
    __assocDirty = false
    if (store.getState().currentPage !== 'associations') return

	    // Preserve scroll for both the main app container and the Quality tab content
	    // (depending on CSS/layout, either may be the active scroll container).
	    const appEl = document.getElementById('app')
	    const assocEl = document.getElementById('assocTabContent')
	    const prevAppScroll = appEl ? appEl.scrollTop : 0
	    const prevAssocScroll = assocEl ? assocEl.scrollTop : 0
    try {
      renderAssociationsContent()
    } finally {
	      if (appEl) appEl.scrollTop = prevAppScroll
	      if (assocEl) assocEl.scrollTop = prevAssocScroll
      __assocLastRefreshAt = Date.now()
    }
  }, delay)
}

// ===== Ultra Debug UI =====
const ultraBtn = document.getElementById('ultraBtn')
const ultraModal = document.getElementById('ultraDebugModal')
const ultraCloseBtn = document.getElementById('ultraCloseBtn')
const ultraCloseX = document.getElementById('closeUltraDebug')
const ultraTargetSelect = document.getElementById('ultraTargetSelect')
const ultraEntriesEl = document.getElementById('ultraDebugEntries')
const ultraMetaEl = document.getElementById('ultraDebugMeta')
const ultraTailInput = document.getElementById('ultraTail')
const ultraAutoRefresh = document.getElementById('ultraAutoRefresh')
const ultraRefreshBtn = document.getElementById('ultraRefreshBtn')
const ultraClearBtn = document.getElementById('ultraClearBtn')
const ultraDisableBtn = document.getElementById('ultraDisableBtn')
const ultraDownloadBtn = document.getElementById('ultraDownloadBtn')
const ultraTabPretty = document.getElementById('ultraTabPretty')
const ultraTabRaw = document.getElementById('ultraTabRaw')
const ultraRawTextarea = document.getElementById('ultraDebugRaw')
const ultraCopyBtn = document.getElementById('ultraCopyBtn')

const ultraState = {
  buffers: [],
  targets: [],
  currentTargetId: '',
  modalOpen: false,
  refreshTimer: null,
  view: 'pretty', // 'pretty' | 'raw'
  lastLoaded: null, // { target, deviceSnap, hostSnap, combined }
  rawJSON: '',
  loading: false,
  lastRenderKey: null,
  lastEntrySigs: null,
}

function formatBytes(n) {
  const b = Number(n) || 0
  if (b < 1024) return b + ' B'
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB'
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB'
  return (b / (1024 * 1024 * 1024)).toFixed(1) + ' GB'
}

function parseTime(v) {
  const t = Date.parse(v)
  return isNaN(t) ? 0 : t
}

function ultraEntrySig(e) {
  // A stable-ish signature used for change detection and restoring UI state.
  return `${e?.time || ''}|${e?.type || ''}|${e?.query?.method || ''}|${e?.query?.url || ''}|${e?.response?.status || ''}|${e?.error || ''}|${e?._scope || ''}`
}

function ultraRenderKey(targetId, entries) {
  const count = Array.isArray(entries) ? entries.length : 0
  const first = count ? ultraEntrySig(entries[0]) : ''
  const last = count ? ultraEntrySig(entries[count - 1]) : ''
  return { targetId: String(targetId || ''), count, first, last }
}

function sameUltraRenderKey(a, b) {
  if (!a || !b) return false
  return a.targetId === b.targetId && a.count === b.count && a.first === b.first && a.last === b.last
}

function buildUltraTargets(buffers) {
  const deviceBufByID = new Map()
  const hostBufByHost = new Map()

  buffers.forEach(b => {
    if (!b || !b.kind) return
    if (b.kind === 'device' && b.device_id) deviceBufByID.set(Number(b.device_id), b)
    if (b.kind === 'host' && b.host) hostBufByHost.set(String(b.host), b)
  })

  const targets = []

  // Device-scoped buffers (these are what the UI toggles from the dashboard)
  for (const [id, buf] of deviceBufByID.entries()) {
    const device = store.getDeviceById ? store.getDeviceById(id) : store.devices.find(d => d.id === id)
    const host = device?.ip_address ? String(device.ip_address) : ''
    const hostBuf = host ? hostBufByHost.get(host) : null
    if (host) hostBufByHost.delete(host)

    const name = device?.hostname || device?.name || device?.ssid || device?.ip_address || `Device ${id}`
    const label = host ? `${name} (${host})` : `${name} (#${id})`
    targets.push({
      id: `dev:${id}`,
      mode: 'device',
      device_id: id,
      host,
      deviceBufKey: buf.key,
      hostBufKey: hostBuf?.key || '',
      label,
    })
  }

  // Host-only buffers (not tied to a known device id)
  for (const [host, buf] of hostBufByHost.entries()) {
    const device = store.getDeviceByIp(host)
    const name = device?.hostname || device?.name
    const label = name ? `${host} (${name})` : host
    targets.push({
      id: `host:${host}`,
      mode: 'host',
      host,
      hostBufKey: buf.key,
      label: `Host ${label}`,
    })
  }

  targets.sort((a, b) => a.label.localeCompare(b.label))
  return targets
}

function updateUltraBadgeFromBuffers(buffers) {
  const countEl = document.getElementById('countUltra')
  if (!ultraBtn || !countEl) return
  // Count *targets* (one per enabled device buffer, plus any host-only buffers).
  // This avoids double-counting when we enable both device+host capture for the same AP.
  const total = buildUltraTargets(buffers).length
  if (total > 0) {
    ultraBtn.classList.remove('hidden')
    countEl.textContent = String(total)
  } else {
    ultraBtn.classList.add('hidden')
    countEl.textContent = '0'
  }
}

async function refreshUltraDebugBadge() {
  if (!ultraBtn) return
  try {
    const resp = await api.ultraDebugList()
    const buffers = Array.isArray(resp?.buffers) ? resp.buffers : []
    ultraState.buffers = buffers
    updateUltraBadgeFromBuffers(buffers)

    // Mark devices with Ultra Debug enabled so context menus are accurate after a refresh
    try {
      // ListUltraDebug only returns buffers that are currently enabled.
      // (There is no separate "enabled" flag in the payload.)
      const enabledDeviceIds = new Set(buffers.filter(b => b?.kind === 'device' && b.device_id != null).map(b => String(b.device_id)))
      const enabledHosts = new Set(buffers.filter(b => b?.kind === 'host' && b.host).map(b => String(b.host)))
      if (Array.isArray(store.devices)) {
        for (const d of store.devices) {
          const id = d?.id != null ? String(d.id) : ''
          const ip = d?.ip_address ? String(d.ip_address) : ''
          d.ultra_debug = (id && enabledDeviceIds.has(id)) || (ip && enabledHosts.has(ip))
        }
      }
    } catch (_) {
      // Ignore ultra debug state mapping errors
    }

    // Refresh modal target list if it's open.
    if (ultraState.modalOpen) {
      ultraState.targets = buildUltraTargets(buffers)
      renderUltraTargetSelect(true)
    }
  } catch (e) {
    // If the API isn't configured or we lost auth, hide the badge.
    ultraBtn.classList.add('hidden')
  }
}

function renderUltraTargetSelect(preserveSelection) {
  if (!ultraTargetSelect) return
  const prev = preserveSelection ? (ultraTargetSelect.value || ultraState.currentTargetId) : ''
  ultraTargetSelect.innerHTML = ''

  if (!ultraState.targets.length) {
    const opt = document.createElement('option')
    opt.value = ''
    opt.textContent = 'No enabled ultra debug buffers'
    ultraTargetSelect.appendChild(opt)
    ultraTargetSelect.disabled = true
    if (ultraDownloadBtn) ultraDownloadBtn.disabled = true
    updateUltraActionButtons(null)
    return
  }

  ultraTargetSelect.disabled = false
  if (ultraDownloadBtn) ultraDownloadBtn.disabled = false

  ultraState.targets.forEach(t => {
    const opt = document.createElement('option')
    opt.value = t.id
    opt.textContent = t.label
    ultraTargetSelect.appendChild(opt)
  })

  if (prev && ultraState.targets.some(t => t.id === prev)) {
    ultraTargetSelect.value = prev
  } else {
    ultraTargetSelect.value = ultraState.targets[0].id
  }
  ultraState.currentTargetId = ultraTargetSelect.value
  updateUltraActionButtons()
}

function mergeUltraLogs(deviceSnap, hostSnap) {
  const combined = []
  const rawDevice = Array.isArray(deviceSnap?.log) ? deviceSnap.log : []
  const rawHost = Array.isArray(hostSnap?.log) ? hostSnap.log : []

  rawDevice.forEach(e => combined.push({ ...e, _scope: 'device' }))
  rawHost.forEach(e => combined.push({ ...e, _scope: 'host' }))

  combined.sort((a, b) => parseTime(a?.time) - parseTime(b?.time))

  // De-dupe identical entries if both buffers captured the same request.
  const out = []
  const seen = new Set()
  for (const e of combined) {
    const sig = `${e?.time}|${e?.type}|${e?.query?.method}|${e?.query?.url}|${e?.response?.status}|${e?.error || ''}`
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push(e)
  }
  return { combined: out, rawDevice, rawHost }
}



function escapeCodeHTML(str) {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function syntaxHighlightJson(jsonStr) {
  // Minimal syntax highlighting for JSON strings.
  // Returns SAFE HTML (escapes &,<,>) with spans for token types.
  const json = escapeCodeHTML(jsonStr)
  // Matches: strings (optionally keys), booleans/null, numbers
  const reTok = /("(\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g
  return json.replace(reTok, (match) => {
    let cls = 'json-number'
    if (match[0] === '"') {
      cls = match.endsWith(':') ? 'json-key' : 'json-string'
    } else if (match === 'true' || match === 'false') {
      cls = 'json-boolean'
    } else if (match === 'null') {
      cls = 'json-null'
    }
    return `<span class="${cls}">${match}</span>`
  })
}

function buildUltraExportObject(loaded) {
  if (!loaded?.target) return null
  const t = loaded.target
  const base = {
    generated_at: new Date().toISOString(),
  }

  if (t.mode === 'host') {
    return {
      ...base,
      host: t.host,
      host_log: Array.isArray(loaded.rawHost) ? loaded.rawHost : (Array.isArray(loaded.hostSnap?.log) ? loaded.hostSnap.log : []),
    }
  }

  return {
    ...base,
    device_id: t.device_id,
    host: t.host,
    device_log: Array.isArray(loaded.rawDevice) ? loaded.rawDevice : [],
    host_log: Array.isArray(loaded.rawHost) ? loaded.rawHost : [],
    combined_log: Array.isArray(loaded.combined)
      ? loaded.combined.map(e => {
          const c = { ...e }
          delete c._scope
          return c
        })
      : [],
  }
}

function refreshUltraRawView() {
  const exportObj = buildUltraExportObject(ultraState.lastLoaded)
  ultraState.rawJSON = exportObj ? JSON.stringify(exportObj, null, 2) : ''
  if (ultraRawTextarea && ultraState.view === 'raw') {
    const prevTop = ultraRawTextarea.scrollTop
    const prevLeft = ultraRawTextarea.scrollLeft
    ultraRawTextarea.value = ultraState.rawJSON || ''
    // Preserve scroll position during auto-refresh.
    ultraRawTextarea.scrollTop = prevTop
    ultraRawTextarea.scrollLeft = prevLeft
  }
}

function setUltraView(view) {
  ultraState.view = view === 'raw' ? 'raw' : 'pretty'

  // Tabs
  ultraTabPretty?.classList.toggle('active', ultraState.view === 'pretty')
  ultraTabRaw?.classList.toggle('active', ultraState.view === 'raw')

  // Panes
  if (ultraEntriesEl) ultraEntriesEl.classList.toggle('hidden', ultraState.view !== 'pretty')
  if (ultraRawTextarea) ultraRawTextarea.classList.toggle('hidden', ultraState.view !== 'raw')

  if (ultraState.view === 'raw') {
    refreshUltraRawView()
    if (ultraRawTextarea) ultraRawTextarea.scrollTop = 0
  }
}
function renderUltraEntries(entries, opts = {}) {
  if (!ultraEntriesEl) return

  const preserve = !!opts.preserve
  const prevTop = preserve ? ultraEntriesEl.scrollTop : 0
  const atBottom = preserve
    ? (ultraEntriesEl.scrollTop + ultraEntriesEl.clientHeight >= ultraEntriesEl.scrollHeight - 24)
    : false

  // Precompute stable signatures for incremental updates.
  const newEntries = Array.isArray(entries) ? entries : []
  const newSigs = newEntries.map(ultraEntrySig)

  // Fast-path: if the new list is an append-only extension of the previous list,
  // only append new rows instead of rebuilding the entire DOM.
  const prevSigs = Array.isArray(ultraState.lastEntrySigs) ? ultraState.lastEntrySigs : null
  const existingCount = preserve ? ultraEntriesEl.querySelectorAll('details.ultra-entry').length : 0
  const canAppend = preserve && prevSigs && existingCount === prevSigs.length && newSigs.length >= prevSigs.length
  if (canAppend) {
    let prefixOK = true
    for (let i = 0; i < prevSigs.length; i++) {
      if (newSigs[i] !== prevSigs[i]) { prefixOK = false; break }
    }
    if (prefixOK) {
      if (newSigs.length === prevSigs.length) {
        // No changes.
        return
      }
      // Append only the new entries.
      const start = prevSigs.length
      const html = newEntries.slice(start).map((e) => {
        const t = e?.time ? new Date(e.time) : null
        const timeStr = t && !isNaN(t.getTime()) ? t.toLocaleString() : (e?.time || '')
        const method = e?.query?.method || ''
        const url = e?.query?.url || ''
        const status = e?.response?.status || 0
        const err = e?.error || ''
        const statusText = err ? 'ERR' : (status ? String(status) : '-')
        const ok = !err && status && status < 400
        const statusClass = ok ? 'ok' : 'err'
        const scope = (e?._scope || '').toUpperCase()
        const dur = typeof e?.duration_ms === 'number' ? e.duration_ms : ''
        const typ = e?.type || ''

        const clean = { ...e }
        delete clean._scope
        const pretty = JSON.stringify(clean, null, 2)
        const summary = `${scope} ${method} ${url}`.trim()
        const sig = ultraEntrySig(e)

        return `
          <details class="ultra-entry" data-sig="${escapeAttr(sig)}">
            <summary>
              <span class="ultra-status ${statusClass}">${escapeHTML(statusText)}</span>
              <span>${escapeHTML(timeStr)}</span>
              <span>${escapeHTML(typ)}</span>
              <span>${escapeHTML(summary)}</span>
              <span>${dur !== '' ? escapeHTML(String(dur) + 'ms') : ''}</span>
            </summary>
            <pre class="json">${syntaxHighlightJson(pretty)}</pre>
          </details>
        `
      }).join('')

      // If the viewer is empty for some reason, fall back to rebuild.
      if (existingCount === 0) {
        // fall through to rebuild below
      } else {
        ultraEntriesEl.insertAdjacentHTML('beforeend', html)
        ultraState.lastEntrySigs = newSigs
        if (atBottom) ultraEntriesEl.scrollTop = ultraEntriesEl.scrollHeight
        return
      }
    }
  }

  // Preserve open <details> blocks by signature.
  const openSigs = new Set()
  if (preserve) {
    ultraEntriesEl.querySelectorAll('details.ultra-entry[open]').forEach(d => {
      const sig = d.getAttribute('data-sig') || ''
      if (sig) openSigs.add(sig)
    })
  }

  if (!Array.isArray(entries) || entries.length === 0) {
    ultraEntriesEl.innerHTML = '<div class="empty">No entries yet.</div>'
    ultraState.lastEntrySigs = []
    return
  }

  ultraEntriesEl.innerHTML = entries.map((e) => {
    const t = e?.time ? new Date(e.time) : null
    const timeStr = t && !isNaN(t.getTime()) ? t.toLocaleString() : (e?.time || '')
    const method = e?.query?.method || ''
    const url = e?.query?.url || ''
    const status = e?.response?.status || 0
    const err = e?.error || ''
    const statusText = err ? 'ERR' : (status ? String(status) : '-')
    const ok = !err && status && status < 400
    const statusClass = ok ? 'ok' : 'err'
    const scope = (e?._scope || '').toUpperCase()
    const dur = typeof e?.duration_ms === 'number' ? e.duration_ms : ''
    const typ = e?.type || ''

    const clean = { ...e }
    delete clean._scope
    const pretty = JSON.stringify(clean, null, 2)
    const summary = `${scope} ${method} ${url}`.trim()

    const sig = ultraEntrySig(e)

    return `
      <details class="ultra-entry" data-sig="${escapeAttr(sig)}">
        <summary>
          <span class="ultra-status ${statusClass}">${escapeHTML(statusText)}</span>
          <span>${escapeHTML(timeStr)}</span>
          <span>${escapeHTML(typ)}</span>
          <span>${escapeHTML(summary)}</span>
          <span>${dur !== '' ? escapeHTML(String(dur) + 'ms') : ''}</span>
        </summary>
        <pre class="json">${syntaxHighlightJson(pretty)}</pre>
      </details>
    `
  }).join('')

  if (preserve && openSigs.size) {
    ultraEntriesEl.querySelectorAll('details.ultra-entry').forEach(d => {
      const sig = d.getAttribute('data-sig') || ''
      if (sig && openSigs.has(sig)) d.open = true
    })
  }

  ultraState.lastEntrySigs = newSigs

  if (preserve) {
    if (atBottom) {
      ultraEntriesEl.scrollTop = ultraEntriesEl.scrollHeight
    } else {
      ultraEntriesEl.scrollTop = prevTop
    }
  }
}

async function loadUltraDebugTarget(opts = {}) {
  if (ultraState.loading) return
  if (!ultraTargetSelect) return
  const targetId = ultraTargetSelect.value
  ultraState.currentTargetId = targetId
  const target = ultraState.targets.find(t => t.id === targetId)
  if (!target) return

  const silent = !!opts.silent
  const force = !!opts.force
  const prevTargetId = ultraState.lastLoaded?.target?.id || ''
  const targetChanged = String(prevTargetId) !== String(target.id)

  const tail = Math.max(1, Math.min(5000, parseInt(ultraTailInput?.value || '500', 10) || 500))

  // Don't blank out the viewer on auto-refresh; it causes jarring resets.
  if (!silent && ultraEntriesEl && (targetChanged || !ultraState.lastLoaded)) {
    ultraEntriesEl.innerHTML = '<div class="loading">Loading...</div>'
  }
  ultraState.loading = true

  if (ultraRefreshBtn) ultraRefreshBtn.disabled = true

  try {
    let deviceSnap = null
    let hostSnap = null

    if (target.mode === 'device') {
      try {
        deviceSnap = await api.ultraDebugDevice(target.device_id, tail)
      } catch (e) {
        // ok
      }
      if (target.host) {
        try {
          hostSnap = await api.ultraDebugHost(target.host, tail)
        } catch (e) {
          // ok
        }
      }
    } else if (target.mode === 'host') {
      hostSnap = await api.ultraDebugHost(target.host, tail)
    }

    const merged = mergeUltraLogs(deviceSnap, hostSnap)

    const newKey = ultraRenderKey(target.id, merged.combined)
    const changed = force || targetChanged || !sameUltraRenderKey(newKey, ultraState.lastRenderKey)

    ultraState.lastLoaded = {
      target,
      deviceSnap,
      hostSnap,
      combined: merged.combined,
      rawDevice: merged.rawDevice,
      rawHost: merged.rawHost,
    }

    ultraState.lastRenderKey = newKey

    refreshUltraRawView()

    if (ultraMetaEl) {
      const parts = []
      if (deviceSnap && deviceSnap.kind === 'device') {
        parts.push(`Device: ${deviceSnap.entries} entries, ${formatBytes(deviceSnap.bytes)}, updated ${new Date(deviceSnap.updated).toLocaleString()}`)
      }
      if (hostSnap && hostSnap.kind === 'host') {
        parts.push(`Host: ${hostSnap.entries} entries, ${formatBytes(hostSnap.bytes)}, updated ${new Date(hostSnap.updated).toLocaleString()}`)
      }
      if (parts.length === 0) {
        parts.push('No data (buffer not enabled or no entries yet).')
      }
      ultraMetaEl.textContent = parts.join('  |  ')
    }

    if (changed) {
      renderUltraEntries(merged.combined, { preserve: !targetChanged })
    }
  } catch (e) {
    if (ultraEntriesEl) ultraEntriesEl.innerHTML = `<div class="error">${escapeHTML(e.message)}</div>`
  } finally {
    ultraState.loading = false
    if (ultraRefreshBtn) ultraRefreshBtn.disabled = false
  }
}

function openUltraDebugModal() {
  if (!ultraModal) return
  ultraModal.classList.remove('hidden')
  ultraState.modalOpen = true
  setUltraView(ultraState.view || 'pretty')
  // Pull latest list/targets before rendering.
  refreshUltraDebugBadge().then(() => {
    ultraState.targets = buildUltraTargets(ultraState.buffers)
    renderUltraTargetSelect(true)
    loadUltraDebugTarget()
  })

  // Start auto-refresh timer (kept lightweight by tail limiting)
  if (ultraState.refreshTimer) clearInterval(ultraState.refreshTimer)
  ultraState.refreshTimer = setInterval(() => {
    if (!ultraState.modalOpen) return
    if (ultraAutoRefresh && !ultraAutoRefresh.checked) return
    // Silent refresh avoids jarring UI resets while keeping the log view current.
    loadUltraDebugTarget({ silent: true })
  }, 2000)
}

function closeUltraDebugModal() {
  if (!ultraModal) return
  ultraModal.classList.add('hidden')
  ultraState.modalOpen = false
  if (ultraState.refreshTimer) {
    clearInterval(ultraState.refreshTimer)
    ultraState.refreshTimer = null
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function downloadUltraCurrent() {
  const loaded = ultraState.lastLoaded
  if (!loaded?.target) return

  try {
    const exportObj = buildUltraExportObject(loaded)
    if (!exportObj) {
      showToast('Nothing to download yet.', 'warning')
      return
    }
    const jsonText = JSON.stringify(exportObj, null, 2)
    const blob = new Blob([jsonText], { type: 'application/json' })

    const t = loaded.target
    if (t.mode === 'host') {
      const safeHost = (t.host || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '_')
      downloadBlob(blob, `wavecontrol-ultra-host-${safeHost}.json`)
      return
    }

    const safeHost = (t.host || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '_')
    downloadBlob(blob, `wavecontrol-ultra-${t.device_id}-${safeHost}.json`)
  } catch (e) {
    showToast('Download failed: ' + e.message, 'error')
  }
}


function getCurrentUltraTarget() {
  const targetId = ultraTargetSelect?.value
  if (!targetId) return ultraState.lastLoaded?.target || null
  return ultraState.targets.find(t => t.id === targetId) || ultraState.lastLoaded?.target || null
}

function updateUltraActionButtons() {
  const t = getCurrentUltraTarget()
  if (!ultraClearBtn || !ultraDisableBtn) return
  if (!t) {
    ultraClearBtn.disabled = true
    ultraDisableBtn.disabled = true
    ultraClearBtn.textContent = "Clear"
    ultraDisableBtn.textContent = "Disable"
    return
  }
  ultraClearBtn.disabled = false
  ultraDisableBtn.disabled = false
  if (t.mode === "host") {
    ultraClearBtn.textContent = "Clear Host"
    ultraDisableBtn.textContent = "Disable Host"
    ultraClearBtn.title = "Clear captured requests/responses for this host"
    ultraDisableBtn.title = "Stop capturing requests/responses for this host"
    return
  }
  ultraClearBtn.textContent = "Clear"
  ultraDisableBtn.textContent = "Disable"
  ultraClearBtn.title = "Clear captured requests/responses for this device and its host"
  ultraDisableBtn.title = "Stop capturing requests/responses for this device and its host"
}

async function clearUltraCurrent() {
  const t = getCurrentUltraTarget()
  if (!t) {
    showToast("No ultra debug buffer selected.", "warning")
    return
  }
  try {
    if (t.mode === "host") {
      await api.clearUltraDebugHost(t.host)
    } else {
      await api.clearUltraDebugDevice(t.device_id)
      if (t.host) await api.clearUltraDebugHost(t.host)
    }
    showToast("Ultra debug buffer cleared.", "success")
    await loadUltraDebugTarget({ force: true, preserveScroll: true })
  } catch (e) {
    showToast("Clear failed: " + e.message, "error")
  }
}

async function disableUltraCurrent() {
  const t = getCurrentUltraTarget()
  if (!t) {
    showToast("No ultra debug buffer selected.", "warning")
    return
  }
  try {
    if (t.mode === "host") {
      await api.setUltraDebugHost(t.host, false)
    } else {
      await api.setUltraDebugDevice(t.device_id, false)
      if (t.host) await api.setUltraDebugHost(t.host, false)
    }
    showToast("Ultra debug disabled.", "success")
    await refreshUltraDebugBadge()
    ultraState.targets = buildUltraTargets(ultraState.buffers)
    renderUltraTargetSelect(true)
    updateUltraActionButtons()
    if (ultraState.targets.length === 0) {
      closeUltraDebugModal()
      return
    }
    await loadUltraDebugTarget({ force: true, preserveScroll: true })
  } catch (e) {
    showToast("Disable failed: " + e.message, "error")
  }
}

// Wire UI events
ultraBtn?.addEventListener('click', (e) => {
  e.preventDefault()
  openUltraDebugModal()
})
ultraCloseBtn?.addEventListener('click', closeUltraDebugModal)
ultraCloseX?.addEventListener('click', closeUltraDebugModal)
ultraRefreshBtn?.addEventListener('click', () => loadUltraDebugTarget({ force: true }))
ultraClearBtn?.addEventListener('click', clearUltraCurrent)
ultraDisableBtn?.addEventListener('click', disableUltraCurrent)
ultraTargetSelect?.addEventListener('change', () => {
  updateUltraActionButtons()
  loadUltraDebugTarget({ force: true })
})
ultraTailInput?.addEventListener('change', () => loadUltraDebugTarget({ force: true }))
ultraDownloadBtn?.addEventListener('click', downloadUltraCurrent)
ultraTabPretty?.addEventListener('click', () => setUltraView('pretty'))
ultraTabRaw?.addEventListener('click', () => setUltraView('raw'))
ultraCopyBtn?.addEventListener('click', async () => {
  try {
    const text = ultraState.rawJSON || ''
    if (!text) {
      showToast('Nothing to copy yet.', 'warning')
      return
    }
    await navigator.clipboard.writeText(text)
    showToast('Copied ultra debug JSON.', 'success')
  } catch (e) {
    showToast('Copy failed: ' + e.message, 'error')
  }
})




// ===== Alerts Page =====
const ALERT_METRIC_OPTIONS = [
  { value: 'offline_duration', label: 'Offline duration', unit: 'seconds', help: 'Time since an unreachable device was last seen.' },
  { value: 'signal_5ghz', label: '5 GHz signal', unit: 'dBm', help: 'Primary receive signal when the radio or its access point reports a 5 GHz channel. Unknown frequencies are skipped.' },
  { value: 'signal_6ghz', label: '6 GHz signal', unit: 'dBm', help: 'True 6 GHz MLO receive signal; a second MLO5 radio is excluded.' },
  { value: 'signal_60ghz', label: '60 GHz signal', unit: 'dBm', help: '60 GHz receive signal when that radio is present.' },
  { value: 'signal_ltu', label: 'LTU signal', unit: 'dBm', help: 'LTU receive signal when that radio is present.' },
  { value: 'cpu', label: 'CPU usage', unit: '%', help: 'Current device CPU utilization.' },
  { value: 'temperature', label: 'CPU temperature', unit: '°C', help: 'Reported CPU temperature.' },
  { value: 'ram', label: 'RAM usage', unit: '%', help: 'Current device memory utilization.' },
  { value: 'capacity', label: '60 GHz capacity', unit: 'Mbps', help: 'Combined estimated 60 GHz link capacity.' },
  { value: 'peer_count', label: 'AP peer count', unit: 'peers', help: 'Number of currently associated subscribers reported by an AP.' },
  { value: 'link_score', label: 'Downlink score', unit: '', help: 'Reported downlink score for Wave links.' },
  { value: 'interference', label: 'Maximum interference airtime', unit: '%', help: 'Highest reported interference utilization across the device radios.' },
  { value: 'chain_imbalance', label: 'Maximum chain imbalance', unit: 'dB', help: 'Largest valid per-chain receive-signal spread reported by any radio.' },
  { value: 'gps_sync', label: 'GPS synchronization', unit: 'state', help: 'Numeric state: 1 when synchronized, 0 when a live GPS-sync state is present but not synchronized.' },
]

const ALERT_OPERATOR_OPTIONS = [
  { value: 'lt', label: '<' },
  { value: 'lte', label: '<=' },
  { value: 'gt', label: '>' },
  { value: 'gte', label: '>=' },
  { value: 'eq', label: '=' },
  { value: 'ne', label: '!=' },
]

const ALERT_CHANNEL_OPTIONS = [
  { value: 'email', label: 'Email', description: 'SMTP message to rule recipients.' },
  { value: 'webhook', label: 'Webhook', description: 'JSON POST to this rule’s public HTTP(S) endpoint.' },
  { value: 'zabbix', label: 'Zabbix', description: 'wavecontrol.alert via the configured Zabbix sender endpoint.' },
  { value: 'sysmon', label: 'sysmon-web', description: 'Pinned-TLS CRITICAL/WARNING/OK alerter protocol.' },
]

const ALERT_PRESETS = [
  {
    key: 'host_down',
    title: 'AP down',
    description: 'Critical after an alertable AP has been unreachable for 3 minutes.',
    rule: { name: 'AP down', metric: 'offline_duration', operator: 'gte', threshold: 180, duration_seconds: 0, severity: 'critical', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'ap', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'weak_5ghz',
    title: 'Weak 5 GHz signal',
    description: 'Warning when an alertable 5 GHz STA remains below -70 dBm for 2 minutes.',
    rule: { name: 'Weak 5 GHz signal', metric: 'signal_5ghz', operator: 'lt', threshold: -70, duration_seconds: 120, severity: 'warning', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'sta', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'weak_6ghz',
    title: 'Weak 6 GHz signal',
    description: 'Warning when a Wave MLO6 STA remains below -70 dBm for 2 minutes.',
    rule: { name: 'Weak 6 GHz signal', metric: 'signal_6ghz', operator: 'lt', threshold: -70, duration_seconds: 120, severity: 'warning', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'sta', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'weak_60ghz',
    title: 'Weak 60 GHz signal',
    description: 'Warning when a 60 GHz link remains below -65 dBm for 2 minutes.',
    rule: { name: 'Weak 60 GHz signal', metric: 'signal_60ghz', operator: 'lt', threshold: -65, duration_seconds: 120, severity: 'warning', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'all', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'weak_ltu',
    title: 'Weak LTU signal',
    description: 'Warning when an LTU STA remains below -70 dBm for 2 minutes.',
    rule: { name: 'Weak LTU signal', metric: 'signal_ltu', operator: 'lt', threshold: -70, duration_seconds: 120, severity: 'warning', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'sta', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'high_cpu',
    title: 'High CPU',
    description: 'Warning when a radio stays above 90% CPU for 3 minutes.',
    rule: { name: 'High CPU', metric: 'cpu', operator: 'gt', threshold: 90, duration_seconds: 180, severity: 'warning', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'all', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'high_temp',
    title: 'High temperature',
    description: 'Critical when CPU temperature stays above 85 °C for 3 minutes.',
    rule: { name: 'High temperature', metric: 'temperature', operator: 'gt', threshold: 85, duration_seconds: 180, severity: 'critical', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'all', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'high_ram',
    title: 'High RAM',
    description: 'Warning when a radio stays above 90% memory use for 5 minutes.',
    rule: { name: 'High RAM', metric: 'ram', operator: 'gt', threshold: 90, duration_seconds: 300, severity: 'warning', cooldown_seconds: 1800, notify_channels: [], notify_recovery: true, target_role: 'all', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'low_capacity',
    title: 'Low 60 GHz capacity',
    description: 'Warning when AP combined 60 GHz capacity stays below 100 Mbps for 5 minutes.',
    rule: { name: 'Low 60 GHz capacity', metric: 'capacity', operator: 'lt', threshold: 100, duration_seconds: 300, severity: 'warning', cooldown_seconds: 1800, notify_channels: [], notify_recovery: true, target_role: 'ap', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'peer_count',
    title: 'AP peer count dropped',
    description: 'Critical when an AP reports fewer than one peer for 2 minutes. Scope this to an AP/site that should never be empty.',
    recommended: false,
    rule: { name: 'AP peer count dropped', metric: 'peer_count', operator: 'lt', threshold: 1, duration_seconds: 120, severity: 'critical', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'ap', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'sta_down',
    title: 'STA down',
    description: 'Critical after an alertable subscriber has been unreachable for 5 minutes. Use selectively to avoid alarm floods.',
    recommended: false,
    rule: { name: 'STA down', metric: 'offline_duration', operator: 'gte', threshold: 300, duration_seconds: 0, severity: 'critical', cooldown_seconds: 1800, notify_channels: [], notify_recovery: true, target_role: 'sta', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'link_score',
    title: 'Low link score',
    description: 'Warning when a reported downlink score stays below 50 for 3 minutes.',
    rule: { name: 'Low link score', metric: 'link_score', operator: 'lt', threshold: 50, duration_seconds: 180, severity: 'warning', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'all', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'interference',
    title: 'High interference',
    description: 'Warning when maximum reported interference airtime stays above 25% for 5 minutes.',
    rule: { name: 'High interference', metric: 'interference', operator: 'gte', threshold: 25, duration_seconds: 300, severity: 'warning', cooldown_seconds: 1800, notify_channels: [], notify_recovery: true, target_role: 'ap', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'chain_imbalance',
    title: 'RF chain imbalance',
    description: 'Warning when a radio reports more than 6 dB between valid receive chains for 5 minutes. Apply only where multi-chain RSSI is expected.',
    recommended: false,
    rule: { name: 'RF chain imbalance', metric: 'chain_imbalance', operator: 'gte', threshold: 6, duration_seconds: 300, severity: 'auto', cooldown_seconds: 1800, notify_channels: [], notify_recovery: true, target_role: 'all', require_alertable: true, enabled: true, scope: 'all' },
  },
  {
    key: 'gps_sync',
    title: 'GPS sync lost',
    description: 'Critical when an AP that reports a live GPS-sync state remains unsynchronized for 2 minutes. Use only on synchronized sectors.',
    recommended: false,
    rule: { name: 'GPS sync lost', metric: 'gps_sync', operator: 'lt', threshold: 1, duration_seconds: 120, severity: 'critical', cooldown_seconds: 900, notify_channels: [], notify_recovery: true, target_role: 'ap', require_alertable: true, enabled: true, scope: 'all' },
  },
]

let alertRuleDraft = null
let alertRuleEditingId = null
let alertStatusFilter = 'open'
let alertChannelStatusesCache = []

function canEditFleet() {
  const roles = Array.isArray(store.user?.roles) ? store.user.roles : []
  return roles.includes('editor') || roles.includes('administrator')
}

function defaultAlertRule() {
  return {
    name: 'Device down',
    enabled: true,
    scope: 'all',
    scope_id: null,
    target_role: 'all',
    require_alertable: true,
    metric: 'offline_duration',
    operator: 'gte',
    threshold: 180,
    duration_seconds: 0,
    severity: 'auto',
    notify_channels: [],
    notify_emails: [],
    webhook_url: '',
    notify_recovery: true,
    cooldown_seconds: 900,
  }
}

function normalizedAlertRule(rule = {}) {
  return {
    ...defaultAlertRule(),
    ...rule,
    notify_channels: Array.isArray(rule.notify_channels) ? [...rule.notify_channels] : (Array.isArray(rule.NotifyChannels) ? [...rule.NotifyChannels] : []),
    notify_emails: Array.isArray(rule.notify_emails) ? [...rule.notify_emails] : [],
    webhook_url: rule.webhook_url || '',
    scope_id: rule.scope_id === undefined ? null : rule.scope_id,
    target_role: ['all', 'ap', 'sta'].includes(String(rule.target_role || '').toLowerCase()) ? String(rule.target_role || 'all').toLowerCase() : 'all',
    require_alertable: rule.require_alertable !== false,
    severity: ['auto', 'info', 'warning', 'critical'].includes(String(rule.severity || '').toLowerCase()) ? String(rule.severity).toLowerCase() : 'auto',
    notify_recovery: rule.notify_recovery !== false,
    enabled: rule.enabled !== false,
  }
}

function alertMetricMeta(metric) {
  return ALERT_METRIC_OPTIONS.find(m => m.value === metric) || { value: metric, label: metric, unit: '' }
}

function selectOption(value, label, current) {
  return `<option value="${escapeAttr(value)}" ${String(value) === String(current) ? 'selected' : ''}>${escapeHTML(label)}</option>`
}

function formatAlertTime(ts) {
  if (!ts) return '-'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts)
  return d.toLocaleString()
}

function formatAlertNumber(value, metric = '') {
  const n = Number(value)
  if (!Number.isFinite(n)) return '-'
  if (metric === 'offline_duration' || metric === 'capacity') return n.toFixed(n >= 10 ? 0 : 1)
  if (metric.startsWith('signal_') || metric === 'temperature' || metric === 'cpu' || metric === 'ram') return n.toFixed(1).replace(/\.0$/, '')
  return n.toFixed(2).replace(/\.00$/, '')
}

function alertDeviceName(alert) {
  const dev = store.getDeviceById ? store.getDeviceById(alert.device_id) : null
  return dev?.hostname || dev?.ip_address || (alert.device_id ? `device #${alert.device_id}` : '-')
}

function alertChannelStatus(channel) {
  return (alertChannelStatusesCache || []).find(item => item.channel === channel) || null
}

function alertChannelReadiness(item) {
  if (!item) return { state: 'unknown', label: 'Status unavailable' }
  if (item.channel === 'sysmon') {
    if (!item.configured) return { state: 'error', label: 'Setup required' }
    if (!item.enabled) return { state: 'muted', label: 'Disabled' }
    if (item.sysmon_status?.connected) return { state: 'ready', label: 'Connected' }
    if (item.sysmon_status?.last_error) return { state: 'error', label: 'Reconnecting' }
    return { state: 'muted', label: 'Connecting' }
  }
  if (!item.configured) return { state: 'error', label: 'Setup required' }
  if (!item.enabled) return { state: 'muted', label: 'Disabled' }
  return { state: 'ready', label: item.channel === 'webhook' ? 'Configured per rule' : 'Ready' }
}

function renderAlertChannelStatuses(statuses, canAdmin) {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return `<div class="empty-state">Delivery-channel readiness is temporarily unavailable.</div>`
  }
  return `
    <div class="alert-channel-status-grid">
      ${statuses.map(item => {
        const readiness = alertChannelReadiness(item)
        const runtime = item.sysmon_status || {}
        return `
          <div class="alert-channel-status-card state-${escapeAttr(readiness.state)}">
            <div class="alert-channel-status-head">
              <strong>${escapeHTML(item.label || item.channel)}</strong>
              <span class="alert-channel-health">${escapeHTML(readiness.label)}</span>
            </div>
            <p>${escapeHTML(item.description || '')}</p>
            ${item.channel === 'sysmon' && runtime.address ? `<div class="alert-channel-runtime">${escapeHTML(runtime.name || 'wavecontrol')} → ${escapeHTML(runtime.address)}</div>` : ''}
            ${runtime.last_error ? `<div class="alert-delivery-error">${escapeHTML(runtime.last_error)}</div>` : ''}
          </div>
        `
      }).join('')}
    </div>
    ${canAdmin ? `
      <div class="alert-channel-status-actions">
        <button type="button" class="btn btn-sm btn-secondary" id="alertConfigureDelivery">Configure delivery</button>
        <button type="button" class="btn btn-sm btn-secondary" id="alertTestSysmon">Test sysmon-web</button>
      </div>
    ` : ''}
  `
}

function renderAlertDeliverySummary(alert) {
  const deliveries = Array.isArray(alert.deliveries) ? alert.deliveries : []
  const chips = deliveries.map(delivery => {
    const rawStatus = String(delivery.status || 'unknown').toLowerCase()
    const displayStatus = rawStatus === 'dead' && String(delivery.last_error || '').includes('closed before') ? 'canceled' : rawStatus
    const title = delivery.last_error ? ` title="${escapeAttr(delivery.last_error)}"` : ''
    const event = delivery.event === 'resolved' ? 'clear' : 'alert'
    return `<span class="alert-delivery-chip status-${escapeAttr(rawStatus)}"${title}>${escapeHTML(delivery.channel)} · ${escapeHTML(event)} · ${escapeHTML(displayStatus)}</span>`
  })
  if (!chips.length) return ''
  const errors = deliveries.filter(item => item.last_error && ['failed', 'dead'].includes(item.status))
  return `
    <div class="alert-delivery-summary">
      ${chips.join('')}
      ${errors.slice(0, 1).map(item => `<div class="alert-delivery-error">${escapeHTML(item.channel)}: ${escapeHTML(item.last_error)}</div>`).join('')}
    </div>
  `
}

function updateAlertBadge(count) {
  const badge = document.getElementById('alertNavBadge')
  if (!badge) return
  badge.textContent = count > 99 ? '99+' : String(count)
  badge.title = `${count} open alerts`
  badge.classList.toggle('hidden', count <= 0)
}

async function refreshAlertNavBadge() {
  if (!store.user) return
  try {
    const { open } = await api.alertSummary()
    updateAlertBadge(open)
    const total = document.getElementById('openAlertTotal')
    if (total) total.textContent = open
  } catch (_) {
    // Keep the last count when the server is temporarily unavailable.
  }
}

function alertRulePresetDuplicateKey(rule = {}) {
  const r = normalizedAlertRule(rule)
  return [r.name, r.metric, r.operator, String(r.threshold), r.scope || 'all', r.scope_id || '', r.target_role || 'all', r.require_alertable !== false ? 'alertable' : 'any'].join('|')
}

function findMissingAlertPresets(rules = []) {
  const existing = new Set((Array.isArray(rules) ? rules : []).map(alertRulePresetDuplicateKey))
  return ALERT_PRESETS.filter(p => p.recommended !== false && !existing.has(alertRulePresetDuplicateKey(p.rule)))
}

function renderAlertPresetCards() {
  return `
    <div class="alert-preset-grid">
      ${ALERT_PRESETS.map(p => `
        <button type="button" class="alert-preset-card" data-alert-preset="${escapeAttr(p.key)}">
          <span class="alert-preset-title">${escapeHTML(p.title)}${p.recommended === false ? '<em class="alert-preset-manual">manual</em>' : ''}</span>
          <span class="alert-preset-description">${escapeHTML(p.description)}</span>
        </button>
      `).join('')}
    </div>
  `
}

function renderActiveAlerts(alerts, canEdit) {
  if (!Array.isArray(alerts) || alerts.length === 0) {
    const label = { open: 'open', active: 'unacknowledged', acknowledged: 'acknowledged', resolved: 'resolved', all: 'recent' }
    return `<div class="empty-state">No ${label[alertStatusFilter]} alerts.</div>`
  }

  return `
    <div class="alert-list">
      ${alerts.map(a => {
        const metric = alertMetricMeta(a.metric)
        const sev = String(a.severity || 'warning').toLowerCase()
        const status = String(a.status || 'active').toLowerCase()
        return `
          <div class="alert-card severity-${escapeAttr(sev)} status-${escapeAttr(status)}">
            <div class="alert-card-main">
              <div class="alert-card-header">
                <span class="alert-severity">${escapeHTML(sev)}</span>
                <span class="alert-status">${escapeHTML(status)}</span>
                <span class="alert-time">${escapeHTML(formatAlertTime(a.triggered_at))}</span>
              </div>
              <div class="alert-message">${escapeHTML(a.message || '')}</div>
              <div class="alert-meta">
                <span>${escapeHTML(alertDeviceName(a))}</span>
                <span>${escapeHTML(metric.label)}: ${escapeHTML(formatAlertNumber(a.value, a.metric))} ${escapeHTML(metric.unit || '')}</span>
                <span>threshold ${escapeHTML(formatAlertNumber(a.threshold, a.metric))}</span>
                ${a.resolved_at ? `<span>cleared ${escapeHTML(formatAlertTime(a.resolved_at))}</span>` : ''}
              </div>
              ${renderAlertDeliverySummary(a)}
            </div>
            ${canEdit ? `
              <div class="alert-card-actions">
                ${status === 'active' ? `<button class="btn btn-sm btn-secondary" data-alert-action="ack" data-alert-id="${a.id}">Acknowledge</button>` : ''}
                ${status !== 'resolved' ? `<button class="btn btn-sm btn-primary" data-alert-action="resolve" data-alert-id="${a.id}">Resolve</button>` : ''}
                <button type="button" class="btn btn-sm btn-danger" data-alert-action="delete" data-alert-id="${a.id}" aria-label="Delete alert #${a.id}">Delete alert</button>
              </div>
            ` : ''}
          </div>
        `
      }).join('')}
    </div>
  `
}

function renderAlertRuleTable(rules, canEdit, openByRule = {}) {
  if (!rules.length) return '<div class="empty-state">No alert rules. New alerts are off.</div>'
  return `<div class="alert-rule-list">
    ${rules.map(r => {
      const metric = alertMetricMeta(r.metric)
      const channels = (r.notify_channels || []).join(', ') || 'In app'
      const op = ALERT_OPERATOR_OPTIONS.find(o => o.value === r.operator)?.label || r.operator
      const role = { ap: 'APs', sta: 'Stations' }[r.target_role] || 'All devices'
      const targets = [role, r.scope_id ? `${r.scope} #${r.scope_id}` : 'All sites', r.require_alertable !== false ? 'Alertable only' : 'Any alert policy']
      const threshold = [formatAlertNumber(r.threshold, r.metric), metric.unit].filter(Boolean).join(' ')
      const delay = r.duration_seconds ? ` for ${Number(r.duration_seconds)}s` : ''
      return `<article class="alert-rule" aria-label="${escapeAttr(r.name)}">
        <div class="alert-rule-summary">
          <div class="alert-rule-name">
            <strong>${escapeHTML(r.name)}</strong>
            <span class="alert-enabled ${r.enabled ? 'enabled' : 'disabled'}">${r.enabled ? 'Enabled' : 'Disabled'}</span>
            ${openByRule[r.id] ? `<span class="rule-open-count">${Number(openByRule[r.id])} open</span>` : ''}
          </div>
          <div class="rule-condition">${escapeHTML(metric.label)} ${escapeHTML(op)} ${escapeHTML(threshold)}${delay}</div>
          <div class="rule-detail">${escapeHTML(targets.join(' · '))} · ${escapeHTML(r.severity || 'auto')} · ${escapeHTML(channels)} · ${r.notify_recovery !== false ? 'Recovery on' : 'Recovery off'} · Cooldown ${Number(r.cooldown_seconds || 0)}s</div>
        </div>
        ${canEdit ? `<div class="alert-rule-actions">
          <button type="button" class="btn btn-secondary" data-alert-rule-toggle="${r.id}">${r.enabled ? 'Disable' : 'Enable'}</button>
          <button type="button" class="btn btn-secondary" data-alert-rule-edit="${r.id}">Edit</button>
          <button type="button" class="btn btn-secondary" data-alert-rule-copy="${r.id}">Copy</button>
          <button type="button" class="btn btn-danger" data-alert-rule-delete="${r.id}">Delete rule</button>
        </div>` : ''}
      </article>`
    }).join('')}
  </div>`
}

function renderAlertRuleForm(rule, sites, devices, canEdit, channelStatuses = []) {
  const r = normalizedAlertRule(rule)
  const channels = new Set(r.notify_channels || [])
  const metric = alertMetricMeta(r.metric)
  const sortedSites = [...(sites || [])].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
  const sortedDevices = [...(devices || [])].sort((a, b) => String(a.hostname || a.ip_address || '').localeCompare(String(b.hostname || b.ip_address || '')))

  return `
    <form id="alertRuleForm" class="alert-rule-form ${canEdit ? '' : 'readonly'}">
      <div class="alert-form-header">
        <div>
          <h4>${alertRuleEditingId ? 'Edit Alert Rule' : 'New Alert Rule'}</h4>
          <p class="settings-note">Choose the condition and how long it must last. Leave delivery channels unchecked for in-app alerts only.</p>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-2">
          <label for="alertRuleName">Name</label>
          <input id="alertRuleName" type="text" value="${escapeAttr(r.name)}" ${canEdit ? '' : 'disabled'} />
        </div>
        <div class="form-group compact-check">
          <label for="alertRuleEnabled">Enabled</label>
          <div class="form-check inline-check">
            <input id="alertRuleEnabled" type="checkbox" ${r.enabled ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
            <label for="alertRuleEnabled">Evaluate this rule</label>
          </div>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label for="alertScope">Scope</label>
          <select id="alertScope" ${canEdit ? '' : 'disabled'}>
            ${selectOption('all', 'All devices', r.scope || 'all')}
            ${selectOption('site', 'Site', r.scope || 'all')}
            ${selectOption('device', 'Single device', r.scope || 'all')}
          </select>
        </div>
        <div class="form-group alert-scope-site ${r.scope === 'site' ? '' : 'hidden'}">
          <label for="alertScopeSite">Site</label>
          <select id="alertScopeSite" ${canEdit ? '' : 'disabled'}>
            <option value="">Select site...</option>
            ${sortedSites.map(site => selectOption(site.id, site.name || `Site ${site.id}`, r.scope === 'site' ? r.scope_id : '')).join('')}
          </select>
        </div>
        <div class="form-group alert-scope-device ${r.scope === 'device' ? '' : 'hidden'}">
          <label for="alertScopeDevice">Device</label>
          <select id="alertScopeDevice" ${canEdit ? '' : 'disabled'}>
            <option value="">Select device...</option>
            ${sortedDevices.map(dev => selectOption(dev.id, `${dev.hostname || dev.ip_address || dev.mac || `Device ${dev.id}`} · ${dev.ip_address || dev.mac || ''}`, r.scope === 'device' ? r.scope_id : '')).join('')}
          </select>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group">
          <label for="alertTargetRole">Target devices</label>
          <select id="alertTargetRole" ${canEdit ? '' : 'disabled'}>
            ${selectOption('all', 'All roles', r.target_role || 'all')}
            ${selectOption('ap', 'APs only', r.target_role || 'all')}
            ${selectOption('sta', 'STAs only', r.target_role || 'all')}
          </select>
        </div>
        <div class="form-group compact-check flex-2">
          <label for="alertRequireAlertable">Device alert policy</label>
          <div class="form-check inline-check">
            <input id="alertRequireAlertable" type="checkbox" ${r.require_alertable !== false ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
            <label for="alertRequireAlertable">Only include devices marked alertable</label>
          </div>
        </div>
      </div>

      <div class="form-row">
        <div class="form-group flex-2">
          <label for="alertMetric">Metric</label>
          <select id="alertMetric" ${canEdit ? '' : 'disabled'}>
            ${ALERT_METRIC_OPTIONS.map(opt => selectOption(opt.value, `${opt.label}${opt.unit ? ` (${opt.unit})` : ''}`, r.metric)).join('')}
          </select>
          <small class="field-help" id="alertMetricHelp">${escapeHTML(metric.help || '')}</small>
        </div>
        <div class="form-group small-field">
          <label for="alertOperator">Operator</label>
          <select id="alertOperator" ${canEdit ? '' : 'disabled'}>
            ${ALERT_OPERATOR_OPTIONS.map(opt => selectOption(opt.value, opt.label, r.operator)).join('')}
          </select>
        </div>
        <div class="form-group small-field">
          <label for="alertThreshold">Threshold <small id="alertThresholdUnit">${escapeHTML(metric.unit || '')}</small></label>
          <input id="alertThreshold" type="number" step="any" value="${escapeAttr(r.threshold)}" ${canEdit ? '' : 'disabled'} />
        </div>
      </div>

      <div class="form-row">
        <div class="form-group small-field">
          <label for="alertDuration">Persistence delay <small>seconds</small></label>
          <input id="alertDuration" type="number" min="0" step="1" value="${escapeAttr(r.duration_seconds || 0)}" ${canEdit ? '' : 'disabled'} />
          <small class="field-help">Ignore conditions that clear sooner.</small>
        </div>
        <div class="form-group small-field">
          <label for="alertCooldown">Cooldown <small>seconds</small></label>
          <input id="alertCooldown" type="number" min="0" step="1" value="${escapeAttr(r.cooldown_seconds ?? 300)}" ${canEdit ? '' : 'disabled'} />
          <small class="field-help">Minimum time between alerts from this rule on one device.</small>
        </div>
        <div class="form-group">
          <label for="alertSeverity">Severity</label>
          <select id="alertSeverity" ${canEdit ? '' : 'disabled'}>
            ${selectOption('auto', 'Automatic from metric value', r.severity || 'auto')}
            ${selectOption('info', 'Info', r.severity || 'auto')}
            ${selectOption('warning', 'Warning', r.severity || 'auto')}
            ${selectOption('critical', 'Critical', r.severity || 'auto')}
          </select>
          <small class="field-help">In sysmon-web, only critical alerts sound an alarm.</small>
        </div>
      </div>

      <div class="form-group">
        <label id="alertChannelLabel">Notification channels</label>
        <div class="alert-channel-grid" role="group" aria-labelledby="alertChannelLabel">
          ${ALERT_CHANNEL_OPTIONS.map(ch => `
            ${(() => {
              const status = channelStatuses.find(item => item.channel === ch.value)
              const readiness = alertChannelReadiness(status)
              return `<label class="alert-channel-option state-${escapeAttr(readiness.state)}">
              <input type="checkbox" data-alert-channel="${escapeAttr(ch.value)}" ${channels.has(ch.value) ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
              <span><strong>${escapeHTML(ch.label)}</strong><small>${escapeHTML(ch.description)}</small></span>
              <em>${escapeHTML(readiness.label)}</em>
            </label>`
            })()}
          `).join('')}
        </div>
        <div class="form-check alert-recovery-check">
          <input id="alertNotifyRecovery" type="checkbox" ${r.notify_recovery !== false ? 'checked' : ''} ${canEdit ? '' : 'disabled'} />
          <label for="alertNotifyRecovery">Send a clear/recovery event when the condition closes</label>
        </div>
        <p class="settings-note">For sysmon-web this sends <code>OK</code> with the same object key, replacing the prior phone notification instead of stacking another alert.</p>
      </div>

      <div class="form-row alert-email-row ${channels.has('email') ? '' : 'hidden'}">
        <div class="form-group flex-2">
          <label for="alertEmails">Email recipients <small>comma or newline separated</small></label>
          <textarea id="alertEmails" rows="2" ${canEdit ? '' : 'disabled'}>${escapeHTML((r.notify_emails || []).join('\n'))}</textarea>
        </div>
      </div>

      <div class="form-row alert-webhook-row ${channels.has('webhook') ? '' : 'hidden'}">
        <div class="form-group flex-2">
          <label for="alertWebhook">Webhook URL</label>
          <input id="alertWebhook" type="url" value="${escapeAttr(r.webhook_url || '')}" ${canEdit ? '' : 'disabled'} />
        </div>
      </div>

      ${canEdit ? `
        <div class="settings-actions">
          <button type="submit" class="btn btn-primary">${alertRuleEditingId ? 'Save rule' : 'Create rule'}</button>
          <button type="button" class="btn btn-secondary" data-alert-view="rules">Cancel</button>
        </div>
      ` : '<p class="settings-note">View-only account. Editor or administrator role required to change alert rules.</p>'}
    </form>
  `
}

function readAlertRuleForm() {
  const get = id => document.getElementById(id)
  const name = get('alertRuleName')?.value.trim() || ''
  const scope = get('alertScope')?.value || 'all'
  let scopeID = null
  if (scope === 'site') {
    scopeID = parseInt(get('alertScopeSite')?.value || '', 10)
    if (!Number.isFinite(scopeID)) throw new Error('Select a site for this alert scope')
  } else if (scope === 'device') {
    scopeID = parseInt(get('alertScopeDevice')?.value || '', 10)
    if (!Number.isFinite(scopeID)) throw new Error('Select a device for this alert scope')
  }

  const metric = get('alertMetric')?.value || 'offline_duration'
  const threshold = parseFloat(get('alertThreshold')?.value)
  if (!name) throw new Error('Alert rule name is required')
  if (!Number.isFinite(threshold)) throw new Error('Threshold must be a number')

  const duration = Math.max(0, parseInt(get('alertDuration')?.value || '0', 10) || 0)
  const cooldown = Math.max(0, parseInt(get('alertCooldown')?.value || '0', 10) || 0)
  const channels = [...document.querySelectorAll('[data-alert-channel]:checked')].map(cb => cb.dataset.alertChannel)

  const emailsRaw = get('alertEmails')?.value || ''
  const notifyEmails = emailsRaw.split(/[\n,]+/).map(s => s.trim()).filter(Boolean)
  const webhookURL = get('alertWebhook')?.value.trim() || ''
  if (channels.includes('email') && notifyEmails.length === 0) throw new Error('Email channel selected but no recipients were entered')
  if (channels.includes('webhook') && !webhookURL) throw new Error('Webhook channel selected but no URL was entered')
  for (const channel of channels) {
    const status = alertChannelStatus(channel)
    if (status && !status.configured) throw new Error(`${status.label || channel} is not configured by an administrator`)
    if (channel === 'sysmon' && status && !status.enabled) throw new Error('sysmon-web delivery is configured but disabled')
  }

  return {
    name,
    enabled: !!get('alertRuleEnabled')?.checked,
    scope,
    scope_id: scopeID,
    target_role: get('alertTargetRole')?.value || 'all',
    require_alertable: !!get('alertRequireAlertable')?.checked,
    metric,
    operator: get('alertOperator')?.value || 'gte',
    threshold,
    duration_seconds: duration,
    severity: get('alertSeverity')?.value || 'auto',
    notify_channels: channels,
    notify_emails: notifyEmails,
    webhook_url: webhookURL,
    notify_recovery: !!get('alertNotifyRecovery')?.checked,
    cooldown_seconds: cooldown,
  }
}

function bindAlertPageHandlers(container, rules, view, canEdit) {
  container.querySelector('#alertStatusFilter')?.addEventListener('change', e => {
    alertStatusFilter = e.target.value || 'open'
    renderAlertsPage(container, view)
  })

  container.querySelector('#alertConfigureDelivery')?.addEventListener('click', () => {
    navigateToPage('settings', 'monitoring')
  })

  container.querySelector('#alertTestSysmon')?.addEventListener('click', async e => {
    const btn = e.currentTarget
    btn.disabled = true
    btn.textContent = 'Testing...'
    try {
      await api.testSysmonAlerter()
      showToast('sysmon-web TLS handshake and protocol test passed', 'success')
      if (btn.isConnected) renderAlertsPage(container, view)
    } catch (err) {
      showToast('sysmon-web test failed: ' + err.message, 'error')
      btn.disabled = false
      btn.textContent = 'Test sysmon-web'
    }
  })

  container.querySelectorAll('[data-alert-action]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.alertId, 10)
      const action = btn.dataset.alertAction
      if (!Number.isSafeInteger(id) || id <= 0) return
      if (action === 'delete') {
        const message = btn.closest('.alert-card')?.querySelector('.alert-message')?.textContent
        const confirmed = await showConfirmDialog(
          'This permanently removes the alert and its delivery history. No recovery message will be sent. The rule can trigger again.',
          { title: 'Delete this alert?', eyebrow: `Alert #${id}`, tone: 'danger', confirmText: 'Delete alert', calloutTitle: message || 'Remove this one alert' }
        )
        if (!confirmed || !btn.isConnected) return
      }
      btn.disabled = true
      try {
        if (action === 'ack') await api.acknowledgeAlert(id)
        else if (action === 'resolve') await api.resolveAlert(id)
        else if (action === 'delete') await api.deleteAlert(id)
        else return
        showToast({ack: 'Alert acknowledged', resolve: 'Alert resolved', delete: 'Alert deleted'}[action], 'success')
        if (btn.isConnected) renderAlertsPage(container, view, true)
        else refreshAlertNavBadge()
      } catch (e) {
        showToast('Alert action failed: ' + e.message, 'error')
        btn.disabled = false
      }
    })
  })

  if (!canEdit) return

  container.querySelector('#alertInstallRecommended')?.addEventListener('click', async () => {
    const missing = findMissingAlertPresets(rules)
    if (missing.length === 0) {
      showToast('Recommended alert rules are already installed', 'success')
      return
    }
    const confirmed = await showConfirmDialog(
      `WaveControl will add ${missing.length} recommended fleet rule${missing.length === 1 ? '' : 's'}. New rules default to in-application notifications and can be reviewed or edited afterward.`,
      {
        title: 'Install recommended alert rules?',
        eyebrow: 'Alert policy change',
        confirmText: 'Install rules',
        tone: 'warning',
        calloutTitle: 'This changes the fleet alert policy.'
      }
    )
    if (!confirmed) return
    const btn = container.querySelector('#alertInstallRecommended')
    btn.disabled = true
    try {
      for (const preset of missing) {
        await api.createAlertRule(normalizedAlertRule(preset.rule))
      }
      showToast(`Installed ${missing.length} recommended alert rule${missing.length === 1 ? '' : 's'}`, 'success')
      if (!btn.isConnected) return refreshAlertNavBadge()
      alertRuleEditingId = null
      alertRuleDraft = defaultAlertRule()
      renderAlertsPage(container, 'rules')
    } catch (e) {
      showToast('Install failed: ' + e.message, 'error')
      btn.disabled = false
    }
  })

  container.querySelectorAll('[data-alert-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = ALERT_PRESETS.find(p => p.key === btn.dataset.alertPreset)
      if (!preset) return
      alertRuleDraft = normalizedAlertRule(preset.rule)
      alertRuleEditingId = null
      renderAlertsPage(container, 'editor')
    })
  })

  container.querySelectorAll('[data-alert-rule-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.alertRuleEdit, 10)
      const rule = rules.find(r => r.id === id)
      if (!rule) return
      alertRuleDraft = normalizedAlertRule(rule)
      alertRuleEditingId = id
      renderAlertsPage(container, 'editor')
    })
  })

  container.querySelectorAll('[data-alert-rule-copy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.alertRuleCopy, 10)
      const rule = rules.find(r => r.id === id)
      if (!rule) return
      alertRuleDraft = normalizedAlertRule({ ...rule, id: undefined, name: `${rule.name || 'Alert rule'} copy` })
      alertRuleEditingId = null
      renderAlertsPage(container, 'editor')
    })
  })

  container.querySelectorAll('[data-alert-rule-toggle]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const rule = rules.find(r => r.id === Number(btn.dataset.alertRuleToggle))
      if (!rule) return
      const enabled = !rule.enabled
      if (!enabled) {
        const ok = await showConfirmDialog(
          'Open alerts from this rule will close. Configured recovery messages may be sent. Enable the rule again to resume evaluation.',
          { title: 'Disable this rule?', eyebrow: 'Alert Rules', confirmText: 'Disable rule', tone: 'warning', calloutTitle: rule.name }
        )
        if (!ok || !btn.isConnected) return
      }
      btn.disabled = true
      try {
        await api.updateAlertRule(rule.id, { enabled })
        showToast(enabled ? 'Rule enabled' : 'Rule disabled', 'success')
        if (btn.isConnected) renderAlertsPage(container, 'rules', true)
      } catch (e) {
        btn.disabled = false
        showToast('Rule update failed: ' + e.message, 'error')
      }
    })
  })

  container.querySelectorAll('[data-alert-rule-delete]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.alertRuleDelete, 10)
      const rule = rules.find(r => r.id === id)
      if (!rule) return
      const confirmed = await showConfirmDialog(
        `Deleting “${rule.name}” closes its open alerts. Configured recovery messages may be sent. History is kept.`,
        {
          title: 'Delete alert rule?',
          eyebrow: 'Alert policy change',
          confirmText: 'Delete rule',
          tone: 'danger',
          calloutTitle: 'To stop alerts temporarily, use Disable instead.'
        }
      )
      if (!confirmed) return
      btn.disabled = true
      try {
        await api.deleteAlertRule(id)
        showToast('Alert rule deleted', 'success')
        if (alertRuleEditingId === id) {
          alertRuleEditingId = null
          alertRuleDraft = defaultAlertRule()
        }
        if (btn.isConnected) renderAlertsPage(container, view, true)
      } catch (e) {
        showToast('Delete failed: ' + e.message, 'error')
        btn.disabled = false
      }
    })
  })

  const scopeEl = container.querySelector('#alertScope')
  const updateScopeVisibility = () => {
    const scope = scopeEl?.value || 'all'
    container.querySelector('.alert-scope-site')?.classList.toggle('hidden', scope !== 'site')
    container.querySelector('.alert-scope-device')?.classList.toggle('hidden', scope !== 'device')
  }
  scopeEl?.addEventListener('change', updateScopeVisibility)
  updateScopeVisibility()

  const updateChannelVisibility = () => {
    const selected = new Set([...container.querySelectorAll('[data-alert-channel]:checked')].map(cb => cb.dataset.alertChannel))
    container.querySelector('.alert-email-row')?.classList.toggle('hidden', !selected.has('email'))
    container.querySelector('.alert-webhook-row')?.classList.toggle('hidden', !selected.has('webhook'))
  }
  container.querySelectorAll('[data-alert-channel]').forEach(cb => cb.addEventListener('change', updateChannelVisibility))
  updateChannelVisibility()

  container.querySelector('#alertMetric')?.addEventListener('change', e => {
    const meta = alertMetricMeta(e.target.value)
    const unit = container.querySelector('#alertThresholdUnit')
    if (unit) unit.textContent = meta.unit || ''
    const help = container.querySelector('#alertMetricHelp')
    if (help) help.textContent = meta.help || ''
  })

  container.querySelector('#alertNewRule')?.addEventListener('click', () => {
    alertRuleDraft = defaultAlertRule()
    alertRuleEditingId = null
    renderAlertsPage(container, 'editor')
  })

  container.querySelector('#alertRuleForm')?.addEventListener('submit', async e => {
    e.preventDefault()
    const submit = e.currentTarget.querySelector('[type="submit"]')
    if (submit.disabled) return
    submit.disabled = true
    try {
      const rule = readAlertRuleForm()
      if (alertRuleEditingId) {
        await api.updateAlertRule(alertRuleEditingId, rule)
        showToast('Alert rule updated', 'success')
      } else {
        await api.createAlertRule(rule)
        showToast('Alert rule created', 'success')
      }
      if (!submit.isConnected) return refreshAlertNavBadge()
      alertRuleEditingId = null
      alertRuleDraft = defaultAlertRule()
      renderAlertsPage(container, 'rules')
    } catch (err) {
      submit.disabled = false
      showToast('Save failed: ' + err.message, 'error')
    }
  })
}

function setupAdminTree(toolbar) {
  const tree = document.getElementById('sidebar')
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'admin-tree-toggle'
  toggle.textContent = 'Device tree'
  toggle.setAttribute('aria-controls', 'sidebar')
  toggle.setAttribute('aria-expanded', String(tree.classList.contains('admin-tree-open')))
  toggle.addEventListener('click', () => {
    toggle.setAttribute('aria-expanded', String(tree.classList.toggle('admin-tree-open')))
  })
  toolbar.appendChild(toggle)
}

// Keep forms and filters mounted when switching between sections of a page.
function setupAdminViews(page, onSelect) {
  setupAdminTree(page.querySelector('.admin-toolbar'))
  const buttons = [...page.querySelectorAll('[data-admin-view]')]
  const panels = page.querySelectorAll('[data-admin-panel]')
  function select(view) {
    if (!page.isConnected || !buttons.some(b => b.dataset.adminView === view)) return
    const previous = page.dataset.view
    page.dataset.view = view
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.adminView === view))
    for (const panel of panels) {
      panel.classList.toggle('hidden', !panel.dataset.adminPanel.split(' ').includes(view))
    }
    window.scrollTo(0, 0)
    if (view !== previous) onSelect(view, previous)
  }
  for (const button of buttons) button.addEventListener('click', () => select(button.dataset.adminView))
  select(buttons[0].dataset.adminView)
  return select
}

function alertPanel(view, alerts, rules, summary, sites, channels) {
  const canEdit = canEditFleet()
  const canAdmin = store.user?.roles?.includes('administrator')
  if (view === 'editor' && canEdit) {
    return `<div class="settings-section alert-editor">${renderAlertRuleForm(alertRuleDraft, sites, store.devices || [], canEdit, channels)}</div>`
  }
  if (view === 'presets' && canEdit) {
    return `<div class="alert-section-header">
      <h4>Rule presets</h4>
      <button type="button" class="btn btn-secondary" id="alertInstallRecommended">Install recommended rules</button>
    </div>
    <p class="settings-note">Choose a preset to review its thresholds and delivery options before saving.</p>
    ${renderAlertPresetCards()}`
  }
  if (view === 'rules') {
    const enabled = rules.filter(rule => rule.enabled).length
    return `<div class="alert-section-header">
      <h4>Alert Rules <small>${enabled} enabled · ${rules.length - enabled} disabled</small></h4>
      ${canEdit ? `<div class="alert-inline-controls">
        <button class="btn btn-secondary" data-alert-view="presets">Presets</button>
        <button class="btn btn-primary" id="alertNewRule">+ New rule</button>
      </div>` : ''}
    </div>
    ${renderAlertRuleTable(rules, canEdit, summary?.by_rule)}`
  }
  if (view === 'delivery') {
    return `<div class="alert-section-header"><h4>Delivery channels</h4></div>
      ${renderAlertChannelStatuses(channels, canAdmin)}`
  }
  const history = view === 'history'
  const filters = history
    ? [['resolved', 'Resolved'], ['all', 'All recent']]
    : [['open', 'All open'], ['active', 'Unacknowledged'], ['acknowledged', 'Acknowledged']]
  const limited = history || alerts.length === 500 || (summary?.open > alerts.length && alertStatusFilter === 'open')
  return `<div class="alert-section-header">
    <h4>${history ? 'Alert history' : 'Open alerts'} <small>${limited && alerts.length ? 'Latest ' : ''}${alerts.length}</small></h4>
    <label class="alert-inline-controls">Show
      <select id="alertStatusFilter">${filters.map(([key, label]) => selectOption(key, label, alertStatusFilter)).join('')}</select>
    </label>
  </div>
  ${renderActiveAlerts(alerts, canEdit)}`
}

async function renderAlertsPage(container, view = 'open', keepPosition = false) {
  const active = ['editor', 'presets'].includes(view) ? 'rules' : view
  const prior = container.querySelector('[data-alert-panel]')?.dataset.alertPanel
  if (view === 'open' && prior !== view) alertStatusFilter = 'open'
  if (view === 'history' && prior !== view) alertStatusFilter = 'resolved'
  const y = keepPosition ? window.scrollY : 0
  const tabs = [['open','Open Alerts'], ['rules','Alert Rules'], ['history','History'], ['delivery','Delivery']]
  container.innerHTML = `
    <div class="page alerts-page admin-page">
      <div class="admin-toolbar">
        <h3>Alerts</h3>
        <nav class="section-menu" aria-label="Alert sections">
          ${tabs.map(([key,label]) => `<button type="button" data-alert-view="${key}" aria-pressed="${active === key}">${label}${key === 'open' ? '<span id="openAlertTotal"></span>' : ''}</button>`).join('')}
        </nav>
        ${view === 'editor' || view === 'presets'
          ? '<button type="button" class="btn btn-secondary" data-alert-view="rules">Back to rules</button>'
          : '<button type="button" class="btn btn-secondary" id="refreshAlerts">Refresh</button>'}
      </div>
      <div id="alertsContent" data-alert-panel="${view}">Loading…</div>
    </div>`
  const page = container.querySelector('.alerts-page')
  const content = page.querySelector('#alertsContent')
  setupAdminTree(page.querySelector('.admin-toolbar'))
  if (!keepPosition) window.scrollTo(0, 0)
  page.addEventListener('click', e => {
    const target = e.target.closest('[data-alert-view]')
    if (target) renderAlertsPage(container, target.dataset.alertView)
  })
  page.querySelector('#refreshAlerts')?.addEventListener('click', () => renderAlertsPage(container, view))
  try {
    if (view === 'editor') await requireInventory()
    const [rules, alerts, sites, channels, summary] = await Promise.all([
      view === 'rules' || view === 'presets' ? api.alertRules() : [],
      view === 'open' || view === 'history' ? api.alerts(alertStatusFilter === 'all' ? '' : alertStatusFilter, view === 'open' ? 500 : 100) : [],
      view === 'editor' ? api.sites() : [],
      view === 'delivery' || view === 'editor' ? api.alertChannelStatuses().catch(() => []) : [],
      api.alertSummary().catch(() => null)
    ])
    if (!page.isConnected) return
    if (summary) {
      page.querySelector('#openAlertTotal').textContent = summary.open
      updateAlertBadge(summary.open)
    }
    if (view === 'delivery' || view === 'editor') alertChannelStatusesCache = channels || []
    content.innerHTML = alertPanel(view, alerts || [], rules || [], summary, sites || [], channels || [])
    bindAlertPageHandlers(container, rules || [], view, canEditFleet())
    if (view === 'editor') content.querySelector('#alertRuleName')?.focus({ preventScroll: true })
    if (keepPosition) window.scrollTo(0, y)
  } catch (e) {
    content.innerHTML = `<p class="error">Error loading alerts: ${escapeHTML(e.message)}</p>`
  }
}

function updateBodyPageClass(page) {
  const prefix = 'page-'
  if (document.body.classList.contains(prefix + page)) return
  // A page change leaves the old dashboard scroll position behind.
  window.scrollTo(0, 0)
  // Remove any existing page-* classes (for page-scoped layout tweaks)
  Array.from(document.body.classList).forEach(cls => {
    if (cls.startsWith(prefix)) document.body.classList.remove(cls)
  })
  document.getElementById('sidebar')?.classList.remove('admin-tree-open')
  if (page) document.body.classList.add(prefix + page)
}

function renderCurrentPage(section) {
  disposeMap()
  updateBodyPageClass(store.currentPage)
  const main = document.getElementById('app')
  const page = store.currentPage
  
  // Clean up virtual table ONLY when leaving dashboard
  // Don't clean up if we're staying on dashboard (e.g. during poll refresh)
  if (!['dashboard', 'devices'].includes(page)) {
    cleanupVirtualTable()
  }
  
  // Show/hide sidebar based on page
  const sidebar = document.getElementById('sidebar')
  if (['topology'].includes(page)) {
    sidebar?.classList.add('collapsed')
  } else {
    sidebar?.classList.remove('collapsed')
  }
  
  // Remove drilldown full-screen mode unless on drilldown page
  if (page !== 'drilldown') {
    document.body.classList.remove('drilldown-active')
  }
  
  // Hide detail panel unless on dashboard/devices/associations/drilldown with selection
  const detailPanel = document.getElementById('detailPanel')
  if (!['dashboard', 'devices', 'associations', 'drilldown'].includes(page) || !store.selectedDevice) {
    detailPanel?.classList.add('hidden')
  }
  
  const needsWindow = !fleetPages.has(page)
  if (store.user && needsWindow !== api.windowed) {
    inventoryLoad = loadInventory(store.user)
    if (inventoryPages.has(page)) return
  }
  if (inventoryState !== 'ready' && inventoryPages.has(page)) {
    renderInventoryWait(main, page)
    return
  }
  switch (page) {
    case 'dashboard':
    case 'devices':
      renderDevices(main)
      break
    case 'map':
      renderMapPage(main)
      break
    case 'associations':
      // If already on associations page, just refresh content
      if (main.querySelector('.page-associations')) {
        renderAssociationsContent()
      } else {
        renderAssociationsPage(main)
      }
      break
    case 'config':
      renderConfigPage(main)
      break
    case 'scheduler':
      renderSchedulerPage(main)
      break
    case 'reports':
      renderReportsPage(main)
      break
    case 'alerts':
      renderAlertsPage(main, section)
      break
    case 'drilldown':
      renderDrilldownPage(main)
      break
    case 'firmware':
      renderFirmwarePage(main)
      break
    case 'logs':
      renderLogsPage(main)
      break
    case 'settings':
      renderSettingsPage(main, section)
      break
    default:
      renderDevices(main)
  }
}

// Firmware page
function renderFirmwarePage(container) {
  const canEdit = canEditFleet()
  container.innerHTML = `
    <div class="page firmware-page admin-page">
      <div class="admin-toolbar">
        <h3>Firmware</h3>
        <nav class="section-menu" id="firmwarePlatforms" aria-label="Filter firmware by platform"></nav>
        ${canEdit ? `
          <input type="file" id="firmwareFile" accept=".bin" multiple hidden>
          <button type="button" class="btn btn-primary" id="uploadBtn">Upload firmware</button>` : ''}
      </div>
      <section class="admin-content">
        <div class="admin-subhead">
          <h4>Firmware library <small id="firmwareCount" role="status"></small></h4>
          <div class="admin-actions">
            <input type="search" id="firmwareSearch" aria-label="Search firmware" placeholder="Search file, flavor or version" autocomplete="off">
            <button type="button" class="btn btn-secondary" id="refreshFirmware">Refresh</button>
          </div>
        </div>
        <div id="firmwareList"></div>
      </section>
    </div>
  `
  const page = container.querySelector('.firmware-page')
  setupAdminTree(page.querySelector('.admin-toolbar'))
  const list = page.querySelector('#firmwareList')
  const count = page.querySelector('#firmwareCount')
  const search = page.querySelector('#firmwareSearch')
  const refresh = page.querySelector('#refreshFirmware')
  const platforms = page.querySelector('#firmwarePlatforms')
  const upload = page.querySelector('#uploadBtn')
  const fileInput = page.querySelector('#firmwareFile')
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  const platform = fw => (fw.platform || 'Unknown').toUpperCase()
  const filename = fw => fw.relative_path || fw.name
  let selected = ''
  let files = []
  let lastLoad = 0

  function display() {
    for (const button of platforms.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.platform === selected))
    }
    const query = search.value.trim().toLowerCase()
    const rows = files.filter(fw => (!selected || platform(fw) === selected) &&
      [filename(fw), fw.platform, fw.flavor, fw.version].some(value => value?.toLowerCase().includes(query)))
    count.textContent = `${rows.length} of ${files.length} files`
    if (!rows.length) {
      list.innerHTML = `<div class="empty-state">${files.length ? 'No files match the selected platform and search.' : 'No firmware files in the library.'}</div>`
      return
    }
    list.innerHTML = `
      <table class="admin-table firmware-table">
        <thead><tr><th>Platform</th><th>Flavor</th><th>Version</th><th>File</th><th>Size</th><th>Actions</th></tr></thead>
        <tbody>
          ${rows.map(fw => `
            <tr>
              <td><strong>${escapeHTML(platform(fw))}</strong></td>
              <td>${escapeHTML(fw.flavor || '—')}</td>
              <td class="fw-version"><strong>${escapeHTML(fw.version || '—')}</strong></td>
              <td class="fw-name">${escapeHTML(filename(fw))}</td>
              <td class="fw-size">${formatSize(fw.size)}</td>
              <td><div class="admin-actions">
                <a class="btn btn-secondary" href="/api/wavecontrol/firmware/${encodeURIComponent(fw.id || fw.name)}/download" download aria-label="Download ${escapeAttr(filename(fw))}">Download</a>
                ${canEdit ? `<button type="button" class="btn btn-danger" data-delete-firmware="${escapeAttr(fw.id || filename(fw))}" data-display-name="${escapeAttr(filename(fw))}" aria-label="Delete ${escapeAttr(filename(fw))}">Delete</button>` : ''}
              </div></td>
            </tr>`).join('')}
        </tbody>
      </table>`
  }

  async function load() {
    const request = ++lastLoad
    refresh.disabled = search.disabled = true
    count.textContent = 'Loading…'
    try {
      const result = await api.firmwareList()
      if (!page.isConnected || request !== lastLoad) return
      files = (result || []).sort((a, b) =>
        collator.compare(platform(a), platform(b)) ||
        collator.compare(a.flavor || '', b.flavor || '') ||
        collator.compare(b.version || '', a.version || '') ||
        collator.compare(filename(a), filename(b)))
      const values = [...new Set(files.map(platform))]
      if (!values.includes(selected)) selected = ''
      platforms.innerHTML = ['', ...values].map(value =>
        `<button type="button" data-platform="${escapeAttr(value)}">${escapeHTML(value || 'All files')}</button>`
      ).join('')
      display()
      search.disabled = false
    } catch (error) {
      if (request !== lastLoad) return
      platforms.replaceChildren()
      count.textContent = ''
      list.innerHTML = `<p class="error">Could not load firmware. ${escapeHTML(error.message)}</p>`
    } finally {
      if (request === lastLoad) refresh.disabled = false
    }
  }

  platforms.addEventListener('click', event => {
    const button = event.target.closest('[data-platform]')
    if (!button) return
    selected = button.dataset.platform
    display()
    window.scrollTo(0, 0)
  })
  search.addEventListener('input', display)
  refresh.addEventListener('click', load)
  if (canEdit) {
    upload.addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', async () => {
      const batch = Array.from(fileInput.files)
      if (!batch.length) return
      upload.disabled = true
      let success = 0
      try {
        for (const [index, file] of batch.entries()) {
          upload.textContent = `Uploading ${index + 1}/${batch.length}…`
          try {
            await api.uploadFirmware(file)
            success++
          } catch (err) {
            showToast(`Failed to upload ${file.name}. ${err.message}`, 'error')
          }
        }
        if (success) {
          showToast(`Uploaded ${success} file${success === 1 ? '' : 's'}`, 'success')
          if (page.isConnected) await load()
        }
      } finally {
        fileInput.value = ''
        upload.disabled = false
        upload.textContent = 'Upload firmware'
      }
    })

    list.addEventListener('click', async event => {
      const button = event.target.closest('[data-delete-firmware]')
      if (!button) return
      const { deleteFirmware: reference, displayName } = button.dataset
      const confirmed = await showConfirmDialog(
        `Firmware image “${displayName}” will be removed from the firmware library.`,
        { title: 'Delete firmware image?', eyebrow: 'Firmware library', confirmText: 'Delete firmware',
          tone: 'danger', calloutTitle: 'Scheduled jobs that reference this file may fail.' }
      )
      if (!confirmed || !button.isConnected) return
      button.disabled = true
      try {
        await api.deleteFirmware(reference)
        showToast(`Deleted ${displayName}`, 'success')
        if (page.isConnected) await load()
      } catch (error) {
        button.disabled = false
        showToast('Delete failed: ' + error.message, 'error')
      }
    })
  }
  load()
}

// Keep navigation and the shared save action in view on long forms.
// Sections with independent save buttons keep their own handlers.
const SETTINGS_GROUPS = [
  ['all', 'All'], ['devices', 'Devices'], ['telemetryd', 'Telemetryd'], ['access', 'Users & TLS'],
  ['network', 'Sites & IPs'], ['monitoring', 'Alerts & reports'], ['server', 'Server']
]

function setupSettingsToolbar(content, initialGroup) {
  const toolbar = content.querySelector('.settings-toolbar')
  setupAdminTree(toolbar)
  const jump = toolbar.querySelector('#settingsJump')
  const layout = content.querySelector('.settings-layout')
  const sections = Array.from(layout.querySelectorAll('[data-settings-group]'))
  const buttons = toolbar.querySelectorAll('[data-settings-view]')
  // Keep all inputs mounted. Users often edit several groups before saving.
  function selectGroup(group) {
    layout.dataset.view = group
    toolbar.querySelector("#saveSettings").hidden = group === "telemetryd"
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.settingsView === group))
    for (const section of sections) {
      section.classList.toggle('hidden', group !== 'all' && section.dataset.settingsGroup !== group)
    }
    window.scrollTo(0, 0)
  }
  for (const button of buttons) {
    button.addEventListener('click', () => selectGroup(button.dataset.settingsView))
  }
  selectGroup(initialGroup)
  sections.forEach((section, index) => {
    const heading = section.querySelector('h4')
    jump.add(new Option(heading.textContent, String(index)))
    heading.tabIndex = -1
    if (section.hasAttribute('data-save-separately')) {
      const note = document.createElement('small')
      note.textContent = 'Save separately'
      heading.append(note)
    }
  })
  function reveal(section) {
    if (section.classList.contains('hidden')) selectGroup(section.dataset.settingsGroup)
    const style = getComputedStyle(toolbar)
    const top = style.position === 'sticky' ? parseFloat(style.top) + toolbar.offsetHeight : 0
    window.scrollBy(0, section.getBoundingClientRect().top - top - 12)
    section.querySelector('h4').focus({ preventScroll: true })
  }
  jump.addEventListener('change', () => {
    if (sections[jump.value]) reveal(sections[jump.value])
    jump.value = ''
  })
  return reveal
}

async function renderSettingsPage(container, group = 'all') {
  const isAdmin = store.user?.roles?.includes('administrator')
  
  if (!isAdmin) {
    container.innerHTML = `<div class="page"><p>Admin access required for settings.</p></div>`
    return
  }
  
  container.innerHTML = `
    <div class="page settings-page">
      <div id="settingsContent">Loading settings…</div>
    </div>
  `
  
  const content = container.querySelector('#settingsContent')
  try {
    const [settings, channelStatuses] = await Promise.all([
      api.settings(),
      api.alertChannelStatuses().catch(() => []),
    ])
    if (!content.isConnected) return
    alertChannelStatusesCache = Array.isArray(channelStatuses) ? channelStatuses : []

    content.innerHTML = `
      <div class="settings-toolbar">
        <h3>Settings</h3>
        <select id="settingsJump" aria-label="Jump to a settings section">
          <option value="">Jump to section…</option>
        </select>
        <div class="settings-actions">
          <span id="settingsSaved" class="save-indicator hidden" role="status">Saved</span>
          <button class="btn btn-primary" type="button" id="saveSettings">Save settings</button>
        </div>
        <nav class="section-menu settings-menu" aria-label="Settings categories">
          ${SETTINGS_GROUPS.map(([key, label]) =>
            `<button type="button" data-settings-view="${key}">${escapeHTML(label)}</button>`
          ).join('')}
        </nav>
      </div>
      <div class="settings-layout">
        <div class="settings-main">
          <div class="settings-section" data-settings-group="telemetryd" data-save-separately>
            <h4>Telemetryd collectors</h4>
            <p class="settings-note">Read-only Tarana inventory and live measurements. Use HTTPS where possible. HTTP sends the token unencrypted. Changing the URL requires a new token or clearing the saved one.</p>
            <div id="collectors">Loading…</div>
          </div>
          <div class="settings-section" data-settings-group="devices">
            <h4>AP Credentials</h4>
            <p class="settings-note">WaveControl tries these in order when adding or polling an AP.</p>
            <div class="credentials-grid">
              <div class="form-group">
                <label for="settAPUser1">Username 1</label>
                <input type="text" id="settAPUser1" value="${escapeAttr(settings.ap_cred1_user || '')}" />
              </div>
              <div class="form-group">
                <label for="settAPPass1">Password 1</label>
                <input type="password" id="settAPPass1" value="${escapeAttr(settings.ap_cred1_pass || '')}" autocomplete="new-password" />
              </div>
              <div class="form-group">
                <label for="settAPUser2">Username 2</label>
                <input type="text" id="settAPUser2" value="${escapeAttr(settings.ap_cred2_user || '')}" />
              </div>
              <div class="form-group">
                <label for="settAPPass2">Password 2</label>
                <input type="password" id="settAPPass2" value="${escapeAttr(settings.ap_cred2_pass || '')}" autocomplete="new-password" />
              </div>
              <div class="form-group">
                <label for="settAPUser3">Username 3</label>
                <input type="text" id="settAPUser3" value="${escapeAttr(settings.ap_cred3_user || '')}" />
              </div>
              <div class="form-group">
                <label for="settAPPass3">Password 3</label>
                <input type="password" id="settAPPass3" value="${escapeAttr(settings.ap_cred3_pass || '')}" autocomplete="new-password" />
              </div>
            </div>
          </div>
          
          <div class="settings-section" data-settings-group="devices">
            <h4>STA Credentials</h4>
            <p class="settings-note">WaveControl tries these first when polling stations discovered by an AP.</p>
            <div class="credentials-grid">
              <div class="form-group">
                <label for="settSTAUser1">Username 1</label>
                <input type="text" id="settSTAUser1" value="${escapeAttr(settings.sta_cred1_user || '')}" />
              </div>
              <div class="form-group">
                <label for="settSTAPass1">Password 1</label>
                <input type="password" id="settSTAPass1" value="${escapeAttr(settings.sta_cred1_pass || '')}" autocomplete="new-password" />
              </div>
              <div class="form-group">
                <label for="settSTAUser2">Username 2</label>
                <input type="text" id="settSTAUser2" value="${escapeAttr(settings.sta_cred2_user || '')}" />
              </div>
              <div class="form-group">
                <label for="settSTAPass2">Password 2</label>
                <input type="password" id="settSTAPass2" value="${escapeAttr(settings.sta_cred2_pass || '')}" autocomplete="new-password" />
              </div>
              <div class="form-group">
                <label for="settSTAUser3">Username 3</label>
                <input type="text" id="settSTAUser3" value="${escapeAttr(settings.sta_cred3_user || '')}" />
              </div>
              <div class="form-group">
                <label for="settSTAPass3">Password 3</label>
                <input type="password" id="settSTAPass3" value="${escapeAttr(settings.sta_cred3_pass || '')}" autocomplete="new-password" />
              </div>
            </div>
          </div>
          
          <div class="settings-section" data-settings-group="server">
            <h4>Paths</h4>
            <p class="settings-note">Relative to the WaveControl working directory (explicit package directory on Windows; service/chroot root on Unix)</p>
            <div class="form-row">
              <div class="form-group">
                <label for="settFirmwarePath">Firmware Directory</label>
                <input type="text" id="settFirmwarePath" value="${escapeAttr(settings.firmware_path || 'firmware')}" />
              </div>
              <div class="form-group">
                <label for="settBackupDir">Backup Directory</label>
                <input type="text" id="settBackupDir" value="${escapeAttr(settings.backup_dir || 'backups')}" />
              </div>
            </div>
          </div>
          
          <div class="settings-section" data-settings-group="server">
            <h4>Server</h4>
            <div class="form-group">
              <label for="settListenAddr">Listen Address <small>(requires restart)</small></label>
              <input type="text" id="settListenAddr" value="${escapeAttr(settings.listen_addr || '127.0.0.1:8080')}" />
            </div>
          </div>

          <div class="settings-section alert-delivery-settings" data-settings-group="monitoring">
            <h4>Alert Delivery</h4>
            <p class="settings-note">Set up delivery here. Choose recipients and webhooks in Alert Rules.</p>
            <button type="button" id="manageAlertRules" class="btn btn-secondary">Alert Rules</button>

            <div class="settings-subsection">
              <h5>Email (SMTP)</h5>
              <div class="form-grid">
                <div class="form-group">
                  <label for="settSMTPHost">SMTP host</label>
                  <input type="text" id="settSMTPHost" value="${escapeAttr(settings.smtp_host || '')}" placeholder="mail.example.net" />
                </div>
                <div class="form-group small-field">
                  <label for="settSMTPPort">SMTP port</label>
                  <input type="number" id="settSMTPPort" min="1" max="65535" value="${escapeAttr(settings.smtp_port || '25')}" />
                </div>
                <div class="form-group">
                  <label for="settSMTPUsername">SMTP username</label>
                  <input type="text" id="settSMTPUsername" value="${escapeAttr(settings.smtp_username || '')}" autocomplete="off" />
                </div>
                <div class="form-group">
                  <label for="settSMTPPassword">SMTP password</label>
                  <input type="password" id="settSMTPPassword" value="${escapeAttr(settings.smtp_password || '')}" autocomplete="new-password" />
                </div>
                <div class="form-group flex-2">
                  <label for="settSMTPFrom">From address</label>
                  <input type="email" id="settSMTPFrom" value="${escapeAttr(settings.smtp_from || '')}" placeholder="wavecontrol@example.net" />
                </div>
              </div>
            </div>

            <div class="settings-subsection">
              <h5>Zabbix sender</h5>
              <p class="settings-note">Separate from the inbound Zabbix Agent Bridge below. Alert rules send <code>wavecontrol.alert</code> to this trapper endpoint.</p>
              <div class="form-grid">
                <div class="form-group">
                  <label for="settZabbixServer">Zabbix server <small>host or host:port</small></label>
                  <input type="text" id="settZabbixServer" value="${escapeAttr(settings.zabbix_server || '')}" placeholder="zabbix.example.net:10051" />
                </div>
                <div class="form-group">
                  <label for="settZabbixSenderHost">Sender host</label>
                  <input type="text" id="settZabbixSenderHost" value="${escapeAttr(settings.zabbix_sender_host || 'wavecontrol')}" />
                </div>
              </div>
            </div>

            <div class="settings-subsection sysmon-settings">
              <div class="alert-section-header">
                <div>
                  <h5>sysmon-web alerter</h5>
                  <p class="settings-note">Pinned TLS to the sysmon-web agent listener. WaveControl keeps an authenticated alerter session connected and sends CRITICAL, WARNING, and OK transitions.</p>
                </div>
                <button type="button" class="btn btn-sm btn-secondary" id="testSysmonSettings">Test saved configuration</button>
              </div>
              <div id="sysmonSettingsStatus">
                ${renderAlertChannelStatuses(alertChannelStatusesCache.filter(item => item.channel === 'sysmon'), false)}
              </div>
              <div class="form-check">
                <input type="checkbox" id="settSysmonEnabled" ${settings.sysmon_alerter_enabled === 'true' ? 'checked' : ''} />
                <label for="settSysmonEnabled">Enable sysmon-web delivery</label>
              </div>
              <div class="form-grid">
                <div class="form-group">
                  <label for="settSysmonHost">sysmon-web server</label>
                  <input type="text" id="settSysmonHost" value="${escapeAttr(settings.sysmon_alerter_host || '')}" placeholder="sysmon-web.example.net" />
                </div>
                <div class="form-group small-field">
                  <label for="settSysmonPort">Agent port</label>
                  <input type="number" id="settSysmonPort" min="1" max="65535" value="${escapeAttr(settings.sysmon_alerter_port || '1347')}" />
                </div>
                <div class="form-group">
                  <label for="settSysmonName">Alerter name</label>
                  <input type="text" id="settSysmonName" value="${escapeAttr(settings.sysmon_alerter_name || 'wavecontrol')}" maxlength="64" />
                </div>
                <div class="form-group">
                  <label for="settSysmonToken">Minted token</label>
                  <input type="password" id="settSysmonToken" value="${escapeAttr(settings.sysmon_alerter_token || '')}" autocomplete="new-password" />
                  <small class="field-help">Mint this identity in sysmon-web under Admin → Monitoring boxes. Save before testing.</small>
                </div>
                <div class="form-group flex-2">
                  <label for="settSysmonApplication">Application name</label>
                  <input type="text" id="settSysmonApplication" value="${escapeAttr(settings.sysmon_alerter_application || 'WaveControl network alerts')}" maxlength="128" />
                </div>
              </div>
              <div class="form-group">
                <label for="settSysmonCAPEM">Pinned CA/certificate PEM <small>contents of aggregator-ca.pem</small></label>
                <textarea id="settSysmonCAPEM" rows="7" spellcheck="false" placeholder="-----BEGIN CERTIFICATE-----">${escapeHTML(settings.sysmon_alerter_ca_pem || '')}</textarea>
                <small class="field-help">Certificate verification is mandatory; WaveControl will not offer an insecure-skip option.</small>
              </div>
            </div>
          </div>
          
          <div class="settings-section" data-settings-group="monitoring">
            <h4>Zabbix Agent Bridge</h4>
            <p class="settings-note">Optional inbound compatibility listener for Zabbix queries. This is independent of alert delivery through Zabbix sender.</p>
            <div class="form-check">
              <input type="checkbox" id="settZabbixEnabled" ${settings.zabbix_enabled === 'true' ? 'checked' : ''} />
              <label for="settZabbixEnabled">Enable Zabbix Agent Bridge</label>
            </div>
            <div class="form-group">
              <label for="settZabbixListen">Zabbix Listen Address</label>
              <input type="text" id="settZabbixListen" value="${escapeAttr(settings.zabbix_listen || '127.0.0.1:10050')}" />
            </div>
            <div class="form-group">
              <label for="settZabbixAllowedHosts">Allowed Hosts <small>(comma-separated IPs/CIDRs, empty = allow all)</small></label>
              <input type="text" id="settZabbixAllowedHosts" value="${escapeAttr(settings.zabbix_allowed_hosts || '')}" placeholder="192.0.2.10,192.0.2.0/24" />
            </div>
          </div>

          <div class="settings-section" data-settings-group="devices">
            <h4>Wave</h4>
            <p class="settings-note">Feature flags for Wave/MLO parsing and station discovery</p>
            <div class="form-check">
              <input type="checkbox" id="settWaveMloMultiRadio" ${settings.wave_mlo_multi_radio === 'true' ? 'checked' : ''} />
              <label for="settWaveMloMultiRadio">Enable Wave MLO multi-radio mapping</label>
            </div>
            <p class="settings-note">Infers band from frequency/AFC. Shows MLO6 6 GHz correctly and exposes a second 5 GHz radio (MLO5) as “5 GHz #2”.</p>
            <div class="form-check">
              <input type="checkbox" id="settWavePeerFallback" ${settings.wave_peer_fallback === 'true' ? 'checked' : ''} />
              <label for="settWavePeerFallback">Enable Wave peer endpoint fallback</label>
            </div>
            <p class="settings-note">If /api/v1.0/statistics has empty peers, query /api/v1.0/wireless/peers as a fallback.</p>
          </div>
        </div>
        
        <div class="settings-sidebar">
          <div class="settings-section" data-settings-group="access">
            <h4>User Management</h4>
            <div id="userManagement">Loading...</div>
          </div>
          
          <div class="settings-section" data-settings-group="devices" data-save-separately>
            <h4>Poller Configuration</h4>
            <p class="settings-note">Set how often the poller checks devices and how many APs each worker handles.</p>
            <div id="pollerSettings">Loading...</div>
          </div>
          
          <div class="settings-section" data-settings-group="devices" data-save-separately>
            <h4>Bulk Operations</h4>
            <p class="settings-note">Concurrency and retry settings for bulk upgrades, backups, and reboots</p>
            <div id="bulkOpsSettings">Loading...</div>
          </div>
          
          <div class="settings-section" data-settings-group="access" data-save-separately>
            <h4>TLS Certificates</h4>
            <p class="settings-note">Certificate pinning for secure device communication</p>
            <div id="tlsSettings">Loading...</div>
          </div>
          
          <div class="settings-section" data-settings-group="network">
            <h4>Management IP Prefixes</h4>
            <p class="settings-note">Only learn device IPs that match these CIDR prefixes. Filters out unreliable airMAX IPs. Leave empty to learn all IPs.</p>
            <div class="form-group">
              <label for="settMgmtPrefixes">Allowed Prefixes <small>(one CIDR per line)</small></label>
              <textarea id="settMgmtPrefixes" rows="3" class="prefix-list" placeholder="192.0.2.0/24">${escapeHTML(parsePrefixesForDisplay(settings.management_prefixes))}</textarea>
            </div>
          </div>

          <div class="settings-section" data-settings-group="monitoring">
            <h4>Quality Thresholds</h4>
            <p class="settings-note">Quality → Interference shows one reading per online AP. Set the warning threshold to 0 to turn off interference warnings.</p>
            <div class="form-grid">
              <div class="form-group">
                <label for="settInterferenceWarnPct">Interference warning (%)</label>
                <input id="settInterferenceWarnPct" type="number" min="0" max="100" step="0.1" value="${escapeAttr(settings.interference_warning_pct || DEFAULT_INTERFERENCE_THRESHOLDS.warning)}" />
              </div>
              <div class="form-group">
                <label for="settInterferenceCritPct">Interference critical (%)</label>
                <input id="settInterferenceCritPct" type="number" min="0" max="100" step="0.1" value="${escapeAttr(settings.interference_critical_pct || DEFAULT_INTERFERENCE_THRESHOLDS.critical)}" />
              </div>
            </div>
          </div>

          <div class="settings-section" data-settings-group="monitoring">
            <h4>Report Thresholds</h4>
            <p class="settings-note">Thresholds used when generating engineering reports.</p>
            <div class="form-grid">
              <div class="form-group">
                <label for="settChainThresholdDb">Chain imbalance threshold (dB)</label>
                <input id="settChainThresholdDb" type="number" min="1" max="40" step="1" value="${escapeAttr(settings.chain_imbalance_threshold_db || 5)}" />
              </div>
              <div class="form-group">
                <label for="settRxMismatchThresholdDb">RX level mismatch threshold (dB)</label>
                <input id="settRxMismatchThresholdDb" type="number" min="1" max="40" step="1" value="${escapeAttr(settings.rx_mismatch_threshold_db || 8)}" />
              </div>
            </div>
          </div>
          
          <div class="settings-section" data-settings-group="network">
            <h4>Sites & Regions</h4>
            <p class="settings-note">Organize devices by geographic location. Regions group sites, sites contain devices.</p>
            <div id="sitesRegionsManager">Loading...</div>
          </div>
        </div>
      </div>
    `
    
    const revealSection = setupSettingsToolbar(content, group)
    content.querySelector('#manageAlertRules').addEventListener('click', () => navigateToPage('alerts', 'rules'))
    // Load dynamic config sections
    loadCollectors()
    loadPollerSettings()
    loadBulkOpsSettings()
    loadTLSSettings()
    loadUserManagement()
    loadSitesRegionsManager()

    // Keep the same form mounted so a status refresh preserves unsaved edits.
    const refreshChannelStatus = async () => {
      try {
        const refreshed = await api.alertChannelStatuses()
        if (!content.isConnected) return
        alertChannelStatusesCache = Array.isArray(refreshed) ? refreshed : []
        content.querySelector('#sysmonSettingsStatus').innerHTML = renderAlertChannelStatuses(
          alertChannelStatusesCache.filter(item => item.channel === 'sysmon'), false,
        )
      } catch (err) {
        console.warn('Could not refresh delivery status:', err)
      }
    }

    document.getElementById('testSysmonSettings')?.addEventListener('click', async e => {
      const btn = e.currentTarget
      btn.disabled = true
      btn.textContent = 'Testing...'
      try {
        await api.testSysmonAlerter()
        showToast('sysmon-web TLS handshake, authentication, PING, and QUIT passed', 'success')
        await refreshChannelStatus()
      } catch (err) {
        showToast('sysmon-web test failed: ' + err.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = 'Test saved configuration'
      }
    })
    
    document.getElementById('saveSettings')?.addEventListener('click', async () => {
      const btn = document.getElementById('saveSettings')
      btn.disabled = true
      btn.textContent = 'Saving...'
      
      try {
	        // Validate quality thresholds
	        const warnEl = document.getElementById('settInterferenceWarnPct')
	        const critEl = document.getElementById('settInterferenceCritPct')
	        let warn = parseFloat(warnEl?.value)
	        let crit = parseFloat(critEl?.value)
	        if (!Number.isFinite(warn)) warn = DEFAULT_INTERFERENCE_THRESHOLDS.warning
	        if (!Number.isFinite(crit)) crit = DEFAULT_INTERFERENCE_THRESHOLDS.critical
	        // Clamp to 0-100
	        warn = Math.max(0, Math.min(100, warn))
	        crit = Math.max(0, Math.min(100, crit))
	        if (warn > crit) {
	          revealSection(warnEl.closest('.settings-section'))
	          showToast('Interference warning threshold must be ≤ critical threshold', 'error')
	          return
	        }
	        // Normalize inputs
	        if (warnEl) warnEl.value = String(warn)
	        if (critEl) critEl.value = String(crit)

        const chainThresholdEl = document.getElementById('settChainThresholdDb')
        const rxMismatchThresholdEl = document.getElementById('settRxMismatchThresholdDb')
        let chainThreshold = parseInt(chainThresholdEl?.value, 10)
        let rxMismatchThreshold = parseInt(rxMismatchThresholdEl?.value, 10)
        if (!Number.isFinite(chainThreshold)) chainThreshold = 5
        if (!Number.isFinite(rxMismatchThreshold)) rxMismatchThreshold = 8
        chainThreshold = Math.max(1, Math.min(40, chainThreshold))
        rxMismatchThreshold = Math.max(1, Math.min(40, rxMismatchThreshold))
        if (chainThresholdEl) chainThresholdEl.value = String(chainThreshold)
        if (rxMismatchThresholdEl) rxMismatchThresholdEl.value = String(rxMismatchThreshold)

        const updates = {
          // AP credentials (3 pairs)
          ap_cred1_user: document.getElementById('settAPUser1').value,
          ap_cred1_pass: document.getElementById('settAPPass1').value,
          ap_cred2_user: document.getElementById('settAPUser2').value,
          ap_cred2_pass: document.getElementById('settAPPass2').value,
          ap_cred3_user: document.getElementById('settAPUser3').value,
          ap_cred3_pass: document.getElementById('settAPPass3').value,
          // STA credentials (3 pairs)
          sta_cred1_user: document.getElementById('settSTAUser1').value,
          sta_cred1_pass: document.getElementById('settSTAPass1').value,
          sta_cred2_user: document.getElementById('settSTAUser2').value,
          sta_cred2_pass: document.getElementById('settSTAPass2').value,
          sta_cred3_user: document.getElementById('settSTAUser3').value,
          sta_cred3_pass: document.getElementById('settSTAPass3').value,
          // Other settings
          firmware_path: document.getElementById('settFirmwarePath').value,
          backup_dir: document.getElementById('settBackupDir').value,
          listen_addr: document.getElementById('settListenAddr').value,
          zabbix_enabled: document.getElementById('settZabbixEnabled').checked ? 'true' : 'false',
          zabbix_listen: document.getElementById('settZabbixListen').value,
          zabbix_allowed_hosts: document.getElementById('settZabbixAllowedHosts').value,
          // Alert delivery
          smtp_host: document.getElementById('settSMTPHost').value,
          smtp_port: document.getElementById('settSMTPPort').value,
          smtp_username: document.getElementById('settSMTPUsername').value,
          smtp_password: document.getElementById('settSMTPPassword').value,
          smtp_from: document.getElementById('settSMTPFrom').value,
          zabbix_server: document.getElementById('settZabbixServer').value,
          zabbix_sender_host: document.getElementById('settZabbixSenderHost').value,
          sysmon_alerter_enabled: document.getElementById('settSysmonEnabled').checked ? 'true' : 'false',
          sysmon_alerter_host: document.getElementById('settSysmonHost').value,
          sysmon_alerter_port: document.getElementById('settSysmonPort').value,
          sysmon_alerter_name: document.getElementById('settSysmonName').value,
          sysmon_alerter_token: document.getElementById('settSysmonToken').value,
          sysmon_alerter_application: document.getElementById('settSysmonApplication').value,
          sysmon_alerter_ca_pem: document.getElementById('settSysmonCAPEM').value,
          // Wave feature flags
          wave_mlo_multi_radio: document.getElementById('settWaveMloMultiRadio').checked ? 'true' : 'false',
          wave_peer_fallback: document.getElementById('settWavePeerFallback').checked ? 'true' : 'false',
          management_prefixes: prefixesToJSON(document.getElementById('settMgmtPrefixes').value),
	          // Quality thresholds (percent)
	          interference_warning_pct: String(warn),
	          interference_critical_pct: String(crit),
          chain_imbalance_threshold_db: String(chainThreshold),
          rx_mismatch_threshold_db: String(rxMismatchThreshold),
        }
        
        const settingResult = await api.updateSettings(updates)

        await refreshChannelStatus()

        store.set({ settings: {
          interference_warning_pct: updates.interference_warning_pct,
          interference_critical_pct: updates.interference_critical_pct
        } })

        const saved = content.querySelector('#settingsSaved')
        saved.classList.remove('hidden')
        setTimeout(() => saved.classList.add('hidden'), 2000)
        
        const restartKeys = settingResult?.restart_required || []
        if (restartKeys.length) {
          showToast(`Settings saved; restart waveControl to apply: ${restartKeys.join(', ')}`, 'warning')
        } else {
          showToast('Settings saved', 'success')
        }
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save settings'
      }
    })
  } catch (e) {
    if (content.isConnected) content.innerHTML = `<p class="error">Error: ${escapeHTML(e.message)}</p>`
  }
}

// Load poller settings section
async function loadCollectors() {
  const panel = document.getElementById('collectors')
  if (!panel) return
  try {
    const sources = await api.get('/collectors')
    if (!panel.isConnected) return
    panel.innerHTML = '<div class="collector-list"></div><button type="button" class="btn btn-secondary" id="addCollector">Add collector</button>'
    const list = panel.querySelector('.collector-list')
    const updates = new Map()
    function editor(source, replace) {
      const form = document.createElement('form')
      form.className = 'collector-editor'
      form.innerHTML = `<div class="credentials-grid">
        <label class="form-group">Name<input name="label" required maxlength="100" value="${escapeAttr(source.name || '')}" placeholder="North network"></label>
        <label class="form-group">Server URL<input name="endpoint" required type="url" placeholder="https://collector.example.org" value="${escapeAttr(source.endpoint || '')}"></label>
        <label class="form-group">API token<input name="secret" type="password" autocomplete="new-password" placeholder="${source.has_token ? 'Saved · leave blank to keep' : 'Optional'}"></label>
      </div>
      <div class="collector-actions">
        <label><input type="checkbox" name="enabled" ${source.enabled ? 'checked' : ''}> Enabled</label>
        ${source.has_token ? '<label><input type="checkbox" name="clear"> Clear saved token</label>' : ''}
        <button type="submit" class="btn btn-primary">Save collector</button>
        <button type="button" class="btn btn-secondary">${source.id ? 'Remove' : 'Cancel'}</button>
        <span role="status"></span>
      </div>`
      const status = form.querySelector('[role=status]')
      function show(s) {
        status.textContent = !s.enabled ? 'Disabled' : s.problem || (s.updated && !s.updated.startsWith('0001')
          ? `${s.nodes} nodes · ${new Date(s.updated).toLocaleTimeString()}` : s.id ? 'Connecting…' : '')
        status.classList.toggle('text-warning', Boolean(s.problem))
      }
      show(source)
      const path = '/collectors/' + source.id
      async function change(save) {
        const buttons = form.querySelectorAll('button')
        buttons.forEach(b => b.disabled = true)
        try {
          const result = await save()
          updates.delete(source.id)
          if (result.id) editor(result, form)
          else form.remove()
          if (!source.id) panel.querySelector('#addCollector').hidden = false
          setTimeout(checkOnce, 3000)
          scheduleTelemetryRefresh(store.user, 0)
        } catch (error) {
          status.textContent = error.message
          buttons.forEach(b => b.disabled = false)
        }
      }
      form.onsubmit = event => {
        event.preventDefault()
        const fields = new FormData(form)
        const payload = { name: fields.get('label'), endpoint: fields.get('endpoint'), token: fields.get('secret'),
          enabled: fields.has('enabled'), clear: fields.has('clear') }
        change(() => source.id ? api.patch(path, payload) : api.post('/collectors', payload))
      }
      form.querySelector('[type=button]').onclick = () => {
        if (!source.id) { form.remove(); panel.querySelector('#addCollector').hidden = false; return }
        if (confirm(`Remove ${source.name} and its saved token from WaveControl?`)) change(() => api.delete(path))
      }
      if (replace) replace.replaceWith(form)
      else list.append(form)
      if (source.id) updates.set(source.id, show)
    }
    for (const source of sources) editor(source)
    panel.querySelector('#addCollector').onclick = event => {
      event.currentTarget.hidden = true
      editor({ enabled: true })
      list.lastElementChild.querySelector('input').focus()
    }
    async function checkOnce() {
      if (!list.isConnected || !updates.size) return
      try {
        const current = await api.get('/collectors')
        for (const s of current) updates.get(s.id)?.(s)
        if (current.some(s => s.enabled && !s.problem) && store.telemetry.problem) scheduleTelemetryRefresh(store.user, 0)
      } catch { return }
    }
    async function check() {
      if (!list.isConnected) return
      await checkOnce()
      setTimeout(check, 30000)
    }
    setTimeout(check, 30000)
  } catch (error) { panel.textContent = error.message }
}

async function loadPollerSettings() {
  const container = document.getElementById('pollerSettings')
  if (!container) return
  
  try {
    const config = await api.getPollerConfig()
    
    container.innerHTML = `
      <div class="form-row">
        <div class="form-group">
          <label for="pollerInterval">Poll Interval <small>(10-300 sec)</small></label>
          <input type="number" id="pollerInterval" value="${config.poll_interval || 30}" min="10" max="300" />
        </div>
        <div class="form-group">
          <label for="pollerApsPerWorker">APs per Worker <small>(5-100)</small></label>
          <input type="number" id="pollerApsPerWorker" value="${config.aps_per_worker || 30}" min="5" max="100" />
        </div>
        <div class="form-group">
          <label for="pollerWorkerCount">Worker Threads <small>(read-only)</small></label>
          <input type="number" id="pollerWorkerCount" value="${config.worker_count || 50}" disabled />
        </div>
      </div>
      <div class="settings-actions">
        <span id="pollerActivity"></span>
        <button class="btn btn-secondary" id="savePollerConfig">Save poller settings</button>
        <span id="pollerSaved" class="save-indicator hidden">Saved</span>
      </div>
    `
    
    const activity = container.querySelector('#pollerActivity')
    function showActivity(data) {
      if (Number.isInteger(data.running) && Number.isInteger(data.waiting)) {
        activity.textContent = data.running + ' running · ' + data.waiting + ' waiting'
      }
    }
    showActivity(config)
    async function refreshActivity() {
      if (!activity.isConnected) return
      if (!document.hidden && activity.getClientRects().length) {
        try {
          showActivity(await api.getPollerConfig())
        } catch {
          activity.textContent = 'Poll status unavailable'
        }
      }
      if (activity.isConnected) setTimeout(refreshActivity, 5000)
    }
    setTimeout(refreshActivity, 5000)

    document.getElementById('savePollerConfig')?.addEventListener('click', async () => {
      const btn = document.getElementById('savePollerConfig')
      btn.disabled = true
      btn.textContent = 'Saving...'
      
      try {
        await api.updatePollerConfig({
          poll_interval: parseInt(document.getElementById('pollerInterval').value),
          aps_per_worker: parseInt(document.getElementById('pollerApsPerWorker').value)
        })
        
        const saved = document.getElementById('pollerSaved')
        saved.classList.remove('hidden')
        setTimeout(() => saved.classList.add('hidden'), 2000)
        
        showToast('Poller settings saved', 'success')
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save poller settings'
      }
    })
  } catch (e) {
    container.innerHTML = `<p class="error">Error loading poller config: ${escapeHTML(e.message)}</p>`
  }
}

// Load bulk operations settings section
async function loadBulkOpsSettings() {
  const container = document.getElementById('bulkOpsSettings')
  if (!container) return
  
  try {
    const config = await api.getBulkOpsConfig()
    
    container.innerHTML = `
      <div class="form-row">
        <div class="form-group">
          <label for="bulkMaxGlobal">Global Concurrent <small>(1-100)</small></label>
          <input type="number" id="bulkMaxGlobal" value="${config.max_global_concurrent || 10}" min="1" max="100" />
        </div>
        <div class="form-group">
          <label for="bulkMaxPerJob">Per Job <small>(1-50)</small></label>
          <input type="number" id="bulkMaxPerJob" value="${config.max_per_job || 5}" min="1" max="50" />
        </div>
        <div class="form-group">
          <label for="bulkMaxPerAP">Per AP Fanout <small>(1-20)</small></label>
          <input type="number" id="bulkMaxPerAP" value="${config.max_per_ap || 3}" min="1" max="20" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="bulkMaxRetries">Max Retries <small>(0-10)</small></label>
          <input type="number" id="bulkMaxRetries" value="${config.max_retries || 3}" min="0" max="10" />
        </div>
        <div class="form-group">
          <label for="bulkInitBackoff">Initial Backoff <small>(seconds)</small></label>
          <input type="number" id="bulkInitBackoff" value="${(config.initial_backoff || 2000000000) / 1000000000}" min="1" max="30" />
        </div>
        <div class="form-group">
          <label for="bulkMaxBackoff">Max Backoff <small>(seconds)</small></label>
          <input type="number" id="bulkMaxBackoff" value="${(config.max_backoff || 60000000000) / 1000000000}" min="10" max="300" />
        </div>
      </div>
      <div class="settings-actions">
        <button class="btn btn-secondary" id="saveBulkOps">Save bulk settings</button>
        <span id="bulkOpsSaved" class="save-indicator hidden">Saved</span>
      </div>
    `
    
    document.getElementById('saveBulkOps')?.addEventListener('click', async () => {
      const btn = document.getElementById('saveBulkOps')
      btn.disabled = true
      btn.textContent = 'Saving...'
      
      try {
        await api.updateBulkOpsConfig({
          max_global_concurrent: parseInt(document.getElementById('bulkMaxGlobal').value),
          max_per_job: parseInt(document.getElementById('bulkMaxPerJob').value),
          max_per_ap: parseInt(document.getElementById('bulkMaxPerAP').value),
          max_retries: parseInt(document.getElementById('bulkMaxRetries').value),
          initial_backoff: parseInt(document.getElementById('bulkInitBackoff').value) * 1000000000,
          max_backoff: parseInt(document.getElementById('bulkMaxBackoff').value) * 1000000000,
          backoff_multiplier: 2.0
        })
        
        const saved = document.getElementById('bulkOpsSaved')
        saved.classList.remove('hidden')
        setTimeout(() => saved.classList.add('hidden'), 2000)
        
        showToast('Bulk ops settings saved', 'success')
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save bulk settings'
      }
    })
  } catch (e) {
    container.innerHTML = `<p class="error">Error loading bulk ops config: ${escapeHTML(e.message)}</p>`
  }
}

// Load TLS certificate management section
async function loadTLSSettings() {
  const container = document.getElementById('tlsSettings')
  if (!container) return
  
  try {
    // Load TLS mode and cert stats in parallel
    const [modeRes, statsRes] = await Promise.all([
      api.get('/tls/mode'),
      api.get('/tls/certs/stats')
    ])
    
    const mode = modeRes.mode || 'insecure'
    const stats = statsRes

    // Defensive numeric coercion (API returns JSON numbers, but protect against stringy values)
    const verifiedCount = Number(stats.verified) || 0
    const pendingCount = Number(stats.pending) || 0
    const changedCount = Number(stats.changed) || 0
    const noCertCount = Number(stats.no_cert) || 0
    const totalPendingCount = pendingCount + changedCount
    
    container.innerHTML = `
      <div class="form-row">
        <div class="form-group" style="flex: 2">
          <label for="tlsMode">TLS Verification Mode</label>
          <select id="tlsMode" class="select-full">
            <option value="insecure" ${mode === 'insecure' ? 'selected' : ''}>Insecure (Skip verification - legacy)</option>
            <option value="tofu" ${mode === 'tofu' ? 'selected' : ''}>TOFU (Trust-on-first-use, auto-pin)</option>
            <option value="strict" ${mode === 'strict' ? 'selected' : ''}>Strict (Require pinned & verified)</option>
          </select>
          <p class="settings-note">TOFU auto-pins certificates on first connection. Strict mode requires admin verification.</p>
        </div>
      </div>
      
      <div class="cert-stats">
        <div class="stat-row">
          <span class="stat-label">Pinned Certificates:</span>
          <span class="stat-value">${stats.total || 0}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">Verified:</span>
          <span class="stat-value stat-good">${verifiedCount}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">Pending Verification:</span>
          <span class="stat-value ${pendingCount > 0 ? 'stat-warn' : ''}">${pendingCount}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">Changed (need re-verify):</span>
          <span class="stat-value ${changedCount > 0 ? 'stat-error' : ''}">${changedCount}</span>
        </div>
        <div class="stat-row">
          <span class="stat-label">Devices without Cert:</span>
          <span class="stat-value">${noCertCount}</span>
        </div>
      </div>
      
      <div class="settings-actions" style="margin-top: 1rem; display: flex; gap: 0.5rem; flex-wrap: wrap;">
        <button class="btn btn-secondary" id="saveTLSMode">Save TLS mode</button>
        <button class="btn btn-secondary" id="bulkLearnCerts">
          Learn Missing Certs (${noCertCount})
        </button>
        <button class="btn btn-secondary" id="bulkVerifyCerts">
          Verify All Pending (${totalPendingCount})
        </button>
        <button class="btn btn-secondary" id="viewPendingCerts">
          Review Pending (${totalPendingCount})
        </button>
        <button class="btn btn-secondary" id="viewAllCerts">View All Certs...</button>
      </div>
    `
    
    // Save mode button
    document.getElementById('saveTLSMode')?.addEventListener('click', async () => {
      const btn = document.getElementById('saveTLSMode')
      const mode = document.getElementById('tlsMode').value
      btn.disabled = true
      btn.textContent = 'Saving...'
      
      try {
        await api.patch('/tls/mode', { mode })
        showToast('TLS mode updated', 'success')
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = 'Save TLS mode'
      }
    })
    
    // Bulk learn certs
    document.getElementById('bulkLearnCerts')?.addEventListener('click', async () => {
      const btn = document.getElementById('bulkLearnCerts')
      if (noCertCount === 0) {
        showToast('No missing certificates to learn.', 'info')
        return
      }
      btn.disabled = true
      btn.textContent = 'Learning...'
      
      try {
		// Backend expects verify_immediately (bool).
		const result = await api.post('/tls/certs/learn', { verify_immediately: true })
        showToast(`Learned ${result.learned} certs, ${result.failed} failed`, result.failed > 0 ? 'warning' : 'success')
        loadTLSSettings() // Refresh stats
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = `Learn Missing Certs (${noCertCount})`
      }
    })
    
    // Bulk verify certs
    document.getElementById('bulkVerifyCerts')?.addEventListener('click', async () => {
      const btn = document.getElementById('bulkVerifyCerts')
      if (totalPendingCount === 0) {
        showToast('No pending certificates to verify.', 'info')
        return
      }
      btn.disabled = true
      btn.textContent = 'Verifying...'
      
      try {
        const result = await api.post('/tls/certs/verify-all', {})
        showToast(`Verified ${result.verified} certificates`, 'success')
        loadTLSSettings() // Refresh stats
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      } finally {
        btn.disabled = false
        btn.textContent = `Verify All Pending (${totalPendingCount})`
      }
    })
    
    // View pending certs
    document.getElementById('viewPendingCerts')?.addEventListener('click', () => {
      showCertModal('pending')
    })
    
    // View all certs
    document.getElementById('viewAllCerts')?.addEventListener('click', () => {
      showCertModal('all')
    })
    
  } catch (e) {
    container.innerHTML = `<p class="error">Error loading TLS settings: ${escapeHTML(e.message)}</p>`
  }
}

function closeCertModal() {
  // Defensive: remove ALL instances (previous UI allowed duplicates).
  document.querySelectorAll('#certModal').forEach(el => el.remove())
}

// Show certificate management modal
async function showCertModal(type) {
  closeCertModal()

  const pendingOnly = type === 'pending'
  const endpoint = pendingOnly ? '/tls/certs/pending' : '/tls/certs'
  const title = pendingOnly ? 'Pending device certificates' : 'Device certificate trust'
  const subtitle = pendingOnly
    ? 'Review fingerprints that have not yet been trusted or that changed after a device replacement.'
    : 'Inspect the pinned TLS identity, validity period, and verification state for every managed device.'

  const modal = document.createElement('div')
  modal.id = 'certModal'
  modal.className = 'modal hidden'
  modal.innerHTML = `
    <div class="modal-content modal-xwide cert-modal-shell">
      <div class="modal-header">
        <div class="modal-heading">
          <span class="modal-eyebrow">TLS device identity</span>
          <h3 id="certModalTitle">${escapeHTML(title)}</h3>
          <p class="modal-subtitle">${escapeHTML(subtitle)}</p>
        </div>
        <button type="button" class="modal-close" data-cert-modal-close aria-label="Close certificate manager">&times;</button>
      </div>
      <div class="modal-body">
        <div id="certModalContent" aria-live="polite">
          <div class="modal-empty modal-loading-state">
            <span class="report-loading-ring" aria-hidden="true"></span>
            <strong>Loading certificate inventory…</strong>
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-note">Trust changes are recorded in the WaveControl changelog.</span>
        <button type="button" class="btn btn-secondary" data-cert-modal-close>Close</button>
      </div>
    </div>
  `
  document.body.appendChild(modal)
  modal.querySelectorAll('[data-cert-modal-close]').forEach(button => button.addEventListener('click', closeCertModal))
  openModalElement(modal)

  const contentEl = modal.querySelector('#certModalContent')

  try {
    const result = await api.get(endpoint)
    const certs = Array.isArray(result?.certs) ? result.certs : []
    if (!contentEl) return

    if (certs.length === 0) {
      contentEl.innerHTML = `
        <div class="modal-empty">
          <div>
            <strong>${pendingOnly ? 'No certificates need review' : 'No device certificates found'}</strong>
            <p>${pendingOnly ? 'Every discovered certificate is currently verified.' : 'Certificates appear after WaveControl establishes TLS connections to devices.'}</p>
          </div>
        </div>
      `
      return
    }

    const now = Date.now()
    const statusFor = cert => cert.changed_at ? 'changed' : (cert.verified ? 'verified' : 'pending')
    const verifiedCount = certs.filter(cert => statusFor(cert) === 'verified').length
    const pendingCount = certs.filter(cert => statusFor(cert) === 'pending').length
    const changedCount = certs.filter(cert => statusFor(cert) === 'changed').length
    const expiredCount = certs.filter(cert => cert.not_after && new Date(cert.not_after).getTime() < now).length

    contentEl.innerHTML = `
      <div class="modal-summary cert-summary">
        <div class="modal-summary-item">
          <span class="modal-summary-label">Certificates</span>
          <span class="modal-summary-value">${certs.length}</span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">Verified</span>
          <span class="modal-summary-value stat-good">${verifiedCount}</span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">Pending</span>
          <span class="modal-summary-value stat-warn">${pendingCount}</span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">Changed</span>
          <span class="modal-summary-value ${changedCount ? 'stat-error' : ''}">${changedCount}</span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">Expired</span>
          <span class="modal-summary-value ${expiredCount ? 'stat-error' : ''}">${expiredCount}</span>
        </div>
      </div>
      <div class="modal-callout ${changedCount ? 'warning' : ''}">
        <span class="modal-callout-icon" aria-hidden="true">i</span>
        <div>
          <strong>${changedCount ? 'Changed fingerprints require operator review.' : 'Pinned fingerprints protect device management sessions.'}</strong>
          <p>${changedCount ? 'Verify the physical device replacement or certificate rotation before accepting a new identity.' : 'Unpin only when intentionally replacing a radio or recovering from a certificate change.'}</p>
        </div>
      </div>
      <div class="modal-table-wrap cert-table-wrap">
        <table class="data-table cert-table">
          <thead>
            <tr>
              <th>Device</th>
              <th>Fingerprint</th>
              <th>Certificate subject</th>
              <th>Expires</th>
              <th>Status</th>
              <th class="table-actions-column">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${certs.map(cert => {
              const status = statusFor(cert)
              const expiryDate = cert.not_after ? new Date(cert.not_after) : null
              const expired = expiryDate && expiryDate.getTime() < now
              const expiry = expiryDate && !Number.isNaN(expiryDate.getTime()) ? expiryDate.toLocaleDateString() : 'Unknown'
              const fingerprint = String(cert.fingerprint || '')
              const fingerprintShort = fingerprint.length > 23 ? `${fingerprint.slice(0, 23)}…` : fingerprint || 'Unavailable'
              const subject = String(cert.subject || '')
              const subjectShort = subject.length > 56 ? `${subject.slice(0, 56)}…` : subject || 'Unavailable'
              return `
                <tr data-device-id="${escapeAttr(cert.device_id || '')}">
                  <td>
                    <strong>${escapeHTML(cert.hostname || cert.ip || 'Unknown device')}</strong>
                    ${cert.ip ? `<small class="table-secondary">${escapeHTML(cert.ip)}</small>` : ''}
                  </td>
                  <td><code class="cert-fingerprint" title="${escapeAttr(fingerprint)}">${escapeHTML(fingerprintShort)}</code></td>
                  <td title="${escapeAttr(subject)}">${escapeHTML(subjectShort)}</td>
                  <td class="${expired ? 'stat-error' : ''}">${escapeHTML(expiry)}${expired ? '<small class="table-secondary">Expired</small>' : ''}</td>
                  <td>
                    <span class="cert-status cert-status-${escapeAttr(status)}">${escapeHTML(status)}</span>
                    ${cert.previous_fingerprint ? `<small class="table-secondary" title="${escapeAttr(cert.previous_fingerprint)}">Previous ${escapeHTML(String(cert.previous_fingerprint).slice(0, 11))}…</small>` : ''}
                  </td>
                  <td class="table-actions">
                    ${(!cert.verified || cert.changed_at) ? `<button type="button" class="btn btn-sm btn-primary btn-verify-cert" data-id="${escapeAttr(cert.device_id || '')}">Verify</button>` : ''}
                    <button type="button" class="btn btn-sm btn-danger-subtle btn-unpin-cert" data-id="${escapeAttr(cert.device_id || '')}">Unpin</button>
                  </td>
                </tr>
              `
            }).join('')}
          </tbody>
        </table>
      </div>
    `

    contentEl.querySelectorAll('.btn-verify-cert').forEach(button => {
      button.addEventListener('click', async () => {
        const deviceId = button.dataset.id
        button.disabled = true
        const originalText = button.textContent
        button.textContent = 'Verifying…'
        try {
          await api.post(`/devices/${deviceId}/cert/verify`, {})
          const row = button.closest('tr')
          const status = row?.querySelector('.cert-status')
          if (status) {
            status.textContent = 'verified'
            status.className = 'cert-status cert-status-verified'
          }
          button.remove()
          showToast('Certificate verified', 'success')
          loadTLSSettings?.()
        } catch (error) {
          showToast('Verification failed: ' + error.message, 'error')
          button.disabled = false
          button.textContent = originalText
        }
      })
    })

    contentEl.querySelectorAll('.btn-unpin-cert').forEach(button => {
      button.addEventListener('click', async () => {
        const deviceId = button.dataset.id
        const deviceName = button.closest('tr')?.querySelector('td strong')?.textContent || 'this device'
        const confirmed = await showConfirmDialog(
          `The trusted fingerprint for ${deviceName} will be removed. WaveControl will require the next certificate to be reviewed and verified again.`,
          {
            title: 'Unpin device certificate?',
            eyebrow: 'TLS trust change',
            confirmText: 'Unpin certificate',
            tone: 'warning',
            calloutTitle: 'Device trust will return to a pending state.'
          }
        )
        if (!confirmed) return
        button.disabled = true
        const originalText = button.textContent
        button.textContent = 'Unpinning…'
        try {
          await api.delete(`/devices/${deviceId}/cert`)
          button.closest('tr')?.remove()
          showToast('Certificate unpinned', 'success')
          loadTLSSettings?.()
        } catch (error) {
          showToast('Unpin failed: ' + error.message, 'error')
          button.disabled = false
          button.textContent = originalText
        }
      })
    })
  } catch (error) {
    if (contentEl) {
      contentEl.innerHTML = `
        <div class="modal-callout danger">
          <span class="modal-callout-icon" aria-hidden="true">!</span>
          <div><strong>Certificate inventory could not be loaded.</strong><p>${escapeHTML(error.message)}</p></div>
        </div>
      `
    }
    showToast('Failed to load certificates: ' + error.message, 'error')
  }
}

// Load user management section in settings
async function loadUserManagement() {
  const container = document.getElementById('userManagement')
  if (!container) return
  
  try {
    const users = await api.users()
    const roles = await api.roles()
    
    container.innerHTML = `
      <div class="user-add-form">
        <input type="text" id="newUsername" aria-label="New username" placeholder="Username" class="input-sm" />
        <input type="password" id="newPassword" aria-label="New user password" placeholder="Password" autocomplete="new-password" class="input-sm" />
        <select id="newUserRole" aria-label="New user role" class="select-sm">
          ${roles.map(r => `<option value="${escapeAttr(r.name)}" ${r.name === 'reader' ? 'selected' : ''}>${escapeHTML(r.name)}</option>`).join('')}
        </select>
        <button class="btn btn-primary btn-sm" id="addUserBtn">Add User</button>
      </div>
      <table class="user-table">
        <thead>
          <tr>
            <th>USERNAME</th>
            <th>ROLES</th>
            <th>STATUS</th>
            <th>ACTIONS</th>
          </tr>
        </thead>
        <tbody>
          ${users.map(u => `
            <tr data-id="${u.id}">
              <td>${escapeHTML(u.username)}</td>
              <td>${escapeHTML((u.roles || []).join(', ') || '-')}</td>
              <td>${u.status === 1 ? 'active' : 'disabled'}</td>
              <td class="user-actions">
                <select class="select-sm user-role-select" data-id="${u.id}">
                  ${roles.map(r => `<option value="${escapeAttr(r.name)}" ${(u.roles || []).includes(r.name) ? 'selected' : ''}>${escapeHTML(r.name)}</option>`).join('')}
                </select>
                <button class="btn btn-secondary btn-sm btn-toggle-user" data-id="${u.id}" data-status="${u.status}">${u.status === 1 ? 'Disable' : 'Enable'}</button>
                <button class="btn btn-sm btn-danger btn-delete-user" data-id="${u.id}">Delete</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `
    
    // Add user handler
    document.getElementById('addUserBtn')?.addEventListener('click', async () => {
      const username = document.getElementById('newUsername').value.trim()
      const password = document.getElementById('newPassword').value
      const role = document.getElementById('newUserRole').value
      
      if (!username || !password) {
        showToast('Username and password required', 'error')
        return
      }
      
      try {
        await api.createUser(username, password, [role])
        showToast('User created', 'success')
        loadUserManagement()
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      }
    })
    
    // Role change handler
    container.querySelectorAll('.user-role-select').forEach(select => {
      select.addEventListener('change', async () => {
        const id = parseInt(select.dataset.id)
        const role = select.value
        
        try {
          await api.updateUser(id, { roles: [role] })
          showToast('Role updated', 'success')
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
          loadUserManagement()
        }
      })
    })
    
    // Toggle status handler
    container.querySelectorAll('.btn-toggle-user').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = parseInt(btn.dataset.id)
        const currentStatus = parseInt(btn.dataset.status)
        const newStatus = currentStatus === 1 ? 0 : 1
        
        try {
          await api.updateUser(id, { status: newStatus })
          showToast(`User ${newStatus === 1 ? 'enabled' : 'disabled'}`, 'success')
          loadUserManagement()
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
        }
      })
    })
    
    // Delete handler
    container.querySelectorAll('.btn-delete-user').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = parseInt(btn.dataset.id)
        const confirmed = await showConfirmDialog(
          'The user account and its WaveControl role assignments will be removed. Active sessions are invalidated by the server.',
          {
            title: 'Delete user account?',
            eyebrow: 'Access control',
            confirmText: 'Delete user',
            tone: 'danger',
            calloutTitle: 'This account will no longer be able to sign in.'
          }
        )
        if (!confirmed) return
        
        try {
          await api.deleteUser(id)
          showToast('User deleted', 'success')
          loadUserManagement()
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
        }
      })
    })
  } catch (e) {
    container.innerHTML = `<p class="error">Error loading users: ${escapeHTML(e.message)}</p>`
  }
}

// Sites & Regions management
async function loadSitesRegionsManager() {
  const container = document.getElementById('sitesRegionsManager')
  if (!container) return
  
  try {
    const [regions, sites] = await Promise.all([
      api.regions(),
      api.sites()
    ])
    
    container.innerHTML = `
      <div class="sites-regions-manager">
        <div class="sr-tabs">
          <button class="sr-tab active" data-tab="regions">Regions</button>
          <button class="sr-tab" data-tab="sites">Sites</button>
          <button class="sr-tab" data-tab="assign">Assign Devices</button>
        </div>
        
        <div class="sr-content" id="sr-regions">
          <div class="sr-add-form">
            <input type="text" id="newRegionName" placeholder="Region name" class="input-sm" />
            <select id="newRegionParent" class="select-sm">
              <option value="">No parent</option>
              ${(regions || []).map(r => `<option value="${r.id}">${escapeHTML(r.name)}</option>`).join('')}
            </select>
            <button class="btn btn-sm btn-primary" id="addRegionBtn">Add Region</button>
          </div>
          <table class="sr-table">
            <thead><tr><th>Name</th><th>Parent</th><th>Sites</th><th></th></tr></thead>
            <tbody>
              ${(regions || []).length === 0 ? '<tr><td colspan="4" class="text-muted">No regions defined</td></tr>' : 
                (regions || []).map(r => `
                  <tr data-id="${r.id}">
                    <td><input type="text" class="inline-edit region-name" value="${escapeAttr(r.name)}" /></td>
                    <td>
                      <select class="inline-edit region-parent">
                        <option value="">None</option>
                        ${(regions || []).filter(rr => rr.id !== r.id).map(rr => 
                          `<option value="${rr.id}" ${r.parent_id === rr.id ? 'selected' : ''}>${escapeHTML(rr.name)}</option>`
                        ).join('')}
                      </select>
                    </td>
                    <td>${r.site_count || 0}</td>
                    <td><button class="btn btn-xs btn-danger delete-region" data-id="${r.id}">×</button></td>
                  </tr>
                `).join('')}
            </tbody>
          </table>
        </div>
        
        <div class="sr-content hidden" id="sr-sites">
          <div class="sr-add-form">
            <input type="text" id="newSiteName" placeholder="Site name" class="input-sm" />
            <select id="newSiteRegion" class="select-sm">
              <option value="">No region</option>
              ${(regions || []).map(r => `<option value="${r.id}">${escapeHTML(r.name)}</option>`).join('')}
            </select>
            <input type="text" id="newSiteAddress" placeholder="Address (optional)" class="input-sm" />
            <input type="number" step="0.000001" id="newSiteLat" placeholder="Lat" class="input-sm" style="width: 120px;" />
            <input type="number" step="0.000001" id="newSiteLon" placeholder="Lon" class="input-sm" style="width: 120px;" />
            <button class="btn btn-sm btn-primary" id="addSiteBtn">Add Site</button>
          </div>
          ${(sites || []).length === 0 ? '<p class="text-muted">No sites defined</p>' : `
            <p class="settings-note">Changes to existing sites save automatically.</p>
            ${sites.map(s => `
              <div class="site-row" data-id="${s.id}">
                <label>Name<input type="text" class="inline-edit site-name" value="${escapeAttr(s.name)}" /></label>
                <label>Region
                  <select class="inline-edit site-region">
                    <option value="">None</option>
                    ${(regions || []).map(r =>
                      `<option value="${r.id}" ${s.region_id === r.id ? 'selected' : ''}>${escapeHTML(r.name)}</option>`
                    ).join('')}
                  </select>
                </label>
                <label>Address<input type="text" class="inline-edit site-address" value="${escapeAttr(s.address || '')}" /></label>
                <label>Latitude<input type="number" step="0.000001" class="inline-edit site-lat" value="${escapeAttr(s.gps_lat ?? '')}" /></label>
                <label>Longitude<input type="number" step="0.000001" class="inline-edit site-lon" value="${escapeAttr(s.gps_lon ?? '')}" /></label>
                <label>Tower height (m)<input type="number" step="0.1" class="inline-edit site-tower" value="${escapeAttr(s.tower_h_m ?? '')}" /></label>
                <div class="site-actions">
                  <span>Devices <strong>${s.device_count || 0}</strong></span>
                  <button class="btn btn-xs btn-danger delete-site" data-id="${s.id}">Delete site</button>
                </div>
              </div>
            `).join('')}
          `}
        </div>
        
        <div class="sr-content hidden" id="sr-assign">
          <p class="settings-note">Select devices and assign them to a site</p>
          <div class="sr-assign-controls">
            <select id="assignSiteSelect" class="select-sm">
              <option value="">Select site...</option>
              <option value="null">-- Unassign from site --</option>
              ${(sites || []).map(s => `<option value="${s.id}">${escapeHTML(s.name)}${s.region_name ? ' (' + escapeHTML(s.region_name) + ')' : ''}</option>`).join('')}
            </select>
            <button class="btn btn-sm btn-primary" id="assignDevicesBtn" disabled>Assign Selected</button>
            <span class="assign-count">0 selected</span>
          </div>
          <div class="sr-device-list" id="srDeviceList">
            Loading devices...
          </div>
        </div>
      </div>
    `
    
    // Tab switching
    container.querySelectorAll('.sr-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        container.querySelectorAll('.sr-tab').forEach(t => t.classList.remove('active'))
        tab.classList.add('active')
        container.querySelectorAll('.sr-content').forEach(c => c.classList.add('hidden'))
        container.querySelector(`#sr-${tab.dataset.tab}`).classList.remove('hidden')
        
        if (tab.dataset.tab === 'assign') {
          loadDeviceAssignList()
        }
      })
    })
    
    // Add region
    document.getElementById('addRegionBtn')?.addEventListener('click', async () => {
      const name = document.getElementById('newRegionName').value.trim()
      if (!name) return showToast('Region name required', 'error')
      const parentId = document.getElementById('newRegionParent').value || null
      try {
        await api.createRegion({ name, parent_id: parentId ? parseInt(parentId) : null })
        showToast('Region created', 'success')
        loadSitesRegionsManager()
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      }
    })
    
    // Add site
    document.getElementById('addSiteBtn')?.addEventListener('click', async () => {
      const name = document.getElementById('newSiteName').value.trim()
      if (!name) return showToast('Site name required', 'error')
      const regionId = document.getElementById('newSiteRegion').value || null
      const address = document.getElementById('newSiteAddress').value.trim()
      const lat = parseNullableFloat(document.getElementById('newSiteLat')?.value)
      const lon = parseNullableFloat(document.getElementById('newSiteLon')?.value)
      try {
        const payload = {
          name,
          region_id: regionId ? parseInt(regionId) : null,
          // CreateSite expects a string (not null). Empty string is fine; the server stores NULL.
          address: address,
        }
        if (lat !== null) payload.gps_lat = lat
        if (lon !== null) payload.gps_lon = lon

        await api.createSite(payload)
        showToast('Site created', 'success')
        loadSitesRegionsManager()
      } catch (e) {
        showToast('Failed: ' + e.message, 'error')
      }
    })
    
    // Inline edit regions
    container.querySelectorAll('.region-name, .region-parent').forEach(input => {
      input.addEventListener('change', async () => {
        const row = input.closest('tr')
        const id = row.dataset.id
        const name = row.querySelector('.region-name').value.trim()
        const parentId = row.querySelector('.region-parent').value || null
        try {
          await api.updateRegion(id, { name, parent_id: parentId ? parseInt(parentId) : null })
          showToast('Region updated', 'success')
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
          loadSitesRegionsManager()
        }
      })
    })
    
    // Inline edit sites
    container.querySelectorAll('.site-name, .site-region, .site-address, .site-lat, .site-lon, .site-tower').forEach(input => {
      input.addEventListener('change', async () => {
        const row = input.closest('.site-row')
        const id = row.dataset.id
        const name = row.querySelector('.site-name').value.trim()
        const regionId = row.querySelector('.site-region').value || null
        const address = row.querySelector('.site-address').value.trim()
        const gpsLat = parseNullableFloat(row.querySelector('.site-lat')?.value)
        const gpsLon = parseNullableFloat(row.querySelector('.site-lon')?.value)
        const towerHM = parseNullableFloat(row.querySelector('.site-tower')?.value)
        try {
          await api.updateSite(id, {
            name,
            region_id: regionId ? parseInt(regionId) : null,
            address: address || null,
            gps_lat: gpsLat,
            gps_lon: gpsLon,
            tower_h_m: towerHM,
          })
          showToast('Site updated', 'success')
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
          loadSitesRegionsManager()
        }
      })
    })
    
    // Delete region
    container.querySelectorAll('.delete-region').forEach(btn => {
      btn.addEventListener('click', async () => {
        const confirmed = await showConfirmDialog(
          'The region will be removed and its sites will become unassigned. Device records are not deleted.',
          {
            title: 'Delete region?',
            eyebrow: 'Inventory structure',
            confirmText: 'Delete region',
            tone: 'warning',
            calloutTitle: 'Site organization will change immediately.'
          }
        )
        if (!confirmed) return
        try {
          await api.deleteRegion(btn.dataset.id)
          showToast('Region deleted', 'success')
          loadSitesRegionsManager()
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
        }
      })
    })
    
    // Delete site
    container.querySelectorAll('.delete-site').forEach(btn => {
      btn.addEventListener('click', async () => {
        const confirmed = await showConfirmDialog(
          'The site will be removed and its devices will become unassigned. Device records are not deleted.',
          {
            title: 'Delete site?',
            eyebrow: 'Inventory structure',
            confirmText: 'Delete site',
            tone: 'warning',
            calloutTitle: 'Device site assignments will be cleared.'
          }
        )
        if (!confirmed) return
        try {
          await api.deleteSite(btn.dataset.id)
          showToast('Site deleted', 'success')
          loadSitesRegionsManager()
        } catch (e) {
          showToast('Failed: ' + e.message, 'error')
        }
      })
    })
    
  } catch (e) {
    container.innerHTML = `<p class="error">Error loading sites/regions: ${escapeHTML(e.message)}</p>`
  }
}

// Load device list for site assignment
async function loadDeviceAssignList() {
  const container = document.getElementById('srDeviceList')
  if (!container) return
  
  const devices = store.devices || []
  const sites = await api.sites()
  const siteMap = {}
  for (const s of (sites || [])) {
    siteMap[s.id] = s.name
  }
  
  // Only show APs and unparented STAs
  const assignable = devices.filter(d => !d.parent_id)
  
  container.innerHTML = `
    <div class="sr-device-filter">
      <input type="text" id="srDeviceFilter" placeholder="Filter devices..." class="input-sm" />
      <label><input type="checkbox" id="srShowAll" /> Show STAs too</label>
    </div>
    <div class="sr-device-table-wrap">
      <table class="sr-table sr-device-table">
        <thead><tr><th><input type="checkbox" id="srSelectAll" /></th><th>Device</th><th>IP</th><th>Current Site</th></tr></thead>
        <tbody>
          ${assignable.map(d => `
            <tr data-id="${d.id}">
              <td><input type="checkbox" class="sr-device-cb" data-id="${d.id}" /></td>
              <td>${escapeHTML(d.hostname || d.product || 'Unknown')}</td>
              <td>${escapeHTML(d.ip_address || '-')}</td>
              <td>${d.site_id ? escapeHTML(siteMap[d.site_id] || 'Unknown') : '<span class="text-muted">None</span>'}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `
  
  // Filter
  document.getElementById('srDeviceFilter')?.addEventListener('input', (e) => {
    const filter = e.target.value.toLowerCase()
    container.querySelectorAll('tbody tr').forEach(row => {
      const text = row.textContent.toLowerCase()
      row.style.display = text.includes(filter) ? '' : 'none'
    })
  })
  
  // Select all
  document.getElementById('srSelectAll')?.addEventListener('change', (e) => {
    container.querySelectorAll('.sr-device-cb').forEach(cb => {
      if (cb.closest('tr').style.display !== 'none') {
        cb.checked = e.target.checked
      }
    })
    updateAssignCount()
  })
  
  // Individual selection
  container.querySelectorAll('.sr-device-cb').forEach(cb => {
    cb.addEventListener('change', updateAssignCount)
  })
  
  // Assign button
  document.getElementById('assignDevicesBtn')?.addEventListener('click', async () => {
    const siteId = document.getElementById('assignSiteSelect').value
    if (!siteId) return showToast('Select a site first', 'error')
    
    const selected = [...container.querySelectorAll('.sr-device-cb:checked')].map(cb => parseInt(cb.dataset.id))
    if (selected.length === 0) return showToast('No devices selected', 'error')
    
    try {
      const siteVal = siteId === 'null' ? null : parseInt(siteId)
      await api.bulkAssignSite(selected, siteVal)
      showToast(`${selected.length} device(s) assigned`, 'success')
      await refreshDevices()
      loadDeviceAssignList()
    } catch (e) {
      showToast('Failed: ' + e.message, 'error')
    }
  })
  
  // Site select enables button
  document.getElementById('assignSiteSelect')?.addEventListener('change', updateAssignCount)
}

function updateAssignCount() {
  const selected = document.querySelectorAll('#srDeviceList .sr-device-cb:checked').length
  const countEl = document.querySelector('.assign-count')
  const btn = document.getElementById('assignDevicesBtn')
  if (countEl) countEl.textContent = `${selected} selected`
  if (btn) btn.disabled = selected === 0 || !document.getElementById('assignSiteSelect')?.value
}

// Scheduler page - hierarchical device picker and job management
function renderSchedulerPage(container) {
  const canEdit = canEditFleet()
  const admin = store.user?.roles?.includes('administrator')
  container.innerHTML = `
    <div class="page scheduler-page admin-page">
      <div class="admin-toolbar">
        <h3>Scheduler</h3>
        <nav class="section-menu" aria-label="Scheduler sections">
          <button type="button" data-admin-view="jobs">Jobs</button>
          ${canEdit ? '<button type="button" data-admin-view="create">New job</button>' : ''}
          <button type="button" data-admin-view="maintenance">Maintenance windows</button>
          ${admin ? '<button type="button" data-admin-view="settings">Settings</button>' : ''}
        </nav>
        ${canEdit ? '<button type="button" class="btn btn-primary hidden" data-admin-panel="create" id="createJob" disabled>Review job</button>' : ''}
      </div>
      <section class="admin-content" data-admin-panel="jobs">
        <div class="admin-subhead">
          <h4>Scheduled jobs <small id="jobCount" role="status">Loading…</small></h4>
          <div class="admin-actions">
            <label for="jobsStatusFilter">Status</label>
            <select id="jobsStatusFilter">
              <option value="all">All jobs</option>
              <option value="active">All active</option>
              <option value="pending">Pending</option>
              <option value="blocked">Blocked</option>
              <option value="running">Running</option>
              <option value="done">All finished</option>
              <option value="completed">Completed</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <button type="button" class="btn btn-secondary" id="refreshJobs">Refresh</button>
          </div>
        </div>
        <div id="jobsList"></div>
      </section>
      ${canEdit ? '<section class="admin-content hidden" data-admin-panel="create" id="schedulerCreate"></section>' : ''}
      <section class="admin-content hidden" data-admin-panel="maintenance">
        <div class="admin-subhead">
          <h4>Maintenance windows</h4>
          ${admin ? '<button type="button" class="btn btn-primary" id="addMaintenanceWindow">Add window</button>' : ''}
        </div>
        <div id="maintenanceList"></div>
      </section>
      ${admin ? `
        <section class="admin-content hidden" data-admin-panel="settings">
          <div class="admin-subhead"><h4>Scheduler settings</h4></div>
          <div id="schedulerSettings"></div>
        </section>` : ''}
    </div>
  `

  const page = container.querySelector('.scheduler-page')
  const create = page.querySelector('#schedulerCreate')
  const selectView = setupAdminViews(page, view => {
    if (view === 'jobs') loadScheduledJobs()
    if (view === 'create' && !create.firstElementChild) setupJobForm(page, create, selectView)
    if (view === 'maintenance') loadMaintenanceWindows()
    if (view === 'settings' && !page.querySelector('#schedulerSettings form')) loadSchedulerSettings()
  })
  page.querySelector('#refreshJobs').addEventListener('click', loadScheduledJobs)
  page.querySelector('#addMaintenanceWindow')?.addEventListener('click', () => showMaintenanceWindowModal())
}

function setupJobForm(page, create, selectView) {
  create.innerHTML = `
    <div class="scheduler-layout">
      <section class="scheduler-options">
        <div class="admin-subhead"><h4>Job details</h4></div>
        <div class="scheduler-fields">
          <label for="jobType">Action
            <select id="jobType">
              <option value="upgrade">Firmware upgrade</option>
              <option value="reboot">Reboot</option>
            </select>
          </label>
          <div class="scheduler-fields" id="firmwareSelectGroup">
            <label for="firmwareSelect">Target version
              <select id="firmwareSelect"><option value="">Loading firmware…</option></select>
              <small>Each radio uses the matching file for its model.</small>
            </label>
            <label class="scheduler-check"><input type="checkbox" id="jobFanout">Include stations of selected APs</label>
            <label class="scheduler-check"><input type="checkbox" id="jobForce">Reinstall the same version if present</label>
          </div>
          <label for="scheduleType">Schedule
            <select id="scheduleType">
              <option value="now">Run now</option>
              <option value="later">Run later</option>
              <option value="recurring">Recurring</option>
            </select>
          </label>
          <label for="scheduleTime" class="hidden" id="scheduleTimeGroup">First run (local time)
            <input type="datetime-local" id="scheduleTime">
          </label>
          <label for="repeatCron" class="hidden" id="repeatGroup">Repeat after completion
            <select id="repeatCron">
              <option value="@daily">Daily</option>
              <option value="@weekly">Weekly</option>
              <option value="@hourly">Hourly</option>
              <option value="12h">Every 12 hours</option>
            </select>
          </label>
        </div>
      </section>
      <section class="scheduler-targets">
        <div class="admin-subhead">
          <h4>Target devices <small id="selectionCount" role="status">0 selected</small></h4>
          <div class="admin-actions">
            <button type="button" class="btn btn-secondary" id="showSelected" aria-pressed="false" disabled>Show selected</button>
            <button type="button" class="btn btn-secondary" id="clearSelection" disabled>Clear</button>
          </div>
        </div>
        <div id="targetFilters" class="target-filters hidden">
          <input type="search" id="pickerSearch" placeholder="Search name, address, model or AP" autocomplete="off" aria-label="Search target devices">
          <select id="pickerRole" aria-label="Role">
            <option value="">All roles</option><option value="ap">APs only</option><option value="sta">Stations only</option>
          </select>
          <select id="pickerRegion" aria-label="Region"></select>
          <select id="pickerSite" aria-label="Site"></select>
          <select id="pickerAP" aria-label="AP and its stations"></select>
        </div>
        <div class="admin-actions target-bulk">
          <span id="targetCount" role="status">Loading devices…</span>
          <button type="button" id="selectMatching" class="btn btn-secondary" disabled>Select all matching</button>
        </div>
        <div id="targetList"></div>
        <button type="button" class="btn btn-secondary admin-more hidden" id="moreTargets">Show more</button>
      </section>
    </div>`

  const get = id => page.querySelector('#' + id)
  const selection = new Set()
  const review = get('createJob')
  let rows = []
  let matching = []
  let selectedOnly = false
  let limit = 50
  let submitting = false

  function renderSelection() {
    const count = selection.size.toLocaleString()
    get('selectionCount').textContent = `${count} selected`
    get('clearSelection').disabled = !selection.size
    get('showSelected').disabled = !selection.size
    get('showSelected').textContent = selectedOnly ? 'Back to filters' : 'Show selected'
    get('showSelected').setAttribute('aria-pressed', String(selectedOnly))
    get('selectMatching').disabled = !matching.length || matching.every(row => selection.has(row.id))
    review.disabled = submitting || !selection.size
    review.textContent = submitting ? 'Scheduling…' : `Review job (${count})`
  }

  function renderTargets(reset = true) {
    if (reset) limit = 50
    if (!selection.size) selectedOnly = false
    get('targetFilters').classList.toggle('hidden', selectedOnly)
    get('selectMatching').classList.toggle('hidden', selectedOnly)
    matching = selectedOnly ? rows.filter(row => selection.has(row.id)) : matchingTargets(rows, {
      query: get('pickerSearch').value, role: get('pickerRole').value,
      region: get('pickerRegion').value, site: get('pickerSite').value, ap: get('pickerAP').value
    })
    const visible = matching.slice(0, limit)
    const total = matching.length.toLocaleString()
    get('targetCount').textContent = `Showing ${visible.length.toLocaleString()} of ${total} ${selectedOnly ? 'selected' : 'matching'}`
    get('selectMatching').textContent = `Select all ${total}`
    get('targetList').innerHTML = visible.length ? visible.map(row => `
      <label class="target-row">
        <input type="checkbox" value="${row.id}" ${selection.has(row.id) ? 'checked' : ''}>
        <span class="target-role">${row.role.toUpperCase()}</span>
        <span><strong>${escapeHTML(row.name)}</strong>
          ${row.parentName ? `<small>AP · ${escapeHTML(row.parentName)}</small>` : ''}
        </span>
        <span>${escapeHTML(row.address !== row.name ? row.address : '')}</span>
        <span>${escapeHTML(row.siteName)}</span>
      </label>`).join('') : '<p class="empty-state">No matching devices.</p>'
    get('moreTargets').classList.toggle('hidden', matching.length <= limit)
    renderSelection()
  }

  async function loadTargets() {
    try {
      await requireInventory()
      const [regions, sites] = await Promise.all([api.regions(), api.sites()])
      if (!page.isConnected) return
      rows = schedulerTargets(store.devices || [], sites || [], regions || [])
      const options = items => items.map(item => selectOption(item.id, item.name, '')).join('')
      get('pickerRegion').innerHTML = '<option value="">All regions</option><option value="0">No region</option>' + options(regions || [])
      function loadSites() {
        const region = get('pickerRegion').value
        const choices = (sites || []).filter(site => !region || Number(site.region_id || 0) === Number(region))
        get('pickerSite').innerHTML = '<option value="">All sites</option>' +
          (Number(region) ? '' : '<option value="0">Unassigned</option>') + options(choices)
        loadAPs()
      }
      function loadAPs() {
        const parents = matchingTargets(rows, { region: get('pickerRegion').value, site: get('pickerSite').value, role: 'ap' })
        get('pickerAP').innerHTML = '<option value="">All AP groups</option>' + options(parents)
      }
      get('pickerRegion').addEventListener('change', loadSites)
      get('pickerSite').addEventListener('change', loadAPs)
      get('targetFilters').addEventListener('change', event => {
        if (event.target.tagName === 'SELECT') renderTargets()
      })
      get('pickerSearch').addEventListener('input', () => renderTargets())
      loadSites()
      renderTargets()
    } catch (error) {
      get('targetCount').textContent = `Could not load devices. ${error.message}`
      get('targetList').innerHTML = '<button type="button" class="btn btn-secondary">Try again</button>'
      get('targetList').querySelector('button').addEventListener('click', loadTargets)
    }
  }

  get('targetList').addEventListener('change', event => {
    const id = Number(event.target.value)
    if (event.target.checked) selection.add(id)
    else selection.delete(id)
    if (selectedOnly) renderTargets(false)
    else renderSelection()
  })
  get('moreTargets').addEventListener('click', () => { limit += 50; renderTargets(false) })
  get('selectMatching').addEventListener('click', () => {
    for (const row of matching) selection.add(row.id)
    renderTargets(false)
  })
  get('showSelected').addEventListener('click', () => { selectedOnly = !selectedOnly; renderTargets() })
  get('clearSelection').addEventListener('click', () => { selection.clear(); renderTargets() })
  get('scheduleType').addEventListener('change', event => {
    get('scheduleTimeGroup').classList.toggle('hidden', event.target.value === 'now')
    get('repeatGroup').classList.toggle('hidden', event.target.value !== 'recurring')
  })
  get('jobType').addEventListener('change', event => {
    get('firmwareSelectGroup').classList.toggle('hidden', event.target.value !== 'upgrade')
  })
  loadTargets()
  loadFirmwareList(get('firmwareSelect'))

  review.onclick = async () => {
    if (submitting || !canEditFleet()) return
    const schedule = get('scheduleType').value
    let job
    try {
      job = scheduledJobRequest({
        type: get('jobType').value, version: get('firmwareSelect').value, schedule,
        time: get('scheduleTime').value, repeat: get('repeatCron').value,
        fanout: get('jobFanout').checked, force: get('jobForce').checked
      }, selection)
    } catch (error) {
      showToast(error.message, 'error')
      get(get('jobType').value === 'upgrade' && !get('firmwareSelect').value ? 'firmwareSelect' : 'scheduleTime').focus()
      return
    }
    const action = job.type === 'upgrade' ? `Upgrade to ${job.params.firmware_version}` : 'Reboot'
    const when = schedule === 'now' ? 'Run as soon as possible' : `First run ${new Date(job.scheduledAt).toLocaleString()}`
    const recurrence = job.repeat ? `. Repeat ${get('repeatCron').selectedOptions[0].textContent.toLowerCase()} after completion` : ''
    const count = job.ids.length
    const additional = job.params.fanout ? rows.filter(row => selection.has(row.parentId) && !selection.has(row.id)).length : 0
    const message = [
      count <= 3 ? rows.filter(row => selection.has(row.id)).map(row => row.name).join(', ') : '',
      `${when}${recurrence}.`,
      job.params.fanout ? `Include stations of selected APs at run time (${additional.toLocaleString()} additional now).` : '',
      job.params.force ? 'Reinstall even if already on the target version.' : ''
    ].filter(Boolean).join('\n')
    const confirmed = await showConfirmDialog(message, {
      title: `${action}?`, eyebrow: 'Review scheduled job', tone: 'warning',
      calloutTitle: `${count.toLocaleString()} selected device${count === 1 ? '' : 's'}`,
      confirmText: schedule === 'now' ? 'Run job' : 'Schedule job'
    })
    if (!confirmed || !page.isConnected || !canEditFleet()) return
    if (schedule !== 'now' && Date.parse(job.scheduledAt) <= Date.now()) {
      showToast('The scheduled time has passed. Choose a future time.', 'error')
      return
    }
    submitting = true
    renderSelection()
    try {
      await api.createJob(job.type, job.ids, job.params, job.scheduledAt, job.repeat)
      showToast('Job created', 'success')
      if (!page.isConnected) return
      create.replaceChildren()
      review.onclick = null
      review.disabled = true
      get('jobsStatusFilter').value = 'all'
      if (page.dataset.view === 'create') selectView('jobs')
      else loadScheduledJobs()
    } catch (error) {
      submitting = false
      renderSelection()
      showToast(`Could not create job. ${error.message}`, 'error')
    }
  }
}

async function loadFirmwareList(select) {
  try {
    const versions = await api.firmwareVersions()
    select.replaceChildren(new Option(versions?.length ? 'Choose version' : 'No firmware available', ''))
    for (const version of versions || []) {
      const option = new Option(`${version.version} · ${version.platform || 'Unknown'}`, version.version)
      if (version.flavors?.length) option.title = version.flavors.join(', ')
      select.add(option)
    }
  } catch (error) {
    select.innerHTML = '<option value="">Could not load firmware</option>'
    if (select.isConnected) showToast(error.message, 'error')
  }
}

// Logs page
async function renderLogsPage(container) {
  container.innerHTML = `
    <div class="page">
      <table class="logs-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Device</th>
            <th>Action</th>
            <th>User</th>
          </tr>
        </thead>
        <tbody id="logsBody">
          <tr><td colspan="4">Loading...</td></tr>
        </tbody>
      </table>
    </div>
  `
  
  try {
    const logs = await api.logs()
    renderLogs(document.getElementById('logsBody'), logs)
  } catch (e) {
    document.getElementById('logsBody').innerHTML = `<tr><td colspan="4">Error: ${escapeHTML(e.message)}</td></tr>`
  }
}

// Format file size
function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

// ===== MAP PAGE =====
let mapInstance = null
let mapRadios = null
let mapFilterMode = 'all'

function disposeMap() {
  mapInstance?.remove()
  mapInstance = mapRadios = null
  window._mapFilteredDevices = null
}

function renderMapPage(container) {
  mapFilterMode = 'all'
  container.innerHTML = `
    <div class="page page-map">
      <div class="map-toolbar">
        <div class="btn-group map-filter-group">
          <button class="btn btn-secondary active" id="mapShowAll">Show All</button>
          <button class="btn btn-secondary" id="mapShowAPs">Show APs</button>
          <button class="btn btn-secondary" id="mapShowSTAs">Show STAs</button>
        </div>
        <label class="form-check-inline">
          <input type="checkbox" id="mapShowLinks" checked /> Show Links
        </label>
        <button class="btn btn-secondary" id="mapCenterAll">Center All</button>
        <div class="map-toolbar-spacer"></div>
        <button class="btn btn-secondary" id="mapExportKMZ">Export KMZ</button>
      </div>
      <div id="mapContainer" class="map-container"></div>
    </div>
  `
  
  // Set up filter button handlers
  document.getElementById('mapShowAll')?.addEventListener('click', () => setMapFilter('all'))
  document.getElementById('mapShowAPs')?.addEventListener('click', () => setMapFilter('aps'))
  document.getElementById('mapShowSTAs')?.addEventListener('click', () => setMapFilter('stas'))
  
  // Initialize map
  initMap()
}

function setMapFilter(mode) {
  mapFilterMode = mode
  // Update button states
  document.querySelectorAll('.map-filter-group .btn').forEach(btn => btn.classList.remove('active'))
  if (mode === 'all') document.getElementById('mapShowAll')?.classList.add('active')
  else if (mode === 'aps') document.getElementById('mapShowAPs')?.classList.add('active')
  else if (mode === 'stas') document.getElementById('mapShowSTAs')?.classList.add('active')
  // Reinit map with new filter
  initMap()
}

function getMapFilteredDevices() {
  const filter = (store.treeFilter || '').trim().toLowerCase()
  const devices = store.browseDevices
  const directMatches = new Set()
  if (filter) {
    devices.forEach(d => {
      const matches = (d.telemetryd && taranaMatches(d, filter)) || (d.hostname || '').toLowerCase().includes(filter) ||
                      (d.ip_address || '').toLowerCase().includes(filter) ||
                      (d.site_name || '').toLowerCase().includes(filter)
      if (matches) directMatches.add(d.id)
    })
  }
  return devices.filter(d => {
    const isAP = d.telemetryd ? d.role === 'ap' : !d.parent_id
    if (mapFilterMode === 'aps' && !isAP) return false
    if (mapFilterMode === 'stas' && isAP) return false
    const status = store.getStatus(d)
    if (status === 'online' && !store.filters.online) return false
    if (status === 'offline' && !store.filters.offline) return false
    if (status === 'unknown' && !store.filters.unknown) return false
    if (!filter) return true
    if (directMatches.has(d.id)) return true
    if (d.parent_id && directMatches.has(d.parent_id)) return true
    if (isAP && store.getSTAs(d.id).some(sta => directMatches.has(sta.id))) return true
    return false
  })
}

function focusMapDevice(deviceId, retry = 0) {
  if (store.currentPage !== 'map') return false
  if (mapRadios?.focus(deviceId)) return true
  if (retry < 4) setTimeout(() => focusMapDevice(deviceId, retry + 1), 100)
  return false
}

function mapDeviceStatus(device) {
  const status = store.getStatus(device)
  if (status === 'online') return { label: 'Online', color: device.parent_id ? '#2196f3' : '#00c853' }
  if (status === 'offline') return { label: 'Offline', color: '#f44336' }
  return { label: status === 'upgrading' ? 'Upgrading' : 'Unknown', color: '#ffcc00' }
}

function mapPopup(device) {
  const productInfo = device.product || device.model || ''
  const reading = preferredSignal(device)
  const {label} = mapDeviceStatus(device)
  return `
          <strong>${escapeHTML(device.hostname || device.ip_address)}</strong> · ${label}<br>
          ${productInfo ? escapeHTML(productInfo) + '<br>' : ''}${device.ip_address ? 'IP: ' + escapeHTML(device.ip_address) + '<br>' : ''}
          ${device.telemetryd ? `<button type="button" data-tarana-id="${device.id}">View Tarana details</button><br>` : ''}
          ${device.platform === 'cambium' ? `<button type="button" data-pmp-id="${device.id}">View Cambium details</button>` :
            device.telemetryd ? escapeHTML(device.collector) + (device.role === 'sta' ? ' · Excess loss ' + lossText(linkBudget(device)) : '') :
            reading.label + ' · ' + (reading.signal ? `${Number(reading.signal).toFixed(1)} dBm` : 'N/A')}
        `
}

function mapLinkColor(device) {
  if (device.telemetryd) return mapDeviceStatus(device).color
  const reading = preferredSignal(device)
  const quality = reading.quality || getSignalQuality(reading.signal || -70, reading.band)
  return quality === 'excellent' || quality === 'good' ? '#00c853' : quality === 'fair' ? '#ffc107' : '#f44336'
}

function initMap() {
  const container = document.getElementById('mapContainer')
  if (!container) return
  if (!window.L) {
    container.textContent = 'Leaflet could not load.'
    return
  }
  const devices = getMapFilteredDevices()
  const points = devices.filter(d => d.gps_lat && d.gps_lon)
  window._mapFilteredDevices = devices
  document.getElementById('mapExportKMZ').onclick = exportMapKMZ
  if (!points.length && !mapInstance) {
    container.textContent = !devices.length ? 'No devices match the current filters.' : 'No matching devices have GPS coordinates.'
    return
  }
  const toggle = document.getElementById('mapShowLinks')
  try {
    if (!mapInstance) {
      container.replaceChildren()
      mapInstance = L.map(container).setView([points[0].gps_lat,points[0].gps_lon], 10)
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        className: 'wavecontrol-map-tiles',
        maxZoom: 19
      }).addTo(mapInstance)
      mapRadios = radioOverlay(L, mapInstance, mapDeviceStatus, mapLinkColor, mapPopup)
      document.getElementById('mapCenterAll').onclick = () => mapRadios?.center()
      toggle.onchange = () => mapRadios?.setLinks(toggle.checked)
      requestAnimationFrame(() => mapInstance?.invalidateSize())
    }
    mapRadios.update(points, toggle.checked)
    document.getElementById('mapCenterAll').disabled = !points.length
    container.querySelector('.map-empty')?.remove()
    if (!points.length) {
      const message = document.createElement('div')
      message.className = 'map-empty'
      message.textContent = 'No matching devices with GPS coordinates'
      container.append(message)
    }
  } catch (e) {
    disposeMap()
    console.error('Map error:', e)
    container.textContent = 'Map error: ' + e.message
  }
}

// Generate KML content for devices
function generateKML(devices, title) {
  const placemarks = devices.map(device => {
    const name = device.hostname || device.ip_address || 'Unknown'
    const isAP = !device.parent_id
    const { label, color } = mapDeviceStatus(device)
    const { signal } = preferredSignal(device)
    
    // Build description with device details
    const descParts = [
      `Type: ${isAP ? 'AP' : 'STA'}`,
      `Status: ${label}`,
      `IP: ${device.ip_address || 'N/A'}`,
      `MAC: ${device.mac || 'N/A'}`,
      `Product: ${device.product || device.model || 'N/A'}`
    ]
    if (signal) descParts.push(`Signal: ${signal} dBm`)
    if (device.site_name) descParts.push(`Site: ${device.site_name}`)
    if (device.distance) descParts.push(`Distance: ${(device.distance/1000).toFixed(2)} km`)
    
    const description = descParts.join('\n')
    
    // Icon style based on device type and status
    const iconColor = 'ff' + color.slice(5, 7) + color.slice(3, 5) + color.slice(1, 3) // KML uses AABBGGRR.
    const iconScale = isAP ? 1.2 : 0.9
    
    return `
    <Placemark>
      <name>${escapeXML(name)}</name>
      <description>${escapeXML(description)}</description>
      <Style>
        <IconStyle>
          <color>${iconColor}</color>
          <scale>${iconScale}</scale>
          <Icon>
            <href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href>
          </Icon>
        </IconStyle>
        <LabelStyle>
          <scale>0.8</scale>
        </LabelStyle>
      </Style>
      <Point>
        <coordinates>${device.gps_lon},${device.gps_lat},0</coordinates>
      </Point>
    </Placemark>`
  }).join('\n')
  
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXML(title)}</name>
    <description>Exported from waveControl</description>
    ${placemarks}
  </Document>
</kml>`
}

// Export map data as KMZ file - exports whatever is currently displayed
async function exportMapKMZ() {
  // Use the currently filtered devices from the map
  const filteredDevices = window._mapFilteredDevices || store.devices
  const devicesWithGPS = filteredDevices.filter(d => d.gps_lat && d.gps_lon)
  
  if (devicesWithGPS.length === 0) {
    showToast('No devices with GPS coordinates to export', 'warning')
    return
  }
  
  // Generate title based on current filter mode
  let title = 'waveControl'
  if (mapFilterMode === 'aps') title += ' - APs'
  else if (mapFilterMode === 'stas') title += ' - STAs'
  if (store.treeFilter) title += ` (${store.treeFilter})`
  
  const kmlContent = generateKML(devicesWithGPS, title)
  
  // Check if JSZip is available
  if (typeof window.JSZip === 'undefined') {
    // Fall back to KML download
    console.warn('JSZip not available, downloading as KML')
    downloadFile(kmlContent, 'wavecontrol-map.kml', 'application/vnd.google-earth.kml+xml')
    return
  }
  
  // Create KMZ (zip containing doc.kml)
  try {
    const zip = new window.JSZip()
    zip.file('doc.kml', kmlContent)
    
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
    const filename = 'wavecontrol-map.kmz'
    
    // Download the file
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    
    console.log(`Exported ${devicesWithGPS.length} devices to ${filename}`)
  } catch (e) {
    console.error('KMZ export error:', e)
    showToast('KMZ export failed: ' + e.message, 'error')
  }
}

// Helper to download a file
function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// Escape XML special characters
function escapeXML(str) {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// ===== QUALITY PAGE =====
function renderAssociationsPage(container) {
  // Get unique sites for filter
  const sites = [...new Set(store.devices.map(d => d.site_name).filter(Boolean))].sort()
  const siteOptions = sites.length > 0 
    ? `<option value="">All Sites (${sites.length})</option>` + sites.map(s => `<option value="${escapeAttr(s)}">${escapeHTML(s)}</option>`).join('')
    : '<option value="">All Sites</option>'
  
  // Preserve tab state (legacy: "aps" -> "signal")
  let currentTab = window.assocCurrentTab || 'signal'
  if (currentTab === 'aps' || (currentTab === 'cambium' && !store.pmp.devices.length)) currentTab = 'signal'
  window.assocCurrentTab = currentTab
  
  container.innerHTML = `
    <div class="page page-associations">
      <div class="assoc-header">
        <div class="assoc-tabs">
          <button class="assoc-tab ${currentTab === 'signal' ? 'active' : ''}" data-tab="signal">Signal Levels</button>
          <button class="assoc-tab ${currentTab === 'modulation' ? 'active' : ''}" data-tab="modulation">Modulation Rates</button>
          <button class="assoc-tab ${currentTab === 'issues' ? 'active' : ''}" data-tab="issues">Issues Queue</button>
          <button class="assoc-tab ${currentTab === 'interference' ? 'active' : ''}" data-tab="interference">Interference <span id="interferenceCount"></span></button>
          ${store.telemetry.enabled ? `<button class="assoc-tab ${currentTab === 'tarana' ? 'active' : ''}" data-tab="tarana">Tarana</button>` : ''}
          ${store.pmp.devices.length ? `<button class="assoc-tab ${currentTab === 'cambium' ? 'active' : ''}" data-tab="cambium">Cambium</button>` : ''}
          <div class="assoc-tabs-spacer"></div>
          <button class="assoc-tab ${currentTab === 'mismatches' ? 'active' : ''}" data-tab="mismatches">Mismatches</button>
        </div>
        <div class="assoc-toolbar">
          <select id="assocSite" aria-label="Filter by site" class="form-control form-control-sm">
            ${siteOptions}
          </select>
          <input type="search" id="assocSearch" aria-label="Search access points and stations" class="form-control form-control-sm" placeholder="Search..." />
          <select id="assocSort" aria-label="Sort access points" class="form-control form-control-sm">
            <option value="poor_pct">Sort: Worst First</option>
            <option value="poor_count">Sort: Most Poor</option>
            <option value="clients">Sort: Most Clients</option>
            <option value="name">Sort: Name</option>
            <option value="health">Sort: Health</option>
          </select>
        </div>
      </div>
      <div class="assoc-main">
        <div class="assoc-content">
          <div id="assocSummary" class="assoc-summary"></div>
          <div id="assocTabContent"></div>
        </div>
      </div>
    </div>
  `
  
  // State - preserve existing state if already initialized
  if (!window.assocExpandedAPs) window.assocExpandedAPs = new Set()
  if (!window.assocCurrentTab) window.assocCurrentTab = 'signal'
  const search = container.querySelector('#assocSearch')
  let apSearch = ''
  if (currentTab === 'mismatches') search.value = store.getState().mismatchesFilter
  
  renderAssociationsContent()
  
  // Tab switching
  container.querySelectorAll('.assoc-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      container.querySelectorAll('.assoc-tab').forEach(t => t.classList.remove('active'))
      tab.classList.add('active')
      if (window.assocCurrentTab !== 'mismatches') apSearch = search.value
      window.assocCurrentTab = tab.dataset.tab
      search.value = window.assocCurrentTab === 'mismatches' ? store.getState().mismatchesFilter : apSearch
      renderAssociationsContent()
      container.querySelector('#assocTabContent').scrollTop = 0
    })
  })
  
  // Filters
  document.getElementById('assocSite')?.addEventListener('change', () => renderAssociationsContent())
  search.addEventListener('input', () => {
    if (window.assocCurrentTab === 'mismatches') store.set({ mismatchesFilter: search.value })
    renderAssociationsContent()
  })
  document.getElementById('assocSort')?.addEventListener('change', () => renderAssociationsContent())
}

function getSTAQualityBuckets(stas) {
  const buckets = { good: [], fair: [], poor: [], offline: [] }
  
  for (const sta of stas) {
    const status = store.getStatus(sta)
    const { signal, band } = preferredSignal(sta)

    // Treat as offline if:
    // 1. Status is not online, OR
    // 2. Signal is 0, null, or -100 (no reading / unreachable)
    if (status !== 'online' || !signal || signal <= -100) {
      buckets.offline.push(sta)
    } else {
      const quality = getSignalQuality(signal, band)
      if (quality === 'good') {
        buckets.good.push(sta)
      } else if (quality === 'fair') {
        buckets.fair.push(sta)
      } else {
        buckets.poor.push(sta)
      }
    }
  }
  
  return buckets
}

// ----- Directional RF quality helpers (CINR / EVM / SNR / LinkScore) -----

function getStaLinkRadio(sta) {
  if (!sta) return null;
  // Prefer the connected (active) link radio
  if (sta.radio_60ghz && sta.radio_60ghz.connected) return sta.radio_60ghz;
  if (sta.radio_ltu && sta.radio_ltu.connected) return sta.radio_ltu;
  if (sta.radio_5ghz && sta.radio_5ghz.connected) return sta.radio_5ghz;

  // Fallback: pick the first radio that exists (helps with partial / offline data)
  return sta.radio_60ghz || sta.radio_ltu || sta.radio_5ghz || null;
}

function classifyDirectionalMetric(metricType, value) {
  if (value === undefined || value === null || !Number.isFinite(value)) {
    return { quality: 'unknown', sort: Infinity };
  }

  // Thresholds are intentionally conservative and can be tuned per platform.
  switch (metricType) {
    case 'cinr': {
      if (value >= 25) return { quality: 'good', sort: -value };
      if (value >= 15) return { quality: 'warning', sort: -value };
      return { quality: 'poor', sort: -value };
    }
    case 'snr': {
      if (value >= 25) return { quality: 'good', sort: -value };
      if (value >= 15) return { quality: 'warning', sort: -value };
      return { quality: 'poor', sort: -value };
    }
    case 'link_score': {
      if (value >= 80) return { quality: 'good', sort: -value };
      if (value >= 60) return { quality: 'warning', sort: -value };
      return { quality: 'poor', sort: -value };
    }
    case 'evm': {
      // AirMAX EVM is reported as "higher is better".
      if (value >= 28) return { quality: 'good', sort: -value };
      if (value >= 22) return { quality: 'warning', sort: -value };
      return { quality: 'poor', sort: -value };
    }
    default:
      return { quality: 'unknown', sort: Infinity };
  }
}

function mergeDirectionalQualities(...qualities) {
  // Worst-of: poor > warning > good > unknown
  if (qualities.includes('poor')) return 'poor';
  if (qualities.includes('warning')) return 'warning';
  if (qualities.includes('good')) return 'good';
  return 'unknown';
}

function getStaDirectionalRFInfo(sta) {
  const radio = getStaLinkRadio(sta);
  if (!radio) {
    return null;
  }

  // Downlink: AP -> STA (STA RX)
  // Uplink:   STA -> AP (AP RX)
  //
  // Preference order:
  //   - CINR (if present)
  //   - EVM  (if present)
  //   - SNR  (Wave estimation)
  //   - LinkScore (Wave / LTU)

  const dlCandidates = [];
  const ulCandidates = [];

  if (radio.cinr && Number.isFinite(radio.cinr.dl)) dlCandidates.push({ type: 'cinr', value: radio.cinr.dl, label: `CINR ${radio.cinr.dl} dB` });
  if (radio.cinr && Number.isFinite(radio.cinr.ul)) ulCandidates.push({ type: 'cinr', value: radio.cinr.ul, label: `CINR ${radio.cinr.ul} dB` });

  if (radio.evm && Number.isFinite(radio.evm.dl)) dlCandidates.push({ type: 'evm', value: radio.evm.dl, label: `EVM ${radio.evm.dl.toFixed(1)} dB` });
  if (radio.evm && Number.isFinite(radio.evm.ul)) ulCandidates.push({ type: 'evm', value: radio.evm.ul, label: `EVM ${radio.evm.ul.toFixed(1)} dB` });

  if (radio.remote_snr !== undefined && radio.remote_snr !== null && Number.isFinite(radio.remote_snr)) dlCandidates.push({ type: 'snr', value: radio.remote_snr, label: `SNR ${radio.remote_snr} dB` });
  if (radio.snr !== undefined && radio.snr !== null && Number.isFinite(radio.snr)) ulCandidates.push({ type: 'snr', value: radio.snr, label: `SNR ${radio.snr} dB` });

  if (sta.link_score && Number.isFinite(sta.link_score.dl)) dlCandidates.push({ type: 'link_score', value: sta.link_score.dl, label: `Score ${sta.link_score.dl}%` });
  if (sta.link_score && Number.isFinite(sta.link_score.ul)) ulCandidates.push({ type: 'link_score', value: sta.link_score.ul, label: `Score ${sta.link_score.ul}%` });

  const dlQualities = dlCandidates.map(c => classifyDirectionalMetric(c.type, c.value).quality);
  const ulQualities = ulCandidates.map(c => classifyDirectionalMetric(c.type, c.value).quality);

  const dlQuality = mergeDirectionalQualities(...dlQualities);
  const ulQuality = mergeDirectionalQualities(...ulQualities);

  // Pick a primary display candidate (prefer CINR, then EVM, then SNR, then LinkScore)
  const prefOrder = { cinr: 1, evm: 2, snr: 3, link_score: 4 };
  const pickBest = (arr) => arr.slice().sort((a, b) => (prefOrder[a.type] || 99) - (prefOrder[b.type] || 99))[0] || null;

  const dlPrimary = pickBest(dlCandidates);
  const ulPrimary = pickBest(ulCandidates);

  return {
    radio,
    dl: { quality: dlQuality, primary: dlPrimary, candidates: dlCandidates },
    ul: { quality: ulQuality, primary: ulPrimary, candidates: ulCandidates }
  };
}

function computeAPData(aps) {
  return aps.map(ap => {
    const stas = store.getSTAs(ap.id)
    const buckets = getSTAQualityBuckets(stas)
    const onlineCount = stas.length - buckets.offline.length
    const readings = [...buckets.good, ...buckets.fair, ...buckets.poor].map(preferredSignal)
    const worst = readings.reduce((lowest, sample) => !lowest || sample.signal < lowest.signal ? sample : lowest, null)
    const worstSignal = worst?.signal || 0
    const worstQuality = getSignalQuality(worstSignal, worst?.band)
    const avgSignal = readings.length ? Math.round(readings.reduce((sum, r) => sum + r.signal, 0) / readings.length) : 0

    // Health score: weighted by quality buckets
    const healthScore = stas.length === 0 ? 100 :
      Math.round(((buckets.good.length * 100) + (buckets.fair.length * 60) + (buckets.poor.length * 20)) / 
      Math.max(1, onlineCount))
    
    // Poor percentage
    const poorPct = onlineCount > 0 ? Math.round((buckets.poor.length / onlineCount) * 100) : 0
    
    return { ap, stas, buckets, worstSignal, worstQuality, avgSignal, healthScore, onlineCount, poorPct }
  })
}



// ============================================
// Modulation Quality Classification (Good / Fair / Poor)
// ============================================
//
// A wireless network performs best when most clients are running in the top
// 3-4 modulation rates supported by the radio/config. We use best-effort
// heuristics per platform. Where available, we prefer per-radio MCS (tx/rx)
// and the device-reported "ideal" MCS index.
//
// IMPORTANT: These are heuristics designed for triage/visibility (not RF design).
const MODULATION_PROFILES = {
  // Wave 60GHz / AF60 / Wave MLO (802.11ad/ay style MCS tables)
  wave60: { kind: 'mcs', max: 12, goodMin: 9, fairMin: 6, criticalMax: 4 },

  // LTU (vendor-specific, but MCS tables behave similarly)
  ltu: { kind: 'mcs', max: 12, goodMin: 9, fairMin: 6, criticalMax: 4 },

  // airMAX (rate-based fallback when MCS isn't available)
  airmax_m: { kind: 'mbps', max: 15, good: 130, fair: 65, critical: 40 },
  airmax_ac: { kind: 'mbps', max: 9, good: 200, fair: 120, critical: 80 },

  // airFiber (often reports modulation in "x" style, else use Mbps fallback)
  airfiber: { kind: 'mixed', goodX: 8, fairX: 6, criticalX: 4, goodMbps: 500, fairMbps: 200, criticalMbps: 100 },

  // Generic fallback
  generic: { kind: 'mbps', good: 200, fair: 100, critical: 60 }
}

function minNonZero(a, b) {
  const aa = Number(a) || 0
  const bb = Number(b) || 0
  if (aa > 0 && bb > 0) return Math.min(aa, bb)
  return aa > 0 ? aa : bb > 0 ? bb : 0
}

function pickModulationProfile(device) {
  const key = getModulationProfileKey(device)
  return MODULATION_PROFILES[key] || MODULATION_PROFILES.generic
}

// Best-effort detection of a device's modulation profile.
function getModulationProfileKey(device) {
  const platform = (device.platform || '').toLowerCase()
  const modelText = `${device.product || ''} ${device.model || ''} ${device.hostname || ''}`.toLowerCase()

  // 60GHz/Wave-style (including AF60-like devices) uses an MCS table
  if (device.radio_60ghz?.mcs || device.signal_60ghz || platform.includes('wave') || modelText.includes('wave')) {
    return 'wave60'
  }

  // LTU
  if (device.radio_ltu?.mcs || platform === 'ltu' || modelText.includes('ltu')) {
    return 'ltu'
  }

  // airFiber families
  if (platform.includes('airfiber') || modelText.includes('airfiber')) {
    return 'airfiber'
  }

  // airMAX
  if (platform.includes('airmax') || modelText.includes('airmax')) {
    // Heuristic: treat as AC if model/product contains an "AC" token
    // Examples: NanoBeam 5AC, PowerBeam 5AC, Rocket 5AC, LiteBeam 5AC, etc.
    const isAC = /(^|\W)(5?ac|ac\b|ac\s*gen2)(\W|$)/i.test(modelText)
    return isAC ? 'airmax_ac' : 'airmax_m'
  }

  return 'generic'
}

function pickRadioWithMCS(device) {
  // Prefer 60GHz (Wave) then LTU then 5GHz
  if (device.radio_60ghz?.mcs) return { radio: device.radio_60ghz, band: '60ghz' }
  if (device.radio_ltu?.mcs) return { radio: device.radio_ltu, band: '5ghz' }
  if (device.radio_5ghz?.mcs) return { radio: device.radio_5ghz, band: '5ghz' }
  return null
}

// Extract modulation information (best effort).
// Returns null when we can't extract any usable modulation metric.
function getDeviceModulationInfo(device) {
  const profileKey = getModulationProfileKey(device)
  const profile = MODULATION_PROFILES[profileKey] || MODULATION_PROFILES.generic

  // Prefer MCS from per-radio stats (if available)
  const picked = pickRadioWithMCS(device)
  if (picked && picked.radio && picked.radio.mcs) {
    const mcs = picked.radio.mcs
    const txIdx = mcs.tx_idx || 0
    const rxIdx = mcs.rx_idx || 0
    const txLabel = mcs.tx_label || (txIdx ? `MCS ${txIdx}` : '')
    const rxLabel = mcs.rx_label || (rxIdx ? `MCS ${rxIdx}` : '')

    // Some products report modulation as "8x" labels.
    const xMatchTx = (txLabel || '').match(/(\d+)\s*x/i)
    const xMatchRx = (rxLabel || '').match(/(\d+)\s*x/i)
    if (xMatchTx || xMatchRx) {
      const txX = xMatchTx ? parseInt(xMatchTx[1], 10) : 0
      const rxX = xMatchRx ? parseInt(xMatchRx[1], 10) : 0
      const value = minNonZero(txX, rxX)
      if (value > 0) {
        return {
          profileKey,
          unit: 'x',
          value,
          tx: txX,
          rx: rxX,
          ideal: 0,
          short: `${value}x`,
          long: `Tx ${txX || '?'}x / Rx ${rxX || '?'}x`
        }
      }
    }

    const value = minNonZero(txIdx, rxIdx)
    if (value > 0) {
      // Prefer device-reported ideal MCS when present; else use a profile max.
      let ideal = minNonZero(mcs.tx_idx_ideal, mcs.rx_idx_ideal)
      if (!ideal) ideal = profile.max || 0

      const short = (txIdx || rxIdx) ? `MCS ${txIdx || '?'} / ${rxIdx || '?'}` : [txLabel, rxLabel].filter(Boolean).join(' / ')
      const long = (txLabel || rxLabel) ? `Tx ${txLabel || '?'} / Rx ${rxLabel || '?'}` : short

      return {
        profileKey,
        unit: 'mcs',
        value,
        tx: txIdx,
        rx: rxIdx,
        ideal,
        short,
        long
      }
    }
  }

  // Fallback: use per-peer Tx/Rx rates (Mbps). This is a proxy for modulation.
  const txMbps = device.tx_rate ? (Number(device.tx_rate) / 1e6) : 0
  const rxMbps = device.rx_rate ? (Number(device.rx_rate) / 1e6) : 0
  const value = minNonZero(txMbps, rxMbps)
  if (value > 0) {
    return {
      profileKey,
      unit: 'mbps',
      value,
      tx: txMbps,
      rx: rxMbps,
      ideal: 0,
      short: `${Math.round(value)} Mbps`,
      long: `Tx ${Math.round(txMbps || 0)} / Rx ${Math.round(rxMbps || 0)} Mbps`
    }
  }

  return null
}

function classifyModulationInfo(info) {
  if (!info || !info.value) return { quality: '', critical: false }

  const profile = MODULATION_PROFILES[info.profileKey] || MODULATION_PROFILES.generic

  // MCS (Wave/LTU)
  if (info.unit === 'mcs') {
    const ideal = info.ideal || profile.max || 0
    if (ideal > 0) {
      const diff = ideal - info.value
      // Good = within top ~3-4 MCS of ideal
      if (diff <= 3) return { quality: 'good', critical: false }
      // Fair = next ~3-4
      if (diff <= 6) return { quality: 'fair', critical: false }
      return { quality: 'poor', critical: diff >= 9 || info.value <= (profile.criticalMax || 0) }
    }

    if (info.value >= (profile.goodMin || 0)) return { quality: 'good', critical: false }
    if (info.value >= (profile.fairMin || 0)) return { quality: 'fair', critical: false }
    return { quality: 'poor', critical: info.value <= (profile.criticalMax || 0) }
  }

  // airFiber (x) / other "x" modulation
  if (info.unit === 'x') {
    const good = profile.goodX || 8
    const fair = profile.fairX || 6
    const critical = profile.criticalX || 4
    if (info.value >= good) return { quality: 'good', critical: false }
    if (info.value >= fair) return { quality: 'fair', critical: false }
    return { quality: 'poor', critical: info.value <= critical }
  }

  // Mbps proxy
  const mbps = info.value
  let good = profile.good
  let fair = profile.fair
  let critical = profile.critical

  // airFiber Mbps fallback
  if (profile.kind === 'mixed') {
    good = profile.goodMbps
    fair = profile.fairMbps
    critical = profile.criticalMbps
  }

  if (mbps >= good) return { quality: 'good', critical: false }
  if (mbps >= fair) return { quality: 'fair', critical: false }
  return { quality: 'poor', critical: mbps <= critical }
}

function getSTAModulationBuckets(stas) {
  const buckets = { good: [], fair: [], poor: [], offline: [], unknown: [] }

  for (const sta of stas) {
    const status = store.getStatus(sta)
    if (status !== 'online') {
      buckets.offline.push(sta)
      continue
    }
    const info = getDeviceModulationInfo(sta)
    if (!info || !info.value) {
      buckets.unknown.push(sta)
      continue
    }

    const { quality } = classifyModulationInfo(info)
    if (quality === 'good') buckets.good.push(sta)
    else if (quality === 'fair') buckets.fair.push(sta)
    else buckets.poor.push(sta)
  }

  return buckets
}

function formatModulationAvg(value, unit) {
  if (!value) return ''
  if (unit === 'mcs') return `MCS ${Math.round(value)}`
  if (unit === 'x') return `${Math.round(value)}x`
  if (unit === 'mbps') return `${Math.round(value)} Mbps`
  return String(Math.round(value))
}

function computeAPModulationData(aps) {
  return aps.map(ap => {
    const stas = store.getSTAs(ap.id)
    const buckets = getSTAModulationBuckets(stas)
    const onlineCount = buckets.good.length + buckets.fair.length + buckets.poor.length

    // Gather values (use worst direction = min)
    let unit = ''
    let values = []
    let worstInfo = null

    for (const sta of [...buckets.good, ...buckets.fair, ...buckets.poor]) {
      const info = getDeviceModulationInfo(sta)
      if (!info || !info.value) continue
      if (!unit) unit = info.unit
      values.push(info.value)
      if (!worstInfo || info.value < worstInfo.value) worstInfo = info
    }

    const worstValue = values.length > 0 ? Math.min(...values) : 0
    const avgValue = values.length > 0 ? (values.reduce((a, b) => a + b, 0) / values.length) : 0

    // Health score: weighted by buckets (same idea as signal)
    const healthScore = stas.length === 0 ? 100 :
      Math.round(((buckets.good.length * 100) + (buckets.fair.length * 60) + (buckets.poor.length * 20)) /
      Math.max(1, onlineCount))

    const poorPct = onlineCount > 0 ? Math.round((buckets.poor.length / onlineCount) * 100) : 0

    const worstDisplay = worstInfo ? worstInfo.short : ''
    const avgDisplay = avgValue > 0 ? formatModulationAvg(avgValue, unit) : ''

    return {
      ap,
      stas,
      buckets,
      worstValue,
      avgValue: avgValue ? Math.round(avgValue) : 0,
      worstDisplay,
      avgDisplay,
      unit,
      healthScore,
      onlineCount,
      poorPct
    }
  })
}

// ============================================
// Mismatches (Data Quality)
// ============================================

function renderMismatchesTab(container, summary, filter) {
  const { duplicateMacGroups, duplicateIPGroups, staParentLoops } = computeMismatches(store.devices, filter)
  const counts = {
    all: duplicateMacGroups.length + duplicateIPGroups.length + staParentLoops.length,
    mac: duplicateMacGroups.length, ip: duplicateIPGroups.length, sta: staParentLoops.length
  }
  const labels = { all: 'All', mac: 'Duplicate MACs', ip: 'IP collisions', sta: 'STA parents' }

  // Keep the controls mounted when the live inventory refreshes.
  let results = container.querySelector('.mismatch-results')
  if (!results) {
    summary.innerHTML = `
      <nav class="section-menu mismatch-menu" aria-label="Filter mismatches">
        ${Object.entries(labels).map(([key, label]) => `
          <button type="button" data-mismatch-type="${key}">${label} <span></span></button>`).join('')}
      </nav>
      <span class="mismatch-scope"></span>`
    container.innerHTML = '<div class="admin-content mismatch-results" data-type="all"></div>'
    results = container.firstElementChild
    summary.querySelector('.mismatch-menu').addEventListener('click', event => {
      const button = event.target.closest('[data-mismatch-type]')
      if (!button) return
      results.dataset.type = button.dataset.mismatchType
      renderAssociationsContent()
      container.scrollTop = 0
    })
    results.addEventListener('toggle', event => {
      const group = event.target
      if (!group.matches('.mismatch-group')) return
      const key = group.dataset.key
      const expanded = store.getState().mismatchExpanded
      if (Boolean(expanded[key]) !== group.open) {
        store.set({ mismatchExpanded: { ...expanded, [key]: group.open } })
      }
    }, true)
    results.addEventListener('click', event => {
      const button = event.target.closest('.mismatch-delete')
      if (button) deleteMismatchDevice(button)
    })
  }

  const selected = results.dataset.type
  for (const button of summary.querySelectorAll('[data-mismatch-type]')) {
    const key = button.dataset.mismatchType
    button.setAttribute('aria-pressed', String(key === selected))
    button.querySelector('span').textContent = counts[key]
  }
  summary.querySelector('.mismatch-scope').textContent = `All sites · ${store.devices.length.toLocaleString()} devices`

  const canEdit = canEditFleet()
  const sections = []
  function section(type, title, description, body) {
    if (!counts[type] || (selected !== 'all' && selected !== type)) return
    sections.push(`
      <section>
        <div class="admin-subhead"><h4>${title}</h4><span>${description}</span></div>
        ${body()}
      </section>`)
  }
  section('mac', 'Duplicate MAC addresses', 'Multiple records share a MAC address', () =>
    duplicateMacGroups.map(group => renderMismatchGroup(group, canEdit)).join(''))
  section('ip', 'IP collisions', '<span class="mismatch-live-count"></span>', () =>
    duplicateIPGroups.map(group => renderMismatchGroup(group, canEdit)).join(''))
  section('sta', 'STA parents', 'These stations have a station listed as their parent', () => `
    <table class="admin-table mismatch-table">
      <thead><tr><th>Station</th><th>Station IP</th><th>Parent station</th><th>Parent IP</th></tr></thead>
      <tbody>${staParentLoops.map(({ sta, parent }) => `
        <tr>
          <td data-label="Station">${mismatchDeviceLink(sta)}</td>
          <td data-label="Station IP">${escapeHTML(deviceIP(sta) || '—')}</td>
          <td data-label="Parent station">${mismatchDeviceLink(parent)}</td>
          <td data-label="Parent IP">${escapeHTML(deviceIP(parent) || '—')}</td>
        </tr>`).join('')}
      </tbody>
    </table>`)

  const empty = {
    all: 'No mismatches detected.', mac: 'No duplicate MAC addresses.',
    ip: 'No IP collisions.', sta: 'No stations have a station as their parent.'
  }
  const message = filter.trim() ? 'No results for this search.' : empty[selected]
  const html = sections.join('') || `<div class="empty-state" role="status">${message}</div>`
  // Signal updates arrive much more often than inventory changes. Replacing
  // unchanged rows would interrupt keyboard focus and native disclosures.
  if (html !== results.renderedMarkup) {
    results.renderedMarkup = html
    results.innerHTML = html
    const expanded = store.getState().mismatchExpanded
    for (const group of results.querySelectorAll('.mismatch-group')) {
      group.open = Boolean(expanded[group.dataset.key])
    }
  }
  updateMismatchAvailability(results)
}

// Shared inventory addresses can outlive a reassignment. Update live status
// in place so a change on another radio doesn't close or move the open row.
function updateMismatchAvailability(results) {
  let simultaneous = 0
  for (const group of results.querySelectorAll('.mismatch-group')) {
    const cells = group.querySelectorAll('.mismatch-status')
    let online = 0
    for (const cell of cells) {
      const device = store.getDeviceById(Number(cell.dataset.id))
      const status = device ? store.getStatus(device) : 'unknown'
      if (status === 'online') online++
      if (cell.dataset.status !== status) {
        cell.dataset.status = status
        cell.innerHTML = `<span><span class="status-dot ${escapeAttr(status)}"></span> ${escapeHTML(status)}</span>`
      }
      const reason = device ? store.statusExplanation(device) : ''
      if (cell.title !== reason) cell.title = reason
    }
    const count = group.querySelector('.mismatch-online')
    if (count) {
      const text = `${online} of ${cells.length} online`
      if (count.textContent !== text) count.textContent = text
      count.classList.toggle('multiple-online', online > 1)
      if (online > 1) simultaneous++
    }
  }
  const summary = results.querySelector('.mismatch-live-count')
  if (summary) summary.textContent = `${simultaneous} shared IP${simultaneous === 1 ? '' : 's'} with multiple radios online`
}

function mismatchDeviceLink(device) {
  const name = device.hostname || device.name || deviceIP(device) || device.mac || 'Device'
  return `<button type="button" class="detail-link detail-link-button mismatch-link" data-wc-action="select-device" data-device-id="${escapeAttr(device.id)}">${escapeHTML(name)} <span>#${escapeHTML(device.id)}</span></button>`
}

function renderMismatchGroup(group, canEdit) {
  const key = group.mac ? `mac:${group.mac}` : `ip:${group.ip}`
  const list = values => values.length ? escapeHTML(values.slice(0, 3).join(', ')) +
    (values.length > 3 ? ` +${values.length - 3} more` : '') : '—'
  return `
    <details class="mismatch-group" data-key="${escapeAttr(key)}">
      <summary>
        <strong>${escapeHTML(group.mac || group.ip)}</strong>
        ${group.ip ? '<span class="mismatch-online"></span>' : `<span>${group.devices.length} devices</span>`}
        ${group.mac ? `<span class="mismatch-ips"><b>IPs</b> ${list(group.ips)}</span>` : `
          <span><b>SSIDs</b> ${list(group.ssids)}</span>
          <span><b>MACs</b> ${list(group.macs)}</span>`}
      </summary>
      <table class="admin-table mismatch-table">
        <thead><tr>
          <th>Device</th><th>Status</th><th>IP address</th><th>MAC address</th><th>SSID</th><th>Platform</th>
          ${canEdit ? '<th class="mismatch-action">Action</th>' : ''}
        </tr></thead>
        <tbody>${group.devices.map(d => `
          <tr>
            <td data-label="Device">${mismatchDeviceLink(d)}</td>
            <td data-label="Status" class="mismatch-status" data-id="${escapeAttr(d.id)}"></td>
            <td data-label="IP address">${escapeHTML(deviceIP(d) || '—')}</td>
            <td data-label="MAC address">${escapeHTML(d.mac || '—')}</td>
            <td data-label="SSID">${escapeHTML(d.ssid || '—')}</td>
            <td data-label="Platform">${escapeHTML(d.platform || d.Platform || '—')}</td>
            ${canEdit ? `<td><div class="admin-actions"><button type="button" class="btn btn-danger mismatch-delete"
              data-id="${escapeAttr(d.id)}" aria-label="Delete device #${escapeAttr(d.id)}">Delete</button></div></td>` : ''}
          </tr>`).join('')}
        </tbody>
      </table>
    </details>`
}

async function deleteMismatchDevice(button) {
  const id = positiveInt(button.dataset.id)
  const device = store.getDeviceById(id)
  if (!device || !canEditFleet()) return
  const label = [device.hostname || device.name, deviceIP(device), device.mac].filter(Boolean).join(' · ')
  const children = store.devices.filter(d => d.parent_id === id).length
  const confirmed = await showConfirmDialog(
    `WaveControl will permanently remove ${label} (inventory #${id}).` +
      (children ? ` This also removes ${children} child device${children === 1 ? '' : 's'}.` : ''),
    {
      title: 'Delete device?', eyebrow: 'Inventory deletion', confirmText: 'Delete device', tone: 'danger',
      calloutTitle: 'This cannot be undone from the application.'
    }
  )
  if (!confirmed) return
  try {
    button.disabled = true
    await api.deleteDevice(id)
    await refreshDevices()
    showToast('Device deleted', 'success')
  } catch (e) {
    showToast('Failed to delete device: ' + e.message, 'error')
  } finally {
    button.disabled = false
  }
}

// ============================================
// Modulation Table Rendering
// ============================================

function renderModulationTable(container, apData) {
  if (apData.length === 0) {
    container.innerHTML = `<div class="assoc-empty"><p>No APs match your criteria.</p></div>`
    return
  }

  container.innerHTML = `
    <table class="assoc-table">
      <thead>
        <tr>
          <th class="col-expand"></th>
          <th class="col-status"></th>
          <th class="col-name">AP Name</th>
          <th class="col-site">Site</th>
          <th class="col-clients">Clients</th>
          <th class="col-distribution">Distribution</th>
          <th class="col-poor">Poor</th>
          <th class="col-poor-pct">Poor %</th>
          <th class="col-signal">Worst</th>
          <th class="col-signal">Avg</th>
          <th class="col-health">Health</th>
        </tr>
      </thead>
      <tbody>
        ${apData.map(data => renderModulationAPRow(data)).join('')}
      </tbody>
    </table>
  `

  // Expand/collapse
  container.querySelectorAll('.assoc-row').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('.assoc-expand-content')) return
      if (e.target.closest('.assoc-ap-name')) return
      if (e.target.closest('.assoc-view-all')) return
      if (e.target.closest('button')) return

      const id = parseInt(row.dataset.id)
      if (window.assocExpandedAPs.has(id)) window.assocExpandedAPs.delete(id)
      else window.assocExpandedAPs.add(id)
      renderAssociationsContent()
    })
  })

  // Client row click -> details
  container.querySelectorAll('.assoc-client-row').forEach(row => {
    row.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(row.dataset.id)
      showAssocDeviceDetails(id)
    })
  })

  // View all
  container.querySelectorAll('.assoc-view-all').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation()
      const apId = parseInt(btn.dataset.ap)
      showAllClientsPanel(apId, btn.dataset.mode || 'modulation')
    })
  })

  // AP name click -> details
  container.querySelectorAll('.assoc-ap-name').forEach(name => {
    name.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(name.closest('.assoc-row').dataset.id)
      showAssocDeviceDetails(id)
    })
  })
}

function renderModulationAPRow(data) {
  const { ap, stas, buckets, worstDisplay, avgDisplay, healthScore, onlineCount, poorPct } = data
  const status = store.getStatus(ap)
  const isExpanded = window.assocExpandedAPs?.has(ap.id)

  const total = buckets.good.length + buckets.fair.length + buckets.poor.length + buckets.unknown.length + buckets.offline.length
  const distBar = total > 0 ? `
    <div class="dist-bar">
      ${buckets.good.length > 0 ? `<div class="dist-seg good" style="width:${(buckets.good.length/total)*100}%" title="${buckets.good.length} good"></div>` : ''}
      ${buckets.fair.length > 0 ? `<div class="dist-seg fair" style="width:${(buckets.fair.length/total)*100}%" title="${buckets.fair.length} fair"></div>` : ''}
      ${buckets.poor.length > 0 ? `<div class="dist-seg poor" style="width:${(buckets.poor.length/total)*100}%" title="${buckets.poor.length} poor"></div>` : ''}
      ${buckets.unknown.length > 0 ? `<div class="dist-seg unknown" style="width:${(buckets.unknown.length/total)*100}%" title="${buckets.unknown.length} no data"></div>` : ''}
      ${buckets.offline.length > 0 ? `<div class="dist-seg offline" style="width:${(buckets.offline.length/total)*100}%" title="${buckets.offline.length} offline"></div>` : ''}
    </div>
  ` : '<span class="text-muted">—</span>'

  const healthClass = healthScore >= 80 ? 'good' : healthScore >= 50 ? 'fair' : 'poor'
  const worstClass = buckets.poor.length > 0 ? 'text-danger' : (buckets.fair.length > 0 ? 'text-warning' : '')

  let expandedContent = ''
  if (isExpanded) {
    const worstClients = [...buckets.poor, ...buckets.fair, ...buckets.good]
      .map(sta => {
        const info = getDeviceModulationInfo(sta)
        return { sta, info, value: info?.value || 0 }
      })
      .sort((a, b) => {
        // Sort by quality bucket first, then value
        const qa = a.info ? classifyModulationInfo(a.info).quality : ''
        const qb = b.info ? classifyModulationInfo(b.info).quality : ''
        const order = { poor: 0, fair: 1, good: 2 }
        const oa = order[qa] ?? 3
        const ob = order[qb] ?? 3
        if (oa != ob) return oa - ob
        return (a.value || 0) - (b.value || 0)
      })
      .slice(0, 10)

    expandedContent = `
      <tr class="assoc-expand-row">
        <td colspan="11">
          <div class="assoc-expand-content">
            <div class="assoc-expand-header">
              <span>Worst ${Math.min(10, worstClients.length)} clients</span>
              ${stas.length > 10 ? `<button class="btn btn-sm assoc-view-all" data-ap="${ap.id}" data-mode="modulation">View all ${stas.length} clients</button>` : ''}
            </div>
            ${worstClients.length > 0 ? `
              <table class="assoc-clients-table">
                <thead>
                  <tr>
                    <th></th>
                    <th>Name</th>
                    <th>IP</th>
                    <th>Modulation</th>
                    <th>Distance</th>
                    <th>Product</th>
                  </tr>
                </thead>
                <tbody>
                  ${worstClients.map(({ sta, info }) => {
                    const staStatus = store.getStatus(sta)
                    const q = info ? classifyModulationInfo(info).quality : ''
                    const cls = q === 'poor' ? 'poor' : q === 'fair' ? 'fair' : q === 'good' ? 'good' : ''
                    return `
                      <tr class="assoc-client-row" data-id="${sta.id}">
                        <td><span class="status-dot ${staStatus}"></span></td>
                        <td>${escapeHTML(sta.hostname || sta.mac || 'Unknown')}</td>
                        <td class="mono">${escapeHTML(sta.ip_address || '—')}</td>
                        <td class="${cls}">${info?.short || '—'}</td>
                        <td>${sta.distance ? `${(sta.distance/1000).toFixed(2)} km` : '—'}</td>
                        <td>${escapeHTML(sta.product || sta.model || '—')}</td>
                      </tr>
                    `
                  }).join('')}
                </tbody>
              </table>
            ` : '<p class="text-muted">No clients</p>'}
          </div>
        </td>
      </tr>
    `
  }

  return `
    <tr class="assoc-row ${isExpanded ? 'expanded' : ''}" data-id="${ap.id}">
      <td class="col-expand">${stas.length > 0 ? (isExpanded ? '▼' : '▶') : ''}</td>
      <td class="col-status"><span class="status-dot ${status}"></span></td>
      <td class="col-name"><span class="assoc-ap-name">${escapeHTML(ap.hostname || ap.ip_address || 'Unknown')}</span></td>
      <td class="col-site">${escapeHTML(ap.site_name || '—')}</td>
      <td class="col-clients">${stas.length}</td>
      <td class="col-distribution">${distBar}</td>
      <td class="col-poor ${buckets.poor.length > 0 ? 'text-danger' : ''}">${buckets.poor.length || '—'}</td>
      <td class="col-poor-pct ${poorPct > 20 ? 'text-danger' : poorPct > 10 ? 'text-warning' : ''}">${poorPct > 0 ? `${poorPct}%` : '—'}</td>
      <td class="col-signal ${worstClass}">${worstDisplay || '—'}</td>
      <td class="col-signal">${avgDisplay || '—'}</td>
      <td class="col-health"><span class="health-badge ${healthClass}">${healthScore}%</span></td>
    </tr>
    ${expandedContent}
  `
}
function renderAssociationsContent() {
  const tabContent = document.getElementById('assocTabContent')
  const summaryEl = document.getElementById('assocSummary')
  if (!tabContent) return

  // Normalize legacy tab key
  if (window.assocCurrentTab === 'aps') window.assocCurrentTab = 'signal'
  const currentTab = window.assocCurrentTab || 'signal'

  const siteSel = document.getElementById('assocSite')
  const searchEl = document.getElementById('assocSearch')
  const sortSel = document.getElementById('assocSort')

  if (siteSel) siteSel.hidden = ['mismatches','tarana','cambium'].includes(currentTab)
  if (sortSel) sortSel.hidden = !['signal', 'modulation'].includes(currentTab)
  const interferenceCount = document.getElementById('interferenceCount')
  interferenceCount.hidden = ['mismatches','tarana','cambium'].includes(currentTab)

  const siteFilter = siteSel?.value || ''
  const filter = (searchEl?.value || '').toLowerCase()
  const sortBy = sortSel?.value || 'poor_pct'

  const mismatches = currentTab === 'mismatches'
  tabContent.closest('.page-associations').classList.toggle('show-mismatches', mismatches)
  searchEl.placeholder = mismatches ? 'Search name, IP, MAC or SSID' : 'Search...'
  searchEl.setAttribute('aria-label', mismatches ? 'Search mismatches by name, IP, MAC or SSID' : 'Search access points and stations')
  if (currentTab === 'cambium') {
    const rows = store.pmp.devices
    const aps = rows.filter(d=>d.role==='ap').length
    const active = rows.filter(d=>d.role==='sta' && d.status==='online').length
    summaryEl.innerHTML = `<div class="interference-summary"><strong>${aps} APs · ${rows.length-aps} subscribers</strong><span>${active} in session</span><span>Weakest downlink first within each AP</span></div>`
    tabContent.innerHTML = `<div class="admin-content tarana-results">${pmpTable(rows,filter)}</div>`
    return
  }
  if (currentTab === 'tarana') {
    searchEl.placeholder = 'Search nodes or carriers'
    searchEl.setAttribute('aria-label', 'Search Tarana nodes or carriers')
    summaryEl.innerHTML = taranaSummary(store.telemetry)
    tabContent.innerHTML = `<div class="admin-content tarana-results">${taranaTable(store.telemetry.devices, filter)}</div>`
    return
  }
  if (mismatches) {
    renderMismatchesTab(tabContent, summaryEl, filter)
    return
  }

  // Filter APs
  let aps = store.aps.filter(d => {
    if (siteFilter && d.site_name !== siteFilter) return false
    if (filter) {
      const matchesAP = (d.hostname || '').toLowerCase().includes(filter) ||
                        (d.ip_address || '').includes(filter)
      const stas = store.getSTAs(d.id)
      const matchesSTA = stas.some(s =>
        (s.hostname || '').toLowerCase().includes(filter) ||
        (s.ip_address || '').includes(filter)
      )
      return matchesAP || matchesSTA
    }
    return true
  })

  const interference = interferenceSummary(aps, store.getState().settings)
  interferenceCount.textContent = interference.affected.length
  if (currentTab === 'interference') {
    renderInterference(tabContent, summaryEl, interference)
    return
  }

  // Compute both datasets (Issues Queue needs both)
  const apDataSignal = computeAPData(aps)
  const apDataMod = computeAPModulationData(aps)

  // Pick active dataset for table view
  const activeData = currentTab === 'modulation' ? apDataMod : apDataSignal

  // Sort (only applies to table views)
  if (currentTab !== 'issues') {
    switch (sortBy) {
      case 'poor_pct':
        activeData.sort((a, b) => b.poorPct - a.poorPct || b.buckets.poor.length - a.buckets.poor.length)
        break
      case 'poor_count':
        activeData.sort((a, b) => b.buckets.poor.length - a.buckets.poor.length)
        break
      case 'clients':
        activeData.sort((a, b) => b.stas.length - a.stas.length)
        break
      case 'health':
        activeData.sort((a, b) => a.healthScore - b.healthScore)
        break
      default:
        activeData.sort((a, b) => (a.ap.hostname || '').localeCompare(b.ap.hostname || ''))
    }
  }

  // Summary stats
  const totalAPs = activeData.length
  const totalSTAs = activeData.reduce((sum, d) => sum + d.stas.length, 0)
  const onlineAPs = activeData.filter(d => store.getStatus(d.ap) === 'online').length
  const totalOnlineSTAs = activeData.reduce((sum, d) => sum + d.onlineCount, 0)
  const totalPoor = activeData.reduce((sum, d) => sum + d.buckets.poor.length, 0)
  const totalUnknown = activeData.reduce((sum, d) => sum + (d.buckets.unknown?.length || 0), 0)
  const totalOffline = activeData.reduce((sum, d) => sum + d.buckets.offline.length, 0)

  if (summaryEl) {
    if (currentTab === 'issues') {
      // Issues summary: show both signal + modulation counts
      const totalPoorSignal = apDataSignal.reduce((sum, d) => sum + d.buckets.poor.length, 0)
      const totalPoorMod = apDataMod.reduce((sum, d) => sum + d.buckets.poor.length, 0)
      const totalOffline2 = apDataSignal.reduce((sum, d) => sum + d.buckets.offline.length, 0)

      summaryEl.innerHTML = `
        <div class="assoc-summary-stats">
          <div class="assoc-stat">
            <span class="assoc-stat-value">${aps.length}</span>
            <span class="assoc-stat-label">APs</span>
          </div>
          <div class="assoc-stat">
            <span class="assoc-stat-value">${onlineAPs}</span>
            <span class="assoc-stat-label">Online</span>
          </div>
          <div class="assoc-stat ${totalPoorSignal > 0 ? 'danger' : ''}">
            <span class="assoc-stat-value">${totalPoorSignal}</span>
            <span class="assoc-stat-label">Poor Signal</span>
          </div>
          <div class="assoc-stat ${totalPoorMod > 0 ? 'danger' : ''}">
            <span class="assoc-stat-value">${totalPoorMod}</span>
            <span class="assoc-stat-label">Poor Modulation</span>
          </div>
          <div class="assoc-stat ${totalOffline2 > 0 ? 'warning' : ''}">
            <span class="assoc-stat-value">${totalOffline2}</span>
            <span class="assoc-stat-label">Offline</span>
          </div>
        </div>
        <div class="assoc-legend">
          <span class="legend-item"><span class="legend-dot good"></span> Good</span>
          <span class="legend-item"><span class="legend-dot fair"></span> Fair</span>
          <span class="legend-item"><span class="legend-dot poor"></span> Poor</span>
          <span class="legend-item"><span class="legend-dot offline"></span> Offline</span>
          <span class="legend-item legend-thresholds">Signal thresholds: 5GHz ${getThresholdLabel('5ghz').good}/${getThresholdLabel('5ghz').fair}/${getThresholdLabel('5ghz').poor}; 60GHz ${getThresholdLabel('60ghz').good}/${getThresholdLabel('60ghz').fair}/${getThresholdLabel('60ghz').poor}</span>
        </div>
      `
    } else if (currentTab === 'modulation') {
      summaryEl.innerHTML = `
        <div class="assoc-summary-stats">
          <div class="assoc-stat">
            <span class="assoc-stat-value">${totalAPs}</span>
            <span class="assoc-stat-label">APs</span>
          </div>
          <div class="assoc-stat">
            <span class="assoc-stat-value">${onlineAPs}</span>
            <span class="assoc-stat-label">Online</span>
          </div>
          <div class="assoc-stat">
            <span class="assoc-stat-value">${totalSTAs}</span>
            <span class="assoc-stat-label">Clients</span>
          </div>
          <div class="assoc-stat ${totalPoor > 0 ? 'danger' : ''}">
            <span class="assoc-stat-value">${totalPoor}</span>
            <span class="assoc-stat-label">Poor Modulation</span>
          </div>
          <div class="assoc-stat ${totalUnknown > 0 ? 'warning' : ''}">
            <span class="assoc-stat-value">${totalUnknown}</span>
            <span class="assoc-stat-label">No Data</span>
          </div>
          <div class="assoc-stat ${totalOffline > 0 ? 'warning' : ''}">
            <span class="assoc-stat-value">${totalOffline}</span>
            <span class="assoc-stat-label">Offline</span>
          </div>
        </div>
        <div class="assoc-legend">
          <span class="legend-item"><span class="legend-dot good"></span> Good</span>
          <span class="legend-item"><span class="legend-dot fair"></span> Fair</span>
          <span class="legend-item"><span class="legend-dot poor"></span> Poor</span>
          <span class="legend-item"><span class="legend-dot unknown"></span> No Data</span>
          <span class="legend-item"><span class="legend-dot offline"></span> Offline</span>
          <span class="legend-item legend-thresholds">Wave/LTU: Good=within 3 MCS of ideal; Fair=within 6. airMAX M: ≥130/65/<65 Mbps. airMAX AC: ≥200/120/<120 Mbps.</span>
        </div>
      `
    } else {
      // Signal Levels
      summaryEl.innerHTML = `
        <div class="assoc-summary-stats">
          <div class="assoc-stat">
            <span class="assoc-stat-value">${totalAPs}</span>
            <span class="assoc-stat-label">APs</span>
          </div>
          <div class="assoc-stat">
            <span class="assoc-stat-value">${onlineAPs}</span>
            <span class="assoc-stat-label">Online</span>
          </div>
          <div class="assoc-stat">
            <span class="assoc-stat-value">${totalSTAs}</span>
            <span class="assoc-stat-label">Clients</span>
          </div>
          <div class="assoc-stat ${totalPoor > 0 ? 'danger' : ''}">
            <span class="assoc-stat-value">${totalPoor}</span>
            <span class="assoc-stat-label">Poor Signal</span>
          </div>
          <div class="assoc-stat ${totalOffline > 0 ? 'warning' : ''}">
            <span class="assoc-stat-value">${totalOffline}</span>
            <span class="assoc-stat-label">Offline</span>
          </div>
        </div>
        <div class="assoc-legend">
          <span class="legend-item"><span class="legend-dot good"></span> Good</span>
          <span class="legend-item"><span class="legend-dot fair"></span> Fair</span>
          <span class="legend-item"><span class="legend-dot poor"></span> Poor</span>
          <span class="legend-item"><span class="legend-dot offline"></span> Offline</span>
          <span class="legend-item" title="Use uplink only when downlink is unavailable">Downlink first</span>
          <span class="legend-item legend-thresholds">5GHz: ${getThresholdLabel('5ghz').good}/${getThresholdLabel('5ghz').fair}/${getThresholdLabel('5ghz').poor}</span>
          <span class="legend-item legend-thresholds">60GHz: ${getThresholdLabel('60ghz').good}/${getThresholdLabel('60ghz').fair}/${getThresholdLabel('60ghz').poor}</span>
        </div>
      `
    }
  }

  if (currentTab === 'issues') {
    renderIssuesQueue(tabContent, apDataSignal, apDataMod, interference)
  } else if (currentTab === 'modulation') {
    renderModulationTable(tabContent, activeData)
  } else {
    renderAPTable(tabContent, activeData)
  }
}
function renderAPTable(container, apData) {
  if (apData.length === 0) {
    container.innerHTML = `<div class="assoc-empty"><p>No APs match your criteria.</p></div>`
    return
  }
  
  container.innerHTML = `
    <table class="assoc-table">
      <thead>
        <tr>
          <th class="col-expand"></th>
          <th class="col-status"></th>
          <th class="col-name">AP Name</th>
          <th class="col-site">Site</th>
          <th class="col-clients">Clients</th>
          <th class="col-distribution">Distribution</th>
          <th class="col-poor">Poor</th>
          <th class="col-poor-pct">Poor %</th>
          <th class="col-signal">Worst</th>
          <th class="col-signal">Avg</th>
          <th class="col-health">Health</th>
        </tr>
      </thead>
      <tbody>
        ${apData.map(data => renderAPRow(data)).join('')}
      </tbody>
    </table>
  `
  
  // Row click -> expand (but not on clickable elements)
  container.querySelectorAll('.assoc-row').forEach(row => {
    row.addEventListener('click', e => {
      // Skip if clicking on interactive elements
      if (e.target.closest('.assoc-expand-content')) return
      if (e.target.closest('.assoc-ap-name')) return
      if (e.target.closest('.assoc-view-all')) return
      if (e.target.closest('button')) return
      
      const id = parseInt(row.dataset.id)
      if (window.assocExpandedAPs.has(id)) {
        window.assocExpandedAPs.delete(id)
      } else {
        window.assocExpandedAPs.add(id)
      }
      renderAssociationsContent()
    })
  })
  
  // Client row click -> show details
  container.querySelectorAll('.assoc-client-row').forEach(row => {
    row.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(row.dataset.id)
      showAssocDeviceDetails(id)
    })
  })
  
  // View all clients
  container.querySelectorAll('.assoc-view-all').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation()
      const apId = parseInt(btn.dataset.ap)
      showAllClientsPanel(apId, btn.dataset.mode || 'signal')
    })
  })
  
  // AP name click -> show AP details
  container.querySelectorAll('.assoc-ap-name').forEach(name => {
    name.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(name.closest('.assoc-row').dataset.id)
      showAssocDeviceDetails(id)
    })
  })
}

function renderAPRow(data) {
  const { ap, stas, buckets, worstSignal, worstQuality, avgSignal, healthScore, onlineCount, poorPct } = data
  const status = store.getStatus(ap)
  const isExpanded = window.assocExpandedAPs?.has(ap.id)
  
  const worstSignalClass = worstQuality === 'poor' ? 'text-danger' : worstQuality === 'fair' ? 'text-warning' : ''
  
  // Distribution bar
  const total = buckets.good.length + buckets.fair.length + buckets.poor.length + buckets.offline.length
  const distBar = total > 0 ? `
    <div class="dist-bar">
      ${buckets.good.length > 0 ? `<div class="dist-seg good" style="width:${(buckets.good.length/total)*100}%" title="${buckets.good.length} good"></div>` : ''}
      ${buckets.fair.length > 0 ? `<div class="dist-seg fair" style="width:${(buckets.fair.length/total)*100}%" title="${buckets.fair.length} fair"></div>` : ''}
      ${buckets.poor.length > 0 ? `<div class="dist-seg poor" style="width:${(buckets.poor.length/total)*100}%" title="${buckets.poor.length} poor"></div>` : ''}
      ${buckets.offline.length > 0 ? `<div class="dist-seg offline" style="width:${(buckets.offline.length/total)*100}%" title="${buckets.offline.length} offline"></div>` : ''}
    </div>
  ` : '<span class="text-muted">—</span>'
  
  // Health class
  const healthClass = healthScore >= 80 ? 'good' : healthScore >= 50 ? 'fair' : 'poor'
  
  // Expanded content: worst 10 clients
  let expandedContent = ''
  if (isExpanded) {
    const worstClients = [...buckets.poor, ...buckets.fair, ...buckets.good]
      .sort((a, b) => {
        const sigA = preferredSignal(a).signal || -100
        const sigB = preferredSignal(b).signal || -100
        return sigA - sigB
      })
      .slice(0, 10)
    
    expandedContent = `
      <tr class="assoc-expand-row">
        <td colspan="11">
          <div class="assoc-expand-content">
            <div class="assoc-expand-header">
              <span>Worst ${Math.min(10, worstClients.length)} clients</span>
              ${stas.length > 10 ? `<button class="btn btn-sm assoc-view-all" data-ap="${ap.id}" data-mode="signal">View all ${stas.length} clients</button>` : ''}
            </div>
            ${worstClients.length > 0 ? `
              <table class="assoc-clients-table">
                <thead>
                  <tr>
                    <th></th>
                    <th>Name</th>
                    <th>IP</th>
                    <th>Signal</th>
                    <th>Distance</th>
                    <th>Product</th>
                  </tr>
                </thead>
                <tbody>
                  ${worstClients.map(sta => {
                    const staStatus = store.getStatus(sta)
                    const { signal, band, label } = preferredSignal(sta)
                    const signalClass = getSignalQuality(signal, band)
                    return `
                      <tr class="assoc-client-row" data-id="${sta.id}">
                        <td><span class="status-dot ${staStatus}"></span></td>
                        <td>${escapeHTML(sta.hostname || sta.mac || 'Unknown')}</td>
                        <td class="mono">${escapeHTML(sta.ip_address || '—')}</td>
                        <td class="${signalClass}" title="${label}">${signal ? `${signal} dBm` : '—'}</td>
                        <td>${sta.distance ? `${(sta.distance/1000).toFixed(2)} km` : '—'}</td>
                        <td>${escapeHTML(sta.product || sta.model || '—')}</td>
                      </tr>
                    `
                  }).join('')}
                </tbody>
              </table>
            ` : '<p class="text-muted">No clients</p>'}
          </div>
        </td>
      </tr>
    `
  }
  
  return `
    <tr class="assoc-row ${isExpanded ? 'expanded' : ''}" data-id="${ap.id}">
      <td class="col-expand">${stas.length > 0 ? (isExpanded ? '▼' : '▶') : ''}</td>
      <td class="col-status"><span class="status-dot ${status}"></span></td>
      <td class="col-name"><span class="assoc-ap-name">${escapeHTML(ap.hostname || ap.ip_address || 'Unknown')}</span></td>
      <td class="col-site">${escapeHTML(ap.site_name || '—')}</td>
      <td class="col-clients">${stas.length}</td>
      <td class="col-distribution">${distBar}</td>
      <td class="col-poor ${buckets.poor.length > 0 ? 'text-danger' : ''}">${buckets.poor.length || '—'}</td>
      <td class="col-poor-pct ${poorPct > 20 ? 'text-danger' : poorPct > 10 ? 'text-warning' : ''}">${poorPct > 0 ? `${poorPct}%` : '—'}</td>
      <td class="col-signal ${worstSignalClass}">${worstSignal ? `${worstSignal}` : '—'}</td>
      <td class="col-signal">${avgSignal || '—'}</td>
      <td class="col-health"><span class="health-badge ${healthClass}">${healthScore}%</span></td>
    </tr>
    ${expandedContent}
  `
}

function renderInterference(container, summary, { affected, reporting, critical, thresholds }) {
  const enabled = thresholds.warning > 0
  summary.innerHTML = `<div class="interference-summary">
    <strong>${enabled ? `${affected.length} of ${reporting} reporting APs at or above ${thresholds.warning}%` : 'Interference warnings are off'}</strong>
    ${enabled ? `<span>${critical} critical at ${thresholds.critical}% or higher</span>` : ''}
    <span>Highest live reading per online AP</span>
  </div>`
  if (!affected.length) {
    const message = !enabled ? 'The warning threshold is set to 0 in Settings.'
      : reporting ? 'All readings are below the warning threshold.' : 'No matching online APs have interference readings.'
    container.innerHTML = `<div class="assoc-empty">${message}</div>`
    return
  }
  container.innerHTML = `<div class="interference-list">
    ${affected.map(({ap, band, value, severity}) => `
      <button type="button" class="interference-row ${severity}" data-id="${ap.id}">
        <strong>${value.toFixed(1)}%</strong>
        <span class="interference-level">${severity === 'critical' ? 'Critical' : 'Warning'}</span>
        <span class="interference-device">${escapeHTML(ap.hostname || ap.ip_address || `AP #${ap.id}`)}</span>
        <span>${escapeHTML(band || '—')}</span>
        <span>${escapeHTML(ap.site_name || 'Unassigned')}</span>
      </button>`).join('')}
  </div>`
  container.querySelector('.interference-list').addEventListener('click', event => {
    const row = event.target.closest('[data-id]')
    if (row) showAssocDeviceDetails(Number(row.dataset.id))
  })
}

function renderIssuesQueue(container, apDataSignal, apDataMod, interference) {
  const issues = []

  // Map modulation data by AP id for quick lookup
  const modByApId = new Map((apDataMod || []).map(d => [d.ap?.id, d]))

  // --------------------------------------------
  // AP-level issues (COMBINED: signal + modulation)
  // --------------------------------------------
  ;(apDataSignal || []).forEach(sd => {
    const ap = sd.ap
    const md = modByApId.get(ap?.id)

    const signalPoorPct = sd.poorPct || 0
    const signalPoorCount = sd.buckets?.poor?.length || 0
    const signalOnline = sd.onlineCount || 0

    const modPoorPct = md?.poorPct || 0
    const modPoorCount = md?.buckets?.poor?.length || 0
    const modOnline = md?.onlineCount || 0

    // Prefer offline count from signal view (based on device status + missing signal)
    const offlineCount = sd.buckets?.offline?.length || 0

    const hasSignalProblem = signalPoorPct > 20 && signalPoorCount > 0
    const hasModProblem = modPoorPct > 20 && modPoorCount > 0
    const hasOfflineProblem = offlineCount > 5

    if (!hasSignalProblem && !hasModProblem && !hasOfflineProblem) return

    const reasons = []
    if (signalPoorCount > 0) {
      reasons.push(`${signalPoorPct}% poor signal (${signalPoorCount}/${Math.max(1, signalOnline)})`)
    }
    if (modPoorCount > 0) {
      reasons.push(`${modPoorPct}% poor modulation (${modPoorCount}/${Math.max(1, modOnline)})`)
    }
    if (offlineCount > 0) {
      reasons.push(`${offlineCount} offline`)
    }

    let severity = 'info'
    if (signalPoorPct > 50 || modPoorPct > 50) severity = 'critical'
    else if (signalPoorPct > 20 || modPoorPct > 20 || offlineCount > 20) severity = 'warning'

    issues.push({
      type: 'ap_quality',
      severity,
      title: `${ap.hostname || ap.ip_address}: ${reasons.join('; ')}`,
      description: `${sd.stas?.length || 0} total clients` + (ap.site_name ? ` • ${ap.site_name}` : ''),
      device: ap,
      // Larger = worse for sorting
      metric: Math.max(signalPoorPct, modPoorPct, offlineCount)
    })
  })

  for (const { ap, value, band, linkState, severity } of interference.affected) {
    const stateNote = linkState && linkState !== 'connected' ? ` · ${linkState}` : ''
    issues.push({
      type: 'ap_interference',
      severity,
      title: `${ap.hostname || ap.ip_address} · ${value.toFixed(1)}% interference`,
      description: [band, ap.site_name].filter(Boolean).join(' · ') + stateNote,
      device: ap,
      metric: value
    })
  }

  // --------------------------------------------
  // Directional RF issues (CINR / EVM / SNR / LinkScore)
  //
  // Goal: help distinguish AP-wide RX issues vs AP-wide TX issues, and also
  // highlight individual clients with poor RX/TX when it's not AP-wide.
  ;(apDataSignal || []).forEach(sd => {
    const ap = sd.ap
    const stas = Array.isArray(sd.stas) ? sd.stas : []

    // Consider connected clients only, and only when we have directional metrics
    const rfClients = stas
      .filter(sta => sta.connected)
      .map(sta => ({ sta, rf: getStaDirectionalRFInfo(sta) }))
      .filter(x => x.rf && x.rf.available)

    if (rfClients.length === 0) {
      return
    }

    const dlPoor = rfClients.filter(x => x.rf.dlQuality === 'poor')
    const ulPoor = rfClients.filter(x => x.rf.ulQuality === 'poor')

    const total = rfClients.length
    const dlPoorRatio = dlPoor.length / total
    const ulPoorRatio = ulPoor.length / total

    // AP-wide thresholds
    const minForAP = 3
    const txIssue = total >= minForAP && dlPoor.length >= minForAP && dlPoorRatio >= 0.5
    const rxIssue = total >= minForAP && ulPoor.length >= minForAP && ulPoorRatio >= 0.5

    if (txIssue || rxIssue) {
      const worstRatio = Math.max(dlPoorRatio, ulPoorRatio)
      const severity = worstRatio >= 0.75 ? 'critical' : 'warning'
      const directionLabel = txIssue && rxIssue ? 'TX + RX' : txIssue ? 'TX' : 'RX'

      issues.push({
        type: txIssue && rxIssue ? 'ap_directional_txrx' : txIssue ? 'ap_directional_tx' : 'ap_directional_rx',
        severity,
        title: `${ap.hostname || ap.ip_address}: suspected ${directionLabel} impairment`,
        description: `Directional quality: DL poor ${dlPoor.length}/${total}, UL poor ${ulPoor.length}/${total}`,
        device: ap,
        // Larger = worse for sorting
        metric: worstRatio * 100,
      })
    }

    // Client-specific issues when it doesn't look AP-wide
    if (!txIssue) {
      const badRx = rfClients
        .filter(x => x.rf.dlQuality === 'poor' && x.rf.ulQuality !== 'poor')
        .sort((a, b) => (a.rf.dlMetric?.value ?? 999) - (b.rf.dlMetric?.value ?? 999))

      badRx.slice(0, 5).forEach(x => {
        issues.push({
          type: 'client_bad_rx',
          severity: 'warning',
          title: `${x.sta.hostname || x.sta.ip_address}: poor DL (${x.rf.dlMetric?.label || x.rf.dlQuality})`,
          description: `Connected to ${ap.hostname || ap.ip_address} • UL ${x.rf.ulMetric?.label || x.rf.ulQuality}`,
          device: x.sta,
          // Larger = worse for sorting (lower metric value => closer to 0)
          metric: -Number(x.rf.dlMetric?.value || 0),
        })
      })
    }

    if (!rxIssue) {
      const badTx = rfClients
        .filter(x => x.rf.ulQuality === 'poor' && x.rf.dlQuality !== 'poor')
        .sort((a, b) => (a.rf.ulMetric?.value ?? 999) - (b.rf.ulMetric?.value ?? 999))

      badTx.slice(0, 5).forEach(x => {
        issues.push({
          type: 'client_bad_tx',
          severity: 'warning',
          title: `${x.sta.hostname || x.sta.ip_address}: poor UL (${x.rf.ulMetric?.label || x.rf.ulQuality})`,
          description: `Connected to ${ap.hostname || ap.ip_address} • DL ${x.rf.dlMetric?.label || x.rf.dlQuality}`,
          device: x.sta,
          metric: -Number(x.rf.ulMetric?.value || 0),
        })
      })
    }
  })

  // Critical SIGNAL clients (very low signal)
  // --------------------------------------------
  const criticalSignalClients = []
  ;(apDataSignal || []).forEach(sd => {
    const ap = sd.ap
    ;(sd.buckets?.poor || []).forEach(sta => {
      const { signal, band } = preferredSignal(sta)
      if (!signal || signal <= -100) return

      const poorThreshold = SIGNAL_THRESHOLDS[band]?.fair || -70
      const criticalThreshold = poorThreshold - 10
      if (signal < criticalThreshold) {
        criticalSignalClients.push({ sta, ap, signal, criticalThreshold })
      }
    })
  })

  criticalSignalClients.sort((a, b) => a.signal - b.signal)
  criticalSignalClients.slice(0, 20).forEach(({ sta, ap, signal, criticalThreshold }) => {
    issues.push({
      type: 'critical_signal',
      severity: signal < (criticalThreshold - 5) ? 'critical' : 'warning',
      title: `${sta.hostname || sta.ip_address}: ${signal} dBm`,
      description: `Connected to ${ap.hostname || ap.ip_address}`,
      device: sta,
      metric: Math.abs(signal)
    })
  })

  // --------------------------------------------
  // Critical MODULATION clients (very low MCS / very low rate)
  // --------------------------------------------
  const criticalModClients = []
  ;(apDataMod || []).forEach(md => {
    const ap = md.ap
    ;(md.buckets?.poor || []).forEach(sta => {
      const info = getDeviceModulationInfo(sta)
      if (!info || !info.value) return
      const classified = classifyModulationInfo(info)
      if (!classified?.critical) return
      criticalModClients.push({ sta, ap, info })
    })
  })

  // Sort worst-first: for MCS/X/Mbps lower is worse
  criticalModClients.sort((a, b) => (a.info.value || 0) - (b.info.value || 0))
  criticalModClients.slice(0, 20).forEach(({ sta, ap, info }) => {
    issues.push({
      type: 'critical_modulation',
      severity: 'critical',
      title: `${sta.hostname || sta.ip_address}: ${info.short || 'Poor modulation'}`,
      description: `Connected to ${ap.hostname || ap.ip_address}`,
      device: sta,
      // Lower modulation values are worse; use an inverted metric so that
      // "larger = worse" for queue sorting.
      metric: typeof info.value === 'number' ? -info.value : 0
    })
  })

  // Sort by severity, then metric
  const severityOrder = { critical: 0, warning: 1, info: 2 }
  issues.sort((a, b) => {
    const sev = severityOrder[a.severity] - severityOrder[b.severity]
    if (sev !== 0) return sev
    return (b.metric || 0) - (a.metric || 0)
  })

  if (issues.length === 0) {
    container.innerHTML = `
      <div class="assoc-empty">
        <div class="assoc-empty-icon">✓</div>
        <p>No issues detected</p>
        <p class="text-muted">No issues were detected.</p>
      </div>
    `
    return
  }

  container.innerHTML = `
    <div class="issues-queue">
      <div class="issues-header">
        <span class="issues-count">${issues.length} issues</span>
        <div class="issues-filters">
          <label class="form-check-inline"><input type="checkbox" id="showCritical" checked> Critical</label>
          <label class="form-check-inline"><input type="checkbox" id="showWarning" checked> Warning</label>
          <label class="form-check-inline"><input type="checkbox" id="showInfo" checked> Info</label>
        </div>
      </div>
      <div class="issues-list">
        ${issues.map((issue, i) => `
          <div class="issue-item ${issue.severity}" data-id="${issue.device.id}" data-index="${i}">
            <div class="issue-severity ${issue.severity}">
              ${issue.severity === 'critical' ? '!' : issue.severity === 'warning' ? '⚠' : 'ℹ'}
            </div>
            <div class="issue-content">
              <div class="issue-title">${escapeHTML(issue.title)}</div>
              <div class="issue-desc">${escapeHTML(issue.description)}</div>
            </div>
            <div class="issue-type">${issue.type.replace(/_/g, ' ')}</div>
          </div>
        `).join('')}
      </div>
    </div>
  `

  // Click handlers for issue items
  container.querySelectorAll('.issue-item').forEach(item => {
    item.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(item.dataset.id)
      showAssocDeviceDetails(id)
    })
  })

  // Filter checkbox handlers
  const filterCheckboxes = container.querySelectorAll('.issues-filters input[type="checkbox"]')
  filterCheckboxes.forEach(cb => {
    cb.addEventListener('click', e => e.stopPropagation())
    cb.addEventListener('change', () => {
      const showCritical = document.getElementById('showCritical')?.checked !== false
      const showWarning = document.getElementById('showWarning')?.checked !== false
      const showInfo = document.getElementById('showInfo')?.checked !== false

      // Filter and show/hide issue items
      container.querySelectorAll('.issue-item').forEach(item => {
        const isCritical = item.classList.contains('critical')
        const isWarning = item.classList.contains('warning')
        const isInfo = item.classList.contains('info')

        const visible = (isCritical && showCritical) ||
                       (isWarning && showWarning) ||
                       (isInfo && showInfo)
        item.style.display = visible ? '' : 'none'
      })

      // Update count
      const visibleCount = container.querySelectorAll('.issue-item:not([style*="display: none"])').length
      const countEl = container.querySelector('.issues-count')
      if (countEl) countEl.textContent = `${visibleCount} issues`
    })
  })
}


function showAssocDeviceDetails(deviceId) {
  const device = store.devices.find(d => d.id === deviceId)
  if (!device) return
  
  // Just set the selectedDevice - store.on() will handle showing the panel
  store.set({ selectedDevice: deviceId })
}

function showAllClientsPanel(apId, mode = 'signal') {
  const ap = store.devices.find(d => d.id === apId)
  if (!ap) return

  const stas = store.getSTAs(apId)
  const panel = document.getElementById('detailPanel')
  if (!panel) return

  const isMod = mode === 'modulation'

  // Sort by selected metric (worst first)
  const sorted = [...stas].sort((a, b) => {
    if (isMod) {
      const infoA = getDeviceModulationInfo(a)
      const infoB = getDeviceModulationInfo(b)
      const valA = infoA?.value || 0
      const valB = infoB?.value || 0
      // Lower modulation value = worse
      if (valA && valB) return valA - valB
      if (valA && !valB) return -1
      if (!valA && valB) return 1
      return 0
    }

    const sigA = preferredSignal(a).signal || -100
    const sigB = preferredSignal(b).signal || -100
    // More negative signal = worse
    return sigA - sigB
  })

  const titleMetric = isMod ? 'Modulation Rates' : 'Signal Levels'

  panel.innerHTML = `
    <div class="detail-header">
      <div class="detail-title">
        <h3>${escapeHTML(ap.hostname || ap.ip_address)} - All Clients (${escapeHTML(titleMetric)})</h3>
      </div>
      <button class="btn btn-icon detail-close" id="detailClose">&times;</button>
    </div>
    <div class="detail-body">
      <div class="detail-section">
        <h4>${stas.length} clients</h4>
        <div class="assoc-all-list">
          ${sorted.map(sta => {
            const staStatus = store.getStatus(sta)

            if (isMod) {
              const info = getDeviceModulationInfo(sta)
              const classified = classifyModulationInfo(info)
              const q = classified?.quality || ''
              const metricClass = staStatus !== 'online' || !info?.value ? 'offline' : q
              const label = info?.short || '—'
              return `
                <div class="assoc-all-row" data-id="${sta.id}">
                  <span class="status-dot ${staStatus}"></span>
                  <span class="assoc-all-name">${escapeHTML(sta.hostname || sta.ip_address || sta.mac || 'Unknown')}</span>
                  <span class="assoc-all-signal ${metricClass}">${escapeHTML(label)}</span>
                </div>
              `
            }

            const { signal, band, label } = preferredSignal(sta)
            const signalClass = getSignalQuality(signal, band)
            return `
              <div class="assoc-all-row" data-id="${sta.id}">
                <span class="status-dot ${staStatus}"></span>
                <span class="assoc-all-name">${escapeHTML(sta.hostname || sta.ip_address || sta.mac || 'Unknown')}</span>
                <span class="assoc-all-signal ${signalClass}" title="${label}">${signal ? `${signal} dBm` : '—'}</span>
              </div>
            `
          }).join('')}
        </div>
      </div>
    </div>
  `

  panel.classList.remove('hidden')

  // Close button
  document.getElementById('detailClose')?.addEventListener('click', () => {
    panel.classList.add('hidden')
    store.set({ selectedDevice: null })
  })

  // Click to show individual details
  panel.querySelectorAll('.assoc-all-row').forEach(row => {
    row.addEventListener('click', () => {
      const id = parseInt(row.dataset.id)
      showAssocDeviceDetails(id)
    })
  })
}
function formatUptime(seconds) {
  if (!seconds) return ''
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  if (d > 0) return `${d}d ${h}h`
  const m = Math.floor((seconds % 3600) / 60)
  return `${h}h ${m}m`
}

// ===== CONFIG PAGE =====

// Antenna model presets (degrees)
// These defaults are used for integrated-antenna products. Beamwidth can be overridden per device.
const ANTENNA_MODELS = [
  { id: '', name: 'Unknown / External Antenna', beamwidth_h_deg: null, beamwidth_v_deg: null, electrical_downtilt_deg: 0 },

  // Wave 60GHz family (integrated antennas)
  { id: 'wave-ap', name: 'Wave AP (30° x 3°)', beamwidth_h_deg: 30, beamwidth_v_deg: 3, electrical_downtilt_deg: 0 },
  { id: 'wave-ap-gen2', name: 'Wave AP Gen2 (90° x 7°)', beamwidth_h_deg: 90, beamwidth_v_deg: 7, electrical_downtilt_deg: 0 },
  { id: 'wave-ap-micro', name: 'Wave AP Micro (90° x 7°)', beamwidth_h_deg: 90, beamwidth_v_deg: 7, electrical_downtilt_deg: 0 },
  { id: 'wave-pro', name: 'Wave Pro (1.3° x 1.3°)', beamwidth_h_deg: 1.3, beamwidth_v_deg: 1.3, electrical_downtilt_deg: 0 },
  { id: 'wave-nano', name: 'Wave Nano (1.4° x 1.4°)', beamwidth_h_deg: 1.4, beamwidth_v_deg: 1.4, electrical_downtilt_deg: 0 },
  { id: 'wave-pico', name: 'Wave Pico (6° x 6°)', beamwidth_h_deg: 6, beamwidth_v_deg: 6, electrical_downtilt_deg: 0 },
  { id: 'wave-lr', name: 'Wave Long-Range (1° x 1°)', beamwidth_h_deg: 1, beamwidth_v_deg: 1, electrical_downtilt_deg: 0 },

  // airFiber 60 family (integrated antennas)
  { id: 'af60-lr', name: 'airFiber 60 LR (1.6° x 1.6°)', beamwidth_h_deg: 1.6, beamwidth_v_deg: 1.6, electrical_downtilt_deg: 0 },
  { id: 'af60-hd', name: 'airFiber 60 HD (3° x 3°)', beamwidth_h_deg: 3, beamwidth_v_deg: 3, electrical_downtilt_deg: 0 },
  { id: 'af60-xg', name: 'airFiber 60 XG (5° x 5°)', beamwidth_h_deg: 5, beamwidth_v_deg: 5, electrical_downtilt_deg: 0 },
  { id: 'af60-xr', name: 'airFiber 60 XR (1.4° x 1.4°)', beamwidth_h_deg: 1.4, beamwidth_v_deg: 1.4, electrical_downtilt_deg: 0 },

  // Common integrated PtMP/PtP radios
  { id: 'ltu-lite', name: 'LTU Lite (45° x 45°)', beamwidth_h_deg: 45, beamwidth_v_deg: 45, electrical_downtilt_deg: 0 },
  { id: 'ltu-lr', name: 'LTU Long-Range (14° x 14°)', beamwidth_h_deg: 14, beamwidth_v_deg: 14, electrical_downtilt_deg: 0 },
  { id: 'lbe-5ac-xr', name: 'LiteBeam 5AC XR (5.5° x 5.5°)', beamwidth_h_deg: 5.5, beamwidth_v_deg: 5.5, electrical_downtilt_deg: 0 },

  // airMAX PowerBeam integrated dishes
  // NOTE: These are approximate 3 dB beamwidths based on dish diameter at ~5 GHz.
  { id: 'pbe-5ac-400', name: 'PowerBeam 5AC 400 (10° x 10°)', beamwidth_h_deg: 10, beamwidth_v_deg: 10, electrical_downtilt_deg: 0 },
  { id: 'pbe-5ac-500', name: 'PowerBeam 5AC 500 (8° x 8°)', beamwidth_h_deg: 8, beamwidth_v_deg: 8, electrical_downtilt_deg: 0 },

  // airMAX / airPrism sector antennas
  // NOTE: These are intended for RF modeling defaults (coverage + elevation beamwidth).
  // Values here follow Ubiquiti's published coverage and vertical beamwidth numbers.
  { id: 'am-9m13', name: 'AM-9M13 (900 MHz, 13 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 15, electrical_downtilt_deg: 0 },
  { id: 'am-2g15-120', name: 'AM-2G15-120 (2.4 GHz, 15 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 9, electrical_downtilt_deg: 4 },
  { id: 'am-2g16-90', name: 'AM-2G16-90 (2.4 GHz, 16 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 9, electrical_downtilt_deg: 4 },
  { id: 'am-3g18-120', name: 'AM-3G18-120 (3 GHz, 18 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 6, electrical_downtilt_deg: 3 },
  { id: 'am-5g16-120', name: 'AM-5G16-120 (5 GHz, 16 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 8, electrical_downtilt_deg: 4 },
  { id: 'am-5g17-90', name: 'AM-5G17-90 (5 GHz, 17 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 8, electrical_downtilt_deg: 4 },
  { id: 'am-5g19-120', name: 'AM-5G19-120 (5 GHz, 19 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  { id: 'am-5g20-90', name: 'AM-5G20-90 (5 GHz, 20 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  { id: 'am-5ac21-60', name: 'AM-5AC21-60 (5 GHz, 21 dBi)', beamwidth_h_deg: 60, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  { id: 'am-5ac22-45', name: 'AM-5AC22-45 (5 GHz, 22 dBi)', beamwidth_h_deg: 45, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  // NOTE: Ubiquiti lists this as "3 x 30°". For modeling, we treat it as ~90° H x 30° V.
  { id: 'ap-5ac-90-hd', name: 'AP-5AC-90-HD (5 GHz, 22 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 30, electrical_downtilt_deg: 2 },

  // Titanium Sector Antennas (adjustable beamwidth)
  { id: 'am-v2g-ti-60', name: 'AM-V2G-Ti 60° (17 dBi)', beamwidth_h_deg: 60, beamwidth_v_deg: 4, electrical_downtilt_deg: 4 },
  { id: 'am-v2g-ti-90', name: 'AM-V2G-Ti 90° (16 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 4, electrical_downtilt_deg: 4 },
  { id: 'am-v2g-ti-120', name: 'AM-V2G-Ti 120° (15 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 4, electrical_downtilt_deg: 4 },
  { id: 'am-v5g-ti-60', name: 'AM-V5G-Ti 60° (21 dBi)', beamwidth_h_deg: 60, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  { id: 'am-v5g-ti-90', name: 'AM-V5G-Ti 90° (20 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  { id: 'am-v5g-ti-120', name: 'AM-V5G-Ti 120° (19 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 4, electrical_downtilt_deg: 2 },
  { id: 'am-m-v5g-ti-60', name: 'AM-M-V5G-Ti 60° (17 dBi)', beamwidth_h_deg: 60, beamwidth_v_deg: 8, electrical_downtilt_deg: 3 },
  { id: 'am-m-v5g-ti-90', name: 'AM-M-V5G-Ti 90° (16 dBi)', beamwidth_h_deg: 90, beamwidth_v_deg: 8, electrical_downtilt_deg: 3 },
  { id: 'am-m-v5g-ti-120', name: 'AM-M-V5G-Ti 120° (15 dBi)', beamwidth_h_deg: 120, beamwidth_v_deg: 8, electrical_downtilt_deg: 3 },
]

const ANTENNA_MODEL_MAP = new Map(ANTENNA_MODELS.map(m => [m.id, m]))

function guessAntennaModelId(device) {
  // Prefer explicit device field (DB) if present
  if (device && device.antenna_model) return String(device.antenna_model)

  const s = `${device?.model || ''} ${device?.product || ''}`.toLowerCase()

  // Wave AP Micro often appears as "WAVE-AP-MICRO" (model) or "Wave AP Micro" (product).
  if (s.includes('wave-ap-micro') || s.includes('wave ap micro')) return 'wave-ap-micro'

  if (s.includes('wave-ap-gen2')) return 'wave-ap-gen2'
  if (s.includes('wave-ap')) return 'wave-ap'
  if (s.includes('wave-pro')) return 'wave-pro'
  if (s.includes('wave-nano')) return 'wave-nano'
  if (s.includes('wave-pico')) return 'wave-pico'
  if (s.includes('wave-lr')) return 'wave-lr'

  if (s.includes('af60-lr') || s.includes('airfiber 60 long-range')) return 'af60-lr'
  if (s.includes('af60-hd') || s.includes('airfiber 60 hd')) return 'af60-hd'
  if (s.includes('af60-xg') || s.includes('airfiber 60 xg')) return 'af60-xg'
  if (s.includes('af60-xr') || s.includes('airfiber 60 xr') || s.includes('xtreme range')) return 'af60-xr'

  if (s.includes('ltu-lite')) return 'ltu-lite'
  if (s.includes('ltu-lr') || s.includes('ltu lr') || s.includes('ltu long-range') || s.includes('ltu long range')) return 'ltu-lr'
  if (s.includes('lbe-5ac-xr')) return 'lbe-5ac-xr'

  // PowerBeam AC dishes (approximate beamwidth defaults)
  if (s.includes('pbe-5ac-400') || s.includes('powerbeam 5ac 400')) return 'pbe-5ac-400'
  if (s.includes('pbe-5ac-500') || s.includes('pbe-5ac-50') || s.includes('powerbeam 5ac 500') || s.includes('powerbeam 5ac 50')) return 'pbe-5ac-500'

  // Fallback: Wave platform APs are generally integrated antennas.
  if (device?.platform === 'wave' && (device?.role || '').toLowerCase() === 'ap') return 'wave-ap'

  return ''
}

function parseNullableFloat(val) {
  const t = String(val || '').trim()
  if (t === '') return null
  const n = parseFloat(t)
  return Number.isFinite(n) ? n : null
}

function parseNullableInt(val) {
  const t = String(val || '').trim()
  if (t === '') return null
  const n = parseInt(t, 10)
  return Number.isFinite(n) ? n : null
}

// Derive a default planning "tech" code from a center frequency (MHz).
//
// This is only a convenience fallback for export when the operator has not
// explicitly configured a tech code. Codes are intentionally coarse.
function deriveTechFromFrequencyMHz(freqMHz) {
  const f = Number(freqMHz)
  if (!Number.isFinite(f) || f <= 0) return null
  if (f < 1000) return 69   // 900 MHz class
  if (f >= 2300 && f < 2700) return 70
  if (f >= 3300 && f < 4000) return 71
  if (f >= 4900 && f < 6200) return 72
  return null
}
function renderConfigPage(container) {
  const canEdit = canEditFleet()
  container.innerHTML = `
    <div class="page page-config admin-page">
      <div class="admin-toolbar">
        <h3>Config</h3>
        <div class="section-menu config-tools" role="group" aria-label="Configuration tools">
          ${canEdit ? `
            <button type="button" aria-haspopup="dialog" id="btnBatchConfig">Batch config</button>
            <button type="button" aria-haspopup="dialog" id="btnAntennaConfig">Manage antennas</button>
          ` : ''}
          <button type="button" aria-haspopup="dialog" id="btnExportSectorsCSV">Export sectors CSV</button>
        </div>
      </div>
      <section class="admin-content">
        <div class="admin-subhead">
          <h4>Configuration backups <small id="backupCount" role="status"></small></h4>
          <div class="admin-actions">
            <input type="search" id="backupSearch" aria-label="Search by device or IP" placeholder="Search device or IP" autocomplete="off">
            <button type="button" class="btn btn-secondary" id="btnViewBackups">Refresh</button>
            ${canEdit ? '<button type="button" class="btn btn-primary" id="btnBackupAll">Back up devices</button>' : ''}
          </div>
        </div>
        <div id="backupsList"></div>
      </section>
    </div>
  `
  setupAdminTree(container.querySelector('.admin-toolbar'))
  container.querySelector('#btnBackupAll')?.addEventListener('click', async event => {
    const button = event.currentTarget
    const deviceIds = store.devices.filter(d => !d.parent_id).map(d => d.id)
    if (!deviceIds.length) return showToast('No devices to back up', 'error')
    const confirmed = await showConfirmDialog(
      'This starts a configuration backup for every device without a parent AP. The search only filters saved backups.',
      { title: `Back up ${deviceIds.length.toLocaleString()} device${deviceIds.length === 1 ? '' : 's'}?`, confirmText: 'Start backup', eyebrow: 'Config' }
    )
    if (!confirmed || !button.isConnected) return
    button.disabled = true
    try {
      await startTrackedJob('backup', deviceIds, { include_config: true })
      updateJobBadge()
    } catch (e) {
      showToast('Failed to start backup: ' + e.message, 'error')
    } finally {
      button.disabled = false
    }
  })
  container.querySelector('#btnBatchConfig')?.addEventListener('click', showBatchConfigModal)
  container.querySelector('#btnAntennaConfig')?.addEventListener('click', showAntennaConfigModal)
  container.querySelector('#btnExportSectorsCSV').addEventListener('click', showExportSectorsModal)
  setupConfigBackups(container, canEdit)
}

function showAntennaConfigModal() {
  const modal = document.getElementById('antennaConfigModal')
  const body = document.getElementById('antennaConfigBody')
  if (!modal || !body) return

  // Keep the modal stable: do not rebuild the DOM on every device update.
  // We'll patch rows in place and preserve scroll position.
  let unsubscribe = null
  let updateTimer = null
  let filterTimer = null
  let docPointerHandler = null

  const close = () => {
    modal.classList.add('hidden')
    if (docPointerHandler) {
      document.removeEventListener('pointerdown', docPointerHandler, true)
      docPointerHandler = null
    }
    if (unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
    if (updateTimer) {
      clearTimeout(updateTimer)
      updateTimer = null
    }
    if (filterTimer) {
      clearTimeout(filterTimer)
      filterTimer = null
    }
    if (antennaLiveUpdateCallback === scheduleUpdate) {
      antennaLiveUpdateCallback = null
    }
  }
  const closeBtn = document.getElementById('closeAntennaConfig')
  const closeFooter = document.getElementById('closeAntennaConfigFooter')
  if (closeBtn) closeBtn.onclick = close
  if (closeFooter) closeFooter.onclick = close

  // Treat "AP" as "no parent" to match the rest of the UI.
  const aps = (store.devices || []).filter(d => !d.parent_id)

  // Stable ordering: site, then name, then IP.
  aps.sort((a, b) => {
    const sa = String(a.site_name || '').toLowerCase()
    const sb = String(b.site_name || '').toLowerCase()
    if (sa < sb) return -1
    if (sa > sb) return 1
    const na = String(a.hostname || '').toLowerCase()
    const nb = String(b.hostname || '').toLowerCase()
    if (na < nb) return -1
    if (na > nb) return 1
    return String(a.ip_address || '').localeCompare(String(b.ip_address || ''))
  })

  body.innerHTML = `
    <div class="antenna-toolbar">
      <input type="text" id="antennaFilterInput" class="search-input" placeholder="Search APs (name, IP, MAC)..." />
      <div class="text-muted antenna-count" id="antennaFilterCount">
        Showing ${aps.length} AP${aps.length === 1 ? '' : 's'}
      </div>
      <div class="text-muted antenna-autosave-note">Autosaves when you leave a row</div>
    </div>

    <div class="antenna-table-wrap">
      <table class="backups-table antenna-table antenna-table-compact">
        <colgroup>
          <col class="ant-col-ap">
          <col class="ant-col-ip">
          <col class="ant-col-mac">
          <col class="ant-col-model">
          <col class="ant-col-small">
          <col class="ant-col-med">
          <col class="ant-col-med">
          <col class="ant-col-override">
          <col class="ant-col-small">
          <col class="ant-col-small">
          <col class="ant-col-small">
          <col class="ant-col-xsmall">
          <col class="ant-col-xsmall">
          <col class="ant-col-xsmall">
          <col class="ant-col-small">
          <col class="ant-col-biz">
        </colgroup>
        <thead>
          <tr>
            <th>AP</th>
            <th>IP</th>
            <th>MAC</th>
            <th>Model Preset</th>
            <th>Az</th>
            <th>Mech DT</th>
            <th>Elec DT</th>
            <th>Ovr</th>
            <th>Beam H</th>
            <th>Beam V</th>
            <th>Radius</th>
            <th>Tech</th>
            <th>Down</th>
            <th>Up</th>
            <th>Latency</th>
            <th>Biz/Res</th>
          </tr>
        </thead>
        <tbody id="antennaTableBody"></tbody>
      </table>
    </div>

    <p class="text-muted antenna-help-copy">
      By default, integrated antennas use the preset <b>beamwidth</b> and <b>electrical downtilt</b>.
      Check <b>Ovr</b> to customize those values. Mechanical downtilt is always user-entered.
      Edited fields turn blue until the row is successfully saved.
    </p>
  `

  const tbody = document.getElementById('antennaTableBody')
  const countEl = document.getElementById('antennaFilterCount')
  if (!tbody) return

  const tableWrap = body.querySelector('.antenna-table-wrap')
  const savedStateById = new Map()
  const rowById = new Map()

  function sortKeyForDevice(d) {
    const s = String(d.site_name || '').toLowerCase()
    const n = String(d.hostname || '').toLowerCase()
    const ip = String(d.ip_address || '')
    return `${s}\u0000${n}\u0000${ip}`
  }

  function snapshotFromDevice(device) {
    const guessedModelId = guessAntennaModelId(device)
    const modelId = (device.antenna_model || guessedModelId || '')
    const preset = ANTENNA_MODEL_MAP.get(modelId)
    const hasDefaults = preset && preset.beamwidth_h_deg !== null && preset.beamwidth_v_deg !== null
    const overrideChecked = device.antenna_override === true || !hasDefaults
    const presetEDT = (preset && typeof preset.electrical_downtilt_deg === 'number') ? preset.electrical_downtilt_deg : 0

    return {
      antenna_model: modelId,
      antenna_override: overrideChecked,
      antenna_azimuth_deg: device.antenna_azimuth_deg ?? '',
      antenna_downtilt_deg: device.antenna_downtilt_deg ?? '',
      antenna_electrical_downtilt_deg: overrideChecked ? (device.antenna_electrical_downtilt_deg ?? presetEDT) : presetEDT,
      antenna_beamwidth_h_deg: overrideChecked ? (device.antenna_beamwidth_h_deg ?? (hasDefaults ? preset.beamwidth_h_deg : '')) : (hasDefaults ? preset.beamwidth_h_deg : ''),
      antenna_beamwidth_v_deg: overrideChecked ? (device.antenna_beamwidth_v_deg ?? (hasDefaults ? preset.beamwidth_v_deg : '')) : (hasDefaults ? preset.beamwidth_v_deg : ''),
      radius_m: device.radius_m ?? '',
      tech: device.tech ?? '',
      down_mbps: device.down_mbps ?? '',
      up_mbps: device.up_mbps ?? '',
      latency_ms: device.latency_ms ?? '',
      bizres: (String(device.bizres ?? 'X').trim().toUpperCase() || 'X'),
    }
  }

  function valueKey(v) {
    if (v === undefined || v === null || v === '') return ''
    if (typeof v === 'boolean') return v ? '1' : '0'
    return String(v)
  }

  function collectRowState(id) {
    return {
      antenna_model: document.getElementById(`ant-model-${id}`)?.value || '',
      antenna_override: document.getElementById(`ant-ovr-${id}`)?.checked || false,
      antenna_azimuth_deg: document.getElementById(`ant-az-${id}`)?.value ?? '',
      antenna_downtilt_deg: document.getElementById(`ant-dt-${id}`)?.value ?? '',
      antenna_electrical_downtilt_deg: document.getElementById(`ant-edt-${id}`)?.value ?? '',
      antenna_beamwidth_h_deg: document.getElementById(`ant-bwh-${id}`)?.value ?? '',
      antenna_beamwidth_v_deg: document.getElementById(`ant-bwv-${id}`)?.value ?? '',
      radius_m: document.getElementById(`ant-rad-${id}`)?.value ?? '',
      tech: document.getElementById(`ant-tech-${id}`)?.value ?? '',
      down_mbps: document.getElementById(`ant-down-${id}`)?.value ?? '',
      up_mbps: document.getElementById(`ant-up-${id}`)?.value ?? '',
      latency_ms: document.getElementById(`ant-lat-${id}`)?.value ?? '',
      bizres: (String(document.getElementById(`ant-biz-${id}`)?.value || 'X').trim().toUpperCase() || 'X'),
    }
  }

  function getRowFieldElements(id) {
    return {
      antenna_model: document.getElementById(`ant-model-${id}`),
      antenna_override: document.getElementById(`ant-ovr-${id}`),
      antenna_azimuth_deg: document.getElementById(`ant-az-${id}`),
      antenna_downtilt_deg: document.getElementById(`ant-dt-${id}`),
      antenna_electrical_downtilt_deg: document.getElementById(`ant-edt-${id}`),
      antenna_beamwidth_h_deg: document.getElementById(`ant-bwh-${id}`),
      antenna_beamwidth_v_deg: document.getElementById(`ant-bwv-${id}`),
      radius_m: document.getElementById(`ant-rad-${id}`),
      tech: document.getElementById(`ant-tech-${id}`),
      down_mbps: document.getElementById(`ant-down-${id}`),
      up_mbps: document.getElementById(`ant-up-${id}`),
      latency_ms: document.getElementById(`ant-lat-${id}`),
      bizres: document.getElementById(`ant-biz-${id}`),
    }
  }

  function updateDirtyState(tr) {
    if (!tr) return false
    const id = parseInt(tr.dataset.id)
    if (!Number.isFinite(id)) return false
    const saved = savedStateById.get(id) || {}
    const current = collectRowState(id)
    const elements = getRowFieldElements(id)
    let dirty = false
    for (const [key, el] of Object.entries(elements)) {
      if (!el) continue
      const changed = valueKey(current[key]) !== valueKey(saved[key])
      el.classList.toggle('antenna-field-dirty', changed)
      if (changed) dirty = true
    }
    tr.dataset.dirty = dirty ? '1' : ''
    tr.classList.toggle('antenna-row-dirty', dirty)
    return dirty
  }

  function buildSavePayload(id) {
    const deviceId = parseInt(id)
    const device = store.getDeviceById(deviceId) || (store.devices || []).find(d => d.id === deviceId)
    if (!device) return null

    const model = document.getElementById(`ant-model-${deviceId}`)?.value || ''
    const override = document.getElementById(`ant-ovr-${deviceId}`)?.checked || false
    const az = parseNullableFloat(document.getElementById(`ant-az-${deviceId}`)?.value)
    const dt = parseNullableFloat(document.getElementById(`ant-dt-${deviceId}`)?.value)

    const preset = ANTENNA_MODEL_MAP.get(model)
    const presetEDT = (preset && typeof preset.electrical_downtilt_deg === 'number') ? preset.electrical_downtilt_deg : 0

    let edt = parseNullableFloat(document.getElementById(`ant-edt-${deviceId}`)?.value)
    if (!override) {
      edt = presetEDT
    } else if (edt === null) {
      edt = presetEDT
    }

    let bwH = parseNullableFloat(document.getElementById(`ant-bwh-${deviceId}`)?.value)
    let bwV = parseNullableFloat(document.getElementById(`ant-bwv-${deviceId}`)?.value)

    const radius = parseNullableFloat(document.getElementById(`ant-rad-${deviceId}`)?.value)
    const tech = parseNullableInt(document.getElementById(`ant-tech-${deviceId}`)?.value)
    const down = parseNullableFloat(document.getElementById(`ant-down-${deviceId}`)?.value)
    const up = parseNullableFloat(document.getElementById(`ant-up-${deviceId}`)?.value)
    const latency = parseNullableFloat(document.getElementById(`ant-lat-${deviceId}`)?.value)
    const bizresRaw = String(document.getElementById(`ant-biz-${deviceId}`)?.value || 'X').trim().toUpperCase()
    const bizres = (bizresRaw === 'B' || bizresRaw === 'R' || bizresRaw === 'X') ? bizresRaw : 'X'

    if (!override) {
      if (preset && preset.beamwidth_h_deg !== null && preset.beamwidth_v_deg !== null) {
        bwH = preset.beamwidth_h_deg
        bwV = preset.beamwidth_v_deg
      } else {
        bwH = null
        bwV = null
      }
    } else {
      if (bwH === null && preset && preset.beamwidth_h_deg !== null) bwH = preset.beamwidth_h_deg
      if (bwV === null && preset && preset.beamwidth_v_deg !== null) bwV = preset.beamwidth_v_deg
    }

    return {
      antenna_model: model,
      antenna_override: override,
      antenna_azimuth_deg: az,
      antenna_downtilt_deg: dt,
      antenna_electrical_downtilt_deg: edt,
      antenna_beamwidth_h_deg: bwH,
      antenna_beamwidth_v_deg: bwV,
      radius_m: radius,
      tech: tech,
      down_mbps: down,
      up_mbps: up,
      latency_ms: latency,
      bizres: bizres,
    }
  }

  async function saveRowById(deviceId, { showErrorToast = true } = {}) {
    const id = parseInt(deviceId)
    if (!Number.isFinite(id)) return false
    const tr = rowById.get(id)
    if (!tr || tr.dataset.saving === '1') return false

    const isDirty = updateDirtyState(tr)
    if (!isDirty) return false

    const device = store.getDeviceById(id) || (store.devices || []).find(d => d.id === id)
    if (!device) return false

    const payload = buildSavePayload(id)
    if (!payload) return false

    tr.dataset.saving = '1'
    tr.classList.add('antenna-row-saving')

    try {
      const resp = await api.updateDeviceAntenna(id, payload)
      Object.assign(device, resp)
      savedStateById.set(id, snapshotFromDevice(device))
      delete tr.dataset.dirty
      tr.classList.remove('antenna-row-dirty')
      updateRowFromDevice(tr, device, { force: true })
      store.set({ devices: store.devices })
      return true
    } catch (err) {
      if (showErrorToast) {
        showToast('Failed to save antenna parameters: ' + err.message, 'error')
      }
      updateDirtyState(tr)
      return false
    } finally {
      delete tr.dataset.saving
      tr.classList.remove('antenna-row-saving')
    }
  }

  function buildRow(device) {
    const id = device.id
    const name = escapeHTML(device.hostname || `Device ${id}`)
    const ip = escapeHTML(device.ip_address || '')
    const mac = escapeHTML((device.mac || '').toLowerCase())

    const guessedModelId = guessAntennaModelId(device)
    const modelId = (device.antenna_model || guessedModelId || '')
    const preset = ANTENNA_MODEL_MAP.get(modelId)

    const hasDefaults = preset && preset.beamwidth_h_deg !== null && preset.beamwidth_v_deg !== null
    const overrideChecked = device.antenna_override === true || !hasDefaults

    const az = (device.antenna_azimuth_deg ?? '')
    const dt = (device.antenna_downtilt_deg ?? '')
    const radius = (device.radius_m ?? '')
    const tech = (device.tech ?? '')
    const techPH = deriveTechFromFrequencyMHz(device.frequency)
    const down = (device.down_mbps ?? '')
    const up = (device.up_mbps ?? '')
    const latency = (device.latency_ms ?? '')
    const bizres = (String(device.bizres ?? 'X').trim().toUpperCase() || 'X')
    const presetEDT = (preset && typeof preset.electrical_downtilt_deg === 'number') ? preset.electrical_downtilt_deg : 0
    const edt = overrideChecked ? (device.antenna_electrical_downtilt_deg ?? presetEDT) : presetEDT
    const bwH = overrideChecked ? (device.antenna_beamwidth_h_deg ?? (hasDefaults ? preset.beamwidth_h_deg : '')) : (hasDefaults ? preset.beamwidth_h_deg : '')
    const bwV = overrideChecked ? (device.antenna_beamwidth_v_deg ?? (hasDefaults ? preset.beamwidth_v_deg : '')) : (hasDefaults ? preset.beamwidth_v_deg : '')

    const options = ANTENNA_MODELS.map(m => {
      const sel = m.id === modelId ? 'selected' : ''
      return `<option value="${escapeAttr(m.id)}" ${sel}>${escapeHTML(m.name)}</option>`
    }).join('')

    const searchBlob = escapeAttr(`${device.hostname || ''} ${device.ip_address || ''} ${device.mac || ''} ${device.model || ''} ${device.product || ''} ${device.site_name || ''}`.toLowerCase())
    const sortKey = escapeAttr(sortKeyForDevice(device))

    return `
      <tr data-id="${id}" data-search="${searchBlob}" data-sort="${sortKey}">
        <td><span class="antenna-cell-text">${name}</span></td>
        <td><span class="antenna-cell-text">${ip}</span></td>
        <td><span class="antenna-cell-text">${mac}</span></td>
        <td>
          <select id="ant-model-${id}" class="select-sm ant-field ant-model ant-w-model">${options}</select>
        </td>
        <td><input type="number" step="0.1" id="ant-az-${id}" value="${escapeAttr(az)}" class="input-sm ant-field ant-w-xs" /></td>
        <td><input type="number" step="0.1" id="ant-dt-${id}" value="${escapeAttr(dt)}" class="input-sm ant-field ant-w-sm" /></td>
        <td><input type="number" step="0.1" id="ant-edt-${id}" value="${escapeAttr(edt)}" class="input-sm ant-field ant-edt ant-w-sm" ${overrideChecked ? '' : 'disabled'} /></td>
        <td class="ant-ovr-cell">
          <input type="checkbox" id="ant-ovr-${id}" class="ant-field ant-ovr" ${overrideChecked ? 'checked' : ''} />
        </td>
        <td><input type="number" step="0.1" id="ant-bwh-${id}" value="${escapeAttr(bwH)}" class="input-sm ant-field ant-bwh ant-w-xs" ${overrideChecked ? '' : 'disabled'} /></td>
        <td><input type="number" step="0.1" id="ant-bwv-${id}" value="${escapeAttr(bwV)}" class="input-sm ant-field ant-bwv ant-w-xs" ${overrideChecked ? '' : 'disabled'} /></td>
        <td><input type="number" step="1" id="ant-rad-${id}" value="${escapeAttr(radius)}" class="input-sm ant-field ant-w-xs" /></td>
        <td><input type="number" step="1" id="ant-tech-${id}" value="${escapeAttr(tech)}" placeholder="${escapeAttr(techPH ?? '')}" class="input-sm ant-field ant-w-xxs" /></td>
        <td><input type="number" step="0.1" id="ant-down-${id}" value="${escapeAttr(down)}" class="input-sm ant-field ant-w-xxs" /></td>
        <td><input type="number" step="0.1" id="ant-up-${id}" value="${escapeAttr(up)}" class="input-sm ant-field ant-w-xxs" /></td>
        <td><input type="number" step="0.1" id="ant-lat-${id}" value="${escapeAttr(latency)}" class="input-sm ant-field ant-w-xs" /></td>
        <td>
          <select id="ant-biz-${id}" class="select-sm ant-field ant-w-biz">
            <option value="X" ${bizres === 'X' ? 'selected' : ''}>Both</option>
            <option value="B" ${bizres === 'B' ? 'selected' : ''}>Business</option>
            <option value="R" ${bizres === 'R' ? 'selected' : ''}>Residential</option>
          </select>
        </td>
      </tr>
    `
  }

  tbody.innerHTML = aps.map(buildRow).join('')
  const rowListInit = Array.from(tbody.querySelectorAll('tr'))
  let rowList = rowListInit
  for (const tr of rowList) {
    const id = parseInt(tr.dataset.id)
    if (!Number.isFinite(id)) continue
    rowById.set(id, tr)
    const device = aps.find(d => d.id === id)
    if (device) savedStateById.set(id, snapshotFromDevice(device))
  }

  function setCount(visible, total) {
    if (!countEl) return
    if (visible === total) {
      countEl.textContent = `Showing ${total} AP${total === 1 ? '' : 's'}`
    } else {
      countEl.textContent = `Showing ${visible} of ${total} (filtered)`
    }
  }

  let currentFilter = ''
  function applyFilter(filterText) {
    const f = String(filterText || '').trim().toLowerCase()
    currentFilter = f
    let visible = 0
    for (const tr of rowList) {
      const blob = tr.dataset.search || ''
      const match = !f || blob.includes(f)
      tr.style.display = match ? '' : 'none'
      if (match) visible++
    }
    setCount(visible, rowList.length)
  }

  function applyPresetIfLockedForRow(tr) {
    const id = parseInt(tr.dataset.id)
    if (!Number.isFinite(id)) return

    const modelSel = document.getElementById(`ant-model-${id}`)
    const overrideEl = document.getElementById(`ant-ovr-${id}`)
    const edtEl = document.getElementById(`ant-edt-${id}`)
    const bwhEl = document.getElementById(`ant-bwh-${id}`)
    const bwvEl = document.getElementById(`ant-bwv-${id}`)
    if (!modelSel || !overrideEl || !edtEl || !bwhEl || !bwvEl) return

    const model = modelSel.value || ''
    const preset = ANTENNA_MODEL_MAP.get(model)
    const hasDefaults = preset && preset.beamwidth_h_deg !== null && preset.beamwidth_v_deg !== null

    if (!hasDefaults && !overrideEl.checked) {
      overrideEl.checked = true
    }

    const override = overrideEl.checked
    const presetEDT = (preset && typeof preset.electrical_downtilt_deg === 'number') ? preset.electrical_downtilt_deg : 0

    if (!override) {
      edtEl.value = String(presetEDT)
      edtEl.disabled = true
      if (hasDefaults) {
        bwhEl.value = String(preset.beamwidth_h_deg)
        bwvEl.value = String(preset.beamwidth_v_deg)
      } else {
        bwhEl.value = ''
        bwvEl.value = ''
      }
      bwhEl.disabled = true
      bwvEl.disabled = true
      return
    }

    edtEl.disabled = false
    bwhEl.disabled = false
    bwvEl.disabled = false

    if (String(edtEl.value || '').trim() === '') edtEl.value = String(presetEDT)
    if (hasDefaults) {
      if (String(bwhEl.value || '').trim() === '') bwhEl.value = String(preset.beamwidth_h_deg)
      if (String(bwvEl.value || '').trim() === '') bwvEl.value = String(preset.beamwidth_v_deg)
    }
  }

  tbody.querySelectorAll('tr').forEach(tr => {
    applyPresetIfLockedForRow(tr)
    updateDirtyState(tr)
  })

  tbody.addEventListener('input', (e) => {
    const tr = e.target.closest('tr')
    if (!tr) return
    updateDirtyState(tr)
  })

  tbody.addEventListener('change', (e) => {
    const tr = e.target.closest('tr')
    if (!tr) return
    if (e.target.classList.contains('ant-model') || e.target.classList.contains('ant-ovr')) {
      applyPresetIfLockedForRow(tr)
    }
    updateDirtyState(tr)
  })

  tbody.addEventListener('focusout', (e) => {
    const tr = e.target.closest('tr')
    if (!tr) return
    const next = e.relatedTarget
    if (next && tr.contains(next)) return
    const id = parseInt(tr.dataset.id)
    if (!Number.isFinite(id)) return
    setTimeout(() => {
      if (modal.classList.contains('hidden')) return
      const active = document.activeElement
      if (active && tr.contains(active)) return
      saveRowById(id, { showErrorToast: true })
    }, 0)
  })

  docPointerHandler = (e) => {
    if (modal.classList.contains('hidden')) return
    for (const [id, tr] of rowById.entries()) {
      if (tr.dataset.dirty !== '1') continue
      if (tr.contains(e.target)) continue
      saveRowById(id, { showErrorToast: true })
    }
  }
  document.addEventListener('pointerdown', docPointerHandler, true)

  function updateRowFromDevice(tr, d, { force = false } = {}) {
    if (!tr || !d) return
    const id = d.id

    tr.dataset.search = `${(d.hostname || '')} ${(d.ip_address || '')} ${(d.mac || '')} ${(d.model || '')} ${(d.product || '')} ${(d.site_name || '')}`.toLowerCase()
    tr.dataset.sort = sortKeyForDevice(d)

    const tds = tr.children
    if (tds && tds.length >= 3) {
      const name = d.hostname || `Device ${id}`
      const nameNode = tds[0].querySelector('.antenna-cell-text') || tds[0]
      if (nameNode.textContent !== name) nameNode.textContent = name
      const ip = d.ip_address || ''
      const ipNode = tds[1].querySelector('.antenna-cell-text') || tds[1]
      if (ipNode.textContent !== ip) ipNode.textContent = ip
      const mac = String(d.mac || '').toLowerCase()
      const macNode = tds[2].querySelector('.antenna-cell-text') || tds[2]
      if (macNode.textContent !== mac) macNode.textContent = mac
    }

    if (!force && tr.dataset.dirty === '1') return

    const guessedModelId = guessAntennaModelId(d)
    const modelId = (d.antenna_model || guessedModelId || '')
    const preset = ANTENNA_MODEL_MAP.get(modelId)
    const hasDefaults = preset && preset.beamwidth_h_deg !== null && preset.beamwidth_v_deg !== null
    const overrideChecked = d.antenna_override === true || !hasDefaults

    const modelSel = document.getElementById(`ant-model-${id}`)
    const overrideEl = document.getElementById(`ant-ovr-${id}`)
    const needPresetUpdate = (modelSel && modelSel.value !== modelId) || (overrideEl && overrideEl.checked !== overrideChecked)

    if (modelSel && modelSel.value !== modelId) modelSel.value = modelId
    if (overrideEl && overrideEl.checked !== overrideChecked) overrideEl.checked = overrideChecked

    const azEl = document.getElementById(`ant-az-${id}`)
    const dtEl = document.getElementById(`ant-dt-${id}`)
    const radiusEl = document.getElementById(`ant-rad-${id}`)
    const techEl = document.getElementById(`ant-tech-${id}`)
    const downEl = document.getElementById(`ant-down-${id}`)
    const upEl = document.getElementById(`ant-up-${id}`)
    const latEl = document.getElementById(`ant-lat-${id}`)
    const bizEl = document.getElementById(`ant-biz-${id}`)

    const toStr = (v) => (v === null || v === undefined) ? '' : String(v)
    if (azEl && azEl.value !== toStr(d.antenna_azimuth_deg ?? '')) azEl.value = toStr(d.antenna_azimuth_deg ?? '')
    if (dtEl && dtEl.value !== toStr(d.antenna_downtilt_deg ?? '')) dtEl.value = toStr(d.antenna_downtilt_deg ?? '')
    if (radiusEl && radiusEl.value !== toStr(d.radius_m ?? '')) radiusEl.value = toStr(d.radius_m ?? '')
    if (techEl && techEl.value !== toStr(d.tech ?? '')) techEl.value = toStr(d.tech ?? '')
    if (downEl && downEl.value !== toStr(d.down_mbps ?? '')) downEl.value = toStr(d.down_mbps ?? '')
    if (upEl && upEl.value !== toStr(d.up_mbps ?? '')) upEl.value = toStr(d.up_mbps ?? '')
    if (latEl && latEl.value !== toStr(d.latency_ms ?? '')) latEl.value = toStr(d.latency_ms ?? '')
    if (bizEl) {
      const bizres = (String(d.bizres ?? 'X').trim().toUpperCase() || 'X')
      if (bizEl.value !== bizres) bizEl.value = bizres
    }

    const presetEDT = (preset && typeof preset.electrical_downtilt_deg === 'number') ? preset.electrical_downtilt_deg : 0
    const edtEl = document.getElementById(`ant-edt-${id}`)
    const bwhEl = document.getElementById(`ant-bwh-${id}`)
    const bwvEl = document.getElementById(`ant-bwv-${id}`)

    if (edtEl) {
      const edt = overrideChecked ? (d.antenna_electrical_downtilt_deg ?? presetEDT) : presetEDT
      if (edtEl.value !== toStr(edt)) edtEl.value = toStr(edt)
    }

    if (bwhEl && bwvEl) {
      let bwH = overrideChecked ? (d.antenna_beamwidth_h_deg ?? (hasDefaults ? preset.beamwidth_h_deg : '')) : (hasDefaults ? preset.beamwidth_h_deg : '')
      let bwV = overrideChecked ? (d.antenna_beamwidth_v_deg ?? (hasDefaults ? preset.beamwidth_v_deg : '')) : (hasDefaults ? preset.beamwidth_v_deg : '')
      if (bwhEl.value !== toStr(bwH ?? '')) bwhEl.value = toStr(bwH ?? '')
      if (bwvEl.value !== toStr(bwV ?? '')) bwvEl.value = toStr(bwV ?? '')
    }

    if (needPresetUpdate) applyPresetIfLockedForRow(tr)

    savedStateById.set(id, snapshotFromDevice(d))
    updateDirtyState(tr)
  }

  function insertRowSorted(newTr) {
    const newKey = newTr.dataset.sort || ''
    let inserted = false
    for (const child of Array.from(tbody.children)) {
      const k = child.dataset.sort || ''
      if (k > newKey) {
        tbody.insertBefore(newTr, child)
        inserted = true
        break
      }
    }
    if (!inserted) tbody.appendChild(newTr)
  }

  function updateFromStore() {
    if (modal.classList.contains('hidden')) return

    const scrollTop = tableWrap ? tableWrap.scrollTop : 0
    const atBottom = tableWrap ? (tableWrap.scrollTop + tableWrap.clientHeight >= tableWrap.scrollHeight - 2) : false

    const apsNow = (store.devices || []).filter(d => !d.parent_id)
    apsNow.sort((a, b) => {
      const sa = String(a.site_name || '').toLowerCase()
      const sb = String(b.site_name || '').toLowerCase()
      if (sa < sb) return -1
      if (sa > sb) return 1
      const na = String(a.hostname || '').toLowerCase()
      const nb = String(b.hostname || '').toLowerCase()
      if (na < nb) return -1
      if (na > nb) return 1
      return String(a.ip_address || '').localeCompare(String(b.ip_address || ''))
    })

    const byIdNow = new Map()
    for (const d of apsNow) {
      if (d && d.id !== undefined && d.id !== null) byIdNow.set(d.id, d)
    }

    for (const [id, tr] of Array.from(rowById.entries())) {
      if (!byIdNow.has(id)) {
        tr.remove()
        rowById.delete(id)
        savedStateById.delete(id)
      }
    }

    for (const d of apsNow) {
      const id = d.id
      if (!Number.isFinite(id)) continue
      if (rowById.has(id)) continue

      const tmp = document.createElement('tbody')
      tmp.innerHTML = buildRow(d).trim()
      const newTr = tmp.firstElementChild
      if (!newTr) continue
      rowById.set(id, newTr)
      savedStateById.set(id, snapshotFromDevice(d))
      insertRowSorted(newTr)
      applyPresetIfLockedForRow(newTr)
      updateDirtyState(newTr)
    }

    for (const [id, tr] of rowById.entries()) {
      const d = byIdNow.get(id)
      if (!d) continue
      updateRowFromDevice(tr, d)
    }

    rowList = Array.from(tbody.querySelectorAll('tr'))
    applyFilter(currentFilter)

    if (tableWrap) {
      if (atBottom) tableWrap.scrollTop = tableWrap.scrollHeight
      else tableWrap.scrollTop = scrollTop
    }
  }

  const filterInput = document.getElementById('antennaFilterInput')
  if (filterInput) {
    filterInput.addEventListener('input', (e) => {
      const v = e.target.value
      if (filterTimer) clearTimeout(filterTimer)
      filterTimer = setTimeout(() => applyFilter(v), 60)
    })
  }

  function scheduleUpdate() {
    if (updateTimer) return
    updateTimer = setTimeout(() => {
      updateTimer = null
      updateFromStore()
    }, 250)
  }

  applyFilter('')
  antennaLiveUpdateCallback = scheduleUpdate

  unsubscribe = store.subscribe((st, oldSt) => {
    if (modal.classList.contains('hidden')) return
    if (st.devicesVersion === oldSt.devicesVersion) return
    scheduleUpdate()
  })
  modal.classList.remove('hidden')
}


function csvEscape(v) {
  if (v === null || v === undefined) return ''
  const s = String(v)
  if (s === '') return ''
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"'
  }
  return s
}

async function showExportSectorsModal() {
  const modal = document.getElementById('exportSectorsModal')
  const textarea = document.getElementById('exportSectorsTextarea')
  const preview = document.getElementById('exportSectorsPreview')
  const tabPreview = document.getElementById('exportTabPreview')
  const tabRaw = document.getElementById('exportTabRaw')
  const closeBtn = document.getElementById('closeExportSectors')
  const closeFooter = document.getElementById('closeExportSectorsFooter')
  const downloadBtn = document.getElementById('downloadExportSectors')
  const copyBtn = document.getElementById('copyExportSectors')

  if (!modal || !textarea) {
    showToast('Export modal not found in DOM', 'error')
    return
  }

  const setView = (view) => {
    const isPreview = view === 'preview'
    if (tabPreview) tabPreview.classList.toggle('active', isPreview)
    if (tabRaw) tabRaw.classList.toggle('active', !isPreview)
    if (preview) preview.classList.toggle('hidden', !isPreview)
    if (textarea) textarea.classList.toggle('hidden', isPreview)
  }

  const close = () => modal.classList.add('hidden')
  if (closeBtn) closeBtn.onclick = close
  if (closeFooter) closeFooter.onclick = close

  // Default: show the nice preview.
  setView('preview')
  if (tabPreview) tabPreview.onclick = () => setView('preview')
  if (tabRaw) tabRaw.onclick = () => setView('raw')

  modal.classList.remove('hidden')
  if (preview) preview.innerHTML = '<div class="text-muted" style="padding:0.75rem;">Generating CSV...</div>'
  textarea.value = 'Generating CSV...'

  let sites = []
  try {
    sites = await api.sites()
  } catch (e) {
    console.warn('Failed to load sites for export:', e)
    sites = []
  }
  const siteById = new Map((sites || []).map(s => [s.id, s]))

  // Treat "AP" as "no parent" to match the rest of the UI.
  const aps = (store.devices || []).filter(d => !d.parent_id)

  const header = ['site_id','sector_id','site_lat','site_lon','azimuth','beam','radius_m','tech','down','up','latency','tower_h_m','bizres']
  const rows = []

  // Stable, readable ordering: site name, then SSID/hostname, then IP
  aps.sort((a,b) => {
    const sa = (siteById.get(a.site_id)?.name || a.site_name || '').toLowerCase()
    const sb = (siteById.get(b.site_id)?.name || b.site_name || '').toLowerCase()
    if (sa < sb) return -1
    if (sa > sb) return 1
    const ea = (a.ssid || a.hostname || '').toLowerCase()
    const eb = (b.ssid || b.hostname || '').toLowerCase()
    if (ea < eb) return -1
    if (ea > eb) return 1
    const ia = (a.ip_address || '')
    const ib = (b.ip_address || '')
    return ia.localeCompare(ib)
  })

  for (const ap of aps) {
    const site = siteById.get(ap.site_id) || null

    const siteId = (site?.name || ap.site_name || '')
    const sectorId = (ap.ssid || ap.hostname || ap.mac || '')

    // Prefer site coordinates (only if both lat/lon are present); otherwise fall back to device GPS (less accurate).
    let lat = ''
    let lon = ''
    if (site && site.gps_lat !== null && site.gps_lat !== undefined && site.gps_lon !== null && site.gps_lon !== undefined) {
      lat = site.gps_lat
      lon = site.gps_lon
    } else if (ap.gps_lat !== null && ap.gps_lat !== undefined && ap.gps_lon !== null && ap.gps_lon !== undefined) {
      lat = ap.gps_lat
      lon = ap.gps_lon
    }

    const towerHM = (site?.tower_h_m ?? '')

    // Rule: don't export APs that have no azimuth set. "0" (and any numeric) is valid; blank is not.
    const azRaw = ap.antenna_azimuth_deg
    const azPopulated = azRaw !== null && azRaw !== undefined && String(azRaw).trim() !== ''
    if (!azPopulated) {
      continue
    }
    const az = azRaw

    // Effective horizontal beamwidth comes from the selected preset unless override is enabled.
    let beamVal = ap.antenna_beamwidth_h_deg
    const preset = ANTENNA_MODELS.find(m => m.id === ap.antenna_model)
    if (!ap.antenna_override) {
      beamVal = preset?.beamwidth_h_deg ?? beamVal
    } else {
      // If override is enabled but no explicit value was set, fall back to the preset.
      if (beamVal === null || beamVal === undefined || beamVal === '') {
        beamVal = preset?.beamwidth_h_deg ?? beamVal
      }
    }
    const beam = (beamVal ?? '')
    const radius = (ap.radius_m ?? '')

    let tech = (ap.tech ?? '')
    if (tech === '' || tech === null || tech === undefined) {
      const derived = deriveTechFromFrequencyMHz(ap.frequency)
      if (derived !== null) tech = derived
    }

    const down = (ap.down_mbps ?? '')
    const up = (ap.up_mbps ?? '')
    const latency = (ap.latency_ms ?? '')
    const bizres = (String(ap.bizres ?? 'X').trim().toUpperCase() || 'X')

    rows.push([siteId, sectorId, lat, lon, az, beam, radius, tech, down, up, latency, towerHM, bizres])
  }

  const lines = [header.join(',')]
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','))
  }
  const csv = lines.join('\n')
  textarea.value = csv

  // Render "nice" preview table
  if (preview) {
    const maxRows = 2000
    const displayRows = rows.slice(0, maxRows)
    const truncated = rows.length > maxRows
    preview.innerHTML = `
      <div class="export-preview-wrap">
        <table class="export-preview-table">
          <thead>
            <tr>${header.map(h => `<th>${escapeHTML(h)}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${displayRows.map(r => `<tr>${r.map(v => `<td>${escapeHTML(v === null || v === undefined ? '' : v)}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
        ${truncated ? `<div class="text-muted" style="padding:0.5rem 0.75rem;">Preview limited to ${maxRows} rows (of ${rows.length}). Use Raw CSV for full output.</div>` : ''}
      </div>
    `
  }

  if (downloadBtn) {
    downloadBtn.onclick = () => {
      downloadFile(csv, 'wavecontrol-sectors.csv', 'text/csv')
    }
  }

  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(csv)
          showToast('Copied CSV to clipboard', 'success')
        } else {
          // Fallback
          setView('raw')
          textarea.focus()
          textarea.select()
          document.execCommand('copy')
          showToast('Copied CSV to clipboard', 'success')
        }
      } catch (e) {
        showToast('Copy failed: ' + e.message, 'error')
      }
    }
  }
}


function setupConfigBackups(container, canEdit) {
  const list = container.querySelector('#backupsList')
  const search = container.querySelector('#backupSearch')
  const count = container.querySelector('#backupCount')
  const refresh = container.querySelector('#btnViewBackups')
  let backups = []
  const pageSize = 100

  function display(limit = pageSize) {
    const query = search.value.trim().toLowerCase()
    const matches = query ? backups.filter(({device}) =>
      [device?.hostname, device?.ip].some(field => field?.toLowerCase().includes(query))) : backups
    const shown = matches.slice(0, limit)
    count.textContent = query ? `${matches.length} matching · ${backups.length} saved` : `${backups.length} saved`
    if (!shown.length) {
      list.innerHTML = `<div class="empty-state">${backups.length ? 'No backups match this search.' : 'No configuration backups saved.'}</div>`
      return
    }
    list.innerHTML = `
      <table class="admin-table config-backups">
        <thead><tr><th>Device</th><th>IP address</th><th>Saved</th><th>Size</th><th>Actions</th></tr></thead>
        <tbody>
          ${shown.map(b => `
            <tr>
              <td><strong>${escapeHTML(b.device?.hostname || b.name || 'Unknown device')}</strong></td>
              <td>${escapeHTML(b.device?.ip || '—')}</td>
              <td>${escapeHTML(new Date(b.created_at).toLocaleString())}</td>
              <td>${formatSize(b.size || 0)}</td>
              <td><div class="admin-actions">
                <button type="button" class="btn btn-secondary" data-wc-action="download-config" data-path="${escapeAttr(b.path)}">Download</button>
                ${canEdit && b.device?.id ? `<button type="button" class="btn btn-secondary" data-wc-action="restore-config" data-device-id="${b.device.id}" data-path="${escapeAttr(b.path)}">Restore…</button>` : ''}
              </div></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      ${matches.length > limit ? `<button type="button" class="btn btn-secondary admin-more">Show more (${limit} of ${matches.length})</button>` : ''}`
    list.querySelector('.admin-more')?.addEventListener('click', () => display(limit + pageSize))
  }

  async function load() {
    search.disabled = refresh.disabled = true
    count.textContent = 'Loading…'
    try {
      // The server returns backup metadata in newest-first order.
      backups = await api.listAllConfigs() || []
      if (list.isConnected) display()
    } catch (e) {
      count.textContent = ''
      backups = []
      list.innerHTML = `<p class="error">Error loading backups: ${escapeHTML(e.message)}</p>`
    } finally {
      search.disabled = !backups.length && !search.value
      refresh.disabled = false
    }
  }
  search.addEventListener('input', () => display())
  refresh.addEventListener('click', load)
  load()
}

// Download config helper
window.downloadConfig = function(path) {
  const url = `/api/wavecontrol/configs/download?path=${encodeURIComponent(path)}`
  fetch(url, { credentials: 'same-origin', cache: 'no-store' })
  .then(resp => {
    if (!resp.ok) throw new Error('Download failed')
    return resp.blob()
  })
  .then(blob => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = path.split('/').pop() || 'config.cfg'
    a.click()
    URL.revokeObjectURL(a.href)
  })
  .catch(e => showToast('Download failed: ' + e.message, 'error'))
}

// Backup device config
window.backupDeviceConfig = async function(deviceId) {
  try {
    showToast('Backing up config...', 'info')
    const result = await api.backupConfig(deviceId)
    showToast(`Backup saved: ${result.path}`, 'success')
    // Refresh backups list if visible
    window.showDeviceBackups(deviceId)
  } catch (e) {
    showToast('Backup failed: ' + e.message, 'error')
  }
}

// Show device backups in detail panel
window.showDeviceBackups = async function(deviceId) {
  const container = document.getElementById(`deviceBackupsList-${deviceId}`)
  if (!container) return
  
  container.innerHTML = '<p class="text-muted">Loading...</p>'
  
  try {
    const configs = await api.listConfigs(deviceId)
    if (!configs || configs.length === 0) {
      container.innerHTML = '<p class="text-muted">No backups yet.</p>'
      return
    }
    
    container.innerHTML = `
      <div class="device-backups">
        ${configs.slice(0, 5).map(c => `
          <div class="backup-item">
            <span class="backup-name">${escapeHTML(c.name)}</span>
            <span class="backup-date">${new Date(c.created_at).toLocaleDateString()}</span>
            <span class="backup-size">${formatSize(c.size || 0)}</span>
            <div class="backup-actions">
              <button class="btn btn-xs" data-wc-action="download-config" data-path="${escapeAttr(c.path)}">↓</button>
              <button class="btn btn-xs" data-wc-action="restore-config" data-device-id="${deviceId}" data-path="${escapeAttr(c.path)}">Restore</button>
            </div>
          </div>
        `).join('')}
        ${configs.length > 5 ? `<p class="text-muted">${configs.length - 5} more backups...</p>` : ''}
      </div>
    `
  } catch (e) {
    container.innerHTML = `<p class="text-muted">Error: ${escapeHTML(e.message)}</p>`
  }
}

// Restore config helper
window.restoreConfig = async function(deviceId, path) {
  const confirmed = await showConfirmDialog(
    'WaveControl will restore the selected configuration backup and reboot the device. Management connectivity may be interrupted while it returns.',
    {
      title: 'Restore device configuration?',
      eyebrow: 'Configuration change',
      confirmText: 'Restore and reboot',
      tone: 'warning',
      calloutTitle: 'The device will temporarily go offline.'
    }
  )
  if (!confirmed) return
  
  try {
    showToast('Restoring config...', 'info')
    await api.restoreConfig(deviceId, path)
    showToast('Config restored, device rebooting', 'success')
  } catch (e) {
    showToast('Restore failed: ' + e.message, 'error')
  }
}

function showBatchConfigModal() {
  openBatchConfigForDevices(store.devices.map(device => device.id), false)
}

// ===== REPORTS PAGE =====
// Drilldown page state
let drilldownSort = { col: null, dir: null }
const drilldownNames = new Intl.Collator(undefined, {numeric:true, sensitivity:'base'})
let drilldownFilter = ''
let drilldownHosts = []
let membershipRequest = 0
const viewOptions = Object.entries(views).map(([id,label])=>`<option value="${id}">${label}</option>`).join('')

async function selectDrilldown(view) {
  const request = ++membershipRequest
  store.selectedDrilldownList = view
  drilldownHosts = []
  renderDrilldownBody()
  if (Object.hasOwn(views,view)) return
  try {
    const hosts = await api.getDrilldownHosts(view)
    if (request !== membershipRequest) return
    drilldownHosts = hosts || []
    renderDrilldownBody()
  } catch {
    if (request === membershipRequest) showToast('Unable to load drilldown membership','error')
  }
}

function renderDrilldownPage(container) {
  // Enable full-screen drilldown mode
  document.body.classList.add('drilldown-active')
  
  // Reset local filter when entering page
  drilldownFilter = ''
  
  container.innerHTML = `
    <div class="page page-drilldown">
      <div class="drilldown-header">
        <div class="drilldown-controls">
          <select id="drilldownListSelect" class="form-select">
            ${viewOptions}
          </select>
          <button class="btn btn-sm" id="btnManageDrilldownLists">Manage Lists</button>
        </div>
        <div class="drilldown-search">
          <input type="text" id="drilldownSearch" placeholder="Filter..." value="${escapeAttr(drilldownFilter)}" />
        </div>
      </div>
      <div class="drilldown-table-wrap">
        <table class="drilldown-table" id="drilldownTable">
          <thead>
            <tr>
              <th data-col="host" class="sortable ${drilldownSort.col === 'host' ? 'sorted ' + drilldownSort.dir : ''}">Host</th>
              <th data-col="radio_name" class="sortable ${drilldownSort.col === 'radio_name' ? 'sorted ' + drilldownSort.dir : ''}">Radio Name</th>
              <th data-col="radio_type" class="sortable ${drilldownSort.col === 'radio_type' ? 'sorted ' + drilldownSort.dir : ''}">Radio Type</th>
              <th data-col="ssid" class="sortable ${drilldownSort.col === 'ssid' ? 'sorted ' + drilldownSort.dir : ''}" title="Ubiquiti SSID · Cambium color code · Tarana network ID">SSID / Color code</th>
              <th data-col="user_count" class="sortable ${drilldownSort.col === 'user_count' ? 'sorted ' + drilldownSort.dir : ''}">Users</th>
              <th data-col="ch_width" class="sortable ${drilldownSort.col === 'ch_width' ? 'sorted ' + drilldownSort.dir : ''}">Width MHz</th>
              <th data-col="mode" class="sortable ${drilldownSort.col === 'mode' ? 'sorted ' + drilldownSort.dir : ''}">Mode</th>
              <th data-col="frame" class="sortable ${drilldownSort.col === 'frame' ? 'sorted ' + drilldownSort.dir : ''}">Frame</th>
              <th data-col="sync" class="sortable ${drilldownSort.col === 'sync' ? 'sorted ' + drilldownSort.dir : ''}">Sync</th>
              <th data-col="features" class="sortable ${drilldownSort.col === 'features' ? 'sorted ' + drilldownSort.dir : ''}">Features</th>
              <th data-col="freq" class="sortable ${drilldownSort.col === 'freq' ? 'sorted ' + drilldownSort.dir : ''}">Freq</th>
              <th data-col="freq2" class="sortable ${drilldownSort.col === 'freq2' ? 'sorted ' + drilldownSort.dir : ''}">More MHz / width</th>
              <th data-col="firmware" class="sortable ${drilldownSort.col === 'firmware' ? 'sorted ' + drilldownSort.dir : ''}">Firmware</th>
            </tr>
          </thead>
          <tbody id="drilldownBody"></tbody>
        </table>
      </div>
      <div class="drilldown-footer" id="drilldownFooter"></div>
    </div>
  `
  
  // Wire up local filter - independent from main search
  const localSearchInput = document.getElementById('drilldownSearch')
  localSearchInput?.addEventListener('input', (e) => {
    drilldownFilter = e.target.value
    renderDrilldownBody()
  })
  
  // Wire up sorting (click cycles: asc -> desc -> none)
  document.querySelectorAll('#drilldownTable th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.col
      if (drilldownSort.col === col) {
        if (drilldownSort.dir === 'asc') {
          drilldownSort.dir = 'desc'
        } else if (drilldownSort.dir === 'desc') {
          // Clear sort completely
          drilldownSort.col = null
          drilldownSort.dir = null
        } else {
          // Was null, start fresh
          drilldownSort.dir = 'asc'
        }
      } else {
        drilldownSort.col = col
        drilldownSort.dir = 'asc'
      }
      // Update header classes
      document.querySelectorAll('#drilldownTable th.sortable').forEach(h => {
        h.classList.remove('sorted', 'asc', 'desc')
        if (drilldownSort.col && h.dataset.col === drilldownSort.col) {
          h.classList.add('sorted', drilldownSort.dir)
        }
      })
      renderDrilldownBody()
    })
  })
  
  const selector = document.getElementById('drilldownListSelect')
  selector.value = store.selectedDrilldownList
  loadDrilldownLists()
  
  // List selector change
  document.getElementById('drilldownListSelect')?.addEventListener('change', (e) => {
    selectDrilldown(e.target.value)
  })
  
  // Manage lists button
  document.getElementById('btnManageDrilldownLists')?.addEventListener('click', showDrilldownListsModal)
  
  renderDrilldownBody()
}

async function loadDrilldownLists() {
  try {
    const lists = await api.listDrilldownLists()
    store.drilldownLists = lists || []
    
    // Update dropdown
    const select = document.getElementById('drilldownListSelect')
    if (select) {
      const current = store.selectedDrilldownList
      select.innerHTML = viewOptions
      for (const list of store.drilldownLists) {
        select.add(new Option(`${list.name} (${list.host_count} hosts)`,list.id))
      }
      select.value = current
      if (!select.value) select.value = 'default'
      selectDrilldown(select.value)
    }
  } catch (e) {
    console.error('Failed to load drilldown lists:', e)
  }
}

function showDrilldownListsModal() {
  let modal = document.getElementById('drilldownListsModal')
  if (!modal) {
    modal = document.createElement('div')
    modal.id = 'drilldownListsModal'
    modal.className = 'modal hidden'
    document.body.appendChild(modal)
  }

  store.editingDrilldownListId = null
  modal.innerHTML = `
    <div class="modal-content modal-large drilldown-manager-shell">
      <div class="modal-header">
        <div class="modal-heading">
          <span class="modal-eyebrow">Focused monitoring</span>
          <h3>Manage drilldown lists</h3>
          <p class="modal-subtitle">Create compact polling views for radios or infrastructure that need closer operational attention.</p>
        </div>
        <button type="button" class="modal-close" data-wc-action="close-modal" data-modal-id="drilldownListsModal" aria-label="Close drilldown list manager">&times;</button>
      </div>
      <div class="modal-body">
        <section class="modal-section drilldown-lists-section">
          <div class="modal-section-title">
            <span>Polling lists</span>
            <span class="modal-section-badge">Minimum interval 30 seconds</span>
          </div>
          <p class="modal-section-copy">Built-in views use existing AP and telemetry feeds. Custom lists can include any directly reachable host.</p>
          <div id="drilldownListsContainer" class="modal-table-wrap" aria-live="polite">
            <div class="modal-empty modal-empty-compact">Loading lists…</div>
          </div>
          <div class="modal-inline-form drilldown-create-row">
            <div class="form-group drilldown-name-field">
              <label for="newListName">New list name</label>
              <input type="text" id="newListName" placeholder="Backhaul watch" class="form-input" autocomplete="off" />
            </div>
            <div class="form-group drilldown-interval-field">
              <label for="newListInterval">Poll interval</label>
              <div class="input-with-suffix">
                <input type="number" id="newListInterval" value="30" min="30" step="5" class="form-input" inputmode="numeric" />
                <span>sec</span>
              </div>
            </div>
            <button type="button" class="btn btn-primary modal-inline-action" data-wc-action="create-drilldown-list">Create list</button>
          </div>
        </section>

        <section id="drilldownHostsSection" class="modal-section hidden">
          <div class="modal-section-title">
            <span>Hosts in <strong id="currentListName"></strong></span>
            <span class="modal-section-badge">Custom membership</span>
          </div>
          <p class="modal-section-copy">Add an IP address or resolvable host that WaveControl can poll from the server.</p>
          <div id="drilldownHostsContainer" class="modal-table-wrap" aria-live="polite"></div>
          <div class="modal-inline-form drilldown-host-row">
            <div class="form-group">
              <label for="newHostIP">Host address</label>
              <input type="text" id="newHostIP" placeholder="192.0.2.10" class="form-input" autocomplete="off" />
            </div>
            <button type="button" class="btn btn-primary modal-inline-action" data-wc-action="add-drilldown-host">Add host</button>
          </div>
        </section>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-note">List changes take effect on the next polling interval.</span>
        <button type="button" class="btn btn-secondary" data-wc-action="close-modal" data-modal-id="drilldownListsModal">Done</button>
      </div>
    </div>
  `

  openModalElement(modal)
  renderDrilldownListsInModal()
}

window.closeDrilldownListsModal = function() {
  closeModalElement('drilldownListsModal')
}

async function renderDrilldownListsInModal() {
  const container = document.getElementById('drilldownListsContainer')
  if (!container) return
  
  try {
    const lists = await api.listDrilldownLists()
    store.drilldownLists = lists || []
    
    // Count APs
    const apCount = drilldownDevices(store,'default').length
    
    container.innerHTML = `
      <table class="table-compact">
        <thead>
          <tr><th>Name</th><th>Hosts</th><th>Interval</th><th>Enabled</th><th>Actions</th></tr>
        </thead>
        <tbody>
          <tr class="row-default">
            <td><strong>All APs</strong></td>
            <td>${apCount}</td>
            <td>30s</td>
            <td><input type="checkbox" checked disabled /></td>
            <td><span class="text-muted">Default</span></td>
          </tr>
          ${lists.map(l => `
            <tr>
              <td>${escapeHTML(l.name)}</td>
              <td>${l.host_count}</td>
              <td>${l.poll_interval}s</td>
              <td>
                <input type="checkbox" ${l.enabled ? 'checked' : ''}
                       data-wc-change="toggle-drilldown-list" data-list-id="${l.id}" />
              </td>
              <td>
                <button class="btn btn-xs" data-wc-action="edit-drilldown-list" data-list-id="${l.id}" data-list-name="${escapeAttr(l.name)}">Edit</button>
                <button class="btn btn-xs btn-danger" data-wc-action="delete-drilldown-list" data-list-id="${l.id}">Delete</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `
  } catch (e) {
    container.innerHTML = `<p class="text-error">Error: ${escapeHTML(e.message)}</p>`
  }
}

window.toggleDrilldownList = async function(id, enabled) {
  try {
    await api.updateDrilldownList(id, { enabled })
    loadDrilldownLists()
  } catch (e) {
    showToast('Failed to update list: ' + e.message, 'error')
    renderDrilldownListsInModal()
  }
}

window.createDrilldownList = async function() {
  const nameInput = document.getElementById('newListName')
  const intervalInput = document.getElementById('newListInterval')
  const name = nameInput?.value?.trim()
  let interval = parseInt(intervalInput?.value) || 30
  
  if (!name) {
    showToast('Enter a list name', 'error')
    return
  }
  
  // Enforce minimum 30 second interval
  if (interval < 30) interval = 30
  
  try {
    await api.createDrilldownList(name, '', interval)
    nameInput.value = ''
    intervalInput.value = '30'
    showToast('List created', 'success')
    renderDrilldownListsInModal()
    loadDrilldownLists()
  } catch (e) {
    showToast('Failed to create list: ' + e.message, 'error')
  }
}

window.deleteDrilldownList = async function(id) {
  const confirmed = await showConfirmDialog(
    'The custom drilldown list and its host membership will be removed. Device inventory is not affected.',
    {
      title: 'Delete drilldown list?',
      eyebrow: 'Monitoring list',
      confirmText: 'Delete list',
      tone: 'danger',
      calloutTitle: 'This custom polling view will be removed.'
    }
  )
  if (!confirmed) return
  
  try {
    await api.deleteDrilldownList(id)
    showToast('List deleted', 'success')
    renderDrilldownListsInModal()
    loadDrilldownLists()
  } catch (e) {
    showToast('Failed to delete list: ' + e.message, 'error')
  }
}

window.editDrilldownList = async function(listId, listName) {
  store.editingDrilldownListId = listId
  
  const section = document.getElementById('drilldownHostsSection')
  const nameSpan = document.getElementById('currentListName')
  const container = document.getElementById('drilldownHostsContainer')
  
  if (section) section.classList.remove('hidden')
  if (nameSpan) nameSpan.textContent = listName
  if (container) container.innerHTML = 'Loading...'
  
  try {
    const hosts = await api.getDrilldownHosts(listId)
    
    if (hosts.length === 0) {
      container.innerHTML = '<p class="text-muted">No hosts in this list.</p>'
      return
    }
    
    container.innerHTML = `
      <table class="table-compact">
        <thead>
          <tr><th>Host</th><th>Device</th><th>Last Poll</th><th>Actions</th></tr>
        </thead>
        <tbody>
          ${hosts.map(h => `
            <tr>
              <td>${escapeHTML(h.host)}</td>
              <td>${escapeHTML(h.hostname || h.model || '-')}</td>
              <td>${h.last_poll ? new Date(h.last_poll).toLocaleString() : '-'}</td>
              <td>
                <button class="btn btn-xs btn-danger" data-wc-action="remove-drilldown-host" data-list-id="${listId}" data-host-id="${h.id}">Remove</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `
  } catch (e) {
    container.innerHTML = `<p class="text-error">Error: ${escapeHTML(e.message)}</p>`
  }
}

window.addDrilldownHost = async function() {
  const listId = store.editingDrilldownListId
  const hostInput = document.getElementById('newHostIP')
  const host = hostInput?.value?.trim()
  
  if (!listId || !host) {
    showToast('Enter a host IP address', 'error')
    return
  }
  
  try {
    await api.addDrilldownHost(listId, host)
    hostInput.value = ''
    showToast('Host added', 'success')
    // Refresh the hosts list
    const listName = document.getElementById('currentListName')?.textContent || ''
    editDrilldownList(listId, listName)
    loadDrilldownLists()
  } catch (e) {
    showToast('Failed to add host: ' + e.message, 'error')
  }
}

window.removeDrilldownHost = async function(listId, hostId) {
  try {
    await api.removeDrilldownHost(listId, hostId)
    showToast('Host removed', 'success')
    const listName = document.getElementById('currentListName')?.textContent || ''
    editDrilldownList(listId, listName)
    loadDrilldownLists()
  } catch (e) {
    showToast('Failed to remove host: ' + e.message, 'error')
  }
}

function getDrilldownData(device) {
  // Extract data from device for drilldown table
  const radio5 = device.radio_5ghz || {}
  const radio60 = device.radio_60ghz || {}
  const radioLtu = device.radio_ltu || {}
  const radio6 = device.radio_6ghz || {}
  const config = device.config || {}
  
  // Mode from config or construct from role
  let mode = ''
  let netMode = ''
  if (config.mode) {
    mode = config.mode
    netMode = config.net_mode || ''
  } else {
    const isAP = !device.parent_id
    mode = device.role || (isAP ? 'ap' : 'sta')
    // Heuristic for net mode
    const peerCount = device.peer_count || 0
    if (isAP && peerCount <= 1 && (device.product?.includes('LR') || device.product?.includes('Long'))) {
      netMode = 'ptp'
    } else {
      netMode = 'ptmp'
    }
  }
  
  // Frame mode (fixed/flex with params)
  let frame = ''
  if (config.frame_mode) {
    frame = config.frame_mode
    if (config.frame_mode === 'fixed' && config.frame_len && config.dl_ratio) {
      frame = `${config.frame_len}/${config.dl_ratio}`
    }
  } else if (radioLtu.frame_length && radioLtu.dl_ratio) {
    frame = `${radioLtu.frame_length}/${radioLtu.dl_ratio}`
  }
  
  // GPS sync
  let sync = false
  if (config.gps_sync !== undefined) {
    sync = config.gps_sync
  } else {
    // Check live radio stats (gpsSyncState == 2 means synced)
    const gpsSyncState = radio60.gps_sync_state || radioLtu.gps_sync_state || radio5.gps_sync_state || radio6.gps_sync_state
    sync = gpsSyncState === 2
  }
  
  // Other features (waveai, auto freq, 11n)
  const features = []
  if (config.wave_ai) features.push('waveai')
  if (config.auto_freq_60) features.push('auto60')
  if (config.auto_freq_6) features.push('auto6')
  if (config.auto_freq_5) features.push('auto5')
  if (config.compat_11n) features.push('11n')
  
  // Radio type - use model directly (e.g. "Wave AP", "LTU-Rocket", "Rocket 5AC")
  const radioType = device.model || device.product || ''
  
  // SSID - prefer config.ssid (Wave), then device.ssid (DB/AirMAX)
  const ssid = config.ssid || device.ssid || ''
  
  return {
    host: device.ip_address || '',
    radio_name: device.hostname || '',
    radio_type: radioType,
    ssid: ssid,
    user_count: device.peer_count || 0,
    ...channelColumns(device),
    mode: mode + (netMode ? '-' + netMode : ''),
    frame: frame,
    sync: sync,
    features: features,
    firmware: device.firmware_version || device.firmware || ''
  }
}

function renderDrilldownBody() {
  const tbody = document.getElementById('drilldownBody')
  const footer = document.getElementById('drilldownFooter')
  if (!tbody) return
  
  const devices = drilldownDevices(store,store.selectedDrilldownList,drilldownHosts)
  const active = new Map()
  for (const sm of store.pmp.devices) {
    if (sm.parent_id && sm.status==='online') active.set(sm.parent_id,(active.get(sm.parent_id)||0)+1)
  }
  let rows = devices.map(device=>({device,data:device.id<0
    ? externalData(device,active.get(device.id)||0) : getDrilldownData(device)}))

  // Filter
  if (drilldownFilter) {
    const f = drilldownFilter.toLowerCase()
    rows = rows.filter(r => {
      // Search across all fields including features array and pill text
      const d = r.data
      const syncText = d.sync ? 'sync' : ''
      const frameText = d.frame?.includes('/') ? 'fixed ' + d.frame : d.frame
      const searchStr = [d.host, d.radio_name, d.radio_type, d.ssid, d.mode, frameText,
                        d.freq, d.freq2, d.ch_width,d.firmware, syncText, ...d.features].join(' ').toLowerCase()
      return searchStr.includes(f)
    })
  }
  
  // Sort (only if a column is selected)
  if (drilldownSort.col) {
    const col = drilldownSort.col
    const dir = drilldownSort.dir === 'asc' ? 1 : -1
    rows.sort((a, b) => {
      let va = a.data[col]
      let vb = b.data[col]
      
      if (col === 'ssid') return drilldownNames.compare(va, vb) * dir

      // Boolean columns
      if (col === 'sync') {
        return (Number(Boolean(va)) - Number(Boolean(vb))) * dir
      }
      
      // Array columns (features)
      if (col === 'features') {
        va = va.length
        vb = vb.length
        return (va - vb) * dir
      }
      
      // Numeric columns
      if (['user_count', 'ch_width', 'freq'].includes(col)) {
        if (va == null || va === '') return vb == null || vb === '' ? 0 : 1
        if (vb == null || vb === '') return -1
        va = parseFloat(va) || 0
        vb = parseFloat(vb) || 0
        return (va - vb) * dir
      }
      
      // String columns
      va = String(va || '').toLowerCase()
      vb = String(vb || '').toLowerCase()
    return va.localeCompare(vb) * dir
    })
  }
  
  // Helper to render a pill badge with data-text for filtering
  const pill = (text, color) => text ? `<span class="pill pill-${color}" data-text="${escapeAttr(text)}">${escapeHTML(text.toLowerCase())}</span>` : ''
  
  // Render
  tbody.innerHTML = rows.map(r => {
    const d = r.data
    
    // Mode pill (ap-ptmp, ap-ptp, sta-ptmp, sta-ptp)
    let modePill = ''
    if (d.mode) {
      const m = d.mode.toLowerCase()
      if (m === 'ap-ptmp') modePill = pill(d.mode, 'cyan')
      else if (m === 'ap-ptp') modePill = pill(d.mode, 'teal')
      else if (m === 'sta-ptmp') modePill = pill(d.mode, 'yellow')
      else if (m === 'sta-ptp') modePill = pill(d.mode, 'amber')
      else modePill = pill(d.mode, 'gray')
    }
    
    // Frame pill (fixed/flex with params) - different colors for variations
    let framePill = ''
    if (d.frame) {
      if (d.frame.includes('/')) {
        // Parse ratio to pick color shade
        const parts = d.frame.split('/')
        const ratio = parseInt(parts[1]) || 50
        let color = 'blue'
        if (ratio >= 75) color = 'indigo'
        else if (ratio >= 60) color = 'blue'
        else if (ratio <= 40) color = 'sky'
        framePill = pill('FIXED ' + d.frame, color)
      } else if (d.frame === 'fixed') {
        framePill = pill('FIXED', 'blue')
      } else if (d.frame === 'flex') {
        framePill = pill('FLEX', 'purple')
      }
    }
    
    // Sync pill
    const syncPill = d.sync ? pill('SYNC', 'green') : ''
    
    // Feature pills
    const featurePills = d.features.map(f => {
      if (f === 'waveai') return pill('WAVEAI', 'cyan')
      if (f === 'auto60') return pill('AUTO60', 'orange')
      if (f === 'auto6') return pill('AUTO6', 'orange')
      if (f === 'auto5') return pill('AUTO5', 'orange')
      if (f === '11n') return pill('11N', 'gray')
      return pill(f, 'gray')
    }).join(' ')
    
    return `
      <tr data-id="${r.device.id}" class="${store.selectedDevice === r.device.id ? 'selected' : ''}">
        <td>${escapeHTML(d.host)}</td>
        <td><span class="status-dot ${escapeAttr(store.getStatus(r.device))}"></span> ${escapeHTML(d.radio_name)}</td>
        <td>${escapeHTML(d.radio_type)}</td>
        <td>${escapeHTML(d.ssid)}</td>
        <td>${escapeHTML(d.user_count ?? '—')}</td>
        <td>${escapeHTML(d.ch_width ?? '—')}</td>
        <td>${modePill}</td>
        <td>${framePill}</td>
        <td>${syncPill}</td>
        <td>${featurePills}</td>
        <td>${escapeHTML(d.freq ?? '—')}</td>
        <td>${escapeHTML(d.freq2)}</td>
        <td class="col-firmware">${escapeHTML(d.firmware)}</td>
      </tr>
    `
  }).join('')
  
  // Footer with count
  const total = devices.length
  footer.textContent = drilldownFilter 
    ? `Showing ${rows.length} of ${total} entries (filtered)`
    : `Showing ${rows.length} entries`
  
  // Click to select device and show detail panel
  tbody.querySelectorAll('tr').forEach(tr => {
    tr.addEventListener('click', () => {
      const id = parseInt(tr.dataset.id)
      store.set({ selectedDevice: id })
      tbody.querySelectorAll('tr').forEach(r => r.classList.toggle('selected',r === tr))
    })
  })
}

const REPORT_TYPE_META = Object.freeze({
  health: {
    title: 'Network Health',
    shortTitle: 'Health',
    description: 'Availability, signal quality, CPU usage, reboots and unstable links.',
    caption: 'Operational snapshot',
    tone: 'health'
  },
  inventory: {
    title: 'Device Inventory',
    shortTitle: 'Inventory',
    description: 'Devices, models, firmware versions, sites and parent APs.',
    caption: 'Asset snapshot',
    tone: 'inventory'
  },
  performance: {
    title: 'Performance Summary',
    shortTitle: 'Performance',
    description: 'Throughput, signal distribution and links with limited capacity.',
    caption: 'Performance snapshot',
    tone: 'performance'
  },
  chain: {
    title: 'Chain Imbalance',
    shortTitle: 'Chain imbalance',
    description: 'Radios with a difference between chains above the configured threshold.',
    caption: 'RF diagnostic',
    tone: 'chain'
  },
  rx_mismatch: {
    title: 'RX Level Mismatch',
    shortTitle: 'RX mismatch',
    description: 'Links with a large difference between the AP and station receive levels.',
    caption: 'Link diagnostic',
    tone: 'rx'
  }
})

const reportPageState = {
  reports: [],
  selectedType: 'health',
  search: '',
  typeFilter: 'all',
  compareMode: false,
  selectedIds: new Set(),
  loading: false,
  activeReport: null
}

function reportMeta(type) {
  return REPORT_TYPE_META[type] || {
    title: formatMetricName(type || 'report'),
    shortTitle: formatMetricName(type || 'report'),
    description: 'Saved waveControl report snapshot.',
    caption: 'Report snapshot',
    tone: 'default'
  }
}

function reportIcon(type, className = '') {
  const paths = {
    health: '<path d="M3 12h4l2.4-5.2 4.2 10.4L16 12h5"/><path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z"/>',
    inventory: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><rect x="3" y="15" width="18" height="5" rx="1.5"/><path d="M7 8h.01M7 19h.01M11 8h7M11 19h7"/>',
    performance: '<path d="M4 19h16"/><path d="m5 15 4-4 3 2 6-7"/><path d="M15 6h3v3"/>',
    chain: '<path d="M4 7h7M13 7h7M8 4v6M16 4v6"/><path d="M4 17h4M10 17h10M6 14v6M14 14v6"/>',
    rx_mismatch: '<path d="M4 18V9M9 18V5M15 18v-7M20 18V3"/><path d="M3 21h18"/>',
    compare: '<path d="M8 3 4 7l4 4"/><path d="M4 7h10a4 4 0 0 1 4 4v1"/><path d="m16 21 4-4-4-4"/><path d="M20 17H10a4 4 0 0 1-4-4v-1"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    print: '<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="7"/>',
    trash: '<path d="M3 6h18M8 6V3h8v3M19 6l-1 15H6L5 6M10 11v5M14 11v5"/>',
    view: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>'
  }
  return `<svg class="report-icon ${escapeAttr(className)}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths[type] || paths.inventory}</svg>`
}

function reportSafeNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function reportInteger(value) {
  return Math.round(reportSafeNumber(value)).toLocaleString()
}

function reportPercent(value, digits = 1) {
  return `${reportSafeNumber(value).toFixed(digits)}%`
}

const reportDateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
})

function reportDate(value) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? reportDateFormat.format(date) : 'Unknown time'
}

function reportRelativeTime(value) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const seconds = Math.round((date.getTime() - Date.now()) / 1000)
  const absolute = Math.abs(seconds)
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (absolute < 60) return formatter.format(seconds, 'second')
  if (absolute < 3600) return formatter.format(Math.round(seconds / 60), 'minute')
  if (absolute < 86400) return formatter.format(Math.round(seconds / 3600), 'hour')
  if (absolute < 604800) return formatter.format(Math.round(seconds / 86400), 'day')
  return formatter.format(Math.round(seconds / 604800), 'week')
}

function reportLastSeen(value) {
  return reportTimestamp(value) ? reportDate(value) : 'Unknown'
}

function reportTypeBadge(type) {
  const meta = reportMeta(type)
  return `<span class="report-type-badge report-type-badge-${escapeAttr(meta.tone)}">${reportIcon(type)}<span>${escapeHTML(meta.shortTitle)}</span></span>`
}

function reportStatusPill(status) {
  const normalized = ['online', 'offline'].includes(String(status).toLowerCase()) ? String(status).toLowerCase() : 'unknown'
  return `<span class="report-status-pill report-status-${normalized}"><span class="report-status-dot"></span>${escapeHTML(formatMetricName(normalized))}</span>`
}

function reportQualityPill(quality, signal = null, band = '', source = '') {
  const normalized = ['good', 'fair', 'poor'].includes(quality) ? quality : 'no_signal'
  const label = normalized === 'no_signal' ? 'No signal' : formatMetricName(normalized)
  const value = reportSafeNumber(signal, 0)
  const receiver = source === 'sta_rx' ? 'STA RX' : source === 'ap_rx' ? 'AP RX' : ''
  const detail = [receiver, value < 0 ? `${value} dBm` : '', band].filter(Boolean).join(' · ')
  return `<span class="report-quality-pill report-quality-${normalized}" title="${escapeAttr(detail)}"><span class="report-status-dot"></span>${escapeHTML(label)}${value < 0 ? `<span class="report-signal-reading">${value} dBm</span>` : ''}</span>${receiver ? `<small class="report-row-subtitle">${receiver}</small>` : ''}`
}

function reportEmptyState(title, message, iconType = 'inventory') {
  return `
    <div class="report-empty-state">
      <div class="report-empty-icon">${reportIcon(iconType)}</div>
      <h4>${escapeHTML(title)}</h4>
      <p>${escapeHTML(message)}</p>
    </div>
  `
}

function reportTableWrap(table, className = '') {
  return `<div class="report-table-wrap ${escapeAttr(className)}">${table}</div>`
}

function reportSection(title, description, body, className = '') {
  return `
    <section class="report-section-card ${escapeAttr(className)}">
      <div class="report-section-heading">
        <div>
          <h4>${escapeHTML(title)}</h4>
          ${description ? `<p>${escapeHTML(description)}</p>` : ''}
        </div>
      </div>
      <div class="report-section-body">${body}</div>
    </section>
  `
}

function reportMetricCard(label, value, detail = '', tone = '', footer = '') {
  return `
    <article class="report-metric-card ${tone ? `report-metric-${escapeAttr(tone)}` : ''}">
      <span class="report-metric-label">${escapeHTML(label)}</span>
      <strong class="report-metric-value">${escapeHTML(String(value))}</strong>
      ${detail ? `<span class="report-metric-detail">${escapeHTML(detail)}</span>` : ''}
      ${footer ? `<div class="report-metric-footer">${footer}</div>` : ''}
    </article>
  `
}

function reportMetaStrip(data, items = []) {
  const coverage = data.coverage || {}
  const generated = data.generated_at ? reportDate(data.generated_at) : 'Unknown time'
  const version = reportSafeNumber(data.report_version, 1)
  const standardItems = [
    ['Scope', data.scope === 'all' || !data.scope ? 'All inventory devices' : String(data.scope)],
    ['Generated', generated],
    ['Snapshot', `Schema v${version}`]
  ]
  if (coverage.inventory_devices !== undefined) {
    standardItems.splice(2, 0, ['Metric coverage', `${reportInteger(coverage.metrics_devices)}/${reportInteger(coverage.inventory_devices)} · ${reportPercent(coverage.coverage_pct)}`])
  }
  return `
    <div class="report-meta-strip">
      ${[...standardItems, ...items].map(([label, value]) => `
        <div class="report-meta-item"><span>${escapeHTML(label)}</span><strong>${escapeHTML(String(value))}</strong></div>
      `).join('')}
    </div>
  `
}

function reportDistribution(data, labelFormatter = formatMetricName, limit = 12) {
  const entries = Object.entries(data || {})
    .map(([key, value]) => [key, reportSafeNumber(value)])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
  if (entries.length === 0) return reportEmptyState('No distribution data', 'This snapshot did not include values for this distribution.')
  const max = Math.max(...entries.map(entry => entry[1]), 1)
  return `
    <div class="report-distribution-list">
      ${entries.map(([key, value]) => {
        const percent = Math.max(2, value / max * 100)
        return `
          <div class="report-distribution-row">
            <div class="report-distribution-label"><span title="${escapeAttr(key)}">${escapeHTML(labelFormatter(key))}</span><strong>${reportInteger(value)}</strong></div>
            <div class="report-distribution-track"><span style="--report-bar-size:${percent.toFixed(2)}%"></span></div>
          </div>
        `
      }).join('')}
    </div>
  `
}

function reportSignalDistribution(values) {
  const good = reportSafeNumber(values?.good)
  const fair = reportSafeNumber(values?.fair)
  const poor = reportSafeNumber(values?.poor)
  const noSignal = reportSafeNumber(values?.no_signal)
  const total = good + fair + poor + noSignal
  if (total === 0) return reportEmptyState('No signal samples', 'No subscriber signal samples were available in this snapshot.', 'performance')
  const segments = [
    ['good', good, 'Good'], ['fair', fair, 'Fair'], ['poor', poor, 'Poor'], ['no-signal', noSignal, 'No signal']
  ]
  return `
    <div class="report-signal-summary">
      <div class="report-signal-stacked" role="img" aria-label="Signal quality distribution">
        ${segments.filter(([, count]) => count > 0).map(([tone, count, label]) => `<span class="signal-${tone}" style="--report-segment-size:${(count / total * 100).toFixed(2)}%" title="${escapeAttr(`${label}: ${count}`)}"></span>`).join('')}
      </div>
      <div class="report-signal-legend">
        ${segments.map(([tone, count, label]) => `<span><i class="signal-${tone}"></i>${escapeHTML(label)} <strong>${reportInteger(count)}</strong></span>`).join('')}
      </div>
    </div>
  `
}

function reportRateCell(row, key) {
  const missing = row[key] == null || row.rate_samples === 0 || row.rate_type === ''
  return missing ? '<td data-sort-value="">—</td>'
    : `<td data-sort-value="${reportSafeNumber(row[key])}">${escapeHTML(reportRate(row[key]))}</td>`
}

function reportSiteSummaryTable(rows, options = {}) {
  const sites = Array.isArray(rows) ? rows : []
  if (sites.length === 0) return reportEmptyState('No site summary', 'No site assignments were present in this snapshot.')
  const includeMetrics = options.metrics !== false
  const includeRF = options.rf === true
  const includeRates = options.rates === true
  const table = `
    <table class="report-table report-sortable">
      <thead><tr>
        <th data-sort-type="text">Site</th>
        <th data-sort-type="text">Region</th>
        <th data-sort-type="number">Total</th>
        <th data-sort-type="number">APs</th>
        <th data-sort-type="number">STAs</th>
        <th data-sort-type="number">Online</th>
        <th data-sort-type="number">Offline</th>
        <th data-sort-type="number">Unknown</th>
        ${includeMetrics ? '<th data-sort-type="number">Coverage</th>' : ''}
        ${includeRF ? '<th data-sort-type="number">Poor signal</th><th data-sort-type="number">High CPU</th>' : ''}
        ${includeRates ? '<th data-sort-type="number">TX</th><th data-sort-type="number">RX</th>' : ''}
      </tr></thead>
      <tbody>${sites.map(site => `
        <tr>
          <td><strong>${escapeHTML(site.site || 'Unassigned')}</strong></td>
          <td>${escapeHTML(site.region || '—')}</td>
          <td data-sort-value="${reportSafeNumber(site.total)}">${reportInteger(site.total)}</td>
          <td data-sort-value="${reportSafeNumber(site.ap_count)}">${reportInteger(site.ap_count)}</td>
          <td data-sort-value="${reportSafeNumber(site.sta_count)}">${reportInteger(site.sta_count)}</td>
          <td data-sort-value="${site.online == null ? '' : reportSafeNumber(site.online)}"><span class="report-count-good">${site.online == null ? '—' : reportInteger(site.online)}</span></td>
          <td data-sort-value="${site.offline == null ? '' : reportSafeNumber(site.offline)}"><span class="${reportSafeNumber(site.offline) > 0 ? 'report-count-bad' : ''}">${site.offline == null ? '—' : reportInteger(site.offline)}</span></td>
          <td data-sort-value="${site.unknown == null ? '' : reportSafeNumber(site.unknown)}">${site.unknown == null ? '—' : reportInteger(site.unknown)}</td>
          ${includeMetrics ? `<td data-sort-value="${reportSafeNumber(site.coverage_pct)}"><span class="report-inline-meter"><i style="--report-meter:${Math.min(100, reportSafeNumber(site.coverage_pct)).toFixed(1)}%"></i><strong>${reportPercent(site.coverage_pct)}</strong></span></td>` : ''}
          ${includeRF ? `<td data-sort-value="${reportSafeNumber(site.poor_signal)}">${reportInteger(site.poor_signal)}</td><td data-sort-value="${reportSafeNumber(site.high_cpu)}">${reportInteger(site.high_cpu)}</td>` : ''}
          ${includeRates ? `${reportRateCell(site, 'tx_rate')}${reportRateCell(site, 'rx_rate')}` : ''}
        </tr>
      `).join('')}</tbody>
    </table>
  `
  return reportTableWrap(table)
}

function renderTaranaReport() {
  const target = document.getElementById('taranaReport')
  if (!target) return
  target.innerHTML = taranaSummary(store.telemetry) + taranaTable(store.telemetry.devices, '', false)
}

function renderReportsPage(container) {
  reportPageState.compareMode = false
  reportPageState.selectedIds.clear()
  const canEdit = canEditFleet()
  container.innerHTML = `
    <div class="page page-reports admin-page">
      <div class="admin-toolbar">
        <h3>Reports</h3>
        <nav class="section-menu" aria-label="Report sections">
          <button type="button" data-admin-view="history">Saved reports</button>
          ${store.telemetry.enabled ? '<button type="button" data-admin-view="tarana">Tarana live</button>' : ''}
          <button type="button" data-admin-view="compare" id="btnToggleCompare">Compare</button>
          ${canEdit ? '<button type="button" data-admin-view="create">New report</button>' : ''}
        </nav>
        <button type="button" class="btn btn-primary hidden" data-admin-panel="compare" id="btnCompareSelected" disabled>Compare selected</button>
      </div>
      ${store.telemetry.enabled ? `<section class="admin-content hidden" data-admin-panel="tarana">
        <div class="admin-subhead"><h4>Tarana fleet</h4><button type="button" class="btn btn-secondary" id="taranaExport">Download JSON</button></div>
        <div id="taranaReport"></div>
      </section>` : ''}
      <section class="admin-content" data-admin-panel="history compare">
        <div class="admin-subhead">
          <h4>Report history <small id="reportHistoryCount" role="status">Loading…</small></h4>
          <div class="admin-actions">
            <input type="search" id="reportSearch" aria-label="Search reports" placeholder="Search type, creator, date or ID" value="${escapeAttr(reportPageState.search)}" autocomplete="off">
            <select id="reportTypeFilter" aria-label="Report type">
              <option value="all">All report types</option>
              ${Object.entries(REPORT_TYPE_META).map(([type, meta]) => selectOption(type, meta.title, reportPageState.typeFilter)).join('')}
            </select>
            <button type="button" class="btn btn-secondary" id="btnRefreshReports">Refresh</button>
          </div>
        </div>
        <div id="reportsList" class="reports-list" aria-live="polite"></div>
      </section>
      ${canEdit ? `
        <section class="admin-content hidden" data-admin-panel="create">
          <div class="admin-subhead">
            <h4>New report</h4>
            <button type="button" class="btn btn-primary report-generate-button" id="btnGenerateReport">
              <span class="report-button-icon"></span><span class="report-generate-label">Generate report</span>
            </button>
          </div>
          <div class="report-type-grid" role="group" aria-label="Choose a report type">
            ${Object.entries(REPORT_TYPE_META).map(([type, meta]) => `
              <button type="button" class="report-type-card" data-report-type="${type}">
                <span class="report-type-icon report-type-icon-${meta.tone}">${reportIcon(type)}</span>
                <span class="report-type-copy"><strong>${escapeHTML(meta.title)}</strong>${escapeHTML(meta.description)}</span>
                <span class="report-type-check" aria-hidden="true">✓</span>
              </button>`).join('')}
          </div>
        </section>` : ''}

      <div id="reportViewerModal" class="modal hidden report-viewer-modal" data-modal-backdrop="static">
        <div class="modal-content modal-xwide report-viewer-shell">
          <div class="modal-header report-viewer-header">
            <div class="report-viewer-title-group">
              <span id="reportViewerEyebrow" class="modal-eyebrow">Saved snapshot</span>
              <h3 id="reportViewerTitle">Report</h3>
              <p id="reportViewerSubtitle" class="modal-subtitle"></p>
            </div>
            <div class="report-viewer-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="reportPrintButton">${reportIcon('print')} Print</button>
              <a class="btn btn-secondary btn-sm" id="reportJsonDownload" href="#" download>${reportIcon('download')} JSON</a>
              <a class="btn btn-secondary btn-sm" id="reportCsvDownload" href="#" download>${reportIcon('download')} CSV</a>
              <button type="button" class="modal-close" data-wc-action="close-modal" data-modal-id="reportViewerModal" aria-label="Close report viewer">×</button>
            </div>
          </div>
          <div class="modal-body report-viewer-body" id="reportContent"></div>
        </div>
      </div>

    </div>
  `

  const page = container.querySelector('.page-reports')
  const selectView = setupAdminViews(page, (view, previous) => {
    if (view === 'tarana') renderTaranaReport()
    reportPageState.compareMode = view === 'compare'
    reportPageState.selectedIds.clear()
    if (previous && view !== 'create') renderReportsHistory()
  })
  page.querySelector('#taranaExport')?.addEventListener('click', () =>
    downloadFile(JSON.stringify(store.telemetry, null, 2), 'tarana-fleet.json', 'application/json'))
  updateReportSelectionUI(reportPageState.selectedType)
  setReportGenerationBusy(reportPageState.loading)

  container.querySelectorAll('[data-report-type]').forEach(card => {
    card.addEventListener('click', () => updateReportSelectionUI(card.dataset.reportType))
  })

  container.querySelector('#btnGenerateReport')?.addEventListener('click', () => generateSelectedReport(page, selectView))
  container.querySelector('#reportSearch')?.addEventListener('input', event => {
    reportPageState.search = event.target.value || ''
    renderReportsHistory()
  })
  container.querySelector('#reportTypeFilter')?.addEventListener('change', event => {
    reportPageState.typeFilter = event.target.value || 'all'
    renderReportsHistory()
  })
  container.querySelector('#btnCompareSelected').addEventListener('click', compareSelectedReports)
  container.querySelector('#btnRefreshReports')?.addEventListener('click', () => loadReportsList({ announce: true }))
  container.querySelector('#reportPrintButton')?.addEventListener('click', () => window.print())

  loadReportsList()
}

function updateReportSelectionUI(type) {
  if (!REPORT_TYPE_META[type]) type = 'health'
  reportPageState.selectedType = type
  document.querySelectorAll('[data-report-type]').forEach(card => {
    const selected = card.dataset.reportType === type
    card.classList.toggle('selected', selected)
    card.setAttribute('aria-pressed', String(selected))
  })
  const meta = reportMeta(type)
  const button = document.getElementById('btnGenerateReport')
  if (button && !reportPageState.loading) {
    const icon = button.querySelector('.report-button-icon')
    const label = button.querySelector('.report-generate-label')
    if (icon) icon.innerHTML = reportIcon(type)
    if (label) label.textContent = `Generate ${meta.shortTitle} report`
  }
}

function setReportGenerationBusy(busy) {
  reportPageState.loading = busy
  const button = document.getElementById('btnGenerateReport')
  if (!button) return
  button.disabled = busy || !canEditFleet()
  button.setAttribute('aria-busy', String(busy))
  const icon = button.querySelector('.report-button-icon')
  const label = button.querySelector('.report-generate-label')
  if (busy) {
    if (icon) icon.innerHTML = '<span class="report-loading-ring report-loading-ring-sm"></span>'
    if (label) label.textContent = 'Generating…'
  } else {
    updateReportSelectionUI(reportPageState.selectedType)
  }
}

async function generateSelectedReport(page, selectView) {
  if (!canEditFleet() || reportPageState.loading) return
  const type = reportPageState.selectedType
  const meta = reportMeta(type)
  setReportGenerationBusy(true)
  try {
    const result = await api.generateReport(type)
    showToast(`${meta.title} report saved`, 'success')
    if (!page.isConnected) return
    await loadReportsList()
    if (!page.isConnected || page.dataset.view !== 'create') return
    selectView('history')
    if (result?.report_id) await openReportById(result.report_id)
  } catch (error) {
    showToast(`Report generation failed: ${error.message}`, 'error')
  } finally {
    setReportGenerationBusy(false)
  }
}

let reportRequest = 0
async function loadReportsList(options = {}) {
  const list = document.getElementById('reportsList')
  if (!list) return
  const request = ++reportRequest
  list.innerHTML = '<div class="report-list-loading"><span class="report-loading-ring"></span><span>Loading saved reports…</span></div>'
  try {
    const reports = await api.listReports({ limit: 200 })
    if (!list.isConnected || request !== reportRequest) return
    reportPageState.reports = Array.isArray(reports) ? reports : []
    const validIds = new Set(reportPageState.reports.map(report => Number(report.id)))
    reportPageState.selectedIds = new Set([...reportPageState.selectedIds].filter(id => validIds.has(id)))
    renderReportsHistory()
    if (options.announce) showToast('Report history refreshed', 'success')
  } catch (error) {
    if (!list.isConnected || request !== reportRequest) return
    reportPageState.reports = []
    list.innerHTML = `
      <div class="report-list-error">
        <strong>Could not load report history</strong>
        <span>${escapeHTML(error.message)}</span>
        <button type="button" class="btn btn-secondary btn-sm" id="reportListRetry">Try again</button>
      </div>
    `
    document.getElementById('reportListRetry')?.addEventListener('click', () => loadReportsList())
    const count = document.getElementById('reportHistoryCount')
    if (count) count.textContent = 'Report history unavailable'
  }
}

function filteredReports() {
  const query = reportPageState.search.trim().toLowerCase()
  return reportPageState.reports.filter(report => {
    if (reportPageState.typeFilter !== 'all' && report.type !== reportPageState.typeFilter) return false
    if (!query) return true
    const searchable = [
      report.id,
      report.type,
      report.type_label,
      report.created_by_username,
      report.created_at,
      reportDate(report.created_at)
    ].join(' ').toLowerCase()
    return searchable.includes(query)
  })
}

function renderReportsHistory() {
  const list = document.getElementById('reportsList')
  if (!list) return
  const reports = filteredReports()
  const total = reportPageState.reports.length
  const count = document.getElementById('reportHistoryCount')
  if (count) {
    const filterSuffix = reports.length !== total ? ` · ${reports.length} shown` : ''
    count.textContent = `${total === 200 ? 'Latest ' : ''}${total.toLocaleString()} saved${filterSuffix}`
  }

  const selectedReports = reportPageState.reports.filter(report => reportPageState.selectedIds.has(Number(report.id)))
  const compareReady = selectedReports.length === 2 && selectedReports[0].type === selectedReports[1].type
  const compare = document.getElementById('btnCompareSelected')
  const comparing = compare.getAttribute('aria-busy') === 'true'
  compare.disabled = !compareReady || comparing
  compare.textContent = comparing ? 'Comparing…' : `Compare selected (${selectedReports.length}/2)`
  if (total === 0) {
    list.innerHTML = `<div class="empty-state">No saved reports.${canEditFleet() ? ' Choose New report to create one.' : ''}</div>`
    return
  }
  const sameType = selectedReports[0]?.type
  const comparisonBar = reportPageState.compareMode ? `
    <div class="reports-compare-bar">
      <strong>${compareReady ? 'Ready to compare' : selectedReports.length
        ? `Select one more ${escapeHTML(reportMeta(sameType).title)} report`
        : 'Select two reports of the same type'}</strong>
      ${selectedReports.map(report => `<button type="button" class="btn btn-secondary" data-remove-selection="${Number(report.id)}" aria-label="Remove report #${Number(report.id)} from comparison">${escapeHTML(reportMeta(report.type).title)} #${Number(report.id)} ×</button>`).join('')}
    </div>` : ''

  const table = `
    <table class="admin-table reports-table">
      <thead><tr>
        ${reportPageState.compareMode ? '<th class="report-select-column"><span class="sr-only">Select</span></th>' : ''}
        <th>Report</th>
        <th>Generated</th>
        <th>Created by</th>
        <th>Devices</th>
        <th class="report-actions-column">Actions</th>
      </tr></thead>
      <tbody>
        ${reports.map(report => {
          const id = Number(report.id)
          const selected = reportPageState.selectedIds.has(id)
          const disabled = !selected && (compareReady || (selectedReports.length && report.type !== sameType))
          const meta = reportMeta(report.type)
          return `
            <tr class="${selected ? 'report-row-selected' : ''}" data-report-row="${id}">
              ${reportPageState.compareMode ? `<td class="report-select-column"><input type="checkbox" class="report-compare-checkbox" aria-label="Select report #${id}" data-report-id="${id}" ${selected ? 'checked' : ''} ${disabled ? 'disabled' : ''}></td>` : ''}
              <td class="report-name">
                <button type="button" class="report-name-button" data-report-action="view" data-report-id="${id}">
                  <span class="report-row-icon report-type-icon-${escapeAttr(meta.tone)}">${reportIcon(report.type)}</span>
                  <span><strong>${escapeHTML(report.type_label || meta.title)}</strong><small>Snapshot #${id}</small></span>
                </button>
              </td>
              <td class="report-created"><span class="report-date-primary">${escapeHTML(reportDate(report.created_at))}</span><span class="report-date-secondary">${escapeHTML(reportRelativeTime(report.created_at))}</span></td>
              <td class="report-author"><span class="report-creator">${escapeHTML(report.created_by_username || 'System')}</span></td>
              <td class="report-devices"><span class="report-device-count">${reportInteger(report.device_count)}</span></td>
              <td><div class="admin-actions">
                <button type="button" class="btn btn-secondary" data-report-action="view" data-report-id="${id}">View</button>
                <a class="btn btn-secondary" href="/api/wavecontrol/reports/${id}/download" download aria-label="Download report ${id} as JSON">JSON</a>
                <a class="btn btn-secondary" href="/api/wavecontrol/reports/${id}/download?format=csv" download aria-label="Download report ${id} as CSV">CSV</a>
                ${canEditFleet() ? `<button type="button" class="btn btn-danger" data-report-action="delete" data-report-id="${id}" aria-label="Delete report ${id}">Delete</button>` : ''}
              </div></td>
            </tr>
          `
        }).join('')}
      </tbody>
    </table>
  `

  list.innerHTML = comparisonBar + (reports.length ? table
    : '<div class="empty-state">No matching reports. Clear the search or change the report type.</div>')
  list.querySelectorAll('[data-remove-selection]').forEach(button => {
    button.addEventListener('click', () => {
      reportPageState.selectedIds.delete(Number(button.dataset.removeSelection))
      renderReportsHistory()
      document.getElementById('reportSearch')?.focus({ preventScroll: true })
    })
  })
  list.querySelectorAll('[data-report-action="view"]').forEach(button => {
    button.addEventListener('click', () => openReportById(button.dataset.reportId))
  })
  list.querySelectorAll('[data-report-action="delete"]').forEach(button => {
    button.addEventListener('click', () => deleteSavedReport(button.dataset.reportId))
  })
  list.querySelectorAll('.report-compare-checkbox').forEach(checkbox => {
    checkbox.addEventListener('change', () => updateReportComparisonSelection(checkbox))
  })
}

function updateReportComparisonSelection(checkbox) {
  const id = Number(checkbox.dataset.reportId)
  if (checkbox.disabled) return
  if (checkbox.checked) reportPageState.selectedIds.add(id)
  else reportPageState.selectedIds.delete(id)
  renderReportsHistory()
  document.querySelector(`.report-compare-checkbox[data-report-id="${id}"]`)?.focus({ preventScroll: true })
}

async function compareSelectedReports() {
  const selected = reportPageState.reports
    .filter(report => reportPageState.selectedIds.has(Number(report.id)))
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
  if (selected.length !== 2 || selected[0].type !== selected[1].type) return
  const button = document.getElementById('btnCompareSelected')
  if (!button || button.disabled) return
  button.setAttribute('aria-busy', 'true')
  button.disabled = true
  button.textContent = 'Comparing…'
  const stillSelected = () => button.isConnected && reportPageState.compareMode &&
    selected.every(report => reportPageState.selectedIds.has(Number(report.id)))
  try {
    const comparison = await api.compareReports(Number(selected[0].id), Number(selected[1].id))
    if (stillSelected()) displayReportComparison(comparison, selected[0].type)
  } catch (error) {
    if (stillSelected()) showToast(`Comparison failed: ${error.message}`, 'error')
  } finally {
    button.removeAttribute('aria-busy')
    if (button.isConnected) renderReportsHistory()
  }
}

async function openReportById(reportId) {
  const id = Number(reportId)
  if (!Number.isSafeInteger(id) || id <= 0) return
  try {
    const viewer = document.getElementById('reportViewerModal')
    const report = await api.getReport(id)
    if (viewer?.isConnected) displayReport(report, report.type)
  } catch (error) {
    showToast(`Failed to load report: ${error.message}`, 'error')
  }
}

function showReportConfirm({ title, message, confirmText = 'Delete report' }) {
  return showConfirmDialog(message, {
    title,
    eyebrow: 'Delete saved snapshot',
    confirmText,
    tone: 'danger',
    calloutTitle: 'This cannot be undone.'
  })
}

async function deleteSavedReport(reportId) {
  if (!canEditFleet()) return
  const id = Number(reportId)
  const report = reportPageState.reports.find(item => Number(item.id) === id)
  if (!report) return
  const confirmed = await showReportConfirm({
    title: `Delete ${reportMeta(report.type).shortTitle} snapshot?`,
    message: `Snapshot #${id}, generated ${reportDate(report.created_at)}, will be permanently removed.`,
    confirmText: 'Delete snapshot'
  })
  if (!confirmed) return
  try {
    await api.deleteReport(id)
    reportPageState.selectedIds.delete(id)
    showToast('Report deleted', 'success')
    await loadReportsList()
  } catch (error) {
    showToast(`Failed to delete report: ${error.message}`, 'error')
  }
}

function parseReportData(report) {
  if (report?.data && typeof report.data === 'object') return report.data
  if (typeof report?.data === 'string') {
    try { return JSON.parse(report.data) } catch (_) { return {} }
  }
  return {}
}

function displayReport(report, reportType) {
  const type = reportType || report?.type || 'health'
  const meta = reportMeta(type)
  const data = parseReportData(report)
  const content = document.getElementById('reportContent')
  const title = document.getElementById('reportViewerTitle')
  const eyebrow = document.getElementById('reportViewerEyebrow')
  const subtitle = document.getElementById('reportViewerSubtitle')
  const jsonLink = document.getElementById('reportJsonDownload')
  const csvLink = document.getElementById('reportCsvDownload')
  if (!content || !title) return

  reportPageState.activeReport = report
  title.textContent = meta.title
  if (eyebrow) eyebrow.textContent = `${meta.caption} · #${report.id}`
  if (subtitle) {
    const parts = [reportDate(report.created_at), `${reportInteger(report.device_count)} inventory devices`]
    if (report.created_by_username) parts.push(`Created by ${report.created_by_username}`)
    subtitle.textContent = parts.join(' · ')
  }
  if (jsonLink) {
    jsonLink.href = `/api/wavecontrol/reports/${Number(report.id)}/download`
    jsonLink.classList.remove('hidden')
  }
  if (csvLink) {
    csvLink.href = `/api/wavecontrol/reports/${Number(report.id)}/download?format=csv`
    csvLink.classList.remove('hidden')
  }

  try {
    const pending = new Map()
    content.innerHTML = formatReportData(type, data, pending)
    for (const [id, model] of pending) {
      const table = content.querySelector(`#${id}`)
      if (table) reportTables.set(table, bindReportRows(table, model))
    }
  } catch (error) {
    console.error('Report rendering failed', error)
    content.innerHTML = `<div class="report-render-error"><strong>Could not render this report.</strong><span>${escapeHTML(error.message)}</span></div>`
  }

  openModalElement('reportViewerModal')
  initReportInteractions(content)

  if (type === 'performance') {
    const hasSnapshot = Object.prototype.hasOwnProperty.call(data, 'throughput_history')
    const chart = content.querySelector('#reportThroughputChart')
    requestAnimationFrame(() => {
      if (chart?.isConnected) loadThroughputChart(data.throughput_history, !hasSnapshot)
    })
  }
}

function formatReportData(type, data, pending) {
  switch (type) {
    case 'health': return formatHealthReport(data)
    case 'inventory': return formatInventoryReport(data, pending)
    case 'performance': return formatPerformanceReport(data, pending)
    case 'chain': return formatChainReport(data)
    case 'rx_mismatch': return formatRxMismatchReport(data)
    default: return reportEmptyState('Unsupported report', `The report type “${type}” is not supported by this viewer.`)
  }
}

function displayReportComparison(comparison, type) {
  const meta = reportMeta(type)
  const content = document.getElementById('reportContent')
  const title = document.getElementById('reportViewerTitle')
  const eyebrow = document.getElementById('reportViewerEyebrow')
  const subtitle = document.getElementById('reportViewerSubtitle')
  const jsonLink = document.getElementById('reportJsonDownload')
  const csvLink = document.getElementById('reportCsvDownload')
  if (!content || !title) return

  const report1 = `#${comparison.report_1_id}`
  const report2 = `#${comparison.report_2_id}`
  title.textContent = `${meta.title} comparison`
  if (eyebrow) eyebrow.textContent = 'Before / after comparison'
  if (subtitle) subtitle.textContent = `${report1} · ${reportDate(comparison.report_1_time)} → ${report2} · ${reportDate(comparison.report_2_time)} · Change is newer minus older`
  jsonLink?.classList.add('hidden')
  csvLink?.classList.add('hidden')

  const preferredOrder = ['summary', 'coverage', 'link_quality', 'signal_quality', 'system_health', 'stability']
  const sections = preferredOrder
    .filter(key => comparison[key] && typeof comparison[key] === 'object')
    .map(key => formatComparisonSection(key, comparison[key], comparison.report_1_id, comparison.report_2_id))
    .join('')

  content.innerHTML = `
    <div class="report-comparison-banner">
      <div class="report-comparison-point"><span>Earlier</span><strong>Snapshot ${escapeHTML(report1)}</strong><small>${escapeHTML(reportDate(comparison.report_1_time))}</small></div>
      <div class="report-comparison-arrow">${reportIcon('compare')}</div>
      <div class="report-comparison-point"><span>Later</span><strong>Snapshot ${escapeHTML(report2)}</strong><small>${escapeHTML(reportDate(comparison.report_2_time))}</small></div>
    </div>
    ${comparison.comparison_note ? `<div class="report-legacy-note">${escapeHTML(comparison.comparison_note)}</div>` : ''}
    ${sections || reportEmptyState('Nothing comparable', 'These snapshots do not contain overlapping comparison metrics.', 'compare')}
  `
  openModalElement('reportViewerModal')
  initReportInteractions(content)
}

function formatComparisonSection(section, values, firstId, secondId) {
  const entries = Object.entries(values || {})
  if (entries.length === 0) return ''
  const table = `
    <table class="report-table report-sortable report-comparison-table">
      <thead><tr><th data-sort-type="text">Metric</th><th data-sort-type="number">Snapshot #${Number(firstId)}</th><th data-sort-type="number">Snapshot #${Number(secondId)}</th><th data-sort-type="number">Change</th></tr></thead>
      <tbody>${entries.map(([key, value]) => {
        const before = reportSafeNumber(value?.report_1)
        const after = reportSafeNumber(value?.report_2)
        const delta = value?.delta == null ? null : reportSafeNumber(value.delta)
        const tone = delta == null ? 'neutral' : reportDeltaTone(key, delta)
        return `
          <tr>
            <td><strong>${escapeHTML(formatMetricName(key))}</strong></td>
            <td data-sort-value="${before}">${escapeHTML(formatCompareValue(before, key))}</td>
            <td data-sort-value="${after}">${escapeHTML(formatCompareValue(after, key))}</td>
            <td data-sort-value="${delta ?? ''}"><span class="report-delta report-delta-${tone}">${delta > 0 ? '+' : ''}${escapeHTML(formatCompareValue(delta, key, true))}</span></td>
          </tr>
        `
      }).join('')}</tbody>
    </table>
  `
  return reportSection(formatMetricName(section), 'Snapshot-to-snapshot change', reportTableWrap(table), 'report-comparison-section')
}

function formatMetricName(key) {
  const names = {
    total: 'Total devices', online: 'Online', offline: 'Offline', unknown: 'Unknown', uptime: 'Availability',
    ap_count: 'APs', sta_count: 'STAs', ap_online: 'APs online', sta_online: 'STAs online',
    inventory_devices: 'Inventory devices', metrics_devices: 'Devices with metrics', metrics_device_count: 'Devices with metrics',
    missing_metrics: 'Missing metrics', signal_samples: 'Signal samples', coverage_pct: 'Metric coverage',
    good: 'Good signal', fair: 'Fair signal', poor: 'Poor signal', no_signal: 'No signal',
    high_cpu: 'High CPU', high_mem: 'High memory', high_temp: 'High temperature',
    flaps_1h: 'Flaps (1h)', flaps_24h: 'Flaps (24h)', reboots_1h: 'Reboots (1h)', reboots_24h: 'Reboots (24h)',
    total_tx_rate: 'Aggregate TX', total_rx_rate: 'Aggregate RX', ap_tx_rate: 'AP TX', ap_rx_rate: 'AP RX', sta_tx_rate: 'STA TX', sta_rx_rate: 'STA RX',
    avg_signal: 'Average signal', device_count: 'Inventory devices', inventory_ap_count: 'Inventory APs', inventory_sta_count: 'Inventory STAs',
    site_count: 'Sites', region_count: 'Regions', unassigned_site: 'Unassigned site', firmware_versions: 'Firmware versions', platform_families: 'Platform families',
    threshold_db: 'Threshold', total_issues: 'Total findings', device_issues: 'Device-radio findings', peer_issues: 'Peer findings', both_issues: 'Both sides', ap_only_issues: 'AP side only', sta_only_issues: 'STA side only',
    ap_stronger_issues: 'AP RX stronger', sta_stronger_issues: 'STA RX stronger',
    summary: 'Summary', coverage: 'Data coverage', link_quality: 'Link quality', signal_quality: 'Signal quality', system_health: 'System health', stability: 'Stability'
  }
  if (names[key]) return names[key]
  return String(key || '').replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase())
}

function reportDeltaTone(key, delta) {
  if (delta === 0) return 'neutral'
  const negativeWhenIncreasing = new Set([
    'offline', 'unknown', 'missing_metrics', 'poor', 'no_signal', 'high_cpu', 'high_mem', 'high_temp',
    'flaps_1h', 'flaps_24h', 'reboots_1h', 'reboots_24h', 'unassigned_site', 'total_issues',
    'device_issues', 'peer_issues', 'both_issues', 'ap_only_issues', 'sta_only_issues', 'ap_stronger_issues', 'sta_stronger_issues'
  ])
  const positiveWhenIncreasing = new Set(['online', 'uptime', 'coverage_pct', 'metrics_devices', 'signal_samples', 'good', 'avg_signal'])
  if (negativeWhenIncreasing.has(key)) return delta > 0 ? 'bad' : 'good'
  if (positiveWhenIncreasing.has(key)) return delta > 0 ? 'good' : 'bad'
  return 'neutral'
}

const reportTables = new WeakMap()

function setReportPrintMode(active) {
  document.querySelectorAll('#reportContent table').forEach(table => reportTables.get(table)?.print(active))
}

window.addEventListener('beforeprint', () => setReportPrintMode(true))
window.addEventListener('afterprint', () => setReportPrintMode(false))

function initSortableReportTables(root = document) {
  root.querySelectorAll('.report-sortable').forEach(table => {
    table.querySelectorAll('thead th[data-sort-type]').forEach((header, columnIndex) => {
      if (header.dataset.sortBound === 'true') return
      header.dataset.sortBound = 'true'
      header.tabIndex = 0
      header.setAttribute('role', 'button')
      header.setAttribute('aria-sort', 'none')
      header.insertAdjacentHTML('beforeend', '<span class="report-sort-indicator" aria-hidden="true"></span>')
      const sort = () => {
        const direction = header.dataset.sortDirection === 'asc' ? 'desc' : 'asc'
        table.querySelectorAll('thead th').forEach(item => {
          item.dataset.sortDirection = ''
          item.setAttribute('aria-sort', 'none')
        })
        header.dataset.sortDirection = direction
        header.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending')
        const body = table.tBodies[0]
        if (!body) return
        const model = reportTables.get(table)
        if (model) return model.sort(columnIndex, direction)
        const rows = sortReportRows(body.rows, row => {
          const cell = row.cells[columnIndex]
          return cell?.dataset.sortValue ?? cell?.textContent
        }, header.dataset.sortType, direction)
        body.replaceChildren(...rows)
      }
      header.addEventListener('click', sort)
      header.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          sort()
        }
      })
    })
  })
}

function initReportTabs(root = document) {
  root.querySelectorAll('.report-tabset').forEach(tabset => {
    const buttons = Array.from(tabset.querySelectorAll('[data-report-tab]'))
    const panels = Array.from(tabset.querySelectorAll('[data-report-panel]'))
    buttons.forEach(button => {
      button.addEventListener('click', () => {
        const target = button.dataset.reportTab
        buttons.forEach(item => {
          const active = item === button
          item.classList.toggle('active', active)
          item.setAttribute('aria-selected', String(active))
        })
        panels.forEach(panel => panel.classList.toggle('hidden', panel.dataset.reportPanel !== target))
      })
    })
  })
}

function initReportTableFilters(root = document) {
  root.querySelectorAll('[data-report-filter-target]').forEach(input => {
    const targetId = input.dataset.reportFilterTarget
    const table = root.querySelector(`#${CSS.escape(targetId)}`)
    if (!table) return
    const model = reportTables.get(table)
    if (!model) return
    const countNode = root.querySelector(`[data-report-filter-count="${CSS.escape(targetId)}"]`)
    const apply = () => {
      const visible = model.filter(input.value)
      if (countNode) countNode.textContent = `${visible.toLocaleString()} of ${model.total.toLocaleString()} rows`
    }
    input.addEventListener('input', apply)
    apply()
  })
}

function initReportInteractions(root = document) {
  initSortableReportTables(root)
  initReportTabs(root)
  initReportTableFilters(root)
}

async function loadThroughputChart(samples = null, allowLegacyFallback = false) {
  const container = document.getElementById('reportThroughputChart')
  const note = document.getElementById('reportThroughputNote')
  if (!container) return

  let data = samples == null ? null : reportHistorySamples(samples)
  if (data === null && allowLegacyFallback) {
    container.innerHTML = '<div class="chart-loading"><span class="report-loading-ring"></span><span>Loading current history for this legacy snapshot…</span></div>'
    if (note) {
      note.classList.add('report-legacy-note')
      note.textContent = 'Legacy report: throughput history was not stored when this snapshot was created. The chart below is current data and is not part of the saved report.'
    }
    try {
      data = reportHistorySamples(await api.getThroughputHistory())
    } catch (error) {
      container.innerHTML = `<div class="chart-error">Could not load current throughput history: ${escapeHTML(error.message)}</div>`
      return
    }
  }

  if (!Array.isArray(data) || data.length === 0) {
    container.innerHTML = allowLegacyFallback
      ? '<div class="chart-empty">No current throughput history is available.</div>'
      : '<div class="chart-empty">No throughput history had accumulated when this snapshot was captured.</div>'
    return
  }
  const measured = data.filter(sample => sample.rate_samples !== 0)
  if (!measured.length) {
    container.innerHTML = '<div class="chart-empty">No traffic counters were available during this period.</div>'
    return
  }
  if (note && !allowLegacyFallback) note.textContent = `${measured.length.toLocaleString()} aggregate samples captured with this report.`
  renderThroughputChart(container, measured)
}

function renderThroughputChart(container, samples) {
  const ns = 'http://www.w3.org/2000/svg'
  const createSVG = (name, attributes = {}, text = '') => {
    const node = document.createElementNS(ns, name)
    Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, String(value)))
    if (text) node.textContent = text
    return node
  }
  const data = (Array.isArray(samples) ? samples : [])
    .map(sample => ({
      time: new Date(sample.timestamp),
      tx: Math.max(0, reportSafeNumber(sample.tx_rate)),
      rx: Math.max(0, reportSafeNumber(sample.rx_rate)),
      online: Math.max(0, reportSafeNumber(sample.online)),
      offline: Math.max(0, reportSafeNumber(sample.offline))
    }))
    .filter(sample => Number.isFinite(sample.time.getTime()))
    .sort((a, b) => a.time - b.time)

  if (data.length < 2) {
    container.innerHTML = '<div class="chart-empty">At least two valid samples are needed to draw the throughput chart.</div>'
    return
  }

  const margin = { top: 24, right: 26, bottom: 42, left: 68 }
  const outerWidth = Math.max(container.clientWidth || 760, 420)
  const outerHeight = 280
  const width = outerWidth - margin.left - margin.right
  const height = outerHeight - margin.top - margin.bottom
  const startTime = data[0].time.getTime()
  const endTime = data[data.length - 1].time.getTime()
  const span = Math.max(1, endTime - startTime)
  const maxRate = Math.max(1, ...data.flatMap(sample => [sample.tx, sample.rx])) * 1.12
  const x = time => (time.getTime() - startTime) / span * width
  const y = rate => height - rate / maxRate * height
  const pathFor = key => data.map((sample, index) => `${index ? 'L' : 'M'}${x(sample.time).toFixed(2)},${y(sample[key]).toFixed(2)}`).join(' ')

  container.replaceChildren()
  const svg = createSVG('svg', {
    viewBox: `0 0 ${outerWidth} ${outerHeight}`,
    width: '100%', height: outerHeight,
    role: 'img', 'aria-label': 'Aggregate transmit and receive throughput captured with this report'
  })
  const defs = createSVG('defs')
  const txGradient = createSVG('linearGradient', { id: 'reportTxGradient', x1: '0', y1: '0', x2: '0', y2: '1' })
  txGradient.appendChild(createSVG('stop', { offset: '0%', 'stop-color': 'var(--cyan)', 'stop-opacity': '.24' }))
  txGradient.appendChild(createSVG('stop', { offset: '100%', 'stop-color': 'var(--cyan)', 'stop-opacity': '0' }))
  defs.appendChild(txGradient)
  svg.appendChild(defs)
  const plot = createSVG('g', { transform: `translate(${margin.left},${margin.top})` })
  svg.appendChild(plot)

  for (let index = 0; index <= 4; index++) {
    const fraction = index / 4
    const tickY = height - fraction * height
    const rate = fraction * maxRate
    plot.appendChild(createSVG('line', { class: 'report-chart-grid', x1: 0, y1: tickY, x2: width, y2: tickY }))
    plot.appendChild(createSVG('text', { class: 'report-chart-label', x: -12, y: tickY + 4, 'text-anchor': 'end' }, formatRateShort(rate)))
  }

  const tickCount = Math.min(6, data.length)
  for (let index = 0; index < tickCount; index++) {
    const fraction = tickCount === 1 ? 0 : index / (tickCount - 1)
    const tickX = fraction * width
    const time = new Date(startTime + fraction * span)
    plot.appendChild(createSVG('text', {
      class: 'report-chart-label', x: tickX, y: height + 28,
      'text-anchor': index === 0 ? 'start' : index === tickCount - 1 ? 'end' : 'middle'
    }, time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })))
  }

  const txPath = pathFor('tx')
  plot.appendChild(createSVG('path', { d: `${txPath} L${width},${height} L0,${height} Z`, fill: 'url(#reportTxGradient)' }))
  plot.appendChild(createSVG('path', { d: txPath, class: 'report-chart-line report-chart-line-tx', fill: 'none', 'vector-effect': 'non-scaling-stroke' }))
  plot.appendChild(createSVG('path', { d: pathFor('rx'), class: 'report-chart-line report-chart-line-rx', fill: 'none', 'vector-effect': 'non-scaling-stroke' }))

  const last = data[data.length - 1]
  const legend = createSVG('g', { class: 'report-chart-legend', transform: 'translate(12,12)' })
  const legendItems = [
    ['TX', last.tx, 'report-chart-swatch-tx'],
    ['RX', last.rx, 'report-chart-swatch-rx']
  ]
  legendItems.forEach(([label, value, className], index) => {
    const group = createSVG('g', { transform: `translate(${index * 142},0)` })
    group.appendChild(createSVG('circle', { class: className, cx: 0, cy: 0, r: 4 }))
    group.appendChild(createSVG('text', { class: 'report-chart-legend-text', x: 10, y: 4 }, `${label} ${formatRateShort(value)}`))
    legend.appendChild(group)
  })
  plot.appendChild(legend)
  container.appendChild(svg)
}

function formatRateShort(bps) {
  const value = reportSafeNumber(bps)
  if (value >= 1e9) return `${(value / 1e9).toFixed(value >= 10e9 ? 0 : 1)}G`
  if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 10e6 ? 0 : 1)}M`
  if (value >= 1e3) return `${(value / 1e3).toFixed(value >= 10e3 ? 0 : 1)}K`
  return `${Math.round(value)}`
}

function formatHealthReport(data) {
  const summary = data.summary || data || {}
  const coverage = data.coverage || {}
  const linkQuality = data.link_quality || {}
  const system = data.system_health || {}
  const stability = data.stability || {}
  const offenders = data.top_offenders || {}
  const total = reportSafeNumber(summary.total, reportSafeNumber(summary.online) + reportSafeNumber(summary.offline) + reportSafeNumber(summary.unknown))
  const online = reportSafeNumber(summary.online)
  const offline = reportSafeNumber(summary.offline)
  const unknown = reportSafeNumber(summary.unknown)
  const uptime = reportSafeNumber(summary.uptime, total ? online / total * 100 : 0)
  const apCount = reportSafeNumber(summary.ap_count)
  const staCount = reportSafeNumber(summary.sta_count)
  const exceptionCount = offline + unknown + reportSafeNumber(linkQuality.poor) + reportSafeNumber(system.high_cpu) + reportSafeNumber(stability.flaps_1h) + reportSafeNumber(stability.reboots_1h)

  const metrics = `
    <div class="report-metric-grid">
      ${reportMetricCard('Fleet availability', reportPercent(uptime), `${reportInteger(online)} online · ${reportInteger(offline)} offline · ${reportInteger(unknown)} unknown`, uptime >= 99 ? 'good' : offline > 0 ? 'bad' : 'warning')}
      ${reportMetricCard('Inventory scope', reportInteger(total), `${reportInteger(apCount)} APs · ${reportInteger(staCount)} STAs`, 'neutral')}
      ${reportMetricCard('Metric coverage', reportPercent(coverage.coverage_pct), `${reportInteger(coverage.metrics_devices)} measured · ${reportInteger(coverage.missing_metrics)} missing`, reportSafeNumber(coverage.coverage_pct) >= 95 ? 'good' : 'warning')}
      ${reportMetricCard('Attention queue', reportInteger(exceptionCount), 'Availability, RF, CPU, flap, and reboot exceptions', exceptionCount > 0 ? 'warning' : 'good')}
    </div>
  `

  const healthDetails = `
    <div class="report-detail-grid">
      <div class="report-detail-panel">
        <span class="report-detail-label">System pressure</span>
        <div class="report-detail-stats">
          <span><strong class="${reportSafeNumber(system.high_cpu) ? 'report-count-bad' : ''}">${reportInteger(system.high_cpu)}</strong> high CPU</span>
          <span><strong class="${reportSafeNumber(system.high_mem) ? 'report-count-bad' : ''}">${reportInteger(system.high_mem)}</strong> high memory</span>
          <span><strong class="${reportSafeNumber(system.high_temp) ? 'report-count-bad' : ''}">${reportInteger(system.high_temp)}</strong> high temperature</span>
        </div>
      </div>
      <div class="report-detail-panel">
        <span class="report-detail-label">Stability</span>
        <div class="report-detail-stats">
          <span><strong>${reportInteger(stability.flaps_1h)}</strong> flaps / 1h</span>
          <span><strong>${reportInteger(stability.flaps_24h)}</strong> flaps / 24h</span>
          <span><strong>${reportInteger(stability.reboots_1h)}</strong> reboots / 1h</span>
          <span><strong>${reportInteger(stability.reboots_24h)}</strong> reboots / 24h</span>
        </div>
      </div>
    </div>
  `

  const offlineRows = Array.isArray(offenders.offline) ? offenders.offline : []
  const poorRows = Array.isArray(offenders.poor_signal) ? offenders.poor_signal : []
  const cpuRows = Array.isArray(offenders.high_cpu) ? offenders.high_cpu : []
  const flapRows = Array.isArray(offenders.flapping) ? offenders.flapping : []
  const rebootRows = Array.isArray(offenders.rebooting) ? offenders.rebooting : []

  const offlineTable = offlineRows.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">Device</th><th data-sort-type="ip">IP</th><th data-sort-type="text">Site</th><th data-sort-type="text">Status</th><th data-sort-type="date">Last seen</th></tr></thead>
    <tbody>${offlineRows.map(item => `<tr><td><strong>${escapeHTML(item.hostname || item.ip || 'Unknown')}</strong>${item.is_sta ? '<small class="report-row-subtitle">STA</small>' : '<small class="report-row-subtitle">AP</small>'}</td><td data-sort-value="${escapeAttr(item.ip || '')}">${escapeHTML(item.ip || '—')}</td><td>${escapeHTML(item.site || 'Unassigned')}</td><td>${reportStatusPill(item.status)}</td><td data-sort-value="${escapeAttr(reportTimestamp(item.last_seen))}">${escapeHTML(reportLastSeen(item.last_seen))}</td></tr>`).join('')}</tbody></table>
  `) : reportEmptyState('No unavailable devices', 'Every inventory device was online when this report was captured.', 'health')

  const signalTable = poorRows.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">STA</th><th data-sort-type="ip">IP</th><th data-sort-type="text">Parent AP</th><th data-sort-type="text">Site</th><th data-sort-type="number">Signal</th><th data-sort-type="text">Band</th></tr></thead>
    <tbody>${poorRows.map(item => `<tr><td><strong>${escapeHTML(item.hostname || item.ip || 'Unknown')}</strong></td><td data-sort-value="${escapeAttr(item.ip || '')}">${escapeHTML(item.ip || '—')}</td><td>${escapeHTML(item.parent_hostname || '—')}</td><td>${escapeHTML(item.site || 'Unassigned')}</td><td data-sort-value="${reportSafeNumber(item.signal)}">${reportQualityPill('poor', item.signal, item.band, item.signal_source)}</td><td>${escapeHTML(item.band || '—')}</td></tr>`).join('')}</tbody></table>
  `) : reportEmptyState('No poor-signal STAs', 'No measured subscriber radio crossed the poor-signal threshold.', 'performance')

  const cpuTable = cpuRows.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">Device</th><th data-sort-type="ip">IP</th><th data-sort-type="text">Site</th><th data-sort-type="number">CPU</th></tr></thead>
    <tbody>${cpuRows.map(item => `<tr><td><strong>${escapeHTML(item.hostname || item.ip || 'Unknown')}</strong></td><td data-sort-value="${escapeAttr(item.ip || '')}">${escapeHTML(item.ip || '—')}</td><td>${escapeHTML(item.site || 'Unassigned')}</td><td data-sort-value="${reportSafeNumber(item.cpu)}"><span class="report-value-bad">${reportInteger(item.cpu)}%</span></td></tr>`).join('')}</tbody></table>
  `) : reportEmptyState('No high-CPU devices', 'No measured device exceeded the high-CPU threshold.', 'health')

  const stabilityRows = new Map()
  flapRows.forEach(item => stabilityRows.set(item.ip || item.hostname, { ...item }))
  rebootRows.forEach(item => {
    const key = item.ip || item.hostname
    stabilityRows.set(key, { ...(stabilityRows.get(key) || {}), ...item })
  })
  const stabilityList = Array.from(stabilityRows.values())
  const stabilityTable = stabilityList.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">Device</th><th data-sort-type="ip">IP</th><th data-sort-type="text">Site</th><th data-sort-type="number">Flaps 1h</th><th data-sort-type="number">Flaps 24h</th><th data-sort-type="number">Reboots 1h</th><th data-sort-type="number">Reboots 24h</th></tr></thead>
    <tbody>${stabilityList.map(item => `<tr><td><strong>${escapeHTML(item.hostname || item.ip || 'Unknown')}</strong></td><td data-sort-value="${escapeAttr(item.ip || '')}">${escapeHTML(item.ip || '—')}</td><td>${escapeHTML(item.site || 'Unassigned')}</td><td data-sort-value="${reportSafeNumber(item.flaps_1h)}">${reportInteger(item.flaps_1h)}</td><td data-sort-value="${reportSafeNumber(item.flaps_24h)}">${reportInteger(item.flaps_24h)}</td><td data-sort-value="${reportSafeNumber(item.reboots_1h)}">${reportInteger(item.reboots_1h)}</td><td data-sort-value="${reportSafeNumber(item.reboots_24h)}">${reportInteger(item.reboots_24h)}</td></tr>`).join('')}</tbody></table>
  `) : reportEmptyState('No stability events', 'No flaps or reboots were recorded in the one-hour or 24-hour windows.', 'health')

  const exceptions = `
    <div class="report-tabset">
      <div class="report-tabs" role="tablist">
        <button type="button" class="report-tab active" data-report-tab="health-offline" aria-selected="true">Unavailable <span>${offlineRows.length}</span></button>
        <button type="button" class="report-tab" data-report-tab="health-signal" aria-selected="false">Poor signal <span>${poorRows.length}</span></button>
        <button type="button" class="report-tab" data-report-tab="health-cpu" aria-selected="false">High CPU <span>${cpuRows.length}</span></button>
        <button type="button" class="report-tab" data-report-tab="health-stability" aria-selected="false">Stability <span>${stabilityList.length}</span></button>
      </div>
      <div data-report-panel="health-offline">${offlineTable}</div>
      <div class="hidden" data-report-panel="health-signal">${signalTable}</div>
      <div class="hidden" data-report-panel="health-cpu">${cpuTable}</div>
      <div class="hidden" data-report-panel="health-stability">${stabilityTable}</div>
    </div>
  `

  return `
    ${reportMetaStrip(data)}
    ${metrics}
    <div class="report-two-column">
      ${reportSection('Subscriber signal quality', 'Measured STAs grouped using band-aware thresholds.', reportSignalDistribution(linkQuality))}
      ${reportSection('Health detail', 'Current pressure and stability counters captured with the snapshot.', healthDetails)}
    </div>
    ${reportSection('Sites', 'Inventory status, metric coverage, and operational exceptions by site.', reportSiteSummaryTable(data.site_summary, { metrics: true, rf: true }))}
    <div class="report-two-column report-two-column-uneven">
      ${reportSection('Ranked exceptions', 'Worst conditions first so the report is immediately actionable.', exceptions, 'report-section-wide')}
      ${reportSection('Firmware concentration', 'Most common firmware versions in the inventory snapshot.', reportDistribution(data.firmware_distribution, value => value, 12))}
    </div>
  `
}

function reportPlatformLabel(value) {
  const labels = {
    wave60: 'Wave 60 GHz', wavemlo: 'Wave MLO', wave: 'Wave', ltu: 'LTU / AF5XHD',
    airmaxac: 'airMAX AC', airmaxm: 'airMAX M', airmax: 'airMAX', af11: 'airFiber 11',
    af24: 'airFiber 24', af2x: 'airFiber 2/3', af5x: 'airFiber 5', other: 'Other'
  }
  return labels[value] || formatMetricName(value || 'other')
}

// The same columns provide visible values, sort keys and searchable fields.
function reportDeviceTable(id, devices, columns, pending, inventory = false) {
  const render = (device, index) => {
    const cells = columns.map(column => {
      const value = column.read(device)
      const content = column.format ? column.format(value, device) : escapeHTML(value || '—')
      return `<td>${content}</td>`
    })
    return `<tr aria-rowindex="${index + 2}">${cells.join('')}</tr>`
  }
  if (pending) pending.set(id, { devices, columns, render })
  const toolbar = inventory || devices.length > reportWindowThreshold ? `
    <div class="report-table-toolbar">
      <label class="report-search-field report-search-field-compact">${reportIcon('search')}<span class="sr-only">Filter device rows</span><input type="search" placeholder="Filter devices, IP, site…" data-report-filter-target="${id}"></label>
      <span data-report-filter-count="${id}"></span>
    </div>` : ''
  return toolbar + reportTableWrap(`
    <table class="report-table report-sortable report-table-dense" id="${id}">
      <thead><tr>${columns.map(column => `<th data-sort-type="${column.type || 'text'}">${escapeHTML(column.label)}</th>`).join('')}</tr></thead>
      <tbody>${pending ? '' : devices.map(render).join('')}</tbody>
    </table>
  `, 'report-table-wrap-tall')
}

function reportDeviceName(name, subtitle) {
  return `<strong title="${escapeAttr(name)}">${escapeHTML(name)}</strong><small class="report-row-subtitle">${escapeHTML(subtitle || '')}</small>`
}

function formatInventoryReport(data, pending) {
  const devices = Array.isArray(data.devices) ? data.devices : []
  const summary = data.summary || {}
  const total = reportSafeNumber(summary.total, devices.length)
  const status = data.status_distribution || {
    online: summary.online || 0, offline: summary.offline || 0, unknown: summary.unknown || 0
  }

  const metrics = `
    <div class="report-metric-grid">
      ${reportMetricCard('Inventory devices', reportInteger(total), `${reportInteger(summary.ap_count)} APs · ${reportInteger(summary.sta_count)} STAs`, 'neutral')}
      ${reportMetricCard('Online at capture', reportInteger(status.online), `${reportInteger(status.offline)} offline · ${reportInteger(status.unknown)} unknown`, reportSafeNumber(status.offline) > 0 ? 'warning' : 'good')}
      ${reportMetricCard('Physical scope', reportInteger(summary.site_count), `${reportInteger(summary.region_count)} regions · ${reportInteger(summary.unassigned_site)} unassigned`, reportSafeNumber(summary.unassigned_site) > 0 ? 'warning' : 'neutral')}
      ${reportMetricCard('Software diversity', reportInteger(summary.firmware_versions), `${reportInteger(summary.platform_families)} platform families`, 'neutral')}
    </div>
  `

  const deviceTable = devices.length ? reportDeviceTable('reportInventoryTable', devices, [
    { label: 'Status', read: d => d.status || 'unknown', format: reportStatusPill },
    { label: 'Device', read: d => d.hostname || d.ip || d.mac || 'Unknown', format: (value, d) => reportDeviceName(value, d.flavor) },
    { label: 'IP', type: 'ip', read: d => d.ip },
    { label: 'MAC', read: d => d.mac, format: value => `<span class="report-mono">${escapeHTML(value || '—')}</span>` },
    { label: 'Role', read: d => d.is_sta ? 'STA' : 'AP', format: value => `<span class="report-role-pill">${value}</span>` },
    { label: 'Product', read: d => d.product },
    { label: 'Platform', read: d => reportPlatformLabel(d.platform_family || d.platform) },
    { label: 'Firmware', read: d => d.firmware || 'Unknown' },
    { label: 'Region', read: d => d.region },
    { label: 'Site', read: d => d.site || 'Unassigned' },
    { label: 'Parent AP', read: d => d.parent_hostname || d.parent_ip },
    { label: 'Last seen', type: 'date', read: d => reportTimestamp(d.last_seen), format: value => escapeHTML(reportLastSeen(value)) }
  ], pending, true) : reportEmptyState('No inventory devices', 'The inventory was empty when this report was generated.', 'inventory')

  return `
    ${reportMetaStrip(data)}
    ${metrics}
    <div class="report-two-column">
      ${reportSection('Platform families', 'Hardware and API families represented in this snapshot.', reportDistribution(data.platform_distribution, reportPlatformLabel, 12))}
      ${reportSection('Firmware versions', 'Version concentration across APs and STAs.', reportDistribution(data.firmware_distribution, value => value, 14))}
    </div>
    ${reportSection('Site allocation', 'Authoritative inventory and status distribution by assigned site.', reportSiteSummaryTable(data.site_summary, { metrics: false }))}
    ${reportSection('Complete device inventory', 'Search and sort every AP and STA captured in the report.', deviceTable, 'report-section-inventory')}
  `
}

function performanceSignalQuality(device) {
  if (device?.signal_quality) return device.signal_quality
  const band = String(device?.band || '').includes('60') ? '60ghz' : '5ghz'
  return getSignalQuality(reportSafeNumber(device?.signal), band) || 'no_signal'
}

function performanceDeviceTable(devices, role, id, pending) {
  if (!devices.length) return reportEmptyState(`No ${role} metrics`, `No ${role} metric rows were captured in this report.`, 'performance')
  const isSTA = role === 'STA'
  const rate = (label, field) => ({
    label, type: 'number', read: d => d.rate_type === '' ? null : d[field], format: reportRate
  })
  const resource = value => Number.isFinite(value) ? `${reportInteger(value)}%` : '—'
  const risk = (pct, device) => pct == null ? '—' :
    `<span class="${pct >= 20 ? 'report-value-bad' : ''}">${reportInteger(device.poor_clients)} / ${reportInteger(device.measured_clients)} · ${reportPercent(pct)}</span>`
  const platform = (value, device) => {
    const label = { throughput: 'Traffic', capacity: 'Capacity', link_rate: 'Link rate' }[device.rate_type] || ''
    return escapeHTML(value) + (label ? `<small class="report-row-subtitle">${escapeHTML(label)}</small>` : '')
  }
  return reportDeviceTable(id, devices, [
    { label: role, read: d => d.hostname || d.ip || 'Unknown', format: (value, d) => reportDeviceName(value, d.product || d.flavor) },
    { label: 'IP', type: 'ip', read: d => d.ip },
    { label: 'Status', read: d => d.status || (d.online === true ? 'online' : 'unknown'),
      format: (value, d) => `<span title="Last seen ${escapeAttr(reportLastSeen(d.last_seen))}">${reportStatusPill(value)}</span>` },
    isSTA ? { label: 'Parent AP', read: d => d.parent_hostname }
      : { label: 'Clients', type: 'number', read: d => d.client_count, format: reportInteger },
    { label: 'Site', read: d => d.site || 'Unassigned' },
    { label: 'Platform', read: d => reportPlatformLabel(d.platform), format: platform },
    { label: 'Band', read: d => d.band },
    isSTA ? { label: 'Signal', type: 'number', read: d => d.signal < 0 ? d.signal : null,
      format: (value, d) => reportQualityPill(performanceSignalQuality(d), value, d.band, d.signal_source) }
      : { label: 'Poor clients', type: 'number', read: d => d.measured_clients ? d.poor_pct : null, format: risk },
    rate('TX', 'tx_rate'), rate('RX', 'rx_rate'),
    { label: 'Capacity', type: 'number', read: d => d.capacity > 0 ? d.capacity : null, format: reportRate },
    { label: 'CPU', type: 'number', read: d => d.cpu, format: resource },
    { label: 'RAM', type: 'number', read: d => d.ram, format: resource }
  ], pending)
}

function formatPerformanceReport(data, pending) {
  const summary = data.summary || {}
  const coverage = data.coverage || {}
  const signal = data.signal_quality || data.link_quality || {}
  const { aps: apDevices, stations: staDevices, sites, risk: capacityRisk, riskCount,
    missing, missingCount, legacy, notes } = performanceView(data)
  const rateCard = direction => {
    const key = direction.toLowerCase()
    const total = summary[`total_${key}_rate`]
    const ap = reportSafeNumber(summary[`ap_${key}_rate`])
    const sta = reportSafeNumber(summary[`sta_${key}_rate`])
    if (summary.rate_samples === 0) return reportMetricCard(`Traffic ${direction}`, 'No sample', 'No traffic counters available')
    const detail = legacy ? `${reportRate(ap)} AP · ${reportRate(sta)} STA`
      : `${reportRate(ap)} AP + ${reportRate(total - ap)} STA fallback`
    return reportMetricCard(`${legacy ? 'Reported' : 'Traffic'} ${direction}`, reportRate(total), detail, 'performance')
  }
  const storedRowsNote = (shown, total, label) => total > shown
    ? `<p class="report-chart-note">This snapshot lists ${reportInteger(shown)} of ${reportInteger(total)} ${label}.</p>` : ''
  const topAPs = [...apDevices].sort((a, b) => (reportSafeNumber(b.tx_rate) + reportSafeNumber(b.rx_rate)) - (reportSafeNumber(a.tx_rate) + reportSafeNumber(a.rx_rate)))
  const topSTAs = [...staDevices].sort((a, b) => (reportSafeNumber(b.tx_rate) + reportSafeNumber(b.rx_rate)) - (reportSafeNumber(a.tx_rate) + reportSafeNumber(a.rx_rate)))
  const weakSTAs = [...staDevices].filter(device => reportSafeNumber(device.signal) < 0 && (!device.status || device.status === 'online')).sort((a, b) => reportSafeNumber(a.signal) - reportSafeNumber(b.signal))

  const metrics = `
    <div class="report-metric-grid">
      ${rateCard('TX')}
      ${rateCard('RX')}
      ${reportMetricCard('Metric coverage', reportPercent(coverage.coverage_pct), `${reportInteger(coverage.metrics_devices)} with status · ${reportInteger(coverage.missing_metrics)} missing`, reportSafeNumber(coverage.coverage_pct) >= 95 ? 'good' : 'warning')}
      ${reportMetricCard(legacy ? 'Saved average signal' : 'Average STA signal', reportSafeNumber(summary.avg_signal) < 0 ? `${reportSafeNumber(summary.avg_signal).toFixed(0)} dBm` : 'No sample', `${reportInteger(coverage.signal_samples)} signal samples`, reportSafeNumber(signal.poor) > 0 ? 'warning' : 'good')}
    </div>
  `

  const platformRows = Array.isArray(data.platforms) ? data.platforms : Object.entries(data.platform_breakdown || {}).map(([key, value]) => ({ key, ...value }))
  const platformTable = platformRows.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">Platform</th><th data-sort-type="text">Metric</th><th data-sort-type="number">APs</th><th data-sort-type="number">STAs</th><th data-sort-type="number">TX</th><th data-sort-type="number">RX</th><th data-sort-type="number">Avg signal</th><th data-sort-type="number">Poor / no signal</th></tr></thead>
    <tbody>${platformRows.map(platform => `<tr><td><strong>${escapeHTML(platform.name || reportPlatformLabel(platform.key))}</strong></td><td>${escapeHTML(formatMetricName(platform.metric_type || 'unknown'))}</td><td data-sort-value="${reportSafeNumber(platform.ap_count)}">${reportInteger(platform.ap_count)}</td><td data-sort-value="${reportSafeNumber(platform.sta_count)}">${reportInteger(platform.sta_count)}</td>${reportRateCell(platform, 'tx_rate')}${reportRateCell(platform, 'rx_rate')}<td data-sort-value="${reportSafeNumber(platform.avg_signal)}">${reportSafeNumber(platform.avg_signal) < 0 ? `${reportInteger(platform.avg_signal)} dBm` : '—'}</td><td data-sort-value="${reportSafeNumber(platform.poor) + reportSafeNumber(platform.no_signal)}"><span class="${reportSafeNumber(platform.poor) + reportSafeNumber(platform.no_signal) > 0 ? 'report-value-bad' : ''}">${reportInteger(platform.poor)} / ${reportInteger(platform.no_signal)}</span></td></tr>`).join('')}</tbody></table>
  `) : reportEmptyState('No platform metrics', 'No platform aggregate rows were captured.', 'performance')

  const riskTable = capacityRisk.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">AP</th><th data-sort-type="ip">IP</th><th data-sort-type="text">Site</th><th data-sort-type="number">Clients</th><th data-sort-type="number">Measured</th><th data-sort-type="number">Poor</th><th data-sort-type="number">Poor %</th><th data-sort-type="number">TX</th><th data-sort-type="number">RX</th></tr></thead>
    <tbody>${capacityRisk.map(device => `<tr><td><strong>${escapeHTML(device.hostname || device.ip || 'Unknown')}</strong></td><td data-sort-value="${escapeAttr(device.ip || '')}">${escapeHTML(device.ip || '—')}</td><td>${escapeHTML(device.site || 'Unassigned')}</td><td data-sort-value="${reportSafeNumber(device.client_count)}">${reportInteger(device.client_count)}</td><td data-sort-value="${reportSafeNumber(device.measured_clients)}">${reportInteger(device.measured_clients)}</td><td data-sort-value="${reportSafeNumber(device.poor_clients)}"><span class="report-value-bad">${reportInteger(device.poor_clients)}</span></td><td data-sort-value="${reportSafeNumber(device.poor_pct)}"><span class="report-value-bad">${reportPercent(device.poor_pct)}</span></td>${reportRateCell(device, 'tx_rate')}${reportRateCell(device, 'rx_rate')}</tr>`).join('')}</tbody></table>
  `) : reportEmptyState('No capacity-risk APs', 'No AP had at least 20% poor measured subscriber signals.', 'performance')

  const missingTable = missing.length ? reportTableWrap(`
    <table class="report-table report-sortable"><thead><tr><th data-sort-type="text">Device</th><th data-sort-type="ip">IP</th><th data-sort-type="text">Role</th><th data-sort-type="text">Site</th><th data-sort-type="text">Inventory status</th></tr></thead>
    <tbody>${missing.map(device => `<tr><td><strong>${escapeHTML(device.hostname || device.ip || 'Unknown')}</strong></td><td data-sort-value="${escapeAttr(device.ip || '')}">${escapeHTML(device.ip || '—')}</td><td>${device.is_sta ? 'STA' : 'AP'}</td><td>${escapeHTML(device.site || 'Unassigned')}</td><td>${reportStatusPill(device.status)}</td></tr>`).join('')}</tbody></table>
  `) : reportEmptyState(missingCount ? 'Details unavailable' : 'Complete metric coverage', missingCount ? 'This snapshot contains only the missing count.' : 'Every inventory device had a status snapshot.', 'performance')

  const weakTable = weakSTAs.length ? performanceDeviceTable(weakSTAs, 'STA', 'reportWeakTable', pending) : reportEmptyState('No measured STA signal', 'No subscriber signal samples were present.', 'performance')
  const tabset = `
    <div class="report-tabset">
      <div class="report-tabs" role="tablist">
        <button type="button" class="report-tab active" data-report-tab="performance-aps" aria-selected="true">APs <span>${apDevices.length}</span></button>
        <button type="button" class="report-tab" data-report-tab="performance-stas" aria-selected="false">STAs <span>${staDevices.length}</span></button>
        <button type="button" class="report-tab" data-report-tab="performance-weak" aria-selected="false">Weakest signal <span>${weakSTAs.length}</span></button>
        <button type="button" class="report-tab" data-report-tab="performance-risk" aria-selected="false">Capacity risk <span>${reportInteger(riskCount)}</span></button>
        <button type="button" class="report-tab" data-report-tab="performance-missing" aria-selected="false">Missing metrics <span>${reportInteger(missingCount)}</span></button>
      </div>
      <div data-report-panel="performance-aps">${performanceDeviceTable(topAPs, 'AP', 'reportAPTable', pending)}</div>
      <div class="hidden" data-report-panel="performance-stas">${performanceDeviceTable(topSTAs, 'STA', 'reportStaTable', pending)}</div>
      <div class="hidden" data-report-panel="performance-weak">${weakTable}</div>
      <div class="hidden" data-report-panel="performance-risk">${storedRowsNote(capacityRisk.length, riskCount, 'APs at risk')}${riskTable}</div>
      <div class="hidden" data-report-panel="performance-missing">${storedRowsNote(missing.length, missingCount, 'devices without metrics')}${missingTable}</div>
    </div>
  `

  return `
    ${reportMetaStrip(data, [['Inventory split', `${reportInteger(summary.inventory_ap_count || summary.ap_count)} APs · ${reportInteger(summary.inventory_sta_count || summary.sta_count)} STAs`]])}
    ${notes.length ? `<div class="report-legacy-note">${escapeHTML(notes.join(' '))}</div>` : ''}
    ${metrics}
    ${reportSection(Object.hasOwn(data, 'throughput_history') ? 'Captured throughput history' : 'Current throughput history', legacy ? '' : 'Traffic counters only. Station counters fill gaps in AP totals.', '<div id="reportThroughputNote" class="report-chart-note"></div><div id="reportThroughputChart" class="throughput-chart-container"><div class="chart-loading"><span class="report-loading-ring"></span><span>Rendering captured history…</span></div></div>', 'report-section-chart')}
    <div class="report-two-column report-platform-grid">
      ${reportSection('Subscriber signal distribution', 'Signal quality and stations without a reading at capture.', reportSignalDistribution(signal))}
      ${reportSection('Platform performance', legacy ? 'Original rate totals and labels at capture.' : 'Traffic where measured, otherwise reported AP capacity.', platformTable)}
    </div>
    ${reportSection('Site performance', legacy ? 'Captured rates may include both traffic and capacity.' : 'Traffic and device status by site. Devices without a snapshot count as unknown.', reportSiteSummaryTable(sites, { metrics: true, rf: true, rates: true }))}
    ${reportSection('Device-level performance', legacy ? 'Original device rates and signal readings at capture.' : 'Station receive level first. AP RX marks an uplink fallback. Each platform lists the type of TX and RX rates.', tabset, 'report-section-performance')}
  `
}

function reportSpreadCell(issue, side, threshold) {
  const spread = measuredSpread(issue, side)
  if (spread == null) return '<td data-sort-value="">—</td>'
  return `<td data-sort-value="${spread}" class="${spread > threshold ? 'report-value-bad' : ''}">${reportInteger(spread)} dB</td>`
}

function reportAddressCell(ip) {
  return `<td data-sort-value="${escapeAttr(ip || '')}">${escapeHTML(ip || '—')}</td>`
}

function formatChainReport(data) {
  const summary = data.summary || {}
  const coverage = data.coverage || {}
  const issues = Array.isArray(data.issues) ? data.issues : []
  const threshold = reportSafeNumber(summary.threshold_db, 5)
  const total = reportSafeNumber(summary.total_issues, issues.length)
  const matches = data.report_version === 2 ? matchingChainCopies(issues) : 0
  const note = matches
    ? `<div class="report-legacy-note">${reportInteger(matches)} ${matches === 1 ? 'device finding matches' : 'device findings match'} a peer’s MAC, band and AP chain values. The original count includes both rows.</div>` : ''
  const metrics = `
    <div class="report-metric-grid">
      ${reportMetricCard('Threshold', `${threshold} dB`, 'Maximum acceptable chain spread', 'neutral')}
      ${reportMetricCard('Total findings', reportInteger(total), `${reportInteger(summary.device_issues)} device · ${reportInteger(summary.peer_issues)} peer`, total > 0 ? 'warning' : 'good')}
      ${reportMetricCard('Both sides affected', reportInteger(summary.both_issues), `${reportInteger(summary.ap_only_issues)} AP-only · ${reportInteger(summary.sta_only_issues)} STA-only`, reportSafeNumber(summary.both_issues) > 0 ? 'bad' : 'neutral')}
      ${reportMetricCard('Metric coverage', reportPercent(coverage.coverage_pct), `${reportInteger(coverage.metrics_devices)} of ${reportInteger(coverage.inventory_devices)} inventory devices`, reportSafeNumber(coverage.coverage_pct) >= 95 ? 'good' : 'warning')}
    </div>
  `
  const table = issues.length ? reportTableWrap(`
    <table class="report-table report-sortable report-table-dense"><thead><tr><th data-sort-type="text">Scope</th><th data-sort-type="text">Band</th><th data-sort-type="text">Device / link</th><th data-sort-type="ip">Affected IP</th><th data-sort-type="text">Parent AP</th><th data-sort-type="text">Site</th><th data-sort-type="text">Side</th><th data-sort-type="number">STA spread</th><th data-sort-type="number">AP spread</th><th data-sort-type="number">Max spread</th><th data-sort-type="text">STA chains</th><th data-sort-type="text">AP chains</th></tr></thead>
    <tbody>${issues.map(issue => {
      const chains = values => Array.isArray(values) && values.length ? escapeHTML(values.join(' / ')) : '—'
      const side = issue.mismatch_side === 'ap_only' ? 'AP only' : issue.mismatch_side === 'sta_only' ? 'STA only' : issue.mismatch_side === 'both' ? 'Both sides' : formatMetricName(issue.mismatch_side || issue.scope)
      return `<tr>
        <td>${escapeHTML(formatMetricName(issue.scope || '—'))}</td>
        <td>${escapeHTML(issue.band || '—')}</td>
        <td><strong>${escapeHTML(issue.hostname || issue.ip || issue.mac || 'Unknown')}</strong></td>
        ${reportAddressCell(issue.affected_ip || issue.ip || issue.parent_ip)}
        <td>${escapeHTML(issue.parent_hostname || issue.parent_ip || '—')}</td>
        <td>${escapeHTML(issue.site || 'Unassigned')}</td>
        <td><span class="report-diagnostic-pill">${escapeHTML(side)}</span></td>
        ${reportSpreadCell(issue, 'sta', threshold)}
        ${reportSpreadCell(issue, 'ap', threshold)}
        <td data-sort-value="${reportSafeNumber(issue.spread_db)}"><strong class="report-value-bad">${reportInteger(issue.spread_db)} dB</strong></td>
        <td class="report-mono">${chains(issue.sta_chains)}</td>
        <td class="report-mono">${chains(issue.ap_chains)}</td>
      </tr>`
    }).join('')}</tbody></table>
  `, 'report-table-wrap-tall') : reportEmptyState('No chain imbalance found', `No device or peer-side chain spread exceeded ${threshold} dB.`, 'chain')
  return `${reportMetaStrip(data, [['Threshold', `${threshold} dB`]])}${note}${metrics}${reportSection('Ranked chain findings', 'Largest spread first. A dash means fewer than two chains were recorded on that side.', table, 'report-section-diagnostic')}`
}

function formatRxMismatchReport(data) {
  const summary = data.summary || {}
  const coverage = data.coverage || {}
  const issues = Array.isArray(data.issues) ? data.issues : []
  const threshold = reportSafeNumber(summary.threshold_db, 8)
  const total = reportSafeNumber(summary.total_issues, issues.length)
  const metrics = `
    <div class="report-metric-grid">
      ${reportMetricCard('Threshold', `${threshold} dB`, 'Maximum AP/STA RX disagreement', 'neutral')}
      ${reportMetricCard('Mismatched links', reportInteger(total), 'Ranked by absolute RX delta', total > 0 ? 'warning' : 'good')}
      ${reportMetricCard('STA RX stronger', reportInteger(summary.sta_stronger_issues), `${reportInteger(summary.ap_stronger_issues)} links favor AP RX`, 'neutral')}
      ${reportMetricCard('Metric coverage', reportPercent(coverage.coverage_pct), `${reportInteger(coverage.metrics_devices)} of ${reportInteger(coverage.inventory_devices)} inventory devices`, reportSafeNumber(coverage.coverage_pct) >= 95 ? 'good' : 'warning')}
    </div>
  `
  const table = issues.length ? reportTableWrap(`
    <table class="report-table report-sortable report-table-dense">
      <thead><tr>
        <th data-sort-type="text">Band</th><th data-sort-type="text">STA</th>
        <th data-sort-type="ip">Affected IP</th><th data-sort-type="text">AP</th>
        <th data-sort-type="ip">AP IP</th><th data-sort-type="text">Site</th>
        <th data-sort-type="number">STA RX</th><th data-sort-type="number">AP RX</th>
        <th data-sort-type="number">Delta</th><th data-sort-type="text">Stronger side</th>
      </tr></thead>
      <tbody>${issues.map(issue => `<tr>
        <td>${escapeHTML(issue.band || '—')}</td>
        <td><strong>${escapeHTML(issue.sta_hostname || issue.sta_ip || issue.mac || 'Unknown')}</strong></td>
        ${reportAddressCell(issue.affected_ip || issue.sta_ip || issue.ap_ip)}
        <td><strong>${escapeHTML(issue.ap_hostname || issue.ap_ip || 'Unknown')}</strong></td>
        ${reportAddressCell(issue.ap_ip)}
        <td>${escapeHTML(issue.site || 'Unassigned')}</td>
        <td data-sort-value="${reportSafeNumber(issue.sta_rx)}">${reportInteger(issue.sta_rx)} dBm</td>
        <td data-sort-value="${reportSafeNumber(issue.ap_rx)}">${reportInteger(issue.ap_rx)} dBm</td>
        <td data-sort-value="${reportSafeNumber(issue.delta_db)}"><strong class="report-value-bad">${reportInteger(issue.delta_db)} dB</strong></td>
        <td><span class="report-diagnostic-pill">${issue.stronger_side === 'ap_rx' ? 'AP RX' : issue.stronger_side === 'sta_rx' ? 'STA RX' : 'Equal'}</span></td>
      </tr>`).join('')}</tbody>
    </table>
  `, 'report-table-wrap-tall') : reportEmptyState('No RX mismatch found', `No AP/STA receive-level delta exceeded ${threshold} dB.`, 'rx_mismatch')
  return `${reportMetaStrip(data, [['Threshold', `${threshold} dB`]])}${metrics}${reportSection('Ranked receive-level mismatches', 'Largest difference first. Affected IP uses the station address when available, then the AP address.', table, 'report-section-diagnostic')}`
}

// Store listener for re-renders
store.on(() => {
  updateCounts()

  const badge = document.getElementById('userBadge')
  if (badge) {
    badge.textContent = store.user ? store.user.username : 'not signed in'
  }
  
  document.querySelectorAll('.header-tabs a').forEach(a => {
    const active = a.dataset.page === store.currentPage
    a.classList.toggle('active', active)
    if (active) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  })
  
  // The column can change the number of lines per device. Save the scroll
  // position before the browser clamps it to a newly shortened document.
  const detailPanel = document.getElementById('detailPanel')
  const dashboard = ['dashboard', 'devices'].includes(store.currentPage)
  if (!dashboard) radioWindow.clear()
  else if (!store.selectedDevice) radioWindow.select(null)
  const wasHidden = detailPanel.classList.contains('hidden')
  const changed = detailPanel.dataset.deviceId !== String(store.selectedDevice)
  const y = dashboard ? window.scrollY : 0

  if (store.selectedDevice && (dashboard || ['associations', 'drilldown'].includes(store.currentPage))) {
    const device = store.getDeviceById(store.selectedDevice)
    if (device) {
      detailPanel.dataset.deviceId = device.id
      renderDeviceDetail(detailPanel, device)
      detailPanel.classList.remove('hidden')
    } else {
      detailPanel.classList.add('hidden')
    }
  } else if (!['associations', 'drilldown'].includes(store.currentPage)) {
    // Don't auto-hide on associations/drilldown - let manual close handle it
    detailPanel.classList.add('hidden')
  }
  const hidden = detailPanel.classList.contains('hidden')
  if (dashboard && (wasHidden !== hidden || (!hidden && changed))) updateDashboardSelection(y)
  refreshVirtualRowClasses()
  updateBulkToolbar()
})

function navigateToPage(page, section) {
  store.clearBulkSelection()
  document.getElementById('bulkToolbar')?.classList.add('hidden')
  store.set({ currentPage: page, selectedDevice: null })
  renderCurrentPage(section)
}

document.querySelectorAll('.header-tabs a[data-page], .sidebar-link[data-page]').forEach(link => {
  link.addEventListener('click', event => {
    event.preventDefault()
    navigateToPage(link.dataset.page)
  })
})

// Logout
document.getElementById('logoutBtn')?.addEventListener('click', async () => {
  ws.disconnect()
  
  try {
    await api.logout()
  } catch (e) {
    // Clear local state even if the server is temporarily unreachable.
  }
  forceClientLogout('Signed out')
})

// Status filter toggles
function syncStatusBadgeClasses() {
  ;['filterOnline', 'filterOffline', 'filterUnknown'].forEach(id => {
    const input = document.getElementById(id)
    if (!input) return
    const label = input.closest('.status-badge')
    if (!label) return
    const checked = !!input.checked
    label.classList.toggle('active', checked)
    label.classList.toggle('inactive', !checked)
  })
}

// Ensure the status filter inputs reflect the *actual* applied filter state.
// Some browsers restore checkbox state on reload; our filter defaults are in JS.
function applyStatusFiltersToUI() {
  const mapping = {
    filterOnline: 'online',
    filterOffline: 'offline',
    filterUnknown: 'unknown'
  }

  Object.entries(mapping).forEach(([inputId, key]) => {
    const input = document.getElementById(inputId)
    if (!input) return
    input.checked = !!store.filters?.[key]
  })

  syncStatusBadgeClasses()
}

;['filterOnline', 'filterOffline', 'filterUnknown'].forEach(id => {
  const el = document.getElementById(id)
  if (el) {
    el.addEventListener('change', e => {
      const status = id.replace('filter', '').toLowerCase()
      const filters = { ...store.filters, [status]: e.target.checked }
      store.set({ filters })

      // Keep the header badges visually in sync with the applied filters.
      applyStatusFiltersToUI()
      renderCurrentPage()
      renderTree()
    })
  }
})

// Initialize badge highlight state on initial load
applyStatusFiltersToUI()

// Header search with in-view highlighting and navigation
const searchInput = document.getElementById('searchInput')
const searchInfo = document.getElementById('searchInfo')
let searchDebounce = null
let searchMatches = []  // Array of matched element IDs
let currentMatchIndex = -1
let hiddenSearchMatchCount = 0

function deviceMatchesHeaderSearch(device, query) {
  if (device.telemetryd) return taranaMatches(device, query)
  const hostname = (device.hostname || '').toLowerCase()
  const ip = (device.ip_address || '').toLowerCase()
  const mac = (device.mac || '').toLowerCase()
  const product = (device.product || device.model || '').toLowerCase()
  return hostname.includes(query) || ip.includes(query) || mac.includes(query) || product.includes(query)
}

function performSearch() {
  const query = (searchInput?.value || '').trim().toLowerCase()
  searchMatches = []
  currentMatchIndex = -1
  hiddenSearchMatchCount = 0
  
  // Clear all highlights
  document.querySelectorAll('.search-highlight').forEach(el => el.classList.remove('search-highlight'))
  document.querySelectorAll('.search-current').forEach(el => el.classList.remove('search-current'))
  
  if (!query) {
    if (searchInfo) searchInfo.textContent = ''
    // Header search temporarily reveals its target in the host tree. When the
    // query is cleared, restore the independent sidebar tree filter.
    if (store.currentPage === 'dashboard' || store.currentPage === 'devices') {
      renderTree(store.treeFilter || '')
    }
    return
  }
  
  // Find matches based on current page
  const page = store.currentPage
  
  if (page === 'dashboard' || page === 'devices') {
    // Search only devices the current Dashboard scope/status filters can reveal.
    // Keep track of inventory matches hidden by those filters so the UI does not
    // claim a navigable match and then fail to scroll to it.
    // Match the table, including visible stations whose AP is hidden.
    const candidates = store.filteredDevices
    const candidateIds = new Set(candidates.map(d => d.id))
    candidates.forEach(d => {
      if (deviceMatchesHeaderSearch(d, query)) {
        searchMatches.push({ type: 'device', id: d.id, device: d })
      }
    })
    store.browseDevices.forEach(d => {
      if (!candidateIds.has(d.id) && deviceMatchesHeaderSearch(d, query)) {
        hiddenSearchMatchCount++
      }
    })
  } else if (page === 'topology') {
    // Topology view - search all devices, will highlight cards/chips
    store.devices.forEach(d => {
      const hostname = (d.hostname || '').toLowerCase()
      const ip = (d.ip_address || '').toLowerCase()
      
      if (hostname.includes(query) || ip.includes(query)) {
        searchMatches.push({ type: 'device', id: d.id, device: d, isSTA: !!d.parent_id })
      }
    })
  } else if (page === 'map') {
    getMapFilteredDevices()
      .filter(d => Number.isFinite(Number(d.gps_lat)) && Number.isFinite(Number(d.gps_lon)))
      .forEach(d => {
        if (deviceMatchesHeaderSearch(d, query)) {
          searchMatches.push({ type: 'device', id: d.id, device: d })
        }
      })
  } else if (page === 'drilldown') {
    // Drilldown view - search ONLY the currently displayed drilldown table rows
    // (not the full device inventory).
    const tbody = document.getElementById('drilldownBody')
    const rows = tbody ? Array.from(tbody.querySelectorAll('tr[data-id]')) : []
    rows.forEach(row => {
      const text = (row.innerText || row.textContent || '').toLowerCase()
      if (!text.includes(query)) return
      const id = parseInt(row.dataset.id || '', 10)
      if (Number.isNaN(id)) return
      const device = store.getDeviceById(id) || store.devices.find(d => d && d.id === id)
      if (device) searchMatches.push({ type: 'device', id: device.id, device })
    })
  }
  
  // Update search info
  updateSearchInfo()
  
  // If we have matches, highlight the first one
  if (searchMatches.length > 0) {
    currentMatchIndex = 0
    highlightCurrentMatch()
  }
}

function updateSearchInfo() {
  if (!searchInfo) return
  
  if (searchMatches.length === 0) {
    const query = (searchInput?.value || '').trim()
    if (query && hiddenSearchMatchCount > 0) {
      searchInfo.textContent = `${hiddenSearchMatchCount} ${hiddenSearchMatchCount === 1 ? 'match' : 'matches'} hidden by filters`
    } else {
      searchInfo.textContent = query ? 'No matches' : ''
    }
    searchInfo.className = 'search-info' + (query ? ' no-matches' : '')
  } else {
    searchInfo.textContent = `${currentMatchIndex + 1} of ${searchMatches.length}`
    searchInfo.className = 'search-info has-matches'
  }
}

function highlightCurrentMatch() {
  // Remove current highlight from all
  document.querySelectorAll('.search-current').forEach(el => el.classList.remove('search-current'))
  document.querySelectorAll('.search-highlight').forEach(el => el.classList.remove('search-highlight'))
  
  if (currentMatchIndex < 0 || currentMatchIndex >= searchMatches.length) return
  
  const match = searchMatches[currentMatchIndex]
  const page = store.currentPage
  
  if (match?.type === 'device') {
    const deviceId = match.id
    const device = match.device
    
    if (page === 'dashboard' || page === 'devices') {
      // Expand the real parent for nested STAs. Managed STAs are root nodes.
      if (device.parent_id && !device.managed) {
        store.treeExpanded[device.parent_id] = true
      }

      // Selection updates the detail pane. Rebuild the host tree after selection
      // so its selected state is current and so a header search can temporarily
      // reveal a target hidden by the independent sidebar text filter.
      store.set({ selectedDevice: deviceId })
      renderTree('')

      // Highlight the tree entry without competing with the table's page scroll.
      const treeNode = document.querySelector(`.tree-node[data-id="${deviceId}"]`)
      if (treeNode) {
        const content = treeNode.querySelector('.tree-node-content')
        content?.classList.add('search-highlight')
        content?.classList.add('search-current')
        const tree = treeNode.closest('.sidebar-tree')
        if (tree && content) {
          const bounds = tree.getBoundingClientRect()
          const row = content.getBoundingClientRect()
          if (row.top < bounds.top || row.bottom > bounds.bottom) {
            tree.scrollTop += row.top - bounds.top - (tree.clientHeight - row.height) / 2
          }
        }
      }
      
      scrollToDevice(deviceId)
    } else if (page === 'topology') {
      // Find the card or STA chip
      if (device.parent_id) {
        // It's a STA - find the chip
        const chip = document.querySelector(`.topo-sta-chip[data-id="${deviceId}"]`)
        if (chip) {
          chip.classList.add('search-highlight')
          chip.classList.add('search-current')
          chip.scrollIntoView({ behavior: 'smooth', block: 'center' })
        } else {
          // Chip might be in a card that's not showing offline - highlight parent card
          const parentCard = document.querySelector(`.topo-card[data-id="${device.parent_id}"]`)
          if (parentCard) {
            parentCard.classList.add('search-highlight')
            parentCard.classList.add('search-current')
            parentCard.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }
      } else {
        // It's an AP - find the card
        const card = document.querySelector(`.topo-card[data-id="${deviceId}"]`)
        if (card) {
          card.classList.add('search-highlight')
          card.classList.add('search-current')
          card.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      }
    } else if (page === 'map') {
      focusMapDevice(deviceId)
    } else if (page === 'drilldown') {
      // Find and highlight the drilldown row
      const row = document.querySelector(`#drilldownBody tr[data-id="${deviceId}"]`)
      if (row) {
        row.classList.add('search-highlight')
        row.classList.add('search-current')
        row.scrollIntoView({ behavior: 'smooth', block: 'center' })
        
        // Also select the device
        store.set({ selectedDevice: deviceId })
        
        // Show detail panel
        const detailPanel = document.getElementById('detailPanel')
        if (device && detailPanel) {
          renderDeviceDetail(detailPanel, device)
          detailPanel.classList.remove('hidden')
        }
      }
    }
  } else if (match instanceof Element) {
    // Legacy DOM element handling
    if (match.classList.contains('tree-node')) {
      match.querySelector('.tree-node-content')?.classList.add('search-current')
    } else {
      match.classList.add('search-current')
    }
    match.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  
  updateSearchInfo()
}

function searchNext() {
  if (searchMatches.length === 0) return
  currentMatchIndex = (currentMatchIndex + 1) % searchMatches.length
  highlightCurrentMatch()
}

function searchPrev() {
  if (searchMatches.length === 0) return
  currentMatchIndex = (currentMatchIndex - 1 + searchMatches.length) % searchMatches.length
  highlightCurrentMatch()
}

searchInput?.addEventListener('input', () => {
  clearTimeout(searchDebounce)
  searchDebounce = setTimeout(performSearch, 150)
})

searchInput?.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    searchInput.value = ''
    performSearch()
  } else if (e.key === 'Enter' || e.key === 'ArrowDown') {
    e.preventDefault()
    searchNext()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    searchPrev()
  }
})

// Search navigation buttons
document.getElementById('searchNext')?.addEventListener('click', searchNext)
document.getElementById('searchPrev')?.addEventListener('click', searchPrev)

// Both table renderers and the tree use the same Focus settings. Remember
// the dashboard position while the operator reviews just the hidden radios.
let dashboardScrollBeforeReview = 0
store.subscribe((newState, oldState) => {
  const changedView = newState.reviewingHiddenRadios !== oldState.reviewingHiddenRadios
  if (changedView) {
    applyStatusFiltersToUI()
    if (treeSearch) treeSearch.value = store.treeFilter
  }
  if (newState.currentPage !== oldState.currentPage) {
    renderTree(store.treeFilter)
    setTimeout(performSearch, 50)
    return
  }
  if (!['dashboard', 'devices'].includes(newState.currentPage)) return
  const changedScope = newState.dashboardInclusions !== oldState.dashboardInclusions ||
    newState.hiddenRadioIds !== oldState.hiddenRadioIds
  if (changedView || (changedScope && newState.devicesVersion === oldState.devicesVersion)) {
    if (changedView && newState.reviewingHiddenRadios) dashboardScrollBeforeReview = window.scrollY
    renderTree(store.treeFilter)
    renderDevices(document.getElementById('app'))
    if (changedView) window.scrollTo(0, newState.reviewingHiddenRadios ? 0 : dashboardScrollBeforeReview)
  }
  if (searchInput?.value.trim() && (changedView || changedScope || newState.filters !== oldState.filters)) {
    clearTimeout(searchDebounce)
    searchDebounce = setTimeout(performSearch, 0)
  }
})

// Tree search
const treeSearch = document.getElementById('treeSearch')
let treeSearchDebounce = null
treeSearch?.addEventListener('input', () => {
  clearTimeout(treeSearchDebounce)
  treeSearchDebounce = setTimeout(() => {
    const filter = treeSearch.value.trim().toLowerCase()
    store.set({ treeFilter: filter })
    renderTree(filter)
    if (['dashboard', 'devices'].includes(store.currentPage)) window.scrollTo(0, 0)
    // Re-render map if on map page
    if (store.currentPage === 'map') {
      initMap()
    }
  }, 200)
})

// Add device modal
let pmpTimer
let pmpRequest = 0
async function refreshPMP(user = store.user) {
  if (!user || store.user !== user) return
  clearTimeout(pmpTimer)
  const request = ++pmpRequest
  let feed
  try {
    feed = await api.inventory('cambium')
  } catch {
    feed = { revision: 'unavailable', devices: store.pmp.devices.map(d => ({
      id:d.id, ap_id:d.ap_id, parent_id:d.parent_id, role:d.role, platform:d.platform, family:d.family,
      hostname:d.hostname, product:d.product, ip_address:d.ip_address, mac:d.mac, last_seen:d.last_seen,
      status:'unknown', status_reason:'WaveControl unavailable'
    })) }
  }
  if (!user || store.user !== user || request !== pmpRequest) return
  pmpTimer = setTimeout(() => refreshPMP(user), 30000)
  const previous = store.pmp.devices
  if (JSON.stringify(previous) === JSON.stringify(feed.devices)) return
  const changed = previous.length !== feed.devices.length || feed.devices.some((d,i) =>
    ['id','hostname','status','frequency','ip_address','parent_id','gps_lat','gps_lon'].some(k=>d[k]!==previous[i][k]))
  const selected = store.selectedDevice
  store.set({pmp: {...feed,devices:refreshTaranaRows(previous,feed.devices)}})
  radioWindow.refresh('cambium')
  if (selected < 0 && !store.getDeviceById(selected)) document.getElementById('detailPanel')?.classList.add('hidden')
  if (changed) renderTree(store.treeFilter)
  if (store.currentPage === 'drilldown') renderDrilldownBody()
  if (changed && store.currentPage === 'map') initMap()
  if (['dashboard','devices'].includes(store.currentPage)) {
    if (changed) renderDevices(document.getElementById('app'))
    else {
      for (const d of feed.devices) refreshDeviceTableRow(d.id)
      scheduleDashboardOrderUpdate()
    }
  }
  if (store.currentPage === 'associations') {
    if (Boolean(previous.length) !== Boolean(feed.devices.length)) renderCurrentPage()
    else if (window.assocCurrentTab === 'cambium') renderAssociationsContent()
  }
}

function setupDiscovery(modal,bulk) {
  const prefix = bulk ? 'bulkAdd' : 'addDevice'
  const platform = modal.querySelector('.discovery-platform')
  const secret = modal.querySelector('.pmp-community')
  const button = modal.querySelector('.btn-primary')
  const title = modal.querySelector('h3')
  const subtitle = modal.querySelector('.modal-subtitle')
  const original = {title:title.textContent,subtitle:subtitle.textContent,button:button.textContent}
  const user = document.getElementById(prefix+'User')
  const pass = document.getElementById(prefix+'Pass')
  const fields = bulk ? [user.closest('.modal-section')] : [user.parentElement,pass.parentElement,modal.querySelector('.modal-callout')]
  function select(edit) {
    const pmp = platform.querySelector(':checked').value === 'cambium'
    for (const field of fields) field.classList.toggle('hidden',pmp)
    secret.parentElement.classList.toggle('hidden',!pmp)
    platform.classList.toggle('hidden',Boolean(edit))
    if (!pmp) secret.value = ''
    else { user.value = ''; pass.value = '' }
    secret.placeholder = edit ? 'Leave blank to keep the saved community' : 'Read-only SNMPv2c community'
    title.textContent = edit ? 'Edit Cambium AP' : original.title
    subtitle.textContent = edit ? 'Changing the IP requires the community for the new address.'
      : pmp ? 'PMP and ePMP are detected automatically. Only APs are polled.' : original.subtitle
    button.textContent = edit ? 'Verify & Save' : pmp ? (bulk ? 'Add APs' : 'Add AP') : original.button
    modal.querySelector('.bulk-results')?.classList.add('hidden')
  }
  platform.onchange = () => select(null)
  secret.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); button.click() } }
  new MutationObserver(() => {
    if (modal.classList.contains('hidden')) {
      secret.value = ''
      if (modal.dataset.edit) document.getElementById('addDeviceIP').value = ''
      delete modal.dataset.edit
    }
  }).observe(modal,{attributes:true,attributeFilter:['class']})
  return (edit=null) => {
    if (button.disabled) return
    if (edit) modal.dataset.edit = edit.ap_id
    platform.querySelector(edit ? '[value=cambium]' : '[value=ubiquiti]').checked = true
    select(edit)
  }
}

async function addPMP(modal,ips,bulk) {
  const edit = modal.dataset.edit
  const secret = modal.querySelector('.pmp-community')
  const community = secret.value
  if (!edit && !community.trim()) {
    secret.focus()
    showToast('Enter the SNMP community','error')
    return
  }
  const button = modal.querySelector('.btn-primary')
  const label = button.textContent
  const results = modal.querySelector('.bulk-results')
  const target = modal.querySelector(bulk ? 'textarea' : '#addDeviceIP')
  const controls = modal.querySelectorAll('input,textarea,.btn-primary')
  controls.forEach(c=>c.disabled=true)
  if (results) { results.replaceChildren(); results.classList.remove('hidden') }
  const user = store.user
  let next=0, done=0, count=0
  const failed = []
  async function worker() {
    while (next<ips.length && user===store.user) {
      const ip = ips[next++]
      const line = document.createElement('p')
      try {
        const payload = {ip,community}
        const data = edit ? await api.patch('/cambium/'+edit,payload) : await api.post('/cambium',payload)
        count += data.subscribers
        line.textContent = `${ip} · ${data.hostname} · ${data.subscribers} subscribers`
      } catch(error) {
        failed.push(ip)
        line.className = 'error'
        line.textContent = `${ip} · ${error.message}`
        if (!bulk) showToast(error.message,'error')
      }
      results?.append(line)
      button.textContent = `Checking ${++done} / ${ips.length}`
    }
  }
  try {
    button.textContent = 'Checking APs…'
    await Promise.all(Array.from({length:Math.min(4,ips.length)},worker))
    if (user!==store.user) return
    target.value = failed.join('\n')
    if (failed.length!==ips.length) {
      await refreshPMP(user)
      showToast(`${edit?'Updated':'Added'} ${ips.length-failed.length} AP(s) · ${count} subscribers`,'success')
    }
    if (!failed.length) {
      secret.value=''
      if (!bulk) modal.classList.add('hidden')
    } else if (bulk) showToast(`${failed.length} failed. Only failed addresses remain for retry.`,'warning')
  } finally {
    controls.forEach(c=>c.disabled=false)
    button.textContent=label
  }
}

document.addEventListener('click',async event=>{
  const link=event.target.closest('[data-pmp-id],[data-pmp-edit],[data-pmp-remove]')
  if (!link) return
  const d=store.getDeviceById(Number(link.dataset.pmpId || link.dataset.pmpEdit || link.dataset.pmpRemove))
  if (d?.platform!=='cambium') return
  if (link.dataset.pmpId) return window.selectDevice(d.id)
  if (!canEditFleet() || d.role!=='ap') return
  if (link.dataset.pmpEdit) {
    if (document.getElementById('confirmAddDevice').disabled) return
    openSingleDiscovery(d)
    document.getElementById('addDeviceIP').value=d.ip_address
    addDeviceModal.classList.remove('hidden')
    return
  }
  if (await showConfirmDialog(`Stop monitoring ${d.hostname} and remove its saved community and subscriber list from WaveControl?`, {title:'Remove Cambium AP',confirmText:'Remove AP',calloutTitle:'Radio configuration will stay unchanged.'})) {
    try {
      await api.delete('/cambium/'+d.ap_id)
      await refreshPMP()
      showToast('AP removed','success')
    } catch(error) { showToast(error.message,'error') }
  }
},true)

const addDeviceModal = document.getElementById('addDeviceModal')
const openSingleDiscovery = setupDiscovery(addDeviceModal,false)
document.getElementById('btnAddDevice')?.addEventListener('click', () => {
  if (document.getElementById('confirmAddDevice').disabled) return
  openSingleDiscovery()
  addDeviceModal?.classList.remove('hidden')
  document.getElementById('addDeviceIP')?.focus()
})

document.getElementById('closeAddDevice')?.addEventListener('click', () => addDeviceModal?.classList.add('hidden'))
document.getElementById('cancelAddDevice')?.addEventListener('click', () => addDeviceModal?.classList.add('hidden'))

// Job events modal close
document.getElementById('closeJobEvents')?.addEventListener('click', () => {
  document.getElementById('jobEventsModal')?.classList.add('hidden')
})

// Enter key submits add device form
document.getElementById('addDevicePass')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    document.getElementById('confirmAddDevice')?.click()
  }
})

document.getElementById('confirmAddDevice')?.addEventListener('click', async () => {
  const ip = document.getElementById('addDeviceIP')?.value.trim()
  const username = document.getElementById('addDeviceUser')?.value.trim()
  const password = document.getElementById('addDevicePass')?.value
  
  if (!ip) {
    showToast('IP address required', 'error')
    return
  }
  
  if (addDeviceModal.querySelector('[value=cambium]:checked')) return addPMP(addDeviceModal,[ip],false)
  const btn = document.getElementById('confirmAddDevice')
  try {
    btn.disabled = true
    btn.textContent = 'Adding...'
    
    await api.addDevice(ip, username, password)
    const devices = await api.devices()
    store.set({ devices: Array.isArray(devices) ? devices : [] })
    
    addDeviceModal?.classList.add('hidden')
    showToast('Device added', 'success')
    renderTree()
    renderCurrentPage()
    
    document.getElementById('addDeviceIP').value = ''
    document.getElementById('addDeviceUser').value = ''
    document.getElementById('addDevicePass').value = ''
  } catch (e) {
    showToast('Failed: ' + e.message, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = 'Add Device'
  }
})

// Track mousedown target to prevent drag-out-close
let addDeviceMouseDownTarget = null
addDeviceModal?.addEventListener('mousedown', e => {
  addDeviceMouseDownTarget = e.target
})
addDeviceModal?.addEventListener('click', e => {
  if (e.target === addDeviceModal && addDeviceMouseDownTarget === addDeviceModal) {
    addDeviceModal.classList.add('hidden')
  }
  addDeviceMouseDownTarget = null
})

// Bulk add modal
const bulkAddModal = document.getElementById('bulkAddModal')
const openBulkDiscovery = setupDiscovery(bulkAddModal,true)
document.getElementById('btnBulkAdd')?.addEventListener('click', () => {
  if (document.getElementById('confirmBulkAdd').disabled) return
  openBulkDiscovery()
  bulkAddModal?.classList.remove('hidden')
  document.getElementById('bulkAddIPs')?.focus()
  document.getElementById('bulkAddResults')?.classList.add('hidden')
})

document.getElementById('closeBulkAdd')?.addEventListener('click', () => bulkAddModal?.classList.add('hidden'))
document.getElementById('cancelBulkAdd')?.addEventListener('click', () => bulkAddModal?.classList.add('hidden'))

document.getElementById('confirmBulkAdd')?.addEventListener('click', async () => {
  const ipsText = document.getElementById('bulkAddIPs')?.value || ''
  const username = document.getElementById('bulkAddUser')?.value.trim()
  const password = document.getElementById('bulkAddPass')?.value
  
  // Parse IPs (comma or newline separated)
  const ips = ipsText.split(/[\n,]/).map(s => s.trim()).filter(s => s)
  
  if (ips.length === 0) {
    showToast('Enter at least one IP', 'error')
    return
  }
  
  if (bulkAddModal.querySelector('[value=cambium]:checked')) return addPMP(bulkAddModal,pmpTargets(ipsText),true)
  const btn = document.getElementById('confirmBulkAdd')
  const results = document.getElementById('bulkAddResults')
  const ipsTextarea = document.getElementById('bulkAddIPs')
  
  try {
    btn.disabled = true
    btn.textContent = `Adding ${ips.length} devices...`
    results.innerHTML = '<p>Starting...</p>'
    results.classList.remove('hidden')
    
    // Start the bulk add job
    const response = await api.bulkAddDevices(ips, username, password)
    
    if (!response.job_id) {
      throw new Error('No job ID returned')
    }
    
    // Track the job - the job panel will show progress via WebSocket
    trackJob(response.job_id, 'bulk_add', [])
    
    // Set up result tracking for this specific job
    const jobResults = []
    let completed = 0
    
    // Listen for job events via existing WebSocket handler
    const handleBulkAddResult = (msg) => {
      if (msg.type === 'job_event' && msg.data?.job_id === response.job_id) {
        if (msg.data.data) {
          jobResults.push(msg.data.data)
          // Update results display
          const icon = msg.data.data.status === 'success' ? '[ok]' : '[x]'
          const cls = msg.data.data.status === 'success' ? 'success' : 'error'
          const text = msg.data.data.message || msg.data.data.hostname || msg.data.data.status
          results.innerHTML += `<div class="bulk-result ${cls}">${icon} ${escapeHTML(msg.data.data.ip)}: ${escapeHTML(text)}</div>`
        }
      }
      
      if (msg.type === 'job_progress' && msg.data?.job_id === response.job_id) {
        completed = msg.data.completed_steps || 0
        btn.textContent = `Adding... ${completed}/${ips.length}`
      }
      
      if (msg.type === 'job_update' && msg.data?.job_id === response.job_id && 
          (msg.data.status === 'completed' || msg.data.status === 'failed')) {
        // Job complete - finalize UI
        ws.off(handleBulkAddResult)
        
        const allResults = msg.data.results || jobResults
        const failures = allResults.filter(r => r.status !== 'success')
        const successes = allResults.filter(r => r.status === 'success')
        
        // Update textarea: keep only failed IPs
        if (failures.length > 0 && successes.length > 0) {
          ipsTextarea.value = failures.map(f => f.ip).join('\n')
          results.innerHTML += `<div class="bulk-info"><small>${successes.length} successful IPs removed. ${failures.length} failed - update credentials and retry.</small></div>`
        } else if (failures.length === 0) {
          ipsTextarea.value = ''
        }
        
        // Refresh device list
        api.devices().then(devices => {
          store.set({ devices: Array.isArray(devices) ? devices : [] })
          renderTree()
        })
        
        // Show toast
        if (successes.length === ips.length) {
          showToast(`Added ${successes.length}/${ips.length} devices`, 'success')
          setTimeout(() => bulkAddModal?.classList.add('hidden'), 1500)
        } else if (successes.length > 0) {
          showToast(`Added ${successes.length}/${ips.length} devices - ${failures.length} failed`, 'warning')
        } else {
          showToast(`All ${ips.length} devices failed to add`, 'error')
        }
        
        btn.disabled = false
        btn.textContent = 'Add All'
      }
    }
    
    // Subscribe to WebSocket updates
    const unsubscribe = ws.on(handleBulkAddResult)
    // Store unsubscribe for cleanup
    handleBulkAddResult.unsubscribe = unsubscribe
    
    // Clear initial "Starting..." message
    results.innerHTML = ''
    
  } catch (e) {
    results.innerHTML = `<p class="error">Error: ${escapeHTML(e.message)}</p>`
    showToast('Bulk add failed', 'error')
    btn.disabled = false
    btn.textContent = 'Add All'
  }
})

// Track mousedown target to prevent drag-out-close
let bulkAddMouseDownTarget = null
bulkAddModal?.addEventListener('mousedown', e => {
  bulkAddMouseDownTarget = e.target
})
bulkAddModal?.addEventListener('click', e => {
  // Only close if both mousedown AND click were on the backdrop
  if (e.target === bulkAddModal && bulkAddMouseDownTarget === bulkAddModal) {
    bulkAddModal.classList.add('hidden')
  }
  bulkAddMouseDownTarget = null
})

// Auth retry modal (for failed STA credentials during fanout)
const authRetryModal = document.getElementById('authRetryModal')
let authRetryDeviceIds = []

document.getElementById('closeAuthRetry')?.addEventListener('click', () => authRetryModal?.classList.add('hidden'))
document.getElementById('cancelAuthRetry')?.addEventListener('click', () => authRetryModal?.classList.add('hidden'))

let authRetryMouseDownTarget = null
authRetryModal?.addEventListener('mousedown', e => {
  authRetryMouseDownTarget = e.target
})
authRetryModal?.addEventListener('click', e => {
  if (e.target === authRetryModal && authRetryMouseDownTarget === authRetryModal) {
    authRetryModal.classList.add('hidden')
  }
  authRetryMouseDownTarget = null
})

// Show auth retry modal for devices that failed authentication
window.showAuthRetryModal = function(failedDevices) {
  if (!failedDevices || failedDevices.length === 0) return
  
  authRetryDeviceIds = failedDevices.map(d => d.device_id)
  
  // Show list of failed devices
  const deviceList = document.getElementById('authRetryDevices')
  deviceList.innerHTML = failedDevices.map(d => 
    `<div class="auth-retry-device">${escapeHTML(d.hostname || d.device_ip || 'Device ' + d.device_id)}</div>`
  ).join('')
  
  document.getElementById('authRetryInfo').textContent = 
    `${failedDevices.length} device(s) failed authentication. Enter credentials to retry:`
  
  // Clear previous results and inputs
  document.getElementById('authRetryResults')?.classList.add('hidden')
  document.getElementById('authRetryUser').value = ''
  document.getElementById('authRetryPass').value = ''
  
  authRetryModal?.classList.remove('hidden')
  document.getElementById('authRetryUser')?.focus()
}

document.getElementById('confirmAuthRetry')?.addEventListener('click', async () => {
  if (authRetryDeviceIds.length === 0) return
  
  const username = document.getElementById('authRetryUser')?.value.trim()
  const password = document.getElementById('authRetryPass')?.value
  const force = document.getElementById('authRetryForce')?.checked
  
  if (!username) {
    showToast('Username required', 'error')
    return
  }
  
  const btn = document.getElementById('confirmAuthRetry')
  const results = document.getElementById('authRetryResults')
  
  try {
    btn.disabled = true
    btn.textContent = `Retrying ${authRetryDeviceIds.length} devices...`
    results.innerHTML = '<p>Processing...</p>'
    results.classList.remove('hidden')
    
    const response = await api.retryUpgradeWithCredentials(authRetryDeviceIds, username, password, force)
    
    // Show results
    const failures = response.results.filter(r => r.status !== 'success' && r.status !== 'skipped')
    const successes = response.results.filter(r => r.status === 'success')
    const authFailures = response.results.filter(r => r.status === 'auth_failed')
    
    let html = response.results.map(r => {
      const icon = r.status === 'success' ? '[ok]' : r.status === 'skipped' ? '[-]' : '[x]'
      const cls = r.status === 'success' ? 'success' : r.status === 'skipped' ? 'warning' : 'error'
      return `<div class="bulk-result ${cls}">${icon} ${escapeHTML(r.hostname || r.device_ip || 'Device ' + r.device_id)}: ${escapeHTML(r.message || r.status)}</div>`
    }).join('')
    
    results.innerHTML = html
    
    // If still have auth failures, update the list
    if (authFailures.length > 0) {
      authRetryDeviceIds = authFailures.map(d => d.device_id)
      showToast(`${successes.length} succeeded, ${authFailures.length} still failing auth`, 'warning')
    } else if (successes.length > 0) {
      showToast(`Retry completed: ${successes.length} succeeded`, 'success')
      setTimeout(() => authRetryModal?.classList.add('hidden'), 2000)
    } else {
      showToast('Retry failed - check credentials', 'error')
    }
    
  } catch (e) {
    results.innerHTML = `<p class="error">Error: ${escapeHTML(e.message)}</p>`
    showToast('Retry failed', 'error')
  } finally {
    btn.disabled = false
    btn.textContent = 'Retry with Credentials'
  }
})

// Upgrade modal
const upgradeModal = document.getElementById('upgradeModal')
let upgradeDeviceId = null
let upgradeDeviceParentId = null

document.getElementById('closeUpgrade')?.addEventListener('click', () => upgradeModal?.classList.add('hidden'))
document.getElementById('cancelUpgrade')?.addEventListener('click', () => upgradeModal?.classList.add('hidden'))

window.refreshDevice = async function(deviceId) {
  try {
    await api.refreshDevice(deviceId)
    showToast('Device refreshed', 'success')
  } catch (e) {
    showToast('Refresh failed: ' + e.message, 'error')
  }
}

window.rebootDevice = async function(deviceId) {
  const device = store.devices.find(d => d.id === deviceId)
  if (!device) return

  const name = device.hostname || device.ip_address || device.mac || 'device'
  const platform = String(device.platform || device.flavor || 'unknown').toUpperCase()
  const ok = await showConfirmDialog(
    `WaveControl will send the platform-specific reboot command directly to ${name}.\n\nPlatform/flavor: ${platform}`,
    {
      title: `Reboot ${name}?`,
      eyebrow: 'Remote device action',
      confirmText: 'Reboot device',
      tone: 'warning',
      calloutTitle: 'The device and connected subscribers may briefly go offline.'
    }
  )
  if (!ok) return

  try {
    const resp = await api.rebootDevice(deviceId)
    const apiUsed = resp?.api ? ` via ${resp.api}` : ''
    showToast(`Reboot initiated${apiUsed}`, 'success')

    const newDevices = store.devices.map(d => {
      if (d.id !== deviceId) return d
      return {
        ...d,
        status: 'unknown',
        db_status: 'unknown',
        status_reason: 'reboot_requested',
        db_status_reason: 'reboot_requested',
        online: false
      }
    })
    store.set({ devices: newDevices })
  } catch (e) {
    showToast('Reboot failed: ' + e.message, 'error')
  }
}

window.learnReplacementMAC = async function(deviceId) {
  const device = store.devices.find(d => d.id === deviceId)
  if (!device) return

  try {
    let mismatch = device.identity_mismatch
    try {
      mismatch = await api.deviceIdentityMismatch(deviceId)
    } catch (e) {
      showToast('No captured replacement MAC yet. Refresh the device first.', 'warning')
      await api.refreshDevice(deviceId)
      return
    }

    const observed = Array.isArray(mismatch?.observed_macs) ? mismatch.observed_macs : []
    if (observed.length === 0) {
      showToast('No observed replacement MAC recorded. Refresh the device first.', 'warning')
      return
    }

    let selectedMac = observed[0]
    if (observed.length > 1) {
      const entered = await showInputDialog({
        title: 'Select the replacement MAC',
        eyebrow: 'Device identity repair',
        message: `WaveControl observed multiple MAC addresses at the device IP:\n${observed.join('\n')}`,
        label: 'MAC address to learn',
        value: observed[0],
        placeholder: 'aa:bb:cc:dd:ee:ff',
        required: true,
        confirmText: 'Use this MAC',
        helpText: 'Choose only the address that belongs to the physical replacement radio.',
        validate: value => /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(value.trim()) || 'Enter a valid six-octet MAC address.'
      })
      if (!entered) return
      selectedMac = entered.trim()
    }

    const expected = mismatch.expected_mac || device.mac || 'unknown'
    const observedIP = mismatch.observed_ip || device.ip_address || 'unknown'
    const role = String(device.role || (device.parent_id ? 'sta' : 'ap')).toLowerCase()
    const isAP = role === 'ap'
    const roleLabel = isAP ? 'AP' : 'STA'
    const reason = isAP ? 'ap_replaced' : 'sta_replaced'
    const actionCopy = isAP
      ? 'This will replace the AP inventory MAC, update child station parent references, clear mac_mismatch, and audit the change.'
      : 'This will replace the station inventory MAC, keep the AP association unchanged, clear mac_mismatch, and audit the change.'
    const ok = await showConfirmDialog(
      `Expected/current MAC: ${expected}\nObserved at ${observedIP}: ${selectedMac}\n\n${actionCopy}`,
      {
        title: `Learn replacement MAC for this ${roleLabel}?`,
        eyebrow: 'Device identity repair',
        confirmText: 'Learn replacement MAC',
        tone: 'warning',
        calloutTitle: 'This changes the authoritative inventory identity.'
      }
    )
    if (!ok) return

    const resp = await api.learnDeviceMAC(deviceId, selectedMac, reason)

    const newDevices = store.devices.map(d => {
      if (d.id !== deviceId) return d
      return {
        ...d,
        mac: resp.new_mac || selectedMac,
        status: 'unknown',
        db_status: 'unknown',
        status_reason: '',
        db_status_reason: '',
        identity_mismatch: null,
        online: false
      }
    })
    store.set({ devices: newDevices })
    showToast(`Replacement MAC learned: ${resp.old_mac} → ${resp.new_mac}`, 'success')
    await refreshDevices()
    store.set({ selectedDevice: deviceId })
  } catch (e) {
    showToast('Learn replacement MAC failed: ' + e.message, 'error')
  }
}


window.updateDeviceAlerting = async function(deviceId, patch) {
  const device = store.devices.find(d => d.id === deviceId)
  if (!device) return
  try {
    const resp = await api.updateDeviceAlerting(deviceId, patch)
    const updated = resp?.device || { id: deviceId, ...patch }
    Object.assign(device, updated)
    Object.assign(radioWindow.display(device),updated)
    store.set({ devices: store.devices })
    updateDetailPanel(device)
    await refreshAlertNavBadge()
    const msg = Object.prototype.hasOwnProperty.call(patch, 'alertable')
      ? (patch.alertable ? 'Device marked alertable' : 'Device marked not alertable')
      : (patch.clear_silence ? 'Alert silence cleared' : 'Device alert silence updated')
    showToast(msg, 'success')
  } catch (e) {
    showToast('Alerting update failed: ' + e.message, 'error')
    await refreshDevices()
  }
}

window.editDeviceAlertNotes = async function(deviceId) {
  const device = store.devices.find(d => d.id === deviceId)
  if (!device) return
  const notes = await showInputDialog({
    title: 'Edit device alert notes',
    eyebrow: 'Alert context',
    message: 'These notes appear with device alerting controls and help operators understand exceptions or escalation details.',
    label: 'Operator notes',
    value: radioWindow.display(device).alert_notes || '',
    placeholder: 'Add maintenance, escalation, or customer-impact context…',
    multiline: true,
    rows: 6,
    confirmText: 'Save notes',
    helpText: 'Leave blank to remove the current notes.'
  })
  if (notes === null) return
  await window.updateDeviceAlerting(deviceId, { alert_notes: notes })
}

window.selectDevice = function(deviceId) {
  const device = store.getDeviceById(deviceId)
  if (!device) return
  
  if (store.currentPage === 'drilldown' && device.id < 0) {
    store.set({selectedDevice:deviceId})
    return
  }
  // If it's a STA and we're not on the right page, switch to dashboard
  if (!['dashboard', 'devices', 'associations'].includes(store.currentPage)) {
    store.set({ currentPage: 'dashboard' })
    renderCurrentPage()
  }
  
  // Expand parent tree node if this is a STA
  if (device.parent_id) {
    store.treeExpanded[device.parent_id] = true
  }
  
  // Select the device
  store.set({ selectedDevice: deviceId })
  
  if (['dashboard', 'devices'].includes(store.currentPage)) {
    scrollToDevice(deviceId)
    return
  }
  setTimeout(() => {
    const row = document.querySelector(`tr[data-id="${deviceId}"], .tree-node[data-id="${deviceId}"]`)
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, 100)
}

window.showUpgradeModal = async function(deviceId) {
  const device = store.devices.find(d => d.id === deviceId)
  if (!device) return
  
  upgradeDeviceId = deviceId
  upgradeDeviceParentId = device.parent_id
  
  // Show/hide fanout option for APs
  const fanoutOption = document.getElementById('upgradeFanoutOption')
  if (fanoutOption) {
    fanoutOption.style.display = device.parent_id ? 'none' : 'block'
    document.getElementById('upgradeFanout').checked = false
  }
  
  // Show device info
  document.getElementById('upgradeInfo').innerHTML = `
    <div><strong>${escapeHTML(device.hostname || device.ip_address)}</strong></div>
    <div>Current: ${escapeHTML(device.firmware_version || device.firmware || 'Unknown')}</div>
    <div>Flavor: ${escapeHTML(device.flavor || 'Unknown')}</div>
  `
  
  // Load firmware versions (grouped by version, auto-selects correct file per device flavor)
  const select = document.getElementById('upgradeSelect')
  select.innerHTML = '<option>Loading...</option>'
  
  try {
    const versions = await api.firmwareVersions()
    const deviceFlavor = (device.flavor || '').toLowerCase()
    const devicePlatform = (device.platform || '').toLowerCase()
    
    // Filter to versions that have firmware for this device's flavor or platform
    const matching = versions.filter(v => {
      // Check if this version has the device's flavor
      const hasFlavor = v.flavors?.some(f => f.toLowerCase() === deviceFlavor)
      // Or matching platform (for mixed equipment upgrades)
      const hasPlatform = v.platform?.toLowerCase() === devicePlatform
      return hasFlavor || (devicePlatform && hasPlatform)
    })
    
    if (matching.length === 0) {
      select.innerHTML = `<option value="">No firmware for ${escapeHTML(device.flavor || 'unknown flavor')}</option>`
    } else {
      select.innerHTML = matching.map(v => {
        const flavorList = v.flavors?.join(', ') || v.platform || ''
        return `<option value="${escapeAttr(v.version)}" title="Available for: ${escapeAttr(flavorList)}">${escapeHTML(v.version)} (${escapeHTML(v.platform || 'unknown')})</option>`
      }).join('')
      
      // Hide warning - version-based selection handles equipment differences automatically
      const warningEl = document.getElementById('upgradeWarning')
      if (warningEl) {
        warningEl.classList.add('hidden')
      }
    }
  } catch (e) {
    console.error('Firmware versions error:', e)
    select.innerHTML = '<option value="">Error loading firmware</option>'
  }
  
  document.getElementById('upgradeProgress').classList.add('hidden')
  upgradeModal?.classList.remove('hidden')
}

document.getElementById('confirmUpgrade')?.addEventListener('click', async () => {
  if (!upgradeDeviceId) return
  
  const firmware = document.getElementById('upgradeSelect')?.value
  const force = document.getElementById('upgradeForce')?.checked
  const fanout = document.getElementById('upgradeFanout')?.checked && !upgradeDeviceParentId
  
  const btn = document.getElementById('confirmUpgrade')
  
  try {
    btn.disabled = true
    btn.textContent = 'Starting...'
    
    // Use async job system with firmware version - backend resolves correct file per device
    const jobType = fanout ? 'fanout_upgrade' : 'upgrade'
    await startTrackedJob(jobType, [upgradeDeviceId], { 
      firmware_version: firmware, 
      force 
    })
    
    // Close modal - progress shown in job panel
    upgradeModal?.classList.add('hidden')
    updateJobBadge()
    
  } catch (e) {
    showToast('Failed to start upgrade: ' + e.message, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = 'Upgrade'
  }
})

let upgradeMouseDownTarget = null
upgradeModal?.addEventListener('mousedown', e => {
  upgradeMouseDownTarget = e.target
})
upgradeModal?.addEventListener('click', e => {
  if (e.target === upgradeModal && upgradeMouseDownTarget === upgradeModal) {
    upgradeModal.classList.add('hidden')
  }
  upgradeMouseDownTarget = null
})

// Detail panel close - use closest() to handle clicks on button or its children
document.getElementById('detailPanel')?.addEventListener('click', e => {
  if (e.target.closest('.panel-close') || e.target.closest('.detail-close')) {
    e.stopPropagation()
    store.set({ selectedDevice: null })
    document.getElementById('detailPanel')?.classList.add('hidden')
  }
})

// Network health check
let networkOk = true
async function checkNetwork() {
  const banner = document.getElementById('networkBanner')
  const result = await api.ping()
  
  // Auth failure is handled by api.ping() which will reload the page
  if (result.status === 401) return
  
  if (result.ok) {
    if (!networkOk) {
      networkOk = true
      banner?.classList.add('hidden')
      if (store.user) {
        const devices = await api.devices()
        store.set({ devices: Array.isArray(devices) ? devices : [] })
        renderTree()
        renderCurrentPage()
      }
    }
  } else {
    // Show appropriate error message
    let msg = 'Server not responding'
    if (result.network) {
      msg = 'Network connection unavailable'
    } else if (result.status === 429) {
      msg = 'Rate limit exceeded - too many requests'
    } else if (result.status === 503) {
      msg = 'Server unavailable - service may be restarting'
    } else if (result.error) {
      msg = result.error
    } else if (result.status) {
      msg = `Server error (${result.status})`
    }
    
    if (banner) {
      banner.textContent = msg
      banner.classList.remove('hidden')
    }
    networkOk = false
  }
}

// Poll for updates (fallback when WebSocket is stale or disconnected).
// IMPORTANT: This must not reset virtual scroll or steal focus on large installs.
let pollingIndex = false
async function pollDevices() {
  if (!store.user || !networkOk || inventoryState !== 'ready') return

  if (api.windowed) {
    if (pollingIndex || document.hidden) return
    const signal = inventoryRequest.signal
    pollingIndex = true
    try {
      const devices = await api.devices(signal)
      if (signal.aborted || !store.user || !Array.isArray(devices)) return
      const next = refreshTaranaRows(store.devices,devices)
      const selected = store.selectedDevice
      store.set({devices:next,...(selected > 0 && !next.some(d=>d.id===selected) ? {selectedDevice:null} : {})})
      renderTree()
      if (store.currentPage === 'map') initMap()
      if (['dashboard','devices'].includes(store.currentPage)) {
        renderDevices(document.getElementById('app'))
        radioWindow.refresh()
      }
    } catch (err) {
      if (!signal.aborted) console.warn('Could not refresh radio index',err)
    } finally { pollingIndex = false }
    return
  }

  // If WebSocket is connected and we have seen realtime updates recently,
  // skip polling entirely to avoid disruptive full refreshes.
  const wsOpen = ws?.socket && ws.socket.readyState === WebSocket.OPEN
  const forceFullReconcile = !lastFullReconcileAt || (Date.now() - lastFullReconcileAt) >= FORCE_FULL_RECONCILE_MS
  if (!forceFullReconcile && wsOpen && lastRealtimeUpdateAt && (Date.now() - lastRealtimeUpdateAt) < 45000) {
    return
  }

  try {
    const signal = inventoryRequest.signal
    const devices = await api.devices(signal)
    if (signal.aborted || !Array.isArray(devices)) return

    const current = store.devices || []

    // First load - do a normal render.
    if (current.length === 0) {
      store.set({ devices })
      renderTree()
      if (['dashboard', 'devices'].includes(store.currentPage)) {
        renderCurrentPage()
      }
      updateCounts()
      lastFullReconcileAt = Date.now()
      scheduleAssociationsRefresh('pollDevices:firstload')
      return
    }

    // Merge by id to preserve object identity (prevents virtual scroll reset).
    const currentById = new Map(current.map(d => [d.id, d]))
    const seen = new Set()
    let added = 0
    let hierarchyChanged = false
    let needsReindex = false

    // For non-virtual table mode we may need to update specific rows.
    const rowPatches = []

    for (const d of devices) {
      if (!d || d.id === undefined || d.id === null) continue
      const c = currentById.get(d.id)
      if (!c) {
        added++
        continue
      }
      seen.add(d.id)

      // A full snapshot can also clear a parent or site. Apply these changes
      // to the same objects used by the tree and the sorted table.
      const patch = {}
      for (const field of ['parent_id', 'managed', 'hostname', 'site_name']) {
        if ((d[field] ?? null) !== (c[field] ?? null)) {
          patch[field] = d[field] ?? null
          hierarchyChanged = true
        }
      }

      for (const field of remoteSignalFields) {
        if ((d[field] ?? null) !== (c[field] ?? null)) patch[field] = d[field] ?? null
      }

      const fields = [
        'online','status','status_reason','db_status','db_status_reason','last_error',
        'peer_count','temperature','cpu','ram',
        'signal_60ghz','capacity_60ghz','signal_5ghz','capacity_5ghz','signal_per_chain',
        'signal_ltu','capacity_ltu','signal_airmax',
        'firmware','firmware_version',
        'ip_address','mac','product','model','ssid',
        'distance','rate_type','tx_rate','rx_rate','link_score'
      ]
      for (const f of fields) {
        if (d[f] !== undefined && c[f] !== d[f]) {
          patch[f] = d[f]
          if (f === 'ip_address' || f === 'mac') needsReindex = true
        }
      }

      // Include nested objects when provided (detail panel correctness).
      if (d.radio_60ghz && c.radio_60ghz !== d.radio_60ghz) patch.radio_60ghz = d.radio_60ghz
      if (d.radio_5ghz && c.radio_5ghz !== d.radio_5ghz) patch.radio_5ghz = d.radio_5ghz
      if (d.radio_ltu && c.radio_ltu !== d.radio_ltu) patch.radio_ltu = d.radio_ltu
      if (d.config && c.config !== d.config) patch.config = d.config

      if (Object.keys(patch).length > 0) {
        Object.assign(c, patch)
        if (shouldUseVirtualTable()) {
          wsBatcher.add(c.id, patch)
        } else {
          rowPatches.push({ id: c.id, ip: c.ip_address, patch })
        }

        if (store.selectedDevice && c.id === store.selectedDevice) {
          updateDetailPanel(c)
        }
      }
    }

    const removed = current.length - seen.size

    // If the list membership changed, reconcile once (preserving existing objects where possible).
    if (added > 0 || removed > 0 || current.length !== devices.length) {
      const newList = []
      for (const d of devices) {
        if (!d || d.id === undefined || d.id === null) continue
        const c = currentById.get(d.id)
        newList.push(c || d)
      }

      // Preserve scroll + focused input during the one-time rebuild.
      const rerender = ['dashboard','devices'].includes(store.currentPage)
      let activeId = null
      let selStart = null
      let selEnd = null
      if (rerender) {
        const active = document.activeElement
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
          activeId = active.id || null
          try { selStart = active.selectionStart; selEnd = active.selectionEnd } catch {}
        }
      }

      store.set({ devices: newList })
      if (hierarchyChanged || added > 0 || removed > 0) renderTree()
      if (rerender) {
        renderCurrentPage()
        if (activeId) {
          const el = document.getElementById(activeId)
          if (el) {
            el.focus()
            if (selStart !== null && selEnd !== null) {
              try { el.setSelectionRange(selStart, selEnd) } catch {}
            }
          }
        }
      }
      updateCounts()
      lastFullReconcileAt = Date.now()
      scheduleAssociationsRefresh('pollDevices:reconcile')
      return
    }

    if (needsReindex || hierarchyChanged) store.reindexDevices()

    if (!shouldUseVirtualTable() && rowPatches.length > 0) {
      rowPatches.forEach(rp => updateDeviceRow(rp.id, rp.ip, rp.patch))
    }

    if (hierarchyChanged) {
      renderTree()
      if (['dashboard', 'devices'].includes(store.currentPage)) renderCurrentPage()
    }

    updateCounts()
    lastFullReconcileAt = Date.now()
    if (rowPatches.length > 0 || hierarchyChanged || forceFullReconcile) {
      scheduleAssociationsRefresh('pollDevices:patch')
    }
  } catch (e) {
    // Ignore poll errors
  }
}

// Start polling
checkNetwork()
setInterval(checkNetwork, 5000)
setInterval(pollDevices, 30000)
setInterval(runSyncWatchdog, AUTH_SYNC_CHECK_MS)

// ===== Context Menu =====
const contextMenu = document.getElementById('contextMenu')
let contextDeviceId = null
let contextTargetRow = null

function clearContextTarget() {
  if (contextTargetRow) {
    contextTargetRow.classList.remove('context-menu-target')
    contextTargetRow = null
  }
}

document.addEventListener('contextmenu', e => {
  const row = e.target.closest('tr[data-id]')
  if (!row || !contextMenu || Number(row.dataset.id) < 0) return
  
  // Don't show context menu on drilldown page
  if (store.currentPage === 'drilldown') return
  
  e.preventDefault()
  
  // Clear previous target
  clearContextTarget()
  
  // Highlight the target row
  contextTargetRow = row
  row.classList.add('context-menu-target')
  
  contextDeviceId = parseInt(row.dataset.id)
  
  const device = store.devices.find(d => d.id === contextDeviceId)
  if (!device) return
  
  const visibility = contextMenu.querySelector('[data-action="dashboard-visibility"]')
  visibility.classList.toggle('hidden', !row.closest('.devices-split-view'))
  visibility.textContent = dashboardVisibilityLabel()

  // Show/hide fanout option for APs only
  const fanoutItem = contextMenu.querySelector('[data-action="fanout"]')
  if (fanoutItem) {
    fanoutItem.style.display = device.parent_id ? 'none' : 'block'
  }

  // Show/hide ultra debug option for devices that have an IP (directly queried devices and
  // any devices we might directly target for actions like firmware upgrade).
  const ultraItem = contextMenu.querySelector('[data-action="ultra-debug"]')
  if (ultraItem) {
    const hasIP = !!device.ip_address
    ultraItem.style.display = hasIP ? 'block' : 'none'
    ultraItem.textContent = device.ultra_debug ? 'Disable Ultra Debug' : 'Enable Ultra Debug'
  }
  
  // Use clientX/Y for fixed positioning (viewport-relative)
  // Also check bounds so menu doesn't go off-screen
  let x = e.clientX
  let y = e.clientY
  
  // Temporarily show to measure
  contextMenu.style.visibility = 'hidden'
  contextMenu.classList.remove('hidden')
  const menuRect = contextMenu.getBoundingClientRect()
  
  // Adjust if menu would go off right edge
  if (x + menuRect.width > window.innerWidth) {
    x = window.innerWidth - menuRect.width - 5
  }
  // Adjust if menu would go off bottom edge
  if (y + menuRect.height > window.innerHeight) {
    y = window.innerHeight - menuRect.height - 5
  }
  
  contextMenu.style.left = x + 'px'
  contextMenu.style.top = y + 'px'
  contextMenu.style.visibility = 'visible'
})

document.addEventListener('click', () => {
  contextMenu?.classList.add('hidden')
  clearContextTarget()
})

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && contextMenu && !contextMenu.classList.contains('hidden')) {
    contextMenu.classList.add('hidden')
    clearContextTarget()
  }
})

contextMenu?.querySelectorAll('.context-item').forEach(item => {
  item.addEventListener('click', async () => {
    if (!contextDeviceId) return
    
    const action = item.dataset.action
    const device = store.devices.find(d => d.id === contextDeviceId)
    if (!device) return
    
    switch (action) {
      case 'dashboard-visibility':
        changeDashboardVisibility([contextDeviceId])
        break

      case 'refresh':
        try {
          await api.refreshDevice(contextDeviceId)
          showToast('Refreshing...', 'info')
        } catch (e) {
          showToast('Refresh failed', 'error')
        }
        break
        
      case 'upgrade':
        if (window.showUpgradeModal) window.showUpgradeModal(contextDeviceId)
        break
        
      case 'fanout':
        if (window.showUpgradeModal) {
          window.showUpgradeModal(contextDeviceId)
          setTimeout(() => {
            const fanoutCb = document.getElementById('upgradeFanout')
            if (fanoutCb) fanoutCb.checked = true
          }, 100)
        }
        break
        
      case 'copy-ip':
        if (device.ip_address) {
          navigator.clipboard.writeText(device.ip_address)
          showToast('IP copied', 'success')
        }
        break
        
      case 'copy-mac':
        if (device.mac) {
          navigator.clipboard.writeText(device.mac)
          showToast('MAC copied', 'success')
        }
        break
        
      case 'copy-firmware':
        const fw = device.firmware_version || device.firmware || ''
        if (fw) {
          navigator.clipboard.writeText(fw)
          showToast('Firmware copied', 'success')
        } else {
          showToast('No firmware info', 'error')
        }
        break
        
      case 'backup':
        try {
          await startTrackedJob('backup', [contextDeviceId], {})
          showToast('Backup started', 'success')
          updateJobBadge()
        } catch (e) {
          showToast('Backup failed: ' + e.message, 'error')
        }
        break
        
      case 'restore':
        showToast('Select a backup file from the Config page', 'info')
        store.set({ currentPage: 'config' })
        renderCurrentPage()
        break
        
      case 'reboot':
        await window.rebootDevice(contextDeviceId)
        break
        
      case 'open-ui':
        if (device.ip_address) {
			window.open(`/api/wavecontrol/open-ui?device_id=${encodeURIComponent(device.id)}`, '_blank')
        }
        break

      case 'ultra-debug':
      // Ultra Debug requires an IP address so we can bind capture to a host
      if (!device.ip_address) {
        showToast('This device does not have an IP address to enable Ultra Debug.', 'error')
        break
      }
      const enable = !device.ultra_debug
      try {
        // Enable/disable for device ID (if present) and the host IP
        if (contextDeviceId) {
          await api.setUltraDebugDevice(contextDeviceId, enable)
        }
        await api.setUltraDebugHost(device.ip_address, enable)
        await refreshUltraDebugBadge()
        showToast(enable ? 'Ultra Debug enabled' : 'Ultra Debug disabled', 'success')
      } catch (err) {
        showToast('Failed to toggle Ultra Debug: ' + (err.message || err), 'error')
      }
      break
      case 'delete':
        if (await showConfirmDialog(
          `The inventory record for ${device.hostname || device.ip_address || 'this device'} will be permanently removed.`,
          {
            title: 'Delete device?',
            eyebrow: 'Inventory deletion',
            confirmText: 'Delete device',
            tone: 'danger',
            calloutTitle: 'Polling history and device relationships may no longer be available.'
          }
        )) {
          try {
            await api.deleteDevice(contextDeviceId)
            const devices = await api.devices()
            store.set({ devices, selectedDevice: null })
            renderTree()
            renderCurrentPage()
            showToast('Device deleted', 'success')
          } catch (e) {
            showToast('Delete failed', 'error')
          }
        }
        break
    }
    
    contextMenu?.classList.add('hidden')
    clearContextTarget()
  })
})

// ===== Bulk Actions =====
const bulkToolbar = document.getElementById('bulkToolbar')

function getSelectedDeviceIds() {
  return store.bulkSelectedDeviceIds.map(id => Number(id)).filter(id => Number.isFinite(id))
}

function dashboardVisibilityLabel() {
  return store.reviewingHiddenRadios ? 'Restore to dashboard' : 'Hide from dashboard'
}

function changeDashboardVisibility(ids) {
  if (!ids.length || !['dashboard', 'devices'].includes(store.currentPage)) return
  store.setRadiosHidden(ids, !store.reviewingHiddenRadios)
}

const bulkVisibility = document.getElementById('bulkDashboardVisibility')
bulkVisibility.addEventListener('click', () => changeDashboardVisibility(getSelectedDeviceIds()))

function updateBulkToolbar() {
  const selected = getSelectedDeviceIds()
  const count = selected.length
  document.querySelectorAll('.device-table tbody input[type="checkbox"][data-id]').forEach(cb => {
    cb.checked = store.isBulkSelected(cb.dataset.id)
  })
  
  if (count > 0) {
    bulkToolbar?.classList.remove('hidden')
    bulkVisibility.classList.toggle('hidden', !['dashboard', 'devices'].includes(store.currentPage))
    bulkVisibility.textContent = dashboardVisibilityLabel()
    const countEl = document.getElementById('bulkSelectedCount')
    if (countEl) countEl.textContent = count
  } else {
    bulkToolbar?.classList.add('hidden')
  }
}

// Listen for checkbox changes
document.addEventListener('change', e => {
  if (e.target.matches('.device-table input[type="checkbox"][data-id]')) {
    store.setBulkSelected(e.target.dataset.id, e.target.checked)
    updateBulkToolbar()
  }
})

document.getElementById('bulkCancel')?.addEventListener('click', () => {
  store.clearBulkSelection()
  updateBulkToolbar()
})

function resetBatchConfigForm() {
  ;['cfgSSID', 'cfgChannel', 'cfgPower', 'cfgPassword'].forEach(id => {
    const checkbox = document.getElementById(id)
    if (checkbox) checkbox.checked = false
  })
  ;['cfgSSIDValue', 'cfgChannelValue', 'cfgPowerValue', 'cfgPasswordValue'].forEach(id => {
    const input = document.getElementById(id)
    if (input) input.value = ''
  })
  document.getElementById('batchConfigResults')?.replaceChildren()
}

function openBatchConfigForDevices(deviceIds, preselect = true) {
  const roles = store.user?.roles || []
  if (!roles.includes('editor') && !roles.includes('administrator')) {
    showToast('Batch configuration requires editor access', 'error')
    return
  }

  const select = document.getElementById('batchDevices')
  if (!select) return

  const ids = Array.from(new Set((deviceIds || []).map(Number).filter(Number.isFinite)))
  select.replaceChildren()
  ids.forEach(id => {
    const device = store.getDeviceById(id)
    if (!device) return
    const option = document.createElement('option')
    option.value = String(id)
    option.selected = preselect
    option.textContent = device.hostname || device.ip_address || device.mac || `Device ${id}`
    select.appendChild(option)
  })

  resetBatchConfigForm()
  openModalElement('batchConfigModal')
}

function openBatchConfigForSelection() {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  openBatchConfigForDevices(ids, true)
}

document.getElementById('bulkConfig')?.addEventListener('click', openBatchConfigForSelection)

document.getElementById('confirmBatchConfig')?.addEventListener('click', async () => {
  const button = document.getElementById('confirmBatchConfig')
  const select = document.getElementById('batchDevices')
  const resultHost = document.getElementById('batchConfigResults')
  const ids = Array.from(select?.selectedOptions || []).map(option => Number(option.value)).filter(Number.isFinite)
  if (ids.length === 0) {
    showToast('Select at least one target device', 'error')
    return
  }
  const changes = {}
  if (document.getElementById('cfgSSID')?.checked) {
    const value = document.getElementById('cfgSSIDValue')?.value || ''
    const byteLength = new TextEncoder().encode(value).length
    if (!value.trim()) { showToast('SSID cannot be empty', 'error'); return }
    if (byteLength > 32) { showToast('SSID must be at most 32 bytes', 'error'); return }
    changes.ssid = value
  }
  if (document.getElementById('cfgChannel')?.checked) {
    const value = Number(document.getElementById('cfgChannelValue')?.value)
    if (!Number.isInteger(value) || value <= 0) { showToast('Enter a positive integer channel', 'error'); return }
    changes.channel = value
  }
  if (document.getElementById('cfgPower')?.checked) {
    const value = Number(document.getElementById('cfgPowerValue')?.value)
    if (!Number.isFinite(value)) { showToast('Enter a valid TX power', 'error'); return }
    changes.tx_power = value
  }
  if (document.getElementById('cfgPassword')?.checked) {
    const value = document.getElementById('cfgPasswordValue')?.value || ''
    if (!value || value.length > 4096) { showToast(value ? 'Password is too long' : 'Password cannot be empty', 'error'); return }
    changes.password = value
  }
  if (Object.keys(changes).length === 0) {
    showToast('Enable at least one configuration change', 'error')
    return
  }
  button.disabled = true
  if (resultHost) resultHost.textContent = `Applying changes to ${ids.length} device${ids.length === 1 ? '' : 's'}...`
  try {
    const response = await api.batchConfig(ids, changes)
    const results = Array.isArray(response?.results) ? response.results : []
    if (resultHost) {
      resultHost.replaceChildren()
      results.forEach(result => {
        const row = document.createElement('div')
        row.className = `batch-result ${result.status === 'success' ? 'success' : 'failed'}`
        const device = store.getDeviceById(result.device_id)
        const name = device?.hostname || device?.ip_address || `Device ${result.device_id}`
        row.textContent = result.status === 'success' ? `${name}: applied` : `${name}: ${result.error || 'failed'}`
        resultHost.appendChild(row)
      })
    }
    const succeeded = results.filter(result => result.status === 'success').map(result => Number(result.device_id))
    await Promise.allSettled(succeeded.map(id => api.refreshDevice(id)))
    const failed = results.length - succeeded.length
    showToast(failed === 0 ? `Configuration applied to ${succeeded.length} device${succeeded.length === 1 ? '' : 's'}` : `Configuration applied to ${succeeded.length}; ${failed} failed`, failed === 0 ? 'success' : 'warning')
  } catch (e) {
    if (resultHost) resultHost.textContent = 'Batch configuration failed: ' + e.message
    showToast('Batch configuration failed: ' + e.message, 'error')
  } finally {
    button.disabled = false
  }
})

document.getElementById('bulkRefresh')?.addEventListener('click', async () => {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  
  showToast(`Refreshing ${ids.length} devices...`, 'info')
  
  for (const id of ids) {
    try {
      await api.refreshDevice(id)
    } catch (e) {
      // Continue on error
    }
  }
  
  setTimeout(async () => {
    const devices = await api.devices()
    store.set({ devices })
    renderTree()
    renderCurrentPage()
    showToast('Refresh complete', 'success')
  }, 2000)
})

document.getElementById('bulkUpgrade')?.addEventListener('click', async () => {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  
  // Get firmware list
  let firmware
  try {
    firmware = await api.firmwareList()
  } catch (e) {
    showToast('Failed to load firmware list', 'error')
    return
  }
  
  if (!firmware || firmware.length === 0) {
    showToast('No firmware files available', 'error')
    return
  }
  
  // For bulk, use auto-selection (empty firmware = auto-select by flavor).
  // Choosing the safer option still starts the job with normal version checks.
  const force = await showConfirmDialog(
    `WaveControl will auto-select firmware by device flavor for ${ids.length} selected device${ids.length === 1 ? '' : 's'}.`,
    {
      title: 'Force firmware upgrade?',
      eyebrow: 'Bulk upgrade options',
      confirmText: 'Force upgrade',
      cancelText: 'Use normal checks',
      tone: 'warning',
      calloutTitle: 'Forced mode also upgrades devices already on the selected version.'
    }
  )
  
  try {
    // Use async job system for bulk upgrades
    await startTrackedJob('bulk_upgrade', ids, { force })
    updateJobBadge()
  } catch (e) {
    showToast('Failed to start bulk upgrade: ' + e.message, 'error')
  }
})

document.getElementById('bulkBackup')?.addEventListener('click', async () => {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  
  try {
    await startTrackedJob('backup', ids, { include_config: true })
    updateJobBadge()
  } catch (e) {
    showToast('Failed to start backup: ' + e.message, 'error')
  }
})


document.getElementById('bulkMarkAlertable')?.addEventListener('click', async () => {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  try {
    await api.bulkUpdateDeviceAlerting(ids, { alertable: true, clear_silence: true })
    const idSet = new Set(ids)
    store.devices.forEach(d => {
      if (idSet.has(d.id)) {
        d.alertable = true
        d.alert_silenced_until = null
      }
    })
    store.set({ devices: store.devices })
    renderCurrentPage()
    showToast(`Marked ${ids.length} device${ids.length === 1 ? '' : 's'} alertable`, 'success')
  } catch (e) {
    showToast('Bulk alerting update failed: ' + e.message, 'error')
  }
})

document.getElementById('bulkMuteAlerts')?.addEventListener('click', async () => {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  const choice = await showInputDialog({
    title: 'Mute alerts for selected devices',
    eyebrow: 'Bulk alert policy',
    message: `Apply an alert silence to ${ids.length} selected device${ids.length === 1 ? '' : 's'}. Enter 0 to mark them not alertable until changed manually.`,
    label: 'Mute duration in hours',
    value: '24',
    inputType: 'number',
    min: 0,
    required: true,
    confirmText: 'Apply alert policy',
    helpText: 'Fractional hours are allowed. A value of 0 is persistent, not a timed mute.',
    validate: value => {
      const hours = Number(value)
      return (Number.isFinite(hours) && hours >= 0) || 'Enter a non-negative number of hours.'
    }
  })
  if (choice === null) return
  const hours = Number(choice)
  if (!Number.isFinite(hours) || hours < 0) {
    showToast('Enter a valid hour count', 'error')
    return
  }
  const patch = hours === 0 ? { alertable: false } : { silence_seconds: Math.round(hours * 3600) }
  try {
    const resp = await api.bulkUpdateDeviceAlerting(ids, patch)
    const resultDevices = (resp?.results || []).filter(r => r.ok && r.device).map(r => r.device)
    const byID = new Map(resultDevices.map(d => [d.id, d]))
    store.devices.forEach(d => {
      const upd = byID.get(d.id)
      if (upd) Object.assign(d, upd)
    })
    if (hours === 0) {
      const idSet = new Set(ids)
      store.devices.forEach(d => { if (idSet.has(d.id)) d.alertable = false })
    }
    store.set({ devices: store.devices })
    await refreshAlertNavBadge()
    renderCurrentPage()
    showToast(hours === 0 ? `Marked ${ids.length} device${ids.length === 1 ? '' : 's'} not alertable` : `Muted ${ids.length} device${ids.length === 1 ? '' : 's'} for ${hours}h`, 'success')
  } catch (e) {
    showToast('Bulk alerting update failed: ' + e.message, 'error')
  }
})

document.getElementById('bulkDelete')?.addEventListener('click', async () => {
  const ids = getSelectedDeviceIds()
  if (ids.length === 0) return
  
  const confirmed = await showConfirmDialog(
    `${ids.length} selected inventory device${ids.length === 1 ? '' : 's'} will be permanently removed from WaveControl.`,
    {
      title: `Delete ${ids.length} device${ids.length === 1 ? '' : 's'}?`,
      eyebrow: 'Bulk inventory deletion',
      confirmText: 'Delete selected devices',
      tone: 'danger',
      calloutTitle: 'This cannot be undone from the application.'
    }
  )
  if (!confirmed) return
  
  let deleted = 0
  for (const id of ids) {
    try {
      await api.deleteDevice(id)
      deleted++
    } catch (e) {
      // Continue on error
    }
  }
  
  const devices = await api.devices()
  store.set({ devices, selectedDevice: null })
  store.clearBulkSelection()
  renderTree()
  renderCurrentPage()
  updateBulkToolbar()
  showToast(`Deleted ${deleted} devices`, 'success')
})

// ===== Scheduled Jobs =====
let jobsRequest = 0
async function loadScheduledJobs() {
  const page = document.querySelector('.scheduler-page')
  if (!page) return
  const request = ++jobsRequest
  const refresh = page.querySelector('#refreshJobs')
  const filter = page.querySelector('#jobsStatusFilter')
  refresh.disabled = true
  try {
    const jobs = await api.jobs('', 200)
    if (!page.isConnected || request !== jobsRequest) return
    const render = () => renderScheduledJobs(page, jobs || [])
    filter.onchange = render
    filter.disabled = false
    render()
  } catch (error) {
    if (!page.isConnected || request !== jobsRequest) return
    page.querySelector('#jobsList').innerHTML = `<p class="error">${escapeHTML(error.message)}</p>`
    page.querySelector('#jobCount').textContent = 'Could not load jobs'
    filter.disabled = true
  } finally {
    if (request === jobsRequest) refresh.disabled = false
  }
}

const jobLabel = type => ({ upgrade: 'Upgrade', reboot: 'Reboot', refresh: 'Refresh' })[type] || String(type || 'Job')
const editableJob = job => canEditFleet() && ['pending', 'blocked'].includes(job.status)
const activeJob = job => ['pending', 'blocked', 'running'].includes(job.status)

function renderScheduledJobs(page, allJobs) {
  const container = page.querySelector('#jobsList')
  const status = page.querySelector('#jobsStatusFilter').value
  const jobs = allJobs.filter(job => {
    if (status === 'active') return activeJob(job)
    if (status === 'done') return !activeJob(job)
    return status === 'all' || status === job.status
  })
  // Running and upcoming work first. Keep history in newest-first order.
  const rank = job => job.status === 'running' ? 0 : activeJob(job) ? 1 : 2
  jobs.sort((a, b) => rank(a) - rank(b) || (activeJob(a)
    ? Date.parse(a.next_run || a.scheduled_at) - Date.parse(b.next_run || b.scheduled_at) : 0))
  const count = allJobs.length
  page.querySelector('#jobCount').textContent = `${count === 200 ? 'Latest 200' : `${count} total`} · ${allJobs.filter(activeJob).length} active${status === 'all' ? '' : ` · ${jobs.length} shown`}`
  if (!jobs.length) {
    container.innerHTML = `<p class="empty-state">${count ? 'No jobs match this status.' : 'No scheduled jobs.'}</p>`
    return
  }

  container.innerHTML = `
    <table class="admin-table schedule-table">
      <thead><tr><th>Job</th><th>Devices</th><th>Scheduled time</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody>
        ${jobs.map(job => {
          const id = Number(job.id)
          const running = job.status === 'running'
          const targetCount = job.device_ids?.length || 0
          const params = job.parameters || {}
          const repeat = { '@hourly': 'Hourly', '@daily': 'Daily', '@weekly': 'Weekly' }[job.repeat_cron]
          return `
            <tr data-job-id="${id}">
              <td class="schedule-title">
                <strong>${escapeHTML(jobLabel(job.job_type))} #${id}</strong>
                ${params.firmware_version ? `<small>Version ${escapeHTML(params.firmware_version)}</small>` : ''}
              </td>
              <td class="schedule-count">
                ${targetCount.toLocaleString()} device${targetCount === 1 ? '' : 's'}
                ${params.fanout ? '<small>+ AP stations</small>' : ''}
              </td>
              <td class="schedule-time">
                ${escapeHTML(formatJobTime(job.scheduled_at, job.next_run))}
                ${job.repeat_cron ? `<small>${escapeHTML(repeat || `Every ${job.repeat_cron}`)}</small>` : ''}
              </td>
              <td class="schedule-status">
                <span class="job-status ${escapeAttr(job.status)}">${escapeHTML(job.status)}</span>
                ${running && job.job_type === 'upgrade' && job.total_devices ? `<small>${Number(job.completed_devices || 0)} of ${Number(job.total_devices)} processed</small>` : ''}
                ${job.error_message ? `<small class="schedule-message">${escapeHTML(job.error_message)}</small>` : ''}
              </td>
              <td>
                <div class="admin-actions">
                  <button type="button" class="btn btn-secondary btn-job-details">Details</button>
                  ${editableJob(job) ? '<button type="button" class="btn btn-secondary btn-edit-job">Edit</button>' : ''}
                  ${canEditFleet() && activeJob(job) ? '<button type="button" class="btn btn-danger btn-cancel-job">Cancel</button>' : ''}
                </div>
              </td>
            </tr>`
        }).join('')}
      </tbody>
    </table>`
  const byId = new Map(jobs.map(job => [Number(job.id), job]))
  container.onclick = event => {
    const row = event.target.closest('[data-job-id]')
    if (!row) return
    const job = byId.get(Number(row.dataset.jobId))
    if (event.target.closest('.btn-edit-job')) showJobEditModal(job)
    else if (event.target.closest('.btn-cancel-job')) cancelScheduledJob(job)
    else showJobDetailsModal(job)
  }
}

async function cancelScheduledJob(job, modal) {
  if (!canEditFleet() || !activeJob(job)) return
  const running = job.status === 'running'
  const confirmed = await showConfirmDialog(
    running ? 'The scheduler will stop sending new work to devices.' : 'The job will be cancelled before it runs.',
    {
      title: `Cancel job #${job.id}?`, eyebrow: 'Scheduler', confirmText: 'Cancel job', cancelText: 'Keep job',
      tone: 'warning', calloutTitle: running
        ? 'Devices already processing may finish their current operation.'
        : 'The job will not run at its scheduled time.'
    }
  )
  if (!confirmed) return
  try {
    await api.cancelJob(job.id)
    showToast('Job cancelled', 'success')
    if (modal) closeModalElement(modal)
    loadScheduledJobs()
  } catch (error) {
    showToast(`Could not cancel job. ${error.message}`, 'error')
  }
}

function formatJobTime(scheduledAt, nextRun) {
  const time = nextRun || scheduledAt
  if (!time) return '-'
  const d = new Date(time)
  return d.toLocaleString()
}

function showJobDetailsModal(job) {
  if (!job) return

  let modal = document.getElementById('jobDetailsModal')
  if (!modal) {
    modal = document.createElement('div')
    modal.id = 'jobDetailsModal'
    modal.className = 'modal hidden'
    modal.innerHTML = `
      <div class="modal-content modal-large job-details-shell">
        <div class="modal-header">
          <div class="modal-heading">
            <span class="modal-eyebrow">Scheduler job</span>
            <h3 id="jobDetailsTitle">Scheduled job details</h3>
            <p id="jobDetailsSubtitle" class="modal-subtitle"></p>
          </div>
          <button type="button" class="modal-close" data-wc-action="close-modal" data-modal-id="jobDetailsModal" aria-label="Close job details">&times;</button>
        </div>
        <div class="modal-body" id="jobDetailsBody"></div>
        <div class="modal-footer" id="jobDetailsFooter"></div>
      </div>
    `
    document.body.appendChild(modal)
  }

  const isCancellable = canEditFleet() && activeJob(job)
  const isEditable = editableJob(job)
  const jobID = String(job.id ?? '')
  const status = String(job.status || 'unknown')
  const typeLabel = jobLabel(job.job_type)
  const scheduled = formatJobTime(job.scheduled_at, job.next_run)

  let paramsText = ''
  try {
    paramsText = JSON.stringify(job.parameters ?? {}, null, 2)
  } catch {
    paramsText = String(job.parameters || '')
  }

  const ids = Array.isArray(job.device_ids) ? job.device_ids : []
  const devices = ids.map(id => {
    const device = store.getDeviceById(id)
    return {
      id,
      name: device?.hostname || device?.ip_address || device?.mac || `Device ${id}`,
      ip: device?.ip_address || '—',
      product: device?.product || 'Unknown',
      site: device?.site_name || 'Unassigned'
    }
  })

  const title = modal.querySelector('#jobDetailsTitle')
  const subtitle = modal.querySelector('#jobDetailsSubtitle')
  if (title) title.textContent = `Job #${jobID}`
  if (subtitle) subtitle.textContent = `${typeLabel} · ${devices.length} target${devices.length === 1 ? '' : 's'} · ${scheduled}`

  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0))
  const body = modal.querySelector('#jobDetailsBody')
  if (body) {
    body.innerHTML = `
      <div class="modal-summary job-details-summary">
        <div class="modal-summary-item">
          <span class="modal-summary-label">Status</span>
          <span class="modal-summary-value"><span class="job-status ${escapeAttr(status)}">${escapeHTML(status)}</span></span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">Job type</span>
          <span class="modal-summary-value">${escapeHTML(typeLabel)}</span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">${activeJob(job) ? 'Scheduled time' : 'Scheduled for'}</span>
          <span class="modal-summary-value">${escapeHTML(scheduled)}</span>
        </div>
        <div class="modal-summary-item">
          <span class="modal-summary-label">Repeat</span>
          <span class="modal-summary-value">${job.repeat_cron ? escapeHTML(String(job.repeat_cron)) : 'One time'}</span>
        </div>
      </div>

      ${status === 'running' && job.job_type === 'upgrade' ? `
        <section class="modal-section">
          <div class="modal-section-title"><span>Execution progress</span><span>${job.completed_devices || 0}/${job.total_devices || devices.length} devices</span></div>
          <div class="progress-bar job-details-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}">
            <div class="progress-fill" style="width:${progress}%"></div>
            <span class="progress-text">${progress.toFixed(0)}%</span>
          </div>
        </section>
      ` : ''}

      ${job.error_message ? `
        <div class="modal-callout danger">
          <span class="modal-callout-icon" aria-hidden="true">!</span>
          <div><strong>Job reported an error.</strong><p>${escapeHTML(String(job.error_message))}</p></div>
        </div>
      ` : ''}

      <section class="modal-section">
        <div class="modal-section-title"><span>Target devices</span><span>${devices.length}</span></div>
        ${devices.length ? `
          <div class="modal-table-wrap">
            <table class="data-table job-target-table">
              <thead><tr><th>ID</th><th>Device</th><th>IP</th><th>Product</th><th>Site</th></tr></thead>
              <tbody>${devices.map(device => `
                <tr>
                  <td>#${escapeHTML(String(device.id))}</td>
                  <td><strong>${escapeHTML(device.name)}</strong></td>
                  <td><code>${escapeHTML(device.ip)}</code></td>
                  <td>${escapeHTML(device.product)}</td>
                  <td>${escapeHTML(device.site)}</td>
                </tr>
              `).join('')}</tbody>
            </table>
          </div>
        ` : '<div class="modal-empty modal-empty-compact">No target devices are attached to this job.</div>'}
      </section>

      <section class="modal-section">
        <div class="modal-section-title"><span>Execution parameters</span><span>JSON</span></div>
        <pre class="job-details-pre">${escapeHTML(paramsText || '{}')}</pre>
      </section>

      <div class="job-details-audit">
        <span>Created by ${escapeHTML(String(job.created_by ?? 'unknown'))}</span>
        <span>${job.created_at ? escapeHTML(new Date(job.created_at).toLocaleString()) : 'Creation time unavailable'}</span>
      </div>
    `
  }

  const footer = modal.querySelector('#jobDetailsFooter')
  if (footer) {
    footer.innerHTML = `
      <span class="modal-footer-note">Job changes are recorded by the scheduler.</span>
      <button type="button" class="btn btn-secondary" data-job-details-close>Close</button>
      ${isEditable ? '<button type="button" class="btn btn-secondary" data-job-details-edit>Edit schedule</button>' : ''}
      ${isCancellable ? '<button type="button" class="btn btn-danger-subtle" data-job-details-cancel>Cancel job</button>' : ''}
    `
    footer.querySelector('[data-job-details-close]')?.addEventListener('click', () => closeModalElement(modal))
    footer.querySelector('[data-job-details-edit]')?.addEventListener('click', () => {
      closeModalElement(modal)
      showJobEditModal(job)
    })
    footer.querySelector('[data-job-details-cancel]')?.addEventListener('click', () => cancelScheduledJob(job, modal))
  }

  openModalElement(modal)
}

function toDatetimeLocalValue(d) {
  if (!d) return ''
  const date = (d instanceof Date) ? d : new Date(d)
  if (isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function showJobEditModal(job) {
  if (!job || !editableJob(job)) return

  let modal = document.getElementById('jobEditModal')
  if (!modal) {
    modal = document.createElement('div')
    modal.id = 'jobEditModal'
    modal.className = 'modal hidden'
    modal.innerHTML = `
      <div class="modal-content modal-wide job-edit-shell">
        <div class="modal-header">
          <div class="modal-heading">
            <span class="modal-eyebrow">Scheduler job</span>
            <h3>Edit scheduled job</h3>
            <p class="modal-subtitle">Change the next execution time or recurrence without recreating the job.</p>
          </div>
          <button type="button" class="modal-close" data-wc-action="close-modal" data-modal-id="jobEditModal" aria-label="Close job editor">&times;</button>
        </div>
        <div class="modal-body" id="jobEditBody"></div>
        <div class="modal-footer" id="jobEditFooter"></div>
      </div>
    `
    document.body.appendChild(modal)
  }

  const nextTime = job.next_run || job.scheduled_at
  const currentRepeat = String(job.repeat_cron || '')
  const common = ['', '@hourly', '@daily', '@weekly', '12h', '24h', '168h']
  const isCommon = common.includes(currentRepeat)
  const body = modal.querySelector('#jobEditBody')
  if (body) {
    body.innerHTML = `
      <div class="modal-callout">
        <span class="modal-callout-icon" aria-hidden="true">i</span>
        <div>
          <strong>Editing job #${escapeHTML(String(job.id))}</strong>
          <p>${escapeHTML(String(job.job_type || 'job').replaceAll('_', ' '))} · current status ${escapeHTML(String(job.status || 'unknown'))}</p>
        </div>
      </div>
      <section class="modal-section">
        <div class="modal-section-title"><span>Schedule</span><span>Local browser time</span></div>
        <div class="modal-field-grid">
          <div class="form-group">
            <label for="jobEditTime">Next run time</label>
            <input type="datetime-local" id="jobEditTime" required />
            <small class="form-hint">The browser converts this local time to an absolute UTC timestamp.</small>
          </div>
          <div class="form-group">
            <label for="jobEditRepeat">Repeat schedule</label>
            <select id="jobEditRepeat">
              <option value="">One-time (no repeat)</option>
              <option value="@hourly">Hourly</option>
              <option value="@daily">Daily</option>
              <option value="@weekly">Weekly</option>
              <option value="12h">Every 12 hours</option>
              <option value="24h">Every 24 hours</option>
              <option value="168h">Every week</option>
              <option value="custom">Custom duration…</option>
            </select>
            <input type="text" id="jobEditRepeatCustom" class="hidden" placeholder="e.g. 6h, 30m" autocomplete="off" />
            <small class="form-hint">Custom recurrence accepts @hourly/@daily/@weekly or a Go duration such as 12h or 30m.</small>
          </div>
        </div>
      </section>
    `

    const timeInput = body.querySelector('#jobEditTime')
    if (timeInput) timeInput.value = toDatetimeLocalValue(nextTime)

    const repeatSelect = body.querySelector('#jobEditRepeat')
    const customInput = body.querySelector('#jobEditRepeatCustom')
    if (repeatSelect && customInput) {
      if (currentRepeat && !isCommon) {
        repeatSelect.value = 'custom'
        customInput.value = currentRepeat
        customInput.classList.remove('hidden')
      } else {
        repeatSelect.value = currentRepeat
        customInput.value = ''
        customInput.classList.add('hidden')
      }
      repeatSelect.addEventListener('change', () => {
        const custom = repeatSelect.value === 'custom'
        customInput.classList.toggle('hidden', !custom)
        if (custom) customInput.focus()
      })
    }
  }

  const footer = modal.querySelector('#jobEditFooter')
  if (footer) {
    footer.innerHTML = `
      <span class="modal-footer-note">Only pending or blocked jobs can be edited.</span>
      <button type="button" class="btn btn-secondary" data-job-edit-cancel>Cancel</button>
      <button type="button" class="btn btn-primary" data-job-edit-save>Save schedule</button>
    `
    footer.querySelector('[data-job-edit-cancel]')?.addEventListener('click', () => closeModalElement(modal))
    footer.querySelector('[data-job-edit-save]')?.addEventListener('click', async event => {
      const button = event.currentTarget
      const timeValue = modal.querySelector('#jobEditTime')?.value
      if (!timeValue) {
        showToast('Select a next run time', 'error')
        modal.querySelector('#jobEditTime')?.focus()
        return
      }
      const nextRun = new Date(timeValue)
      if (!Number.isFinite(nextRun.getTime()) || nextRun <= new Date()) {
        showToast('Choose a future date and time.', 'error')
        return
      }

      const repeatSelection = modal.querySelector('#jobEditRepeat')?.value || ''
      const repeatCustom = modal.querySelector('#jobEditRepeatCustom')?.value?.trim() || ''
      const repeat = repeatSelection === 'custom' ? repeatCustom : repeatSelection
      if (repeatSelection === 'custom' && !repeat) {
        showToast('Enter a custom repeat duration', 'error')
        modal.querySelector('#jobEditRepeatCustom')?.focus()
        return
      }

      button.disabled = true
      const originalText = button.textContent
      button.textContent = 'Saving…'
      try {
        await api.updateJob(job.id, { scheduled_at: nextRun.toISOString(), repeat_cron: repeat })
        showToast('Job updated', 'success')
        closeModalElement(modal)
        await loadScheduledJobs()
      } catch (error) {
        showToast('Failed: ' + error.message, 'error')
      } finally {
        button.disabled = false
        button.textContent = originalText
      }
    })
  }

  openModalElement(modal)
}

// ===== Maintenance Windows =====
async function loadMaintenanceWindows() {
  const container = document.getElementById('maintenanceList')
  if (!container) return

  container.innerHTML = '<div class="modal-empty modal-empty-compact">Loading maintenance windows…</div>'
  try {
    const [windowsResult, regionsResult, sitesResult] = await Promise.all([
      api.get('/maintenance-windows'),
      api.regions(),
      api.sites()
    ])
    if (!container.isConnected) return
    const admin = store.user?.roles?.includes('administrator')
    const windows = Array.isArray(windowsResult) ? windowsResult : []
    const regions = Array.isArray(regionsResult) ? regionsResult : []
    const sites = Array.isArray(sitesResult) ? sitesResult : []
    const regionNames = new Map(regions.map(region => [Number(region.id), region.name]))
    const siteNames = new Map(sites.map(site => [Number(site.id), site.name]))
    const windowsById = new Map(windows.map(windowItem => [Number(windowItem.id), windowItem]))

    if (windows.length === 0) {
      container.innerHTML = `
        <div class="empty-state scheduler-empty-state">
          <strong>No maintenance windows configured</strong>
          <p>Jobs may run whenever they become due unless another scheduler policy blocks them.</p>
        </div>
      `
      return
    }

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const scopeLabel = mw => {
      if (mw.scope === 'region') return `Region · ${regionNames.get(Number(mw.region_id)) || `#${mw.region_id}`}`
      if (mw.scope === 'site') return `Site · ${siteNames.get(Number(mw.site_id)) || `#${mw.site_id}`}`
      return 'Global · all devices'
    }

    container.innerHTML = `
        <table class="admin-table maintenance-table">
          <thead>
            <tr>
              <th>Window</th>
              <th>Scope</th>
              <th>Schedule</th>
              <th>Allowed jobs</th>
              <th>Status</th>
              ${admin ? '<th>Actions</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${windows.map(mw => {
              const days = Array.isArray(mw.day_of_week) && mw.day_of_week.length
                ? mw.day_of_week.map(day => dayNames[Number(day)] || String(day)).join(', ')
                : 'Every day'
              const jobs = Array.isArray(mw.allow_jobs) && mw.allow_jobs.length
                ? mw.allow_jobs.map(job => String(job).replaceAll('_', ' ')).join(', ')
                : 'No jobs'
              const start = String(mw.start_time || '').slice(0, 5)
              const end = String(mw.end_time || '').slice(0, 5)
              return `
                <tr>
                  <td>
                    <strong>${escapeHTML(mw.name || `Window #${mw.id}`)}</strong>
                    ${mw.created_at ? `<small>Created ${escapeHTML(new Date(mw.created_at).toLocaleDateString())}</small>` : ''}
                  </td>
                  <td>${escapeHTML(scopeLabel(mw))}</td>
                  <td>
                    <strong>${escapeHTML(days)}</strong>
                    <small class="table-secondary">${escapeHTML(start)}–${escapeHTML(end)} · ${escapeHTML(mw.timezone || 'UTC')}</small>
                  </td>
                  <td class="maintenance-allowed">${escapeHTML(jobs)}</td>
                  <td><span class="maintenance-status ${mw.enabled ? 'enabled' : 'disabled'}">${mw.enabled ? 'Active' : 'Disabled'}</span></td>
                  ${admin ? `<td><div class="admin-actions">
                    <button type="button" class="btn btn-secondary btn-edit-mw" data-id="${escapeAttr(mw.id)}">Edit</button>
                    <button type="button" class="btn btn-danger btn-delete-mw" data-id="${escapeAttr(mw.id)}">Delete</button>
                  </div></td>` : ''}
                </tr>
              `
            }).join('')}
          </tbody>
        </table>
    `

    container.querySelectorAll('.btn-edit-mw').forEach(button => {
      button.addEventListener('click', () => {
        const maintenanceWindow = windowsById.get(Number(button.dataset.id))
        if (maintenanceWindow) showMaintenanceWindowModal(maintenanceWindow)
      })
    })

    container.querySelectorAll('.btn-delete-mw').forEach(button => {
      button.addEventListener('click', async () => {
        const maintenanceWindow = windowsById.get(Number(button.dataset.id))
        const name = maintenanceWindow?.name || `window #${button.dataset.id}`
        const confirmed = await showConfirmDialog(
          `The scheduler will stop using “${name}” when deciding whether jobs may run.`,
          {
            title: 'Delete maintenance window?',
            eyebrow: 'Scheduler policy',
            confirmText: 'Delete window',
            tone: 'danger',
            calloutTitle: 'Jobs may become eligible at times previously blocked by this window.'
          }
        )
        if (!confirmed) return
        try {
          await api.delete('/maintenance-windows/' + button.dataset.id)
          showToast('Maintenance window deleted', 'success')
          await loadMaintenanceWindows()
        } catch (error) {
          showToast('Failed: ' + error.message, 'error')
        }
      })
    })
  } catch (error) {
    container.innerHTML = `<div class="error-state"><strong>Maintenance windows could not be loaded.</strong><p>${escapeHTML(error.message)}</p></div>`
  }
}

async function showMaintenanceWindowModal(editData = null) {
  document.getElementById('maintenanceModal')?.remove()

  const editing = Boolean(editData?.id)
  const modal = document.createElement('div')
  modal.id = 'maintenanceModal'
  modal.className = 'modal hidden'
  modal.innerHTML = `
    <div class="modal-content modal-large maintenance-modal-shell">
      <div class="modal-header">
        <div class="modal-heading">
          <span class="modal-eyebrow">Scheduler policy</span>
          <h3>${editing ? 'Edit maintenance window' : 'Add maintenance window'}</h3>
          <p class="modal-subtitle">Define when scheduled device work is allowed for the whole fleet, a region, or one site.</p>
        </div>
        <button type="button" class="modal-close" data-wc-action="close-modal" data-modal-id="maintenanceModal" aria-label="Close maintenance window editor">&times;</button>
      </div>
      <div class="modal-body">
        <section class="modal-section">
          <div class="modal-section-title"><span>Identity and scope</span><span>Step 1</span></div>
          <div class="modal-field-grid">
            <div class="form-group field-span-2">
              <label for="mwName">Window name</label>
              <input type="text" id="mwName" placeholder="Nightly network maintenance" autocomplete="off" required />
            </div>
            <div class="form-group">
              <label for="mwScope">Scope</label>
              <select id="mwScope">
                <option value="global">Global · all devices</option>
                <option value="region">One region</option>
                <option value="site">One site</option>
              </select>
            </div>
            <div class="form-group hidden" id="mwRegionGroup">
              <label for="mwRegion">Region</label>
              <select id="mwRegion" disabled><option value="">Loading regions…</option></select>
            </div>
            <div class="form-group hidden" id="mwSiteGroup">
              <label for="mwSite">Site</label>
              <select id="mwSite" disabled><option value="">Loading sites…</option></select>
            </div>
          </div>
        </section>

        <section class="modal-section">
          <div class="modal-section-title"><span>Allowed time</span><span>Step 2</span></div>
          <div class="form-group">
            <label>Days of week</label>
            <div class="day-picker" id="mwDays">
              ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, index) => `
                <label><input type="checkbox" value="${index}" /><span>${day}</span></label>
              `).join('')}
            </div>
            <small class="form-hint">Leave every day unchecked to allow the window every day.</small>
          </div>
          <div class="modal-field-grid maintenance-time-grid">
            <div class="form-group">
              <label for="mwStartTime">Start time</label>
              <input type="time" id="mwStartTime" value="02:00" required />
            </div>
            <div class="form-group">
              <label for="mwEndTime">End time</label>
              <input type="time" id="mwEndTime" value="06:00" required />
            </div>
            <div class="form-group field-span-2">
              <label for="mwTimezone">Timezone</label>
              <select id="mwTimezone">
                <option value="UTC">UTC</option>
                <option value="America/New_York">Eastern · America/New_York</option>
                <option value="America/Chicago">Central · America/Chicago</option>
                <option value="America/Denver">Mountain · America/Denver</option>
                <option value="America/Los_Angeles">Pacific · America/Los_Angeles</option>
              </select>
              <small class="form-hint">A window may cross midnight; for example, 22:00–04:00.</small>
            </div>
          </div>
        </section>

        <section class="modal-section">
          <div class="modal-section-title"><span>Job policy</span><span>Step 3</span></div>
          <div class="modal-choice-grid job-type-picker">
            <label class="modal-choice">
              <input type="checkbox" id="mwAllowUpgrade" checked />
              <span><strong>Firmware upgrades</strong><small>Allow scheduled firmware work during this window.</small></span>
            </label>
            <label class="modal-choice">
              <input type="checkbox" id="mwAllowReboot" checked />
              <span><strong>Device reboots</strong><small>Allow scheduled reboot jobs during this window.</small></span>
            </label>
          </div>
          <label class="modal-choice maintenance-enabled-choice">
            <input type="checkbox" id="mwEnabled" checked />
            <span><strong>Window enabled</strong><small>Disabled windows remain saved but are ignored by the scheduler.</small></span>
          </label>
        </section>
      </div>
      <div class="modal-footer">
        <span class="modal-footer-note">Changes apply to jobs when the scheduler next checks eligibility.</span>
        <button type="button" class="btn btn-secondary" data-wc-action="close-modal" data-modal-id="maintenanceModal">Cancel</button>
        <button type="button" class="btn btn-primary" id="saveMaintenance">${editing ? 'Save changes' : 'Create window'}</button>
      </div>
    </div>
  `
  document.body.appendChild(modal)
  openModalElement(modal)

  const scopeSelect = modal.querySelector('#mwScope')
  const regionGroup = modal.querySelector('#mwRegionGroup')
  const siteGroup = modal.querySelector('#mwSiteGroup')
  const syncScope = () => {
    regionGroup.classList.toggle('hidden', scopeSelect.value !== 'region')
    siteGroup.classList.toggle('hidden', scopeSelect.value !== 'site')
  }
  scopeSelect.addEventListener('change', syncScope)

  try {
    const [regionsResult, sitesResult] = await Promise.all([api.regions(), api.sites()])
    const regions = Array.isArray(regionsResult) ? regionsResult : []
    const sites = Array.isArray(sitesResult) ? sitesResult : []
    const regionSelect = modal.querySelector('#mwRegion')
    const siteSelect = modal.querySelector('#mwSite')
    regionSelect.innerHTML = regions.length
      ? regions.map(region => `<option value="${escapeAttr(region.id)}">${escapeHTML(region.name)}</option>`).join('')
      : '<option value="">No regions configured</option>'
    siteSelect.innerHTML = sites.length
      ? sites.map(site => `<option value="${escapeAttr(site.id)}">${escapeHTML(site.name)}${site.region_name ? ` · ${escapeHTML(site.region_name)}` : ''}</option>`).join('')
      : '<option value="">No sites configured</option>'
    regionSelect.disabled = regions.length === 0
    siteSelect.disabled = sites.length === 0

    if (editData) {
      modal.querySelector('#mwName').value = editData.name || ''
      scopeSelect.value = editData.scope || 'global'
      if (editData.region_id != null) regionSelect.value = String(editData.region_id)
      if (editData.site_id != null) siteSelect.value = String(editData.site_id)
      const selectedDays = new Set((editData.day_of_week || []).map(Number))
      modal.querySelectorAll('#mwDays input').forEach(input => { input.checked = selectedDays.has(Number(input.value)) })
      modal.querySelector('#mwStartTime').value = String(editData.start_time || '02:00').slice(0, 5)
      modal.querySelector('#mwEndTime').value = String(editData.end_time || '06:00').slice(0, 5)
      const timezone = editData.timezone || 'UTC'
      const timezoneSelect = modal.querySelector('#mwTimezone')
      if (!Array.from(timezoneSelect.options).some(option => option.value === timezone)) {
        timezoneSelect.append(new Option(timezone, timezone))
      }
      timezoneSelect.value = timezone
      const allowed = new Set(editData.allow_jobs || [])
      modal.querySelector('#mwAllowUpgrade').checked = allowed.has('upgrade')
      modal.querySelector('#mwAllowReboot').checked = allowed.has('reboot')
      modal.querySelector('#mwEnabled').checked = Boolean(editData.enabled)
    }
    syncScope()
  } catch (error) {
    showToast('Regions and sites could not be loaded: ' + error.message, 'error')
    syncScope()
  }

  modal.querySelector('#saveMaintenance').addEventListener('click', async event => {
    const button = event.currentTarget
    const name = modal.querySelector('#mwName').value.trim()
    const scope = scopeSelect.value
    const startTime = modal.querySelector('#mwStartTime').value
    const endTime = modal.querySelector('#mwEndTime').value
    if (!name) {
      showToast('Enter a maintenance-window name', 'error')
      modal.querySelector('#mwName').focus()
      return
    }
    if (!startTime || !endTime) {
      showToast('Enter both start and end times', 'error')
      return
    }

    const regionValue = modal.querySelector('#mwRegion').value
    const siteValue = modal.querySelector('#mwSite').value
    if (scope === 'region' && !regionValue) {
      showToast('Select a region', 'error')
      return
    }
    if (scope === 'site' && !siteValue) {
      showToast('Select a site', 'error')
      return
    }

    const days = Array.from(modal.querySelectorAll('#mwDays input:checked')).map(input => Number(input.value))
    const allowJobs = []
    if (modal.querySelector('#mwAllowUpgrade').checked) allowJobs.push('upgrade')
    if (modal.querySelector('#mwAllowReboot').checked) allowJobs.push('reboot')
    const payload = {
      name,
      scope,
      region_id: scope === 'region' ? Number(regionValue) : null,
      site_id: scope === 'site' ? Number(siteValue) : null,
      day_of_week: days,
      start_time: startTime,
      end_time: endTime,
      timezone: modal.querySelector('#mwTimezone').value,
      allow_jobs: allowJobs,
      enabled: modal.querySelector('#mwEnabled').checked
    }

    button.disabled = true
    const originalText = button.textContent
    button.textContent = editing ? 'Saving…' : 'Creating…'
    try {
      if (editing) {
        await api.patch(`/maintenance-windows/${editData.id}`, payload)
      } else {
        await api.post('/maintenance-windows', payload)
      }
      showToast(editing ? 'Maintenance window updated' : 'Maintenance window created', 'success')
      closeModalElement(modal)
      await loadMaintenanceWindows()
    } catch (error) {
      showToast('Failed: ' + error.message, 'error')
    } finally {
      button.disabled = false
      button.textContent = originalText
    }
  })
}

// ===== Scheduler Settings =====
async function loadSchedulerSettings() {
  const container = document.getElementById('schedulerSettings')
  if (!container) return
  container.textContent = 'Loading settings…'
  try {
    const settings = await api.get('/scheduler/settings')
    if (!container.isConnected) return
    container.innerHTML = `
      <form class="scheduler-fields">
        <label for="maxConcurrent">Maximum concurrent jobs
          <input type="number" id="maxConcurrent" min="1" max="50" value="${Number(settings.max_concurrent_jobs) || 5}" required>
          <small>Run 1 to 50 jobs at a time.</small>
        </label>
        <label for="checkInterval">Check interval in seconds
          <input type="number" id="checkInterval" min="5" max="300" value="${Number(settings.check_interval_sec) || 10}" required>
          <small>Check for jobs every 5 to 300 seconds.</small>
        </label>
        <label class="scheduler-check">
          <input type="checkbox" id="respectMaintenance" ${settings.respect_maintenance ? 'checked' : ''}>
          Respect maintenance windows
        </label>
        <button type="submit" class="btn btn-primary" id="saveSchedulerSettings">Save settings</button>
      </form>`
    container.querySelector('form').addEventListener('submit', async event => {
      event.preventDefault()
      const save = container.querySelector('#saveSchedulerSettings')
      if (save.disabled) return
      const data = {
        max_concurrent: container.querySelector('#maxConcurrent').valueAsNumber,
        check_interval_sec: container.querySelector('#checkInterval').valueAsNumber,
        respect_maintenance: container.querySelector('#respectMaintenance').checked
      }
      save.disabled = true
      try {
        await api.patch('/scheduler/settings', data)
        showToast('Scheduler settings saved', 'success')
      } catch (error) {
        showToast(`Could not save scheduler settings. ${error.message}`, 'error')
      } finally {
        save.disabled = false
      }
    })
  } catch (error) {
    container.textContent = `Could not load scheduler settings. ${error.message}`
  }
}

// Refresh alert badge periodically; alerts are server-authoritative and may fire between websocket UI updates.
setInterval(() => {
  if (store.user) refreshAlertNavBadge()
}, 60000)

// Initialize
init()
