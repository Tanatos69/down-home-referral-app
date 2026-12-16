import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../app.js'
import { openDb } from '../db/index.js'

const TABLES = [
  'users',
  'points_ledger',
  'blooms_ledger',
  'unlocked_spots',
  'equipped',
  'owned_designs',
  'ai_designs',
  'ai_jobs',
  'chores',
  'xp_ledger',
  'keepsakes',
  'visitors_met',
  'events',
]

// Starts the app on a random port and closes it when the test ends.
async function listen(t, db) {
  const server = createApp(db).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://localhost:${server.address().port}`
}

test('openDb creates every table', () => {
  const db = openDb(':memory:')
  const names = db
    .prepare("select name from sqlite_master where type = 'table'")
    .all()
    .map((row) => row.name)
  for (const table of TABLES) {
    assert.ok(names.includes(table), `missing table ${table}`)
  }
})

test('openDb seeds the mock user', () => {
  const db = openDb(':memory:')
  const users = db.prepare('select * from users').all()
  assert.equal(users.length, 1)
  const [user] = users
  assert.equal(user.first_name, 'Frank')
  assert.equal(user.referral_code, 'FRANK-DH')
  assert.equal(user.total_earned, 350)
  assert.equal(user.point_balance, 350)
  assert.equal(user.blooms, 3)
})

test('opening an existing database file does not seed a second user', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'referral-db-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'test.db')

  openDb(file).close()
  const db = openDb(file)
  assert.equal(db.prepare('select count(*) as n from users').get().n, 1)
})

test('GET /api/me returns the seeded member in the Cottage', async (t) => {
  const db = openDb(':memory:')
  const base = await listen(t, db)

  const res = await fetch(`${base}/api/me`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    id: 1,
    firstName: 'Frank',
    referralCode: 'FRANK-DH',
    pointBalance: 350,
    totalEarned: 350,
    blooms: 3,
    house: 'cottage',
    level: 1,
    xp: 0,
  })
})

test('GET /api/me derives the house from total earned', async (t) => {
  const db = openDb(':memory:')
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
    setEarned.run(earned)
    const me = await (await fetch(`${base}/api/me`)).json()
    assert.equal(me.totalEarned, earned)
    assert.equal(me.house, house, `${earned} points earned`)
  }
})

test('GET /api/me reports xp as the sum of the xp ledger', async (t) => {
  const db = openDb(':memory:')
  const base = await listen(t, db)
  const insert = db.prepare('insert into xp_ledger (user_id, amount, source) values (1, ?, ?)')
  insert.run(20, 'chore')
  insert.run(30, 'reveal')

  const me = await (await fetch(`${base}/api/me`)).json()
  assert.equal(me.xp, 50)
})

test('GET /api/health still works', async (t) => {
  const base = await listen(t, openDb(':memory:'))

  const res = await fetch(`${base}/api/health`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.server, 'ok')
  assert.equal(body.database, 'ok')
  assert.equal(typeof body.sqlite, 'string')
})
