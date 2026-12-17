import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../app.js'
import { DatabaseSync } from 'node:sqlite'
import { PER_USER_TABLES, ensureColumn, openDb, transaction } from '../db/index.js'
import { recordOrder } from '../domain/points.js'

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

test('openDb gives the seeded member opening ledger rows that add up to the balances', () => {
  const db = openDb(':memory:')
  assert.deepEqual(db.prepare('select kind, amount, hold_state from points_ledger').all().map((r) => ({ ...r })), [
    { kind: 'opening', amount: 350, hold_state: null },
  ])
  assert.deepEqual(db.prepare('select reason, amount from blooms_ledger').all().map((r) => ({ ...r })), [
    { reason: 'opening', amount: 3 },
  ])
})

test('reopening a database file keeps the balances and does not seed again', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'referral-db-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'test.db')

  const first = openDb(file)
  recordOrder(first, 1, 100) // 350 -> 550 points, 3 -> 13 blooms
  first.close()

  const second = openDb(file)
  t.after(() => second.close())
  assert.equal(second.prepare('select count(*) as n from users').get().n, 1)
  const user = second.prepare('select point_balance, total_earned, blooms from users where id = 1').get()
  assert.deepEqual({ ...user }, { point_balance: 550, total_earned: 550, blooms: 13 })
  assert.equal(second.prepare("select count(*) as n from points_ledger where kind = 'opening'").get().n, 1)
  assert.equal(second.prepare("select count(*) as n from blooms_ledger where reason = 'opening'").get().n, 1)
})

test('users cannot hold negative blooms or negative total earned, but the point balance can go below 0', () => {
  const db = openDb(':memory:')
  assert.throws(() => db.exec('update users set blooms = -1'), /CHECK constraint failed/)
  assert.throws(() => db.exec('update users set total_earned = -1'), /CHECK constraint failed/)
  db.exec('update users set point_balance = -50')
  assert.equal(db.prepare('select point_balance from users').get().point_balance, -50)
})

test('PER_USER_TABLES names every table except users, children before parents', () => {
  const db = openDb(':memory:')
  const names = db
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name != 'users'")
    .all()
    .map((row) => row.name)
  assert.deepEqual(PER_USER_TABLES.map(([table]) => table).sort(), names.sort())
  // A table must be listed before the tables it points to (ai_jobs -> ai_designs, points_ledger).
  const order = PER_USER_TABLES.map(([table]) => table)
  assert.ok(order.indexOf('ai_jobs') < order.indexOf('ai_designs'))
  assert.ok(order.indexOf('ai_jobs') < order.indexOf('points_ledger'))
})

test('transaction commits when the function returns and rolls back when it throws', () => {
  const db = openDb(':memory:')
  const setBlooms = (n) => db.prepare('update users set blooms = ? where id = 1').run(n)
  const blooms = () => db.prepare('select blooms from users where id = 1').get().blooms

  assert.equal(transaction(db, () => (setBlooms(7), 'done')), 'done')
  assert.equal(blooms(), 7)

  assert.throws(
    () =>
      transaction(db, () => {
        setBlooms(99)
        throw new Error('boom')
      }),
    /boom/,
  )
  assert.equal(blooms(), 7)
  assert.equal(db.isTransaction, false)
})

test('transaction joins one that is already open, so the outer one decides', () => {
  const db = openDb(':memory:')
  const blooms = () => db.prepare('select blooms from users where id = 1').get().blooms
  assert.throws(() =>
    transaction(db, () => {
      transaction(db, () => db.prepare('update users set blooms = 50 where id = 1').run())
      throw new Error('outer fails')
    }),
  )
  assert.equal(blooms(), 3)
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
    availablePoints: 350,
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

test('GET /api/me reports availablePoints as the balance minus active holds', async (t) => {
  const db = openDb(':memory:')
  const base = await listen(t, db)
  db.prepare("insert into points_ledger (user_id, kind, amount, hold_state, ref) values (1, 'ai_hold', 100, 'active', 'job-1')").run()
  db.prepare("insert into points_ledger (user_id, kind, amount, hold_state, ref) values (1, 'ai_hold', 60, 'released', 'job-2')").run()

  const me = await (await fetch(`${base}/api/me`)).json()
  assert.equal(me.pointBalance, 350)
  assert.equal(me.availablePoints, 250)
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

// An ai_jobs table as it was before game_day and base_ref were added, with a job in it.
function oldDatabase(file) {
  const old = new DatabaseSync(file)
  old.exec(`
    create table ai_jobs (
      id              text    primary key,
      user_id         integer not null,
      spot_id         text    not null,
      idempotency_key text    not null,
      status          text    not null default 'queued',
      chips           text    not null default '{}',
      retry_of        text,
      hold_id         integer,
      design_id       integer,
      error           text,
      refunded        integer not null default 0,
      created_at      text    not null default (datetime('now')),
      updated_at      text    not null default (datetime('now')),
      unique (user_id, idempotency_key)
    );
    insert into ai_jobs (id, user_id, spot_id, idempotency_key, status) values ('old-job', 1, 'cottage-path', 'old-key', 'failed');
  `)
  old.close()
}

const columnsOf = (db, table) => db.prepare(`pragma table_info(${table})`).all().map((column) => column.name)

test('openDb adds game_day and base_ref to an ai_jobs table that was created without them, keeping its rows', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'referral-db-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'old.db')
  oldDatabase(file)

  const db = openDb(file)
  assert.ok(columnsOf(db, 'ai_jobs').includes('game_day'))
  assert.ok(columnsOf(db, 'ai_jobs').includes('base_ref'))
  const old = db.prepare("select id, status, game_day, base_ref from ai_jobs where id = 'old-job'").get()
  assert.deepEqual({ ...old }, { id: 'old-job', status: 'failed', game_day: null, base_ref: null })
  db.prepare("update ai_jobs set game_day = '2026-12-17' where id = 'old-job'").run() // the column works
  db.close()

  // Opening it again changes nothing and does not fail on the columns that are already there.
  const again = openDb(file)
  t.after(() => again.close())
  assert.equal(columnsOf(again, 'ai_jobs').filter((name) => name === 'game_day').length, 1)
  assert.equal(again.prepare("select game_day from ai_jobs where id = 'old-job'").get().game_day, '2026-12-17')
})

test('a new database has the columns from schema.sql, and ensureColumn is idempotent', () => {
  const db = openDb(':memory:')
  assert.ok(columnsOf(db, 'ai_jobs').includes('game_day'))
  assert.ok(columnsOf(db, 'ai_jobs').includes('base_ref'))
  ensureColumn(db, 'ai_jobs', 'game_day', 'text')
  ensureColumn(db, 'ai_jobs', 'extra_for_test', 'integer')
  ensureColumn(db, 'ai_jobs', 'extra_for_test', 'integer')
  assert.equal(columnsOf(db, 'ai_jobs').filter((name) => name === 'extra_for_test').length, 1)
})
