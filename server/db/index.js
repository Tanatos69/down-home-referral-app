import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { SEED_USER } from '../../shared/game.config.js'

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

// Columns added to a table after it first shipped. `create table if not exists` leaves an
// existing table alone, so openDb adds these to a data.db that predates them. Keep each
// column in schema.sql too, for a new database.
const ADDED_COLUMNS = [
  ['ai_jobs', 'game_day', 'text'],
  ['ai_jobs', 'base_ref', 'text'],
]

// Adds `column` to `table` unless it is already there. Names are code, never user input.
export function ensureColumn(db, table, column, definition) {
  const present = db.prepare(`pragma table_info(${table})`).all().some((existing) => existing.name === column)
  if (!present) db.exec(`alter table ${table} add column ${column} ${definition}`)
}

// Runs `fn` as one unit: all its writes happen or none do. Returns what `fn` returns.
// Called inside an open transaction it just runs `fn`, and the outer one decides.
export function transaction(db, fn) {
  if (db.isTransaction) return fn()
  db.exec('begin')
  try {
    const result = fn()
    db.exec('commit')
    return result
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

// Creates the mock member with the opening ledger rows, so the ledgers add up to the
// balances from the start. Does nothing when the member already exists.
function insertSeedUser(db) {
  const { changes } = db
    .prepare(
      `insert or ignore into users (id, first_name, referral_code, total_earned, point_balance, blooms)
       values (?, ?, ?, ?, ?, ?)`,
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
  db.prepare("insert into points_ledger (user_id, kind, amount) values (?, 'opening', ?)").run(
    SEED_USER.id,
    SEED_USER.pointBalance,
  )
  db.prepare("insert into blooms_ledger (user_id, amount, reason) values (?, ?, 'opening')").run(
    SEED_USER.id,
    SEED_USER.blooms,
  )
}

// Opens (or creates) the database, applies the schema and seeds the mock
// member if missing. Pass ':memory:' in tests.
export function openDb(file = process.env.DB_FILE ?? 'data.db') {
  const db = new DatabaseSync(file)
  db.exec(schema)
  for (const [table, column, definition] of ADDED_COLUMNS) ensureColumn(db, table, column, definition)
  transaction(db, () => insertSeedUser(db))
  return db
}

// Demo "reset user": delete everything the mock member has and seed them again.
export function resetSeedUser(db) {
  transaction(db, () => {
    for (const [table, column] of PER_USER_TABLES) {
      db.prepare(`delete from ${table} where ${column} = ?`).run(SEED_USER.id)
    }
    db.prepare('delete from users where id = ?').run(SEED_USER.id)
    insertSeedUser(db)
  })
}
