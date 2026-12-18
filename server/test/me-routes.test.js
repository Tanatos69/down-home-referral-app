// GET /api/me and GET /api/health: the member as the client sees them, and whether the database answers.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../app.js'
import { openDb } from '../db/index.js'

// Starts the app on a random port and closes it when the test ends.
async function listen(t, db) {
  const server = createApp(db).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://localhost:${server.address().port}`
}

test('GET /api/me returns the seeded member in the Cottage', async (t) => {
  const db = await openDb(':memory:')
  const base = await listen(t, db)

  const res = await fetch(`${base}/api/me`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    id: 1,
    firstName: 'Frank',
    referralCode: 'FRANK-DH',
    pointBalance: 350,
    availablePoints: 350,
    totalEarned: 350,
    blooms: 3,
    house: 'cottage',
    level: 1,
    xp: 0,
  })
})

test('GET /api/me derives the house from total earned', async (t) => {
  const db = await openDb(':memory:')
  const base = await listen(t, db)
  const setEarned = db.prepare('update users set total_earned = ? where id = 1')

  const cases = [
    [0, 'cottage'],
    [399, 'cottage'],
    [400, 'farmhouse'],
    [1899, 'farmhouse'],
    [1900, 'manor'],
    [8999, 'manor'],
    [9000, 'estate'],
  ]
  for (const [earned, house] of cases) {
    await setEarned.run(earned)
    const me = await (await fetch(`${base}/api/me`)).json()
    assert.equal(me.totalEarned, earned)
    assert.equal(me.house, house, `${earned} points earned`)
  }
})

test('GET /api/me reports xp as the sum of the xp ledger', async (t) => {
  const db = await openDb(':memory:')
  const base = await listen(t, db)
  const insert = db.prepare('insert into xp_ledger (user_id, amount, source) values (1, ?, ?)')
  await insert.run(20, 'chore')
  await insert.run(30, 'reveal')

  const me = await (await fetch(`${base}/api/me`)).json()
  assert.equal(me.xp, 50)
})

test('GET /api/me reports availablePoints as the balance minus active holds', async (t) => {
  const db = await openDb(':memory:')
  const base = await listen(t, db)
  await db.prepare("insert into points_ledger (user_id, kind, amount, hold_state, ref) values (1, 'ai_hold', 100, 'active', 'job-1')").run()
  await db.prepare("insert into points_ledger (user_id, kind, amount, hold_state, ref) values (1, 'ai_hold', 60, 'released', 'job-2')").run()

  const me = await (await fetch(`${base}/api/me`)).json()
  assert.equal(me.pointBalance, 350)
  assert.equal(me.availablePoints, 250)
})

test('GET /api/health says server ok and database ok', async (t) => {
  const base = await listen(t, await openDb(':memory:'))

  const res = await fetch(`${base}/api/health`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { server: 'ok', database: 'ok' })
})

test('GET /api/health answers 503 with database down when the database does not answer', async (t) => {
  const db = await openDb(':memory:')
  const broken = { ...db, prepare: () => ({ get: async () => { throw new Error('connection timeout') } }) }
  const base = await listen(t, broken)

  const res = await fetch(`${base}/api/health`)
  assert.equal(res.status, 503)
  assert.deepEqual(await res.json(), { server: 'ok', database: 'down' })
})
