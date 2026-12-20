// Sort and paint immediately from the small index. Keep detailed readings
// only for the virtual table's existing buffer and the selected host.
export class DashboardWindow {
  constructor(fetchRows, changed) {
    this.fetchRows = fetchRows
    this.changed = changed
    this.rows = []
    this.selected = null
    this.wanted = new Map()
    this.details = new Map()
    this.dirty = new Set()
    this.pending = null
    this.timer = null
  }

  display(row) {
    const entry = this.details.get(row.id)
    return entry?.row === row ? entry.data : row
  }

  viewport(rows) {
    this.rows = rows
    this.sync()
  }

  select(row) {
    if (row === this.selected) return
    this.selected = row
    this.sync()
  }

  clear() {
    this.selected = null
    this.viewport([])
  }

  sync() {
    const next = new Map(this.rows.map(row => [row.id,row]))
    if (this.selected) next.set(this.selected.id,this.selected)
    this.wanted = next
    for (const [id,entry] of this.details) {
      if (next.get(id) !== entry.row) this.details.delete(id)
    }
    for (const id of this.dirty) if (!next.has(id)) this.dirty.delete(id)
    for (const id of next.keys()) {
      if (!this.details.has(id) && this.pending?.rows.get(id) !== next.get(id)) this.dirty.add(id)
    }
    if (this.pending && ![...this.pending.rows].some(([id,row])=>next.get(id) === row)) {
      this.pending.controller.abort()
      this.pending = null
    }
    clearTimeout(this.timer)
    this.timer = null
    this.schedule(25)
  }

  refresh(source = 'native') {
    for (const [id,row] of this.wanted) {
      const type = id > 0 ? 'native' : row.telemetryd ? 'tarana' : 'cambium'
      if (source === type) this.dirty.add(id)
    }
    this.schedule(50)
  }

  invalidate(ap) {
    for (const [id,row] of this.wanted) {
      if (id === ap || row.parent_id === ap) this.dirty.add(id)
    }
    this.schedule(180)
  }

  schedule(delay) {
    if (!this.pending && !this.timer && this.dirty.size) {
      this.timer = setTimeout(()=>this.flush(),delay)
    }
  }

  async flush() {
    clearTimeout(this.timer)
    this.timer = null
    if (this.pending || !this.dirty.size) return
    const rows = new Map()
    for (const id of this.dirty) {
      this.dirty.delete(id)
      if (this.wanted.has(id)) rows.set(id,this.wanted.get(id))
      if (rows.size === 256) break
    }
    if (!rows.size) return
    const controller = new AbortController()
    const request = this.pending = {rows,controller}
    let retry = false
    try {
      const result = await this.fetchRows([...rows.values()],controller.signal)
      if (this.pending !== request) return
      const changes = []
      for (const data of result) {
        const row = rows.get(data.id)
        if (!row || this.wanted.get(data.id) !== row) continue
        const previous = this.details.get(row.id)?.data
        if (previous?.live_stats && row === this.selected) data.live_stats = previous.live_stats
        this.details.set(row.id,{row,data})
        changes.push(row)
      }
      this.changed(changes)
    } catch (error) {
      if (controller.signal.aborted) return
      console.warn('Dashboard readings unavailable',error)
      for (const [id,row] of rows) if (this.wanted.get(id) === row) this.dirty.add(id)
      retry = true
    } finally {
      if (this.pending === request) {
        this.pending = null
        this.schedule(retry ? 3000 : 0)
      }
    }
  }
}
