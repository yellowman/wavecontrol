import { taranaMatches } from './tarana.js?v=13'
// =============================================================================
// Virtual Table Integration for WaveControl
// =============================================================================
//
// This module provides:
// 1. shouldUseVirtualTable() - Check if dataset is large enough
// 2. wsBatcher - Batches WebSocket updates to reduce DOM operations
// 3. getSortedFilteredDevices() - Gets filtered/sorted data for virtual table
// 4. Re-exports VirtualTable class
//

export { VirtualTable, placeRows } from './virtual-table.js?v=14'
import { store } from './store.js?v=32'
import { sortDashboardDevices } from './dashboard-sort.js?v=10'

// =============================================================================
// CONFIGURATION
// =============================================================================

// Switch to virtual table when device count exceeds this
export const VIRTUAL_THRESHOLD = 500

// =============================================================================
// THRESHOLD CHECK
// =============================================================================

export function shouldUseVirtualTable() {
  const count = store.browseDevices.length || 0
  // Keep row requests bounded even when a small fleet fits below the tree threshold.
  return count > 40
}

// =============================================================================
// WEBSOCKET UPDATE BATCHER
// =============================================================================
// 
// Instead of updating DOM for each of 5000 WebSocket messages:
// 1. Collect updates in pending map
// 2. After batchMs, flush all updates in single pass
// 3. Dramatically reduces browser reflows
//

let virtualTableRef = null  // Set by components.js when virtual table is active

export function setVirtualTableRef(vt) {
  virtualTableRef = vt
}

// Scroll to and highlight a device by ID in the virtual table
export function scrollToDeviceById(id) {
  if (virtualTableRef && typeof virtualTableRef.scrollToId === 'function') {
    return virtualTableRef.scrollToId(id)
  }
  return false
}

export function refreshVirtualRowClasses() {
  virtualTableRef?.refreshRowClasses?.()
}

const wsBatcher = {
  // Use device id as the primary key to avoid conflating devices when IPs are reused.
  // (IP is only a fallback identifier when no MAC/ID exists.)
  pending: new Map(),   // id -> updates object
  timer: null,
  batchMs: 100,         // Collect updates for 100ms then flush

  // Counts updates (online/offline/unknown) can be expensive on large datasets
  // because they require scanning the full in-memory list. Throttle them.
  countsDirty: false,
  countsTimer: null,
  lastCountsAt: 0,
  countsMinIntervalMs: 1000,
  derivedTimer: null,
  lastDerivedAt: 0,
  derivedMinIntervalMs: 500,
  
  add(id, updates) {
    if (id === undefined || id === null) return
    const existing = this.pending.get(id) || {}
    this.pending.set(id, { ...existing, ...updates })

    // Mark counts dirty only when status-affecting fields change.
    if (updates && (Object.prototype.hasOwnProperty.call(updates, 'online') ||
        Object.prototype.hasOwnProperty.call(updates, 'status') ||
        Object.prototype.hasOwnProperty.call(updates, 'db_status'))) {
      this.countsDirty = true
    }
    this._schedule()
  },
  
  _schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this._flush()
      this.timer = null
    }, this.batchMs)
  },
  
  _flush() {
    if (this.pending.size === 0) return
    
    // Apply updates to virtual table
    if (virtualTableRef) {
      for (const [id, updates] of this.pending) {
        virtualTableRef.updateById(id, updates)
      }
    }
    
    this.pending.clear()
    scheduleVirtualBatchFlushCallback(this)

    // Trigger counts update (throttled)
    if (this.countsDirty && typeof updateCountsCallback === 'function') {
      const now = Date.now()
      const elapsed = now - (this.lastCountsAt || 0)

      const doUpdate = () => {
        this.lastCountsAt = Date.now()
        this.countsDirty = false
        this.countsTimer = null
        try { updateCountsCallback() } catch (e) {}
      }

      if (elapsed >= this.countsMinIntervalMs) {
        doUpdate()
      } else if (!this.countsTimer) {
        // Ensure counts update eventually even if updates stop.
        this.countsTimer = setTimeout(doUpdate, this.countsMinIntervalMs - elapsed)
      }
    }
  }
}

export { wsBatcher }

// Callback for updating status counts
let updateCountsCallback = null
export function setUpdateCountsCallback(fn) {
  updateCountsCallback = fn
}

let virtualBatchFlushCallback = null
export function setVirtualBatchFlushCallback(fn) {
  virtualBatchFlushCallback = fn
}

function scheduleVirtualBatchFlushCallback(state) {
  if (typeof virtualBatchFlushCallback !== 'function') return
  const now = Date.now()
  const elapsed = now - (state.lastDerivedAt || 0)
  const run = () => {
    state.lastDerivedAt = Date.now()
    state.derivedTimer = null
    try { virtualBatchFlushCallback() } catch (e) {}
  }
  if (elapsed >= state.derivedMinIntervalMs) run()
  else if (!state.derivedTimer) state.derivedTimer = setTimeout(run, state.derivedMinIntervalMs - elapsed)
}

// Allow other modules (e.g. components.js) to trigger a counts refresh
// without importing app.js. This calls the callback registered by app.js.
export function triggerUpdateCounts() {
  if (typeof updateCountsCallback === 'function') {
    try { updateCountsCallback() } catch (e) {}
  }
}

// =============================================================================
// DATA HELPERS
// =============================================================================

/**
 * Get filtered and sorted device list for virtual table.
 * This runs entirely client-side on in-memory data.
 * Optimized to minimize array allocations.
 */
export function getSortedFilteredDevices() {
  const devices = store.filteredDevices || []
  const query = (store.searchQuery || '').toLowerCase()
  
  // 1. Apply search filter - single pass
  let filtered
  if (query) {
    filtered = []
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i]
      if ((d.telemetryd && taranaMatches(d, query)) ||
          (d.hostname && d.hostname.toLowerCase().indexOf(query) !== -1) ||
          (d.ip_address && d.ip_address.toLowerCase().indexOf(query) !== -1) ||
          (d.product && d.product.toLowerCase().indexOf(query) !== -1) ||
          (d.mac && d.mac.toLowerCase().indexOf(query) !== -1) ||
          (d.flavor && d.flavor.toLowerCase().indexOf(query) !== -1)) {
        filtered.push(d)
      }
    }
  } else {
    filtered = devices
  }
  
  return sortDashboardDevices(filtered, store)
}
