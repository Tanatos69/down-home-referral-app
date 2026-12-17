// Clean-up for a generated picture before it goes in the yard. Pure image functions (sharp), no
// network and no database. The job runner (jobs.js) chains them:
//   transparent attempt -> if !hasUsefulAlpha: magenta attempt + keyMagenta -> rejectIfBad
//   -> fitToBox -> finalize ({ raw, layer }).
// Every threshold and size is in POSTPROCESS (shared/ai.config.js), which explains each one.
//
// Words used below: alpha is 0 (clear) to 255 (solid). A "fully transparent" pixel has alpha
// <= POSTPROCESS.transparentMaxAlpha (0) and an "opaque" pixel has alpha >= POSTPROCESS.opaqueMinAlpha (250).
import { createHash } from 'node:crypto'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { POSTPROCESS } from '../../shared/ai.config.js'

// Where finalize keeps the pictures: server/storage/designs, wherever the process was started.
export const DESIGNS_DIR = resolve(import.meta.dirname, '../storage/designs')

// What rejectIfBad and fitToBox throw. `code` is BLANK (nothing in the picture) or OPAQUE (a solid
// picture with no clear background, not even after the magenta backup).
export class PostprocessError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PostprocessError'
    this.code = code
  }
}

// The picture as 8-bit r, g, b, a bytes, whatever it was stored as (greyscale, no alpha, 16-bit).
async function readRgba(png) {
  const { data, info } = await sharp(png).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

// The share (0 to 1) of pixels whose alpha passes `test`.
function alphaShare(data, test) {
  let count = 0
  for (let i = 3; i < data.length; i += 4) if (test(data[i])) count++
  return count / (data.length / 4)
}

const isClear = (alpha) => alpha <= POSTPROCESS.transparentMaxAlpha
const isSolid = (alpha) => alpha >= POSTPROCESS.opaqueMinAlpha
const hasCutOut = (data) => alphaShare(data, isClear) >= POSTPROCESS.usefulAlphaMinShare

// True when enough of the picture is fully transparent to be a real cut-out (5% by default).
// False for a solid picture: Seedream sometimes ignores "transparent background".
export async function hasUsefulAlpha(png) {
  return hasCutOut((await readRgba(png)).data)
}

// The backup for a solid answer: asked again on a flat #FF00FF background, the magenta is turned
// into transparency. A pixel is magenta when each channel is within `tolerance` of it. The
// object's edge (the pixels touching the keyed area, `featherPx` deep) is made semi-clear, and
// edge pixels with a pink cast get it greyed out, so there is no hard seam or pink halo.
// Returns a PNG the same size. Pixels that were already clear stay clear.
export async function keyMagenta(png) {
  const { data, width, height } = await readRgba(png)
  const { r, g, b, tolerance, featherPx, featherAlpha, despillExcess } = POSTPROCESS.magenta

  const keyed = new Uint8Array(width * height)
  for (let pixel = 0; pixel < keyed.length; pixel++) {
    const i = pixel * 4
    if (Math.abs(data[i] - r) <= tolerance && Math.abs(data[i + 1] - g) <= tolerance && Math.abs(data[i + 2] - b) <= tolerance) {
      keyed[pixel] = 1
    }
  }

  // True when a keyed pixel lies within `featherPx` of (x, y).
  const touchesKeyed = (x, y) => {
    for (let dy = -featherPx; dy <= featherPx; dy++) {
      for (let dx = -featherPx; dx <= featherPx; dx++) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && keyed[ny * width + nx]) return true
      }
    }
    return false
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x
      const i = pixel * 4
      if (keyed[pixel]) {
        data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0
      } else if (data[i + 3] > POSTPROCESS.transparentMaxAlpha && touchesKeyed(x, y)) {
        data[i + 3] = Math.round(data[i + 3] * featherAlpha)
        if (Math.min(data[i], data[i + 2]) - data[i + 1] > despillExcess) {
          data[i] = Math.min(data[i], data[i + 1])
          data[i + 2] = Math.min(data[i + 2], data[i + 1])
        }
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer()
}

// Throws a PostprocessError, and returns nothing when the picture is fit to use:
//   BLANK   less than 1% of the pixels are opaque (nothing was drawn)
//   OPAQUE  the picture has no useful transparency (not even after keyMagenta), so it would land
//           in the yard as a solid box
export async function rejectIfBad(png) {
  const { data } = await readRgba(png)
  if (alphaShare(data, isSolid) < POSTPROCESS.blankMaxOpaqueShare) {
    throw new PostprocessError('BLANK', 'The picture has almost nothing in it')
  }
  if (!hasCutOut(data)) {
    throw new PostprocessError('OPAQUE', 'The picture has no transparent background')
  }
}

// The whole-pixel rectangle inside `box` ({ x, y, w, h } in canvas pixels, which may be fractions),
// as { left, top, width, height }. Throws a RangeError if there is none or it leaves the canvas.
function boxInCanvas(box, canvas) {
  const left = Math.ceil(box?.x)
  const top = Math.ceil(box?.y)
  const right = Math.floor(box?.x + box?.w)
  const bottom = Math.floor(box?.y + box?.h)
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    throw new RangeError('fitToBox: the box must have a width and a height')
  }
  if (left < 0 || top < 0 || right > canvas.w || bottom > canvas.h) {
    throw new RangeError('fitToBox: the box must lie inside the canvas')
  }
  return { left, top, width: right - left, height: bottom - top }
}

// The smallest rectangle holding every pixel with alpha above `trimMinAlpha`, or null.
function objectBounds({ data, width, height }) {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > POSTPROCESS.trimMinAlpha) {
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  }
  return right < 0 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 }
}

// Puts the object on a clear canvas, inside `box` ({ x, y, w, h } in canvas pixels; the on-screen
// box of the design it replaces). The object is trimmed to its alpha bounding box, scaled (up or
// down) to the largest size that fits the box with its shape kept, centred sideways and sat on the
// box's bottom edge. Returns a PNG exactly the size of `canvas` ({ w, h }). Throws OPAQUE if the
// picture has no useful transparency (a solid picture would land as a box), BLANK if there is no
// object, and a RangeError if the box is empty or off the canvas.
export async function fitToBox(png, box, canvas = POSTPROCESS.canvas) {
  const target = boxInCanvas(box, canvas)
  const rgba = await readRgba(png)
  if (!hasCutOut(rgba.data)) throw new PostprocessError('OPAQUE', 'The picture has no transparent background')
  const bounds = objectBounds(rgba)
  if (!bounds) throw new PostprocessError('BLANK', 'The picture has no object to place')

  const scale = Math.min(target.width / bounds.width, target.height / bounds.height)
  const width = Math.max(1, Math.min(target.width, Math.round(bounds.width * scale)))
  const height = Math.max(1, Math.min(target.height, Math.round(bounds.height * scale)))
  const object = await sharp(png).extract(bounds).resize(width, height, { fit: 'fill' }).png().toBuffer()

  return sharp({ create: { width: canvas.w, height: canvas.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([
      {
        input: object,
        left: target.left + Math.floor((target.width - width) / 2),
        top: target.top + target.height - height,
      },
    ])
    .png()
    .toBuffer()
}

const exists = (path) => access(path).then(() => true, () => false)

// Writes `bytes` to `path` unless a file is already there. Never overwrites.
async function writeOnce(path, makeBytes) {
  if (await exists(path)) return
  try {
    await writeFile(path, await makeBytes(), { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}

// Stores a finished design under `<dir>/<sha256>/`, where sha256 is the hash of `raw`: what the
// generator sent back, before keying and fitting. The folder holds the pictures named in
// POSTPROCESS.files:
//   original.png  the raw answer, exactly as it came (never rewritten)
//   layer.png     `layer`: the fitted full-canvas picture that goes over the scene
//   1024.webp, 1536.webp  the layer, smaller
//   thumb.webp    the trimmed object alone (not the whole canvas), for lists
// Calling it again with the same answer reuses the folder: nothing already there is rewritten,
// and any file that went missing is made again.
// Returns { sha256, files } where files holds the file names relative to the folder, so the
// caller can build `/files/designs/<sha256>/<name>`. `dir` is where designs are kept (a temp
// folder in tests); it defaults to DESIGNS_DIR.
export async function finalize({ raw, layer }, { dir = DESIGNS_DIR } = {}) {
  const sha256 = createHash('sha256').update(raw).digest('hex')
  const folder = join(dir, sha256)
  await mkdir(folder, { recursive: true })

  const { files, webp } = POSTPROCESS
  const toWebp = (picture) => picture.webp({ quality: webp.quality, alphaQuality: webp.alphaQuality }).toBuffer()
  await writeOnce(join(folder, files.original), () => raw)
  await writeOnce(join(folder, files.layer), () => layer)
  for (const [key, width] of Object.entries(webp.widths)) {
    await writeOnce(join(folder, files[key]), () => toWebp(sharp(layer).resize({ width, withoutEnlargement: true })))
  }
  await writeOnce(join(folder, files.thumb), async () => {
    const bounds = objectBounds(await readRgba(layer))
    const object = bounds ? sharp(layer).extract(bounds) : sharp(layer)
    return toWebp(object.resize({ width: webp.thumbWidth, height: webp.thumbWidth, fit: 'inside', withoutEnlargement: true }))
  })
  return { sha256, files: { ...files } }
}
