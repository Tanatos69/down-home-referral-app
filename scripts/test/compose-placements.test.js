// Tests for scripts/compose-placements.mjs. Fixture pictures are painted with
// sharp in a temp dir, so the real art is not needed.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { CANVAS, placementOf, renderScene } from '../compose-placements.mjs'

const GREEN = { r: 20, g: 160, b: 60, alpha: 1 }
const RED = { r: 220, g: 30, b: 30, alpha: 1 }

let dir
let scene
let layer
let swap

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'compose-placements-'))
  const solid = (width, height, background) => sharp({ create: { width, height, channels: 4, background } })
  await solid(CANVAS.w, CANVAS.h, GREEN).webp({ lossless: true }).toFile(path.join(dir, 'base.webp'))
  await solid(100, 50, RED).webp({ lossless: true }).toFile(path.join(dir, 'layer.webp'))
  await solid(CANVAS.w, CANVAS.h, RED).webp({ lossless: true }).toFile(path.join(dir, 'swap.webp'))
  scene = { id: 's', base: { webp: '/base.webp' } }
  layer = { id: 'l', mode: 'layer', crop: { x: 300, y: 400, w: 100, h: 50 }, files: { webp1536: '/layer.webp' } }
  swap = { id: 'w', mode: 'swap', crop: { x: 0, y: 0, w: CANVAS.w, h: CANVAS.h }, files: { webp1536: '/swap.webp' } }
})

after(() => fs.rm(dir, { recursive: true, force: true }))

async function pixel(buf, x, y) {
  const i = (y * CANVAS.w + x) * 4
  return [...buf.subarray(i, i + 3)]
}

describe('placementOf', () => {
  it('falls back to the crop box when nothing is saved', () => {
    assert.deepEqual(placementOf(layer, { options: {} }), { x: 300, y: 400, w: 100 })
    assert.deepEqual(placementOf(layer, undefined), { x: 300, y: 400, w: 100 })
  })

  it('uses the saved placement', () => {
    assert.deepEqual(placementOf(layer, { options: { l: { x: 1, y: 2, w: 3 } } }), { x: 1, y: 2, w: 3 })
  })
})

describe('renderScene', () => {
  it('draws a layer at x, y with height w * crop.h / crop.w', async () => {
    // w 200 -> h 100: covers x 10..209, y 20..119
    const buf = await renderScene(scene, [layer], { options: { l: { x: 10, y: 20, w: 200 } } }, dir)
    assert.deepEqual(await pixel(buf, 10, 20), [220, 30, 30])
    assert.deepEqual(await pixel(buf, 209, 119), [220, 30, 30])
    assert.deepEqual(await pixel(buf, 210, 60), [20, 160, 60])
    assert.deepEqual(await pixel(buf, 100, 120), [20, 160, 60])
    assert.deepEqual(await pixel(buf, 9, 20), [20, 160, 60])
  })

  it('uses the crop box when there is no placement', async () => {
    const buf = await renderScene(scene, [layer], { options: {} }, dir)
    assert.deepEqual(await pixel(buf, 300, 400), [220, 30, 30])
    assert.deepEqual(await pixel(buf, 399, 449), [220, 30, 30])
    assert.deepEqual(await pixel(buf, 400, 449), [20, 160, 60])
  })

  it('clips a layer that runs off the canvas instead of failing', async () => {
    const buf = await renderScene(scene, [layer], { options: { l: { x: -50, y: CANVAS.h - 20, w: 200 } } }, dir)
    assert.deepEqual(await pixel(buf, 0, CANVAS.h - 1), [220, 30, 30])
    assert.deepEqual(await pixel(buf, 149, CANVAS.h - 1), [220, 30, 30])
    assert.deepEqual(await pixel(buf, 150, CANVAS.h - 1), [20, 160, 60])
  })

  it('draws nothing when the layer is entirely outside', async () => {
    const buf = await renderScene(scene, [layer], { options: { l: { x: CANVAS.w + 10, y: 0, w: 100 } } }, dir)
    assert.deepEqual(await pixel(buf, CANVAS.w - 1, 0), [20, 160, 60])
  })

  it('replaces the base with a swap option', async () => {
    const buf = await renderScene(scene, [swap], { options: {} }, dir)
    assert.deepEqual(await pixel(buf, 0, 0), [220, 30, 30])
    assert.deepEqual(await pixel(buf, CANVAS.w - 1, CANVAS.h - 1), [220, 30, 30])
  })
})
