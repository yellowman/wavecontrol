import assert from 'node:assert/strict'
import test from 'node:test'
import {radioOverlay} from '../web/js/map-radios.js'

test('radio overlay retains points, lazily updates the popup and groups links by color',()=>{
  const points=[], lines=[], events={}
  const layer = {addTo(){return this},remove(){this.removed=true}}
  const popup={...layer,setContent(v){this.content=v;return this},getContent(){return this.content},
    setLatLng(p){this.p=p;return this},getLatLng(){return this.p},openOn(){}}
  const map={on(k,f){events[k]=f},getZoom(){return 10},setView(){}}
  const L={
    canvas:()=>layer,popup:()=>popup,latLngBounds:()=>({extend(){}}),
    circleMarker(p,options){
      const marker={...layer,options,on(){return this},setLatLng([lat,lng]){this.p={lat,lng}},
        getLatLng(){return this.p},setStyle(update){Object.assign(options,update)}}
      marker.setLatLng(p)
      points.push(marker)
      return marker
    },
    polyline(paths){
      const line={...layer,paths,bringToBack(){return this},getLatLngs(){return this.paths},
        setLatLngs(v){this.paths=v}}
      lines.push(line)
      return line
    }
  }
  let rendered=0
  const overlay=radioOverlay(L,map,d=>({color:d.color}),()=> 'blue',d=>{ rendered++;return d.label })
  const ap={id:1,gps_lat:1,gps_lon:2,color:'green'}
  const sta={...ap,id:2,parent_id:1,label:'station'}
  const other={...sta,id:3}
  overlay.update([ap,sta,other],true)
  assert.equal(rendered,0)
  assert.equal(lines.length,1)
  assert.equal(lines[0].paths.length,2)
  assert.equal(overlay.focus(2),true)
  assert.equal(popup.content,'station')
  overlay.update([ap,{...sta,color:'red',gps_lon:3,label:'updated'},other],true)
  assert.equal(points.length,3)
  assert.equal(points[1].options.fillColor,'red')
  assert.equal(lines[0].paths[0][1].lng,3)
  assert.equal(popup.content,'updated')
  overlay.setLinks(false)
  assert.ok(lines[0].removed)
  overlay.update([ap],false)
  assert.equal(overlay.focus(2),false)
  assert.ok(points[1].removed && popup.removed)
})
