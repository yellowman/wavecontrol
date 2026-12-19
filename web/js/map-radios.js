// One Leaflet canvas for all stations and links. Retain markers across
// snapshots and filters, and build details only for the open popup.
export function radioOverlay(L, map, status, linkColor, popupContent) {
  const renderer = L.canvas({padding: 0.25, tolerance: 3}).addTo(map)
  const markers = new Map()
  const links = new Map()
  const popup = L.popup({offset:[0,-7]})
  let selected = null
  let bounds
  let visible = true
  let segments = new Map()
  const radius = () => Math.max(3, Math.min(8, map.getZoom() - 2))
  let size = radius()
  map.on('zoomend', () => {
    if (radius() === size) return
    size = radius()
    for (const marker of markers.values()) marker.setRadius(size)
  })
  map.on('popupclose', e => { if (e.popup === popup) selected = null })

  function open(marker) {
    popup.setLatLng(marker.getLatLng()).setContent(popupContent(marker.device)).openOn(map)
    selected = marker
  }
  function click(e) { open(e.target) }

  function drawLinks() {
    for (const [color, line] of links) {
      if (!visible || !segments.has(color)) {
        line.remove()
        links.delete(color)
      }
    }
    if (!visible) return
    for (const [color, paths] of segments) {
      const line = links.get(color)
      if (!line) {
        const layer = L.polyline(paths, {renderer, color, weight:2, opacity:.65, interactive:false})
        links.set(color, layer.addTo(map).bringToBack())
      } else if (line.getLatLngs().length !== paths.length ||
          paths.some(([a,b], i) => {
            const prev = line.getLatLngs()[i]
            return prev[0] !== a || prev[1] !== b
          })) {
        line.setLatLngs(paths)
      }
    }
  }

  function update(devices, showLinks) {
    bounds = L.latLngBounds([])
    const ids = new Set()
    for (const d of devices) {
      const id = Number(d.id)
      ids.add(id)
      const fillColor = status(d).color
      let marker = markers.get(id)
      if (!marker) {
        marker = L.circleMarker([d.gps_lat,d.gps_lon], {
          renderer, radius:size, weight:1.5, color:'#fff', fillColor, fillOpacity:1,
          bubblingMouseEvents:false
        }).on('click', click).addTo(map)
        markers.set(id, marker)
      } else {
        const point = marker.getLatLng()
        if (point.lat !== d.gps_lat || point.lng !== d.gps_lon) marker.setLatLng([d.gps_lat,d.gps_lon])
        if (marker.options.fillColor !== fillColor) marker.setStyle({fillColor})
      }
      marker.device = d
      bounds.extend(marker.getLatLng())
    }
    for (const [id, marker] of markers) {
      if (ids.has(id)) continue
      if (marker === selected) popup.remove()
      marker.remove()
      markers.delete(id)
    }
    if (selected) {
      if (popup.getLatLng() !== selected.getLatLng()) popup.setLatLng(selected.getLatLng())
      const content = popupContent(selected.device)
      if (content !== popup.getContent()) popup.setContent(content)
    }
    segments = new Map()
    for (const marker of markers.values()) {
      const d = marker.device
      if (!d.parent_id) continue
      const parent = markers.get(Number(d.parent_id))
      if (!parent) continue
      const color = linkColor(d)
      if (!segments.has(color)) segments.set(color, [])
      segments.get(color).push([parent.getLatLng(), marker.getLatLng()])
    }
    visible = showLinks
    drawLinks()
  }

  return {
    update,
    setLinks(value) { visible = value; drawLinks() },
    center() { if (bounds?.isValid()) map.fitBounds(bounds.pad(.1)) },
    focus(id) {
      const marker = markers.get(Number(id))
      if (!marker) return false
      map.setView(marker.getLatLng(), Math.max(map.getZoom(),15), {animate:true})
      open(marker)
      return true
    }
  }
}
