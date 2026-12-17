// Tests for the member's AI designs outside the job runner (server/domain/aiDesigns.js and what
// getYard, equip and the static file route do with them). Designs are added directly; the job
// runner has its own tests (jobs.test.js).
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SPOTS } from '../../shared/game.config.js'
import { createApp } from '../app.js'
import { openDb } from '../db/index.js'
import { addAiDesign, hideAiDesign, isAiRef, publicIdFor, ulid } from '../domain/aiDesigns.js'
import { recordOrder } from '../domain/points.js'
import { getSpot } from '../domain/spots.js'
import { buyDesign, equip, getYard, pickFree } from '../domain/yard.js'

const SHA = 'a1'.repeat(32)
const FILES = { original: 'original.png', layer: 'layer.png', webp1024: '1024.webp', webp1536: '1536.webp', thumb: 'thumb.webp' }

// A member with the Cottage path unlocked and cottage-path-1 picked and on show.
function cottageWithPick() {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120) // 3 + 12 blooms = the 15 the path costs
  pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  return db
}

const make = (db, { sha256 = SHA, spotId = 'cottage-path', now } = {}) =>
  addAiDesign(db, { userId: 1, spot: getSpot(spotId), sha256, files: FILES, params: { chips: { colour: 'warm' } }, now })

const pathView = (db) => getYard(db, 1, 'cottage').scenes[0].spots.find((spot) => spot.spotId === 'cottage-path')
const eventsOf = (db) => db.prepare('select name, data from events where user_id = 1 order by id').all().map((e) => ({ name: e.name, data: JSON.parse(e.data) }))
// Only the design and AI events: the setup order also logs order and spot_unlock.
const names = (db) => eventsOf(db).map((e) => e.name).filter((name) => /^(design_|ai_)/.test(name))

// ---------- ids ----------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const decodeTime = (id) => [...id.slice(0, 10)].reduce((total, char) => total * 32 + CROCKFORD.indexOf(char), 0)

test('ulid is 26 Crockford base32 characters: 48 bits of time first, then 80 random bits', () => {
  const at = Date.UTC(2026, 11, 17, 9, 30, 15, 123)
  const id = ulid(at)
  assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.equal(decodeTime(id), at)
  assert.equal(decodeTime(ulid(0)), 0)
  assert.equal(decodeTime(ulid(2 ** 48 - 1)), 2 ** 48 - 1)
  assert.ok(ulid(at) < ulid(at + 1), 'a later time sorts later')
  assert.ok(ulid(at) < ulid(at + 100000))
  assert.equal(new Set(Array.from({ length: 2000 }, () => ulid(at))).size, 2000, 'the random part differs within a millisecond')
  assert.match(ulid(), /^[0-9A-HJKMNP-TV-Z]{26}$/) // the current time by default
})

test('publicIdFor builds DH-<HOUSE>-<SPOT>-<serial6> from the spot and the row id', () => {
  assert.equal(publicIdFor(getSpot('cottage-path'), 1), 'DH-COTTAGE-PATH-000001')
  assert.equal(publicIdFor(getSpot('cottage-flowers'), 42), 'DH-COTTAGE-FLOWERS-000042')
  assert.equal(publicIdFor(getSpot('farmhouse-beds'), 123456), 'DH-FARMHOUSE-BEDS-123456')
  assert.equal(publicIdFor(getSpot('estate-entrance'), 7), 'DH-ESTATE-ENTRANCE-000007')
  // Non-letters are dropped from the spot part, and the house prefix is taken off the id first.
  assert.equal(publicIdFor({ id: 'cottage-path-2', house: 'cottage' }, 9), 'DH-COTTAGE-PATH-000009')
  for (const spot of SPOTS.filter((candidate) => candidate.mode !== 'swap')) {
    assert.match(publicIdFor(spot, 5), /^DH-[A-Z]+-[A-Z]+-\d{6}$/, spot.id)
  }
})

test('isAiRef tells AI design refs from standard option ids', () => {
  assert.equal(isAiRef('ai:01J0000000000000000000000A'), true)
  assert.equal(isAiRef('cottage-path-1'), false)
  assert.equal(isAiRef(undefined), false)
  assert.equal(isAiRef(42), false)
})

// ---------- addAiDesign ----------

test('addAiDesign stores the design, gives it the next serial and makes the member own it (not equip it)', () => {
  const db = cottageWithPick()
  const first = make(db, { now: new Date(Date.UTC(2026, 11, 17, 12, 0, 0)) })
  const second = make(db, { sha256: 'b2'.repeat(32) })

  assert.equal(first.publicId, 'DH-COTTAGE-PATH-000001')
  assert.equal(second.publicId, 'DH-COTTAGE-PATH-000002')
  assert.equal(first.ref, `ai:${first.ulid}`)
  assert.equal(decodeTime(first.ulid), Date.UTC(2026, 11, 17, 12, 0, 0))

  const row = db.prepare('select * from ai_designs where id = ?').get(first.id)
  assert.equal(row.owner_id, 1)
  assert.equal(row.spot_id, 'cottage-path')
  assert.equal(row.sha256, SHA)
  assert.deepEqual(JSON.parse(row.files), FILES)
  assert.deepEqual(JSON.parse(row.params), { chips: { colour: 'warm' } })
  assert.equal(row.hidden, 0)

  const owned = db.prepare('select source from owned_designs where user_id = 1 and design_ref = ?').get(first.ref)
  assert.equal(owned.source, 'ai')
  assert.equal(db.prepare('select design_ref from equipped where user_id = 1 and spot_id = ?').get('cottage-path').design_ref, 'cottage-path-1')
})

// ---------- getYard ----------

test('getYard lists a spot\'s AI designs with their file URLs, beside the unchanged owned and equipped refs', () => {
  const db = cottageWithPick()
  assert.deepEqual(pathView(db).aiDesigns, [])
  const a = make(db)
  const b = make(db, { sha256: 'b2'.repeat(32) })

  const view = pathView(db)
  assert.deepEqual(view.owned, ['cottage-path-1', a.ref, b.ref]) // strings, as before
  assert.equal(view.equipped, 'cottage-path-1')
  assert.deepEqual(view.aiDesigns, [
    {
      ref: a.ref,
      publicId: 'DH-COTTAGE-PATH-000001',
      files: {
        webp1024: `/files/designs/${SHA}/1024.webp`,
        webp1536: `/files/designs/${SHA}/1536.webp`,
        thumb: `/files/designs/${SHA}/thumb.webp`,
      },
    },
    {
      ref: b.ref,
      publicId: 'DH-COTTAGE-PATH-000002',
      files: {
        webp1024: `/files/designs/${'b2'.repeat(32)}/1024.webp`,
        webp1536: `/files/designs/${'b2'.repeat(32)}/1536.webp`,
        thumb: `/files/designs/${'b2'.repeat(32)}/thumb.webp`,
      },
    },
  ])
  // The other spot has none; a house above the member shows an empty list too.
  assert.deepEqual(getYard(db, 1, 'cottage').scenes[0].spots[1].aiDesigns, [])
  for (const spot of getYard(db, 1, 'farmhouse').scenes.flatMap((scene) => scene.spots)) assert.deepEqual(spot.aiDesigns, [])
})

test('a design on show that is an AI design keeps its ref in equipped', () => {
  const db = cottageWithPick()
  const ai = make(db)
  equip(db, 1, 'cottage-path', ai.ref)
  assert.equal(pathView(db).equipped, ai.ref)
  assert.equal(pathView(db).aiDesigns.length, 1)
})

test('another member\'s designs never show up in the yard', () => {
  const db = cottageWithPick()
  db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  addAiDesign(db, { userId: 2, spot: getSpot('cottage-path'), sha256: SHA, files: FILES, params: {} })
  assert.deepEqual(pathView(db).aiDesigns, [])
  assert.deepEqual(pathView(db).owned, ['cottage-path-1'])
})

// ---------- equip ----------

test('equipping an AI design logs ai_keep after design_swap, and equipping what is on show logs nothing', () => {
  const db = cottageWithPick()
  const ai = make(db)
  equip(db, 1, 'cottage-path', ai.ref)

  assert.deepEqual(names(db), ['design_pick', 'design_swap', 'ai_keep'])
  const keep = eventsOf(db).find((event) => event.name === 'ai_keep')
  assert.deepEqual(keep.data, { spotId: 'cottage-path', designRef: ai.ref, firstTime: true })
  assert.equal(db.prepare('select ever_equipped from owned_designs where design_ref = ?').get(ai.ref).ever_equipped, 1)

  equip(db, 1, 'cottage-path', ai.ref) // already on show
  assert.deepEqual(names(db), ['design_pick', 'design_swap', 'ai_keep'])

  // Back and forth: each time the AI design is put on show it is logged, and the flag says it is not the first.
  equip(db, 1, 'cottage-path', 'cottage-path-1')
  equip(db, 1, 'cottage-path', ai.ref)
  assert.deepEqual(names(db).slice(3), ['design_swap', 'design_swap', 'ai_keep'])
  assert.equal(eventsOf(db).at(-1).data.firstTime, false)
})

test('equipping a standard design logs no ai_keep', () => {
  const db = cottageWithPick()
  db.exec('update users set blooms = 25')
  buyDesign(db, 1, 'cottage-path-2')
  equip(db, 1, 'cottage-path', 'cottage-path-2')
  assert.equal(names(db).includes('ai_keep'), false)
})

test('a hidden AI design cannot be equipped', () => {
  const db = cottageWithPick()
  const ai = make(db)
  hideAiDesign(db, ai.ref, { userId: 1 })
  assert.throws(
    () => equip(db, 1, 'cottage-path', ai.ref),
    (error) => error.status === 409 && error.code === 'DESIGN_HIDDEN',
  )
  assert.equal(names(db).includes('ai_keep'), false)
})

// ---------- hideAiDesign ----------

test('hiding a design drops it from owned and aiDesigns but keeps the row, and hiding twice is harmless', () => {
  const db = cottageWithPick()
  const a = make(db)
  const b = make(db, { sha256: 'b2'.repeat(32) })
  hideAiDesign(db, a.ref, { userId: 1 })

  assert.deepEqual(pathView(db).owned, ['cottage-path-1', b.ref])
  assert.deepEqual(pathView(db).aiDesigns.map((design) => design.ref), [b.ref])
  assert.equal(db.prepare('select hidden from ai_designs where id = ?').get(a.id).hidden, 1)
  assert.equal(db.prepare('select count(*) as n from ai_designs').get().n, 2)

  hideAiDesign(db, a.ref, { userId: 1 })
  assert.equal(names(db).filter((name) => name === 'ai_hide').length, 1)
  assert.deepEqual(eventsOf(db).find((e) => e.name === 'ai_hide').data, { spotId: 'cottage-path', designRef: a.ref, fellBackTo: null })
})

test('hiding the design on show puts the spot\'s most recent standard design back on show', () => {
  const db = cottageWithPick()
  db.exec('update users set blooms = 100')
  buyDesign(db, 1, 'cottage-path-2')
  buyDesign(db, 1, 'cottage-path-3')
  const ai = make(db)
  equip(db, 1, 'cottage-path', ai.ref)

  hideAiDesign(db, ai.ref, { userId: 1 })
  assert.equal(pathView(db).equipped, 'cottage-path-3') // the one bought last
  assert.equal(db.prepare('select ever_equipped from owned_designs where design_ref = ?').get('cottage-path-3').ever_equipped, 1)
  assert.equal(eventsOf(db).find((e) => e.name === 'ai_hide').data.fellBackTo, 'cottage-path-3')
})

test('hiding the design on show with no standard design left shows nothing', () => {
  const db = cottageWithPick()
  const ai = make(db)
  equip(db, 1, 'cottage-path', ai.ref)
  db.exec("delete from owned_designs where design_ref = 'cottage-path-1'") // setup: only the AI design remains

  hideAiDesign(db, ai.ref, { userId: 1 })
  assert.equal(pathView(db).equipped, null)
  assert.equal(pathView(db).canCreate, false)
})

test('hiding a design that is not on show leaves the equipped design alone', () => {
  const db = cottageWithPick()
  const ai = make(db)
  hideAiDesign(db, ai.ref, { userId: 1 })
  assert.equal(pathView(db).equipped, 'cottage-path-1')
})

test('hideAiDesign: 404 for an unknown design or another member\'s, and the admin form needs no member', () => {
  const db = cottageWithPick()
  const ai = make(db)
  const notFound = (error) => error.status === 404
  assert.throws(() => hideAiDesign(db, 'ai:NOSUCHDESIGN', { userId: 1 }), notFound)
  assert.throws(() => hideAiDesign(db, 'cottage-path-1', { userId: 1 }), notFound)
  assert.throws(() => hideAiDesign(db, ai.ref, { userId: 2 }), notFound)
  assert.equal(db.prepare('select hidden from ai_designs where id = ?').get(ai.id).hidden, 0)
  hideAiDesign(db, ai.ref) // moderation: no owner given
  assert.equal(db.prepare('select hidden from ai_designs where id = ?').get(ai.id).hidden, 1)
})

test('a hidden design that is still on show (set by hand) is not shown as equipped', () => {
  const db = cottageWithPick()
  const ai = make(db)
  equip(db, 1, 'cottage-path', ai.ref)
  db.prepare('update ai_designs set hidden = 1 where id = ?').run(ai.id) // bypasses hideAiDesign
  assert.equal(pathView(db).equipped, null)
  assert.deepEqual(pathView(db).aiDesigns, [])
})

// ---------- /files/designs ----------

test('GET /files/designs/<sha256>/<file> serves stored files read-only', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dh-files-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const designsDir = join(root, 'designs')
  mkdirSync(join(designsDir, SHA), { recursive: true })
  writeFileSync(join(designsDir, SHA, 'thumb.webp'), 'thumb-bytes')
  writeFileSync(join(root, 'secret.txt'), 'not a design')

  const server = createApp(openDb(':memory:'), { ai: { designsDir } }).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  const base = `http://localhost:${server.address().port}`

  const ok = await fetch(`${base}/files/designs/${SHA}/thumb.webp`)
  assert.equal(ok.status, 200)
  assert.equal(await ok.text(), 'thumb-bytes')
  assert.match(ok.headers.get('content-type'), /webp/)

  assert.equal((await fetch(`${base}/files/designs/${SHA}/missing.webp`)).status, 404)
  assert.equal((await fetch(`${base}/files/designs/${SHA}`)).status, 404) // no directory listing
  assert.equal((await fetch(`${base}/files/designs/${SHA}/thumb.webp`, { method: 'POST', body: 'x' })).status, 404)
  assert.equal((await fetch(`${base}/files/designs/${SHA}/thumb.webp`, { method: 'DELETE' })).status, 404)
  const sneaky = await fetch(`${base}/files/designs/..%2fsecret.txt`)
  assert.notEqual(sneaky.status, 200)
  assert.equal((await sneaky.text()).includes('not a design'), false)
})
