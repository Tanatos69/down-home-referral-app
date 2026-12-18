// Tests for the picture clean-up (server/ai/postprocess.js). Pure image work: no network, no
// database. The small pictures in ./fixtures come from scripts/make-test-fixtures.mjs; every other
// picture is made here with sharp. `finalize` writes into a temp folder that is removed at the end.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, test } from 'node:test'
import sharp from 'sharp'
import { POSTPROCESS } from '../../shared/ai.config.js'
import { mockGenerate } from '../ai/mock.js'
import {
  DESIGNS_DIR,
  PostprocessError,
  finalize,
  fitToBox,
  hasUsefulAlpha,
  keyMagenta,
  rejectIfBad,
} from '../ai/postprocess.js'

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}.png`, import.meta.url))
const TRANSPARENT = fixture('transparent-object')
const ON_MAGENTA = fixture('on-magenta')
const OPAQUE_WHITE = fixture('opaque-white')

const MAGENTA = [255, 0, 255]
const GREEN = [60, 138, 74]
const CLEAR = [0, 0, 0, 0]

// A picture from a function that says the [r, g, b, a] of each pixel.
async function draw(width, height, colourAt) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colourAt(x, y)
      data.set([r, g, b, a], (y * width + x) * 4)
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer()
}

// The pixels of a picture as { data, width, height }, always 4 bytes (r, g, b, a) a pixel.
async function read(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

const pixelAt = ({ data, width }, x, y) => Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4))

// The smallest rectangle holding every pixel with alpha above `min`: { x0, y0, x1, y1 } inclusive.
async function alphaBox(png, min = 0) {
  const { data, width, height } = await read(png)
  const box = { x0: width, y0: height, x1: -1, y1: -1 }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > min) {
        box.x0 = Math.min(box.x0, x)
        box.y0 = Math.min(box.y0, y)
        box.x1 = Math.max(box.x1, x)
        box.y1 = Math.max(box.y1, y)
      }
    }
  }
  return box
}

// A square picture of `total` pixels, the first `count` of which are `inside`, the rest `outside`.
const withShare = (count, total, inside, outside) => {
  const side = Math.sqrt(total)
  return draw(side, side, (x, y) => (y * side + x < count ? inside : outside))
}

describe('hasUsefulAlpha', () => {
  test('is true for a cut-out on a clear background', async () => {
    assert.equal(await hasUsefulAlpha(TRANSPARENT), true)
  })

  test('is false for a solid picture, with or without an alpha channel', async () => {
    assert.equal(await hasUsefulAlpha(OPAQUE_WHITE), false)
    assert.equal(await hasUsefulAlpha(ON_MAGENTA), false)
    const solidWithAlpha = await draw(20, 20, () => [...GREEN, 255])
    assert.equal(await hasUsefulAlpha(solidWithAlpha), false)
  })

  test('needs the configured share of fully clear pixels (5%): 5% is enough, just under is not', async () => {
    const total = 10000
    const clear = total * POSTPROCESS.usefulAlphaMinShare
    assert.equal(await hasUsefulAlpha(await withShare(clear, total, CLEAR, [...GREEN, 255])), true)
    assert.equal(await hasUsefulAlpha(await withShare(clear - 1, total, CLEAR, [...GREEN, 255])), false)
  })

  test('counts only exactly clear pixels: a faint haze of alpha 1 is not a cut-out', async () => {
    const haze = await draw(20, 20, () => [...GREEN, 1])
    assert.equal(await hasUsefulAlpha(haze), false)
  })

  test('works on greyscale pictures', async () => {
    const grey = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } }).greyscale().png().toBuffer()
    assert.equal(await hasUsefulAlpha(grey), false)
  })
})

describe('keyMagenta', () => {
  test('turns the magenta fixture into a cut-out: corner clear, centre opaque, same size', async () => {
    const keyed = await keyMagenta(ON_MAGENTA)
    const picture = await read(keyed)
    assert.equal(picture.width, 96)
    assert.equal(picture.height, 64)
    assert.equal(pixelAt(picture, 0, 0)[3], 0)
    assert.equal(pixelAt(picture, 95, 63)[3], 0)
    assert.equal(pixelAt(picture, 48, 26)[3], 255)
    assert.equal(await hasUsefulAlpha(keyed), true)
    await assert.doesNotReject(rejectIfBad(keyed))
  })

  test('keys out near-magenta (within the tolerance) but keeps colours outside it', async () => {
    const { tolerance } = POSTPROCESS.magenta
    const picture = await draw(30, 10, (x) => {
      if (x < 10) return [255 - tolerance, tolerance, 255 - tolerance] // just inside the tolerance
      if (x < 20) return [255 - tolerance - 20, 0, 255] // just outside
      return GREEN
    })
    const keyed = await read(await keyMagenta(picture))
    assert.equal(pixelAt(keyed, 2, 5)[3], 0)
    assert.equal(pixelAt(keyed, 14, 5)[3] > 0, true)
    assert.equal(pixelAt(keyed, 28, 5)[3], 255)
  })

  test('feathers the object edge by 1 pixel: the edge pixel is semi-clear, the next one in is solid', async () => {
    // 10 x 10 green square at (5, 5) on a 20 x 20 magenta sheet.
    const square = await draw(20, 20, (x, y) => (x >= 5 && x < 15 && y >= 5 && y < 15 ? GREEN : MAGENTA))
    const keyed = await read(await keyMagenta(square))
    const edgeAlpha = Math.round(255 * POSTPROCESS.magenta.featherAlpha)
    assert.equal(pixelAt(keyed, 4, 10)[3], 0) // background
    assert.equal(pixelAt(keyed, 5, 10)[3], edgeAlpha) // edge
    assert.equal(pixelAt(keyed, 14, 5)[3], edgeAlpha) // corner of the edge
    assert.equal(pixelAt(keyed, 6, 10)[3], 255) // one in
    assert.equal(pixelAt(keyed, 10, 10)[3], 255) // centre
  })

  test('removes the pink cast from edge pixels but leaves a lavender edge and the inside alone', async () => {
    const blend = [142, 80, 157] // half green, half magenta: the seam of an anti-aliased edge
    const lavender = [180, 150, 220]
    const picture = await draw(20, 20, (x, y) => {
      if (x < 5 || x >= 15 || y < 5 || y >= 15) return MAGENTA
      if (x === 5 && y === 10) return blend
      if (x === 14 && y === 10) return lavender
      return GREEN
    })
    const keyed = await read(await keyMagenta(picture))
    const [r, g, b] = pixelAt(keyed, 5, 10)
    assert.equal(r <= g && b <= g, true, `edge pixel still pink: ${[r, g, b]}`)
    assert.deepEqual(pixelAt(keyed, 14, 10).slice(0, 3), lavender)
    assert.deepEqual(pixelAt(keyed, 10, 10), [...GREEN, 255])
  })

  test('keeps clear pixels clear, and does nothing to a picture with no magenta', async () => {
    const withHole = await draw(10, 10, (x) => (x < 3 ? CLEAR : GREEN))
    const keyed = await read(await keyMagenta(withHole))
    assert.equal(pixelAt(keyed, 0, 0)[3], 0)
    assert.equal(pixelAt(keyed, 9, 9)[3], 255)
    const white = await read(await keyMagenta(OPAQUE_WHITE))
    assert.equal(pixelAt(white, 0, 0)[3], 255)
  })
})

describe('keyMagenta and the configured transparentMaxAlpha', () => {
  test('an edge pixel whose alpha is within transparentMaxAlpha counts as clear and is not feathered', async (t) => {
    const original = POSTPROCESS.transparentMaxAlpha
    t.after(() => {
      POSTPROCESS.transparentMaxAlpha = original
    })
    // Green square on magenta with one nearly clear pixel (alpha 6) at the square's edge.
    const picture = await draw(20, 20, (x, y) => {
      if (x === 5 && y === 10) return [...GREEN, 6]
      return x >= 5 && x < 15 && y >= 5 && y < 15 ? GREEN : MAGENTA
    })
    POSTPROCESS.transparentMaxAlpha = 0
    assert.equal(pixelAt(await read(await keyMagenta(picture)), 5, 10)[3], 3) // 6 x 0.5: feathered
    POSTPROCESS.transparentMaxAlpha = 10
    assert.equal(pixelAt(await read(await keyMagenta(picture)), 5, 10)[3], 6) // clear enough: left alone
  })
})

describe('rejectIfBad', () => {
  test('throws OPAQUE for an opaque white picture (a solid answer to a transparent request)', async () => {
    await assert.rejects(rejectIfBad(OPAQUE_WHITE), (error) => {
      assert.ok(error instanceof PostprocessError)
      assert.equal(error.code, 'OPAQUE')
      return true
    })
  })

  test('throws OPAQUE for the magenta picture if it was never keyed', async () => {
    await assert.rejects(rejectIfBad(ON_MAGENTA), { code: 'OPAQUE' })
  })

  test('throws BLANK for a picture with nothing in it, clear or faint', async () => {
    const clear = await draw(20, 20, () => CLEAR)
    const faint = await draw(20, 20, () => [...GREEN, POSTPROCESS.opaqueMinAlpha - 1])
    await assert.rejects(rejectIfBad(clear), { code: 'BLANK' })
    await assert.rejects(rejectIfBad(faint), { code: 'BLANK' })
  })

  test('needs 1% opaque pixels: 1% passes, just under is BLANK', async () => {
    const total = 10000
    const needed = total * POSTPROCESS.blankMaxOpaqueShare
    const solid = [...GREEN, POSTPROCESS.opaqueMinAlpha]
    assert.equal(await rejectIfBad(await withShare(needed, total, solid, CLEAR)), undefined)
    await assert.rejects(rejectIfBad(await withShare(needed - 1, total, solid, CLEAR)), { code: 'BLANK' })
  })

  test('passes a real cut-out and returns nothing', async () => {
    assert.equal(await rejectIfBad(TRANSPARENT), undefined)
  })
})

describe('fitToBox', () => {
  const { canvas } = POSTPROCESS
  const BOX = { x: 600, y: 300, w: 400, h: 500 }

  test('returns a full canvas-sized picture whose alpha box lies inside the crop box', async () => {
    const out = await fitToBox(TRANSPARENT, BOX, canvas)
    const meta = await sharp(out).metadata()
    assert.equal(meta.format, 'png')
    assert.equal(meta.width, 1536)
    assert.equal(meta.height, 1024)
    const inside = await alphaBox(out)
    assert.equal(inside.x0 >= BOX.x && inside.x1 < BOX.x + BOX.w, true, JSON.stringify(inside))
    assert.equal(inside.y0 >= BOX.y && inside.y1 < BOX.y + BOX.h, true, JSON.stringify(inside))
  })

  test('scales the trimmed object to fill the box, keeps its shape, centres it and sits it on the bottom edge', async () => {
    const source = await alphaBox(TRANSPARENT, POSTPROCESS.trimMinAlpha)
    const sourceRatio = (source.x1 - source.x0 + 1) / (source.y1 - source.y0 + 1)
    const inside = await alphaBox(await fitToBox(TRANSPARENT, BOX, canvas), POSTPROCESS.trimMinAlpha)
    const width = inside.x1 - inside.x0 + 1
    const height = inside.y1 - inside.y0 + 1
    assert.ok(Math.abs(width / height - sourceRatio) < 0.03, `ratio ${width / height} vs ${sourceRatio}`)
    // The box is taller than the object at full width, so it is the width that limits it.
    assert.ok(Math.abs(width - BOX.w) <= 2 || Math.abs(height - BOX.h) <= 2, `${width} x ${height} fills neither side`)
    assert.ok(Math.abs((inside.x0 + inside.x1) / 2 - (BOX.x + BOX.w / 2)) <= 1.5, 'not centred')
    assert.ok(Math.abs(inside.y1 - (BOX.y + BOX.h - 1)) <= 1, `bottom at ${inside.y1}, box bottom ${BOX.y + BOX.h - 1}`)
  })

  test('scales down a big object and up a small one, never past the box', async () => {
    const roomy = { x: 100, y: 100, w: 1000, h: 800 }
    const big = await draw(1536, 1024, (x, y) => (x >= 100 && x < 1400 && y >= 50 && y < 1000 ? GREEN : CLEAR))
    const small = await draw(1536, 1024, (x, y) => (x >= 700 && x < 720 && y >= 500 && y < 540 ? GREEN : CLEAR))
    for (const picture of [big, small]) {
      const inside = await alphaBox(await fitToBox(picture, roomy, canvas))
      assert.equal(inside.x0 >= roomy.x && inside.x1 < roomy.x + roomy.w, true, JSON.stringify(inside))
      assert.equal(inside.y0 >= roomy.y && inside.y1 < roomy.y + roomy.h, true, JSON.stringify(inside))
      assert.equal(inside.y1, roomy.y + roomy.h - 1)
    }
    // The 20 x 40 object grows until its height meets the box: 400 x 800.
    const grown = await alphaBox(await fitToBox(small, roomy, canvas))
    assert.equal(grown.y1 - grown.y0 + 1, roomy.h)
  })

  test('ignores where the object was in the picture and the empty space around it', async () => {
    const left = await draw(300, 200, (x, y) => (x >= 10 && x < 70 && y >= 10 && y < 90 ? GREEN : CLEAR))
    const right = await draw(500, 400, (x, y) => (x >= 400 && x < 460 && y >= 300 && y < 380 ? GREEN : CLEAR))
    const a = await alphaBox(await fitToBox(left, BOX, canvas))
    const b = await alphaBox(await fitToBox(right, BOX, canvas))
    assert.deepEqual(a, b)
  })

  test('drops stray faint pixels away from the object when trimming', async () => {
    const speck = await draw(300, 200, (x, y) => {
      if (x >= 100 && x < 160 && y >= 60 && y < 140) return GREEN
      return x === 5 && y === 5 ? [...GREEN, 1] : CLEAR
    })
    const clean = await draw(300, 200, (x, y) => (x >= 100 && x < 160 && y >= 60 && y < 140 ? GREEN : CLEAR))
    assert.deepEqual(await alphaBox(await fitToBox(speck, BOX, canvas)), await alphaBox(await fitToBox(clean, BOX, canvas)))
  })

  test('throws OPAQUE for a picture with no useful transparency instead of placing a solid box', async () => {
    await assert.rejects(fitToBox(OPAQUE_WHITE, BOX, canvas), (error) => {
      assert.ok(error instanceof PostprocessError)
      assert.equal(error.code, 'OPAQUE')
      return true
    })
    await assert.rejects(fitToBox(ON_MAGENTA, BOX, canvas), { code: 'OPAQUE' }) // a magenta sheet never keyed
    const solidWithAlpha = await draw(20, 20, () => [...GREEN, 255])
    await assert.rejects(fitToBox(solidWithAlpha, BOX, canvas), { code: 'OPAQUE' })
  })

  test('rejects a blank picture and a box that is not on the canvas', async () => {
    const clear = await draw(20, 20, () => CLEAR)
    await assert.rejects(fitToBox(clear, BOX, canvas), { code: 'BLANK' })
    await assert.rejects(fitToBox(TRANSPARENT, { x: 1400, y: 300, w: 400, h: 500 }, canvas), RangeError)
    await assert.rejects(fitToBox(TRANSPARENT, { x: 100, y: 100, w: 0, h: 50 }, canvas), RangeError)
  })
})

describe('finalize', () => {
  const root = mkdtempSync(join(tmpdir(), 'dh-finalize-'))
  after(() => rmSync(root, { recursive: true, force: true }))

  // What the job runner passes in: the generator's answer (`raw`, before keying and fitting) and
  // the fitted full-canvas layer. The raw bytes differ per call so each test gets its own folder.
  const BOX = { x: 500, y: 200, w: 500, h: 600 }
  const rawPicture = (seed = 1) => sharp(TRANSPARENT).modulate({ hue: seed * 20 }).png().toBuffer()
  const layerOf = (raw, box = BOX) => fitToBox(raw, box, POSTPROCESS.canvas)

  test('names the folder by the sha256 of the raw answer and keeps raw, layer, resized copies and a thumbnail', async () => {
    const dir = join(root, 'first')
    const raw = await rawPicture(1)
    const layer = await layerOf(raw)
    const { sha256, files } = await finalize({ raw, layer }, { dir })

    assert.equal(sha256, createHash('sha256').update(raw).digest('hex'))
    assert.notEqual(sha256, createHash('sha256').update(layer).digest('hex'))
    assert.deepEqual(files, {
      original: 'original.png',
      layer: 'layer.png',
      webp1024: '1024.webp',
      webp1536: '1536.webp',
      thumb: 'thumb.webp',
    })
    assert.deepEqual(readFileSync(join(dir, sha256, files.original)), raw)
    assert.deepEqual(readFileSync(join(dir, sha256, files.layer)), layer)

    for (const [key, width] of [['webp1024', 1024], ['webp1536', 1536]]) {
      const meta = await sharp(join(dir, sha256, files[key])).metadata()
      assert.equal(meta.format, 'webp', key)
      assert.equal(meta.width, width, key)
      assert.equal(meta.height, Math.round((width * 1024) / 1536), key)
      assert.equal(meta.hasAlpha, true, key)
    }
    // Clear stays clear in the copies.
    const copy = await read(join(dir, sha256, files.webp1024))
    assert.equal(pixelAt(copy, 0, 0)[3], 0)
  })

  test('the thumbnail is the trimmed object, not the whole canvas', async () => {
    const dir = join(root, 'thumb')
    const raw = await rawPicture(2)
    const layer = await layerOf(raw, { x: 300, y: 100, w: 300, h: 700 }) // a tall, narrow box
    const { sha256, files } = await finalize({ raw, layer }, { dir })

    const object = await alphaBox(layer, POSTPROCESS.trimMinAlpha)
    const objectRatio = (object.x1 - object.x0 + 1) / (object.y1 - object.y0 + 1)
    const thumb = await sharp(join(dir, sha256, files.thumb)).metadata()
    assert.equal(thumb.format, 'webp')
    assert.equal(thumb.hasAlpha, true)
    assert.ok(Math.max(thumb.width, thumb.height) <= POSTPROCESS.webp.thumbWidth, `${thumb.width} x ${thumb.height}`)
    assert.ok(Math.abs(thumb.width / thumb.height - objectRatio) < 0.05, `thumb ratio ${thumb.width / thumb.height}, object ${objectRatio}`)
    assert.ok(thumb.width / thumb.height < 1.2, 'not the 3:2 canvas')
    // The object fills the thumbnail: its edges are not empty margins.
    const inside = await alphaBox(join(dir, sha256, files.thumb), POSTPROCESS.trimMinAlpha)
    assert.ok(inside.x1 - inside.x0 + 1 >= thumb.width - 4, 'object does not fill the width')
    assert.ok(inside.y1 - inside.y0 + 1 >= thumb.height - 4, 'object does not fill the height')
  })

  test('is a no-op for the same answer: same result, the original is not rewritten, a missing copy is restored', async () => {
    const dir = join(root, 'again')
    const raw = await rawPicture(3)
    const layer = await layerOf(raw)
    const first = await finalize({ raw, layer }, { dir })
    const original = join(dir, first.sha256, first.files.original)
    const before = statSync(original)
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
    unlinkSync(join(dir, first.sha256, first.files.thumb))

    const second = await finalize({ raw, layer }, { dir })
    assert.deepEqual(second, first)
    const after = statSync(original)
    assert.equal(after.mtimeMs, before.mtimeMs)
    assert.equal(after.ino, before.ino)
    assert.equal(existsSync(join(dir, first.sha256, first.files.thumb)), true)
  })

  test('never overwrites an original that is already there, even with different bytes', async () => {
    const dir = join(root, 'keep')
    const raw = await rawPicture(4)
    const layer = await layerOf(raw)
    const sha256 = createHash('sha256').update(raw).digest('hex')
    mkdirSync(join(dir, sha256), { recursive: true })
    const planted = Buffer.from('these bytes were here first')
    writeFileSync(join(dir, sha256, 'original.png'), planted)

    await finalize({ raw, layer }, { dir })
    assert.deepEqual(readFileSync(join(dir, sha256, 'original.png')), planted)
    assert.equal(existsSync(join(dir, sha256, 'layer.png')), true) // the rest is still written
  })

  test('different answers get different folders', async () => {
    const dir = join(root, 'two')
    const rawA = await rawPicture(5)
    const rawB = await rawPicture(6)
    const a = await finalize({ raw: rawA, layer: await layerOf(rawA) }, { dir })
    const b = await finalize({ raw: rawB, layer: await layerOf(rawB, { x: 100, y: 100, w: 300, h: 300 }) }, { dir })
    assert.notEqual(a.sha256, b.sha256)
    assert.equal(existsSync(join(dir, b.sha256, 'original.png')), true)
  })

  test('stores under server/storage/designs by default, wherever the process runs from', () => {
    assert.equal(DESIGNS_DIR, resolve(import.meta.dirname, '../storage/designs'))
  })
})

describe('the whole clean-up, as the job runner will chain it', () => {
  const { canvas } = POSTPROCESS
  const BOX = { x: 500, y: 300, w: 450, h: 500 }

  test('a clear answer goes straight through', async () => {
    assert.equal(await hasUsefulAlpha(TRANSPARENT), true)
    await rejectIfBad(TRANSPARENT)
    const fitted = await fitToBox(TRANSPARENT, BOX, canvas)
    assert.equal((await sharp(fitted).metadata()).width, canvas.w)
  })

  test('a solid answer is caught, and the magenta backup is keyed into a layer fit for the yard', async () => {
    assert.equal(await hasUsefulAlpha(OPAQUE_WHITE), false)
    assert.equal(await hasUsefulAlpha(ON_MAGENTA), false)
    const keyed = await keyMagenta(ON_MAGENTA)
    assert.equal(await hasUsefulAlpha(keyed), true)
    await rejectIfBad(keyed)
    const fitted = await fitToBox(keyed, BOX, canvas)
    const inside = await alphaBox(fitted)
    assert.equal(inside.x0 >= BOX.x && inside.x1 < BOX.x + BOX.w, true)
    assert.equal(inside.y0 >= BOX.y && inside.y1 < BOX.y + BOX.h, true)
    // The bottom-left corner of the box is empty: the magenta sheet must not leave an opaque box in the yard.
    assert.equal(pixelAt(await read(fitted), BOX.x + 3, BOX.y + BOX.h - 3)[3], 0)
  })

  test('a magenta request that comes back solid white is rejected as OPAQUE, not placed', async () => {
    const keyed = await keyMagenta(OPAQUE_WHITE)
    assert.equal(await hasUsefulAlpha(keyed), false)
    await assert.rejects(rejectIfBad(keyed), { code: 'OPAQUE' })
  })

  test('the mock backs the same flow: a transparent request is a cut-out, an opaque one is caught', async () => {
    const cutOut = await mockGenerate({ images: [TRANSPARENT], background: 'transparent' }, { delayMs: 0 })
    assert.equal(await hasUsefulAlpha(cutOut.png), true)
    await rejectIfBad(cutOut.png)
    const solid = await mockGenerate({ images: [TRANSPARENT], background: 'opaque' }, { delayMs: 0 })
    assert.equal(await hasUsefulAlpha(solid.png), false)
    await assert.rejects(rejectIfBad(solid.png), { code: 'OPAQUE' })
  })
})

describe('finalize with a design store', () => {
  // A store that keeps files in a Map, as the Blob store would, and records the content types.
  function memoryStore() {
    const files = new Map()
    return {
      files,
      exists: async (path) => files.has(path),
      write: async (path, bytes, contentType) => {
        if (!files.has(path)) files.set(path, { bytes, contentType })
      },
      read: async (path) => files.get(path).bytes,
    }
  }

  test('writes the five files named in POSTPROCESS.files through the store, with their content types', async () => {
    const store = memoryStore()
    const raw = await sharp(TRANSPARENT).modulate({ hue: 200 }).png().toBuffer()
    const layer = await fitToBox(raw, { x: 500, y: 200, w: 500, h: 600 }, POSTPROCESS.canvas)
    const { sha256, files } = await finalize({ raw, layer }, { store })

    assert.deepEqual([...store.files.keys()].sort(), Object.values(POSTPROCESS.files).map((name) => `${sha256}/${name}`).sort())
    assert.equal(store.files.get(`${sha256}/${files.original}`).contentType, 'image/png')
    assert.equal(store.files.get(`${sha256}/${files.layer}`).contentType, 'image/png')
    assert.equal(store.files.get(`${sha256}/${files.thumb}`).contentType, 'image/webp')
    assert.deepEqual(store.files.get(`${sha256}/${files.original}`).bytes, raw)
  })

  test('a second finalize of the same answer writes nothing new', async () => {
    const store = memoryStore()
    let writes = 0
    const counting = { ...store, write: async (...args) => (writes++, store.write(...args)) }
    const raw = await sharp(TRANSPARENT).modulate({ hue: 100 }).png().toBuffer()
    const layer = await fitToBox(raw, { x: 500, y: 200, w: 500, h: 600 }, POSTPROCESS.canvas)
    await finalize({ raw, layer }, { store: counting })
    assert.equal(writes, 5)
    await finalize({ raw, layer }, { store: counting })
    assert.equal(writes, 5)
  })
})
