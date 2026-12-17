// Test helpers shared by jobs.test.js and ai-routes.test.js: the files an AI job reads (the
// public/ pictures of the design and the scene, placements.json) and the folder it writes, all in a
// temp folder that the test removes. Not a test file: it lives outside server/test/ on purpose.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import sharp from 'sharp'

export const MANIFEST = JSON.parse(readFileSync(new URL('../../shared/exterior.manifest.json', import.meta.url), 'utf8'))

// The 1536-wide file of an option, as the asset script makes it: the crop-sized picture, here a
// green block with a clear margin of 10 pixels all round.
export async function writeOptionFile(publicDir, optionId) {
  const option = MANIFEST.options.find((candidate) => candidate.id === optionId)
  const { w, h } = option.crop
  const file = join(publicDir, option.files.webp1536)
  mkdirSync(dirname(file), { recursive: true })
  const block = { create: { width: w - 20, height: h - 20, channels: 4, background: { r: 60, g: 138, b: 74, alpha: 1 } } }
  await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp(block).png().toBuffer(), left: 10, top: 10 }])
    .webp({ lossless: true })
    .toFile(file)
}

export async function writeSceneBase(publicDir, sceneId) {
  const scene = MANIFEST.scenes.find((candidate) => candidate.id === sceneId)
  const file = join(publicDir, scene.base.webp)
  mkdirSync(dirname(file), { recursive: true })
  await sharp({ create: { width: 1536, height: 1024, channels: 3, background: { r: 200, g: 215, b: 190 } } })
    .webp({ lossless: true })
    .toFile(file)
}

// A temp folder with public/ (the Cottage scene and the given options), designs/ (empty, where jobs
// write) and, when `placements` is given, a placements.json. Removed when the test ends.
// Returns { root, publicDir, designsDir, placementsFile }.
export async function makeAiFiles(t, { placements, options = ['cottage-path-1', 'cottage-path-2'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dh-ai-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const publicDir = join(root, 'public')
  await writeSceneBase(publicDir, 'cottage')
  for (const id of options) await writeOptionFile(publicDir, id)
  const placementsFile = join(root, 'placements.json')
  if (placements) writeFileSync(placementsFile, JSON.stringify({ options: placements, anchors: {} }))
  return { root, publicDir, designsDir: join(root, 'designs'), placementsFile }
}
