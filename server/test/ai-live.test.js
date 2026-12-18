// What is different about a job when the real Seedream makes the picture (AI_MODE=live): it gets
// longer before it times out, and a failure records why. No test here makes a network call: every
// generator and every fetch is a stub.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createJob, recoverStaleJobs, runJob } from '../ai/jobs.js'
import { SeedreamError, generateImage } from '../ai/seedream.js'
import { openDb } from '../db/index.js'
import { recordOrder } from '../domain/points.js'
import { pickFree } from '../domain/yard.js'
import { makeAiFiles } from '../test-support/ai-files.js'

const FOUR_MINUTES = 240_000

function live(t) {
  const previous = process.env.AI_MODE
  t.after(() => {
    if (previous === undefined) delete process.env.AI_MODE
    else process.env.AI_MODE = previous
  })
  process.env.AI_MODE = 'live'
}

async function world(t) {
  const { publicDir, placementsFile, designsDir } = await makeAiFiles(t)
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  const { jobId } = await createJob(db, 1, { spotId: 'cottage-path', chips: { colour: 'warm' }, idempotencyKey: 'k1' })
  return {
    db,
    jobId,
    job: () => db.prepare('select * from ai_jobs where id = ?').get(jobId),
    run: (generator) => runJob(db, jobId, { generator, publicDir, placementsFile, designsDir }),
  }
}

test('a live job is given 4 minutes, not 90 seconds: the upload alone can take 30', async (t) => {
  live(t)
  const w = await world(t)
  const called = Promise.withResolvers()
  let signal
  const generator = (request, options) => {
    signal = options.signal
    called.resolve()
    return new Promise(() => {})
  }

  t.mock.timers.enable({ apis: ['setTimeout'] })
  const running = w.run(generator)
  await called.promise

  t.mock.timers.tick(FOUR_MINUTES - 1)
  assert.equal(signal.aborted, false, 'still waiting just before 4 minutes')
  t.mock.timers.tick(1)
  await running

  assert.equal((await w.job()).status, 'failed')
  assert.equal((await w.job()).error, 'TIMEOUT')
})

test('the stale-job check, which runs on every poll, leaves a live job alone for the same 4 minutes', async (t) => {
  live(t)
  const w = await world(t)
  const now = new Date()
  const paintingSince = (seconds) =>
    w.db
      .prepare("update ai_jobs set status = 'painting', updated_at = ? where id = ?")
      .run(new Date(now.getTime() - seconds * 1000).toISOString().slice(0, 19).replace('T', ' '), w.jobId)

  await paintingSince(180)
  assert.deepEqual(await recoverStaleJobs(w.db, now), [])
  assert.equal((await w.job()).status, 'painting')

  await paintingSince(250)
  assert.deepEqual(await recoverStaleJobs(w.db, now), [w.jobId])
})

test('the Seedream client waits 4 minutes too', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ b64_json: 'aGk=' }] }) })
  await generateImage({ prompt: 'p' }, { fetchImpl, apiKey: 'test-key', userId: 1 })
  assert.deepEqual(timeout.mock.calls.map((call) => call.arguments), [[FOUR_MINUTES]])
})

test('a failed job records what Seedream said and which step it was on', async (t) => {
  const w = await world(t)
  const message = 'Seedream HTTP_400 (InvalidParameter: size is not supported)'
  await w.run(async () => {
    throw new SeedreamError('HTTP_400', message, 400)
  })

  const event = await w.db.prepare("select data from events where name = 'ai_job_fail'").get()
  const data = JSON.parse(event.data)
  assert.equal(data.error, 'HTTP_400')
  assert.equal(data.detail, message)
  assert.equal(data.stage, 'painting')
})

test('a connection failure says why, not only "fetch failed"', async () => {
  const key = 'ark-secret-key-0123456789'
  const fetchImpl = async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }) })
  }
  const error = await generateImage({ prompt: 'p' }, { fetchImpl, apiKey: key, userId: 1 }).catch((e) => e)
  assert.equal(error.code, 'NETWORK')
  assert.match(error.message, /fetch failed/)
  assert.match(error.message, /ECONNRESET/)
  assert.ok(!error.message.includes(key))
})
