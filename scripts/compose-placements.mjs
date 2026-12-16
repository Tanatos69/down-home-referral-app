#!/usr/bin/env node
// Composes each option onto its scene at its placement, so placements can be
// checked by eye without the placement tool. For every scene it writes one PNG
// per option (the composite, with the scene's Example.png beside it when there
// is one) plus a contact sheet with one tile per option.
//
//   node scripts/compose-placements.mjs [sceneId] --out <dir>
//        [--placements <file>] [--manifest <file>] [--public <dir>]
//        [--scale <n>] [--tile <px>] [--region x,y,w,h] [--grid] [--no-anchors] [--defaults]
//
//   --out          where the PNGs go (required)
//   --placements   default shared/placements.json; an option missing from it
//                  falls back to its crop box
//   --defaults     ignore the placements file: every option at its crop box
//   --scale        size of the per-option PNGs relative to 1536x1024 (default 0.75)
//   --tile         width of a contact-sheet tile in px (default 640)
//   --region       x,y,w,h in scene pixels: every image shows only that part (per-option PNGs
//                  zoomed by --scale, sheet tiles fitted to --tile)
//   --grid         draw a labelled 100 px grid in scene pixels (per-option PNGs)
//   --no-anchors   leave the chore/visitor/ornament/feeder markers out
//
// Rendering rule (the yard renderer uses the same): an option file is cropped
// to its alpha box; it is drawn at {x, y, w} in 1536x1024 scene pixels with
// height w * crop.h / crop.w. Swap options (Estate Court) replace the base.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { SPOTS } from '../shared/game.config.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULTS = {
  manifest: path.join(ROOT, 'shared/exterior.manifest.json'),
  placements: path.join(ROOT, 'shared/placements.json'),
  publicDir: path.join(ROOT, 'public'),
}
export const CANVAS = { w: 1536, h: 1024 }

const MARKER_COLORS = { chores: '#e8590c', visitors: '#1971c2', ornaments: '#9c36b5', feeder: '#2f9e44' }

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
const svg = (w, h, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`)

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback
    throw error
  }
}

// Where an option sits: its placement, or the crop box when none is saved.
export function placementOf(option, placements) {
  return placements?.options?.[option.id] ?? { x: option.crop.x, y: option.crop.y, w: option.crop.w }
}

// Draws `overlay` (a sharp image) onto `base` (a raw RGBA buffer on the
// canvas) at x, y with width w, clipping whatever falls outside the canvas.
async function drawLayer(baseBuf, overlayFile, crop, placement) {
  const w = Math.max(1, Math.round(placement.w))
  const h = Math.max(1, Math.round((placement.w * crop.h) / crop.w))
  const left = Math.round(placement.x)
  const top = Math.round(placement.y)
  const resized = await sharp(overlayFile).ensureAlpha().resize(w, h, { fit: 'fill' }).raw().toBuffer()
  // Visible part, in overlay pixels.
  const sx = Math.max(0, -left)
  const sy = Math.max(0, -top)
  const ex = Math.min(w, CANVAS.w - left)
  const ey = Math.min(h, CANVAS.h - top)
  if (ex <= sx || ey <= sy) return baseBuf
  const piece = await sharp(resized, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: sx, top: sy, width: ex - sx, height: ey - sy })
    .png()
    .toBuffer()
  return sharp(baseBuf, { raw: { width: CANVAS.w, height: CANVAS.h, channels: 4 } })
    .composite([{ input: piece, left: left + sx, top: top + sy }])
    .raw()
    .toBuffer()
}

function gridSvg() {
  let body = ''
  for (let x = 0; x <= CANVAS.w; x += 100) {
    body += `<line x1="${x}" y1="0" x2="${x}" y2="${CANVAS.h}" stroke="#ff00ff" stroke-opacity="0.55" stroke-width="1"/>`
    body += `<text x="${x + 3}" y="14" font-size="13" font-family="Helvetica, Arial, sans-serif" fill="#ff00ff" stroke="#fff" stroke-width="0.4">${x}</text>`
  }
  for (let y = 0; y <= CANVAS.h; y += 100) {
    body += `<line x1="0" y1="${y}" x2="${CANVAS.w}" y2="${y}" stroke="#ff00ff" stroke-opacity="0.55" stroke-width="1"/>`
    body += `<text x="3" y="${y - 3}" font-size="13" font-family="Helvetica, Arial, sans-serif" fill="#ff00ff" stroke="#fff" stroke-width="0.4">${y}</text>`
  }
  return svg(CANVAS.w, CANVAS.h, body)
}

function anchorsSvg(anchors) {
  const dot = (p, color, label) =>
    `<circle cx="${p.x}" cy="${p.y}" r="9" fill="${color}" stroke="#fff" stroke-width="2.5"/>` +
    `<text x="${p.x + 13}" y="${p.y + 5}" font-size="18" font-weight="bold" font-family="Helvetica, Arial, sans-serif" fill="${color}" stroke="#fff" stroke-width="3" paint-order="stroke">${esc(label)}</text>`
  let body = ''
  for (const [id, p] of Object.entries(anchors.chores ?? {})) body += dot(p, MARKER_COLORS.chores, id)
  for (const [id, p] of Object.entries(anchors.visitors ?? {})) body += dot(p, MARKER_COLORS.visitors, id)
  ;(anchors.ornaments ?? []).forEach((p, i) => (body += dot(p, MARKER_COLORS.ornaments, `orn${i + 1}`)))
  if (anchors.feeder) body += dot(anchors.feeder, MARKER_COLORS.feeder, 'feeder')
  return svg(CANVAS.w, CANVAS.h, body)
}

async function loadScene(scene, publicDir) {
  const file = (webPath) => path.join(publicDir, webPath)
  return sharp(file(scene.base.webp)).ensureAlpha().resize(CANVAS.w, CANVAS.h, { fit: 'fill' }).raw().toBuffer()
}

// The scene with the given options drawn over it, as a raw RGBA buffer.
export async function renderScene(scene, options, placements, publicDir) {
  let buf = await loadScene(scene, publicDir)
  for (const option of options) {
    if (option.mode === 'swap') {
      buf = await sharp(path.join(publicDir, option.files.webp1536))
        .ensureAlpha()
        .resize(CANVAS.w, CANVAS.h, { fit: 'fill' })
        .raw()
        .toBuffer()
    } else {
      buf = await drawLayer(buf, path.join(publicDir, option.files.webp1536), option.crop, placementOf(option, placements))
    }
  }
  return buf
}

const rawToSharp = (buf) => sharp(buf, { raw: { width: CANVAS.w, height: CANVAS.h, channels: 4 } })

async function withOverlays(buf, { grid, anchors }) {
  const layers = []
  if (grid) layers.push({ input: gridSvg() })
  if (anchors) layers.push({ input: anchorsSvg(anchors) })
  if (layers.length === 0) return buf
  return rawToSharp(buf).composite(layers).raw().toBuffer()
}

// A tile: the image (or just its `region` of scene pixels) scaled to `width`,
// with a caption bar on top.
async function captionTile(imgBuf, width, caption, region = { x: 0, y: 0, w: CANVAS.w, h: CANVAS.h }) {
  const height = Math.round((width * region.h) / region.w)
  const bar = 26
  const img = await rawToSharp(imgBuf)
    .extract({ left: region.x, top: region.y, width: region.w, height: region.h })
    .resize(width, height)
    .png()
    .toBuffer()
  const label = svg(
    width,
    bar,
    `<rect width="${width}" height="${bar}" fill="#222"/><text x="8" y="18" font-size="15" font-family="Helvetica, Arial, sans-serif" fill="#fff">${esc(caption)}</text>`,
  )
  return sharp({ create: { width, height: height + bar, channels: 4, background: '#222' } })
    .composite([
      { input: label, left: 0, top: 0 },
      { input: img, left: 0, top: bar },
    ])
    .png()
    .toBuffer()
}

async function sheet(tiles, tileWidth, cols) {
  const meta = await Promise.all(tiles.map((t) => sharp(t).metadata()))
  const tileH = Math.max(...meta.map((m) => m.height))
  const gap = 6
  const rows = Math.ceil(tiles.length / cols)
  const width = cols * tileWidth + (cols + 1) * gap
  const height = rows * tileH + (rows + 1) * gap
  return sharp({ create: { width, height, channels: 4, background: '#fff' } })
    .composite(
      tiles.map((input, i) => ({
        input,
        left: gap + (i % cols) * (tileWidth + gap),
        top: gap + Math.floor(i / cols) * (tileH + gap),
      })),
    )
    .png()
    .toBuffer()
}

async function referenceBuf(scene, publicDir) {
  const ref = scene.example ?? scene.overview
  if (!ref) return null
  const buf = await sharp(path.join(publicDir, ref.webp))
    .ensureAlpha()
    .resize(CANVAS.w, CANVAS.h, { fit: 'fill' })
    .raw()
    .toBuffer()
  return { buf, name: scene.example ? 'Example (designers)' : 'Overview' }
}

/**
 * Writes <out>/<optionId>.png for each option of the scene and
 * <out>/<sceneId>-sheet.png. Returns the file names written.
 */
export async function composeScene({ manifest, placements, sceneId, out, publicDir, scale = 0.75, tile = 640, grid = false, showAnchors = true, region }) {
  const scene = manifest.scenes.find((s) => s.id === sceneId)
  if (!scene) throw new Error(`Unknown scene "${sceneId}"`)
  const spotIds = new Set(SPOTS.filter((spot) => spot.scene === sceneId).map((spot) => spot.id))
  const options = manifest.options.filter((option) => spotIds.has(option.spotId))
  const anchors = showAnchors ? placements?.anchors?.[sceneId] : undefined
  const written = []
  const ref = await referenceBuf(scene, publicDir)

  await fs.mkdir(out, { recursive: true })
  const tiles = []
  const perOptionWidth = Math.round((region?.w ?? CANVAS.w) * scale)
  for (const option of options) {
    const composed = await renderScene(scene, [option], placements, publicDir)
    const marked = await withOverlays(composed, { grid, anchors })
    // Per-option PNG: composite, then the reference beside it when there is one.
    const left = await captionTile(marked, perOptionWidth, `${option.id}  ${JSON.stringify(placementOf(option, placements))}`, region)
    const parts = [left]
    if (ref) parts.push(await captionTile(ref.buf, perOptionWidth, ref.name, region))
    const file = path.join(out, `${option.id}.png`)
    await fs.writeFile(file, await sheet(parts, perOptionWidth, parts.length))
    written.push(file)
    tiles.push(await captionTile(composed, tile, option.id, region))
  }

  // A tile with the first option of each spot together, when the scene has several spots.
  if (spotIds.size > 1) {
    const firsts = [...spotIds].map((id) => options.find((o) => o.spotId === id))
    const composed = await withOverlays(await renderScene(scene, firsts, placements, publicDir), { grid: false, anchors })
    tiles.push(await captionTile(composed, tile, `together: ${firsts.map((o) => o.id).join(' + ')}`, region))
  }
  if (ref) tiles.push(await captionTile(ref.buf, tile, ref.name, region))
  tiles.push(await captionTile(await loadScene(scene, publicDir), tile, `${sceneId} base`, region))

  const cols = tiles.length <= 4 ? 2 : 3
  const sheetFile = path.join(out, `${sceneId}-sheet.png`)
  await fs.writeFile(sheetFile, await sheet(tiles, tile, cols))
  written.push(sheetFile)
  return written
}

function parseArgs(argv) {
  const args = { scale: 0.75, tile: 640, grid: false, anchors: true, defaults: false }
  const usage = 'Usage: node scripts/compose-placements.mjs [sceneId] --out <dir> [--placements <file>] [--manifest <file>] [--public <dir>] [--scale <n>] [--tile <px>] [--region x,y,w,h] [--grid] [--no-anchors] [--defaults]'
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = () => {
      if (argv[i + 1] === undefined) throw new Error(usage)
      return argv[++i]
    }
    if (a === '--out') args.out = path.resolve(value())
    else if (a === '--placements') args.placements = path.resolve(value())
    else if (a === '--manifest') args.manifest = path.resolve(value())
    else if (a === '--public') args.publicDir = path.resolve(value())
    else if (a === '--scale') args.scale = Number(value())
    else if (a === '--tile') args.tile = Number(value())
    else if (a === '--region') {
      const [x, y, w, h] = value().split(',').map(Number)
      if ([x, y, w, h].some((n) => !Number.isInteger(n)) || w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > CANVAS.w || y + h > CANVAS.h) throw new Error(usage)
      args.region = { x, y, w, h }
    } else if (a === '--grid') args.grid = true
    else if (a === '--no-anchors') args.anchors = false
    else if (a === '--defaults') args.defaults = true
    else if (a.startsWith('--')) throw new Error(usage)
    else args.sceneId = a
  }
  if (!args.out) throw new Error(usage)
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const manifest = await readJson(args.manifest ?? DEFAULTS.manifest)
  const placements = args.defaults ? { options: {}, anchors: {} } : await readJson(args.placements ?? DEFAULTS.placements, { options: {}, anchors: {} })
  const sceneIds = args.sceneId ? [args.sceneId] : manifest.scenes.map((s) => s.id)
  for (const sceneId of sceneIds) {
    const files = await composeScene({
      manifest,
      placements,
      sceneId,
      out: args.out,
      publicDir: args.publicDir ?? DEFAULTS.publicDir,
      scale: args.scale,
      tile: args.tile,
      grid: args.grid,
      showAnchors: args.anchors,
      region: args.region,
    })
    console.log(`${sceneId}: ${files.length} files`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
