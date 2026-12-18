// The whole AI route with the Vercel queue: POST /api/ai/jobs answers at once, the job runs inside the
// promise handed to waitUntil, and a later GET shows the finished design. No network, no credits.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { mockGenerate } from '../ai/mock.js'
import { createWaitUntilQueue } from '../ai/queue.js'
import { createApp } from '../app.js'
import { openDb } from '../db/index.js'
import { recordOrder } from '../domain/points.js'
import { pickFree } from '../domain/yard.js'
import { makeAiFiles } from '../test-support/ai-files.js'

test('a job created through the route runs in waitUntil and ends ready, with its price charged once', async (t) => {
  const files = await makeAiFiles(t)
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120) // 590 points, the Cottage path unlocked
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')

  const handed = []
  const queue = createWaitUntilQueue(
    db,
    {
      generator: (request) => mockGenerate(request, { mode: 'success', delayMs: 0 }),
      designsDir: files.designsDir,
      publicDir: files.publicDir,
      placementsFile: files.placementsFile,
    },
    { waitUntil: (promise) => handed.push(promise) },
  )
  const server = createApp(db, { placementsFile: files.placementsFile, ai: { queue, designsDir: files.designsDir, publicDir: files.publicDir } }).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  const base = `http://localhost:${server.address().port}`

  const created = await fetch(`${base}/api/ai/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': 'wu-1' },
    body: JSON.stringify({ spotId: 'cottage-path', chips: { colour: 'warm' } }),
  })
  const { jobId, status, me } = await created.json()
  assert.equal(created.status, 200)
  assert.equal(status, 'queued')
  assert.equal(me.availablePoints, 490, 'the price is held at once')
  assert.equal(handed.length, 1, 'the job was handed to waitUntil')

  await handed[0]
  const done = await (await fetch(`${base}/api/ai/jobs/${jobId}`)).json()
  assert.equal(done.status, 'ready')
  assert.equal(done.me.pointBalance, 490)
  assert.equal(done.me.availablePoints, 490)
  const thumb = await fetch(`${base}${done.design.files.thumb}`)
  assert.equal(thumb.status, 200)

  // The same key again returns the same job and hands nothing more to waitUntil.
  const again = await fetch(`${base}/api/ai/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': 'wu-1' },
    body: JSON.stringify({ spotId: 'cottage-path', chips: { colour: 'warm' } }),
  })
  assert.equal((await again.json()).jobId, jobId)
  assert.equal(handed.length, 1)
})
