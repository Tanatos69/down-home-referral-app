// The async Postgres adapter (server/db/index.js): placeholders, number parsing, transactions that follow
// the async call chain, and the schema's row level security. Everything runs on in-memory PGlite.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDb, transaction } from '../db/index.js'
import { toPositional } from '../db/placeholders.js'

test('toPositional numbers the ? marks and leaves ? inside quoted text alone', () => {
  assert.equal(toPositional("select '?', ?, ?"), "select '?', $1, $2")
  assert.equal(toPositional("select 'it''s ?' where a = ?"), "select 'it''s ?' where a = $1")
  assert.equal(toPositional('select 1'), 'select 1')
})

test('count(*) and sum() come back as JS numbers, not strings', async () => {
  const db = await openDb(':memory:')
  const { n } = await db.prepare('select count(*) as n from users').get()
  const { total } = await db.prepare('select sum(amount) as total from points_ledger').get()
  assert.equal(typeof n, 'number')
  assert.equal(typeof total, 'number')
  assert.equal(n, 1)
  assert.equal(total, 350)
})

test('get returns undefined for no row, all returns an array of plain objects', async () => {
  const db = await openDb(':memory:')
  assert.equal(await db.prepare('select * from users where id = ?').get(999), undefined)
  const rows = await db.prepare('select id, first_name from users').all()
  assert.deepEqual(rows, [{ id: 1, first_name: 'Frank' }])
})

test('an undefined parameter is stored as null', async () => {
  const db = await openDb(':memory:')
  const row = await db.prepare('select ?::text is null as empty').get(undefined)
  assert.equal(row.empty, true)
})

test('run reports how many rows it changed', async () => {
  const db = await openDb(':memory:')
  assert.deepEqual(await db.prepare('update users set blooms = 5 where id = ?').run(1), { changes: 1 })
  assert.deepEqual(await db.prepare('update users set blooms = 5 where id = ?').run(999), { changes: 0 })
})

test('transaction commits when the function returns and rolls back when it throws', async () => {
  const db = await openDb(':memory:')
  const setBlooms = (n) => db.prepare('update users set blooms = ? where id = 1').run(n)
  const blooms = async () => (await db.prepare('select blooms from users where id = 1').get()).blooms

  assert.equal(await transaction(db, async () => (await setBlooms(7), 'done')), 'done')
  assert.equal(await blooms(), 7)

  await assert.rejects(
    transaction(db, async () => {
      await setBlooms(99)
      throw new Error('boom')
    }),
    /boom/,
  )
  assert.equal(await blooms(), 7)
})

test('a nested transaction joins the outer one, so an inner throw rolls back both writes', async () => {
  const db = await openDb(':memory:')
  const blooms = async () => (await db.prepare('select blooms from users where id = 1').get()).blooms
  await assert.rejects(
    transaction(db, async () => {
      await db.prepare('update users set blooms = 40 where id = 1').run()
      await transaction(db, async () => {
        await db.prepare('update users set blooms = 50 where id = 1').run()
        throw new Error('inner fails')
      })
    }),
    /inner fails/,
  )
  assert.equal(await blooms(), 3)
})

test('queries made through the outer db inside a transaction run in it; others never see a rolled-back write', async () => {
  const db = await openDb(':memory:')
  const count = async () => (await db.prepare('select count(*) as n from events').get()).n
  let during
  let markInserted
  const inserted = new Promise((resolve) => (markInserted = resolve))
  let release
  const gate = new Promise((resolve) => (release = resolve))

  const failed = assert.rejects(
    transaction(db, async () => {
      await db.prepare("insert into events (user_id, name) values (1, 'x')").run()
      during = await count() // same transaction: sees its own write
      markInserted()
      await gate
      throw new Error('undo')
    }),
    /undo/,
  )
  await inserted
  const outside = count() // issued from the test's own call chain, not the transaction's
  release()
  await failed

  assert.equal(during, 1)
  assert.equal(await outside, 0, 'a query outside the transaction must not see its uncommitted row')
  assert.equal(await count(), 0)
})

test('every table in the public schema has row level security on', async () => {
  const db = await openDb(':memory:')
  const { n } = await db.prepare("select count(*) as n from pg_tables where schemaname = 'public' and not rowsecurity").get()
  assert.equal(n, 0)
})
