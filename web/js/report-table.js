const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function sortKey(value, type) {
  const text = String(value ?? '').trim()
  if (!text || text === '—') return null
  if (type === 'number' || type === 'date') {
    const number = type === 'date' ? Date.parse(text) : Number(text)
    return Number.isFinite(number) ? number : null
  }
  if (type === 'ip') {
    const parts = text.split('.').map(Number)
    if (parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return parts.reduce((total, part) => total * 256 + part, 0)
    }
  }
  return text
}

// Read each field once. Empty readings and unknown dates stay at the end.
export function sortReportRows(rows, read, type, direction) {
  const keyed = Array.from(rows, row => ({ row, key: sortKey(read(row), type) }))
  keyed.sort(({ key: a }, { key: b }) => {
    if (a === null || b === null) return Number(a === null) - Number(b === null)
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(a, b)
    return direction === 'asc' ? order : -order
  })
  return keyed.map(entry => entry.row)
}

export const reportWindowThreshold = 200
const rowHeight = 56
const buffer = 20

export function reportRowRange(length, scrollTop, height) {
  const visible = Math.ceil(height / rowHeight) + 1
  const first = Math.min(Math.floor(scrollTop / rowHeight), Math.max(0, length - visible))
  return [Math.max(0, first - buffer), Math.min(length, first + visible + buffer)]
}

// Keep the full snapshot in memory for sorting, searching and printing.
// Only the scrollable body of a large device table needs a moving window.
export function bindReportRows(table, { devices, columns, render }) {
  const parent = table.parentElement
  const body = table.tBodies[0]
  const windowed = devices.length > reportWindowThreshold
  let ordered = devices
  let filtered = devices
  let query = ''
  let printing = false
  let start = -1
  let end = -1

  const spacer = count => count > 0
    ? `<tr class="report-row-space" aria-hidden="true"><td colspan="${columns.length}" style="height:${count * rowHeight}px"></td></tr>`
    : ''

  function draw(force = false) {
    const [from, to] = windowed && !printing
      ? reportRowRange(filtered.length, parent.scrollTop, parent.clientHeight || 660)
      : [0, filtered.length]
    if (!force && from === start && to === end) return
    start = from
    end = to
    body.innerHTML = spacer(from) +
      filtered.slice(from, to).map((row, offset) => render(row, from + offset)).join('') +
      spacer(filtered.length - to)
  }

  function refresh() {
    filtered = query ? ordered.filter(row => {
      const fields = columns.map(column => column.read(row))
      fields.push(row.flavor, row.product, row.mac)
      return fields.join(' ').toLowerCase().includes(query)
    }) : ordered
    parent.scrollTop = 0
    table.setAttribute('aria-rowcount', String(filtered.length + 1))
    draw(true)
    return filtered.length
  }

  if (windowed) {
    table.classList.add('report-windowed')
    table.style.setProperty('--report-row-height', `${rowHeight}px`)
    let frame = 0
    parent.addEventListener('scroll', () => {
      if (frame || printing) return
      frame = requestAnimationFrame(() => {
        frame = 0
        draw()
      })
    }, { passive: true })
  }
  refresh()
  return {
    total: devices.length,
    filter(text) {
      const next = text.trim().toLowerCase()
      if (query === next) return filtered.length
      query = next
      return refresh()
    },
    sort(index, direction) {
      const column = columns[index]
      ordered = sortReportRows(ordered, column.read, column.type, direction)
      refresh()
    },
    print(active) {
      if (!windowed || printing === active) return
      printing = active
      draw(true)
    }
  }
}
