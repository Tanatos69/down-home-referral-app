import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Router } from 'express'

// Dev-only routes for the placement tool (src/dev/PlacementTool.jsx). They read
// and write shared/placements.json: where each option sits in its scene and
// where the chore, visitor, ornament and feeder markers go. Both answer 404
// when NODE_ENV is "production".
export const PLACEMENTS_FILE = fileURLToPath(new URL('../../shared/placements.json', import.meta.url))
const MANIFEST_FILE = fileURLToPath(new URL('../../shared/exterior.manifest.json', import.meta.url))

// Read per request, so a manifest rebuilt while the server runs is picked up.
function knownIds() {
  const manifest = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'))
  return {
    options: new Set(manifest.options.map((option) => option.id)),
    scenes: new Set(manifest.scenes.map((scene) => scene.id)),
  }
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasKeys = (value, keys) =>
  isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value)
const isNum = (value) => typeof value === 'number' && Number.isFinite(value)

const isPoint = (value) => hasKeys(value, ['x', 'y']) && isNum(value.x) && isNum(value.y)
const isPlacement = (value) => hasKeys(value, ['x', 'y', 'w']) && isNum(value.x) && isNum(value.y) && isNum(value.w) && value.w > 0
const isPointMap = (value) => isObject(value) && Object.values(value).every(isPoint)

const isSceneAnchors = (value) =>
  hasKeys(value, ['chores', 'visitors', 'ornaments', 'feeder']) &&
  isPointMap(value.chores) &&
  isPointMap(value.visitors) &&
  Array.isArray(value.ornaments) &&
  value.ornaments.every(isPoint) &&
  isPoint(value.feeder)

// Returns an error message, or null when the body is a valid placements file.
export function validatePlacements(body, ids = knownIds()) {
  if (!hasKeys(body, ['options', 'anchors'])) return 'Body must be { options, anchors }'
  if (!isObject(body.options) || !isObject(body.anchors)) return 'options and anchors must be objects'
  for (const [id, placement] of Object.entries(body.options)) {
    if (!ids.options.has(id)) return `Unknown option id "${id}"`
    if (!isPlacement(placement)) return `Option "${id}" must be { x, y, w } with finite numbers and w > 0`
  }
  for (const [id, anchors] of Object.entries(body.anchors)) {
    if (!ids.scenes.has(id)) return `Unknown scene id "${id}"`
    if (!isSceneAnchors(anchors)) {
      return `Anchors of "${id}" must be { chores, visitors, ornaments, feeder } made of { x, y } points with finite numbers`
    }
  }
  return null
}

// Same data with every object's keys in alphabetical order (arrays keep their
// order), so saving twice in a row never makes a noisy diff.
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]))
  }
  return value
}

export function devRouter({ placementsFile = PLACEMENTS_FILE } = {}) {
  const router = Router()

  router.use('/dev', (req, res, next) => {
    if (process.env.NODE_ENV === 'production') return res.status(404).json({ error: 'Not found' })
    next()
  })

  router.get('/dev/placements', (req, res) => {
    try {
      res.json(JSON.parse(readFileSync(placementsFile, 'utf8')))
    } catch (error) {
      if (error.code === 'ENOENT') return res.json({ options: {}, anchors: {} })
      throw error
    }
  })

  router.post('/dev/placements', (req, res) => {
    const error = validatePlacements(req.body)
    if (error) return res.status(400).json({ error })

    // Write beside the target and rename, so a crash never leaves half a file.
    const text = `${JSON.stringify(sortKeys(req.body), null, 2)}\n`
    const temp = `${placementsFile}.tmp`
    mkdirSync(dirname(placementsFile), { recursive: true })
    writeFileSync(temp, text)
    renameSync(temp, placementsFile)
    res.json({ ok: true })
  })

  return router
}
