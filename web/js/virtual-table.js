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
    this.bufferSize = options.bufferSize || 100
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
    
    // Scroll RAF tracking
    this._scrollRAF = null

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
    
    if (this._scrollRAF) {
      cancelAnimationFrame(this._scrollRAF)
    }
    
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

    this.data = data || []
    this._rebuildIndexes()
    this._updateSpacerHeight()
    this._syncEmptyState()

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
    tr.className = this.getRowClass(item) || ''
    transient.forEach(cls => tr.classList.add(cls))
  }

  _updateViewport() {
    // The two sticky headers occupy part of the window. The table may start
    // below them, or end before the taller tree or host details do.
    const top = Math.max(0, this.thead.getBoundingClientRect().bottom)
    this.viewportHeight = Math.max(0, window.innerHeight - top)
    this.scrollTop = Math.max(0, top - this.tbody.getBoundingClientRect().top)
  }

  _calculateBufferRange() {
    const rowsInView = Math.ceil(this.viewportHeight / this.rowHeight)
    const scrollRow = Math.floor(this.scrollTop / this.rowHeight)
    
    const visibleStart = Math.min(this.data.length, scrollRow)
    const visibleEnd = Math.min(this.data.length, scrollRow + rowsInView + 1)
    
    this.bufferStart = Math.max(0, visibleStart - this.bufferSize)
    this.bufferEnd = Math.min(this.data.length, visibleEnd + this.bufferSize)
    
    this._log('Buffer range:', this.bufferStart, '-', this.bufferEnd, 
              '(visible:', visibleStart, '-', visibleEnd, ')')
  }
  
  _renderViewport(force = false) {
    if (!this.tbody) return
    
    const oldStart = this.bufferStart
    const oldEnd = this.bufferEnd
    
    this._updateViewport()
    this._calculateBufferRange()
    
    // Skip render if buffer range hasn't changed significantly
    // Small scroll within current buffer doesn't need DOM changes
    // BUT always re-render when force=true (data changed, e.g. sort)
    if (!force && oldStart === this.bufferStart && oldEnd === this.bufferEnd) {
      return
    }
    
    // When data order changed (sort), clear cache and re-render all
    if (force) {
      for (const [id, cached] of this.rowCache) {
        cached.element.remove()
      }
      this.rowCache.clear()
    } else {
      // Remove rows outside new buffer - iterate cache directly
      const toRemove = []
      for (const [id, cached] of this.rowCache) {
        const idx = cached.index
        if (idx < this.bufferStart || idx >= this.bufferEnd) {
          toRemove.push(id)
        }
      }
      for (const id of toRemove) {
        const cached = this.rowCache.get(id)
        cached.element.remove()
        this.rowCache.delete(id)
      }
    }
    
    // Add/update rows in buffer
    for (let i = this.bufferStart; i < this.bufferEnd; i++) {
      const item = this.data[i]
      if (!item) continue
      
      const id = this.getRowId(item)
      const yPos = i * this.rowHeight
      
      const cached = this.rowCache.get(id)
      
      if (cached) {
        // Update position if index changed
        if (cached.index !== i) {
          cached.element.style.transform = 'translateY(' + yPos + 'px)'
          cached.index = i
        }
      } else {
        // Create new row
        const tr = this._createRow(item, i)
        this.tbody.appendChild(tr)
        this.rowCache.set(id, { element: tr, index: i })
      }
    }
    
    this._log('Rendered', this.rowCache.size, 'rows')
  }
  
  _createRow(item, index) {
    const tr = document.createElement('tr')
    const id = this.getRowId(item)
    const ip = this.getRowIp(item)
    const yPos = index * this.rowHeight
    
    tr.dataset.id = id
    if (ip) tr.dataset.ip = ip
    this._syncRowClass(tr, item)
    
    tr.style.transform = `translateY(${yPos}px)`

    // Render content
    tr.innerHTML = this.renderRow(item)
    
    // Click handler
    if (this.onRowClick) {
      tr.addEventListener('click', (e) => {
        this.onRowClick(item, tr, e)
      })
    }
    
    return tr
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
      if (cached) {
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
        cached.element.innerHTML = this.renderRow(item)
        this._syncRowClass(cached.element, item)
        if (focusSelector) cached.element.querySelector(focusSelector)?.focus({ preventScroll: true })
      }
    }
    this.pendingUpdates.clear()
  }
  
  // ===========================================================================
  // EVENT HANDLERS
  // ===========================================================================
  
  _onScroll() {
    if (this._scrollRAF) return
    this._scrollRAF = requestAnimationFrame(() => {
      this._scrollRAF = null
      this._renderViewport()
    })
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
