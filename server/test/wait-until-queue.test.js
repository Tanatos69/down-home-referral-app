// createWaitUntilQueue (server/ai/queue.js): the queue Vercel uses. A job runs inside waitUntil, which keeps
// the function alive after it has answered the request.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWaitUntilQueue } from '../ai/queue.js'
import { openDb } from '../db/index.js'

const noJob = { generator: async () => assert.fail('no job should run') }

test('enqueue hands the job to waitUntil as a Promise and returns at once', async () => {
  const db = await openDb(':memory:')
  const handed = []
  const queue = createWaitUntilQueue(db, noJob, { waitUntil: (promise) => handed.push(promise) })

  assert.equal(queue.enqueue('no-such-job'), undefined)
  assert.equal(handed.length, 1)
  assert.ok(handed[0] instanceof Promise, 'waitUntil needs a Promise, not a function')
  await handed[0] // a job that does not exist ends quietly
})

test('idle waits for the jobs that are running and resume has nothing to put back', async () => {
  const db = await openDb(':memory:')
  const handed = []
  const queue = createWaitUntilQueue(db, noJob, { waitUntil: (promise) => handed.push(promise) })
  queue.enqueue('a')
  queue.enqueue('b')
  await queue.idle()
  assert.equal(handed.length, 2)
  assert.deepEqual(await queue.resume(), [])
})
