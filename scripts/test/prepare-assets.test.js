// Tests for scripts/prepare-assets.mjs. The fixture art is generated in a temp
// dir with sharp (no committed binaries) and the script gets a minimal config,
// so these tests do not touch the real 36 design files.
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { CANVAS, fitInto, prepareAssets } from '../prepare-assets.mjs'

// Paint a w x h PNG from rectangles. Each rect is {x, y, w, h, rgba:[r,g,b,a]}.
// With channels = 3 the alpha is dropped (the design scenes have no alpha).
async function writePng(file, w, h, rects, channels = 4) {
  const buf = Buffer.alloc(w * h * 4)
  for (const r of rects) {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) buf.set(r.rgba, (y * w + x) * 4)
    }
  }
  let img = sharp(buf, { raw: { width: w, height: h, channels: 4 } })
  if (channels === 3) img = img.removeAlpha()
  await fs.mkdir(path.dirname(file), { recursive: true })
  await img.png({ compressionLevel: 1 }).toFile(file)
}

const solid = (w, h, rgba) => [{ x: 0, y: 0, w, h, rgba }]
const GREEN = [20, 160, 60, 255]
const BLUE = [30, 60, 200, 255]
const RED = [220, 30, 30, 255]

async function rawPixels(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}
const alphaAt = ({ data, width }, x, y) => data[(y * width + x) * 4 + 3]
const size = async (file) => {
  const m = await sharp(file).metadata()
  return { w: m.width, h: m.height }
}

// A minimal config in the same shape as shared/game.config.js (SCENES + SPOTS).
const config = {
  scenes: [
    { id: 'cottage', house: 'cottage', label: 'Cottage', baseFile: 'Alpha/Scene.png', overviewFile: 'Alpha/Overview.png' },
    { id: 'manor-garden', house: 'manor', label: 'Garden', baseFile: 'Beta/Garden.png' },
    { id: 'estate-court', house: 'estate', label: 'Court', baseFile: 'Gamma/Court.png' },
  ],
  // Deliberately listed out of order: the manifest must come out sorted.
  spots: [
    {
      id: 'estate-court', house: 'estate', scene: 'estate-court', label: 'Court', order: 3, cost: 55, mode: 'swap',
      sourceDir: 'Gamma/Court Options',
      options: [
        { n: 2, file: 'V2.png', name: 'Blue court' },
        { n: 1, file: 'V1.png', name: 'Green court' },
      ],
    },
    {
      id: 'manor-garden', house: 'manor', scene: 'manor-garden', label: 'Garden', order: 2, cost: 35, mode: 'layer',
      sourceDir: 'Beta/Garden',
      options: [
        { n: 1, file: 'V1.png', name: 'Whole canvas' },
        { n: 2, file: 'V2.png', name: 'Small object' },
      ],
    },
    {
      id: 'cottage-path', house: 'cottage', scene: 'cottage', label: 'Path', order: 1, cost: 15, mode: 'layer',
      sourceDir: 'Alpha',
      options: [
        { n: 1, file: 'V1.png', name: 'Rect with faint halo' },
        { n: 2, file: 'V2.png', name: 'One pixel' },
        { n: 3, file: 'V3.png', name: 'Touches edges' },
      ],
    },
  ],
}

let tmp
let src
let outA
let result

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'prepare-assets-'))
  src = path.join(tmp, 'src')
  // Cottage: 3:2 scene smaller than the canvas, so it is scaled up.
  await writePng(path.join(src, 'Alpha/Scene.png'), 768, 512, solid(768, 512, GREEN))
  await writePng(path.join(src, 'Alpha/Overview.png'), 768, 512, solid(768, 512, BLUE))
  await writePng(path.join(src, 'Alpha/V1.png'), 1536, 1024, [
    { x: 100, y: 200, w: 300, h: 150, rgba: RED },
    { x: 1500, y: 1000, w: 1, h: 1, rgba: [255, 255, 255, 8] }, // alpha 8 is not content
  ])
  await writePng(path.join(src, 'Alpha/V2.png'), 1536, 1024, [{ x: 700, y: 500, w: 1, h: 1, rgba: RED }])
  await writePng(path.join(src, 'Alpha/V3.png'), 1536, 1024, [{ x: 0, y: 900, w: 200, h: 124, rgba: RED }])
  // Manor: the odd 1672x941 size, no alpha channel on the scene.
  await writePng(path.join(src, 'Beta/Garden.png'), 1672, 941, solid(1672, 941, GREEN), 3)
  await writePng(path.join(src, 'Beta/Garden/Example.png'), 100, 100, solid(100, 100, BLUE))
  await writePng(path.join(src, 'Beta/Garden/V1.png'), 1672, 941, solid(1672, 941, RED))
  await writePng(path.join(src, 'Beta/Garden/V2.png'), 768, 512, [{ x: 50, y: 60, w: 100, h: 80, rgba: RED }])
  // Court: whole-scene swaps. The options have transparent margins, like the real
  // court art (about 19 px bands top and bottom), so an alpha crop would shrink them.
  await writePng(path.join(src, 'Gamma/Court.png'), 1536, 1024, solid(1536, 1024, GREEN))
  await writePng(path.join(src, 'Gamma/Court Options/V1.png'), 1536, 1024, [
    { x: 0, y: 20, w: 1536, h: 984, rgba: GREEN }, // transparent bands top and bottom
  ])
  await writePng(path.join(src, 'Gamma/Court Options/V2.png'), 1536, 1024, [
    { x: 100, y: 60, w: 1300, h: 900, rgba: BLUE }, // transparent border on all four sides
  ])

  outA = path.join(tmp, 'outA')
  result = await prepareAssets({ src, outDir: outA, manifestPath: path.join(tmp, 'a.json'), config })
})

after(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const webPathToFile = (out, webPath) => path.join(out, webPath)
const option = (id) => result.manifest.options.find((o) => o.id === id)
const scene = (id) => result.manifest.scenes.find((s) => s.id === id)

describe('fitInto (contain, centred, in 1536x1024)', () => {
  it('leaves a 1536x1024 canvas alone', () => {
    assert.deepEqual(fitInto(1536, 1024), { w: 1536, h: 1024, left: 0, top: 0 })
  })
  it('letterboxes the 1672x941 manor canvas', () => {
    assert.deepEqual(fitInto(1672, 941), { w: 1536, h: 864, left: 0, top: 80 })
  })
  it('letterboxes the 1774x887 estate entrance canvas', () => {
    assert.deepEqual(fitInto(1774, 887), { w: 1536, h: 768, left: 0, top: 128 })
  })
  it('pillarboxes a square canvas and scales small ones up', () => {
    assert.deepEqual(fitInto(100, 100), { w: 1024, h: 1024, left: 256, top: 0 })
    assert.deepEqual(fitInto(768, 512), { w: 1536, h: 1024, left: 0, top: 0 })
  })
})

describe('manifest', () => {
  it('lists scenes in config order and options sorted by spot order then n', () => {
    assert.deepEqual(result.manifest.scenes.map((s) => s.id), ['cottage', 'manor-garden', 'estate-court'])
    assert.deepEqual(result.manifest.options.map((o) => o.id), [
      'cottage-path-1', 'cottage-path-2', 'cottage-path-3',
      'manor-garden-1', 'manor-garden-2',
      'estate-court-1', 'estate-court-2',
    ])
  })

  it('is written to the manifest path and matches the returned object', async () => {
    const onDisk = JSON.parse(await fs.readFile(path.join(tmp, 'a.json'), 'utf8'))
    assert.deepEqual(onDisk, result.manifest)
  })

  it('records spot, name and mode on every option', () => {
    assert.equal(option('cottage-path-2').spotId, 'cottage-path')
    assert.equal(option('cottage-path-2').name, 'One pixel')
    assert.equal(option('cottage-path-2').mode, 'layer')
    assert.equal(option('estate-court-1').mode, 'swap')
    assert.equal(option('estate-court-2').name, 'Blue court')
  })

  it('stores web paths under /exterior/<house>/<sceneId>/ that exist on disk', async () => {
    const o = option('manor-garden-2')
    for (const webPath of Object.values(o.files)) {
      assert.match(webPath, /^\/exterior\/manor\/manor-garden\//)
      await fs.access(webPathToFile(outA, webPath))
    }
  })
})

describe('scenes', () => {
  it('normalises every base to a 1536x1024 canvas and records the paths', async () => {
    for (const id of ['cottage', 'manor-garden', 'estate-court']) {
      const s = scene(id)
      assert.equal(s.base.w, CANVAS.w)
      assert.equal(s.base.h, CANVAS.h)
      for (const key of ['avif', 'webp']) {
        assert.deepEqual(await size(webPathToFile(outA, s.base[key])), { w: 1536, h: 1024 })
      }
    }
  })

  it('letterboxes the 1672x941 scene with transparent bars and keeps the picture opaque', async () => {
    const px = await rawPixels(webPathToFile(outA, scene('manor-garden').base.webp))
    assert.equal(alphaAt(px, 700, 0), 0)
    assert.equal(alphaAt(px, 700, 79), 0)
    assert.equal(alphaAt(px, 700, 80), 255)
    assert.equal(alphaAt(px, 700, 943), 255)
    assert.equal(alphaAt(px, 700, 944), 0)
    assert.equal(alphaAt(px, 700, 1023), 0)
  })

  it('scales a smaller 3:2 scene up to fill the canvas', async () => {
    const px = await rawPixels(webPathToFile(outA, scene('cottage').base.webp))
    assert.equal(alphaAt(px, 0, 0), 255)
    assert.equal(alphaAt(px, 1535, 1023), 255)
  })

  it('adds overview only where the config names one, and example only where Example.png exists', async () => {
    assert.ok(scene('cottage').overview)
    assert.equal(scene('manor-garden').overview, undefined)
    assert.equal(scene('cottage').example, undefined)
    assert.equal(scene('estate-court').example, undefined)
    assert.ok(scene('manor-garden').example)
    assert.match(scene('manor-garden').example.webp, /^\/exterior\/manor\/manor-garden\/example\.webp$/)
    assert.deepEqual(await size(webPathToFile(outA, scene('manor-garden').example.webp)), { w: 1536, h: 1024 })
    assert.deepEqual(await size(webPathToFile(outA, scene('cottage').overview.webp)), { w: 1536, h: 1024 })
  })
})

describe('layer options', () => {
  it('crops to the alpha bounding box (alpha above 8)', () => {
    assert.deepEqual(option('cottage-path-1').crop, { x: 100, y: 200, w: 300, h: 150 })
    assert.deepEqual(option('cottage-path-2').crop, { x: 700, y: 500, w: 1, h: 1 })
    assert.deepEqual(option('cottage-path-3').crop, { x: 0, y: 900, w: 200, h: 124 })
  })

  it('fits a 1672x941 canvas first, then measures the box', () => {
    assert.deepEqual(option('manor-garden-1').crop, { x: 0, y: 80, w: 1536, h: 864 })
  })

  it('scales a small canvas up before measuring (box is about 2x, within edge blur)', () => {
    const { x, y, w, h } = option('manor-garden-2').crop
    assert.ok(Math.abs(x - 100) <= 3, `x ${x}`)
    assert.ok(Math.abs(y - 120) <= 3, `y ${y}`)
    assert.ok(Math.abs(w - 200) <= 6, `w ${w}`)
    assert.ok(Math.abs(h - 160) <= 6, `h ${h}`)
  })

  it('writes all 5 files with the right sizes', async () => {
    for (const id of ['cottage-path-1', 'cottage-path-2', 'cottage-path-3', 'manor-garden-1', 'manor-garden-2']) {
      const o = option(id)
      assert.deepEqual(Object.keys(o.files).sort(), ['avif1024', 'avif1536', 'thumb', 'webp1024', 'webp1536'])
      const w1024 = Math.max(1, Math.round((o.crop.w * 1024) / 1536))
      const h1024 = Math.max(1, Math.round((o.crop.h * 1024) / 1536))
      for (const key of ['avif1536', 'webp1536']) {
        assert.deepEqual(await size(webPathToFile(outA, o.files[key])), { w: o.crop.w, h: o.crop.h }, `${id} ${key}`)
      }
      for (const key of ['avif1024', 'webp1024']) {
        assert.deepEqual(await size(webPathToFile(outA, o.files[key])), { w: w1024, h: h1024 }, `${id} ${key}`)
      }
      const thumb = await size(webPathToFile(outA, o.files.thumb))
      assert.equal(thumb.w, 256, `${id} thumb width`)
      assert.ok(Math.abs(thumb.h - (o.crop.h * 256) / o.crop.w) <= 1, `${id} thumb height ${thumb.h}`)
      assert.match(o.files.thumb, /\.webp$/)
    }
  })

  it('never shrinks a file below 1 px (a 1 px crop stays 1x1 at 1024)', async () => {
    const o = option('cottage-path-2')
    assert.deepEqual(await size(webPathToFile(outA, o.files.avif1024)), { w: 1, h: 1 })
    assert.deepEqual(await size(webPathToFile(outA, o.files.webp1024)), { w: 1, h: 1 })
  })

  it('warns about crops that touch the canvas edge', () => {
    assert.ok(result.warnings.some((w) => w.includes('cottage-path-3') && w.includes('left') && w.includes('bottom')))
    assert.ok(!result.warnings.some((w) => w.includes('cottage-path-1')))
  })
})

describe('swap options (Estate Court)', () => {
  it('are not cropped and keep the whole canvas, even with transparent margins', async () => {
    for (const id of ['estate-court-1', 'estate-court-2']) {
      const o = option(id)
      assert.equal(o.mode, 'swap')
      assert.deepEqual(o.crop, { x: 0, y: 0, w: 1536, h: 1024 })
      assert.deepEqual(await size(webPathToFile(outA, o.files.webp1536)), { w: 1536, h: 1024 })
      assert.deepEqual(await size(webPathToFile(outA, o.files.avif1536)), { w: 1536, h: 1024 })
      assert.deepEqual(await size(webPathToFile(outA, o.files.webp1024)), { w: 1024, h: 683 })
      assert.deepEqual(await size(webPathToFile(outA, o.files.thumb)), { w: 256, h: 171 })
    }
  })

  it('keep the transparent margins in place in the 1536 file', async () => {
    const v1 = await rawPixels(webPathToFile(outA, option('estate-court-1').files.webp1536))
    assert.equal(alphaAt(v1, 768, 5), 0) // top band
    assert.equal(alphaAt(v1, 768, 1018), 0) // bottom band
    assert.equal(alphaAt(v1, 768, 512), 255)
    const v2 = await rawPixels(webPathToFile(outA, option('estate-court-2').files.webp1536))
    assert.equal(alphaAt(v2, 20, 512), 0) // left border
    assert.equal(alphaAt(v2, 1520, 512), 0) // right border
    assert.equal(alphaAt(v2, 768, 20), 0) // top border
    assert.equal(alphaAt(v2, 768, 512), 255)
  })
})

describe('determinism and errors', () => {
  it('gives the identical manifest text for the same input', async () => {
    const outB = path.join(tmp, 'outB')
    await prepareAssets({ src, outDir: outB, manifestPath: path.join(tmp, 'b.json'), config })
    const a = await fs.readFile(path.join(tmp, 'a.json'), 'utf8')
    const b = await fs.readFile(path.join(tmp, 'b.json'), 'utf8')
    assert.equal(a, b)
    assert.ok(a.endsWith('\n'))
  })

  it('removes stale files from an earlier run', async () => {
    const stale = path.join(outA, 'exterior', 'stale.txt')
    await fs.writeFile(stale, 'old')
    await prepareAssets({ src, outDir: outA, manifestPath: path.join(tmp, 'a2.json'), config })
    await assert.rejects(fs.access(stale))
  })

  it('fails with a clear message when a source file is missing', async () => {
    const bad = structuredClone(config)
    bad.spots[2].options[0].file = 'Nope.png'
    await assert.rejects(
      prepareAssets({ src, outDir: path.join(tmp, 'outC'), manifestPath: path.join(tmp, 'c.json'), config: bad }),
      /Missing source file.*Nope\.png/,
    )
  })

  it('fails when an option is fully transparent', async () => {
    await writePng(path.join(src, 'Alpha/Empty.png'), 1536, 1024, [{ x: 5, y: 5, w: 1, h: 1, rgba: [1, 2, 3, 8] }])
    const bad = structuredClone(config)
    bad.spots[2].options[0].file = 'Empty.png'
    await assert.rejects(
      prepareAssets({ src, outDir: path.join(tmp, 'outD'), manifestPath: path.join(tmp, 'd.json'), config: bad }),
      /cottage-path-1.*fully transparent/,
    )
  })

  it('fails when a spot points at an unknown scene', async () => {
    const bad = structuredClone(config)
    bad.spots[2].scene = 'nowhere'
    await assert.rejects(
      prepareAssets({ src, outDir: path.join(tmp, 'outE'), manifestPath: path.join(tmp, 'e.json'), config: bad }),
      /unknown scene.*nowhere/,
    )
  })
})
