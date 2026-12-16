import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { SEED_USER } from '../../shared/game.config.js'

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')

// Opens (or creates) the database, applies the schema and seeds the mock
// member if missing. Pass ':memory:' in tests.
export function openDb(file = process.env.DB_FILE ?? 'data.db') {
  const db = new DatabaseSync(file)
  db.exec(schema)
  db.prepare(
    `insert or ignore into users (id, first_name, referral_code, total_earned, point_balance, blooms)
     values (?, ?, ?, ?, ?, ?)`,
  ).run(
    SEED_USER.id,
    SEED_USER.firstName,
    SEED_USER.referralCode,
    SEED_USER.totalEarned,
    SEED_USER.pointBalance,
    SEED_USER.blooms,
  )
  return db
}
