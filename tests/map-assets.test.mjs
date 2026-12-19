import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('Leaflet loads locally with the release hashes on the script and stylesheet', () => {
  const root = new URL('../web/', import.meta.url)
  const html = readFileSync(new URL('index.html', root), 'utf8')
  const assets = [...html.matchAll(/(?:href|src)="([^"]+\/leaflet\.(?:css|js))"\s+integrity="(sha256-[^"]+)"/g)]
  assert.equal(assets.length, 2)
  for (const [, path, integrity] of assets) {
    assert.match(path, /^\/vendor\/leaflet-[\d.]+-bdc-[a-f0-9]{7}\/leaflet\.(css|js)$/)
    const file = new URL(path.slice(1), root)
    const bytes = readFileSync(file)
    assert.equal('sha256-' + createHash('sha256').update(bytes).digest('base64'), integrity)
    if (path.endsWith('.css')) {
      for (const [, icon] of bytes.toString().matchAll(/url\(["']?(images\/[\w.-]+)["']?\)/g)) {
        assert.ok(readFileSync(new URL(icon, file)).length)
      }
    }
  }
})
