// Checks the committed shared/placements.json (hand-placed with the compose script
// and the placement tool) against the manifest, so a bad save is caught.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { validatePlacements } from '../routes/dev.js'

const read = (name) => JSON.parse(readFileSync(new URL(`../../shared/${name}`, import.meta.url), 'utf8'))
const manifest = read('exterior.manifest.json')
const placements = read('placements.json')

const CANVAS = { w: 1536, h: 1024 }
const CHORES = ['leaves', 'weeds', 'puddle', 'droopy', 'sweep', 'water-door']
const VISITORS = ['robin', 'butterflies', 'cat', 'hedgehog', 'bluebird', 'fox']

test('placements.json passes the same validation as POST /api/dev/placements', () => {
  assert.equal(validatePlacements(placements), null)
})

test('placements.json has a placement for each of the 36 options and no others', () => {
  assert.equal(manifest.options.length, 36)
  assert.deepEqual(Object.keys(placements.options).sort(), manifest.options.map((o) => o.id).sort())
})

test('every layer option lies fully inside the 1536x1024 scene', () => {
  for (const option of manifest.options.filter((o) => o.mode === 'layer')) {
    const { x, y, w } = placements.options[option.id]
    const h = (w * option.crop.h) / option.crop.w
    assert.ok(x >= 0 && y >= 0, `${option.id} starts outside the scene (${x}, ${y})`)
    assert.ok(x + w <= CANVAS.w, `${option.id} runs off the right edge (${x + w})`)
    assert.ok(y + h <= CANVAS.h, `${option.id} runs off the bottom edge (${Math.round(y + h)})`)
  }
})

test('swap options (Estate Court) are stored as the full canvas', () => {
  const swaps = manifest.options.filter((o) => o.mode === 'swap')
  assert.equal(swaps.length, 3)
  for (const option of swaps) assert.deepEqual(placements.options[option.id], { x: 0, y: 0, w: CANVAS.w })
})

test('anchors exist for Cottage and Farmhouse only, with every chore, visitor, 2 ornaments and a feeder', () => {
  assert.deepEqual(Object.keys(placements.anchors).sort(), ['cottage', 'farmhouse'])
  for (const [sceneId, anchors] of Object.entries(placements.anchors)) {
    assert.deepEqual(Object.keys(anchors.chores).sort(), [...CHORES].sort(), `${sceneId} chores`)
    assert.deepEqual(Object.keys(anchors.visitors).sort(), [...VISITORS].sort(), `${sceneId} visitors`)
    assert.equal(anchors.ornaments.length, 2, `${sceneId} ornaments`)
    const points = [...Object.values(anchors.chores), ...Object.values(anchors.visitors), ...anchors.ornaments, anchors.feeder]
    for (const p of points) {
      assert.ok(p.x >= 0 && p.x <= CANVAS.w && p.y >= 0 && p.y <= CANVAS.h, `${sceneId} point (${p.x}, ${p.y}) is outside the scene`)
    }
  }
})
