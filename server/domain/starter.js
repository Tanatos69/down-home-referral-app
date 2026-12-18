// The proof of concept's starting point: a member who has already placed an order, with the first
// spots open and ready for their first design (STARTER in game.config.js). It goes through the real
// bloom credit, so the ledgers add up and the unlocks are logged like any other.
import { SEED_USER, STARTER } from '../../shared/game.config.js'
import { transaction } from '../db/index.js'
import { creditBlooms } from './blooms.js'

// Gives the starter order's blooms, which unlocks the spots they pay for (not yet revealed).
// Returns the ids of the spots that unlocked.
export async function giveStarterOrder(db, userId = SEED_USER.id) {
  return transaction(db, () => creditBlooms(db, userId, STARTER.blooms, 'starter_order'))
}

// True while the member is exactly as the seed made them: only the opening rows in the ledgers and
// nothing unlocked. A database in that state is new (or was reset by hand), so it gets the starter.
export async function isUntouched(db, userId = SEED_USER.id) {
  const count = async (sql) => (await db.prepare(sql).get(userId)).n
  return (
    (await count("select count(*) as n from points_ledger where user_id = ? and kind != 'opening'")) === 0 &&
    (await count("select count(*) as n from blooms_ledger where user_id = ? and reason != 'opening'")) === 0 &&
    (await count('select count(*) as n from unlocked_spots where user_id = ?')) === 0
  )
}
