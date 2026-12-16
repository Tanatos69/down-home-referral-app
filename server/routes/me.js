import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { houseFor } from '../domain/house.js'
import { availablePoints } from '../domain/points.js'

// The member as the client sees them. Also the `me` part of every demo route answer.
export function readMe(db, userId = SEED_USER.id) {
  const user = db.prepare('select * from users where id = ?').get(userId)
  const { xp } = db
    .prepare('select coalesce(sum(amount), 0) as xp from xp_ledger where user_id = ?')
    .get(user.id)

  return {
    id: user.id,
    firstName: user.first_name,
    referralCode: user.referral_code,
    pointBalance: user.point_balance,
    availablePoints: availablePoints(db, user.id), // the balance minus points held for AI jobs
    totalEarned: user.total_earned,
    blooms: user.blooms,
    house: houseFor(user.total_earned),
    level: 1, // XP thresholds arrive with Task 5.1
    xp,
  }
}

export function meRouter(db) {
  const router = Router()

  router.get('/me', (req, res) => {
    res.json(readMe(db))
  })

  return router
}
