// Tests for the AI job runner: creating a job (hold, limits, idempotency, free retry), running it
// (the pipeline, refunds, the timeout), recovering stale jobs and the in-process queue
// (server/ai/{jobs,queue,generator}.js). The generator is always the mock or a stub: no test makes a
// network call or spends credits. Pictures are made here with sharp, in a temp folder that is removed.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import { AI_RULES, POSTPROCESS } from '../../shared/ai.config.js'
import { aiMode, defaultGenerator, getMockMode, setMockMode } from '../ai/generator.js'
import { createJob, readJob, recoverStaleJobs, runJob } from '../ai/jobs.js'
import { mockGenerate } from '../ai/mock.js'
import { createJobQueue } from '../ai/queue.js'
import { hasUsefulAlpha } from '../ai/postprocess.js'
import { makeAiFiles } from '../test-support/ai-files.js'
import { equip, getYard, pickFree } from '../domain/yard.js'
import { skipDay } from '../domain/clock.js'
import { recordOrder } from '../domain/points.js'
import { openDb, resetSeedUser } from '../db/index.js'

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}.png`, import.meta.url))
const OPAQUE_WHITE = fixture('opaque-white')
const ON_MAGENTA = fixture('on-magenta')

const CHIPS = { colour: 'warm' }
const PRICE = AI_RULES.pricePoints
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function withEnv(t, vars) {
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

// ---------- a world to run jobs in ----------

// A member with the Cottage path unlocked and cottage-path-1 on show (590 points), a temp folder with
// the files a job reads (public/ pictures, placements.json) and writes (designs/), and the helpers
// to create and run jobs against it. `placements` is written to placements.json when given.
async function world(t, filesOptions) {
  const { root, publicDir, placementsFile, designsDir } = await makeAiFiles(t, filesOptions)

  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120) // 3 + 12 blooms unlock the path; 350 + 240 = 590 points
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')

  const paths = { designsDir, publicDir, placementsFile }
  let keys = 0
  return {
    db,
    root,
    ...paths,
    mock: (request) => mockGenerate(request, { mode: 'success', delayMs: 0 }),
    create: (body = {}, options = {}) =>
      createJob(db, 1, { spotId: 'cottage-path', chips: CHIPS, idempotencyKey: `key-${++keys}`, ...body }, options),
    run: (jobId, options = {}) =>
      runJob(db, jobId, { generator: (request) => mockGenerate(request, { mode: 'success', delayMs: 0 }), ...paths, ...options }),
  }
}

const points = async (db) => (await db.prepare('select point_balance from users where id = 1').get()).point_balance
const available = async (db) => {
  const { held } = await db.prepare("select coalesce(sum(amount), 0) as held from points_ledger where user_id = 1 and hold_state = 'active'").get()
  return (await points(db)) - held
}
const activeHolds = async (db) => (await db.prepare("select count(*) as n from points_ledger where hold_state = 'active'").get()).n
const jobRow = (db, id) => db.prepare('select * from ai_jobs where id = ?').get(id)
const events = async (db) =>
  (await db.prepare('select name, data from events where user_id = 1 order by id').all()).map((e) => ({ name: e.name, data: JSON.parse(e.data) }))
const eventNames = async (db) => (await events(db)).map((e) => e.name).filter((name) => name.startsWith('ai_'))
const designRows = (db) => db.prepare('select * from ai_designs order by id').all()
const code = (expected, status) => (error) => {
  assert.equal(error.code, expected, `${error.code}: ${error.message}`)
  if (status) assert.equal(error.status, status)
  return true
}

// A picture of `width` x `height` with a block of the given colour, for stub generators.
const solid = (width, height, background) => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer()
const CLEAR = solid(64, 64, { r: 0, g: 0, b: 0, alpha: 0 })

// The bounding box of the pixels with alpha above `min`.
async function alphaBox(png, min = 0) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const box = { x0: info.width, y0: info.height, x1: -1, y1: -1 }
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] > min) {
        box.x0 = Math.min(box.x0, x)
        box.y0 = Math.min(box.y0, y)
        box.x1 = Math.max(box.x1, x)
        box.y1 = Math.max(box.y1, y)
      }
    }
  }
  return box
}

// ---------- createJob ----------

test('a paid job holds the price, queues, and stamps the member\'s game day and the design it will restyle', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId, status, created } = await w.create({}, { now: new Date('2026-12-17T15:00:00Z') })

  assert.equal(status, 'queued')
  assert.equal(created, true)
  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'queued')
  assert.equal(job.spot_id, 'cottage-path')
  assert.deepEqual(JSON.parse(job.chips), CHIPS)
  assert.equal(job.game_day, '2026-12-17')
  assert.equal(job.base_ref, 'cottage-path-1')
  assert.equal(job.retry_of, null)
  assert.equal(job.refunded, 0)

  const hold = await w.db.prepare('select * from points_ledger where id = ?').get(job.hold_id)
  assert.equal(hold.kind, 'ai_hold')
  assert.equal(hold.amount, PRICE)
  assert.equal(hold.hold_state, 'active')
  assert.equal(hold.ref, jobId)
  assert.equal(await points(w.db), before, 'the balance moves only when the job succeeds')
  assert.equal(await available(w.db), before - PRICE)
  assert.deepEqual(await eventNames(w.db), ['ai_job_start'])
})

test('the game day follows the member\'s day offset', async (t) => {
  const w = await world(t)
  await skipDay(w.db, 1)
  await skipDay(w.db, 1)
  const now = new Date('2026-12-17T15:00:00Z')
  assert.equal((await jobRow(w.db, (await w.create({}, { now })).jobId)).game_day, '2026-12-19')
})

test('the same Idempotency-Key twice gives the same job and holds the points once', async (t) => {
  const w = await world(t)
  const first = await w.create({ idempotencyKey: 'tap-1' })
  const second = await w.create({ idempotencyKey: 'tap-1' })

  assert.equal(second.jobId, first.jobId)
  assert.equal(first.created, true)
  assert.equal(second.created, false)
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 1)
  assert.equal((await w.db.prepare("select count(*) as n from points_ledger where kind = 'ai_hold'").get()).n, 1)
  assert.equal(await activeHolds(w.db), 1)
  assert.equal(await available(w.db), 590 - PRICE)
  assert.equal((await eventNames(w.db)).filter((name) => name === 'ai_job_start').length, 1)

  // Still the same job after it has finished, even though a new paid job would now be refused or different.
  await w.run(first.jobId)
  const later = await w.create({ idempotencyKey: 'tap-1', chips: { colour: 'cool' } })
  assert.equal(later.jobId, first.jobId)
  assert.equal(later.status, 'ready')
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 1)
  // A different key is a different job.
  assert.notEqual((await w.create({ idempotencyKey: 'tap-2' })).jobId, first.jobId)
})

test('a replay while the job is active answers the job, not JOB_ACTIVE', async (t) => {
  const w = await world(t)
  const first = await w.create({ idempotencyKey: 'tap-1' })
  assert.equal((await w.create({ idempotencyKey: 'tap-1' })).jobId, first.jobId)
  await assert.rejects(() => w.create({ idempotencyKey: 'tap-2' }), code('JOB_ACTIVE', 409))
})

test('NOT_ALLOWED: the Estate Court, a spot with no design on show, a locked spot', async (t) => {
  const w = await world(t)
  const notAllowed = code('NOT_ALLOWED', 403)
  await assert.rejects(() => w.create({ spotId: 'estate-court' }), notAllowed)
  // The flower beds are unlocked but empty after a bit more blooms.
  await w.db.exec('update users set blooms = 20')
  await recordOrder(w.db, 1, 10) // an order auto-unlocks what the blooms can pay for
  await assert.rejects(() => w.create({ spotId: 'cottage-flowers' }), notAllowed)
  await assert.rejects(() => w.create({ spotId: 'farmhouse-seating' }), notAllowed) // locked
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 0)
  assert.equal(await activeHolds(w.db), 0)
})

test('NOT_ALLOWED when a return dropped the member below the spot\'s house', async (t) => {
  const w = await world(t)
  await w.db.exec('update users set blooms = 45')
  await recordOrder(w.db, 1, 10) // the blooms now pay for the flower beds and the Farmhouse seating
  await pickFree(w.db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  await assert.doesNotReject(() => w.create({ spotId: 'farmhouse-seating' }))
  await w.db.exec("update ai_jobs set status = 'failed'")
  await w.db.exec('update users set total_earned = 100') // setup: back down to the Cottage
  await assert.rejects(() => w.create({ spotId: 'farmhouse-seating' }), code('NOT_ALLOWED', 403))
})

test('an unknown spot is a 404 and bad chips are refused before any points are held', async (t) => {
  const w = await world(t)
  await assert.rejects(() => w.create({ spotId: 'no-such-spot' }), (e) => e.status === 404)
  await assert.rejects(() => w.create({ spotId: 42 }), (e) => e.status === 400)
  await assert.rejects(() => w.create({ chips: {} }), code('BAD_CHIP', 400))
  await assert.rejects(() => w.create({ chips: undefined }), code('BAD_CHIP', 400))
  await assert.rejects(() => w.create({ chips: { colour: 'neon' } }), code('BAD_CHIP', 400))
  await assert.rejects(() => w.create({ chips: { extra: 'roses' } }), code('BAD_CHIP', 400)) // a flower on a path
  await assert.rejects(() => w.create({ chips: 'warm' }), (e) => e.status === 400)
  await assert.rejects(() => w.create({ idempotencyKey: '' }), code('NO_IDEMPOTENCY_KEY', 400))
  await assert.rejects(() => w.create({ idempotencyKey: 7 }), code('NO_IDEMPOTENCY_KEY', 400))
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 0)
  assert.equal(await activeHolds(w.db), 0)
})

test('INSUFFICIENT_POINTS when the available balance is under the price, counting what other jobs hold', async (t) => {
  const w = await world(t)
  await w.db.exec('update users set point_balance = 99')
  await assert.rejects(() => w.create(), code('INSUFFICIENT_POINTS', 409))
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 0)
  assert.equal(await activeHolds(w.db), 0)

  await w.db.exec('update users set point_balance = 100')
  await assert.doesNotReject(() => w.create()) // exactly the price is enough
  await w.db.exec("update ai_jobs set status = 'ready'") // not active any more, but its hold still is
  await assert.rejects(() => w.create(), code('INSUFFICIENT_POINTS', 409))
})

test('JOB_ACTIVE: a second job while one is active, with the id of the one that is', async (t) => {
  const w = await world(t)
  const first = await w.create()
  await assert.rejects(
    () => w.create(),
    (error) => {
      assert.equal(error.code, 'JOB_ACTIVE')
      assert.equal(error.status, 409)
      assert.deepEqual(error.details, { jobId: first.jobId })
      return true
    },
  )
  assert.equal(await activeHolds(w.db), 1)
  for (const status of ['sending', 'painting', 'finishing', 'fitting']) {
    await w.db.prepare('update ai_jobs set status = ?').run(status)
    await assert.rejects(() => w.create(), code('JOB_ACTIVE'), status)
  }
  await w.db.exec("update ai_jobs set status = 'failed'")
  await assert.doesNotReject(() => w.create())
})

test('a 4th paid job in a game day is DAILY_LIMIT; refunded jobs do not count; the next game day starts again', async (t) => {
  const w = await world(t)
  await w.db.exec('update users set point_balance = 5000')
  for (let i = 0; i < AI_RULES.paidJobsPerUserPerDay; i++) await w.run((await w.create()).jobId)
  assert.equal((await w.db.prepare("select count(*) as n from ai_jobs where status = 'ready'").get()).n, 3)

  await assert.rejects(() => w.create(), code('DAILY_LIMIT', 429))
  assert.equal(await activeHolds(w.db), 0)

  // A refunded one frees a place.
  await w.db.exec('update ai_jobs set refunded = 1 where seq = (select min(seq) from ai_jobs)')
  await assert.doesNotReject(() => w.create())
})

test('the daily limit counts paid jobs of the member\'s game day only, and free retries never count', async (t) => {
  const w = await world(t)
  await w.db.exec('update users set point_balance = 5000')
  const paid = []
  for (let i = 0; i < AI_RULES.paidJobsPerUserPerDay; i++) {
    const { jobId } = await w.create()
    await w.run(jobId)
    paid.push(jobId)
  }
  await assert.rejects(() => w.create(), code('DAILY_LIMIT'))

  // After 3 paid jobs a free retry is still allowed, and it does not use up a place.
  const retry = await w.create({ retryOf: paid[0] })
  await w.run(retry.jobId)
  assert.equal((await jobRow(w.db, retry.jobId)).status, 'ready')
  await assert.rejects(() => w.create(), code('DAILY_LIMIT'))

  await skipDay(w.db, 1) // the next game day
  await assert.doesNotReject(() => w.create())
})

test('STUDIO_RESTING at the global daily cap of paid jobs; refunded ones, retries and other days do not count', async (t) => {
  withEnv(t, { GAME_TZ: 'America/New_York' })
  const w = await world(t)
  await w.db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  const now = new Date('2026-12-17T15:00:00Z') // 10:00 in New York, Dec 17
  const seed = w.db.prepare(
    `insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, chips, retry_of, refunded, game_day, created_at, updated_at)
     values (?, 2, 'cottage-path', ?, 'ready', '{}', ?, ?, ?, ?, ?)`,
  )
  let n = 0
  const seedJob = ({ at = '2026-12-17 14:00:00', retryOf = null, refunded = 0 } = {}) =>
    seed.run(`seed-${n}`, `seed-key-${n++}`, retryOf, refunded, '2026-12-17', at, at)
  const cap = AI_RULES.globalDailyCap
  await seedJob({ at: '2026-12-17 14:00:00' })
  for (let i = 1; i < cap - 1; i++) await seedJob() // cap - 1 counted jobs so far
  // None of these count: a refunded job, a free retry, jobs of other days (one just before midnight in New York).
  await seedJob({ refunded: 1 })
  await seedJob({ retryOf: 'seed-0' })
  await seedJob({ at: '2026-12-17 04:59:59' }) // Dec 16 23:59 in New York
  await seedJob({ at: '2026-12-16 15:00:00' })

  const last = await w.create({}, { now }) // the cap-th job is allowed
  assert.equal((await jobRow(w.db, last.jobId)).status, 'queued')
  await w.db.exec("update ai_jobs set status = 'failed', refunded = 0 where id = '" + last.jobId + "'") // not refunded: still counts
  await assert.rejects(() => w.create({}, { now }), code('STUDIO_RESTING', 429))
  assert.equal(await activeHolds(w.db), 1) // only the one from the allowed job

  // Refunding one of them opens a place.
  await w.db.exec("update ai_jobs set refunded = 1 where id = 'seed-1'")
  await assert.doesNotReject(() => w.create({}, { now }))

  // The next day in New York starts a fresh count.
  await w.db.exec("update ai_jobs set status = 'failed', refunded = 1 where status = 'queued'")
  await assert.doesNotReject(() => w.create({}, { now: new Date('2026-12-18T15:00:00Z') }))
})

test('the global cap counts the real day in GAME_TZ, not the member\'s offset day', async (t) => {
  withEnv(t, { GAME_TZ: 'America/New_York' })
  const w = await world(t)
  await w.db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  const now = new Date('2026-12-17T15:00:00Z')
  for (let i = 0; i < AI_RULES.globalDailyCap; i++) {
    await w.db
      .prepare(
        `insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, game_day, created_at, updated_at)
         values (?, 2, 'cottage-path', ?, 'ready', '2026-12-17', '2026-12-17 14:00:00', '2026-12-17 14:00:00')`,
      )
      .run(`g-${i}`, `gk-${i}`)
  }
  await skipDay(w.db, 1) // the member's own game day is tomorrow, with no jobs yet
  await assert.rejects(() => w.create({}, { now }), code('STUDIO_RESTING'))
})

test('a free retry needs a ready paid job of the member with no retry yet; it holds and charges nothing', async (t) => {
  const w = await world(t)
  const paid = await w.create()
  await assert.rejects(() => w.create({ retryOf: paid.jobId }), code('NOT_ALLOWED', 403)) // not ready yet
  await w.run(paid.jobId)
  const afterPaid = await points(w.db)

  const retry = await w.create({ retryOf: paid.jobId, spotId: 'ignored' })
  const job = await jobRow(w.db, retry.jobId)
  assert.equal(job.retry_of, paid.jobId)
  assert.equal(job.hold_id, null)
  assert.equal(job.spot_id, 'cottage-path', 'the spot of the paid job, whatever the request says')
  assert.deepEqual(JSON.parse(job.chips), CHIPS, 'the same chips as the paid job when the request has none')
  assert.equal(job.base_ref, 'cottage-path-1')
  assert.equal(await activeHolds(w.db), 0)
  assert.equal(await available(w.db), afterPaid)
  assert.equal((await eventNames(w.db)).at(-1), 'ai_retry')

  await w.run(retry.jobId)
  assert.equal((await jobRow(w.db, retry.jobId)).status, 'ready')
  assert.equal(await points(w.db), afterPaid, 'no charge for the retry')
  assert.equal((await jobRow(w.db, retry.jobId)).refunded, 0)

  // One free retry per paid job.
  await assert.rejects(() => w.create({ retryOf: paid.jobId }), code('NOT_ALLOWED', 403))
  // A retry cannot be retried either.
  await assert.rejects(() => w.create({ retryOf: retry.jobId }), code('NOT_ALLOWED', 403))
  assert.deepEqual(await eventNames(w.db), ['ai_job_start', 'ai_job_success', 'ai_retry', 'ai_job_success'])
})


test('a free retry may bring new chips: they are checked and used instead of the paid job\'s', async (t) => {
  const w = await world(t)
  const paid = await w.create()
  await w.run(paid.jobId)
  await assert.rejects(() => w.create({ retryOf: paid.jobId, chips: { colour: 'neon' } }), code('BAD_CHIP', 400))
  await assert.rejects(() => w.create({ retryOf: paid.jobId, chips: ['warm'] }), code('BAD_CHIP', 400))
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs where retry_of is not null').get()).n, 0, 'a bad request queues nothing')

  const changed = { colour: 'cool', season: 'winter' }
  const retry = await w.create({ retryOf: paid.jobId, chips: changed })
  const job = await jobRow(w.db, retry.jobId)
  assert.deepEqual(JSON.parse(job.chips), changed)
  assert.equal(job.hold_id, null, 'still free')
  assert.deepEqual((await readJob(w.db, 1, retry.jobId)).chips, changed)
  assert.deepEqual((await readJob(w.db, 1, paid.jobId)).chips, CHIPS, 'the paid job keeps its own')
})
test('a retry of a failed (refunded), unknown or someone else\'s job is NOT_ALLOWED', async (t) => {
  const w = await world(t)
  const failed = await w.create()
  await w.run(failed.jobId, { generator: () => Promise.reject(Object.assign(new Error('x'), { code: 'HTTP_500' })) })
  assert.equal((await jobRow(w.db, failed.jobId)).status, 'failed')
  await assert.rejects(() => w.create({ retryOf: failed.jobId }), code('NOT_ALLOWED'))
  await assert.rejects(() => w.create({ retryOf: 'no-such-job' }), code('NOT_ALLOWED'))
  await assert.rejects(() => w.create({ retryOf: 42 }), (e) => e.status === 400 || e.code === 'NOT_ALLOWED')

  await w.db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  await w.db.exec(
    `insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, game_day)
     values ('theirs', 2, 'cottage-path', 'k', 'ready', '2026-12-17')`,
  )
  await assert.rejects(() => w.create({ retryOf: 'theirs' }), code('NOT_ALLOWED'))
})

test('a retry still waits its turn: JOB_ACTIVE while another job runs', async (t) => {
  const w = await world(t)
  await w.db.exec('update users set point_balance = 5000')
  const paid = await w.create()
  await w.run(paid.jobId)
  await w.create() // a second paid job, now active
  await assert.rejects(() => w.create({ retryOf: paid.jobId }), code('JOB_ACTIVE', 409))
})

test('a free retry that fails costs nothing, is not marked refunded and still uses up the retry', async (t) => {
  const w = await world(t)
  const paid = await w.create()
  await w.run(paid.jobId)
  const retry = await w.create({ retryOf: paid.jobId })
  const before = await points(w.db)
  await w.run(retry.jobId, { generator: () => Promise.reject(Object.assign(new Error('x'), { code: 'HTTP_500' })) })

  const job = await jobRow(w.db, retry.jobId)
  assert.equal(job.status, 'failed')
  assert.equal(job.error, 'HTTP_500')
  assert.equal(job.refunded, 0, 'nothing was held, so nothing was refunded')
  assert.equal(await points(w.db), before)
  assert.equal((await eventNames(w.db)).at(-1), 'ai_job_fail')
  assert.equal((await eventNames(w.db)).includes('ai_job_refund'), false)
  await assert.rejects(() => w.create({ retryOf: paid.jobId }), code('NOT_ALLOWED'))
})

test('a retry restyles the design the paid job restyled, not what is on show now', async (t) => {
  const w = await world(t)
  const paid = await w.create()
  await w.run(paid.jobId)
  const kept = (await designRows(w.db))[0]
  await equip(w.db, 1, 'cottage-path', `ai:${kept.ulid}`)

  const seen = []
  const retry = await w.create({ retryOf: paid.jobId })
  await w.run(retry.jobId, { generator: (request) => (seen.push(request), w.mock(request)) })
  assert.equal((await jobRow(w.db, retry.jobId)).base_ref, 'cottage-path-1')
  assert.equal((await sharp(seen[0].images[0]).metadata()).width, 1536)
  // Rebuilt from the standard design, not read from the AI design that is now on show.
  assert.notDeepEqual(seen[0].images[0], readFileSync(join(w.designsDir, kept.sha256, 'layer.png')))
})

// ---------- runJob: the happy path ----------

test('success: the balance drops by exactly the price, the design is in the gallery with a public id, owned but not on show', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.run(jobId)

  assert.equal(await points(w.db), before - PRICE)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal((await w.db.prepare('select hold_state from points_ledger where id = ?').get((await jobRow(w.db, jobId)).hold_id)).hold_state, 'charged')
  assert.equal((await w.db.prepare('select total_earned from users where id = 1').get()).total_earned, 590, 'total earned is not touched')

  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'ready')
  assert.equal(job.refunded, 0)
  assert.equal(job.error, null)
  const [design] = await designRows(w.db)
  assert.equal(job.design_id, design.id)
  assert.match(design.public_id, /^DH-COTTAGE-[A-Z]+-\d{6}$/)
  assert.equal(design.public_id, 'DH-COTTAGE-PATH-000001')
  assert.equal(design.owner_id, 1)
  assert.equal(design.hidden, 0)
  assert.match(design.ulid, /^[0-9A-HJKMNP-TV-Z]{26}$/)

  const view = await readJob(w.db, 1, jobId)
  assert.equal(view.status, 'ready')
  assert.equal(view.designId, design.id)
  assert.equal(view.publicId, design.public_id)
  assert.equal(view.designRef, `ai:${design.ulid}`)
  assert.equal(view.refunded, false)

  const owned = await w.db.prepare('select source from owned_designs where design_ref = ?').get(`ai:${design.ulid}`)
  assert.equal(owned.source, 'ai')
  assert.equal((await w.db.prepare('select design_ref from equipped where spot_id = ?').get('cottage-path')).design_ref, 'cottage-path-1', 'not put on show: the member keeps it first')
  const spot = (await getYard(w.db, 1, 'cottage')).scenes[0].spots[0]
  assert.deepEqual(spot.aiDesigns.map((d) => d.publicId), ['DH-COTTAGE-PATH-000001'])
  assert.deepEqual(await eventNames(w.db), ['ai_job_start', 'ai_job_success'])
  assert.deepEqual((await events(w.db)).at(-1).data, {
    jobId,
    spotId: 'cottage-path',
    designRef: `ai:${design.ulid}`,
    publicId: design.public_id,
    retry: false,
  })
})

test('success: the design\'s files are stored under the sha256 of the raw answer, and the original is the answer untouched', async (t) => {
  const w = await world(t)
  let raw
  const { jobId } = await w.create()
  await w.run(jobId, { generator: async (request) => (raw = (await w.mock(request)).png, { png: raw, reportedBackground: 'transparent' }) })

  const [design] = await designRows(w.db)
  const { createHash } = await import('node:crypto')
  assert.equal(design.sha256, createHash('sha256').update(raw).digest('hex'))
  const folder = join(w.designsDir, design.sha256)
  const files = JSON.parse(design.files)
  assert.deepEqual(files, { original: 'original.png', layer: 'layer.png', webp1024: '1024.webp', webp1536: '1536.webp', thumb: 'thumb.webp' })
  assert.deepEqual(readFileSync(join(folder, files.original)), raw)
  for (const name of Object.values(files)) assert.ok(existsSync(join(folder, name)), name)
  const layer = await sharp(join(folder, files.layer)).metadata()
  assert.deepEqual([layer.width, layer.height], [1536, 1024])
})

test('success: params keep the chips, prompt, mode, box, base design and what was tried', async (t) => {
  withEnv(t, { AI_MODE: undefined })
  const w = await world(t, { placements: { 'cottage-path-1': { x: 700, y: 400, w: 357 } } })
  const { jobId } = await w.create()
  await w.run(jobId)

  const params = JSON.parse((await designRows(w.db))[0].params)
  assert.deepEqual(params.chips, CHIPS)
  assert.match(params.prompt, /Restyle the garden path/)
  assert.ok(params.prompt.includes('Transparent background'))
  assert.equal(params.mode, 'mock')
  assert.equal(params.baseRef, 'cottage-path-1')
  assert.equal(params.jobId, jobId)
  assert.deepEqual(params.box, { x: 700, y: 400, w: 357, h: 384 })
  assert.deepEqual(params.attempts, [{ background: 'transparent', usefulAlpha: true }])
  assert.equal(params.retryOf, undefined)
})

test('the status moves queued, sending, painting, finishing, fitting, ready, and updated_at moves with it', async (t) => {
  const w = await world(t)
  await w.db.exec(`
    create table status_log (id bigint generated always as identity, job text, status text, at text);
    create function log_status() returns trigger language plpgsql as $$
    begin
      insert into status_log (job, status, at) values (new.id, new.status, new.updated_at);
      return new;
    end
    $$;
    create trigger log_status after update of status on ai_jobs
      for each row execute function log_status();
  `)
  const start = Date.UTC(2026, 11, 17, 15, 0, 0)
  let tick = 0
  const now = () => new Date(start + 1000 * tick++)
  const { jobId } = await w.create({}, { now })
  await w.run(jobId, { now })

  const log = await w.db.prepare('select status, at from status_log where job = ? order by id').all(jobId)
  assert.deepEqual(log.map((row) => row.status), ['sending', 'painting', 'finishing', 'fitting', 'ready'])
  const stamps = log.map((row) => row.at)
  assert.deepEqual([...stamps].sort(), stamps, 'updated_at only moves forward')
  assert.equal(new Set(stamps).size, stamps.length, 'and changes at each step')
  assert.ok(stamps[0] > (await jobRow(w.db, jobId)).created_at)
})

test('what the generator gets: the design as a full transparent canvas at its placement, then the scene, and the prompt and size', async (t) => {
  const w = await world(t, { placements: { 'cottage-path-1': { x: 700, y: 400, w: 357 } } })
  const seen = []
  const { jobId } = await w.create()
  await w.run(jobId, { generator: (request, options) => (seen.push({ request, options }), w.mock(request)) })

  assert.equal(seen.length, 1)
  const { request, options } = seen[0]
  assert.equal(request.background, 'transparent')
  assert.equal(request.size, AI_RULES.size)
  assert.match(request.prompt, /Restyle the garden path from the first reference image/)
  assert.equal(options.userId, 1)
  assert.ok(options.signal instanceof AbortSignal)
  assert.equal(request.images.length, 2)

  const [design, scene] = request.images.map((png) => sharp(png))
  for (const picture of [design, scene]) {
    const meta = await picture.metadata()
    assert.equal(meta.format, 'png')
    assert.deepEqual([meta.width, meta.height], [1536, 1024])
  }
  // The design sits in its placement: 357 wide, 384 high (the crop is 238 x 256, drawn 1.5 times as big), on a clear canvas.
  const box = await alphaBox(request.images[0])
  assert.ok(box.x0 >= 700 && box.x1 < 700 + 357 && box.y0 >= 400 && box.y1 < 400 + 384, JSON.stringify(box))
  assert.ok(box.x0 <= 720 && box.x1 >= 700 + 357 - 21 && box.y0 <= 420 && box.y1 >= 400 + 384 - 21, JSON.stringify(box))
  const corner = await sharp(request.images[0]).ensureAlpha().raw().toBuffer()
  assert.equal(corner[3], 0)
  // The scene is the base picture, opaque.
  const sceneAlpha = await sharp(request.images[1]).ensureAlpha().raw().toBuffer()
  assert.equal(sceneAlpha[3], 255)
  assert.equal(await hasUsefulAlpha(request.images[1]), false)
})

test('placements are read at job time, so an edit applies to the next job; with none, the crop is used', async (t) => {
  const w = await world(t, { placements: { 'cottage-path-1': { x: 700, y: 400, w: 357 } } })
  await w.db.exec('update users set point_balance = 5000')
  const boxOfNext = async () => {
    await skipDay(w.db, 1) // a new game day each time, so the daily limit does not get in the way
    const { jobId } = await w.create()
    await w.run(jobId)
    return JSON.parse((await designRows(w.db)).at(-1).params).box
  }
  assert.deepEqual(await boxOfNext(), { x: 700, y: 400, w: 357, h: 384 })

  writeFileSync(w.placementsFile, JSON.stringify({ options: { 'cottage-path-1': { x: 400, y: 500, w: 238 } }, anchors: {} }))
  assert.deepEqual(await boxOfNext(), { x: 400, y: 500, w: 238, h: 256 })

  rmSync(w.placementsFile) // no file: the crop of the option is where it is drawn
  assert.deepEqual(await boxOfNext(), { x: 650, y: 734, w: 238, h: 256 })
  writeFileSync(w.placementsFile, JSON.stringify({ options: {}, anchors: {} })) // no entry for the option: the crop too
  assert.deepEqual(await boxOfNext(), { x: 650, y: 734, w: 238, h: 256 })
})

test('the fitted layer sits inside the box the design had, on its bottom edge', async (t) => {
  const w = await world(t, { placements: { 'cottage-path-1': { x: 700, y: 400, w: 357 } } })
  const { jobId } = await w.create()
  await w.run(jobId)
  const [design] = await designRows(w.db)
  const { box } = JSON.parse(design.params)
  const inside = await alphaBox(join(w.designsDir, design.sha256, 'layer.png'), POSTPROCESS.trimMinAlpha)
  assert.ok(inside.x0 >= box.x && inside.x1 < box.x + box.w, JSON.stringify(inside))
  assert.ok(inside.y0 >= box.y && inside.y1 < box.y + box.h, JSON.stringify(inside))
  assert.equal(inside.y1, box.y + box.h - 1)
})

test('a placement that runs off the scene is clipped to it: the job still works', async (t) => {
  const w = await world(t, { placements: { 'cottage-path-1': { x: -50, y: 900, w: 238 } } })
  const { jobId } = await w.create()
  await w.run(jobId)
  assert.equal((await jobRow(w.db, jobId)).status, 'ready')
  const { box } = JSON.parse((await designRows(w.db))[0].params)
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= 1536 && box.y + box.h <= 1024, JSON.stringify(box))
})

test('a second job restyles an AI design that is on show: its stored layer and its box', async (t) => {
  const w = await world(t, { placements: { 'cottage-path-1': { x: 700, y: 400, w: 357 } } })
  await w.db.exec('update users set point_balance = 5000')
  const first = await w.create()
  await w.run(first.jobId)
  const [one] = await designRows(w.db)
  await equip(w.db, 1, 'cottage-path', `ai:${one.ulid}`)

  const seen = []
  const second = await w.create()
  assert.equal((await jobRow(w.db, second.jobId)).base_ref, `ai:${one.ulid}`)
  await w.run(second.jobId, { generator: (request) => (seen.push(request), w.mock(request)) })

  assert.deepEqual(seen[0].images[0], readFileSync(join(w.designsDir, one.sha256, 'layer.png')))
  const rows = await designRows(w.db)
  const params = JSON.parse(rows[1].params)
  assert.equal(params.baseRef, `ai:${one.ulid}`)
  assert.deepEqual(params.box, JSON.parse(one.params).box)
  assert.equal(rows[1].public_id, 'DH-COTTAGE-PATH-000002')
})

// ---------- runJob: the transparency fallback and rejections ----------

test('Review focus 5: an opaque answer goes to ONE magenta attempt, is keyed, and never lands as a box', async (t) => {
  const w = await world(t)
  const calls = []
  const generator = async (request) => {
    calls.push(request)
    return { png: request.background === 'transparent' ? OPAQUE_WHITE : ON_MAGENTA, reportedBackground: request.background }
  }
  const { jobId } = await w.create()
  await w.run(jobId, { generator })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].background, 'transparent')
  assert.equal(calls[1].background, 'opaque')
  assert.ok(calls[1].prompt.includes('#FF00FF'))
  assert.ok(!calls[1].prompt.includes('Transparent background'))
  assert.ok(calls[0].prompt.includes('Transparent background'))
  assert.deepEqual(calls[1].images, calls[0].images, 'the same references')

  assert.equal((await jobRow(w.db, jobId)).status, 'ready')
  const [design] = await designRows(w.db)
  const folder = join(w.designsDir, design.sha256)
  assert.deepEqual(readFileSync(join(folder, 'original.png')), ON_MAGENTA, 'the original is the magenta sheet as it came')
  const layer = readFileSync(join(folder, 'layer.png'))
  assert.equal(await hasUsefulAlpha(layer), true, 'the layer is a cut-out, not a box')
  const corner = await sharp(layer).ensureAlpha().raw().toBuffer()
  assert.equal(corner[3], 0)
  assert.deepEqual(JSON.parse(design.params).attempts, [
    { background: 'transparent', usefulAlpha: false },
    { background: 'opaque', keyed: 'magenta' },
  ])
})

test('an answer that is opaque even after the magenta attempt is run once more as a whole, then fails and is refunded', async (t) => {
  const w = await world(t)
  const calls = []
  const generator = async (request) => (calls.push(request.background), { png: OPAQUE_WHITE, reportedBackground: request.background })
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.run(jobId, { generator })

  assert.deepEqual(calls, ['transparent', 'opaque', 'transparent', 'opaque'], 'one automatic retry of the whole generation')
  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'failed')
  assert.equal(job.error, 'OPAQUE')
  assert.equal(job.refunded, 1)
  assert.equal(await points(w.db), before)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal((await designRows(w.db)).length, 0, 'nothing reaches the yard')
  assert.equal((await w.db.prepare("select count(*) as n from owned_designs where source = 'ai'").get()).n, 0)
  assert.deepEqual(await eventNames(w.db), ['ai_job_start', 'ai_job_fail', 'ai_job_refund'])
})

test('a blank answer is retried once; a good one the second time succeeds', async (t) => {
  const w = await world(t)
  let n = 0
  const generator = async (request) => ++n === 1 ? { png: await CLEAR, reportedBackground: 'transparent' } : w.mock(request)
  const { jobId } = await w.create()
  await w.run(jobId, { generator })
  assert.equal(n, 2)
  assert.equal((await jobRow(w.db, jobId)).status, 'ready')
  assert.equal(JSON.parse((await designRows(w.db))[0].params).attempts.length, 2)
})

test('a blank answer twice fails with BLANK and refunds', async (t) => {
  const w = await world(t)
  let n = 0
  const generator = async () => (n++, { png: await CLEAR, reportedBackground: 'transparent' })
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.run(jobId, { generator })
  assert.equal(n, 2)
  assert.equal((await jobRow(w.db, jobId)).error, 'BLANK')
  assert.equal(await points(w.db), before)
  assert.equal(await activeHolds(w.db), 0)
})

// ---------- runJob: failure, refund, timeout ----------

test('mock fail: the balance is unchanged and the job says refunded', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.run(jobId, { generator: (request) => mockGenerate(request, { mode: 'fail', delayMs: 0 }) })

  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'failed')
  assert.equal(job.error, 'HTTP_500')
  assert.equal(job.refunded, 1)
  assert.equal(await points(w.db), before)
  assert.equal(await available(w.db), before)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal((await w.db.prepare('select hold_state from points_ledger where id = ?').get(job.hold_id)).hold_state, 'released')
  assert.deepEqual(await eventNames(w.db), ['ai_job_start', 'ai_job_fail', 'ai_job_refund'])
  const logged = await events(w.db)
  assert.deepEqual(logged.at(-1).data, { jobId, amount: PRICE })
  assert.deepEqual(logged.at(-2).data, {
    jobId,
    spotId: 'cottage-path',
    error: 'HTTP_500',
    retry: false,
    stage: 'painting',
    detail: 'Mock generation failed',
  })
  assert.deepEqual(await readJob(w.db, 1, jobId), {
    jobId,
    status: 'failed',
    spotId: 'cottage-path',
    chips: CHIPS,
    paid: true,
    retryOf: null,
    refunded: true,
    error: 'HTTP_500',
    freeRetryAvailable: false,
  })
  assert.equal((await designRows(w.db)).length, 0)
  assert.equal((await w.db.prepare("select count(*) as n from owned_designs where source = 'ai'").get()).n, 0)
})

test('mock timeout, fake clock past 90 s: the generator is aborted, the job fails with TIMEOUT and is refunded', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  const called = Promise.withResolvers()
  let signal
  const generator = (request, options) => {
    signal = options.signal
    called.resolve()
    return mockGenerate(request, { mode: 'timeout' }) // a promise that never settles
  }

  t.mock.timers.enable({ apis: ['setTimeout'] })
  const running = w.run(jobId, { generator, timeoutMs: undefined }) // the default, 90 s
  await called.promise
  assert.equal((await jobRow(w.db, jobId)).status, 'painting')
  assert.equal(signal.aborted, false)

  t.mock.timers.tick(AI_RULES.timeoutMs - 1)
  assert.equal(signal.aborted, false, 'not yet at 89.999 s')
  t.mock.timers.tick(1)
  await running

  assert.equal(signal.aborted, true)
  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'failed')
  assert.equal(job.error, 'TIMEOUT')
  assert.equal(job.refunded, 1)
  assert.equal(await points(w.db), before)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal(AI_RULES.timeoutMs, 90000)
})

test('a short timeoutMs with the real mock in timeout mode fails the same way', async (t) => {
  const w = await world(t)
  const { jobId } = await w.create()
  const started = Date.now()
  await w.run(jobId, { generator: (request) => mockGenerate(request, { mode: 'timeout' }), timeoutMs: 60 })
  assert.ok(Date.now() - started < 5000)
  assert.equal((await jobRow(w.db, jobId)).error, 'TIMEOUT')
  assert.equal((await jobRow(w.db, jobId)).refunded, 1)
})

test('a generator that is slow but not hung still succeeds inside the timeout', async (t) => {
  const w = await world(t)
  const { jobId } = await w.create()
  await w.run(jobId, { generator: async (request) => (await sleep(40), w.mock(request)), timeoutMs: 5000 })
  assert.equal((await jobRow(w.db, jobId)).status, 'ready')
})

test('the timeout covers the whole job: a late answer after the timeout is dropped, nothing is charged', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.run(jobId, { generator: async (request) => (await sleep(150), w.mock(request)), timeoutMs: 50 })
  await sleep(300) // the stub finishes in the background
  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'failed')
  assert.equal(job.error, 'TIMEOUT')
  assert.equal(await points(w.db), before)
  assert.equal((await designRows(w.db)).length, 0)
  assert.equal(await activeHolds(w.db), 0)
})

test('an error that is not a known one fails the job with INTERNAL and refunds (and is logged for the developer)', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.run(jobId, { generator: async () => { throw new TypeError('something unexpected') } })
  assert.equal((await jobRow(w.db, jobId)).error, 'INTERNAL')
  assert.equal((await jobRow(w.db, jobId)).refunded, 1)
  assert.equal(await points(w.db), before)
  assert.equal(log.mock.callCount(), 1)
})

test('a generator that answers with no picture is BAD_RESPONSE and refunds', async (t) => {
  const w = await world(t)
  const { jobId } = await w.create()
  await w.run(jobId, { generator: async () => ({ png: 'not a buffer', reportedBackground: 'transparent' }) })
  assert.equal((await jobRow(w.db, jobId)).error, 'BAD_RESPONSE')
  assert.equal((await jobRow(w.db, jobId)).refunded, 1)
  assert.equal(await activeHolds(w.db), 0)
})

test('missing pictures for the design fail the job as BAD_REFERENCE and refund, without calling the generator', async (t) => {
  const w = await world(t, { options: [] }) // no option files in public/
  let called = false
  const { jobId } = await w.create()
  await w.run(jobId, { generator: async (request) => (called = true, w.mock(request)) })
  assert.equal(called, false)
  assert.equal((await jobRow(w.db, jobId)).error, 'BAD_REFERENCE')
  assert.equal((await jobRow(w.db, jobId)).refunded, 1)
  assert.equal(await activeHolds(w.db), 0)
})

test('the live client gets the member id and the signal (so safety_identifier and the timeout work)', async (t) => {
  const w = await world(t)
  const seen = []
  const { jobId } = await w.create()
  await w.run(jobId, { generator: (request, options) => (seen.push(options), w.mock(request)) })
  assert.equal(seen[0].userId, 1)
  assert.equal(typeof seen[0].signal.aborted, 'boolean')
})

test('no hold is left active after any ending: success, failure and timeout', async (t) => {
  const w = await world(t)
  await w.db.exec('update users set point_balance = 5000')
  const ending = async (generator, timeoutMs) => {
    const { jobId } = await w.create()
    await w.run(jobId, { generator, timeoutMs })
    assert.ok(['ready', 'failed'].includes((await jobRow(w.db, jobId)).status))
    assert.equal(await activeHolds(w.db), 0)
  }
  await ending(w.mock)
  await ending(() => Promise.reject(Object.assign(new Error('x'), { code: 'FILTERED' })))
  await ending(() => new Promise(() => {}), 30)
  await w.db.exec('update users set day_offset = day_offset + 1')
  await ending(async () => ({ png: OPAQUE_WHITE, reportedBackground: 'x' }))
})

test('runJob does nothing for an unknown job, and nothing again for one that has already run', async (t) => {
  const w = await world(t)
  assert.equal(await w.run('no-such-job'), undefined)
  const { jobId } = await w.create()
  await w.run(jobId)
  const before = await points(w.db)
  const called = []
  await w.run(jobId, { generator: (request) => (called.push(1), w.mock(request)) })
  assert.equal(called.length, 0)
  assert.equal(await points(w.db), before)
  assert.equal((await designRows(w.db)).length, 1)
})

test('a job whose member was reset while it ran leaves nothing behind', async (t) => {
  const w = await world(t)
  const { jobId } = await w.create()
  const generator = async (request) => {
    await resetSeedUser(w.db) // the demo "reset user" button, pressed mid-job
    return w.mock(request)
  }
  await w.run(jobId, { generator })
  assert.equal((await designRows(w.db)).length, 0)
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 0)
  assert.equal((await w.db.prepare("select count(*) as n from owned_designs where source = 'ai'").get()).n, 0)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal(await points(w.db), 350)
})

// ---------- recovering stale jobs ----------

const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString().slice(0, 19).replace('T', ' ')

test('Review focus 2: a running job 120 s old is failed and its hold released by recoverStaleJobs', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  await w.db.prepare("update ai_jobs set status = 'painting', updated_at = ?, created_at = ?").run(ago(120), ago(121))
  assert.equal(await available(w.db), before - PRICE)

  const failed = await recoverStaleJobs(w.db, new Date())
  assert.deepEqual(failed, [jobId])
  const job = await jobRow(w.db, jobId)
  assert.equal(job.status, 'failed')
  assert.equal(job.error, 'STALE')
  assert.equal(job.refunded, 1)
  assert.equal(await points(w.db), before)
  assert.equal(await available(w.db), before)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal((await w.db.prepare('select hold_state from points_ledger where id = ?').get(job.hold_id)).hold_state, 'released')
  assert.deepEqual(await eventNames(w.db), ['ai_job_start', 'ai_job_fail', 'ai_job_refund'])
  assert.deepEqual(await recoverStaleJobs(w.db, new Date()), [], 'nothing more to do')
})

test('recoverStaleJobs fails queued and running jobs older than 90 s, and leaves younger and finished ones alone', async (t) => {
  const w = await world(t)
  // The finished job first: creating a job sweeps stale ones, which would hide what recoverStaleJobs does below.
  const finished = await w.create()
  await w.run(finished.jobId)
  await w.db.prepare('update ai_jobs set updated_at = ? where id = ?').run(ago(500), finished.jobId)

  await w.db.exec(`insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH'), (3, 'Bo', 'BO-DH'), (4, 'Cy', 'CY-DH')`)
  const insert = w.db.prepare(
    `insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, updated_at, created_at) values (?, ?, 'cottage-path', 'k', ?, ?, ?)`,
  )
  await insert.run('old-queued', 2, 'queued', ago(95), ago(95))
  await insert.run('old-fitting', 3, 'fitting', ago(300), ago(400))
  await insert.run('young', 4, 'painting', ago(30), ago(60))

  assert.deepEqual((await recoverStaleJobs(w.db, new Date())).sort(), ['old-fitting', 'old-queued'])
  assert.equal((await jobRow(w.db, 'young')).status, 'painting')
  assert.equal((await jobRow(w.db, finished.jobId)).status, 'ready')
  assert.equal((await jobRow(w.db, 'old-queued')).refunded, 0, 'no hold on these test rows, so nothing to refund')
  assert.equal((await jobRow(w.db, 'old-queued')).error, 'STALE')

  // `now` moves the cut-off.
  assert.deepEqual(await recoverStaleJobs(w.db, new Date(Date.now() + 61000)), ['young'])
})

test('a restart-stale job no longer blocks the member: creating a job sweeps it first', async (t) => {
  const w = await world(t)
  const stuck = await w.create()
  await w.db.prepare("update ai_jobs set status = 'sending', updated_at = ?").run(ago(200))
  const next = await w.create()
  assert.notEqual(next.jobId, stuck.jobId)
  assert.equal((await jobRow(w.db, stuck.jobId)).status, 'failed')
  assert.equal((await jobRow(w.db, stuck.jobId)).refunded, 1)
  assert.equal(await activeHolds(w.db), 1, 'only the new job holds points')
})

test('a stale job that the runner finishes late is dropped: no design, no charge', async (t) => {
  const w = await world(t)
  const before = await points(w.db)
  const { jobId } = await w.create()
  const release = Promise.withResolvers()
  const reached = Promise.withResolvers()
  const running = w.run(jobId, {
    generator: async (request) => {
      reached.resolve()
      await release.promise
      return w.mock(request)
    },
    timeoutMs: 60000,
  })
  await reached.promise
  await w.db.prepare('update ai_jobs set updated_at = ?').run(ago(500)) // looks hung
  await recoverStaleJobs(w.db, new Date())
  assert.equal((await jobRow(w.db, jobId)).status, 'failed')
  release.resolve()
  await running

  assert.equal((await jobRow(w.db, jobId)).status, 'failed')
  assert.equal(await points(w.db), before)
  assert.equal((await designRows(w.db)).length, 0)
  assert.equal(await activeHolds(w.db), 0)
  assert.equal((await eventNames(w.db)).filter((name) => name === 'ai_job_refund').length, 1)
})

// ---------- the queue ----------

test('the queue runs at most `concurrency` jobs at once, in order', async () => {
  const log = []
  let active = 0
  let peak = 0
  const run = async (id) => {
    log.push(`start ${id}`)
    active++
    peak = Math.max(peak, active)
    await sleep(25)
    active--
  }
  const queue = createJobQueue(null, { run, concurrency: 2, perMinute: 50 })
  for (const id of ['a', 'b', 'c', 'd', 'e']) queue.enqueue(id)
  await queue.idle()
  assert.equal(peak, 2)
  assert.deepEqual(log, ['start a', 'start b', 'start c', 'start d', 'start e'])
})

test('the queue defaults come from AI_RULES: concurrency 2, 50 starts a minute', async () => {
  assert.deepEqual(AI_RULES.queue, { concurrency: 2, perMinute: 50 })
  let active = 0
  let peak = 0
  const queue = createJobQueue(null, { run: async () => { active++; peak = Math.max(peak, active); await sleep(15); active-- } })
  for (let i = 0; i < 6; i++) queue.enqueue(`j${i}`)
  await queue.idle()
  assert.equal(peak, AI_RULES.queue.concurrency)
})

test('the queue starts at most `perMinute` jobs in each window and waits for the oldest start to leave it', async () => {
  const starts = []
  const queue = createJobQueue(null, { run: async () => { starts.push(Date.now()) }, concurrency: 5, perMinute: 2, windowMs: 150 })
  for (let i = 0; i < 5; i++) queue.enqueue(`j${i}`)
  await queue.idle()
  assert.equal(starts.length, 5)
  assert.ok(starts[1] - starts[0] < 100, 'the first two start together')
  assert.ok(starts[2] - starts[0] >= 140, `the third waits for the window: ${starts[2] - starts[0]} ms`)
  assert.ok(starts[4] - starts[2] >= 140, 'and so on')
})

test('a job that throws does not stall the queue', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  const done = []
  const run = async (id) => {
    if (id === 'bad') throw new Error('boom')
    done.push(id)
  }
  const queue = createJobQueue(null, { run, concurrency: 1 })
  for (const id of ['a', 'bad', 'c']) queue.enqueue(id)
  await queue.idle()
  assert.deepEqual(done, ['a', 'c'])
  assert.equal(log.mock.callCount(), 1)
})

test('idle resolves at once when nothing is queued', async () => {
  await createJobQueue(null, { run: async () => {} }).idle()
})

test('the queue runs real jobs through runJob', async (t) => {
  const w = await world(t)
  const queue = createJobQueue(w.db, {
    generator: (request) => mockGenerate(request, { mode: 'success', delayMs: 0 }),
    designsDir: w.designsDir,
    publicDir: w.publicDir,
    placementsFile: w.placementsFile,
  })
  const { jobId } = await w.create()
  queue.enqueue(jobId)
  await queue.idle()
  assert.equal((await jobRow(w.db, jobId)).status, 'ready')
})

test('resume() puts the jobs a restart left behind back in the queue, oldest first, in-flight ones reset to queued', async (t) => {
  const w = await world(t)
  await w.db.exec(`insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH'), (3, 'Bo', 'BO-DH'), (4, 'Cy', 'CY-DH')`)
  const insert = w.db.prepare(
    `insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, updated_at, created_at) values (?, ?, 'cottage-path', 'k', ?, ?, ?)`,
  )
  await insert.run('second', 3, 'painting', ago(20), ago(30))
  await insert.run('first', 2, 'queued', ago(40), ago(50))
  await insert.run('done', 4, 'ready', ago(10), ago(60))
  const ran = []
  const queue = createJobQueue(w.db, {
    run: async (id) => ran.push([id, (await jobRow(w.db, id)).status]),
    concurrency: 1,
  })
  assert.deepEqual(await queue.resume(), ['first', 'second'])
  await queue.idle()
  assert.deepEqual(ran, [['first', 'queued'], ['second', 'queued']])
  assert.equal((await jobRow(w.db, 'done')).status, 'ready')
})

// ---------- the generator ----------

test('AI_MODE is read at call time: the mock unless it says live', (t) => {
  withEnv(t, { AI_MODE: undefined })
  assert.equal(aiMode(), 'mock')
  process.env.AI_MODE = 'live'
  assert.equal(aiMode(), 'live')
  process.env.AI_MODE = ' LIVE '
  assert.equal(aiMode(), 'live')
  process.env.AI_MODE = 'mock'
  assert.equal(aiMode(), 'mock')
  process.env.AI_MODE = 'lvie'
  assert.equal(aiMode(), 'mock', 'a typo is the free mock, not the paid service')
})

test('the default generator follows the mock mode, and refuses a mode it does not have', async (t) => {
  withEnv(t, { AI_MODE: undefined })
  t.after(() => setMockMode('success'))
  assert.equal(getMockMode(), 'success')
  const request = { prompt: 'p', images: [await solid(8, 8, { r: 200, g: 50, b: 50, alpha: 0.5 })], background: 'transparent', size: '1536x1024' }

  const ok = await defaultGenerator(request, { userId: 1 })
  assert.ok(Buffer.isBuffer(ok.png))

  setMockMode('fail')
  assert.equal(getMockMode(), 'fail')
  await assert.rejects(defaultGenerator(request, { userId: 1 }), (e) => e.code === 'HTTP_500')

  assert.throws(() => setMockMode('explode'), code('BAD_MODE', 400))
  assert.equal(getMockMode(), 'fail', 'a refused mode changes nothing')
})

test('in live mode the default generator calls the Seedream client with the options (stubbed fetch, no network)', async (t) => {
  withEnv(t, { AI_MODE: 'live', ARK_ENDPOINT: undefined })
  const png = await solid(8, 8, { r: 10, g: 120, b: 30, alpha: 0.5 })
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) }
  }
  const result = await defaultGenerator(
    { prompt: 'p', images: [], background: 'transparent', size: '1536x1024' },
    { fetchImpl, apiKey: 'test-key', userId: 1 },
  )
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^https:\/\/ark\./)
  assert.deepEqual(result.png, png)
  // Without a member id the live client refuses before any call.
  await assert.rejects(
    defaultGenerator({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl, apiKey: 'test-key' }),
    (e) => e.code === 'NO_USER',
  )
  assert.equal(calls.length, 1)
})

// ---------- the global cap from the environment, parallel requests, a reset mid-job ----------

test('AI_GLOBAL_DAILY_CAP overrides the config cap', async (t) => {
  withEnv(t, { GAME_TZ: 'America/New_York' })
  const w = await world(t)
  const now = new Date('2026-12-17T15:00:00Z')
  assert.ok(AI_RULES.globalDailyCap > 1, 'with the config cap alone a second job would be allowed')

  const previous = process.env.AI_GLOBAL_DAILY_CAP
  process.env.AI_GLOBAL_DAILY_CAP = '1'
  try {
    const first = await w.create({}, { now }) // the 1st paid job of the day is allowed
    assert.equal((await jobRow(w.db, first.jobId)).status, 'queued')
    await w.db.exec("update ai_jobs set status = 'failed', refunded = 0 where id = '" + first.jobId + "'") // not refunded: still counts
    await assert.rejects(() => w.create({}, { now }), code('STUDIO_RESTING', 429))
    assert.equal(await activeHolds(w.db), 1) // only the one from the allowed job
  } finally {
    if (previous === undefined) delete process.env.AI_GLOBAL_DAILY_CAP
    else process.env.AI_GLOBAL_DAILY_CAP = previous
  }
})

test('two createJob calls started together for one member: one job, one hold, the other is JOB_ACTIVE', async (t) => {
  const w = await world(t)
  const results = await Promise.allSettled([
    createJob(w.db, 1, { spotId: 'cottage-path', chips: CHIPS, idempotencyKey: 'k1' }),
    createJob(w.db, 1, { spotId: 'cottage-path', chips: CHIPS, idempotencyKey: 'k2' }),
  ])

  const fulfilled = results.filter((result) => result.status === 'fulfilled')
  const rejected = results.filter((result) => result.status === 'rejected')
  assert.equal(fulfilled.length, 1, JSON.stringify(results))
  assert.equal(rejected.length, 1, JSON.stringify(results))
  assert.equal(rejected[0].reason.code, 'JOB_ACTIVE', `${rejected[0].reason.code}: ${rejected[0].reason.message}`)
  assert.equal(rejected[0].reason.status, 409)
  assert.deepEqual(rejected[0].reason.details, { jobId: fulfilled[0].value.jobId })
  assert.equal((await w.db.prepare("select count(*) as n from points_ledger where hold_state = 'active'").get()).n, 1)
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 1)
})

test('a reset while a job is painting ends quietly and leaves no active hold', async (t) => {
  const w = await world(t)
  const { jobId } = await w.create()
  const reached = Promise.withResolvers()
  const release = Promise.withResolvers()
  const running = w.run(jobId, {
    generator: async (request) => {
      reached.resolve()
      await release.promise // the job is painting until the test lets the picture through
      return w.mock(request)
    },
  })
  await reached.promise
  assert.equal((await jobRow(w.db, jobId)).status, 'painting')
  assert.equal(await activeHolds(w.db), 1)

  await resetSeedUser(w.db) // the demo "reset user" button, pressed while the job paints
  release.resolve()
  await assert.doesNotReject(running) // it ends quietly: no error for the caller

  assert.equal((await w.db.prepare("select count(*) as n from points_ledger where hold_state = 'active'").get()).n, 0)
  assert.equal((await w.db.prepare('select count(*) as n from ai_jobs').get()).n, 0)
})
