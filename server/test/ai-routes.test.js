// Tests for the AI routes (server/routes/ai.js, server/routes/gallery.js) and how the yard, equip,
// the demo reset and the static design files behave around them. The generator is injected or the
// mock: no test makes a network call or spends credits.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../app.js'
import { mockGenerate } from '../ai/mock.js'
import { setMockMode } from '../ai/generator.js'
import { openDb } from '../db/index.js'
import { recordOrder } from '../domain/points.js'
import { pickFree } from '../domain/yard.js'
import { MANIFEST, makeAiFiles } from '../test-support/ai-files.js'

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

const okGenerator = (request) => mockGenerate(request, { mode: 'success', delayMs: 0 })

// The app on a random port, with a member who has the Cottage path unlocked and cottage-path-1 on
// show (590 points), the files of a job in a temp folder and, unless `generator` is given, the real
// default generator (the mock, AI_MODE unset).
async function start(t, { generator, useDefaultGenerator = false } = {}) {
  withEnv(t, { AI_MODE: undefined, NODE_ENV: undefined })
  t.after(() => setMockMode('success'))
  const files = await makeAiFiles(t)
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  const calls = []
  const counting = (request, options) => (calls.push(request), (generator ?? okGenerator)(request, options))
  const app = createApp(db, {
    placementsFile: files.placementsFile,
    ai: { designsDir: files.designsDir, publicDir: files.publicDir, ...(useDefaultGenerator ? {} : { generator: counting }) },
  })
  const server = app.listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return { db, app, queue: app.locals.aiQueue, calls, base: `http://localhost:${server.address().port}` }
}

async function send(base, method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const type = res.headers.get('content-type') ?? ''
  return { status: res.status, body: type.includes('json') ? await res.json() : await res.text(), headers: res.headers }
}
const get = (base, path) => send(base, 'GET', path)
const post = (base, path, body = {}, headers = {}) => send(base, 'POST', path, body, headers)
const createJob = (base, key, body = { spotId: 'cottage-path', chips: { colour: 'warm' } }) =>
  post(base, '/api/ai/jobs', body, key === undefined ? {} : { 'Idempotency-Key': key })

const activeHolds = async (db) => (await db.prepare("select count(*) as n from points_ledger where hold_state = 'active'").get()).n
const eventNames = async (db) =>
  (await db.prepare('select name from events order by id').all()).map((e) => e.name).filter((name) => name.startsWith('ai_'))

// ---------- POST /api/ai/jobs ----------

test('POST /api/ai/jobs needs the Idempotency-Key header', async (t) => {
  const { base, db } = await start(t)
  const none = await createJob(base, undefined)
  assert.equal(none.status, 400)
  assert.equal(none.body.code, 'NO_IDEMPOTENCY_KEY')
  assert.equal(typeof none.body.error, 'string')
  assert.equal((await createJob(base, '')).status, 400)
  assert.equal((await createJob(base, 'x'.repeat(201))).status, 400)
  assert.equal(await activeHolds(db), 0)
})

test('POST /api/ai/jobs queues a job, holds the price, and the job becomes ready with a public id', async (t) => {
  const { base, db, queue } = await start(t)
  const created = await createJob(base, 'tap-1')
  assert.equal(created.status, 200)
  assert.equal(typeof created.body.jobId, 'string')
  assert.equal(created.body.status, 'queued')
  assert.equal(created.body.me.pointBalance, 590)
  assert.equal(created.body.me.availablePoints, 490, 'the price is held at once')

  await queue.idle()
  const done = await get(base, `/api/ai/jobs/${created.body.jobId}`)
  assert.equal(done.status, 200)
  assert.equal(done.body.jobId, created.body.jobId)
  assert.equal(done.body.status, 'ready')
  assert.equal(done.body.refunded, false)
  assert.equal(done.body.spotId, 'cottage-path')
  assert.equal(typeof done.body.designId, 'number')
  assert.match(done.body.publicId, /^DH-COTTAGE-[A-Z]+-\d{6}$/)
  assert.match(done.body.designRef, /^ai:[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.equal(done.body.design.ref, done.body.designRef)
  assert.equal(done.body.design.publicId, done.body.publicId)
  assert.equal(done.body.freeRetryAvailable, true)
  assert.equal(done.body.me.pointBalance, 490)
  assert.equal(done.body.me.availablePoints, 490)
  assert.equal(await activeHolds(db), 0)

  // The design's pictures are served.
  const thumb = await fetch(`${base}${done.body.design.files.thumb}`)
  assert.equal(thumb.status, 200)
  assert.match(thumb.headers.get('content-type'), /webp/)
  const big = await fetch(`${base}${done.body.design.files.webp1536}`)
  assert.equal(big.status, 200)
})

test('Review focus 1: the same Idempotency-Key twice is one job and one hold, and one generation', async (t) => {
  const { base, db, queue, calls } = await start(t)
  const [first, second] = await Promise.all([createJob(base, 'double-tap'), createJob(base, 'double-tap')])
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(second.body.jobId, first.body.jobId)
  assert.equal(await activeHolds(db), 1)
  assert.equal((await db.prepare('select count(*) as n from ai_jobs').get()).n, 1)

  await queue.idle()
  assert.equal(calls.length, 1)
  const again = await createJob(base, 'double-tap') // a retry of the flaky request after it finished
  assert.equal(again.body.jobId, first.body.jobId)
  assert.equal(again.body.status, 'ready')
  assert.equal(calls.length, 1)
  assert.equal((await db.prepare("select count(*) as n from points_ledger where kind = 'ai_hold'").get()).n, 1)
  assert.equal(again.body.me.pointBalance, 490)
})

test('errors are { error, code } with the status each code means', async (t) => {
  const { base, db } = await start(t)
  const court = await createJob(base, 'k1', { spotId: 'estate-court', chips: { colour: 'warm' } })
  assert.deepEqual([court.status, court.body.code], [403, 'NOT_ALLOWED'])
  assert.equal(typeof court.body.error, 'string')

  const bad = await createJob(base, 'k2', { spotId: 'cottage-path', chips: { colour: 'neon' } })
  assert.deepEqual([bad.status, bad.body.code], [400, 'BAD_CHIP'])
  assert.equal((await createJob(base, 'k3', { spotId: 'nowhere', chips: { colour: 'warm' } })).status, 404)
  assert.equal((await post(base, '/api/ai/jobs', undefined, { 'Idempotency-Key': 'k4' })).status, 400)

  const first = await createJob(base, 'k5')
  assert.equal(first.status, 200)
  const active = await createJob(base, 'k6')
  assert.deepEqual([active.status, active.body.code], [409, 'JOB_ACTIVE'])
  assert.equal(active.body.jobId, first.body.jobId, 'tells the client which job is running')

  await db.exec("update ai_jobs set status = 'failed'")
  await db.exec('update users set point_balance = 50')
  const poor = await createJob(base, 'k7')
  assert.deepEqual([poor.status, poor.body.code], [409, 'INSUFFICIENT_POINTS'])

  await db.exec('update users set point_balance = 5000')
  const { game_day } = await db.prepare('select game_day from ai_jobs').get()
  for (const n of [1, 2, 3]) {
    await db.prepare("insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, game_day) values (?, 1, 'cottage-path', ?, 'ready', ?)").run(`x${n}`, `x${n}`, game_day)
  }
  const limit = await createJob(base, 'k8')
  assert.deepEqual([limit.status, limit.body.code], [429, 'DAILY_LIMIT'])
})

test('a free retry through the route: retryOf, no new hold, one per paid job', async (t) => {
  const { base, db, queue } = await start(t)
  const paid = await createJob(base, 'p1')
  await queue.idle()
  const retry = await createJob(base, 'r1', { retryOf: paid.body.jobId })
  assert.equal(retry.status, 200)
  assert.equal(retry.body.me.availablePoints, 490, 'nothing held for a retry')
  await queue.idle()
  const done = await get(base, `/api/ai/jobs/${retry.body.jobId}`)
  assert.equal(done.body.status, 'ready')
  assert.equal(done.body.paid, false)
  assert.equal(done.body.retryOf, paid.body.jobId)
  assert.equal(done.body.me.pointBalance, 490)
  assert.equal(done.body.freeRetryAvailable, false)
  assert.equal((await get(base, `/api/ai/jobs/${paid.body.jobId}`)).body.freeRetryAvailable, false)

  const second = await createJob(base, 'r2', { retryOf: paid.body.jobId })
  assert.deepEqual([second.status, second.body.code], [403, 'NOT_ALLOWED'])
  assert.deepEqual(await eventNames(db), ['ai_job_start', 'ai_job_success', 'ai_retry', 'ai_job_success'])
})

// ---------- GET /api/ai/jobs/:id ----------

test('GET /api/ai/jobs/:id is a 404 for a job that does not exist or belongs to someone else', async (t) => {
  const { base, db } = await start(t)
  assert.equal((await get(base, '/api/ai/jobs/no-such-job')).status, 404)
  await db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  await db.exec("insert into ai_jobs (id, user_id, spot_id, idempotency_key) values ('theirs', 2, 'cottage-path', 'k')")
  assert.equal((await get(base, '/api/ai/jobs/theirs')).status, 404)
})

test('GET /api/ai/jobs/:id shows a queued job as queued, and a failed one as refunded with its error code', async (t) => {
  const { base, queue } = await start(t, { generator: (request) => mockGenerate(request, { mode: 'fail', delayMs: 0 }) })
  const created = await createJob(base, 'f1')
  const waiting = await get(base, `/api/ai/jobs/${created.body.jobId}`)
  assert.ok(['queued', 'sending', 'painting', 'finishing', 'fitting', 'failed'].includes(waiting.body.status))
  await queue.idle()
  const failed = await get(base, `/api/ai/jobs/${created.body.jobId}`)
  assert.equal(failed.body.status, 'failed')
  assert.equal(failed.body.refunded, true)
  assert.equal(failed.body.error, 'HTTP_500')
  assert.equal('designId' in failed.body, false)
  assert.equal(failed.body.me.pointBalance, 590)
  assert.equal(failed.body.me.availablePoints, 590)
})

test('GET /api/ai/jobs/:id fails and refunds a job that has been stuck for over 90 s', async (t) => {
  const { base, db } = await start(t, { generator: () => new Promise(() => {}) })
  const created = await createJob(base, 's1')
  await db.exec("update ai_jobs set status = 'painting', updated_at = to_char(timezone('utc', now()) - interval '120 seconds', 'YYYY-MM-DD HH24:MI:SS')")
  const stuck = await get(base, `/api/ai/jobs/${created.body.jobId}`)
  assert.equal(stuck.body.status, 'failed')
  assert.equal(stuck.body.refunded, true)
  assert.equal(stuck.body.me.availablePoints, 590)
  assert.equal(await activeHolds(db), 0)
})

// ---------- GET /api/ai/jobs/active ----------

test('GET /api/ai/jobs/active gives the job that is not over, or null (a reload finds a running job again)', async (t) => {
  const { base, db } = await start(t, { generator: () => new Promise(() => {}) })
  const none = await get(base, '/api/ai/jobs/active')
  assert.deepEqual([none.status, none.body], [200, { job: null }])

  const created = await createJob(base, 'a1')
  // The queue starts the job in the background. Each step is a few database round trips, so wait
  // until it reaches 'painting' (the generator never finishes here, so that state holds).
  for (let i = 0; i < 150; i++) {
    const row = await db.prepare('select status from ai_jobs where id = ?').get(created.body.jobId)
    if (row.status === 'painting') break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const active = await get(base, '/api/ai/jobs/active')
  assert.equal(active.status, 200)
  assert.equal(active.body.job.jobId, created.body.jobId)
  assert.ok(['queued', 'sending', 'painting'].includes(active.body.job.status), active.body.job.status)
  assert.equal(active.body.job.spotId, 'cottage-path')
  assert.deepEqual(active.body.job.chips, { colour: 'warm' })
  assert.equal(active.body.job.paid, true)
  assert.equal(active.body.job.me.availablePoints, 490, 'the held price shows')
  // Same shape as GET /api/ai/jobs/:id.
  assert.deepEqual(active.body.job, (await get(base, `/api/ai/jobs/${created.body.jobId}`)).body)

  // Another member's job is not mine; a job that is over is not active.
  await db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  await db.exec("insert into ai_jobs (id, user_id, spot_id, idempotency_key, status) values ('theirs', 2, 'cottage-path', 'k', 'painting')")
  assert.equal((await get(base, '/api/ai/jobs/active')).body.job.jobId, created.body.jobId)
  await db.exec("update ai_jobs set status = 'ready' where id = '" + created.body.jobId + "'")
  assert.deepEqual((await get(base, '/api/ai/jobs/active')).body, { job: null })
})

test('GET /api/ai/jobs/active fails a job that has been stuck for over 90 s instead of showing it', async (t) => {
  const { base, db } = await start(t, { generator: () => new Promise(() => {}) })
  const created = await createJob(base, 'a2')
  await db.exec("update ai_jobs set status = 'painting', updated_at = to_char(timezone('utc', now()) - interval '120 seconds', 'YYYY-MM-DD HH24:MI:SS')")
  assert.deepEqual((await get(base, '/api/ai/jobs/active')).body, { job: null })
  assert.equal((await get(base, `/api/ai/jobs/${created.body.jobId}`)).body.status, 'failed')
  assert.equal(await activeHolds(db), 0)
})

test('GET /api/ai/jobs/active also gives the newest ready design that has not been kept, retried or hidden', async (t) => {
  const { base, db, queue } = await start(t)
  const active = async () => (await get(base, '/api/ai/jobs/active')).body.job
  assert.equal(await active(), null)

  // A ready design nobody has decided on is still offered (Keep, and the free retry).
  const first = await oneDesign(base, queue, 'u1')
  const offered = await active()
  assert.equal(offered.jobId, first.jobId)
  assert.equal(offered.status, 'ready')
  assert.equal(offered.freeRetryAvailable, true)
  assert.equal(offered.design.ref, first.designRef)
  assert.equal(offered.me.availablePoints, 490)

  // The free retry settles the first one; its own result is the one waiting now (it cannot be retried).
  const retry = await createJob(base, 'u2', { retryOf: first.jobId })
  await queue.idle()
  const second = await active()
  assert.equal(second.jobId, retry.body.jobId)
  assert.equal(second.freeRetryAvailable, false)

  // Keeping it (putting it on show) ends the offer, and so do hiding and an older design: only the newest ready
  // job is ever offered.
  await post(base, '/api/yard/equip', { spotId: 'cottage-path', designRef: second.designRef })
  assert.equal(await active(), null, 'kept')
  await db.exec('update users set point_balance = 5000')
  const third = await oneDesign(base, queue, 'u3')
  assert.equal((await active()).jobId, third.jobId)
  await post(base, `/api/gallery/${encodeURIComponent(third.designRef)}/hide`)
  assert.equal(await active(), null, 'hidden')
  assert.equal((await db.prepare("select count(*) as n from ai_jobs where status = 'ready'").get()).n, 3)

  // A running job comes first.
  await db.exec("update ai_jobs set status = 'painting' where id = '" + third.jobId + "'")
  assert.equal((await active()).jobId, third.jobId)
})

// ---------- POST /api/ai/mock-mode ----------

test('POST /api/ai/mock-mode switches what the default mock does: fail refunds, success pays', async (t) => {
  const { base, queue } = await start(t, { useDefaultGenerator: true })
  const failMode = await post(base, '/api/ai/mock-mode', { mode: 'fail' })
  assert.deepEqual([failMode.status, failMode.body], [200, { mode: 'fail' }])
  const failing = await createJob(base, 'm1')
  await queue.idle()
  const failed = await get(base, `/api/ai/jobs/${failing.body.jobId}`)
  assert.equal(failed.body.status, 'failed')
  assert.equal(failed.body.refunded, true)
  assert.equal(failed.body.me.pointBalance, 590)

  assert.deepEqual((await post(base, '/api/ai/mock-mode', { mode: 'success' })).body, { mode: 'success' })
  const working = await createJob(base, 'm2')
  await queue.idle()
  const done = await get(base, `/api/ai/jobs/${working.body.jobId}`)
  assert.equal(done.body.status, 'ready')
  assert.equal(done.body.me.pointBalance, 490)
})

test('GET /api/ai/mock-mode tells the mode that is set, and is a 404 in production or in live mode', async (t) => {
  const { base } = await start(t)
  assert.deepEqual((await get(base, '/api/ai/mock-mode')).body, { mode: 'success' })
  await post(base, '/api/ai/mock-mode', { mode: 'timeout' })
  assert.deepEqual((await get(base, '/api/ai/mock-mode')).body, { mode: 'timeout' })

  process.env.NODE_ENV = 'production'
  assert.equal((await get(base, '/api/ai/mock-mode')).status, 404)
  delete process.env.NODE_ENV
  process.env.AI_MODE = 'live'
  assert.equal((await get(base, '/api/ai/mock-mode')).status, 404)
})

test('POST /api/ai/mock-mode refuses a bad mode (400) and is a 404 in production or in live mode', async (t) => {
  const { base } = await start(t)
  for (const body of [{ mode: 'explode' }, {}, { mode: 7 }]) {
    const res = await post(base, '/api/ai/mock-mode', body)
    assert.equal(res.status, 400, JSON.stringify(body))
  }
  assert.equal((await post(base, '/api/ai/mock-mode', undefined)).status, 400)

  process.env.NODE_ENV = 'production'
  assert.equal((await post(base, '/api/ai/mock-mode', { mode: 'fail' })).status, 404)
  delete process.env.NODE_ENV

  process.env.AI_MODE = 'live'
  assert.equal((await post(base, '/api/ai/mock-mode', { mode: 'fail' })).status, 404)
})

// ---------- the yard, equip and the gallery ----------

async function oneDesign(base, queue, key = 'g1') {
  const created = await createJob(base, key)
  await queue.idle()
  return (await get(base, `/api/ai/jobs/${created.body.jobId}`)).body
}

const pathSpot = (yard) => yard.scenes[0].spots.find((spot) => spot.spotId === 'cottage-path')

test('the yard lists the new design, and keeping it (equip) puts it on show and logs ai_keep', async (t) => {
  const { base, db, queue } = await start(t)
  const job = await oneDesign(base, queue)

  const yard = (await get(base, '/api/yard/cottage')).body
  assert.equal(pathSpot(yard).equipped, 'cottage-path-1', 'a finished job is not put on show by itself')
  assert.deepEqual(pathSpot(yard).owned, ['cottage-path-1', job.designRef])
  assert.deepEqual(pathSpot(yard).aiDesigns, [job.design])

  const kept = await post(base, '/api/yard/equip', { spotId: 'cottage-path', designRef: job.designRef })
  assert.equal(kept.status, 200)
  assert.equal(pathSpot(kept.body).equipped, job.designRef)
  assert.deepEqual((await eventNames(db)).slice(-2), ['ai_job_success', 'ai_keep'])
})

test('GET /api/gallery lists the AI designs (newest first) and the standard designs the member owns', async (t) => {
  const { base, db, queue } = await start(t)
  await db.exec('update users set point_balance = 5000')
  const first = await oneDesign(base, queue, 'g1')
  const second = await oneDesign(base, queue, 'g2')

  const { status, body } = await get(base, '/api/gallery')
  assert.equal(status, 200)
  assert.deepEqual(body.map((item) => item.kind), ['ai', 'ai', 'standard'])
  const [newer, older, standard] = body
  assert.equal(newer.id, second.designRef)
  assert.equal(older.id, first.designRef)
  assert.deepEqual(Object.keys(newer).sort(), ['createdAt', 'hidden', 'id', 'kind', 'publicId', 'spotId', 'thumb'])
  assert.equal(newer.publicId, second.publicId)
  assert.match(newer.publicId, /^DH-COTTAGE-PATH-\d{6}$/)
  assert.equal(newer.spotId, 'cottage-path')
  assert.equal(newer.thumb, second.design.files.thumb)
  assert.equal(newer.hidden, false)
  assert.match(newer.createdAt, /^\d{4}-\d{2}-\d{2}/)

  const option = MANIFEST.options.find((candidate) => candidate.id === 'cottage-path-1')
  assert.deepEqual(Object.keys(standard).sort(), ['createdAt', 'hidden', 'id', 'kind', 'publicId', 'spotId', 'thumb'])
  assert.equal(standard.id, 'cottage-path-1')
  assert.equal(standard.publicId, null)
  assert.equal(standard.spotId, 'cottage-path')
  assert.equal(standard.thumb, option.files.thumb)
  assert.equal(standard.hidden, false)
})

test('POST /api/gallery/:id/hide hides a design: the gallery shows hidden: true and the yard drops it', async (t) => {
  const { base, queue } = await start(t)
  const job = await oneDesign(base, queue)
  await post(base, '/api/yard/equip', { spotId: 'cottage-path', designRef: job.designRef })

  const hidden = await post(base, `/api/gallery/${encodeURIComponent(job.designRef)}/hide`)
  assert.equal(hidden.status, 200)
  assert.equal(hidden.body.house, 'cottage', 'answers with the yard of the spot, like the other POSTs')
  assert.equal(pathSpot(hidden.body).equipped, 'cottage-path-1', 'falls back to the standard design')
  assert.deepEqual(pathSpot(hidden.body).owned, ['cottage-path-1'])
  assert.deepEqual(pathSpot(hidden.body).aiDesigns, [])
  assert.equal(typeof hidden.body.me.pointBalance, 'number')

  const gallery = (await get(base, '/api/gallery')).body
  assert.equal(gallery.find((item) => item.id === job.designRef).hidden, true)
  assert.equal(gallery.find((item) => item.id === 'cottage-path-1').hidden, false)

  const equip = await post(base, '/api/yard/equip', { spotId: 'cottage-path', designRef: job.designRef })
  assert.equal(equip.status, 409)
  assert.equal(equip.body.code, 'DESIGN_HIDDEN')
  assert.equal((await post(base, `/api/gallery/${encodeURIComponent(job.designRef)}/hide`)).status, 200, 'hiding twice is harmless')
})

test('POST /api/gallery/:id/hide is a 404 for an unknown design, a standard one or another member\'s', async (t) => {
  const { base, db } = await start(t)
  assert.equal((await post(base, '/api/gallery/ai:NOSUCHDESIGN/hide')).status, 404)
  assert.equal((await post(base, '/api/gallery/cottage-path-1/hide')).status, 404)
  await db.exec("insert into users (id, first_name, referral_code) values (2, 'Ann', 'ANN-DH')")
  await db.exec(
    `insert into ai_designs (ulid, public_id, owner_id, spot_id, sha256, files, params)
     values ('THEIRS', 'DH-COTTAGE-PATH-000099', 2, 'cottage-path', 'abc', '{}', '{}')`,
  )
  assert.equal((await post(base, '/api/gallery/ai:THEIRS/hide')).status, 404)
  assert.equal((await db.prepare("select hidden from ai_designs where ulid = 'THEIRS'").get()).hidden, 0)
})

test('POST /api/demo/reset clears the member\'s jobs and AI designs', async (t) => {
  const { base, db, queue } = await start(t)
  await oneDesign(base, queue)
  assert.equal((await db.prepare('select count(*) as n from ai_designs').get()).n, 1)
  const reset = await post(base, '/api/demo/reset')
  assert.equal(reset.status, 200)
  assert.equal((await db.prepare('select count(*) as n from ai_designs').get()).n, 0)
  assert.equal((await db.prepare('select count(*) as n from ai_jobs').get()).n, 0)
  assert.equal((await db.prepare("select count(*) as n from owned_designs where source = 'ai'").get()).n, 0)
  assert.equal(reset.body.me.pointBalance, 350)
})

test('the app exposes its job queue for the server start-up (app.locals.aiQueue)', async (t) => {
  const { app } = await start(t)
  assert.equal(typeof app.locals.aiQueue.enqueue, 'function')
  assert.equal(typeof app.locals.aiQueue.resume, 'function')
  assert.equal(typeof app.locals.aiQueue.idle, 'function')
})
