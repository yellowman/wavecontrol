# Leaflet browser distribution

WaveControl uses the Leaflet browser distribution bundled with BDCMaps.
The map uses the patched 1.x release API, including destination-zoom tile
selection, full zoom-out viewport loading, a bounded previous-zoom image cache,
hidden retained images for transparent tiles, map-removal cleanup, and the latest
view request after an active zoom transition finishes.

Source: [yellowman/Leaflet](https://github.com/yellowman/Leaflet), branch
`bdc-1.x`, pinned to
[2197b48b0cf84361b447e00813915b7c3880176c](https://github.com/yellowman/Leaflet/commit/2197b48b0cf84361b447e00813915b7c3880176c).
This includes the upstream `v1` merge as well as the original 1.9.4 base.
Tile rendering changes are proposed in [Leaflet PR #10406](https://github.com/Leaflet/Leaflet/pull/10406).
The view-request fix is proposed in [Leaflet PR #10408](https://github.com/Leaflet/Leaflet/pull/10408).

Built with `npm run build` using Node 24.21.0. The files come from
`dist/leaflet.js`, `dist/leaflet.css`, and `dist/images/`; the source license is
included as `LICENSE`. Source maps are omitted and the generated JavaScript's
source-map URL is removed. The library code and copyright notice are preserved.
