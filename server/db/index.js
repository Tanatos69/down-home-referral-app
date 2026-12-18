// The database: Postgres in production (Supabase, through `pg`), PGlite (Postgres in WebAssembly)
// for local runs and tests, so there is one SQL dialect everywhere.
//
// The calls keep the shape the code always had, but every one returns a Promise:
//   await db.prepare('select * from users where id = ?').get(1)   -> a row, or undefined
//   await db.prepare(sql).all(...params)                           -> an array of rows
//   await db.prepare(sql).run(...params)                           -> { changes }
//   await db.exec('several statements;')                           -> nothing
// Rows are plain objects; counts and sums are JS numbers; an undefined parameter is sent as null.
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SEED_USER } from '../../shared/game.config.js'
import { toPositional } from './placeholders.js'

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')

// Every table that holds a member's data, with the column that names the member.
// Children come before the tables they point to (ai_jobs before ai_designs and
// points_ledger), so a reset can delete in this order with foreign keys on. A test
// checks that every table of the schema except `users` is listed.
export const PER_USER_TABLES = [
  ['ai_jobs', 'user_id'],
  ['ai_designs', 'owner_id'],
  ['points_ledger', 'user_id'],
  ['blooms_ledger', 'user_id'],
  ['unlocked_spots', 'user_id'],
  ['equipped', 'user_id'],
  ['owned_designs', 'user_id'],
  ['chores', 'user_id'],
  ['xp_ledger', 'user_id'],
  ['keepsakes', 'user_id'],
  ['visitors_met', 'user_id'],
  ['events', 'user_id'],
]

// Holds { driver, conn } while code runs inside a transaction. Every call below that is made from
// inside the transaction's function, even through the outer `db`, finds it here and uses its connection.
const openTransaction = new AsyncLocalStorage()

function wrap(driver) {
  const connection = () => {
    const current = openTransaction.getStore()
    return current?.driver === driver ? current.conn : null
  }
  const query = (sql, params) => {
    const args = [toPositional(sql), params.map((value) => (value === undefined ? null : value))]
    const conn = connection()
    return conn ? driver.query(conn, ...args) : driver.queryOnce(...args)
  }
  return {
    driver,
    prepare: (sql) => ({
      get: async (...params) => (await query(sql, params)).rows[0],
      all: async (...params) => (await query(sql, params)).rows,
      run: async (...params) => ({ changes: (await query(sql, params)).rowCount }),
    }),
    exec: (sql) => driver.exec(connection(), sql),
    close: () => driver.close(),
  }
}

// Runs `fn` as one unit: all its writes happen or none do. Returns what `fn` returns.
// Called inside an open transaction it just runs `fn`, and the outer one decides.
export async function transaction(db, fn) {
  if (openTransaction.getStore()?.driver === db.driver) return fn()
  const conn = await db.driver.begin()
  let result
  try {
    result = await openTransaction.run({ driver: db.driver, conn }, fn)
  } catch (error) {
    await db.driver.end(conn, 'rollback').catch(() => {})
    throw error
  }
  await db.driver.end(conn, 'commit')
  return result
}

// Creates the mock member with the opening ledger rows, so the ledgers add up to the
// balances from the start. Does nothing when the member already exists.
async function insertSeedUser(db) {
  const { changes } = await db
    .prepare(
      `insert into users (id, first_name, referral_code, total_earned, point_balance, blooms)
       values (?, ?, ?, ?, ?, ?) on conflict do nothing`,
    )
    .run(
      SEED_USER.id,
      SEED_USER.firstName,
      SEED_USER.referralCode,
      SEED_USER.totalEarned,
      SEED_USER.pointBalance,
      SEED_USER.blooms,
    )
  if (changes === 0) return
  await db.prepare("insert into points_ledger (user_id, kind, amount) values (?, 'opening', ?)").run(SEED_USER.id, SEED_USER.pointBalance)
  await db.prepare("insert into blooms_ledger (user_id, amount, reason) values (?, ?, 'opening')").run(SEED_USER.id, SEED_USER.blooms)
}

async function openDriver(target) {
  if (target === undefined && process.env.DATABASE_URL) {
    return (await import('./drivers/pg.js')).openPg(process.env.DATABASE_URL)
  }
  const folder =
    target === ':memory:' ? 'memory://' : (target ?? process.env.DB_DIR ?? fileURLToPath(new URL('../pgdata', import.meta.url)))
  return (await import('./drivers/pglite.js')).openPglite(folder)
}

// Opens the database, applies the schema and seeds the mock member if missing.
//   openDb()            DATABASE_URL (Postgres) when it is set, else PGlite in DB_DIR (default server/pgdata)
//   openDb(':memory:')  PGlite in memory (tests)
//   openDb(folder)      PGlite saved in that folder
export async function openDb(target) {
  const db = wrap(await openDriver(target))
  await transaction(db, async () => {
    // Several cold starts may open a new database at once; `create table if not exists` is not safe against that.
    await db.prepare('select pg_advisory_xact_lock(?)').get(727001)
    await db.exec(schema)
    await insertSeedUser(db)
  })
  return db
}

// Demo "reset user": delete everything the mock member has and seed them again.
export async function resetSeedUser(db) {
  await transaction(db, async () => {
    for (const [table, column] of PER_USER_TABLES) {
      await db.prepare(`delete from ${table} where ${column} = ?`).run(SEED_USER.id)
    }
    await db.prepare('delete from users where id = ?').run(SEED_USER.id)
    await insertSeedUser(db)
  })
}
