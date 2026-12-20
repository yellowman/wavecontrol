// Keep keyboard navigation in the same order as the visible rows. Only move
// nodes that changed position, preserving the focused action when it moves.
export function placeRows(container, rows) {
  const active = document.activeElement
  let next = container.firstElementChild
  for (const row of rows) {
    if (row === next) next = next.nextElementSibling
    else container.insertBefore(row, next)
  }
  if (active !== document.activeElement && container.contains(active)) active.focus({ preventScroll: true })
}

// The document scrolls the whole dashboard. The tbody reserves space for the
// full fleet, while only the viewport and its buffer contain actual rows.
export class VirtualTable {
  constructor(options) {
    // Required
    this.container = options.container
    this.renderRow = options.renderRow      // (item) => innerHTML string (no <tr>)
    this.renderHeader = options.renderHeader // () => innerHTML string for thead
    
    // Optional with defaults
    this.rowHeight = options.rowHeight || 40
    this.bufferSize = options.bufferSize || 32
    this.onWindow = options.onWindow
    this.onRowClick = options.onRowClick
    this.getRowId = options.getRowId || (d => d.id)
    this.getRowIp = options.getRowIp || (d => d.ip_address)
    this.getRowClass = options.getRowClass || (() => '')
    this.emptyMessage = options.emptyMessage || 'No rows found'
    
    // Internal state
    this.data = []
    this.dataById = new Map()
    this.dataByIp = new Map()
    
    // Viewport tracking
    this.scrollTop = 0
    this.viewportHeight = 0
    this.bufferStart = 0
    this.bufferEnd = 0
    
    // DOM references (set in mount())
    this.thead = null
    this.tbody = null
    this.emptyState = null
    
    // Row cache: id -> { element, index }
    this.rowCache = new Map()
    
    // Batch update tracking
    this.pendingUpdates = new Map()
    this.updateTimer = null
    this.batchMs = 50
    
    this.settleTimer = null

    // Bind event handlers
    this._onScroll = this._onScroll.bind(this)
    
    // Debug mode
    this.debug = false
  }
  
  // ===========================================================================
  // LIFECYCLE
  // ===========================================================================
  
  mount() {
    this._log('mount() called, container:', this.container)
    
    if (!this.container) {
      console.error('VirtualTable: No container provided')
      return this
    }
    
    this.container.innerHTML = `
      <table class="device-table virtual-body-table">
        <thead></thead>
        <tbody></tbody>
      </table>
      <div class="virtual-empty-state empty-state hidden"></div>
    `
    this.thead = this.container.querySelector('thead')
    this.tbody = this.container.querySelector('tbody')
    this.emptyState = this.container.querySelector('.virtual-empty-state')
    this.emptyState.textContent = this.emptyMessage
    this.thead.innerHTML = this.renderHeader()

    this.rowHeight = this.thead.offsetHeight || this.rowHeight
    window.addEventListener('scroll', this._onScroll, { passive: true })
    window.addEventListener('resize', this._onScroll)
    return this
  }

  destroy() {
    window.removeEventListener('scroll', this._onScroll)
    window.removeEventListener('resize', this._onScroll)

    if (this.updateTimer) {
      clearTimeout(this.updateTimer)
    }
    
    clearTimeout(this.settleTimer)
    
    this.rowCache.clear()
    this.pendingUpdates.clear()
    
    if (this.container) {
      this.container.innerHTML = ''
    }
  }
  
  // ===========================================================================
  // DATA MANAGEMENT
  // ===========================================================================
  
  setData(data) {
    this._log('setData() called with', data.length, 'items')

    // A full render can change columns, row content, or object identity.
    this.pendingUpdates.clear()
    this.data = data || []
    this._rebuildIndexes()
    this._updateSpacerHeight()
    this._syncEmptyState()

    this._renderViewport(true, true)
  }

  // Live sort changes only the order of the same device objects.
  reorder(data) {
    this.data = data
    this._renderViewport(true)
  }

  _rebuildIndexes() {
    this.dataById.clear()
    this.dataByIp.clear()
    
    for (const item of this.data) {
      const id = this.getRowId(item)
      const ip = this.getRowIp(item)
      if (id != null) this.dataById.set(id, item)
      if (ip) this.dataByIp.set(ip, item)
    }
  }
  
  // ===========================================================================
  // RENDERING
  // ===========================================================================
  
  _updateSpacerHeight() {
    this.tbody.style.height = `${this.data.length * this.rowHeight}px`
  }

  _syncEmptyState() {
    if (!this.emptyState) return
    this.emptyState.classList.toggle('hidden', this.data.length !== 0)
  }

  _syncRowClass(tr, item) {
    if (!tr) return
    const transient = ['highlighted', 'context-menu-target'].filter(cls => tr.classList.contains(cls))
    const classes = [this.getRowClass(item), ...transient].filter(Boolean).join(' ')
    if (tr.className !== classes) tr.className = classes
  }

  _updateViewport() {
    // The two sticky headers occupy part of the window. The table may start
    // below them, or end before the taller tree or host details do.
    const top = Math.max(0, this.thead.getBoundingClientRect().bottom)
    this.viewportHeight = Math.max(0, window.innerHeight - top)
    this.scrollTop = Math.max(0, top - this.tbody.getBoundingClientRect().top)
  }

  _calculateBufferRange(jump = false) {
    const first = Math.floor(this.scrollTop / this.rowHeight)
    const last = first + Math.ceil(this.viewportHeight / this.rowHeight) + 1
    const count = this.data.length
    // Move the window in small blocks so a one-row scroll rarely touches the DOM.
    const step = Math.max(1, Math.floor(this.bufferSize / 4))
    const padding = jump ? step : this.bufferSize
    this.bufferStart = Math.max(0, Math.floor(Math.min(count,first) / step) * step - padding)
    this.bufferEnd = Math.min(count, Math.ceil(last / step) * step + padding)
  }

  _renderViewport(force = false, refresh = false) {
    if (!this.tbody) return
    const oldStart = this.bufferStart
    const oldEnd = this.bufferEnd
    const previous = this.scrollTop
    this._updateViewport()

    // A scrollbar drag can skip thousands of devices. Paint its destination
    // first and expand the buffer once the user stops jumping.
    const jump = !force && Math.abs(this.scrollTop - previous) > this.rowHeight * this.bufferSize
    if (jump) {
      clearTimeout(this.settleTimer)
      this.settleTimer = setTimeout(() => this._renderViewport(), 120)
    }
    this._calculateBufferRange(jump)
    if (!force && oldStart === this.bufferStart && oldEnd === this.bufferEnd) return

    const visible = new Set()
    const rows = []
    for (let i = this.bufferStart; i < this.bufferEnd; i++) {
      const item = this.data[i]
      const id = this.getRowId(item)
      visible.add(id)
      let cached = this.rowCache.get(id)
      if (!cached) {
        cached = this._createRow(item)
        this.rowCache.set(id, cached)
      } else if (refresh) {
        this._updateRow(cached,item)
      }
      if (cached.index !== i) {
        cached.element.style.transform = `translateY(${i * this.rowHeight}px)`
        cached.element.toggleAttribute('data-alt', i % 2 === 1)
        cached.index = i
      }
      rows.push(cached.element)
    }
    for (const [id, cached] of this.rowCache) {
      if (!visible.has(id)) {
        cached.element.remove()
        this.rowCache.delete(id)
      }
    }
    placeRows(this.tbody, rows)
    this.onWindow?.(this.data.slice(this.bufferStart,this.bufferEnd))

    this._log('Rendered', this.rowCache.size, 'rows')
  }
  
  _createRow(item) {
    const element = document.createElement('tr')
    const id = this.getRowId(item)
    element.dataset.id = id
    const cached = {element, index:-1, html:null}
    this._updateRow(cached,item)
    if (this.onRowClick) {
      element.addEventListener('click', e => {
        const current = this.dataById.get(id)
        if (current) this.onRowClick(current,element,e)
      })
    }
    return cached
  }

  // ===========================================================================
  // INCREMENTAL UPDATES (for WebSocket batching)
  // ===========================================================================
  
  updateByIp(ip, updates) {
    const item = this.dataByIp.get(ip)
    if (!item) return
    
    // Merge updates into data
    Object.assign(item, updates)
    
    // Queue DOM update
    this.pendingUpdates.set(this.getRowId(item), item)
    this._scheduleBatchUpdate()
  }
  
  updateById(id, updates) {
    const item = this.dataById.get(id)
    if (!item) return
    
    Object.assign(item, updates)
    this.pendingUpdates.set(id, item)
    this._scheduleBatchUpdate()
  }
  
  _scheduleBatchUpdate() {
    if (this.updateTimer) return
    
    this.updateTimer = setTimeout(() => {
      this._flushUpdates()
      this.updateTimer = null
    }, this.batchMs)
  }
  
  _flushUpdates() {
    for (const [id, item] of this.pendingUpdates) {
      const cached = this.rowCache.get(id)
      if (cached) this._updateRow(cached,item)
    }
    this.pendingUpdates.clear()
  }

  _updateRow(cached,item) {
    const row = cached.element
    const ip = this.getRowIp(item)
    if (ip) {
      if (row.dataset.ip !== ip) row.dataset.ip = ip
    } else if (row.dataset.ip) delete row.dataset.ip
    this._syncRowClass(row,item)
    const html = this.renderRow(item)
    if (cached.html === html) return
    const active = document.activeElement
    let focusSelector = null
    if (active && cached.element.contains(active)) {
      if (active.matches('input[type="checkbox"][data-id]')) {
        focusSelector = `input[type="checkbox"][data-id="${active.dataset.id}"]`
      } else if (active.matches('button[data-id]')) {
        const actionClass = ['btn-refresh', 'btn-upgrade', 'btn-delete', 'btn-restore-radio'].find(cls => active.classList.contains(cls))
        if (actionClass) focusSelector = `button.${actionClass}[data-id="${active.dataset.id}"]`
      }
    }
    row.innerHTML = html
    cached.html = html
    if (focusSelector) row.querySelector(focusSelector)?.focus({ preventScroll: true })
  }

  // ===========================================================================
  // EVENT HANDLERS
  // ===========================================================================
  
  _onScroll() {
    // Window scroll events are already frame-aligned. Don't leave the
    // viewport empty for another frame when the thumb jumps past the buffer.
    this._renderViewport()
  }

  // ===========================================================================
  // PUBLIC METHODS
  // ===========================================================================
  
  // A responsive header and all data rows wrap at the same column boundaries.
  // Move the existing rows in place so focus and selection survive resizing.
  setRowHeight(height) {
    if (!height || height === this.rowHeight) return
    this.rowHeight = height
    this._updateSpacerHeight()
    for (const { element, index } of this.rowCache.values()) {
      element.style.transform = `translateY(${index * height}px)`
    }
    this._onScroll()
  }

  refreshRowClasses() {
    for (const [id, cached] of this.rowCache) {
      const item = this.dataById.get(id)
      if (item) this._syncRowClass(cached.element, item)
    }
  }

  scrollToId(id) {
    const item = this.dataById.get(id)
    if (!item || !this.tbody) return false
    
    const index = this.data.indexOf(item)
    if (index === -1) return false

    // Resolve pending width changes before jumping. Render synchronously so
    // that the matching row exists before the highlight is applied.
    this.setRowHeight(this.thead.offsetHeight)
    const headerBottom = parseFloat(getComputedStyle(this.thead).top) + this.rowHeight
    const rowCenter = this.tbody.getBoundingClientRect().top + (index + 0.5) * this.rowHeight
    window.scrollBy(0, rowCenter - (headerBottom + window.innerHeight) / 2)
    this._renderViewport()
    this.refreshRowClasses()
    
    // The target row is now in the rendered buffer. Highlight on the next frame
    // so the scroll position is painted before the animation begins.
    requestAnimationFrame(() => {
      const cached = this.rowCache.get(id)
      if (cached) {
        cached.element.classList.add('highlighted')
        setTimeout(() => cached.element.classList.remove('highlighted'), 2000)
      }
    })
    
    return true
  }
  
  // ===========================================================================
  // DEBUG
  // ===========================================================================
  
  _log(...args) {
    if (this.debug) {
      console.log('[VirtualTable]', ...args)
    }
  }
}
