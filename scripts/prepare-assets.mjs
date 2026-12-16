#!/usr/bin/env node
// Turns the design team's hand-painted PNGs into web-ready AVIF/WebP files plus
// shared/exterior.manifest.json, which the yard renderer, the placement tool and
// the economy server all read.
//
//   node scripts/prepare-assets.mjs [--src <dir>] [--out <publicDir>] [--manifest <file>]
//
// Every scene and option canvas is first fitted into 1536x1024 (contain,
// centred, transparent letterbox). Options are then cropped to their alpha
// bounding box (alpha > 8) and written at two scales plus a thumbnail. Estate
// Court options are whole-scene swaps and are not cropped. The output is
// deterministic: same input, same manifest.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { SCENES, SPOTS } from '../shared/game.config.js'

// The one frame every picture is fitted into. All manifest coordinates are in it.
export const CANVAS = { w: 1536, h: 1024 }
// Pixels with alpha above this count as content when measuring the crop.
export const ALPHA_THRESHOLD = 8
export const AVIF_QUALITY = 60
export const WEBP_QUALITY = 80
export const MEDIUM_WIDTH = 1024 // the "1024" files are the 1536 crop scaled by 1024/1536
export const THUMB_WIDTH = 256

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULTS = {
  src: path.resolve(ROOT, '../../03-asset-plan/DH Game Visual Assets'),
  out: path.join(ROOT, 'public'),
  manifest: path.join(ROOT, 'shared/exterior.manifest.json'),
}

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 }

// Largest size that fits the canvas with the source's aspect ratio, and where
// to put it so it is centred. Integer maths, so the result never depends on
// float rounding inside sharp.
export function fitInto(srcW, srcH, canvas = CANVAS) {
  let w
  let h
  if (srcW * canvas.h >= srcH * canvas.w) {
    w = canvas.w
    h = Math.round((srcH * canvas.w) / srcW)
  } else {
    h = canvas.h
    w = Math.round((srcW * canvas.h) / srcH)
  }
  w = Math.min(canvas.w, Math.max(1, w))
  h = Math.min(canvas.h, Math.max(1, h))
  return { w, h, left: Math.floor((canvas.w - w) / 2), top: Math.floor((canvas.h - h) / 2) }
}

// Read a PNG and return its pixels as raw RGBA on the 1536x1024 canvas.
async function loadCanvas(file) {
  const { width, height } = await sharp(file).metadata()
  const fit = fitInto(width, height)
  let img = sharp(file).ensureAlpha()
  if (fit.w !== width || fit.h !== height) img = img.resize(fit.w, fit.h, { fit: 'fill' })
  const needsBars = fit.w !== CANVAS.w || fit.h !== CANVAS.h
  if (needsBars) {
    // Flatten the resize first, then add bars, so the order never depends on sharp internals.
    img = sharp(await img.raw().toBuffer(), { raw: { width: fit.w, height: fit.h, channels: 4 } }).extend({
      left: fit.left,
      right: CANVAS.w - fit.w - fit.left,
      top: fit.top,
      bottom: CANVAS.h - fit.h - fit.top,
      background: TRANSPARENT,
    })
  }
  return img.raw().toBuffer()
}

// Bounding box of every pixel with alpha above the threshold, or null if none.
function alphaBox(data) {
  const { w, h } = CANVAS
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    const row = y * w * 4
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > ALPHA_THRESHOLD) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
}

const rawImage = (data, w, h) => sharp(data, { raw: { width: w, height: h, channels: 4 } })
const avif = (img, file) => img.avif({ quality: AVIF_QUALITY }).toFile(file)
const webp = (img, file) => img.webp({ quality: WEBP_QUALITY }).toFile(file)

async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

async function dirSize(dir) {
  let total = 0
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    total += entry.isDirectory() ? await dirSize(p) : (await fs.stat(p)).size
  }
  return total
}

// Check the config and that every source file is there, before anything is written.
async function validate(config, src) {
  const sceneIds = new Set()
  for (const scene of config.scenes) {
    if (sceneIds.has(scene.id)) throw new Error(`Duplicate scene id "${scene.id}"`)
    sceneIds.add(scene.id)
  }
  const needed = []
  for (const scene of config.scenes) {
    needed.push(scene.baseFile)
    if (scene.overviewFile) needed.push(scene.overviewFile)
  }
  const optionIds = new Set()
  for (const spot of config.spots) {
    if (!sceneIds.has(spot.scene)) throw new Error(`Spot ${spot.id} references unknown scene "${spot.scene}"`)
    for (const opt of spot.options) {
      const id = `${spot.id}-${opt.n}`
      if (optionIds.has(id)) throw new Error(`Duplicate option id "${id}"`)
      optionIds.add(id)
      needed.push(path.join(spot.sourceDir, opt.file))
    }
  }
  for (const rel of needed) {
    const abs = path.join(src, rel)
    if (!(await exists(abs))) throw new Error(`Missing source file: ${abs}`)
  }
}

/**
 * Build every output file and the manifest.
 *
 * @param {object} [options]
 * @param {string} [options.src] folder with the design team's art
 * @param {string} [options.outDir] public dir; files go to <outDir>/exterior/<house>/<sceneId>/
 * @param {string} [options.manifestPath] where to write the manifest JSON
 * @param {{scenes: object[], spots: object[]}} [options.config] defaults to SCENES and SPOTS
 * @param {(line: string) => void} [options.log]
 * @returns {Promise<{manifest: object, warnings: string[], bytes: number}>}
 */
export async function prepareAssets({
  src = DEFAULTS.src,
  outDir = DEFAULTS.out,
  manifestPath = DEFAULTS.manifest,
  config = { scenes: SCENES, spots: SPOTS },
  log = () => {},
} = {}) {
  await validate(config, src)

  const exteriorDir = path.join(outDir, 'exterior')
  await fs.rm(exteriorDir, { recursive: true, force: true })

  const warnings = []
  const scenes = []
  const options = []

  for (const scene of config.scenes) {
    const webDir = `/exterior/${scene.house}/${scene.id}`
    const dir = path.join(outDir, webDir)
    await fs.mkdir(dir, { recursive: true })
    const out = (name) => ({ web: `${webDir}/${name}`, file: path.join(dir, name) })

    log(`scene ${scene.id}`)
    const baseData = await loadCanvas(path.join(src, scene.baseFile))
    const base = { avif: out('base.avif'), webp: out('base.webp') }
    await Promise.all([
      avif(rawImage(baseData, CANVAS.w, CANVAS.h), base.avif.file),
      webp(rawImage(baseData, CANVAS.w, CANVAS.h), base.webp.file),
    ])
    const entry = {
      id: scene.id,
      house: scene.house,
      base: { avif: base.avif.web, webp: base.webp.web, w: CANVAS.w, h: CANVAS.h },
    }

    if (scene.overviewFile) {
      const data = await loadCanvas(path.join(src, scene.overviewFile))
      const overview = out('overview.webp')
      await webp(rawImage(data, CANVAS.w, CANVAS.h), overview.file)
      entry.overview = { webp: overview.web }
    }

    // Example.png sits in the scene's options folder (when the designers made one).
    const spots = config.spots.filter((s) => s.scene === scene.id)
    for (const spot of spots) {
      const examplePath = path.join(src, spot.sourceDir, 'Example.png')
      if (await exists(examplePath)) {
        const data = await loadCanvas(examplePath)
        const example = out('example.webp')
        await webp(rawImage(data, CANVAS.w, CANVAS.h), example.file)
        entry.example = { webp: example.web }
        break
      }
    }
    scenes.push(entry)

    // Options of this scene, sorted by spot order then option number.
    const sortedSpots = [...spots].sort((a, b) => a.order - b.order)
    for (const spot of sortedSpots) {
      const mode = spot.mode ?? 'layer'
      for (const opt of [...spot.options].sort((a, b) => a.n - b.n)) {
        const id = `${spot.id}-${opt.n}`
        const file = path.join(src, spot.sourceDir, opt.file)
        log(`option ${id}`)
        const data = await loadCanvas(file)

        let crop = { x: 0, y: 0, w: CANVAS.w, h: CANVAS.h }
        let pixels = data
        if (mode === 'layer') {
          crop = alphaBox(data)
          if (!crop) {
            throw new Error(`Option ${id} (${file}) is fully transparent (no pixel with alpha > ${ALPHA_THRESHOLD})`)
          }
          const touches = []
          if (crop.x === 0) touches.push('left')
          if (crop.y === 0) touches.push('top')
          if (crop.x + crop.w === CANVAS.w) touches.push('right')
          if (crop.y + crop.h === CANVAS.h) touches.push('bottom')
          if (touches.length > 0) warnings.push(`Option ${id}: crop touches the ${touches.join(', ')} edge of the canvas`)
          pixels = await rawImage(data, CANVAS.w, CANVAS.h)
            .extract({ left: crop.x, top: crop.y, width: crop.w, height: crop.h })
            .raw()
            .toBuffer()
        }

        const cropped = () => rawImage(pixels, crop.w, crop.h)
        const mediumW = Math.max(1, Math.round((crop.w * MEDIUM_WIDTH) / CANVAS.w))
        const mediumH = Math.max(1, Math.round((crop.h * MEDIUM_WIDTH) / CANVAS.w))
        const medium = () => cropped().resize(mediumW, mediumH, { fit: 'fill' })
        const files = {
          avif1024: out(`${id}-1024.avif`),
          avif1536: out(`${id}-1536.avif`),
          webp1024: out(`${id}-1024.webp`),
          webp1536: out(`${id}-1536.webp`),
          thumb: out(`${id}-thumb.webp`),
        }
        await Promise.all([
          avif(medium(), files.avif1024.file),
          avif(cropped(), files.avif1536.file),
          webp(medium(), files.webp1024.file),
          webp(cropped(), files.webp1536.file),
          webp(cropped().resize({ width: THUMB_WIDTH }), files.thumb.file),
        ])
        options.push({
          id,
          spotId: spot.id,
          name: opt.name,
          mode,
          crop: { x: crop.x, y: crop.y, w: crop.w, h: crop.h },
          files: Object.fromEntries(Object.entries(files).map(([key, f]) => [key, f.web])),
        })
      }
    }
  }

  const manifest = { scenes, options }
  await fs.mkdir(path.dirname(manifestPath), { recursive: true })
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return { manifest, warnings, bytes: await dirSize(exteriorDir) }
}

function parseArgs(argv) {
  const opts = {}
  const flags = { '--src': 'src', '--out': 'outDir', '--manifest': 'manifestPath' }
  for (let i = 0; i < argv.length; i += 2) {
    const key = flags[argv[i]]
    if (!key || argv[i + 1] === undefined) {
      throw new Error('Usage: node scripts/prepare-assets.mjs [--src <dir>] [--out <publicDir>] [--manifest <file>]')
    }
    opts[key] = path.resolve(argv[i + 1])
  }
  return opts
}

async function main() {
  const started = Date.now()
  const { manifest, warnings, bytes } = await prepareAssets({ ...parseArgs(process.argv.slice(2)), log: console.log })
  for (const w of warnings) console.warn(`warning: ${w}`)
  const mb = (bytes / 1024 / 1024).toFixed(1)
  console.log(
    `Done: ${manifest.scenes.length} scenes, ${manifest.options.length} options, ${mb} MB in ${((Date.now() - started) / 1000).toFixed(0)} s`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}
