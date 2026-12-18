import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PER_USER_TABLES, openDb } from '../db/index.js'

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

const tableNames = async (db) =>
  (await db.prepare("select table_name from information_schema.tables where table_schema = 'public'").all()).map((row) => row.table_name)

test('openDb creates every table', async () => {
  const db = await openDb(':memory:')
  const names = await tableNames(db)
  for (const table of TABLES) {
    assert.ok(names.includes(table), `missing table ${table}`)
  }
})

test('openDb seeds the mock user', async () => {
  const db = await openDb(':memory:')
  const users = await db.prepare('select * from users').all()
  assert.equal(users.length, 1)
  const [user] = users
  assert.equal(user.first_name, 'Frank')
  assert.equal(user.referral_code, 'FRANK-DH')
  assert.equal(user.total_earned, 350)
  assert.equal(user.point_balance, 350)
  assert.equal(user.blooms, 3)
})

test('openDb gives the seeded member opening ledger rows that add up to the balances', async () => {
  const db = await openDb(':memory:')
  assert.deepEqual(await db.prepare('select kind, amount, hold_state from points_ledger').all(), [
    { kind: 'opening', amount: 350, hold_state: null },
  ])
  assert.deepEqual(await db.prepare('select reason, amount from blooms_ledger').all(), [{ reason: 'opening', amount: 3 }])
})

test('reopening a database folder keeps the balances and does not seed again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'referral-db-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const first = await openDb(dir)
  await first.prepare('update users set point_balance = 550, total_earned = 550, blooms = 13 where id = 1').run()
  await first.close()

  const second = await openDb(dir)
  t.after(() => second.close())
  assert.equal((await second.prepare('select count(*) as n from users').get()).n, 1)
  const user = await second.prepare('select point_balance, total_earned, blooms from users where id = 1').get()
  assert.deepEqual(user, { point_balance: 550, total_earned: 550, blooms: 13 })
  assert.equal((await second.prepare("select count(*) as n from points_ledger where kind = 'opening'").get()).n, 1)
  assert.equal((await second.prepare("select count(*) as n from blooms_ledger where reason = 'opening'").get()).n, 1)
})

test('users cannot hold negative blooms or negative total earned, but the point balance can go below 0', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(db.exec('update users set blooms = -1'), /check constraint/i)
  await assert.rejects(db.exec('update users set total_earned = -1'), /check constraint/i)
  await db.exec('update users set point_balance = -50')
  assert.equal((await db.prepare('select point_balance from users').get()).point_balance, -50)
})

test('PER_USER_TABLES names every table except users, children before parents', async () => {
  const db = await openDb(':memory:')
  const names = (await tableNames(db)).filter((name) => name !== 'users')
  assert.deepEqual(PER_USER_TABLES.map(([table]) => table).sort(), names.sort())
  // A table must be listed before the tables it points to (ai_jobs -> ai_designs, points_ledger).
  const order = PER_USER_TABLES.map(([table]) => table)
  assert.ok(order.indexOf('ai_jobs') < order.indexOf('ai_designs'))
  assert.ok(order.indexOf('ai_jobs') < order.indexOf('points_ledger'))
})

test('a new database has the game_day and base_ref columns on ai_jobs', async () => {
  const db = await openDb(':memory:')
  const columns = (
    await db.prepare("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'ai_jobs'").all()
  ).map((row) => row.column_name)
  assert.ok(columns.includes('game_day'))
  assert.ok(columns.includes('base_ref'))
})
