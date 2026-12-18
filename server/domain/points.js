// Points, blooms and holds. The server is authoritative: every number here comes from
// shared/game.config.js, and every public function is one transaction.
//
// Ledgers: points_ledger and blooms_ledger record every change, so each balance can be
// rebuilt from its ledger (see the notes in schema.sql about holds and applied amounts).
// An order's id is a uuid used as `ref` on all the rows it writes, which is how a return
// finds them again.
import { randomUUID } from 'node:crypto'
import { BLOOM_RULES, FRIEND_JOINS_PER_MONTH, POINTS_RULES } from '../../shared/game.config.js'
import { transaction } from '../db/index.js'
import { creditBlooms, debitBlooms } from './blooms.js'
import { gameDay } from './clock.js'
import { GameError } from './errors.js'
import { logEvent } from './events.js'
import { boostFor } from './house.js'
import { getUser, lockUser } from './user.js'

const CENTS = 100

// How an order is paid, keyed by the `friend` option of recordOrder. `kind` is the
// points_ledger kind, the blooms_ledger reason and the event name.
const ORDER_RULES = new Map([
  [
    false,
    {
      kind: 'order',
      perDollar: POINTS_RULES.perDollar.own,
      blooms: (cents) => Math.min(Math.floor(cents / (BLOOM_RULES.dollarsPerBloom * CENTS)), BLOOM_RULES.ownOrderMax),
    },
  ],
  ['first', { kind: 'friend_order', perDollar: POINTS_RULES.perDollar.friendFirst, blooms: () => BLOOM_RULES.friendFirstOrder }],
  ['later', { kind: 'friend_order', perDollar: POINTS_RULES.perDollar.friendLater, blooms: () => BLOOM_RULES.friendLaterOrder }],
])

const HOLD_KIND = 'ai_hold'

// Whole cents, so the points math is exact (floor(3 x 5.6 x 1.25) must be 21, not 20).
function toCents(dollars) {
  const cents = typeof dollars === 'number' && Number.isFinite(dollars) ? Math.round(dollars * CENTS) : 0
  if (cents <= 0) throw new GameError('dollars must be a positive number')
  return cents
}

// Adds points to the balance and to total earned.
async function creditPoints(db, userId, kind, amount, ref, day = null) {
  await db.prepare('insert into points_ledger (user_id, kind, amount, ref, game_day) values (?, ?, ?, ?, ?)').run(
    userId,
    kind,
    amount,
    ref,
    day,
  )
  await db.prepare('update users set point_balance = point_balance + ?, total_earned = total_earned + ? where id = ?').run(
    amount,
    amount,
    userId,
  )
}

// Points that can be spent now: the balance minus everything held for running jobs.
export async function availablePoints(db, userId) {
  const { point_balance } = await getUser(db, userId)
  const { held } = await db
    .prepare("select coalesce(sum(amount), 0) as held from points_ledger where user_id = ? and hold_state = 'active'")
    .get(userId)
  return point_balance - held
}

// Books an order of `dollars` and pays points and blooms. `friend` is false for the
// member's own order, or 'first' / 'later' for a friend's first and later orders.
// Points use the boost of the house the member is in before this order.
// Returns { orderId, points, blooms }: what was credited.
export async function recordOrder(db, userId, dollars, { friend = false } = {}) {
  const rules = ORDER_RULES.get(friend)
  if (!rules) throw new GameError('friend must be false, "first" or "later"')
  const cents = toCents(dollars)

  return transaction(db, async () => {
    await lockUser(db, userId)
    const user = await getUser(db, userId)
    // Boosts are exact in binary (1.25, 1.5), so this product has no rounding error.
    const counted = Math.min(cents, POINTS_RULES.orderCapDollars * CENTS)
    const points = Math.floor((counted * rules.perDollar * boostFor(user.total_earned)) / CENTS)
    const blooms = rules.blooms(cents)
    const orderId = randomUUID()

    // Points first: they can raise the house, and creditBlooms then unlocks the spots
    // of the new house too, even when this order pays 0 blooms.
    await creditPoints(db, userId, rules.kind, points, orderId)
    await creditBlooms(db, userId, blooms, rules.kind, orderId)
    await logEvent(db, userId, rules.kind, { orderId, dollars, points, blooms, ...(friend && { friend }) })
    return { orderId, points, blooms }
  })
}

// A friend joined with the member's link. Pays only for the first FRIEND_JOINS_PER_MONTH
// joins of a game month (the month of gameDay, so "skip a day" can start a new one);
// later ones pay { points: 0, blooms: 0 } and are not written to the ledger.
// `now` is for tests.
export async function recordFriendJoin(db, userId, { now = new Date() } = {}) {
  return transaction(db, async () => {
    await lockUser(db, userId)
    const day = gameDay(await getUser(db, userId), now)
    const { joins } = await db
      .prepare(
        "select count(*) as joins from points_ledger where user_id = ? and kind = 'friend_join' and substr(game_day, 1, 7) = ?",
      )
      .get(userId, day.slice(0, 7))
    const capped = joins >= FRIEND_JOINS_PER_MONTH
    const points = capped ? 0 : POINTS_RULES.friendJoin
    const blooms = capped ? 0 : BLOOM_RULES.friendJoin

    if (!capped) {
      await creditPoints(db, userId, 'friend_join', points, null, day)
      await creditBlooms(db, userId, blooms, 'friend_join', day)
    }
    await logEvent(db, userId, 'friend_join', { points, blooms, capped })
    return { points, blooms }
  })
}

// Reverses an order (the member's own or a friend's). The order's points come off the
// point balance (which may go negative) and off total earned (not below 0), so the
// house can drop; its blooms come off the blooms balance, not below 0. Unlocked spots
// and owned designs stay. Returns the changes applied, signed: { points, blooms }.
export async function returnOrder(db, userId, orderId) {
  return transaction(db, async () => {
    await lockUser(db, userId)
    const order = await db
      .prepare("select amount from points_ledger where user_id = ? and ref = ? and kind in ('order', 'friend_order')")
      .get(userId, orderId)
    if (!order) throw new GameError('Order not found', 404)
    const alreadyReturned = await db
      .prepare("select 1 from points_ledger where user_id = ? and ref = ? and kind = 'return'")
      .get(userId, orderId)
    if (alreadyReturned) throw new GameError('Order already returned', 409)
    const { credited } = await db
      .prepare(
        "select coalesce(sum(amount), 0) as credited from blooms_ledger where user_id = ? and ref = ? and reason in ('order', 'friend_order')",
      )
      .get(userId, orderId)

    // `0 - n` rather than `-n`: a zero-point order must report 0, not -0.
    const points = 0 - order.amount
    await db.prepare("insert into points_ledger (user_id, kind, amount, ref) values (?, 'return', ?, ?)").run(userId, points, orderId)
    await db.prepare('update users set point_balance = point_balance + ?, total_earned = greatest(0, total_earned + ?) where id = ?').run(
      points,
      points,
      userId,
    )
    const blooms = await debitBlooms(db, userId, credited, 'return', orderId)

    await logEvent(db, userId, 'order_return', { orderId, points, blooms })
    return { points, blooms }
  })
}

// Reserves `amount` points (for example for an AI job) without spending them yet.
// Returns the hold's id. Throws 409 when the available balance is too low.
export async function holdPoints(db, userId, amount, ref) {
  if (!Number.isInteger(amount) || amount <= 0) throw new GameError('A hold must be a positive whole number of points')
  return transaction(db, async () => {
    await lockUser(db, userId)
    if ((await availablePoints(db, userId)) < amount) throw new GameError('Not enough points', 409)
    const { id } = await db
      .prepare("insert into points_ledger (user_id, kind, amount, hold_state, ref) values (?, ?, ?, 'active', ?) returning id")
      .get(userId, HOLD_KIND, amount, ref)
    return id
  })
}

// Moves an active hold to `state`. Throws if there is no such hold, or it was already
// charged or released (so a double charge can never take points twice).
async function settleHold(db, holdId, state) {
  const found = await db.prepare('select user_id from points_ledger where id = ?').get(holdId)
  if (!found) throw new GameError('Hold not found', 404)
  await lockUser(db, found.user_id) // after this, a charge and a release of the same hold cannot both pass the check below
  const hold = await db.prepare('select user_id, amount, hold_state from points_ledger where id = ?').get(holdId)
  if (hold.hold_state !== 'active') throw new GameError('Hold is not active', 409)
  await db.prepare('update points_ledger set hold_state = ? where id = ?').run(state, holdId)
  return hold
}

// The job succeeded: the held points are spent. Total earned does not change.
export async function chargeHold(db, holdId) {
  await transaction(db, async () => {
    const hold = await settleHold(db, holdId, 'charged')
    await db.prepare('update users set point_balance = point_balance - ? where id = ?').run(hold.amount, hold.user_id)
  })
}

// The job failed or was cancelled: the points are available again.
export async function releaseHold(db, holdId) {
  await transaction(db, async () => {
    await settleHold(db, holdId, 'released')
  })
}
