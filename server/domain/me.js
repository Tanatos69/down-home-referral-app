import { SEED_USER } from '../../shared/game.config.js'
import { houseFor } from './house.js'
import { availablePoints } from './points.js'
import { getUser } from './user.js'

// The member as the client sees them: the answer of GET /api/me, and the `me` part of
// every demo and yard route answer.
export async function readMe(db, userId = SEED_USER.id) {
  const user = await getUser(db, userId)
  const { xp } = await db
    .prepare('select coalesce(sum(amount), 0) as xp from xp_ledger where user_id = ?')
    .get(user.id)

  return {
    id: user.id,
    firstName: user.first_name,
    referralCode: user.referral_code,
    pointBalance: user.point_balance,
    availablePoints: await availablePoints(db, user.id), // the balance minus points held for AI jobs
    totalEarned: user.total_earned,
    blooms: user.blooms,
    house: houseFor(user.total_earned),
    level: 1, // XP thresholds arrive with Task 5.1
    xp,
  }
}
