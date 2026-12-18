// The Vercel entry (server/vercel.js) and vercel.json: one boot per instance, a failed boot is retried, and the
// function's time limit stays above the job timeout.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { AI_RULES } from '../../shared/ai.config.js'
import { openDb } from '../db/index.js'
import { createHandler } from '../vercel.js'

const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))

async function serve(t, handler) {
  const server = createServer(handler).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://localhost:${server.address().port}`
}

test('the handler boots once and serves /api/health and /api/me from the starter state', async (t) => {
  const sharedDb = await openDb(':memory:')
  let opened = 0
  const base = await serve(t, createHandler({ openDb: async () => (opened++, sharedDb) }))

  const health = await fetch(`${base}/api/health`)
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { server: 'ok', database: 'ok' })

  const me = await (await fetch(`${base}/api/me`)).json()
  assert.equal(me.pointBalance, 350)
  assert.equal(me.blooms, 0, 'the starter order opened the Cottage spots')
  assert.equal(opened, 1, 'the second request reused the app')
})

test('a boot that fails answers 503, is not kept, and the next request starts again', async (t) => {
  const sharedDb = await openDb(':memory:')
  let attempts = 0
  const base = await serve(
    t,
    createHandler({
      openDb: async () => {
        if (++attempts === 1) throw new Error('database unreachable')
        return sharedDb
      },
    }),
  )

  const failed = await fetch(`${base}/api/health`)
  assert.equal(failed.status, 503)
  assert.equal((await failed.json()).database, 'down')

  const retried = await fetch(`${base}/api/health`)
  assert.equal(retried.status, 200)
  assert.equal(attempts, 2)
})

test('vercel.json: /api goes to the function, which may run longer than a live job and ships its files', () => {
  assert.deepEqual(config.rewrites, [{ source: '/api/(.*)', destination: '/api' }])
  const fn = config.functions['api/index.js']
  assert.ok(fn.maxDuration * 1000 > AI_RULES.liveTimeoutMs, 'the function must outlive the job timeout so a job fails and refunds itself')
  assert.ok(fn.maxDuration <= 300, 'the Hobby plan allows 300 seconds at most')
  for (const needed of ['public/exterior/**', 'shared/*.json', 'server/db/schema.sql']) {
    assert.ok(fn.includeFiles.includes(needed), `includeFiles must name ${needed}`)
  }
})

test('api/index.js re-exports the handler', async () => {
  const entry = await import('../../api/index.js')
  assert.equal(typeof entry.default, 'function')
})
