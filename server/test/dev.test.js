// Tests for the dev-only placements routes (server/routes/dev.js).
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../app.js'
import { openDb } from '../db/index.js'

// Starts the app with an injected placements file in a temp dir, so the real
// shared/placements.json is never touched. Returns the base URL and the file path.
async function start(t) {
  const dir = mkdtempSync(join(tmpdir(), 'referral-placements-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const placementsFile = join(dir, 'placements.json')
  const server = createApp(await openDb(':memory:'), { placementsFile }).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return { base: `http://localhost:${server.address().port}`, placementsFile }
}

const post = (base, body) =>
  fetch(`${base}/api/dev/placements`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const valid = () => ({
  options: {
    'cottage-path-1': { x: 650, y: 734, w: 238 },
    'cottage-flowers-2': { x: 59, y: 561, w: 1409 },
  },
  anchors: {
    cottage: {
      chores: { leaves: { x: 100, y: 800 }, weeds: { x: 300, y: 820 } },
      visitors: { robin: { x: 400, y: 500 } },
      ornaments: [{ x: 200, y: 700 }, { x: 900, y: 700 }],
      feeder: { x: 1200, y: 600 },
    },
  },
})

test('GET /api/dev/placements returns an empty skeleton when no file exists yet', async (t) => {
  const { base } = await start(t)
  const res = await fetch(`${base}/api/dev/placements`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { options: {}, anchors: {} })
})

test('GET /api/dev/placements returns the file', async (t) => {
  const { base, placementsFile } = await start(t)
  writeFileSync(placementsFile, JSON.stringify(valid()))
  const res = await fetch(`${base}/api/dev/placements`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), valid())
})

test('POST writes the file pretty-printed with sorted keys, and GET reads it back', async (t) => {
  const { base, placementsFile } = await start(t)
  const body = {
    // Deliberately out of order.
    options: { 'cottage-path-1': { w: 238, y: 734, x: 650 }, 'cottage-flowers-2': { x: 59, y: 561, w: 1409 } },
    anchors: { cottage: { feeder: { y: 600, x: 1200 }, ornaments: [{ y: 1, x: 2 }], visitors: {}, chores: {} } },
  }
  const res = await post(base, body)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })

  const text = readFileSync(placementsFile, 'utf8')
  assert.ok(text.endsWith('\n'), 'file ends with a newline')
  assert.ok(text.includes('\n  "options": {'), 'pretty-printed with 2 spaces')
  assert.ok(text.indexOf('"anchors"') < text.indexOf('"options"'), 'top-level keys sorted')
  assert.ok(text.indexOf('"cottage-flowers-2"') < text.indexOf('"cottage-path-1"'), 'option ids sorted')
  assert.ok(text.includes('"cottage-path-1": {\n      "w": 238,\n      "x": 650,\n      "y": 734\n    }'), 'point keys sorted')
  assert.deepEqual(JSON.parse(text), {
    options: {
      'cottage-flowers-2': { w: 1409, x: 59, y: 561 },
      'cottage-path-1': { w: 238, x: 650, y: 734 },
    },
    anchors: { cottage: { chores: {}, feeder: { x: 1200, y: 600 }, ornaments: [{ x: 2, y: 1 }], visitors: {} } },
  })

  const back = await (await fetch(`${base}/api/dev/placements`)).json()
  assert.deepEqual(back, JSON.parse(text))
})

test('POST keeps the order of the ornaments list', async (t) => {
  const { base, placementsFile } = await start(t)
  const body = valid()
  body.anchors.cottage.ornaments = [{ x: 900, y: 1 }, { x: 100, y: 2 }]
  assert.equal((await post(base, body)).status, 200)
  assert.deepEqual(JSON.parse(readFileSync(placementsFile, 'utf8')).anchors.cottage.ornaments, [
    { x: 900, y: 1 },
    { x: 100, y: 2 },
  ])
})

test('POST accepts a body with only options, or only anchors', async (t) => {
  const { base } = await start(t)
  assert.equal((await post(base, { options: valid().options, anchors: {} })).status, 200)
  assert.equal((await post(base, { options: {}, anchors: valid().anchors })).status, 200)
})

// Each case is a body that must be rejected with 400 and must not touch the file.
const bad = {
  'a body that is not an object': () => [1, 2, 3],
  'missing options': () => ({ anchors: {} }),
  'missing anchors': () => ({ options: {} }),
  'an unknown top-level key': () => ({ ...valid(), extra: {} }),
  'an unknown option id': () => ({ options: { 'cottage-path-9': { x: 1, y: 1, w: 1 } }, anchors: {} }),
  'a scene id used as an option id': () => ({ options: { cottage: { x: 1, y: 1, w: 1 } }, anchors: {} }),
  'an unknown scene id in anchors': () => ({
    options: {},
    anchors: { attic: { chores: {}, visitors: {}, ornaments: [], feeder: { x: 1, y: 1 } } },
  }),
  'an option id used as a scene id in anchors': () => ({
    options: {},
    anchors: { 'cottage-path-1': { chores: {}, visitors: {}, ornaments: [], feeder: { x: 1, y: 1 } } },
  }),
  'x as a string': () => ({ options: { 'cottage-path-1': { x: '1', y: 1, w: 1 } }, anchors: {} }),
  'y missing': () => ({ options: { 'cottage-path-1': { x: 1, w: 1 } }, anchors: {} }),
  'w = 0': () => ({ options: { 'cottage-path-1': { x: 1, y: 1, w: 0 } }, anchors: {} }),
  'w negative': () => ({ options: { 'cottage-path-1': { x: 1, y: 1, w: -5 } }, anchors: {} }),
  'an extra key on a placement': () => ({ options: { 'cottage-path-1': { x: 1, y: 1, w: 1, h: 2 } }, anchors: {} }),
  'an array as a placement': () => ({ options: { 'cottage-path-1': [1, 1, 1] }, anchors: {} }),
  'null as a placement': () => ({ options: { 'cottage-path-1': null }, anchors: {} }),
  'feeder missing': () => ({ options: {}, anchors: { cottage: { chores: {}, visitors: {}, ornaments: [] } } }),
  'a chore point with a string': () => ({
    options: {},
    anchors: { cottage: { chores: { leaves: { x: 'a', y: 1 } }, visitors: {}, ornaments: [], feeder: { x: 1, y: 1 } } },
  }),
  'ornaments not an array': () => ({
    options: {},
    anchors: { cottage: { chores: {}, visitors: {}, ornaments: { x: 1, y: 1 }, feeder: { x: 1, y: 1 } } },
  }),
  'an ornament that is not a point': () => ({
    options: {},
    anchors: { cottage: { chores: {}, visitors: {}, ornaments: [{ x: 1 }], feeder: { x: 1, y: 1 } } },
  }),
}

for (const [name, make] of Object.entries(bad)) {
  test(`POST rejects ${name} with 400 and writes nothing`, async (t) => {
    const { base, placementsFile } = await start(t)
    const res = await post(base, make())
    assert.equal(res.status, 400)
    assert.equal(typeof (await res.json()).error, 'string')
    assert.equal(existsSync(placementsFile), false)
  })
}

test('POST rejects numbers that are not finite (null, since JSON cannot carry NaN)', async (t) => {
  const { base, placementsFile } = await start(t)
  const res = await fetch(`${base}/api/dev/placements`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"options":{"cottage-path-1":{"x":null,"y":1,"w":1}},"anchors":{}}',
  })
  assert.equal(res.status, 400)
  assert.equal(existsSync(placementsFile), false)
})

test('a rejected POST leaves the previous file as it was', async (t) => {
  const { base, placementsFile } = await start(t)
  assert.equal((await post(base, valid())).status, 200)
  const before = readFileSync(placementsFile, 'utf8')
  assert.equal((await post(base, { options: { nope: { x: 1, y: 1, w: 1 } }, anchors: {} })).status, 400)
  assert.equal(readFileSync(placementsFile, 'utf8'), before)
})

test('both routes answer 404 in production', async (t) => {
  const { base, placementsFile } = await start(t)
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  })

  assert.equal((await fetch(`${base}/api/dev/placements`)).status, 404)
  assert.equal((await post(base, valid())).status, 404)
  assert.equal(existsSync(placementsFile), false)
})
