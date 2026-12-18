// The two reference pictures sent with every AI job, and the box the result must fit in.
//   images[0]  the design being restyled, as a full 1536 x 1024 transparent PNG:
//              a standard design is its public 1536 WebP drawn onto a clear canvas at its placement;
//              an AI design is its stored layer.png
//   images[1]  the scene's base picture as a PNG
//   box        { x, y, w, h } in scene pixels where the new design goes: a standard design's placement
//              (h from the crop's proportions), or the box stored with an AI design
// shared/placements.json is read here, at job time, so an edit made with the placement tool applies to
// the next job (it is not imported).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { POSTPROCESS } from '../../shared/ai.config.js'
import { isAiRef, ulidOf } from '../domain/aiDesigns.js'
import { getOption, getSpot } from '../domain/spots.js'
import { JobError } from './errors.js'
import { DESIGNS_DIR, diskStore } from './designStore.js'

export const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url))
export const MANIFEST_FILE = fileURLToPath(new URL('../../shared/exterior.manifest.json', import.meta.url))
// The same file the dev placement tool saves to (server/routes/dev.js).
export const PLACEMENTS_FILE = fileURLToPath(new URL('../../shared/placements.json', import.meta.url))

const badReference = (message) => new JobError('BAD_REFERENCE', message)
const isNum = (value) => typeof value === 'number' && Number.isFinite(value)

// The saved placements, or an empty set when the file is missing or unreadable (the crops are used).
async function readPlacements(file) {
  try {
    const placements = JSON.parse(await readFile(file, 'utf8'))
    return placements?.options ?? {}
  } catch {
    return {}
  }
}

// The part of a rectangle ({ x, y, w, h }, fractions allowed) that lies on the canvas.
function clipToCanvas({ x, y, w, h }, canvas) {
  const left = Math.max(0, x)
  const top = Math.max(0, y)
  return { x: left, y: top, w: Math.min(canvas.w, x + w) - left, h: Math.min(canvas.h, y + h) - top }
}

// Draws the WebP file at `rect` on a clear canvas. Whatever lies off the canvas is cut away.
async function placeOnCanvas(file, rect, canvas) {
  const width = Math.max(1, Math.round(rect.w))
  const height = Math.max(1, Math.round(rect.h))
  const left = Math.round(rect.x)
  const top = Math.round(rect.y)
  const cutLeft = Math.max(0, -left)
  const cutTop = Math.max(0, -top)
  const keepWidth = Math.min(width, canvas.w - left) - cutLeft
  const keepHeight = Math.min(height, canvas.h - top) - cutTop
  if (keepWidth <= 0 || keepHeight <= 0) throw badReference('The design is not on the scene')

  let piece = sharp(file).resize(width, height, { fit: 'fill' }).ensureAlpha()
  if (cutLeft > 0 || cutTop > 0 || keepWidth < width || keepHeight < height) {
    piece = sharp(await piece.png().toBuffer()).extract({ left: cutLeft, top: cutTop, width: keepWidth, height: keepHeight })
  }
  return sharp({ create: { width: canvas.w, height: canvas.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await piece.png().toBuffer(), left: left + cutLeft, top: top + cutTop }])
    .png()
    .toBuffer()
}

async function standardDesign(baseRef, { manifest, publicDir, placementsFile }, canvas) {
  const found = getOption(baseRef)
  const option = manifest.options.find((candidate) => candidate.id === found.id)
  if (!option) throw badReference('The design is not in the picture list')
  const { crop } = option
  const saved = (await readPlacements(placementsFile))[option.id]
  const placed = saved && isNum(saved.x) && isNum(saved.y) && isNum(saved.w) && saved.w > 0 ? saved : { x: crop.x, y: crop.y, w: crop.w }
  const rect = { x: placed.x, y: placed.y, w: placed.w, h: (placed.w * crop.h) / crop.w }
  const box = clipToCanvas(rect, canvas)
  if (box.w <= 0 || box.h <= 0) throw badReference('The design is not on the scene')
  return { design: await placeOnCanvas(join(publicDir, option.files.webp1536), rect, canvas), box }
}

async function aiDesign(db, userId, baseRef, store) {
  const row = await db.prepare('select sha256, files, params from ai_designs where ulid = ? and owner_id = ?').get(ulidOf(baseRef), userId)
  if (!row) throw badReference('The design is not in the gallery')
  const files = JSON.parse(row.files)
  const { box } = JSON.parse(row.params)
  if (!box || !isNum(box.x) || !isNum(box.y) || !isNum(box.w) || !isNum(box.h)) throw badReference('The design has no box')
  return { design: await store.read(`${row.sha256}/${files.layer}`), box }
}

// Loads the references for a job: { images: [design, scene], box }. Anything that cannot be loaded
// (a missing file, an unknown design) is a JobError BAD_REFERENCE.
export async function loadReferences(
  db,
  { userId, spotId, baseRef },
  { publicDir = PUBLIC_DIR, designsDir, store = diskStore(designsDir ?? DESIGNS_DIR), placementsFile = PLACEMENTS_FILE, manifestFile = MANIFEST_FILE } = {},
) {
  const canvas = POSTPROCESS.canvas
  try {
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    const scene = manifest.scenes.find((candidate) => candidate.id === getSpot(spotId).scene)
    if (!scene) throw badReference('The scene is not in the picture list')
    const sceneImage = await sharp(join(publicDir, scene.base.webp)).resize(canvas.w, canvas.h, { fit: 'fill' }).png().toBuffer()
    const { design, box } = isAiRef(baseRef)
      ? await aiDesign(db, userId, baseRef, store)
      : await standardDesign(baseRef, { manifest, publicDir, placementsFile }, canvas)
    return { images: [design, sceneImage], box }
  } catch (error) {
    if (error instanceof JobError) throw error
    throw badReference('The pictures of this design could not be loaded')
  }
}
