// Draw a continuous fictional river valley in Web Mercator pixel coordinates.
// Leaflet applies the same dark-mode filter as it does to the live basemap.
const river = 'M-980 -155 C-720 -300 -615 100 -363 -90 S-100 -80 85 92 S310 -128 530 21 S720 235 970 119'
const roads = Array.from({length:34}, (_,i) =>
  `M${i*65-1080} -700v1400 M-1200 ${i*58-800}h2400`).join(' ')
const contours = Array.from({length:38}, (_,i) =>
  `M-1250 ${i*38-770} q260 -250 550 -70 t530 0 t510 0 t520 10 t480 0`).join(' ')

export function tile(path) {
  const [z,x,y] = path.match(/\d+/g).map(Number)
  const size = 256 * 2**z
  const left = x*256 - (180-120.4)/360*size
  const top = y*256 - (1-Math.asinh(Math.tan(47.3*Math.PI/180))/Math.PI)/2*size
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="${Math.round(left)} ${Math.round(top)} 256 256">
    <rect x="-4096" y="-4096" width="8192" height="8192" shape-rendering="crispEdges" fill="#e6e9ec"/>
    <path d="M-1200 -800H1300V-130Q600 -340 330 -205T-240 -300T-1200 -160Z
             M-1200 170Q-580 410 -350 250T200 310T1200 270V900H-1200Z" fill="#cfe7d8"/>
    <g fill="none">
      <path d="${contours}" stroke="#d0d8dd" opacity=".7"/>
      <path d="${roads}" stroke="#d2d4da" transform="rotate(-12)"/>
      <path d="${river}" stroke="#87badb" stroke-width="17"/>
      <path d="${river}" stroke="#aedaf4" stroke-width="12"/>
      <path d="M-900 390L-637 241L-530 78L-231 20L-102 25L100 -115L305 -151L900 -380
               M-450 -700L-440 -273L-232 21L-183 295L42 700 M560 -600L409 -190L469 53L700 500"
            stroke="#bec2ca" stroke-width="4"/>
      <path d="M-920 -270Q-690 -230 -570 -139T-294 -173T-6 -80T305 -65T650 58L1080 330"
            stroke="#ebbd86" stroke-width="4"/>
    </g>
    <g fill="#7f8995" font-family="sans-serif" font-size="16" letter-spacing="2">
      <text x="-604" y="122">ELK BLUFF</text><text x="-218" y="-232">JUNIPER</text>
      <text x="192" y="176">BIRCH HILL</text><text x="558" y="-158">CEDAR FLATS</text>
    </g>
  </svg>`
}
