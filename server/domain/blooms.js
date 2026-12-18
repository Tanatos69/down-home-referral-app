// Blooms: the one spendable balance that pays for new spots and extra designs. Every
// public function is one transaction, and blooms_ledger records each change.
//
// Gaining blooms can unlock spots (autoUnlock). Losing them (a return) never does, and
// spending them (a buy) cannot either, so only creditBlooms calls it.
import { transaction } from '../db/index.js'
import { equipDesign, ownDesign } from './designs.js'
import { GameError } from './errors.js'
import { logEvent } from './events.js'
import { houseFor } from './house.js'
import { SPOTS_IN_ORDER, houseRank, starterOptionId } from './spots.js'
import { getUser, lockUser } from './user.js'

function assertWhole(n) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('Blooms must be a whole number, 0 or more')
}

// Adds `amount` (signed) to the balance, never taking it below 0. The ledger gets the
// change that was actually applied, which is returned.
async function addBlooms(db, userId, amount, reason, ref) {
  const { blooms } = await getUser(db, userId)
  const applied = Math.max(0, blooms + amount) - blooms
  if (applied !== 0) {
    await db.prepare('insert into blooms_ledger (user_id, amount, reason, ref) values (?, ?, ?, ?)').run(userId, applied, reason, ref)
    await db.prepare('update users set blooms = blooms + ? where id = ?').run(applied, userId)
  }
  return applied
}

// Gains `n` blooms, then spends them on every spot the new balance can pay for.
// Returns the ids of the spots that unlocked, in order.
export async function creditBlooms(db, userId, n, reason, ref) {
  assertWhole(n)
  return transaction(db, async () => {
    await lockUser(db, userId)
    await addBlooms(db, userId, n, reason, ref)
    return autoUnlock(db, userId)
  })
}

// Takes `n` blooms off for a return. Not below 0 (the blooms may already be spent), and
// it never unlocks anything. Returns the change applied: 0 or negative.
export async function debitBlooms(db, userId, n, reason, ref) {
  assertWhole(n)
  return transaction(db, async () => {
    await lockUser(db, userId)
    return addBlooms(db, userId, 0 - n, reason, ref)
  })
}

// Pays `n` blooms for something the member chose (a design). Throws a 409 with the code
// INSUFFICIENT_BLOOMS when the balance is short.
export async function spendBlooms(db, userId, n, reason, ref) {
  assertWhole(n)
  return transaction(db, async () => {
    await lockUser(db, userId)
    if ((await getUser(db, userId)).blooms < n) throw new GameError('Not enough blooms', 409, 'INSUFFICIENT_BLOOMS')
    await addBlooms(db, userId, 0 - n, reason, ref)
  })
}

// The lowest-order spot the member has not unlocked, or null when they have all 12.
async function lockedSpot(db, userId) {
  const unlocked = new Set(
    (await db.prepare('select spot_id from unlocked_spots where user_id = ?').all(userId)).map((row) => row.spot_id),
  )
  return SPOTS_IN_ORDER.find((spot) => !unlocked.has(spot.id)) ?? null
}

// The spot the meter is filling for: { spotId, cost }, or null when every spot is unlocked.
// It may be in a house the member has not reached yet (blooms bank until they move in).
export async function nextSpot(db, userId) {
  const spot = await lockedSpot(db, userId)
  return spot && { spotId: spot.id, cost: spot.cost }
}

// While the next spot is in the member's house or lower and the balance pays for it:
// spend the blooms and unlock it (not yet revealed). Spots always unlock in order, so a
// full house banks the blooms until the member moves into the next one. Runs after every
// credit, and after the points of an order have been added, since those can raise the
// house. Returns the ids of the spots unlocked.
export async function autoUnlock(db, userId) {
  return transaction(db, async () => {
    const house = houseRank(houseFor((await getUser(db, userId)).total_earned))
    const unlocked = []
    for (;;) {
      const spot = await lockedSpot(db, userId)
      if (!spot || houseRank(spot.house) > house || (await getUser(db, userId)).blooms < spot.cost) return unlocked

      await spendBlooms(db, userId, spot.cost, 'unlock', spot.id)
      await db.prepare('insert into unlocked_spots (user_id, spot_id) values (?, ?)').run(userId, spot.id)
      if (spot.mode === 'swap') {
        // No empty state: the scene's starting design counts as the free pick.
        const starter = starterOptionId(spot)
        await ownDesign(db, userId, spot.id, starter)
        await equipDesign(db, userId, spot.id, starter)
      }
      await logEvent(db, userId, 'spot_unlock', { spotId: spot.id, cost: spot.cost })
      unlocked.push(spot.id)
    }
  })
}
