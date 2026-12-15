import { store, getLinkRadio, getRadioBandKey, RADIO_BAND_LABELS } from './store.js?v=19'
import { api } from './api.js?v=28'
import { 
  VirtualTable, 
  shouldUseVirtualTable, 
  getSortedFilteredDevices,
  setVirtualTableRef,
  VIRTUAL_THRESHOLD,
  triggerUpdateCounts,
  scrollToDeviceById
} from './virtual-integration.js?v=19'


async function requestConfirmation(message, options = {}) {
  const dialog = window.waveControlConfirm
  if (typeof dialog !== 'function') {
    showToast('The confirmation dialog is not available. Reload WaveControl and try again.', 'error')
    return false
  }
  return Boolean(await dialog(message, options))
}

async function requestInput(options = {}) {
  const dialog = window.waveControlInput
  if (typeof dialog !== 'function') {
    showToast('The input dialog is not available. Reload WaveControl and try again.', 'error')
    return null
  }
  return dialog(options)
}

// Use threshold from virtual-integration.js
const VIRTUAL_TABLE_THRESHOLD = VIRTUAL_THRESHOLD

// Extract clean firmware version from full firmware string
// "AFLTU.ar934x.v2.4.0.hash123.date" -> "v2.4.0"
// "GMC.ipq5018.v4.1.0.deda4ab.251212" -> "v4.1.0"
// "XC.qca955x.v8.7.0" -> "v8.7.0"
// "v2.4.0.00017" -> "v2.4.0.00017" (preserve build numbers)
function extractFirmwareVersion(firmware) {
  if (!firmware) return ''
  
  // Find ".v" to locate version start
  const idx = firmware.indexOf('.v')
  if (idx > 0) {
    firmware = firmware.substring(idx + 1)
  } else if (!firmware.startsWith('v')) {
    // If it doesn't have ".v" or start with "v", return as-is
    // (might be a clean version already)
    return firmware
  }
  
  // Parse version parts
  if (firmware.startsWith('v')) {
    const parts = firmware.split('.')
    const result = []
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      if (i === 0) {
        result.push(p)
        continue
      }
      // Keep numeric parts, stop at hash/date
      if (p.length > 0 && p[0] >= '0' && p[0] <= '9') {
        // Check if it looks like a hash (6+ hex chars)
        if (p.length >= 6 && /^[0-9a-fA-F]+$/.test(p.substring(0, 6))) {
          break
        }
        result.push(p)
      } else {
        break
      }
    }
    if (result.length >= 2) {
      return result.join('.')
    }
  }
  
  return firmware
}

// Get display firmware version - extract clean version and strip 'v' prefix
function getDisplayFirmware(device) {
  let fw = ''
  // Try firmware field first, then firmware_version
  if (device.firmware) fw = device.firmware
  else if (device.firmware_version) fw = device.firmware_version
  else return '-'
  
  // Extract clean version (removes platform prefix, keeps build numbers)
  fw = extractFirmwareVersion(fw)
  
  // Strip leading 'v' for cleaner display
  if (fw.startsWith('v')) fw = fw.substring(1)
  return fw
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


const DASHBOARD_SCOPE_TYPE_OPTIONS = [
  { key: 'airmax', label: 'airMAX' },
  { key: 'airfiber', label: 'airFiber' },
  { key: 'ltu', label: 'LTU' },
  { key: 'wave60', label: 'Wave 60' },
  { key: 'waveMlo5', label: 'Wave MLO5' },
  { key: 'waveMlo6', label: 'Wave MLO6' }
]

const DASHBOARD_SCOPE_BAND_OPTIONS = Object.entries(RADIO_BAND_LABELS).map(([key, label]) => ({ key, label }))

function formatDashboardCount(value) {
  return Number(value || 0).toLocaleString()
}

function hiddenRadiosButton() {
  const label = store.reviewingHiddenRadios
    ? 'Back to dashboard'
    : `View ${formatDashboardCount(store.hiddenRadioCount)} hidden`
  return `<button type="button" class="js-view-hidden-radios" title="${store.reviewingHiddenRadios ? 'Return to the dashboard without restoring radios' : 'Show only radios you hid'}">${label}</button>`
}

function buildDashboardScopeFooter(visibleCount, totalCount) {
  const reviewing = store.reviewingHiddenRadios
  const total = reviewing ? store.hiddenRadioCount : totalCount
  const visible = formatDashboardCount(visibleCount)
  const filtered = formatDashboardCount(total - visibleCount)
  const summary = visibleCount === total ? visible : `${visible} • ${filtered} / ${formatDashboardCount(total)}`
  const label = reviewing ? `Hidden radios · ${summary}` : summary
  return `<div class="dashboard-status-foot">
    <span title="${visible} visible, ${filtered} filtered out">${label}</span>
    ${store.hiddenRadioCount ? hiddenRadiosButton() : ''}
  </div>`
}

function buildDashboardScopeControl() {
  const exclusions = store.dashboardExclusions
  const activeCount = store.dashboardExclusionCount
  const renderOption = (group, opt) => {
    const active = !!exclusions[group]?.[opt.key]
    return `
      <button type="button" class="scope-chip-btn ${active ? 'active' : ''}" data-scope-group="${group}" data-scope-key="${opt.key}" aria-pressed="${active ? 'true' : 'false'}">
        ${escapeHTML(opt.label)}
      </button>
    `
  }
  const titleText = activeCount > 0 ? `Exclude from dashboard · ${activeCount} active` : 'Exclude from dashboard'
  return `
    <div class="dashboard-scope">
      <button class="btn btn-subtle toolbar-mini-btn js-toggle-dashboard-scope ${activeCount ? 'active' : ''}" title="Focus filters" aria-label="Focus filters" aria-expanded="false" type="button">
        <span class="toolbar-mini-icon">◉</span>
      </button>
      <div class="dashboard-scope-dropdown hidden">
        ${store.reviewingHiddenRadios ? `
        <div class="scope-header">
          <div class="scope-title">Hidden radios · ${formatDashboardCount(store.hiddenRadioCount)}</div>
          <button type="button" class="scope-reset js-restore-all-radios">Restore all radios</button>
        </div>
        <div class="scope-radios">${hiddenRadiosButton()}<span>Your dashboard filters will resume.</span></div>
        ` : `
        <div class="scope-header">
          <div class="scope-title">${escapeHTML(titleText)}</div>
          <button class="scope-reset js-reset-dashboard-scope" type="button" title="Clear type and band filters and restore all hidden radios">Clear all</button>
        </div>
        <div class="scope-section scope-radios">
          <div class="scope-section-title">Radios</div>
          ${store.hiddenRadioCount
            ? `${hiddenRadiosButton()}<button type="button" class="scope-reset js-restore-all-radios">Restore all radios</button>`
            : '<span>Check rows or right-click a radio to hide it.</span>'}
        </div>
        <div class="scope-section">
          <div class="scope-section-title">Type</div>
          <div class="scope-chip-grid">
            ${DASHBOARD_SCOPE_TYPE_OPTIONS.map(opt => renderOption('types', opt)).join('')}
          </div>
        </div>
        <div class="scope-section">
          <div class="scope-section-title">Band</div>
          <div class="scope-chip-grid">
            ${DASHBOARD_SCOPE_BAND_OPTIONS.map(opt => renderOption('bands', opt)).join('')}
          </div>
        </div>`}
      </div>
    </div>
  `
}


function buildDashboardHeaderTools(cols) {
  return `
    <div class="dashboard-header-tools">
      <div class="toolbar-mini-group header-mini-group">
        ${buildDashboardScopeControl()}
        ${buildColumnMenu(cols)}
      </div>
    </div>
  `
}


function positionHeaderDropdown(trigger, dropdown) {
  if (!trigger || !dropdown) return
  // Make the menu viewport-positioned so it isn't clipped by sticky headers / table overflow.
  dropdown.style.position = 'fixed'
  dropdown.style.right = 'auto'
  dropdown.style.top = '0px'
  dropdown.style.left = '0px'
  dropdown.classList.remove('hidden')

  const rect = trigger.getBoundingClientRect()
  const menuWidth = dropdown.offsetWidth || parseInt(dropdown.dataset.prefWidth || '0', 10) || 280
  const menuHeight = dropdown.offsetHeight || 0
  let left = rect.right - menuWidth
  left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8))
  let top = rect.bottom + 6
  if (menuHeight > 0 && top + menuHeight > window.innerHeight - 8) {
    top = Math.max(8, rect.top - menuHeight - 6)
  }
  dropdown.style.left = `${left}px`
  dropdown.style.top = `${top}px`
}

function setupDashboardHeaderHandlers(container) {
  if (container.dataset.dashboardHeaderBound) return
  container.dataset.dashboardHeaderBound = 'true'

  // Only one menu can be open. Avoid querying the table on every page scroll.
  let openMenu = null
  function closeMenu() {
    openMenu?.previousElementSibling?.setAttribute('aria-expanded', 'false')
    openMenu?.classList.add('hidden')
    openMenu = null
  }
  function showMenu(toggle) {
    closeMenu()
    openMenu = toggle?.nextElementSibling
    if (openMenu) {
      toggle.setAttribute('aria-expanded', 'true')
      positionHeaderDropdown(toggle, openMenu)
    }
  }
  window.addEventListener('scroll', closeMenu, { passive: true })
  window.addEventListener('resize', closeMenu)
  container.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !openMenu) return
    const trigger = openMenu.previousElementSibling
    closeMenu()
    trigger?.focus({ preventScroll: true })
  })

  container.addEventListener('click', (e) => {
    const toggle = e.target.closest('.js-toggle-dashboard-scope, .js-toggle-column-menu')
    if (toggle) {
      e.preventDefault()
      e.stopPropagation()
      if (openMenu === toggle.nextElementSibling) closeMenu()
      else showMenu(toggle)
      return
    }

    const restore = e.target.closest('.btn-restore-radio')
    if (restore) {
      closeMenu()
      store.setRadiosHidden([Number(restore.dataset.id)], false)
      return
    }

    const action = e.target.closest('.js-view-hidden-radios, .js-restore-all-radios, .js-reset-dashboard-scope')
    if (action) {
      e.preventDefault()
      e.stopPropagation()
      closeMenu()
      if (action.matches('.js-view-hidden-radios')) store.toggleHiddenRadios()
      else if (action.matches('.js-restore-all-radios')) store.restoreAllRadios()
      else store.resetDashboardExclusions()
      return
    }

    const scopeChip = e.target.closest('[data-scope-group][data-scope-key]')
    if (scopeChip) {
      e.preventDefault()
      e.stopPropagation()
      const group = scopeChip.dataset.scopeGroup
      const key = scopeChip.dataset.scopeKey
      store.setDashboardExclusion(group, key, !store.dashboardExclusions[group][key])
      // Re-open the scope menu after render so toggles feel responsive.
      showMenu(container.querySelector('.js-toggle-dashboard-scope'))
      return
    }

    if (!e.target.closest('.dashboard-header-tools')) closeMenu()
  })

  container.addEventListener('change', (e) => {
    const cb = e.target.closest('.column-dropdown input[data-col]')
    if (!cb) return
    e.stopPropagation()
    store.toggleColumn(cb.dataset.col)
    renderDevices(container)
    showMenu(container.querySelector('.js-toggle-column-menu'))
  })
}

// Toast notifications
export function showToast(message, type = 'info') {
  const root = document.getElementById('toastRoot')
  if (!root) return
  
  const toast = document.createElement('div')
  toast.className = `toast ${type}`
  
  const text = document.createElement('span')
  text.className = 'toast-text'
  text.textContent = message
  toast.appendChild(text)
  
  // Error toasts get copy button and stay until user clicks elsewhere
  if (type === 'error') {
    const copyBtn = document.createElement('button')
    copyBtn.className = 'toast-btn'
    copyBtn.innerHTML = '[]'
    copyBtn.title = 'Copy to clipboard'
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      navigator.clipboard.writeText(message)
      copyBtn.innerHTML = 'ok'
      setTimeout(() => copyBtn.innerHTML = '[]', 1500)
    })
    toast.appendChild(copyBtn)
    
    // Dismiss on any click outside the toast
    const dismissHandler = (e) => {
      if (!toast.contains(e.target)) {
        toast.remove()
        document.removeEventListener('click', dismissHandler)
      }
    }
    // Delay adding listener so the triggering click doesn't dismiss immediately
    setTimeout(() => document.addEventListener('click', dismissHandler), 100)
  } else {
    // Non-error toasts auto-dismiss
    setTimeout(() => toast.remove(), 4000)
  }
  
  root.appendChild(toast)
}

// Render sidebar tree
export function renderTree(filter = store.treeFilter) {
  const container = document.getElementById('deviceTree')
  if (!container) return
  
  const startTime = performance.now()
  const isLargeDataset = store.devices.length > VIRTUAL_TABLE_THRESHOLD
  
  const aps = store.aps.filter(d => {
    // Apply status filter
    const status = d.online ? 'online' : (d.db_status === 'offline' ? 'offline' : 'unknown')
    if (status === 'online' && !store.filters.online) return false
    if (status === 'offline' && !store.filters.offline) return false
    if (status === 'unknown' && !store.filters.unknown) return false
    
    // Apply search filter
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
  
  // Sort APs by hostname
  aps.sort((a, b) => (a.hostname || '').localeCompare(b.hostname || ''))
  
  // Helper to strip [AP]/[STA] prefix from hostname
  const stripRolePrefix = (name) => {
    if (!name) return name
    return name.replace(/^\[(AP|STA)\]\s*/i, '')
  }
  
  // For very large datasets, only render AP nodes initially (not children)
  // Children are rendered on-demand when expanded
  container.innerHTML = aps.map(ap => {
    const staCount = store.getSTAs(ap.id).length
    
    // PERF: Default to collapsed for large datasets (500+ devices)
    const shouldExpand = isLargeDataset 
      ? store.treeExpanded[ap.id] === true  // Must explicitly expand
      : store.treeExpanded[ap.id] !== false // Default expanded for small datasets
    const hasChildren = staCount > 0
    const apStatus = ap.online ? 'online' : (ap.db_status === 'offline' ? 'offline' : 'unknown')
    const apName = stripRolePrefix(ap.hostname) || ap.product || ap.ip_address || 'Unknown'
    
    // Only render children if expanded (lazy rendering for performance)
    let childrenHtml = ''
    if (hasChildren && shouldExpand) {
      const stas = store.getSTAs(ap.id).filter(s => {
        const status = s.online ? 'online' : (s.db_status === 'offline' ? 'offline' : 'unknown')
        if (status === 'online' && !store.filters.online) return false
        if (status === 'offline' && !store.filters.offline) return false
        if (status === 'unknown' && !store.filters.unknown) return false
        return true
      })
      childrenHtml = `
        <div class="tree-children">
          ${stas.map(sta => {
            const staStatus = sta.online ? 'online' : (sta.db_status === 'offline' ? 'offline' : 'unknown')
            const staName = stripRolePrefix(sta.hostname) || sta.product || sta.ip_address || 'Unknown STA'
            return `
            <div class="tree-node" data-id="${sta.id}" data-ip="${escapeAttr(sta.ip_address || '')}">
              <div class="tree-node-content ${store.selectedDevice === sta.id ? 'selected' : ''}" data-id="${sta.id}">
                <span class="tree-toggle empty">></span>
                <span class="tree-status ${staStatus}"></span>
                <span class="tree-label" title="${escapeAttr(staName)}">${escapeHTML(staName)}</span>
              </div>
            </div>
          `}).join('')}
        </div>
      `
    } else if (hasChildren) {
      childrenHtml = `<div class="tree-children collapsed"></div>`
    }
    
    return `
      <div class="tree-node" data-id="${ap.id}" data-ip="${escapeAttr(ap.ip_address || '')}">
        <div class="tree-node-content ${store.selectedDevice === ap.id ? 'selected' : ''}" data-id="${ap.id}">
          <span class="tree-toggle ${shouldExpand ? 'expanded' : ''} ${!hasChildren ? 'empty' : ''}" data-id="${ap.id}">></span>
          <span class="tree-status ${apStatus}"></span>
          <span class="tree-label" title="${escapeAttr(apName)}">${escapeHTML(apName)}</span>
        </div>
        ${childrenHtml}
      </div>
    `
  }).join('')
  
  const renderTime = performance.now() - startTime
  if (renderTime > 50) {
    console.log(`renderTree: ${aps.length} APs in ${renderTime.toFixed(1)}ms`)
  }
  
  // Add click handlers
  container.querySelectorAll('.tree-toggle:not(.empty)').forEach(toggle => {
    toggle.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(toggle.dataset.id)
      store.toggleExpanded(id)
      renderTree(filter)
    })
  })
  
  container.querySelectorAll('.tree-node-content').forEach(node => {
    node.addEventListener('click', () => {
      const id = parseInt(node.dataset.id)
      store.set({ selectedDevice: id })
      renderTree(filter)
      scrollToDevice(id)
    })
  })
}

// The tree and the table share the page. Navigate to the matching table row
// even when a collapsed parent means the two lists have different heights.
export function scrollToDevice(id) {
  resizeDeviceTable()
  if (!scrollToDeviceById(id)) {
    const row = document.querySelector(`tr[data-id="${id}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    row.classList.add('highlighted')
    setTimeout(() => row.classList.remove('highlighted'), 2000)
  }
  alignDashboardDetail()
}

// Sticky dashboard columns share the document viewport. The header may wrap,
// and the tree and host details can change height during live updates.
const appBody = document.querySelector('.app-body')
const dashboardHeader = document.querySelector('.app-header')
const bulkToolbar = document.getElementById('bulkToolbar')
const dashboardSizes = new Map([
  [dashboardHeader, '--dashboard-header-height'],
  [document.getElementById('sidebar'), '--tree-height'],
  [document.getElementById('detailPanel'), '--detail-height'],
  [bulkToolbar, '--bulk-height']
])
const dashboardObserver = new ResizeObserver(entries => {
  // The sidebar's minimum height depends on the header. Apply the dimensions
  // together on the next frame, outside the resize notification cycle.
  requestAnimationFrame(() => {
    for (const { target, borderBoxSize } of entries) {
      const height = borderBoxSize?.[0]?.blockSize ?? target.offsetHeight
      appBody.style.setProperty(dashboardSizes.get(target), `${height}px`)
    }
    if (store.selectedDevice && entries.some(e => e.target === dashboardHeader)) alignDashboardDetail()
  })
})
dashboardSizes.forEach((_, element) => dashboardObserver.observe(element))

// The header wraps at exactly the same points as each data row. Use it as
// the single size reference for both normal and virtual lists.
let deviceHeader = null
let deviceRowHeight = 0
const deviceResizeObserver = new ResizeObserver(() => resizeDeviceTable())

function resizeDeviceTable(y = window.scrollY) {
  if (!deviceHeader?.isConnected) return
  const height = deviceHeader.offsetHeight
  if (!height) return
  const oldHeight = deviceRowHeight
  deviceRowHeight = height
  virtualTableInstance?.setRowHeight(height)

  // Keep the middle of the viewport stable when columns reflow.
  // On small screens the navigation scrolls away before the table sticks.
  const changed = oldHeight && oldHeight !== height
  if (changed) {
    const top = Math.max(0, dashboardHeader.getBoundingClientRect().bottom)
    const start = window.scrollY + deviceHeader.closest('table').getBoundingClientRect().top - top
    if (y > start) {
      const center = (window.innerHeight - top) / 2
      y += (y - start + center) * (height / oldHeight - 1)
    }
  }
  if (Math.round(y) !== window.scrollY) window.scrollTo(0, y)
  if (changed) alignDashboardDetail()
}

// Capture the page position before showing or hiding the detail column.
export function updateDashboardSelection(y) {
  if (!deviceHeader?.isConnected) return
  resizeDeviceTable(y)
  alignDashboardDetail()
  if (!virtualTableInstance) {
    const table = deviceHeader.closest('table')
    table.querySelector('tr.selected')?.classList.remove('selected')
    table.querySelector(`tr[data-id="${store.selectedDevice}"]`)?.classList.add('selected')
  }
}

// Open alongside the current rows. Cap the spacer at the last page of the
// list so filtering can never leave a large gap above the details.
function alignDashboardDetail(keepPosition = false) {
  if (!deviceHeader?.isConnected) return
  const panel = document.getElementById('detailPanel')
  const column = panel.parentElement
  if (panel.classList.contains('hidden')) {
    column.style.removeProperty('--detail-offset')
    return
  }
  const table = deviceHeader.closest('.devices-split-view')
  const top = Math.max(0, dashboardHeader.getBoundingClientRect().bottom)
  const offset = (keepPosition ? panel.getBoundingClientRect().top : top) - table.getBoundingClientRect().top
  const maxOffset = table.offsetHeight - (window.innerHeight - bulkToolbar.offsetHeight - top)
  column.style.setProperty('--detail-offset', `${Math.max(0, Math.min(offset, maxOffset))}px`)
}

// When the sticky pane reaches either edge, keep its current reading position
// so reversing direction reveals the rest of the details immediately.
window.addEventListener('scrollend', () => {
  if (store.selectedDevice) alignDashboardDetail(true)
})

function toggleDeviceRow(row, id) {
  const top = row.getBoundingClientRect().top
  store.set({ selectedDevice: store.selectedDevice === id ? null : id })
  // Keep the clicked row in view if opening the pane wraps the columns.
  const target = Math.min(window.innerHeight - bulkToolbar.offsetHeight - deviceRowHeight,
    Math.max(top, deviceHeader.getBoundingClientRect().bottom))
  window.scrollBy(0, row.getBoundingClientRect().top - target)
  alignDashboardDetail()
}

export function renderDevices(container) {
  // Replacing a table can briefly collapse the document. Remember the page
  // position before that happens, including when crossing the virtual threshold.
  const y = window.scrollY
  const oldHeight = container.querySelector('.devices-split-view')?.offsetHeight
  const sorted = getSortedFilteredDevices()
  if (shouldUseVirtualTable()) {
    renderDevicesVirtual(container, sorted)
  } else {
    cleanupVirtualTableInstance()
    renderDevicesRegular(container, sorted)
  }
  const header = container.querySelector('.device-table thead')
  if (header !== deviceHeader) {
    deviceResizeObserver.disconnect()
    deviceHeader = header
    deviceResizeObserver.observe(header)
  }
  resizeDeviceTable(y)
  const table = header.closest('.devices-split-view')
  if (oldHeight > table.offsetHeight) {
    const bottom = table.getBoundingClientRect().bottom
    if (bottom < window.innerHeight) window.scrollBy(0, bottom - window.innerHeight)
    alignDashboardDetail()
  }
  setupDashboardHeaderHandlers(container)
  for (const th of header.querySelectorAll('th.sortable')) {
    th.onclick = () => sortDevices(th.dataset.sort, container)
  }
}

// Regular (non-virtual) device rendering
function renderDevicesRegular(container, sorted) {
  const cols = store.columns
  container.innerHTML = `
    <div class="devices-split-view">
      <div class="device-table-wrapper">
        <table class="device-table">
          <thead>${renderDeviceHeader()}</thead>
          <tbody>
            ${sorted.map(d => renderDeviceRow(d, cols)).join('')}
            ${sorted.length === 0 ? `<tr><td class="empty-state">No devices found</td></tr>` : ''}
          </tbody>
        </table>
        ${buildDashboardScopeFooter(sorted.length, store.devices.length)}
      </div>
    </div>
  `
  
  container.querySelectorAll('tbody tr[data-id]').forEach(row => {
    row.addEventListener('click', e => {
      if (!e.target.closest('button, input')) toggleDeviceRow(row, Number(row.dataset.id))
    })
  })

  bindRegularRowActions(container, container)
}

function bindRegularRowActions(root, renderContainer) {
  root.querySelectorAll('.btn-refresh').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation()
      await handleRefreshClick(parseInt(btn.dataset.id), btn)
    })
  })

  root.querySelectorAll('.btn-upgrade').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation()
      const id = parseInt(btn.dataset.id)
      if (window.showUpgradeModal) window.showUpgradeModal(id)
    })
  })

  root.querySelectorAll('.btn-delete').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation()
      await handleDeleteClick(parseInt(btn.dataset.id), renderContainer)
    })
  })
}

// Get 5GHz signal (combined from chains) - works for Wave, airMAX, LTU
// Uses pre-computed signal_combined from Go when available
function getSignal5GHz(device) {
  // Prefer pre-computed combined signal from server (Go > JS)
  if (device.radio_5ghz?.signal_combined) return device.radio_5ghz.signal_combined
  if (device.radio_ltu?.signal_combined) return device.radio_ltu.signal_combined
  
  // Fallback to single signal value
  return device.signal_5ghz || device.signal_ltu || device.signal_airmax || 
         device.radio_5ghz?.signal || device.radio_ltu?.signal || 0
}

// Get specific chain signal
function getSignal5GHzChain(device, chainIdx) {
  const chains = getSignal5GHzChains(device)
  return chains[chainIdx] || 0
}

// Get all 5GHz chain values from device
function getSignal5GHzChains(device) {
  // Wave 5GHz backup
  if (device.radio_5ghz?.signal_per_chain?.length > 0) {
    return device.radio_5ghz.signal_per_chain
  }
  // LTU
  if (device.radio_ltu?.signal_per_chain?.length > 0) {
    return device.radio_ltu.signal_per_chain
  }
  // airMAX - use signal_per_chain from device level
  if (device.signal_per_chain?.length > 0) {
    return device.signal_per_chain
  }
  // Fallback to single signal value
  const sig = device.signal_5ghz || device.signal_ltu || device.signal_airmax || 0
  return sig ? [sig] : []
}

// Get STA 5GHz signal (remote - what STA receives from AP)
// Uses pre-computed remote_signal_combined from Go when available
function getSTASignal5GHz(device) {
  // Prefer pre-computed combined signal from server (Go > JS)
  if (device.radio_5ghz?.remote_signal_combined) return device.radio_5ghz.remote_signal_combined
  if (device.radio_ltu?.remote_signal_combined) return device.radio_ltu.remote_signal_combined
  if (device.remote_signal_combined) return device.remote_signal_combined
  
  // Fallback to single remote signal value
  return device.radio_5ghz?.remote_signal || device.radio_ltu?.remote_signal || device.remote_signal || 0
}

function getSTASignal5GHzChain(device, chainIdx) {
  const chains = getSTASignal5GHzChains(device)
  return chains[chainIdx] || 0
}

function getSTASignal5GHzChains(device) {
  // Wave 5GHz remote signal
  if (device.radio_5ghz?.remote_signal_per_chain?.length > 0) {
    return device.radio_5ghz.remote_signal_per_chain
  }
  // LTU remote signal
  if (device.radio_ltu?.remote_signal_per_chain?.length > 0) {
    return device.radio_ltu.remote_signal_per_chain
  }
  // airMAX - remote_signal_per_chain from device level
  if (device.remote_signal_per_chain?.length > 0) {
    return device.remote_signal_per_chain
  }
  // Fallback to single remote signal value
  const remoteSig = device.radio_5ghz?.remote_signal || 
                    device.radio_ltu?.remote_signal || 
                    device.remote_signal || 0
  return remoteSig ? [remoteSig] : []
}

// Get STA 60GHz signal (remote - what STA receives from AP)
function getSTASignal60GHz(device) {
  // Wave 60GHz remote signal
  if (device.radio_60ghz?.remote_signal) {
    return device.radio_60ghz.remote_signal
  }
  return 0
}

// ==========================================================================
// Virtual Table Renderer - for 500+ devices
// ==========================================================================

// Singleton virtual table instance
let virtualTableInstance = null

// Render devices using virtual scrolling
function renderDevicesVirtual(container, sorted) {
  try {
    const header = renderDeviceHeader()
    const footer = buildDashboardScopeFooter(sorted.length, store.devices.length)
    // Build or reuse virtual table
    if (!virtualTableInstance) {
      container.innerHTML = `
        <div class="devices-split-view">
          <div class="device-table-wrapper virtual-mode">
            <div id="virtualTableContainer"></div>
            ${footer}
          </div>
        </div>
      `
      
      const vtContainer = document.getElementById('virtualTableContainer')
      if (!vtContainer) {
        console.error('VirtualTable: container #virtualTableContainer not found')
        renderDevicesRegular(container, sorted)
        return
      }
      
      // Create new VirtualTable instance
      virtualTableInstance = new VirtualTable({
        container: vtContainer,
        rowHeight: 40,
        bufferSize: 100,
        renderRow: (d) => renderDeviceRowContent(d, store.columns),
        renderHeader: () => header,
        getRowClass: (d) => getDeviceRowClasses(d),
        emptyMessage: 'No devices found',
        onRowClick: handleVirtualRowClick,
        getRowId: d => d.id,
        getRowIp: d => d.ip_address
      })
      
      virtualTableInstance.mount()
      setVirtualTableRef(virtualTableInstance)
    } else {
      container.querySelector('thead').innerHTML = header
      container.querySelector('.dashboard-status-foot').outerHTML = footer
    }
    virtualTableInstance.setData(sorted)
  } catch (err) {
    console.error('VirtualTable error:', err)
    cleanupVirtualTableInstance()
    renderDevicesRegular(container, sorted)
  }
}

// Build column menu HTML

function buildColumnMenu(cols) {
  return `
    <div class="column-menu">
      <button class="btn btn-subtle toolbar-mini-btn js-toggle-column-menu" title="Column menu" aria-label="Column menu" type="button"><span class="toolbar-mini-icon">☰</span></button>
      <div class="column-dropdown hidden">
        <label><input type="checkbox" data-col="status" ${cols.status ? 'checked' : ''}/> Status</label>
        <label><input type="checkbox" data-col="name" ${cols.name ? 'checked' : ''}/> Name</label>
        <label><input type="checkbox" data-col="ip" ${cols.ip ? 'checked' : ''}/> IP Address</label>
        <label><input type="checkbox" data-col="mac" ${cols.mac ? 'checked' : ''}/> MAC Address</label>
        <label><input type="checkbox" data-col="product" ${cols.product ? 'checked' : ''}/> Product</label>
        <label><input type="checkbox" data-col="site" ${cols.site ? 'checked' : ''}/> Site</label>
        <label><input type="checkbox" data-col="signal60" ${cols.signal60 ? 'checked' : ''}/> AP 60GHz</label>
        <label><input type="checkbox" data-col="sta60" ${cols.sta60 ? 'checked' : ''}/> STA 60GHz</label>
        <label><input type="checkbox" data-col="signal5" ${cols.signal5 ? 'checked' : ''}/> AP RX</label>
        <label><input type="checkbox" data-col="signal5c0" ${cols.signal5c0 ? 'checked' : ''}/> AP RX C0</label>
        <label><input type="checkbox" data-col="signal5c1" ${cols.signal5c1 ? 'checked' : ''}/> AP RX C1</label>
        <label><input type="checkbox" data-col="sta5" ${cols.sta5 ? 'checked' : ''}/> STA RX</label>
        <label><input type="checkbox" data-col="sta5c0" ${cols.sta5c0 ? 'checked' : ''}/> STA RX C0</label>
        <label><input type="checkbox" data-col="sta5c1" ${cols.sta5c1 ? 'checked' : ''}/> STA RX C1</label>
        <label><input type="checkbox" data-col="dir" ${cols.dir ? 'checked' : ''}/> Dir Diag</label>
        <label><input type="checkbox" data-col="health" ${cols.health ? 'checked' : ''}/> Health Bars</label>
        <label><input type="checkbox" data-col="distance" ${cols.distance ? 'checked' : ''}/> Distance</label>
        <label><input type="checkbox" data-col="capacity" ${cols.capacity ? 'checked' : ''}/> Capacity</label>
        <label><input type="checkbox" data-col="firmware" ${cols.firmware ? 'checked' : ''}/> Firmware</label>
      </div>
    </div>
  `
}

// Shared markup keeps the column widths and wrapping identical in both modes.
function renderDeviceHeader() {
  const cols = store.columns
  const sortCol = store.sortColumn
  const sortDir = store.sortDirection || 'asc'
  const sortIcon = (col) => sortCol === col ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''
  
  return `
    <tr>
      <th class="cell-checkbox"></th>
      ${cols.status ? '<th class="cell-status"></th>' : ''}
      ${cols.name ? `<th class="cell-name sortable" data-sort="hostname">Name${sortIcon('hostname')}</th>` : ''}
      ${cols.ip ? `<th class="cell-ip sortable" data-sort="ip">IP${sortIcon('ip')}</th>` : ''}
      ${cols.mac ? `<th class="cell-mac sortable" data-sort="mac">MAC${sortIcon('mac')}</th>` : ''}
      ${cols.product ? `<th class="cell-product sortable" data-sort="product">Product${sortIcon('product')}</th>` : ''}
      ${cols.site ? `<th class="cell-site sortable" data-sort="site">Site${sortIcon('site')}</th>` : ''}
      ${cols.signal60 ? `<th class="cell-signal sortable" data-sort="signal_60ghz">AP 60G${sortIcon('signal_60ghz')}</th>` : ''}
      ${cols.sta60 ? `<th class="cell-signal sortable" data-sort="sta_60ghz">STA 60G${sortIcon('sta_60ghz')}</th>` : ''}
      ${cols.signal5 ? `<th class="cell-signal sortable" data-sort="signal_5ghz" title="AP receive signal for airMAX, airFiber, LTU or Wave 5 GHz">AP RX${sortIcon('signal_5ghz')}</th>` : ''}
      ${cols.signal5c0 ? `<th class="cell-signal sortable" data-sort="signal_5ghz_c0">AP C0${sortIcon('signal_5ghz_c0')}</th>` : ''}
      ${cols.signal5c1 ? `<th class="cell-signal sortable" data-sort="signal_5ghz_c1">AP C1${sortIcon('signal_5ghz_c1')}</th>` : ''}
      ${cols.sta5 ? `<th class="cell-signal sortable" data-sort="sta_5ghz" title="Station receive signal for airMAX, airFiber, LTU or Wave 5 GHz">STA RX${sortIcon('sta_5ghz')}</th>` : ''}
      ${cols.sta5c0 ? `<th class="cell-signal sortable" data-sort="sta_5ghz_c0">STA C0${sortIcon('sta_5ghz_c0')}</th>` : ''}
      ${cols.sta5c1 ? `<th class="cell-signal sortable" data-sort="sta_5ghz_c1">STA C1${sortIcon('sta_5ghz_c1')}</th>` : ''}
      ${cols.dir ? '<th class="cell-dir">Dir</th>' : ''}
      ${cols.health ? '<th class="cell-health">Health</th>' : ''}
      ${cols.distance ? `<th class="cell-distance sortable" data-sort="distance">Dist${sortIcon('distance')}</th>` : ''}
      ${cols.capacity ? `<th class="cell-capacity sortable" data-sort="capacity">Capacity${sortIcon('capacity')}</th>` : ''}
      ${cols.firmware ? `<th class="cell-firmware sortable" data-sort="firmware">Firmware${sortIcon('firmware')}</th>` : ''}
      <th class="cell-actions cell-header-tools">${buildDashboardHeaderTools(cols)}</th>
    </tr>
  `
}

function getDeviceRowClasses(device) {
  const classes = []
  if (device.parent_id && !device.managed) classes.push('sta-row')
  if (device.managed) classes.push('managed-row')
  if (device.alertable === false) classes.push('not-alertable-row')
  if (store.selectedDevice === device.id) classes.push('selected')
  return classes.join(' ')
}

// Render canonical row cells for both table modes.
function renderDeviceRowContent(device, cols) {
  const isSTA = !!device.parent_id && !device.managed
  const isOnline = device.online
  const status = isOnline ? 'online' : (device.db_status === 'offline' ? 'offline' : 'unknown')
  
  // Device name - prefer hostname, then product+IP combo, then just IP
  const deviceName = escapeHTML(device.hostname || (device.product ? `${device.product} (${device.ip_address})` : device.ip_address) || device.mac || 'Unknown')

  // APs are already visually top-level, so only directly managed stations
  // need role badges. Alertability is shown in the host pane rather than as a
  // persistent dashboard pill; temporary silences remain visible here.
  const inferredRole = String(device.role || (device.parent_id ? 'sta' : 'ap')).toLowerCase()
  const directBadge = (device.managed && inferredRole !== 'ap')
    ? `<span class="direct-badge" title="Directly managed (Add IP/Bulk)">DIRECT</span>`
    : ''
  const managedStaBadge = (device.managed && inferredRole === 'sta') ? `<span class="role-badge sta">STA</span>` : ''
  const alertSilenced = device.alert_silenced_until && new Date(device.alert_silenced_until).getTime() > Date.now()
  const alertSilencedBadge = alertSilenced ? `<span class="role-badge muted" title="Alerts temporarily silenced">SILENCED</span>` : ''

  // 60GHz signal - prefer server-computed quality (Go > JS)
  const signal60 = device.signal_60ghz || 0
  const signal60Display = signal60 ? `${signal60} dBm` : '-'
  const signal60Quality = device.radio_60ghz?.signal_quality
  const signal60Class = signal60 ? getSignalClassFromQuality(signal60Quality, signal60, '60ghz') : ''
  
  // STA 60GHz signal (remote)
  const sta60 = getSTASignal60GHz(device)
  const sta60Quality = device.radio_60ghz?.remote_signal_quality
  const colSta60 = cols.sta60 ? `<td class="cell-signal ${sta60 ? getSignalClassFromQuality(sta60Quality, sta60, '60ghz') : ''}">${sta60 ? `${sta60} dBm` : '-'}</td>` : ''
  
  // The shared signal columns also carry airMAX, airFiber and LTU links.
  const linkLabel = getRadioLabel(getLinkRadio(device) || device.radio_ltu, device.radio_ltu ? 'ltu' : '5ghz', device.platform)
  const chains = getSignal5GHzChains(device)
  const signal5Combined = getSignal5GHz(device)
  const signal5Quality = device.radio_5ghz?.signal_quality || device.radio_ltu?.signal_quality
  const signal5C0 = chains[0] || 0
  const signal5C1 = chains[1] || 0
  
  const col5Combined = cols.signal5 ? `<td title="${linkLabel}" class="cell-signal cell-signal-5ghz ${signal5Combined ? getSignalClassFromQuality(signal5Quality, signal5Combined, '5ghz') : ''}">${signal5Combined ? `${signal5Combined} dBm` : '-'}</td>` : ''
  // Per-chain: no server quality, use JS (but these are rarely shown)
  const col5C0 = cols.signal5c0 ? `<td class="cell-signal ${signal5C0 ? getSignalClass5(signal5C0) : ''}">${signal5C0 || '-'}</td>` : ''
  const col5C1 = cols.signal5c1 ? `<td class="cell-signal ${signal5C1 ? getSignalClass5(signal5C1) : ''}">${signal5C1 || '-'}</td>` : ''
  
  // Station receive signal
  const staChains = getSTASignal5GHzChains(device)
  const sta5Combined = getSTASignal5GHz(device)
  const sta5Quality = device.radio_5ghz?.remote_signal_quality || device.radio_ltu?.remote_signal_quality || device.remote_signal_quality
  const sta5C0 = staChains[0] || 0
  const sta5C1 = staChains[1] || 0
  
  const colSta5Combined = cols.sta5 ? `<td title="${linkLabel}" class="cell-signal ${sta5Combined ? getSignalClassFromQuality(sta5Quality, sta5Combined, '5ghz') : ''}">${sta5Combined ? `${sta5Combined} dBm` : '-'}</td>` : ''
  // Per-chain: no server quality, use JS
  const colSta5C0 = cols.sta5c0 ? `<td class="cell-signal ${sta5C0 ? getSignalClass5(sta5C0) : ''}">${sta5C0 || '-'}</td>` : ''
  const colSta5C1 = cols.sta5c1 ? `<td class="cell-signal ${sta5C1 ? getSignalClass5(sta5C1) : ''}">${sta5C1 || '-'}</td>` : ''

  // Directional diagnosis (DL/UL)
  const colDir = cols.dir ? `<td class="cell-dir">${renderDirectionalCell(device)}</td>` : ''
  
  // Health
  const healthSignal = signal60 || signal5Combined || 0
  const healthBand = signal60 ? '60ghz' : '5ghz'
  const healthCol = cols.health ? `<td class="cell-health">${getSignalBars(healthSignal, healthBand)}</td>` : ''
  
  // Other columns
  const siteName = escapeHTML(device.site_name || '-')
  const distanceStr = device.distance ? `${(device.distance / 1000).toFixed(2)} km` : '-'
  const capacity = device.capacity_60ghz || device.capacity_ltu || device.capacity_5ghz || 0
  const capacityStr = capacity ? `${(capacity / 1e6).toFixed(0)} Mbps` : '-'
  const firmware = escapeHTML(getDisplayFirmware(device))
  const escapedMAC = escapeHTML(device.mac || '-')
  const escapedProduct = escapeHTML(device.product || device.model || '-')
  
  return `
    <td class="cell-checkbox"><input type="checkbox" aria-label="Select ${deviceName}" data-id="${device.id}" ${store.isBulkSelected(device.id) ? 'checked' : ''} /></td>
    ${cols.status !== false ? `<td class="cell-status"><span class="status-dot ${status}" title="${escapeAttr(store.getStatusReason(device) || '')}"></span></td>` : ''}
    ${cols.name !== false ? `
      <td class="cell-name" title="${deviceName}">
        ${isSTA ? '<span class="sta-indent" aria-hidden="true">+-</span>' : ''}
        <span class="device-name">${deviceName}</span>${directBadge}${managedStaBadge}${alertSilencedBadge}
      </td>
    ` : ''}
    ${cols.ip !== false ? `<td class="cell-ip">${escapeHTML(device.ip_address || '-')}</td>` : ''}
    ${cols.mac ? `<td class="cell-mac">${escapedMAC}</td>` : ''}
    ${cols.product !== false ? `<td class="cell-product" title="${escapedProduct}">${escapedProduct}</td>` : ''}
    ${cols.site !== false ? `<td class="cell-site" title="${siteName}">${siteName}</td>` : ''}
    ${cols.signal60 !== false ? `<td class="cell-signal cell-signal-60 ${signal60Class}">${signal60Display}</td>` : ''}
    ${colSta60}
    ${col5Combined}
    ${col5C0}
    ${col5C1}
    ${colSta5Combined}
    ${colSta5C0}
    ${colSta5C1}
    ${colDir}
    ${healthCol}
    ${cols.distance !== false ? `<td class="cell-distance">${distanceStr}</td>` : ''}
    ${cols.capacity !== false ? `<td class="cell-capacity">${capacityStr}</td>` : ''}
    ${cols.firmware !== false ? `<td class="cell-firmware" title="${firmware}">${firmware}</td>` : ''}
    <td class="cell-actions">${renderDeviceActions(device, deviceName)}</td>
  `
}

function renderDeviceActions(device, deviceName) {
  if (store.reviewingHiddenRadios) {
    return `<button class="btn btn-xs btn-secondary btn-restore-radio" type="button" data-id="${device.id}"
      aria-label="Restore ${deviceName} to dashboard">Restore</button>`
  }
  return `
    <button class="btn btn-icon-xs btn-refresh" data-id="${device.id}" title="Refresh"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg></button>
    <button class="btn btn-icon-xs btn-upgrade" data-id="${device.id}" title="Upgrade"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"/></svg></button>
    <button class="btn btn-icon-xs btn-danger btn-delete" data-id="${device.id}" title="Delete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg></button>
  `
}

// Handle row click in virtual table
function handleVirtualRowClick(device, tr, e) {
  // Clicks on SVG paths inside buttons have tagName of 'path'/'svg'. Use closest()
  // so action buttons work reliably.
  const btn = e.target.closest('button')
  if (btn) {
    if (btn.classList.contains('btn-refresh')) {
      handleRefreshClick(device.id, btn)
    } else if (btn.classList.contains('btn-upgrade')) {
      if (window.showUpgradeModal) window.showUpgradeModal(device.id)
    } else if (btn.classList.contains('btn-delete')) {
      handleDeleteClick(device.id)
    }
    return
  }
  // Don't toggle selection when clicking the checkbox
  if (e.target.closest('input')) return
  
  toggleDeviceRow(tr, device.id)
}

function sortDevices(col, container) {
  if (store.sortColumn === col) {
    if (store.sortDirection === 'desc') {
      store.set({ sortColumn: null, sortDirection: 'asc' })
    } else {
      store.set({ sortDirection: 'desc' })
    }
  } else {
    store.set({ sortColumn: col, sortDirection: 'asc' })
  }
  
  renderDevices(container)
}

// Cleanup virtual table instance
function cleanupVirtualTableInstance() {
  if (virtualTableInstance) {
    try {
      virtualTableInstance.destroy()
    } catch (e) {
      console.warn('Error destroying virtual table:', e)
    }
    virtualTableInstance = null
    setVirtualTableRef(null)
  }
}

// Handle refresh button click
async function handleRefreshClick(deviceId, button = null) {
  try {
    if (button) button.disabled = true
    await api.refreshDevice(deviceId)
    showToast('Refreshing...', 'info')
  } catch (e) {
    showToast('Refresh failed: ' + e.message, 'error')
  } finally {
    if (button?.isConnected) button.disabled = false
  }
}

// Handle delete button click  
async function handleDeleteClick(deviceId, renderContainer = null) {
  const confirmed = await requestConfirmation(
    'This device and its WaveControl inventory record will be removed. Discovered child devices may also disappear from the current view.',
    {
      title: 'Delete device?',
      eyebrow: 'Inventory change',
      confirmText: 'Delete device',
      tone: 'danger',
      calloutTitle: 'This action removes the selected device from WaveControl.'
    }
  )
  if (!confirmed) return
  
  try {
    await api.deleteDevice(deviceId)

    // IMPORTANT: Avoid re-fetching the entire /api/devices list after a delete.
    // On large installs (5k+), that can cause rate limiting and UI stalls.
    // Instead, remove the device locally and let the next poll refresh resync.
    const current = store.devices || []
    const newDevices = current.filter(d => d.id !== deviceId && d.parent_id !== deviceId)

    // If the selected device (or its parent) was removed, clear selection.
    const selected = store.selectedDevice
    const selectedStillExists = selected ? newDevices.some(d => d.id === selected) : true
    store.set({ devices: newDevices, selectedDevice: selectedStillExists ? selected : null })

    try { renderTree() } catch (e) {}
    const container = renderContainer ||
      virtualTableInstance?.container?.closest('.devices-split-view')?.parentElement ||
      null
    if (container) {
      renderDevices(container)
    } else if (virtualTableInstance) {
      virtualTableInstance.setData(getSortedFilteredDevices())
    }

    // Hide detail panel if selection was cleared
    if (!selectedStillExists) {
      document.getElementById('detailPanel')?.classList.add('hidden')
    }

    // Update header counts (throttled)
    triggerUpdateCounts()
    showToast('Device deleted', 'success')
  } catch (e) {
    showToast('Delete failed: ' + e.message, 'error')
  }
}

// Destroy virtual table on page navigation
export function cleanupVirtualTable() {
  deviceResizeObserver.disconnect()
  deviceHeader = null
  deviceRowHeight = 0
  cleanupVirtualTableInstance()
}

// ==========================================================================
// End Virtual Table Renderer
// ==========================================================================

// Render a regular table row around the canonical cell renderer.
function renderDeviceRow(device, cols = {}) {
  const escapedIP = escapeAttr(device.ip_address || '')
  return `
    <tr data-id="${device.id}" data-ip="${escapedIP}" class="${getDeviceRowClasses(device)}">
      ${renderDeviceRowContent(device, cols)}
    </tr>
  `
}

export function refreshDeviceTableRow(deviceId) {
  const id = Number(deviceId)
  if (!Number.isFinite(id)) return false

  const device = store.getDeviceById(id)
  if (!device) return false

  // In virtual mode, keep using its batching/update path.
  if (virtualTableInstance) {
    virtualTableInstance.updateById(id, {})
    return true
  }

  const row = document.querySelector(`.devices-split-view .device-table tbody tr[data-id="${id}"]`)
  if (!row) return false

  const transient = ['highlighted', 'context-menu-target'].filter(cls => row.classList.contains(cls))
  const active = document.activeElement
  let focusSelector = null
  if (active && row.contains(active)) {
    if (active.matches('input[type="checkbox"][data-id]')) {
      focusSelector = `input[type="checkbox"][data-id="${active.dataset.id}"]`
    } else if (active.matches('button[data-id]')) {
      const actionClass = ['btn-refresh', 'btn-upgrade', 'btn-delete', 'btn-restore-radio'].find(cls => active.classList.contains(cls))
      if (actionClass) focusSelector = `button.${actionClass}[data-id="${active.dataset.id}"]`
    }
  }

  row.dataset.ip = device.ip_address || ''
  row.className = getDeviceRowClasses(device)
  transient.forEach(cls => row.classList.add(cls))
  row.innerHTML = renderDeviceRowContent(device, store.columns)

  const renderContainer = row.closest('.devices-split-view')?.parentElement || document.getElementById('app')
  if (renderContainer) bindRegularRowActions(row, renderContainer)

  if (focusSelector) row.querySelector(focusSelector)?.focus({ preventScroll: true })
  return true
}

// Signal thresholds - must match app.js SIGNAL_THRESHOLDS and Go store.go
const SIGNAL_THRESHOLDS = {
  '60ghz': { good: -55, fair: -65 },
  '5ghz': { good: -62, fair: -70 }
}

// Get signal CSS class from pre-computed quality (Go > JS)
// Falls back to JS computation if server quality not available
function getSignalClassFromQuality(quality, level, band) {
  // Prefer server-computed quality
  if (quality) {
    return `signal-${quality}`
  }
  // Fallback to JS computation
  return band === '60ghz' ? getSignalClass60(level) : getSignalClass5(level)
}

// Signal class for 60GHz
function getSignalClass60(level) {
  if (!level) return ''
  const t = SIGNAL_THRESHOLDS['60ghz']
  if (level >= t.good + 5) return 'signal-excellent'
  if (level > t.good) return 'signal-good'
  if (level > t.fair) return 'signal-fair'
  return 'signal-poor'
}

// Signal class for 5GHz/LTU/airMAX
function getSignalClass5(level) {
  if (!level) return ''
  const t = SIGNAL_THRESHOLDS['5ghz']
  if (level >= t.good + 5) return 'signal-excellent'
  if (level > t.good) return 'signal-good'
  if (level > t.fair) return 'signal-fair'
  return 'signal-poor'
}

// Generate signal bars HTML - optimized to avoid allocations in hot path
function getSignalBars(level, band = '5ghz') {
  if (!level) return '<div class="signal-bars"></div>'
  
  const t = SIGNAL_THRESHOLDS[band] || SIGNAL_THRESHOLDS['5ghz']
  // 5 bars: excellent (>good+5), very good (>good), good (>good-5), fair (>fair), poor
  let bars = 1
  if (level >= t.good + 5) bars = 5
  else if (level >= t.good) bars = 4
  else if (level >= t.good - 5) bars = 3
  else if (level >= t.fair) bars = 2
  
  const cls = bars >= 4 ? 'excellent' : bars >= 3 ? 'good' : bars >= 2 ? 'fair' : 'poor'
  
  // Build string without array allocation
  let barsHtml = ''
  for (let i = 1; i <= 5; i++) {
    barsHtml += '<div class="signal-bar' + (i <= bars ? ' active' : '') + '"></div>'
  }
  
  return '<div class="signal-bars ' + cls + '">' + barsHtml + '</div>'
}

// Directional RF thresholds (must match app.js DIR_THRESHOLDS)
// Values are intentionally conservative so we can differentiate UL vs DL issues without
// over-alerting.
// - CINR/SNR are dB and higher is better
// - Link score is a 0-100 quality score where higher is better
// - EVM is treated as "higher is better" (AirMAX exposes it that way)
const DIR_THRESHOLDS = {
  cinr: { good: 20, fair: 15, poor: 12 },
  snr:  { good: 25, fair: 18, poor: 12 },
  link_score: { good: 90, fair: 80, poor: 60 },
  evm:  { good: 17, fair: 13, poor: 9 }
}

function getWorseQuality(a, b) {
  const rank = { poor: 3, fair: 2, good: 1, unknown: 0 }
  return (rank[a] >= rank[b]) ? a : b
}

// Numeric rank for quality strings. Higher is worse.
function qualityRank(q) {
  const rank = { poor: 3, fair: 2, good: 1, unknown: 0 }
  const v = rank[q]
  return (v === undefined) ? 0 : v
}

function metricQuality(val, thresholds) {
  if (val === null || val === undefined || Number.isNaN(val)) return 'unknown'
  if (val < thresholds.poor) return 'poor'
  if (val < thresholds.fair) return 'fair'
  return 'good'
}

function getDirectionalRadio(device) {
  const r60 = device?.radio_60ghz || null
  const r6  = device?.radio_6ghz  || null
  const r5  = device?.radio_5ghz  || null
  const rltu = device?.radio_ltu  || null

  const radios = [r60, r6, r5, rltu].filter(Boolean)
  if (radios.length === 0) return null

  const connected = radios.find(r => r?.connected)
  return connected || radios[0]
}

function getStaDirectionalInfo(device) {
  const radio = getDirectionalRadio(device)
  if (!radio) return null

  const dlCinr = radio?.cinr?.dl
  const ulCinr = radio?.cinr?.ul

  // SNR fields may be absent depending on platform; when possible, compute an SNR estimate from
  // (signal - noise floor). Note: for Wave, noise floor is long-term average; still useful.
  let dlSNR = radio?.remote_snr
  let ulSNR = radio?.snr
  if ((dlSNR === null || dlSNR === undefined) && radio?.remote_signal !== null && radio?.remote_signal !== undefined && radio?.remote_noise_floor !== null && radio?.remote_noise_floor !== undefined) {
    const v = radio.remote_signal - radio.remote_noise_floor
    if (Number.isFinite(v)) dlSNR = v
  }
  if ((ulSNR === null || ulSNR === undefined) && radio?.signal !== null && radio?.signal !== undefined && radio?.noise_floor !== null && radio?.noise_floor !== undefined) {
    const v = radio.signal - radio.noise_floor
    if (Number.isFinite(v)) ulSNR = v
  }

  // Some platforms expose a per-radio link_score, while others expose it at the device level.
  const dlLinkScore = radio?.link_score?.dl ?? device?.link_score?.dl
  const ulLinkScore = radio?.link_score?.ul ?? device?.link_score?.ul

  const dlEVM = radio?.evm?.dl
  const ulEVM = radio?.evm?.ul

  // Prefer CINR if present; then SNR; then platform link score.
  const dlPrimary = (dlCinr !== null && dlCinr !== undefined) ? { type: 'cinr', val: dlCinr } :
                    (dlSNR  !== null && dlSNR  !== undefined) ? { type: 'snr',  val: dlSNR  } :
                    (dlLinkScore !== null && dlLinkScore !== undefined) ? { type: 'link_score', val: dlLinkScore } : null
  const ulPrimary = (ulCinr !== null && ulCinr !== undefined) ? { type: 'cinr', val: ulCinr } :
                    (ulSNR  !== null && ulSNR  !== undefined) ? { type: 'snr',  val: ulSNR  } :
                    (ulLinkScore !== null && ulLinkScore !== undefined) ? { type: 'link_score', val: ulLinkScore } : null

  let dlQuality = dlPrimary ? metricQuality(dlPrimary.val, DIR_THRESHOLDS[dlPrimary.type]) : 'unknown'
  let ulQuality = ulPrimary ? metricQuality(ulPrimary.val, DIR_THRESHOLDS[ulPrimary.type]) : 'unknown'

  // If EVM exists, use it as a secondary constraint (it can reveal TX chain issues even when
  // CINR/SNR look ok). We conservatively pick the worse bucket.
  if (dlEVM !== null && dlEVM !== undefined) {
    dlQuality = getWorseQuality(dlQuality, metricQuality(dlEVM, DIR_THRESHOLDS.evm))
  }
  if (ulEVM !== null && ulEVM !== undefined) {
    ulQuality = getWorseQuality(ulQuality, metricQuality(ulEVM, DIR_THRESHOLDS.evm))
  }

  return {
    dl: { quality: dlQuality, cinr: dlCinr, snr: dlSNR, link_score: dlLinkScore, evm: dlEVM },
    ul: { quality: ulQuality, cinr: ulCinr, snr: ulSNR, link_score: ulLinkScore, evm: ulEVM },
  }
}

function summarizeAPDirectional(device) {
  if (!device || device.parent_id) return null
  const stas = store.getInventorySTAs(device.id)
  const infos = []
  for (const sta of stas) {
    const info = getStaDirectionalInfo(sta)
    if (info) infos.push({ sta, info })
  }
  if (infos.length === 0) return null

  const counts = {
    total: infos.length,
    dl: { good: 0, fair: 0, poor: 0, unknown: 0 },
    ul: { good: 0, fair: 0, poor: 0, unknown: 0 },
  }
  for (const { info } of infos) {
    counts.dl[info.dl.quality] = (counts.dl[info.dl.quality] || 0) + 1
    counts.ul[info.ul.quality] = (counts.ul[info.ul.quality] || 0) + 1
  }

  // Heuristic: flag AP-wide issues if a material fraction of STAs are degraded
  const frac = (n) => n / Math.max(1, counts.total)
  const apDL = (frac(counts.dl.poor) >= 0.3 || counts.dl.poor >= 2) ? 'poor' :
               (frac(counts.dl.fair) >= 0.3 || counts.dl.fair >= 2) ? 'fair' : 'good'
  const apUL = (frac(counts.ul.poor) >= 0.3 || counts.ul.poor >= 2) ? 'poor' :
               (frac(counts.ul.fair) >= 0.3 || counts.ul.fair >= 2) ? 'fair' : 'good'

  return { apDL, apUL, counts, infos }
}

function renderDirBadges(dlQuality, ulQuality, title, badgeTextDL = 'DL', badgeTextUL = 'UL') {
  const dl = dlQuality || 'unknown'
  const ul = ulQuality || 'unknown'
  return `<span class="dir-badges" title="${escapeAttr(title || '')}">
    <span class="health-badge ${dl}">${escapeHTML(badgeTextDL)}</span>
    <span class="health-badge ${ul}">${escapeHTML(badgeTextUL)}</span>
  </span>`
}

function renderDirBadgeSolo(quality, badgeText, title) {
  const q = quality || 'unknown'
  return `<span class="dir-badges" title="${escapeAttr(title || '')}">
    <span class="health-badge ${q}">${escapeHTML(badgeText || '')}</span>
  </span>`
}

export function renderDirectionalCell(device) {
  if (!device) return '-'

  // AP summary
  if (!device.parent_id) {
    const sum = summarizeAPDirectional(device)
    if (!sum) return '-'
    const c = sum.counts
    const title = `Directional summary across ${c.total} STA(s)\n` +
      `DL (AP→STA): ${c.dl.poor} poor, ${c.dl.fair} fair, ${c.dl.good} good\n` +
      `UL (STA→AP): ${c.ul.poor} poor, ${c.ul.fair} fair, ${c.ul.good} good`
    return renderDirBadges(sum.apDL, sum.apUL, title)
  }

  // STA link
  const info = getStaDirectionalInfo(device)
  if (!info) return '-'

  const fmt = (v) => (v === null || v === undefined || Number.isNaN(v)) ? '-' : `${v}`
  const title = `Downlink (AP→STA): CINR ${fmt(info.dl.cinr)} dB, SNR ${fmt(info.dl.snr)} dB, EVM ${fmt(info.dl.evm)} dB\n` +
                `Uplink (STA→AP): CINR ${fmt(info.ul.cinr)} dB, SNR ${fmt(info.ul.snr)} dB, EVM ${fmt(info.ul.evm)} dB`
  return renderDirBadges(info.dl.quality, info.ul.quality, title)
}

function renderDirectionalDetailSection(device) {
  if (!device || !device.directional) return ''

  // STA: show per-link UL/DL diagnosis
  if (device.role === 'sta') {
    const info = getStaDirectionalInfo(device)
    if (!info) return ''

    const hasVal = (v) => v !== null && v !== undefined && !Number.isNaN(v)
    const hasAnyMetric =
      hasVal(info.dl.cinr) || hasVal(info.dl.snr) || hasVal(info.dl.evm) ||
      hasVal(info.ul.cinr) || hasVal(info.ul.snr) || hasVal(info.ul.evm)

    const fmt = (v) => (v === null || v === undefined || Number.isNaN(v)) ? '-' : `${v}`

    if (!hasAnyMetric) {
      return `
        <div class="detail-section">
          <h4>Directional Diagnosis</h4>
          <div class="detail-note">
            Directional metrics unavailable (no CINR/SNR/EVM reported by this device yet).
          </div>
        </div>
      `
    }

    const note = ''

    return `
      <div class="detail-section">
        <h4>Directional Diagnosis</h4>
        <div class="detail-grid">
          <div class="detail-label">Downlink (AP→STA)</div>
          <div class="detail-value">${renderDirBadgeSolo(info.dl.quality, 'DL', 'Downlink quality')} <span class="text-small">CINR ${fmt(info.dl.cinr)} dB • SNR ${fmt(info.dl.snr)} dB • EVM ${fmt(info.dl.evm)} dB</span></div>

          <div class="detail-label">Uplink (STA→AP)</div>
          <div class="detail-value">${renderDirBadgeSolo(info.ul.quality, 'UL', 'Uplink quality')} <span class="text-small">CINR ${fmt(info.ul.cinr)} dB • SNR ${fmt(info.ul.snr)} dB • EVM ${fmt(info.ul.evm)} dB</span></div>
        </div>
        ${note}
      </div>
    `
  }

  // AP: aggregate per-station directional quality
  if (device.role === 'ap') {
    const sum = summarizeAPDirectional(device)
    if (!sum) return ''

    const c = sum.counts
    const dlNoData = c.dl.unknown || 0
    const ulNoData = c.ul.unknown || 0

    const dlIssues = (c.dl.poor > 0 || c.dl.fair > 0)
    const ulIssues = (c.ul.poor > 0 || c.ul.fair > 0)
    const anyIssues = dlIssues || ulIssues

    const anyData = (c.dl.good + c.dl.fair + c.dl.poor + c.ul.good + c.ul.fair + c.ul.poor) > 0

    const fmtCounts = (obj, noData) => {
      const base = `${obj.poor} poor • ${obj.fair} fair • ${obj.good} good`
      return noData ? `${base} • ${noData} unknown` : base
    }

    const worstMetric = (dir) => {
      if (dir.cinr !== null && dir.cinr !== undefined) return dir.cinr
      if (dir.snr !== null && dir.snr !== undefined) return dir.snr
      if (dir.link_score !== null && dir.link_score !== undefined) return dir.link_score
      if (dir.evm !== null && dir.evm !== undefined) return dir.evm
      return 999
    }

    const withInfo = sum.stations.filter(x => x.info)

    const worstDL = dlIssues ? withInfo
      .filter(x => ['poor', 'fair'].includes(x.info.dl.quality))
      .sort((a, b) => {
        const r = qualityRank(b.info.dl.quality) - qualityRank(a.info.dl.quality) // worse first
        if (r !== 0) return r
        return worstMetric(a.info.dl) - worstMetric(b.info.dl) // lower is worse
      })
      .slice(0, 10) : []

    const worstUL = ulIssues ? withInfo
      .filter(x => ['poor', 'fair'].includes(x.info.ul.quality))
      .sort((a, b) => {
        const r = qualityRank(b.info.ul.quality) - qualityRank(a.info.ul.quality) // worse first
        if (r !== 0) return r
        return worstMetric(a.info.ul) - worstMetric(b.info.ul) // lower is worse
      })
      .slice(0, 10) : []

    const renderStaList = (items, direction) => {
      if (!items.length) return ''
      const title = direction === 'dl' ? 'Worst Downlink stations' : 'Worst Uplink stations'
      const rows = items.map(x => {
        const sta = x.sta
        const info = getStaDirectionalInfo(sta)
        const badge = info ? (direction === 'dl'
          ? renderDirBadgeSolo(info.dl.quality, 'DL', 'Downlink quality')
          : renderDirBadgeSolo(info.ul.quality, 'UL', 'Uplink quality')) : ''
        const label = sta.name || sta.mac || sta.ip || 'STA'
        return `<li><a href="#?device=${encodeURIComponent(sta.id)}" title="${buildDirTooltip(sta)}">${escapeHtml(label)}</a> ${badge}</li>`
      }).join('')
      return `<div class="detail-subsection"><div class="detail-subtitle">${title}</div><ul class="detail-list">${rows}</ul></div>`
    }

    let note = ''
    if (!anyData && (dlNoData > 0 || ulNoData > 0)) {
      note = `
        <div class="detail-note">
          Directional metrics unavailable for connected stations (no CINR/SNR/EVM/link score reported yet).
        </div>`
    }

    return `
      <div class="detail-section">
        <h4>Directional Diagnosis</h4>
        <div class="detail-grid">
          <div class="detail-label">Stations analyzed</div>
          <div class="detail-value">${sum.total}</div>

          <div class="detail-label">Downlink (AP→STA)</div>
          <div class="detail-value">${renderDirBadgeSolo('unknown', 'DL', 'Downlink summary')} <span class="text-small">${fmtCounts(c.dl, dlNoData)}</span></div>

          <div class="detail-label">Uplink (STA→AP)</div>
          <div class="detail-value">${renderDirBadgeSolo('unknown', 'UL', 'Uplink summary')} <span class="text-small">${fmtCounts(c.ul, ulNoData)}</span></div>
        </div>
        ${renderStaList(worstDL, 'dl')}
        ${renderStaList(worstUL, 'ul')}
        ${note}
      </div>
    `
  }

  return ''
}

// Render device detail panel
export function renderDeviceDetail(panel, device) {
  if (!panel || !device) return
  
  const linkRadio = getLinkRadio(device)
  const role = String(device.role || (!device.parent_id ? 'ap' : 'sta')).toLowerCase()
  const isAP = role === 'ap'
  const roleLabel = isAP ? 'AP' : 'STA'
  const status = store.getStatus(device)
  const statusText = status.charAt(0).toUpperCase() + status.slice(1)
  const statusReason = store.getStatusReason(device)
  const hasMacMismatch = statusReason === 'mac_mismatch'
  const identityMismatch = device.identity_mismatch || null
  const observedMacs = identityMismatch && Array.isArray(identityMismatch.observed_macs)
    ? identityMismatch.observed_macs
    : []
  const observedMacText = observedMacs.length ? observedMacs.join(', ') : 'Refresh to capture observed MAC'
  const mismatchCopy = isAP
    ? 'This usually means the AP was replaced or the IP now belongs to a different device. Learning the replacement MAC will also update child station parent references.'
    : 'This usually means the managed station radio was replaced or the IP now belongs to a different device. Learning the replacement MAC keeps the AP association unchanged.'
  
  // Get live stats if available
  const ls = device.live_stats || {}
  const net = device.network || ls.network || {}

  
  // GPS string
  const gpsStr = (device.gps_lat && device.gps_lon) 
    ? `${device.gps_lat.toFixed(6)}, ${device.gps_lon.toFixed(6)}` 
    : '-'
  const alertable = device.alertable !== false
  const alertSilencedUntil = device.alert_silenced_until ? new Date(device.alert_silenced_until) : null
  const alertSilencedActive = alertSilencedUntil && !Number.isNaN(alertSilencedUntil.getTime()) && alertSilencedUntil.getTime() > Date.now()
  const alertSilenceText = alertSilencedActive ? alertSilencedUntil.toLocaleString() : '-'
  
  panel.innerHTML = `
    <div class="detail-header">
      <div class="detail-title">
        <span class="status-dot ${status}" title="${escapeAttr(store.getStatusReason(device) || '')}"></span>
        <h3>${escapeHTML(device.hostname || (device.product ? `${device.product} (${device.ip_address})` : device.ip_address) || 'Device Details')}</h3>
        <span class="detail-role ${isAP ? 'ap' : 'sta'}">${roleLabel}</span>
      </div>
      <button class="panel-close">&times;</button>
    </div>
    <div class="detail-body">
      <div class="detail-quick-actions">
		<button class="btn btn-sm" data-wc-action="open-device-ui" data-device-id="${escapeAttr(device.id)}">Open UI</button>
        <button class="btn btn-sm" data-wc-action="refresh-device" data-device-id="${device.id}">Refresh</button>
        <button class="btn btn-sm btn-danger" data-wc-action="reboot-device" data-device-id="${device.id}">Reboot</button>
        ${hasMacMismatch ? `<button class="btn btn-sm btn-warning" data-wc-action="learn-replacement-mac" data-device-id="${device.id}">Learn replacement MAC</button>` : ''}
        <button class="btn btn-sm btn-primary" data-wc-action="show-upgrade-modal" data-device-id="${device.id}">Upgrade</button>
      </div>
      
      ${hasMacMismatch ? `
        <div class="detail-mismatch-panel">
          <div class="detail-mismatch-title">MAC mismatch detected</div>
          <div class="detail-mismatch-copy">The ${roleLabel} row expected <code>${escapeHTML(identityMismatch?.expected_mac || device.mac || '-')}</code> at <code>${escapeHTML(device.ip_address || '-')}</code>, but the device there reported <code>${escapeHTML(observedMacText)}</code>. ${escapeHTML(mismatchCopy)}</div>
          <div class="detail-mismatch-actions">
            <button class="btn btn-sm btn-warning" data-wc-action="learn-replacement-mac" data-device-id="${device.id}">Learn replacement MAC</button>
            <button class="btn btn-sm" data-wc-action="refresh-device" data-device-id="${device.id}">Refresh</button>
          </div>
        </div>
      ` : ''}

      <div class="detail-section">
        <h4>Identity</h4>
        <div class="detail-grid">
          <div class="detail-label">IP Address</div>
          <div class="detail-value">${escapeHTML(device.ip_address || '-')}</div>
          
          <div class="detail-label">MAC</div>
          <div class="detail-value">${escapeHTML(device.mac || '-')}</div>
          
          <div class="detail-label">Product</div>
          <div class="detail-value">${escapeHTML(device.product || device.model || '-')}</div>
          
          <div class="detail-label">Platform</div>
          <div class="detail-value">${escapeHTML(device.platform || '-')}</div>
          
          <div class="detail-label">Flavor</div>
          <div class="detail-value">${escapeHTML(device.flavor || '-')}</div>
          
          <div class="detail-label">Firmware</div>
          <div class="detail-value" title="${escapeAttr(device.firmware || '')}">${escapeHTML(getDisplayFirmware(device))}</div>

					${(device.managed && String(device.role || '').toLowerCase() !== 'ap') ? `
            <div class="detail-label">Direct</div>
            <div class="detail-value"><span class="direct-badge">DIRECT</span> (Add IP/Bulk)</div>
          ` : ''}
        </div>
      </div>
      
      <div class="detail-section">
        <h4>Status</h4>
        <div class="detail-grid">
          <div class="detail-label">Status</div>
          <div class="detail-value"><span class="status-dot ${status}" title="${escapeAttr(store.getStatusReason(device) || '')}"></span> ${statusText}</div>
          ${statusReason ? `
            <div class="detail-label">Reason</div>
            <div class="detail-value">${escapeHTML(statusReason)}</div>
          ` : ''}
          
          <div class="detail-label">Uptime</div>
          <div class="detail-value">${formatUptime(device.uptime || ls.uptime)}</div>
          
          ${device.last_seen ? `
            <div class="detail-label">Last Seen</div>
            <div class="detail-value">${new Date(device.last_seen).toLocaleString()}</div>
          ` : ''}
          
          ${device.power_time ? `
            <div class="detail-label">Power Time</div>
            <div class="detail-value">${formatUptime(device.power_time)}</div>
          ` : ''}
          
          ${device.service_uptime ? `
            <div class="detail-label">Service Uptime</div>
            <div class="detail-value">${formatUptime(device.service_uptime)}</div>
          ` : ''}
          
          ${isAP ? `
            <div class="detail-label">Connected Peers</div>
            <div class="detail-value">${device.peer_count || 0}</div>
          ` : ''}
          
          ${device.ssid ? `
            <div class="detail-label">SSID</div>
            <div class="detail-value">${escapeHTML(device.ssid)}</div>
          ` : ''}
          
          ${device.net_mode ? `
            <div class="detail-label">Network Mode</div>
            <div class="detail-value">${escapeHTML(device.net_mode)}</div>
          ` : ''}
          
          ${device.carrier_drop !== undefined ? `
            <div class="detail-label">Carrier Drop</div>
            <div class="detail-value ${device.carrier_drop ? 'text-warning' : ''}">${device.carrier_drop ? 'Yes' : 'No'}</div>
          ` : ''}
        </div>
      </div>

      <div class="detail-section">
        <h4>Alerting</h4>
        <div class="detail-grid">
          <div class="detail-label">Alertable</div>
          <div class="detail-value">
            <label class="form-check inline-check">
              <input type="checkbox" ${alertable ? 'checked' : ''} data-wc-change="toggle-alertable" data-device-id="${device.id}" />
              <span>${alertable ? 'Included in alert rules' : 'Excluded from alert rules'}</span>
            </label>
          </div>
          <div class="detail-label">Silenced until</div>
          <div class="detail-value">${escapeHTML(alertSilenceText)}</div>
          <div class="detail-label">Actions</div>
          <div class="detail-value detail-inline-actions">
            <button class="btn btn-sm btn-secondary" data-wc-action="silence-device" data-device-id="${device.id}" data-seconds="3600">Silence 1h</button>
            <button class="btn btn-sm btn-secondary" data-wc-action="silence-device" data-device-id="${device.id}" data-seconds="86400">Silence 24h</button>
            <button class="btn btn-sm btn-secondary" data-wc-action="clear-device-silence" data-device-id="${device.id}">Clear silence</button>
          </div>
          ${device.alert_notes ? `
            <div class="detail-label">Notes</div>
            <div class="detail-value">${escapeHTML(device.alert_notes)}</div>
          ` : ''}
          <div class="detail-label">Notes</div>
          <div class="detail-value"><button class="btn btn-sm btn-secondary" data-wc-action="edit-alert-notes" data-device-id="${device.id}">Edit notes</button></div>
        </div>
      </div>
      
      <div class="detail-section">
        <h4>Location</h4>
        <div class="detail-grid">
          <div class="detail-label">Site</div>
          <div class="detail-value">${escapeHTML(device.site_name || '-')}</div>
          
          <div class="detail-label">Region</div>
          <div class="detail-value">${escapeHTML(device.region_name || '-')}</div>
          
          <div class="detail-label">GPS</div>
          <div class="detail-value">${gpsStr}</div>
          
          ${device.distance ? `
            <div class="detail-label">Distance</div>
            <div class="detail-value">${(device.distance / 1000).toFixed(2)} km</div>
          ` : ''}
        </div>
      </div>
      
	      ${(device.parent_id || device.parent_mac) ? `
      <div class="detail-section">
        <h4>Hierarchy</h4>
        <div class="detail-grid">
          <div class="detail-label">Parent AP</div>
          <div class="detail-value">${(() => {
            if (device.parent_id) {
              const parent = store.devices.find(d => d.id === device.parent_id)
              if (parent) {
                const label = escapeHTML(parent.hostname || parent.ip_address || 'Unknown')
                const parentRole = String(parent.role || '').toLowerCase()
                const warn = parentRole === 'sta' ? ` <span class="detail-warning">⚠ parent is STA (possible loop)</span>` : ''
                return `<button type="button" class="detail-link detail-link-button" data-wc-action="select-device" data-device-id="${parent.id}">${label}</button>${warn}`
              }
            }
            return device.parent_mac ? `<span class="text-muted">${escapeHTML(device.parent_mac)} (offline)</span>` : '-'
          })()}</div>
          
          ${device.parent_mac ? `
            <div class="detail-label">Parent MAC</div>
            <div class="detail-value">${escapeHTML(device.parent_mac)}</div>
          ` : ''}
          
          ${device.ssid ? `
            <div class="detail-label">SSID</div>
            <div class="detail-value">${escapeHTML(device.ssid)}</div>
          ` : ''}
        </div>
      </div>
      ` : ''}
      
      ${device.orientation ? `
      <div class="detail-section">
        <h4>Orientation</h4>
        <div class="detail-grid">
          <div class="detail-label">Tilt</div>
          <div class="detail-value">${device.orientation.tilt?.toFixed(1) || 0}deg</div>
          <div class="detail-label">Roll</div>
          <div class="detail-value">${device.orientation.roll?.toFixed(1) || 0}deg</div>
          ${device.orientation.tilt24 !== undefined ? `
            <div class="detail-label">Tilt (24h avg)</div>
            <div class="detail-value">${device.orientation.tilt24?.toFixed(1) || 0}deg</div>
            <div class="detail-label">Roll (24h avg)</div>
            <div class="detail-value">${device.orientation.roll24?.toFixed(1) || 0}deg</div>
          ` : ''}
        </div>
      </div>
      ` : ''}
      
      ${device.cpu || device.ram || device.temperature ? `
      <div class="detail-section">
        <h4>Hardware</h4>
        <div class="detail-grid">
          ${device.temperature ? `
            <div class="detail-label">Temperature</div>
            <div class="detail-value">${device.temperature}degC</div>
          ` : ''}
          ${device.cpu && device.cpu.length > 0 ? `
            <div class="detail-label">CPU</div>
            <div class="detail-value">${device.cpu.map(c => `${c.usage}%`).join(' / ')}</div>
          ` : ''}
          ${device.ram && device.ram.total ? `
            <div class="detail-label">RAM</div>
            <div class="detail-value">${device.ram.usage || Math.round((1 - device.ram.free / device.ram.total) * 100)}% (${formatBytes(device.ram.free)} free)</div>
          ` : ''}
        </div>
      </div>
      ` : ''}
      
      ${net && (net.mode || net.data_ipv4_cidr || net.default_gateway || (Array.isArray(net.dns_servers) && net.dns_servers.length) || (net.mtu !== undefined && net.mtu !== null) || (net.mgmt_vlan !== undefined && net.mgmt_vlan !== null)) ? `
      <div class="detail-section">
        <h4>Network</h4>
        <div class="detail-grid">
          <div class="detail-label">Mode</div>
          <div class="detail-value">${escapeHTML(net.mode || '-')}</div>

          <div class="detail-label">MTU</div>
          <div class="detail-value">${(net.mtu !== undefined && net.mtu !== null) ? net.mtu : '-'}</div>

          <div class="detail-label">Mgmt VLAN</div>
          <div class="detail-value">${(net.mgmt_vlan !== undefined && net.mgmt_vlan !== null) ? net.mgmt_vlan : '-'}</div>

          <div class="detail-label">IPv4</div>
          <div class="detail-value">${escapeHTML(net.data_ipv4_cidr || '-')}</div>

          <div class="detail-label">Gateway</div>
          <div class="detail-value">${escapeHTML(net.default_gateway || '-')}</div>

          <div class="detail-label">DNS</div>
          <div class="detail-value">${Array.isArray(net.dns_servers) && net.dns_servers.length ? escapeHTML(net.dns_servers.join(', ')) : '-'}</div>
        </div>
      </div>
      ` : ''}

      <div class="detail-section">
        <h4>${device.platform === 'airmax' ? 'Capacity' : 'Throughput'}</h4>
        <div class="detail-grid">
          ${device.tx_rate ? `
            <div class="detail-label">${device.platform === 'airmax' ? 'DL Capacity' : 'TX Rate'}</div>
            <div class="detail-value">${formatRate(device.tx_rate)}</div>
          ` : ''}
          ${device.rx_rate ? `
            <div class="detail-label">${device.platform === 'airmax' ? 'UL Capacity' : 'RX Rate'}</div>
            <div class="detail-value">${formatRate(device.rx_rate)}</div>
          ` : ''}
        </div>
      </div>
      
      ${device.radio_60ghz ? `
      <div class="detail-section">
        <h4>${getRadioLabel(device.radio_60ghz, '60ghz', device.platform)}</h4>
        <div class="radio-perspectives">
          <div class="perspective">
            <h5>AP RX</h5>
            ${renderRadioSignalStats(device.radio_60ghz, getRadioBand(device.radio_60ghz, '60ghz'))}
          </div>
          ${device.radio_60ghz.remote_signal ? `
          <div class="perspective">
            <h5>STA RX</h5>
            ${renderRemoteSignalStats(device.radio_60ghz, getRadioBand(device.radio_60ghz, '60ghz'))}
          </div>
          ` : ''}
        </div>
      </div>
      ` : ''}
      
      ${device.radio_ltu ? `
      <div class="detail-section">
        <h4>LTU Radio</h4>
        <div class="radio-perspectives">
          <div class="perspective">
            <h5>${device.role === 'ap' ? 'Radio Info' : 'AP RX'}</h5>
            ${renderRadioSignalStats(device.radio_ltu, 'ltu')}
          </div>
          ${device.radio_ltu.remote_signal || device.radio_ltu.remote_signal_combined || device.remote_signal ? `
          <div class="perspective">
            <h5>STA RX</h5>
            ${device.radio_ltu.remote_signal || device.radio_ltu.remote_signal_combined ? renderRemoteSignalStats(device.radio_ltu, '5ghz') : renderLegacyRemoteSignal(device)}
          </div>
          ` : ''}
        </div>
      </div>
      ` : ''}
      
      ${device.platform === 'airmax' && device.remote_signal ? `
      <div class="detail-section">
        <h4>STA RX</h4>
        <div class="detail-grid">
          <div class="detail-label">Signal</div>
          <div class="detail-value">
            <div class="signal-display">
              ${getSignalBars(device.remote_signal, getRadioBand(linkRadio))}
              <span>${device.remote_signal} dBm</span>
            </div>
          </div>
          ${device.remote_noise_floor ? `
            <div class="detail-label">Noise Floor</div>
            <div class="detail-value">${device.remote_noise_floor} dBm</div>
          ` : ''}
          ${device.remote_signal_per_chain?.length ? `
            <div class="detail-label">Per-Chain</div>
            <div class="detail-value">${device.remote_signal_per_chain.join(' / ')} dBm</div>
          ` : ''}
        </div>
      </div>
      ` : ''}
      
      ${renderAirViewUtilizationSection(ls?.wireless?.airview_utilization)}
      ${renderRadioListSection(ls?.wireless?.radios)}

      ${linkRadio ? `
      <div class="detail-section">
        <h4>${getRadioLabel(linkRadio, '5ghz', device.platform)}</h4>
        ${device.platform === 'airmax' ? renderRadioStats(linkRadio) : `
        <div class="radio-perspectives">
          <div class="perspective">
            <h5>AP RX</h5>
            ${renderRadioSignalStats(linkRadio, '5ghz')}
          </div>
          ${linkRadio.remote_signal ? `
          <div class="perspective">
            <h5>STA RX</h5>
            ${renderRemoteSignalStats(linkRadio, '5ghz')}
          </div>
          ` : ''}
        </div>
        `}
      </div>
      ` : ''}

      ${device.radio_6ghz ? `
      <div class="detail-section">
        <h4>${getRadioLabel(device.radio_6ghz, '6ghz', device.platform)}</h4>
        ${device.platform === 'airmax' ? renderRadioStats(device.radio_6ghz) : `
        <div class="radio-perspectives">
          <div class="perspective">
            <h5>AP RX</h5>
            ${renderRadioSignalStats(device.radio_6ghz, '6ghz')}
          </div>
          ${device.radio_6ghz.remote_signal ? `
          <div class="perspective">
            <h5>STA RX</h5>
            ${renderRemoteSignalStats(device.radio_6ghz, '6ghz')}
          </div>
          ` : ''}
        </div>
        `}
      </div>
      ` : ''}
      
      ${device.link_score ? `
      <div class="detail-section">
        <h4>Link Score</h4>
        <div class="detail-grid">
          <div class="detail-label">Downlink</div>
          <div class="detail-value">${device.link_score.dl || 0}%</div>
          <div class="detail-label">Uplink</div>
          <div class="detail-value">${device.link_score.ul || 0}%</div>
        </div>
      </div>
      ` : ''}

      ${renderDirectionalDetailSection(device)}
      
${device.interfaces && device.interfaces.length > 0 ? `
<div class="detail-section">
  <h4>Interfaces</h4>
  <div class="interfaces-list">
    ${device.interfaces.map(iface => {
      const name = iface.name || iface.id || ''
      const idSuffix = (iface.name && iface.id && iface.id !== iface.name) ? ` (${iface.id})` : ''
      const hasRate = iface.tx_rate != null || iface.rx_rate != null
      const hasPps = iface.tx_pps != null || iface.rx_pps != null
      const hasPackets = iface.tx_packets != null || iface.rx_packets != null
      const hasErrors = iface.tx_errors != null || iface.rx_errors != null
      const hasDropped = iface.tx_dropped != null || iface.rx_dropped != null
      const hasBytes = iface.tx_bytes != null || iface.rx_bytes != null

      const fmtPlain = (v) => {
        if (v == null) return '–'
        const n = Number(v)
        if (!Number.isFinite(n)) return escapeHTML(String(v))
        return n.toLocaleString()
      }

      const fmtHighlight = (v, danger = false) => {
        if (v == null) return '–'
        const n = Number(v)
        if (!Number.isFinite(n)) return escapeHTML(String(v))
        const s = n.toLocaleString()
        if (n > 0) return `<span class="${danger ? 'text-danger' : 'text-warning'}">${s}</span>`
        return s
      }

      return `
      <div class="interface-item">
        <span class="interface-name">${escapeHTML(name + idSuffix)}</span>
        <div class="interface-stats">
          <span class="interface-type">${escapeHTML(iface.type || 'unknown')}</span>
          ${iface.description ? `<span>${escapeHTML(iface.description)}</span>` : ''}
          <span>Link: ${typeof iface.plugged === 'boolean' ? (iface.plugged ? 'up' : 'down') : escapeHTML(iface.status || 'n/a')}</span>
          ${(iface.current_speed || iface.config_speed || iface.speed) ? `<span>Speed: ${escapeHTML(iface.current_speed || iface.config_speed || String(iface.speed))}</span>` : ''}
          ${iface.mtu ? `<span>MTU: ${escapeHTML(String(iface.mtu))}</span>` : ''}
          ${hasRate ? `<span>Rate: TX ${formatRate(iface.tx_rate)} / RX ${formatRate(iface.rx_rate)} <span class="muted" title="As reported by device (bps)">ⓘ</span></span>` : ''}
          ${hasPps ? `<span>PPS: TX ${fmtPlain(iface.tx_pps)} / RX ${fmtPlain(iface.rx_pps)}</span>` : ''}
          ${hasPackets ? `<span>Packets: TX ${fmtPlain(iface.tx_packets)} / RX ${fmtPlain(iface.rx_packets)}</span>` : ''}
          ${hasErrors ? `<span>Errors: TX ${fmtHighlight(iface.tx_errors, true)} / RX ${fmtHighlight(iface.rx_errors, true)}</span>` : ''}
          ${hasDropped ? `<span>Dropped: TX ${fmtHighlight(iface.tx_dropped)} / RX ${fmtHighlight(iface.rx_dropped)}</span>` : ''}
          ${hasBytes ? `<span>Bytes: TX ${formatBytes(iface.tx_bytes)} / RX ${formatBytes(iface.rx_bytes)}</span>` : ''}
        </div>
      </div>
      `
    }).join('')}
  </div>
</div>
` : ''}

      
      <div class="detail-section">
        <h4>Config Backups</h4>
        <div class="config-backup-actions">
          <button class="btn btn-sm" data-wc-action="backup-device-config" data-device-id="${device.id}">Backup Now</button>
          <button class="btn btn-sm" data-wc-action="show-device-backups" data-device-id="${device.id}">View Backups</button>
        </div>
        <div id="deviceBackupsList-${device.id}" class="device-backups-list"></div>
      </div>
    </div>
  `
}

function renderRadioStats(radio) {
  if (!radio) return '<p>No data</p>'
  
  // Use signal_combined (MRC computed by Go) when available, fallback to signal
  const signal = radio.signal_combined || radio.signal
  const hasSignal = signal && signal !== 0
  const signalDisplay = hasSignal ? `${signal} dBm` : '-'
  
  return `
    <div class="detail-grid">
      <div class="detail-label">Signal</div>
      <div class="detail-value">
        <div class="signal-display">
          ${hasSignal ? getSignalBars(signal, getRadioBand(radio)) : ''}
          <span>${signalDisplay}</span>
        </div>
      </div>
      
      ${radio.frequency ? `
        <div class="detail-label">Frequency</div>
        <div class="detail-value">${escapeHTML(radio.frequency)} MHz</div>
      ` : ''}
      ${radio.connection_time ? `
        <div class="detail-label">Connection Time</div>
        <div class="detail-value">${formatUptime(radio.connection_time)}</div>
      ` : ''}
      
      ${radio.signal_per_chain ? `
        <div class="detail-label">Per-Chain</div>
        <div class="detail-value">${radio.signal_per_chain.join(' / ')} dBm</div>
      ` : ''}
      
      ${radio.signal_histogram ? `
        <div class="detail-label">Signal Range</div>
        <div class="detail-value">${radio.signal_histogram.min_signal} to ${radio.signal_histogram.max_signal} dBm</div>
      ` : ''}
      
      ${radio.cinr ? `
        <div class="detail-label">CINR</div>
        <div class="detail-value">DL: ${radio.cinr.dl} dB / UL: ${radio.cinr.ul} dB</div>
      ` : ''}

	  ${radio.evm ? `
		<div class="detail-label">EVM</div>
		<div class="detail-value">DL: ${Number.isFinite(radio.evm.dl) ? radio.evm.dl.toFixed(1) : '-'} dB / UL: ${Number.isFinite(radio.evm.ul) ? radio.evm.ul.toFixed(1) : '-'} dB</div>
	  ` : ''}
      
      ${radio.mcs ? `
        <div class="detail-label">MCS</div>
        <div class="detail-value">TX: ${radio.mcs.tx_label || radio.mcs.tx_idx} / RX: ${radio.mcs.rx_label || radio.mcs.rx_idx}</div>
      ` : ''}
      
      ${radio.airtime_dl !== undefined ? `
        <div class="detail-label">Airtime</div>
        <div class="detail-value">DL: ${radio.airtime_dl?.toFixed(1) || 0}% / UL: ${radio.airtime_ul?.toFixed(1) || 0}%</div>
      ` : ''}
      
      ${radio.capacity ? `
        <div class="detail-label">Capacity DL</div>
        <div class="detail-value">${(radio.capacity.dl / 1e6).toFixed(0)} Mbps${radio.capacity.dl_ideal ? ` (ideal: ${(radio.capacity.dl_ideal / 1e6).toFixed(0)})` : ''}</div>
        <div class="detail-label">Capacity UL</div>
        <div class="detail-value">${(radio.capacity.ul / 1e6).toFixed(0)} Mbps${radio.capacity.ul_ideal ? ` (ideal: ${(radio.capacity.ul_ideal / 1e6).toFixed(0)})` : ''}</div>
      ` : ''}
      
      ${radio.link_score ? `
        <div class="detail-label">Link Score</div>
        <div class="detail-value">DL: ${radio.link_score.dl}% / UL: ${radio.link_score.ul}%</div>
      ` : ''}
    </div>
  `
}

// Render just signal stats for AP RX perspective
function renderRadioSignalStats(radio, radioId = '') {
  if (!radio) return '<p>No data</p>'
  
  // Use signal_combined (MRC computed by Go) when available, fallback to signal
  const signal = radio.signal_combined || radio.signal
  const hasSignal = signal && signal !== 0
  const signalDisplay = hasSignal ? `${signal} dBm` : '-'
  const dataAttr = radioId ? `data-stat="signal-${radioId}"` : ''
  const band = getRadioBand(radio, radioId)
  
  // Calculate signal delta from expected (negative = worse than expected)
  const idealSignal = radio.ideal_signal
  const hasIdeal = idealSignal && idealSignal !== 0
  const signalDelta = hasSignal && hasIdeal ? signal - idealSignal : null
  const deltaClass = signalDelta !== null ? (signalDelta < -3 ? 'text-warning' : signalDelta > 3 ? 'text-success' : '') : ''
  


  // AFC (6 GHz)
  const afc = radio.afc || null
  const afcLabel = afc?.label ? String(afc.label).trim() : ''
  const afcStatus = afc?.status ? String(afc.status).trim() : ''
  const afcType = afc?.type ? String(afc.type).trim() : ''
  const afcExpiry = afc?.expiry_ms ? formatTime(afc.expiry_ms) : ''

  let afcAllowed = ''
  if (Array.isArray(afc?.regulatory) && afc.regulatory.length) {
    const parts = []
    for (const r of afc.regulatory) {
      const w = r.channel_width_mhz
      const chCount = Array.isArray(r.channels) ? r.channels.length : 0
      const rangeCount = Array.isArray(r.freq_ranges) ? r.freq_ranges.length : 0
      if (!w) continue
      if (chCount) parts.push(`${w}MHz: ${chCount} ch`)
      else if (rangeCount) parts.push(`${w}MHz: ${rangeCount} ranges`)
      else parts.push(`${w}MHz`)
      if (parts.length >= 6) break
    }
    afcAllowed = parts.join(', ')
  }

  let afcChannelsDetails = ''
  if (afc && Array.isArray(afc.regulatory) && afc.regulatory.some(r => Array.isArray(r.channels) && r.channels.length > 0)) {
    const blocks = afc.regulatory
      .filter(r => Array.isArray(r.channels) && r.channels.length > 0)
      .map(r => {
        const w = r.channel_width_mhz || 0
        const channels = Array.isArray(r.channels) ? r.channels : []
        const limit = 30
        const preview = channels
          .slice(0, limit)
          .map(c => {
            const center = c.center_mhz
            if (center === undefined || center === null) return ''
            const eirp = c.max_eirp_dbm
            if (eirp === undefined || eirp === null) return String(center)
            return `${center}@${Math.round(Number(eirp))}`
          })
          .filter(Boolean)
        const more = channels.length > limit ? ` … +${channels.length - limit} more` : ''
        const text = preview.join(', ') + more
        return `
          <div style="margin-top: 8px;">
            <div class="detail-label">${w} MHz (${channels.length})</div>
            <div class="detail-value" style="white-space: pre-wrap; word-break: break-word;">${escapeHTML(text)}</div>
          </div>
        `
      })
      .join('')

    if (blocks) {
      afcChannelsDetails = `
        <details style="margin-top: 6px;">
          <summary class="detail-label">Show AFC channels</summary>
          ${blocks}
        </details>
      `
  }
}

// Channel utilization / interference (Wave stats)
const util = radio.utilization || null;
const utilDL = util && Number.isFinite(util.dl) ? util.dl : null;
const utilUL = util && Number.isFinite(util.ul) ? util.ul : null;
const utilInterf =
  util && Number.isFinite(util.interference) ? util.interference : null;
const interfWarn =
  utilInterf !== null && utilInterf >= 10;

return `
    <div class="detail-grid compact">
      ${hasSignal || radio.signal_per_chain?.length ? `
        <div class="detail-label">Signal</div>
        <div class="detail-value">
          <div class="signal-display">
            ${hasSignal ? getSignalBars(signal, band) : ''}
            <span ${dataAttr}>${signalDisplay}</span>
          </div>
        </div>
      ` : ''}
      ${hasIdeal ? `
        <div class="detail-label">Expected</div>
        <div class="detail-value ${deltaClass}">${idealSignal} dBm${signalDelta !== null ? ` (${signalDelta >= 0 ? '+' : ''}${signalDelta})` : ''}</div>
      ` : ''}
      ${radio.signal_per_chain?.length ? `
        <div class="detail-label">Per-Chain</div>
        <div class="detail-value" data-stat="chains-${radioId}">${radio.signal_per_chain.join(' / ')} dBm</div>
      ` : ''}
      ${radio.noise_floor ? `
        <div class="detail-label">Noise Floor</div>
        <div class="detail-value">${radio.noise_floor} dBm</div>
      ` : ''}
      ${(radio.snr !== undefined && radio.snr !== null) ? `
        <div class="detail-label">Est. SNR</div>
        <div class="detail-value">${radio.snr} dB</div>
      ` : ''}
      ${radio.frequency ? `
        <div class="detail-label">Frequency</div>
        <div class="detail-value">${radio.frequency} MHz</div>
      ` : ''}
      ${radio.channel_width ? `
        <div class="detail-label">Channel Width</div>
        <div class="detail-value">${radio.channel_width} MHz</div>
      ` : ''}
      ${utilDL !== null ? `
        <div class="detail-label">Airtime DL</div>
        <div class="detail-value">${utilDL.toFixed(1)}%</div>
      ` : ''}
      ${utilUL !== null ? `
        <div class="detail-label">Airtime UL</div>
        <div class="detail-value">${utilUL.toFixed(1)}%</div>
      ` : ''}
      ${utilInterf !== null ? `
        <div class="detail-label">Interference</div>
        <div class="detail-value">${utilInterf.toFixed(1)}%${interfWarn ? ' <span class="detail-warning">High</span>' : ''}</div>
      ` : ''}
      ${radio.tx_power_eirp ? `
        <div class="detail-label">TX Power</div>
        <div class="detail-value">${radio.tx_power_eirp} dBm EIRP${radio.tx_power ? ` (${radio.tx_power} conducted)` : ''}</div>
      ` : ''}
      ${afc ? `
        <div class="detail-label">AFC</div>
        <div class="detail-value">${escapeHTML([afcLabel, afcStatus].filter(Boolean).join(' · ') || afcType || 'Enabled')}</div>
      ` : ''}
      ${afc && afcExpiry ? `
        <div class="detail-label">AFC Expiry</div>
        <div class="detail-value">${escapeHTML(afcExpiry)}</div>
      ` : ''}
      ${afc && afcAllowed ? `
        <div class="detail-label">AFC Allowed</div>
        <div class="detail-value">${escapeHTML(afcAllowed)}</div>
      ` : ''}

      ${radio.dl_ratio ? `
        <div class="detail-label">DL/UL Ratio</div>
        <div class="detail-value">${radio.dl_ratio}%</div>
      ` : ''}
      ${radio.rx_efficiency ? `
        <div class="detail-label">RX Efficiency</div>
        <div class="detail-value">${radio.rx_efficiency.toFixed(1)}%</div>
      ` : ''}
    </div>
    ${afcChannelsDetails}
  `
}



function renderAirViewUtilizationSection(util) {
  if (!Array.isArray(util) || util.length === 0) return ''

  // Normalize points (backward compatible with older key names)
  const points = util
    .map(p => ({
      f: Number(p.frequency_mhz ?? p.frequency ?? 0),
      u: Number(p.usage_pct ?? p.usage ?? 0)
    }))
    .filter(p => Number.isFinite(p.f) && p.f > 0 && Number.isFinite(p.u))

  if (!points.length) return ''

  const byBand = new Map()
  for (const point of points) {
    point.band = RADIO_BAND_LABELS[getRadioBandKey({ frequency: point.f })] || 'Unknown'
    if (!byBand.has(point.band)) byBand.set(point.band, [])
    byBand.get(point.band).push(point)
  }

  const summarize = (pts) => {
    if (!pts || pts.length === 0) return null

    const values = pts.map(p => p.u).filter(v => Number.isFinite(v))
    if (values.length === 0) return null

    values.sort((a, b) => a - b)
    const n = values.length
    const min = values[0]
    const max = values[n - 1]
    const mid = Math.floor(n / 2)
    const median = (n % 2 === 1) ? values[mid] : (values[mid - 1] + values[mid]) / 2
    const avg = values.reduce((s, v) => s + v, 0) / n

    // Peak channel (max utilization), tie-breaker = lowest frequency
    const peak = pts.reduce((best, p) => {
      if (!best) return { u: p.u, f: p.f }
      if (p.u > best.u) return { u: p.u, f: p.f }
      if (p.u === best.u && p.f < best.f) return { u: p.u, f: p.f }
      return best
    }, null)

    return { n, min, median, max, avg, peak }
  }

  const fmtPct = (v) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return '—'
    if (Math.abs(v - Math.round(v)) < 1e-9) return String(Math.round(v))
    return v.toFixed(1)
  }

  const rows = []
  const addRow = (label, pts) => {
    const s = summarize(pts)
    if (!s) return
    const peakF = s.peak?.f ? `${Math.round(s.peak.f)} MHz` : '—'
    const peakU = fmtPct(s.peak?.u)

    rows.push({
      label,
      value: `med ${fmtPct(s.median)}% (min ${fmtPct(s.min)}%, max ${fmtPct(s.max)}%) · peak ${peakU}% @ ${peakF} · n ${s.n}`
    })
  }

  for (const label of [...Object.values(RADIO_BAND_LABELS), 'Unknown']) {
    if (byBand.has(label)) addRow(label, byBand.get(label))
  }

  const summaryHtml = rows.map(r => `
    <div class="detail-label">${escapeHTML(r.label)}</div>
    <div class="detail-value">${escapeHTML(r.value)}</div>
  `).join('')

  const top = [...points].sort((a, b) => b.u - a.u).slice(0, 12)
  const topRows = top.map(p => `
    <tr>
      <td>${escapeHTML(String(p.f))}</td>
      <td>${escapeHTML(String(p.u))}%</td>
    </tr>
  `).join('')

  const allSorted = [...points].sort((a, b) => a.f - b.f)
  const allRows = allSorted.map(p => `
    <tr>
      <td>${escapeHTML(p.band)}</td>
      <td>${escapeHTML(String(p.f))}</td>
      <td>${escapeHTML(String(p.u))}%</td>
    </tr>
  `).join('')

  const detailsTop = topRows ? `
    <details style="margin-top: 8px;">
      <summary>Top channels</summary>
      <table class="data-table">
        <thead>
          <tr><th>Frequency (MHz)</th><th>Utilization</th></tr>
        </thead>
        <tbody>
          ${topRows}
        </tbody>
      </table>
    </details>
  ` : ''

  const detailsAll = allRows ? `
    <details style="margin-top: 8px;">
      <summary>All bins</summary>
      <table class="data-table">
        <thead>
          <tr><th>Band</th><th>Frequency (MHz)</th><th>Utilization</th></tr>
        </thead>
        <tbody>
          ${allRows}
        </tbody>
      </table>
    </details>
  ` : ''

  return `
    <div class="detail-section">
      <h4>AirView Utilization</h4>
      <div class="detail-grid compact">
        ${summaryHtml}
      </div>
      ${detailsTop}
      ${detailsAll}
      <div class="detail-help" style="margin-top: 6px; font-size: 11px; opacity: 0.8;">
        Snapshot of channel utilization per frequency bin (AirView). Higher values generally mean more RF congestion.
      </div>
    </div>
  `
}



function renderRadioListSection(radios) {
  if (!Array.isArray(radios) || radios.length === 0) return ''

  const fmt = (v, suffix = '') => {
    if (v === null || v === undefined) return '—'
    if (typeof v === 'number' && !Number.isFinite(v)) return '—'
    if (v === 0) return '—'
    return `${escapeHTML(String(v))}${suffix}`
  }

  const rows = radios.map(r => {
    const label = r.display_band_override || RADIO_BAND_LABELS[getRadioBandKey(r)] || r.band || 'Radio'
    const title = r.name && r.name !== label && r.name !== '5GHz' ? `${label} (${r.name})` : label

    const pow = r.output_power_eirp || r.output_power || r.tx_power_eirp || r.tx_power
    const dfs = r.dfs_enabled ? (r.dfs_cac_remaining ? `CAC ${r.dfs_cac_remaining}s` : 'on') : (r.dfs_enabled === false ? 'off' : '—')
    const afc = r.afc ? (r.afc.label || r.afc.status || 'AFC') : '—'

    return `
      <div class="detail-section">
        <h4>${escapeHTML(title)}</h4>
        <div class="detail-grid compact">
          <div class="detail-label">ID</div><div class="detail-value">${fmt(r.id)}</div>
          <div class="detail-label">Link</div><div class="detail-value">${fmt(r.link_state)}</div>
          <div class="detail-label">TX Freq</div><div class="detail-value">${fmt(r.frequency_tx || r.frequency, ' MHz')}</div>
          <div class="detail-label">TX Width</div><div class="detail-value">${fmt(r.channel_width_tx || r.channel_width || r.channel_bw, ' MHz')}</div>
          <div class="detail-label">Power</div><div class="detail-value">${fmt(pow, ' dBm')}</div>
          <div class="detail-label">DFS</div><div class="detail-value">${escapeHTML(dfs)}</div>
          <div class="detail-label">AFC</div><div class="detail-value">${escapeHTML(afc)}</div>
        </div>
      </div>
    `
  }).join('')

  return `
    <details class="radio-list">
      <summary>All radios</summary>
      ${rows}
    </details>
  `
}

// Signal thresholds use compact identifiers (e.g. "60ghz").
function getRadioBand(radio, defaultBand = '5ghz') {
  const key = getRadioBandKey(radio)
  if (!key) return defaultBand
  return key === 'band900' ? '900mhz' : key.slice(4) + 'ghz'
}

function getRadioLabel(radio, defaultBand, platform) {
  if (radio?.display_band_override) return escapeHTML(radio.display_band_override)
  const label = RADIO_BAND_LABELS[getRadioBandKey(radio)]
  if (label) return label + ' Radio'
  if (radio?.name && radio.name !== '5GHz') return escapeHTML(radio.name)
  if (platform === 'airmax') return 'Radio'
  return { '60ghz': '60 GHz Radio', '6ghz': '6 GHz Radio', '5ghz': '5 GHz Radio', ltu: 'LTU Radio' }[defaultBand] || 'Radio'
}

// Render remote signal stats for STA RX perspective
function renderRemoteSignalStats(radio, band = '5ghz') {
  if (!radio || (!radio.remote_signal && !radio.remote_signal_combined)) return '<p>No data</p>'
  
  // Use remote_signal_combined (MRC computed by Go) when available
  const signal = radio.remote_signal_combined || radio.remote_signal
  
  // Calculate signal delta from expected (negative = worse than expected)
  const idealSignal = radio.remote_ideal_signal
  const hasIdeal = idealSignal && idealSignal !== 0
  const signalDelta = hasIdeal ? signal - idealSignal : null
  const deltaClass = signalDelta !== null ? (signalDelta < -3 ? 'text-warning' : signalDelta > 3 ? 'text-success' : '') : ''
  
  return `
    <div class="detail-grid compact">
      <div class="detail-label">Signal</div>
      <div class="detail-value">
        <div class="signal-display">
          ${getSignalBars(signal, band)}
          <span>${signal} dBm</span>
        </div>
      </div>
      ${hasIdeal ? `
        <div class="detail-label">Expected</div>
        <div class="detail-value ${deltaClass}">${idealSignal} dBm${signalDelta !== null ? ` (${signalDelta >= 0 ? '+' : ''}${signalDelta})` : ''}</div>
      ` : ''}
      ${radio.remote_signal_per_chain?.length ? `
        <div class="detail-label">Per-Chain</div>
        <div class="detail-value">${radio.remote_signal_per_chain.join(' / ')} dBm</div>
      ` : ''}
      ${radio.remote_noise_floor ? `
        <div class="detail-label">Noise Floor</div>
        <div class="detail-value">${radio.remote_noise_floor} dBm</div>
      ` : ''}
      ${(radio.remote_snr !== undefined && radio.remote_snr !== null) ? `
        <div class="detail-label">Est. SNR</div>
        <div class="detail-value">${radio.remote_snr} dB</div>
      ` : ''}
    </div>
  `
}

// Render legacy remote signal from device level (backward compatibility)
function renderLegacyRemoteSignal(device) {
  if (!device.remote_signal && !device.remote_signal_combined) return '<p>No data</p>'
  
  // Use remote_signal_combined (MRC computed by Go) when available
  const signal = device.remote_signal_combined || device.remote_signal
  
  // Determine band from device
  const band = device.signal_60ghz ? '60ghz' : '5ghz'
  
  return `
    <div class="detail-grid compact">
      <div class="detail-label">Signal</div>
      <div class="detail-value">
        <div class="signal-display">
          ${getSignalBars(signal, band)}
          <span>${signal} dBm</span>
        </div>
      </div>
      ${device.remote_signal_per_chain?.length ? `
        <div class="detail-label">Per-Chain</div>
        <div class="detail-value">${device.remote_signal_per_chain.join(' / ')} dBm</div>
      ` : ''}
      ${device.remote_noise_floor ? `
        <div class="detail-label">Noise Floor</div>
        <div class="detail-value">${device.remote_noise_floor} dBm</div>
      ` : ''}

	  ${(device.remote_noise_floor !== undefined && device.remote_noise_floor !== null && signal !== undefined && signal !== null) ? `
		<div class="detail-label">Est. SNR</div>
		<div class="detail-value">${signal - device.remote_noise_floor} dB</div>
	  ` : ''}
    </div>
  `
}

function formatUptime(seconds) {
  if (!seconds) return '-'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`
}

function formatRate(bps) {
  if (!bps || bps === 0) return '0'
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(1)} Gbps`
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mbps`
  if (bps >= 1e3) return `${(bps / 1e3).toFixed(1)} Kbps`
  return `${bps} bps`
}

// Render logs table body
export function renderLogs(container, logs) {
  if (!logs || logs.length === 0) {
    container.innerHTML = '<tr><td colspan="4" class="empty-state">No logs found</td></tr>'
    return
  }
  
  container.innerHTML = logs.map(log => `
    <tr>
      <td class="log-time">${formatTime(log.created_at)}</td>
      <td class="log-device">${escapeHTML(log.device_mac || '-')}</td>
      <td>${escapeHTML(log.action || log.change || '')}</td>
      <td>${escapeHTML(log.user || '-')}</td>
    </tr>
  `).join('')
}

// Render users management
export function renderUsers(container, users, roles) {
  const availableRoles = Array.isArray(roles) ? roles : []
  const defaultRole = availableRoles.some(role => role.name === 'viewer')
    ? 'viewer'
    : (availableRoles[0]?.name || '')

  container.innerHTML = `
    <div class="user-add-form">
      <div class="form-group">
        <label for="componentNewUsername">Username</label>
        <input type="text" id="componentNewUsername" class="input-sm" autocomplete="off" placeholder="operator.name" />
      </div>
      <div class="form-group">
        <label for="componentNewPassword">Temporary password</label>
        <input type="password" id="componentNewPassword" class="input-sm" autocomplete="new-password" placeholder="Enter a strong password" />
      </div>
      <div class="form-group">
        <label for="componentNewRole">Initial role</label>
        <select id="componentNewRole" class="select-sm">
          ${availableRoles.map(role => `<option value="${escapeAttr(role.name)}" ${role.name === defaultRole ? 'selected' : ''}>${escapeHTML(role.name)}</option>`).join('')}
        </select>
      </div>
      <button class="btn btn-primary" id="componentAddUser">Add user</button>
    </div>
    <div class="modal-table-wrap">
      <table class="logs-table user-table">
        <thead>
          <tr>
            <th>Username</th>
            <th>Role</th>
            <th>Status</th>
            <th class="table-actions-heading">Actions</th>
          </tr>
        </thead>
        <tbody>
          ${(users || []).map(user => `
            <tr data-id="${user.id}">
              <td><strong>${escapeHTML(user.username)}</strong></td>
              <td>
                <select class="select-sm component-user-role" data-id="${user.id}" aria-label="Role for ${escapeAttr(user.username)}">
                  ${availableRoles.map(role => `<option value="${escapeAttr(role.name)}" ${(user.roles || []).includes(role.name) ? 'selected' : ''}>${escapeHTML(role.name)}</option>`).join('')}
                </select>
              </td>
              <td><span class="status-pill ${user.status === 1 ? 'online' : 'offline'}">${user.status === 1 ? 'Active' : 'Disabled'}</span></td>
              <td class="table-actions">
                <button class="btn btn-secondary btn-sm component-reset-user" data-id="${user.id}" data-username="${escapeAttr(user.username)}">Set password</button>
                <button class="btn btn-secondary btn-sm component-toggle-user" data-id="${user.id}" data-status="${user.status}">${user.status === 1 ? 'Disable' : 'Enable'}</button>
                <button class="btn btn-danger btn-sm component-delete-user" data-id="${user.id}" data-username="${escapeAttr(user.username)}">Delete</button>
              </td>
            </tr>
          `).join('') || '<tr><td colspan="4"><div class="modal-empty-state"><strong>No user accounts found.</strong><span>Create an account above to grant WaveControl access.</span></div></td></tr>'}
        </tbody>
      </table>
    </div>
  `

  const addButton = container.querySelector('#componentAddUser')
  addButton?.addEventListener('click', async () => {
    const username = container.querySelector('#componentNewUsername')?.value.trim() || ''
    const password = container.querySelector('#componentNewPassword')?.value || ''
    const role = container.querySelector('#componentNewRole')?.value || defaultRole
    if (!username || !password || !role) {
      showToast('Username, password, and role are required.', 'error')
      return
    }
    addButton.disabled = true
    const originalText = addButton.textContent
    addButton.textContent = 'Creating…'
    try {
      await api.createUser(username, password, [role])
      showToast('User created', 'success')
      location.reload()
    } catch (error) {
      showToast('User creation failed: ' + error.message, 'error')
      addButton.disabled = false
      addButton.textContent = originalText
    }
  })

  container.querySelectorAll('.component-user-role').forEach(select => {
    select.addEventListener('change', async () => {
      const id = Number.parseInt(select.dataset.id, 10)
      select.disabled = true
      try {
        await api.updateUser(id, { roles: [select.value] })
        showToast('User role updated', 'success')
      } catch (error) {
        showToast('Role update failed: ' + error.message, 'error')
        location.reload()
      } finally {
        select.disabled = false
      }
    })
  })

  container.querySelectorAll('.component-toggle-user').forEach(button => {
    button.addEventListener('click', async () => {
      const id = Number.parseInt(button.dataset.id, 10)
      const currentStatus = Number.parseInt(button.dataset.status, 10)
      const newStatus = currentStatus === 1 ? 0 : 1
      button.disabled = true
      try {
        await api.updateUser(id, { status: newStatus })
        showToast(`User ${newStatus === 1 ? 'enabled' : 'disabled'}`, 'success')
        location.reload()
      } catch (error) {
        showToast('Status update failed: ' + error.message, 'error')
        button.disabled = false
      }
    })
  })

  container.querySelectorAll('.component-reset-user').forEach(button => {
    button.addEventListener('click', async () => {
      const username = button.dataset.username || 'user'
      const password = await requestInput({
        title: `Set password for ${username}`,
        eyebrow: 'Access control',
        message: 'The user’s existing sessions will be invalidated after the password is changed.',
        label: 'New password',
        inputType: 'password',
        required: true,
        placeholder: 'Enter a strong password',
        confirmText: 'Update password',
        helpText: 'Use a unique password. WaveControl does not display the saved value.',
        validate: value => value.length >= 8 || 'Use at least 8 characters.'
      })
      if (password === null) return
      button.disabled = true
      try {
        await api.updateUser(Number.parseInt(button.dataset.id, 10), { password })
        showToast('Password updated and prior sessions revoked', 'success')
      } catch (error) {
        showToast('Password update failed: ' + error.message, 'error')
      } finally {
        button.disabled = false
      }
    })
  })

  container.querySelectorAll('.component-delete-user').forEach(button => {
    button.addEventListener('click', async () => {
      const username = button.dataset.username || 'this user'
      const confirmed = await requestConfirmation(
        `${username} will lose WaveControl access and all active sessions will be invalidated.`,
        {
          title: 'Delete user account?',
          eyebrow: 'Access control',
          confirmText: 'Delete user',
          tone: 'danger',
          calloutTitle: 'This account and its role assignments will be removed.'
        }
      )
      if (!confirmed) return
      button.disabled = true
      try {
        await api.deleteUser(Number.parseInt(button.dataset.id, 10))
        showToast('User deleted', 'success')
        location.reload()
      } catch (error) {
        showToast('User deletion failed: ' + error.message, 'error')
        button.disabled = false
      }
    })
  })
}

// Format timestamp
function formatTime(timestamp) {
  if (!timestamp) return '-'
  const d = new Date(timestamp)
  return d.toLocaleString()
}

// === Warning Panel (AP threshold warnings) ===

// This panel is intentionally client-side only. It tracks active warnings
// (computed in app.js) and keeps a local history until the user clears it.

const WARN_PANEL_HISTORY_KEY = 'wavecontrol_warning_history_v1'
const WARN_PANEL_UI_KEY = 'wavecontrol_warning_panel_ui_v1'

const warningPanelState = {
  initialized: false,
  expanded: false,
  history: [], // { key, type, severity, device_id, name, ip, message, value, band, first_seen, last_seen, active, cleared_at }
  lastActiveKeys: new Set(),
}

function safeLoadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed ?? fallback
  } catch (_) {
    return fallback
  }
}

function safeSaveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (_) {
    // ignore
  }
}

function initWarningPanelState() {
  if (warningPanelState.initialized) return
  warningPanelState.initialized = true

  // Restore persisted UI state + history
  const ui = safeLoadJSON(WARN_PANEL_UI_KEY, {})
  warningPanelState.expanded = !!ui.expanded
  const persisted = safeLoadJSON(WARN_PANEL_HISTORY_KEY, [])
  if (Array.isArray(persisted)) {
    // Basic sanity filtering
    warningPanelState.history = persisted
      .filter((w) => w && typeof w === 'object' && w.key && w.type && w.device_id)
      .slice(-500)
  }
}

function persistWarningPanel() {
  safeSaveJSON(WARN_PANEL_UI_KEY, { expanded: warningPanelState.expanded })
  // Cap history size so it can't grow unbounded.
  const capped = warningPanelState.history.slice(-500)
  safeSaveJSON(WARN_PANEL_HISTORY_KEY, capped)
}

function getWarningPanelElement() {
  initWarningPanelState()

  let el = document.getElementById('warningPanel')
  if (el) return el

  el = document.createElement('div')
  el.id = 'warningPanel'
  el.className = 'warning-panel-container hidden'

  el.innerHTML = `
    <div class="warning-panel-header" id="warningPanelHeader">
      <div class="warning-panel-title">
        <span class="warning-panel-title-text">Warnings</span>
        <span class="warning-panel-count" id="warningPanelCount"></span>
      </div>
      <div class="warning-panel-actions">
        <button class="btn btn-xs btn-secondary" id="warningPanelClear" title="Clear old warnings">Clear</button>
        <button class="btn btn-icon-xs btn-secondary" id="warningPanelToggle" title="Expand/collapse">
          <span id="warningPanelToggleIcon">▾</span>
        </button>
      </div>
    </div>
    <div class="warning-panel-body" id="warningPanelBody"></div>
  `.trim()

  document.body.appendChild(el)

  const header = el.querySelector('#warningPanelHeader')
  const toggleBtn = el.querySelector('#warningPanelToggle')
  const clearBtn = el.querySelector('#warningPanelClear')

  const toggleExpanded = () => {
    warningPanelState.expanded = !warningPanelState.expanded
    persistWarningPanel()
    renderWarningPanel()
  }

  header.addEventListener('click', (e) => {
    // Don't toggle if clicking an action button.
    if (e.target.closest('.warning-panel-actions')) return
    toggleExpanded()
  })
  toggleBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    toggleExpanded()
  })

  clearBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    // Clear *inactive* warnings only.
    warningPanelState.history = warningPanelState.history.filter((w) => w.active)
    persistWarningPanel()
    renderWarningPanel()
    showToast('Cleared old warnings', 'success')
  })

  // Initial render
  renderWarningPanel()
  return el
}

function formatWarningLabel(w) {
  if (!w) return ''
  const name = w.name || `Device ${w.device_id}`
  const ip = w.ip ? ` (${w.ip})` : ''
  return `${name}${ip}`
}

function formatWarningMeta(w) {
  const parts = []
  if (w.band) parts.push(String(w.band))
  if (typeof w.value === 'number') parts.push(`${Math.round(w.value)}%`)
  return parts.join(' · ')
}

function renderWarningRow(w) {
  const row = document.createElement('div')
  row.className = `warning-row severity-${w.severity || 'warning'}`
  row.dataset.deviceId = w.device_id
  row.dataset.warningKey = w.key

  const left = document.createElement('div')
  left.className = 'warning-row-left'

  const title = document.createElement('div')
  title.className = 'warning-row-title'
  title.textContent = formatWarningLabel(w)

  const msg = document.createElement('div')
  msg.className = 'warning-row-message'
  msg.textContent = w.message || w.type

  left.appendChild(title)
  left.appendChild(msg)

  const right = document.createElement('div')
  right.className = 'warning-row-right'

  const meta = document.createElement('div')
  meta.className = 'warning-row-meta'
  meta.textContent = formatWarningMeta(w)

  const ts = document.createElement('div')
  ts.className = 'warning-row-ts'
  if (w.active) {
    ts.textContent = `Last seen: ${formatTime(w.last_seen)}`
  } else {
    ts.textContent = `Cleared: ${formatTime(w.cleared_at || w.last_seen)}`
  }

  right.appendChild(meta)
  right.appendChild(ts)

  row.appendChild(left)
  row.appendChild(right)

  row.addEventListener('click', () => {
    const deviceId = Number(row.dataset.deviceId)
    if (!deviceId) return
    const device = store.getDevice(deviceId)
    if (!device) return
    const panel = document.getElementById('detailPanel')
    if (!panel) return
    panel.innerHTML = ''
    panel.appendChild(renderDeviceDetail(device))
    panel.classList.remove('hidden')
  })

  return row
}

function renderWarningSection(container, titleText, warnings) {
  const section = document.createElement('div')
  section.className = 'warning-section'

  const title = document.createElement('div')
  title.className = 'warning-section-title'
  title.textContent = `${titleText} (${warnings.length})`
  section.appendChild(title)

  const list = document.createElement('div')
  list.className = 'warning-section-list'

  warnings.forEach((w) => list.appendChild(renderWarningRow(w)))
  section.appendChild(list)
  container.appendChild(section)
}

function renderWarningPanel() {
  const el = document.getElementById('warningPanel')
  if (!el) return

  const active = warningPanelState.history.filter((w) => w.active)
  const old = warningPanelState.history.filter((w) => !w.active)
  const hasAny = active.length > 0 || old.length > 0

  // Show panel only if anything has ever triggered.
  el.classList.toggle('hidden', !hasAny)
  if (!hasAny) return

  // Highest severity styling
  const hasCritical = active.some((w) => w.severity === 'critical')
  el.classList.toggle('has-critical', hasCritical)

  const countEl = el.querySelector('#warningPanelCount')
  if (countEl) {
    const histSuffix = old.length > 0 ? ` · ${old.length} old` : ''
    countEl.textContent = `${active.length} active${histSuffix}`
  }

  const toggleIcon = el.querySelector('#warningPanelToggleIcon')
  if (toggleIcon) toggleIcon.textContent = warningPanelState.expanded ? '▴' : '▾'

  const clearBtn = el.querySelector('#warningPanelClear')
  if (clearBtn) clearBtn.disabled = old.length === 0

  const body = el.querySelector('#warningPanelBody')
  if (!body) return
  body.innerHTML = ''
  body.classList.toggle('hidden', !warningPanelState.expanded)
  el.classList.toggle('expanded', warningPanelState.expanded)

  if (!warningPanelState.expanded) return

  // Sort: active by severity then last_seen desc
  const severityRank = (s) => (s === 'critical' ? 0 : 1)
  active.sort((a, b) => {
    const sr = severityRank(a.severity) - severityRank(b.severity)
    if (sr !== 0) return sr
    return (b.last_seen || 0) - (a.last_seen || 0)
  })
  old.sort((a, b) => (b.cleared_at || b.last_seen || 0) - (a.cleared_at || a.last_seen || 0))

  if (active.length > 0) renderWarningSection(body, 'Active', active)
  if (old.length > 0) renderWarningSection(body, 'History', old)
}

// Public entrypoint: Update the warning panel with the current active warnings.
//
// activeWarnings items are expected to have:
// { type, severity, device_id, name, ip, message, value, band }
export function updateWarningsPanel(activeWarnings) {
  getWarningPanelElement()

  const now = Date.now()
  const byKey = new Map()
  for (const w of warningPanelState.history) {
    if (w && w.key) byKey.set(w.key, w)
  }

  const activeKeys = new Set()
  for (const w of activeWarnings || []) {
    if (!w || !w.type || !w.device_id) continue
    const key = `${w.type}:${w.device_id}`
    activeKeys.add(key)
    let rec = byKey.get(key)
    if (!rec) {
      rec = {
        key,
        type: w.type,
        severity: w.severity || 'warning',
        device_id: w.device_id,
        name: w.name,
        ip: w.ip,
        message: w.message,
        value: w.value,
        band: w.band,
        first_seen: now,
        last_seen: now,
        active: true,
        cleared_at: null,
      }
      warningPanelState.history.push(rec)
      byKey.set(key, rec)
    } else {
      rec.type = w.type
      rec.severity = w.severity || rec.severity
      rec.device_id = w.device_id
      rec.name = w.name
      rec.ip = w.ip
      rec.message = w.message
      rec.value = w.value
      rec.band = w.band
      rec.last_seen = now
      rec.active = true
      rec.cleared_at = null
    }
  }

  // Mark previously-active warnings as cleared if they're no longer active.
  for (const rec of warningPanelState.history) {
    if (rec && rec.active && !activeKeys.has(rec.key)) {
      rec.active = false
      rec.cleared_at = now
    }
  }

  // Cap history
  if (warningPanelState.history.length > 500) {
    warningPanelState.history = warningPanelState.history.slice(-500)
  }

  persistWarningPanel()
  renderWarningPanel()
}

// === Job Progress Panel ===

// Job panel state
const jobPanelState = {
  visible: false,
  minimized: false,
  jobs: new Map(), // jobId -> { status, progress, events, ... }
  currentEventsJobId: null, // Track which job's events modal is open
  // Local-only dismissal: keep a set of dismissed job IDs so if the backend
  // re-sends status/progress updates (reconnect, polling, etc.) we don't
  // resurrect jobs the user already dismissed.
  dismissedJobIds: new Set(),
}

// Job IDs can be integers (DB autoincrement) or UUID strings depending on the flow.
// DOM dataset values are always strings, so we normalize to string keys for the job map.
function normalizeJobId(jobId) {
  return String(jobId)
}

function isJobDismissed(jobId) {
  return jobPanelState.dismissedJobIds.has(normalizeJobId(jobId))
}

// Fetch a job from state using either string or numeric keys, and migrate numeric keys to string.
function getJobFromState(jobId) {
  const key = normalizeJobId(jobId)
  let job = jobPanelState.jobs.get(key)
  if (job) return { key, job }

  const num = Number(jobId)
  if (!Number.isNaN(num) && jobPanelState.jobs.has(num)) {
    job = jobPanelState.jobs.get(num)
    // Migrate to the normalized string key so future lookups work consistently.
    jobPanelState.jobs.delete(num)
    jobPanelState.jobs.set(key, job)
    return { key, job }
  }
  return { key, job: null }
}

function deleteJobFromState(jobId) {
  const key = normalizeJobId(jobId)
  const num = Number(jobId)
  // Mark as dismissed so we don't resurrect it if the backend re-sends updates.
  jobPanelState.dismissedJobIds.add(key)
  const deletedString = jobPanelState.jobs.delete(key)
  const deletedNumber = !Number.isNaN(num) ? jobPanelState.jobs.delete(num) : false
  return deletedString || deletedNumber
}

// Create/get the job panel container
function getJobPanel() {
  let panel = document.getElementById('jobPanel')
  if (!panel) {
    panel = document.createElement('div')
    panel.id = 'jobPanel'
    panel.className = 'job-panel hidden'
    panel.innerHTML = `
      <div class="job-panel-header">
        <span class="job-panel-title">Jobs</span>
        <div class="job-panel-controls">
          <button class="job-panel-btn" id="jobPanelMinimize" title="Minimize">-</button>
          <button class="job-panel-btn" id="jobPanelClose" title="Close">x</button>
        </div>
      </div>
      <div class="job-panel-body">
        <div class="job-list" id="jobList"></div>
      </div>
    `
    document.body.appendChild(panel)
    
    // Event handlers
    document.getElementById('jobPanelMinimize').addEventListener('click', () => {
      jobPanelState.minimized = !jobPanelState.minimized
      panel.classList.toggle('minimized', jobPanelState.minimized)
      document.getElementById('jobPanelMinimize').textContent = jobPanelState.minimized ? '+' : '-'
    })
    
    document.getElementById('jobPanelClose').addEventListener('click', () => {
      hideJobPanel()
    })

    // Delegate job list actions so frequent updates don't cause jarring re-binds
    const jobList = panel.querySelector('#jobList')
    if (jobList && !jobList.dataset.bound) {
      jobList.dataset.bound = '1'
      jobList.addEventListener('click', async (e) => {
        const cancelBtn = e.target.closest('.btn-cancel-job')
        if (cancelBtn) {
          const jobId = cancelBtn.dataset.jobId
          try {
            await api.cancelJobRun(jobId)
            showToast('Job cancelled', 'info')
            const { job } = getJobFromState(jobId)
            if (job) {
              job.status = 'cancelled'
              renderJobList()
            }
          } catch (err) {
            // If cancel failed, fetch latest status from server
            try {
              const jobData = await api.getJobRun(jobId)
              if (jobData) {
                updateJobStatus({
                  job_id: jobId,
                  job_type: jobData.job_type,
                  status: jobData.status,
                  progress: jobData.progress,
                  total_steps: jobData.total_steps,
                  completed_steps: jobData.completed_steps,
                  error_message: jobData.error_message
                })
              }
            } catch (_) {
              // ignore
            }
            showToast('Failed to cancel: ' + (err?.message || err), 'error')
          }
          return
        }

        const dismissBtn = e.target.closest('.btn-dismiss-job')
        if (dismissBtn) {
          const jobId = dismissBtn.dataset.jobId
          deleteJobFromState(jobId)
          renderJobList()
          if (jobPanelState.jobs.size === 0) {
            hideJobPanel()
          }
          return
        }

        const toggleBtn = e.target.closest('.btn-toggle-events')
        if (toggleBtn) {
          const jobId = toggleBtn.dataset.jobId
          showJobEventsModal(normalizeJobId(jobId))
          return
        }
      })
    }
  }
  return panel
}

export function showJobPanel() {
  const panel = getJobPanel()
  panel.classList.remove('hidden')
  jobPanelState.visible = true
  renderJobList()
}

export function hideJobPanel() {
  const panel = getJobPanel()
  panel.classList.add('hidden')
  jobPanelState.visible = false
}

export function toggleJobPanel() {
  if (jobPanelState.visible) {
    hideJobPanel()
  } else {
    showJobPanel()
  }
}

// Track a job in the panel
export function trackJob(jobId, jobType, deviceIds) {
  if (isJobDismissed(jobId)) {
    return
  }
  const { key, job: existing } = getJobFromState(jobId)

  // Don't overwrite if job was already created/updated by websocket message
  if (existing) {
    // Just update device_ids if missing
    if (!existing.device_ids) {
      existing.device_ids = deviceIds
    }
    showJobPanel()
    renderJobList()
    return
  }

  jobPanelState.jobs.set(key, {
    id: key,
    job_type: jobType,
    device_ids: deviceIds,
    status: 'pending',
    progress: 0,
    total_steps: deviceIds.length || 1,
    completed_steps: 0,
    events: [],
    created_at: new Date().toISOString()
  })
  showJobPanel()
  renderJobList()
}

// Update job from WebSocket message
export function updateJobProgress(data) {
  const { key: jobId, job: existingJob } = getJobFromState(data.job_id)
  if (isJobDismissed(jobId)) {
    return
  }
  let job = existingJob
  if (!job) {
    // Create job entry if we receive progress before job_update
    job = {
      id: jobId,
      job_type: 'unknown',
      status: 'running',
      progress: data.progress || 0,
      total_steps: data.total_steps || 1,
      completed_steps: data.completed_steps || 0,
      events: [],
      created_at: new Date().toISOString()
    }
    jobPanelState.jobs.set(jobId, job)
    showJobPanel()
  }
  job.progress = data.progress
  job.completed_steps = data.completed_steps
  job.total_steps = data.total_steps
  renderJobList()
}

export function updateJobStatus(data) {
  // Normalize job_id to string to handle both numeric (scheduled) and UUID (async) IDs
  const { key: jobId, job: existingJob } = getJobFromState(data.job_id)
  if (isJobDismissed(jobId)) {
    return
  }
  let job = existingJob
  const wasRunning = job && (job.status === 'running' || job.status === 'pending')
  if (!job) {
    // New job we weren't tracking - create entry
    job = {
      id: jobId,
      job_type: data.job_type || 'job', // Default to generic 'job' instead of undefined
      status: data.status,
      progress: data.progress || 0,
      total_steps: data.total_steps || 1,
      completed_steps: data.completed_steps || 0,
      target: data.target || '',
      events: [],
      created_at: new Date().toISOString()
    }
    jobPanelState.jobs.set(jobId, job)
    showJobPanel()
  }
  
  // Only update job_type if incoming data has a valid value
  if (data.job_type && data.job_type !== 'unknown') {
    job.job_type = data.job_type
  }
  
  // Update target info if provided
  if (data.target) {
    job.target = data.target
  }
  
  job.status = data.status
  job.progress = data.progress ?? job.progress
  if (data.total_steps !== undefined) {
    job.total_steps = data.total_steps
  }
  if (data.completed_steps !== undefined) {
    job.completed_steps = data.completed_steps
  }
  if (data.error_message) {
    job.error_message = data.error_message
  }

  // Some backend flows can emit a final status without a final progress/step update.
  // Make the UI resilient so "COMPLETED" doesn't show as 0%/0... and can be dismissed.
  if (job.status === 'completed') {
    if (job.total_steps && job.total_steps > 0) {
      job.completed_steps = job.total_steps
    }
    job.progress = 100
  } else if ((job.status === 'failed' || job.status === 'cancelled') && (data.progress === undefined || data.progress === null)) {
    if (job.total_steps && job.total_steps > 0) {
      const ratio = job.completed_steps / job.total_steps
      if (Number.isFinite(ratio)) {
        job.progress = Math.max(0, Math.min(100, Math.round(ratio * 100)))
      }
    }
  }
  renderJobList()
  
  // Check for auth failures when upgrade jobs complete
  const isUpgradeJob = job.job_type === 'fanout_upgrade' || job.job_type === 'bulk_upgrade' || job.job_type === 'upgrade'
  const justCompleted = wasRunning && (data.status === 'completed' || data.status === 'failed' || data.status === 'rebooting')
  if (isUpgradeJob && justCompleted) {
    checkForAuthFailures(jobId)
  }
  
  // Refresh events modal if open for this job and it just completed
  if (justCompleted && jobPanelState.currentEventsJobId === jobId) {
    showJobEventsModal(jobId)
  }
}

// Check job results for auth_failed devices and show retry modal
async function checkForAuthFailures(jobId) {
  try {
    const jobData = await api.getJobRun(jobId)
    if (!jobData || !jobData.result) return
    
    // Parse results - can be single result or array
    let results = jobData.result
    if (!Array.isArray(results)) {
      results = [results]
    }
    
    // Find devices that failed due to authentication
    const authFailures = results.filter(r => r && r.status === 'auth_failed')
    
    if (authFailures.length > 0) {
      console.log('Auth failures detected:', authFailures)
      // Show the auth retry modal if available
      if (typeof window.showAuthRetryModal === 'function') {
        window.showAuthRetryModal(authFailures)
      }
    }
  } catch (e) {
    console.error('Error checking for auth failures:', e)
  }
}

export function addJobEvent(data) {
  const { key: jobId, job: existingJob } = getJobFromState(data.job_id)
  if (isJobDismissed(jobId)) {
    return
  }
  let job = existingJob
  if (!job) {
    // Create job entry if we receive an event before job_update
    job = {
      id: jobId,
      job_type: 'unknown',
      status: 'running',
      progress: 0,
      total_steps: 1,
      completed_steps: 0,
      events: [],
      created_at: new Date().toISOString()
    }
    jobPanelState.jobs.set(jobId, job)
    showJobPanel()
  }
  const event = {
    event_type: data.event_type,
    device_id: data.device_id,
    message: data.message,
    timestamp: new Date().toISOString()
  }
  job.events.push(event)
  
  // Keep only last 100 events per job (increased from 50)
  if (job.events.length > 100) {
    job.events = job.events.slice(-100)
  }
  renderJobList()
  
  // If events modal is open for this job, append the new event
  if (jobPanelState.currentEventsJobId === jobId) {
    appendEventToModal(event, job)
  }
}

// Append a single event to the open events modal
function appendEventToModal(event, job) {
  const listContainer = document.getElementById('jobEventsList')
  if (!listContainer) return
  
  // Get job start time for relative offset
  const startTime = job.created_at ? new Date(job.created_at).getTime() : Date.now()
  const timestamp = event.timestamp ? new Date(event.timestamp).getTime() : Date.now()
  const relativeMs = timestamp - startTime
  const relativeStr = formatDuration(relativeMs)
  
  const isFailure = event.message && (
    event.message.toLowerCase().includes('failed') ||
    event.message.toLowerCase().includes('error') ||
    event.message.toLowerCase().includes('timeout') ||
    event.event_type === 'error'
  )
  
  const eventTypeFormatted = formatEventType(event.event_type)
  const eventTypeClass = getEventTypeClass(event.event_type)
  
  // Build device display from hostname/IP if available
  let deviceDisplay = ''
  if (event.device_hostname || event.device_ip) {
    const name = event.device_hostname || event.device_ip
    const ip = event.device_ip ? ` (${event.device_ip})` : ''
    deviceDisplay = `<span class="event-device">${escapeHTML(name)}${event.device_hostname && event.device_ip ? escapeHTML(ip) : ''}</span>`
  }
  
  const eventHtml = `
    <div class="event-row ${isFailure ? 'failure' : ''}">
      <span class="event-offset">+${relativeStr}</span>
      <span class="event-type-badge ${eventTypeClass}">${escapeHTML(eventTypeFormatted)}</span>
      <span class="event-message">${escapeHTML(event.message || '')}</span>
      ${deviceDisplay}
    </div>
  `
  
  // Remove "no events" placeholder if present
  const emptyPlaceholder = listContainer.querySelector('.job-events-empty')
  if (emptyPlaceholder) {
    emptyPlaceholder.remove()
  }
  
  // Append the new event
  listContainer.insertAdjacentHTML('beforeend', eventHtml)
  
  // Scroll to bottom to show latest
  listContainer.scrollTop = listContainer.scrollHeight
}

// Render the job list
function renderJobList() {
  const container = document.getElementById('jobList')
  if (!container) return

  // Preserve scroll position for smooth updates
  const prevScrollTop = container.scrollTop
  const wasAtBottom = Math.abs((container.scrollHeight - container.clientHeight) - container.scrollTop) < 6

  if (jobPanelState.jobs.size === 0) {
    container.innerHTML = '<div class="job-empty">No active jobs</div>'
    return
  }

  // Stable ordering: newest first by created_at (do NOT reorder by status)
  const jobs = Array.from(jobPanelState.jobs.values())
    .sort((a, b) => {
      const ta = a.created_at ? Date.parse(a.created_at) : 0
      const tb = b.created_at ? Date.parse(b.created_at) : 0
      return tb - ta
    })

  // Bound the DOM size: show all active jobs + up to N finished jobs (keeps updates snappy)
  const activeStatuses = new Set(['running', 'pending', 'rebooting'])
  const activeCount = jobs.reduce((n, j) => n + (activeStatuses.has(j.status) ? 1 : 0), 0)
  const MAX_TOTAL = 40
  const maxFinished = Math.max(0, MAX_TOTAL - activeCount)

  let finishedShown = 0
  const displayJobs = []
  for (const job of jobs) {
    if (activeStatuses.has(job.status)) {
      displayJobs.push(job)
    } else if (finishedShown < maxFinished) {
      displayJobs.push(job)
      finishedShown++
    }
  }

  const html = displayJobs.map(job => {
    // Count failures from actual events
    const failureCount = (job.events || []).filter(e => e.message && (
      e.message.toLowerCase().includes('failed') ||
      e.message.toLowerCase().includes('error') ||
      e.message.toLowerCase().includes('timeout') ||
      e.event_type === 'error'
    )).length
    const hasFailures = failureCount > 0
    const showExpandedEvents = hasFailures || job.status === 'failed'
    const events = job.events || []
    const eventsToShow = showExpandedEvents ? events.slice(-10) : events.slice(-5)

    return `
    <div class="job-item ${job.status} ${hasFailures ? 'has-failures' : ''}" data-job-id="${escapeAttr(job.id)}">
      <div class="job-header">
        <span class="job-type">${escapeHTML(formatJobType(job.job_type))}</span>
        ${job.target ? `<span class="job-target">${escapeHTML(job.target)}</span>` : ''}
        <span class="job-status ${job.status}">${escapeHTML(String(job.status || '').toUpperCase())}</span>
        ${hasFailures ? `<span class="job-failure-badge">${failureCount} Failed</span>` : ''}
      </div>
      <div class="job-progress-container">
        <div class="job-progress-bar ${hasFailures ? 'has-failures' : ''}">
          <div class="job-progress-fill" style="width: ${job.progress || 0}%"></div>
        </div>
        <span class="job-progress-text">${job.progress || 0}%</span>
      </div>
      ${job.completed_steps !== undefined ? `
        <div class="job-steps">
          ${job.completed_steps || 0} / ${job.total_steps || 0} devices
        </div>
      ` : ''}
      ${job.error_message ? `
        <div class="job-error">${escapeHTML(job.error_message)}</div>
      ` : ''}
      <div class="job-events ${(events.length > 0) ? '' : 'hidden'} ${showExpandedEvents ? 'expanded' : ''}">
        ${eventsToShow.map(e => {
          const isFailure = e.message && (
            e.message.toLowerCase().includes('failed') ||
            e.message.toLowerCase().includes('error') ||
            e.message.toLowerCase().includes('timeout') ||
            e.event_type === 'error'
          )
          return `
          <div class="job-event ${e.event_type} ${isFailure ? 'failure' : ''}">
            <span class="event-icon">${getEventIcon(e.event_type)}</span>
            <span class="event-message">${escapeHTML(e.message)}</span>
          </div>
        `}).join('')}
      </div>
      <div class="job-actions">
        ${(job.status === 'running' || job.status === 'pending') ? `
          <button class="btn btn-sm btn-danger btn-cancel-job" data-job-id="${escapeAttr(job.id)}">Cancel</button>
        ` : `
          <button class="btn btn-sm btn-secondary btn-dismiss-job" data-job-id="${escapeAttr(job.id)}">Dismiss</button>
        `}
        <button class="btn btn-sm btn-secondary btn-toggle-events" data-job-id="${escapeAttr(job.id)}" title="View all events">
          ${events.length} Event${events.length !== 1 ? 's' : ''} ${hasFailures ? `(${failureCount} failed)` : ''} ▸
        </button>
      </div>
    </div>
  `
  }).join('')

  // Update only if changed to avoid unnecessary DOM churn
  if (container.innerHTML !== html) {
    container.innerHTML = html
  }

  // Restore scroll position (or keep pinned to bottom)
  if (wasAtBottom) {
    container.scrollTop = container.scrollHeight
  } else {
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
    container.scrollTop = Math.min(prevScrollTop, maxTop)
  }

  // Dispatch event so app.js can update the badge
  window.dispatchEvent(new CustomEvent('jobsChanged'))
}

// Show job events in a modal
async function showJobEventsModal(jobId) {
  jobId = normalizeJobId(jobId)
  const modal = document.getElementById('jobEventsModal')
  const infoContainer = document.getElementById('jobEventsInfo')
  const listContainer = document.getElementById('jobEventsList')
  
  if (!modal || !infoContainer || !listContainer) return
  
  // Track which job's events we're viewing for live updates
  jobPanelState.currentEventsJobId = jobId
  
  // Get job from local state
  const { job } = getJobFromState(jobId)
  
  // Show loading state
  infoContainer.innerHTML = `
    <div class="info-item">
      <span class="info-label">Job ID</span>
      <span class="info-value">${escapeHTML(jobId)}</span>
    </div>
    <div class="info-item">
      <span class="info-label">Type</span>
      <span class="info-value">${escapeHTML(formatJobType(job?.job_type || 'unknown'))}</span>
    </div>
    <div class="info-item">
      <span class="info-label">Status</span>
      <span class="info-value">${escapeHTML(job?.status?.toUpperCase() || 'UNKNOWN')}</span>
    </div>
  `
  listContainer.innerHTML = '<div class="job-events-loading">Loading events...</div>'
  
  modal.classList.remove('hidden')
  
  // Fetch events from API
  let events = []
  try {
    const apiEvents = await api.getJobRunEvents(jobId, 500)
    if (apiEvents && Array.isArray(apiEvents)) {
      events = apiEvents
    }
  } catch (e) {
    console.log('Could not fetch events from API, using local:', e)
  }
  
  // Fall back to local events if API returned nothing
  if (events.length === 0 && job?.events) {
    events = job.events
  }
  
  // Count failures
  const failureCount = events.filter(e => e.message && (
    e.message.toLowerCase().includes('failed') ||
    e.message.toLowerCase().includes('error') ||
    e.message.toLowerCase().includes('timeout') ||
    e.event_type === 'error'
  )).length
  
  // Calculate job duration from events
  let startTime = null
  let endTime = null
  events.forEach(e => {
    const t = new Date(e.event_time || e.timestamp || e.created_at || 0).getTime()
    if (t > 0) {
      if (!startTime || t < startTime) startTime = t
      if (!endTime || t > endTime) endTime = t
    }
  })
  
  const isRunning = job?.status === 'running' || job?.status === 'pending'
  const duration = isRunning ? (Date.now() - startTime) : (endTime - startTime)
  const durationStr = startTime ? formatDuration(duration) : '-'
  
  // Update info with event count and duration
  infoContainer.innerHTML = `
    <div class="info-item">
      <span class="info-label">Job ID</span>
      <span class="info-value" style="font-size: 10px">${escapeHTML(jobId.substring(0, 8))}</span>
    </div>
    <div class="info-item">
      <span class="info-label">Type</span>
      <span class="info-value">${escapeHTML(formatJobType(job?.job_type || 'unknown'))}</span>
    </div>
    <div class="info-item">
      <span class="info-label">Status</span>
      <span class="info-value">${escapeHTML(job?.status?.toUpperCase() || 'UNKNOWN')}</span>
    </div>
    <div class="info-item">
      <span class="info-label">Duration</span>
      <span class="info-value ${isRunning ? 'job-duration-live' : ''}" data-start="${startTime || ''}">${durationStr}</span>
    </div>
    ${failureCount > 0 ? `
    <div class="info-item">
      <span class="info-label">Failures</span>
      <span class="info-value failure-count">${failureCount}</span>
    </div>
    ` : ''}
  `
  
  if (events.length === 0) {
    listContainer.innerHTML = '<div class="job-events-empty">No events recorded</div>'
    return
  }
  
  // Render events (oldest first for chronological view)
  const sortedEvents = [...events].sort((a, b) => {
    const ta = new Date(a.event_time || a.timestamp || a.created_at || 0).getTime()
    const tb = new Date(b.event_time || b.timestamp || b.created_at || 0).getTime()
    return ta - tb
  })
  
  listContainer.innerHTML = sortedEvents.map((e, idx) => {
    const time = e.event_time || e.timestamp || e.created_at
    const timestamp = time ? new Date(time).getTime() : 0
    
    // Show relative time from job start
    const relativeMs = startTime && timestamp ? timestamp - startTime : 0
    const relativeStr = formatDuration(relativeMs)
    
    // Build device display from hostname/IP if available
    let deviceDisplay = ''
    if (e.device_hostname || e.device_ip) {
      const name = e.device_hostname || e.device_ip
      const ip = e.device_ip ? ` (${e.device_ip})` : ''
      deviceDisplay = `<span class="event-device">${escapeHTML(name)}${e.device_hostname && e.device_ip ? escapeHTML(ip) : ''}</span>`
    }
    
    const isFailure = e.message && (
      e.message.toLowerCase().includes('failed') ||
      e.message.toLowerCase().includes('error') ||
      e.message.toLowerCase().includes('timeout') ||
      e.event_type === 'error'
    )
    
    const eventTypeFormatted = formatEventType(e.event_type)
    const eventTypeClass = getEventTypeClass(e.event_type)
    
    return `
      <div class="event-row ${isFailure ? 'failure' : ''}">
        <span class="event-offset">+${relativeStr}</span>
        <span class="event-type-badge ${eventTypeClass}">${escapeHTML(eventTypeFormatted)}</span>
        <span class="event-message">${escapeHTML(e.message || '')}</span>
        ${deviceDisplay}
      </div>
    `
  }).join('')
  
  // Start live duration timer if job is running
  startJobDurationTimer(infoContainer, startTime, isRunning)
}

// Format duration as m:ss or h:mm:ss
function formatDuration(ms) {
  if (!ms || ms < 0) return '0:00'
  const totalSeconds = Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

// Format event type for display
function formatEventType(type) {
  if (!type) return ''
  const names = {
    'started': 'Started',
    'progress': 'Progress',
    'step_complete': 'Step Done',
    'warning': 'Warning',
    'error': 'Error',
    'completed': 'Completed'
  }
  return names[type] || type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

// Get CSS class for event type
function getEventTypeClass(type) {
  const classes = {
    'started': 'type-started',
    'progress': 'type-progress',
    'step_complete': 'type-success',
    'warning': 'type-warning',
    'error': 'type-error',
    'completed': 'type-success'
  }
  return classes[type] || 'type-info'
}

// Live duration timer for running jobs
let jobDurationInterval = null
function startJobDurationTimer(container, startTime, isRunning) {
  // Clear any existing timer
  if (jobDurationInterval) {
    clearInterval(jobDurationInterval)
    jobDurationInterval = null
  }
  
  if (!isRunning || !startTime) return
  
  const durationEl = container.querySelector('.job-duration-live')
  if (!durationEl) return
  
  const updateDuration = () => {
    const elapsed = Date.now() - startTime
    durationEl.textContent = formatDuration(elapsed)
  }
  
  // Update every second
  jobDurationInterval = setInterval(updateDuration, 1000)
  
  // Clean up when modal closes
  const modal = document.getElementById('jobEventsModal')
  if (modal) {
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
          if (modal.classList.contains('hidden')) {
            clearInterval(jobDurationInterval)
            jobDurationInterval = null
            jobPanelState.currentEventsJobId = null
            observer.disconnect()
          }
        }
      })
    })
    observer.observe(modal, { attributes: true })
  }
}

function formatJobType(type) {
  const names = {
    'upgrade': 'Upgrade',
    'bulk_upgrade': 'Bulk Upgrade',
    'fanout_upgrade': 'Fanout Upgrade',
    'backup': 'Backup',
    'reboot': 'Reboot',
    'refresh': 'Refresh',
    'job': 'Task',
    'unknown': 'Task'
  }
  return names[type] || (type ? type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ') : 'Task')
}

function getEventIcon(eventType) {
  const icons = {
    'started': '>',
    'progress': 'o',
    'step_complete': 'ok',
    'warning': '!',
    'error': 'x',
    'completed': 'ok'
  }
  return icons[eventType] || '-'
}

// Start a job and track it
export async function startTrackedJob(jobType, deviceIds, params = {}) {
  console.log('startTrackedJob:', jobType, deviceIds, params)
  try {
    const result = await api.startJob(jobType, deviceIds, params)
    console.log('startTrackedJob result:', result)
    if (result.job_id) {
      trackJob(result.job_id, jobType, deviceIds)
      showToast(`Job started: ${formatJobType(jobType)}`, 'info')
      // Start polling as fallback in case websocket fails
      pollJobStatus(result.job_id)
      return result.job_id
    }
  } catch (e) {
    console.error('startTrackedJob error:', e)
    showToast('Failed to start job: ' + e.message, 'error')
    throw e
  }
}

// Poll job status as fallback if websocket doesn't update
async function pollJobStatus(jobId) {
  const maxPolls = 60  // Max 5 minutes (5s intervals)
  let polls = 0
  
  const poll = async () => {
    polls++
  const { job } = getJobFromState(jobId)
    
    // Stop polling if job finished or was removed
    if (!job || job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled' || job.status === 'skipped' || job.status === 'rebooting') {
      return
    }
    
    // Stop after max polls
    if (polls >= maxPolls) {
      console.log('Job polling timeout:', jobId)
      return
    }
    
    try {
      const jobData = await api.getJobRun(jobId)
      if (jobData) {
        // Only update if status changed (websocket might have handled it)
        if (job.status !== jobData.status || job.progress !== jobData.progress) {
          console.log('Poll update job:', jobId, jobData.status, jobData.progress)
          updateJobStatus({
            job_id: jobId,
            job_type: jobData.job_type,
            status: jobData.status,
            progress: jobData.progress,
            total_steps: jobData.total_steps,
            completed_steps: jobData.completed_steps,
            error_message: jobData.error_message
          })
          // updateJobBadge triggered automatically via jobsChanged event
        }
        
        // Continue polling if still running
        if (jobData.status === 'running' || jobData.status === 'pending') {
          setTimeout(poll, 5000)
        }
      }
    } catch (e) {
      console.error('Poll job status error:', e)
      // Continue polling on error
      setTimeout(poll, 5000)
    }
  }
  
  // Start first poll after 2 seconds (give websocket a chance)
  setTimeout(poll, 2000)
}

// Get count of active jobs for badge display
export function getActiveJobCount() {
  let count = 0
  jobPanelState.jobs.forEach(job => {
    if (job.status === 'running' || job.status === 'pending') {
      count++
    }
  })
  return count
}
