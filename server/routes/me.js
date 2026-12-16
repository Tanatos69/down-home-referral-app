import { Router } from 'express'
import { HOUSES, SEED_USER } from '../../shared/game.config.js'

// The highest house whose threshold the member has reached.
function houseFor(totalEarned) {
  return HOUSES.findLast((house) => totalEarned >= house.threshold).id
}

export function meRouter(db) {
  const router = Router()

  router.get('/me', (req, res) => {
    const user = db.prepare('select * from users where id = ?').get(SEED_USER.id)
    const { xp } = db
      .prepare('select coalesce(sum(amount), 0) as xp from xp_ledger where user_id = ?')
      .get(user.id)

    res.json({
      id: user.id,
      firstName: user.first_name,
      referralCode: user.referral_code,
      pointBalance: user.point_balance,
      totalEarned: user.total_earned,
      blooms: user.blooms,
      house: houseFor(user.total_earned),
      level: 1, // XP thresholds arrive with Task 5.1
      xp,
    })
  })

  return router
}
