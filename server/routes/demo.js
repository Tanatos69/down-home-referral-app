import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { demoToolsOn } from '../demo-tools.js'
import { resetSeedUser } from '../db/index.js'
import { giveStarterOrder } from '../domain/starter.js'
import { skipDay } from '../domain/clock.js'
import { GameError } from '../domain/errors.js'
import { readMe } from '../domain/me.js'
import { recordFriendJoin, recordOrder, returnOrder } from '../domain/points.js'

// Demo controls (the DemoPanel in the client). They all act on the one mock member and
// answer 404 when NODE_ENV is "production", unless DEMO_TOOLS=1 (demo-tools.js). Every answer is the domain result plus
// `me`, the member after the change in the shape of GET /api/me:
//   POST /api/demo/order        { dollars }          -> { orderId, points, blooms, me }
//   POST /api/demo/friend-join                       -> { points, blooms, me }
//   POST /api/demo/friend-order { dollars, first }   -> { orderId, points, blooms, me }
//   POST /api/demo/return       { orderId }          -> { points, blooms, me }  (signed changes)
//   POST /api/demo/skip-day                          -> { dayOffset, gameDay, me }
//   POST /api/demo/reset                             -> { me }
// Bad input answers 400 (a `first` that is not true or false too), an unknown order 404,
// an order returned twice 409, each as { error }.
export function demoRouter(db) {
  const router = Router()
  const userId = SEED_USER.id

  router.use('/demo', (req, res, next) => {
    if (!demoToolsOn()) return res.status(404).json({ error: 'Not found' })
    next()
  })

  router.post('/demo/order', (req, res) => {
    const { dollars } = req.body ?? {}
    const result = recordOrder(db, userId, dollars)
    res.json({ ...result, me: readMe(db, userId) })
  })

  router.post('/demo/friend-join', (req, res) => {
    const result = recordFriendJoin(db, userId)
    res.json({ ...result, me: readMe(db, userId) })
  })

  router.post('/demo/friend-order', (req, res) => {
    const { dollars, first = false } = req.body ?? {}
    if (typeof first !== 'boolean') throw new GameError('first must be true or false')
    const result = recordOrder(db, userId, dollars, { friend: first ? 'first' : 'later' })
    res.json({ ...result, me: readMe(db, userId) })
  })

  router.post('/demo/return', (req, res) => {
    const { orderId } = req.body ?? {}
    if (typeof orderId !== 'string') throw new GameError('orderId must be a string')
    const result = returnOrder(db, userId, orderId)
    res.json({ ...result, me: readMe(db, userId) })
  })

  router.post('/demo/skip-day', (req, res) => {
    res.json({ ...skipDay(db, userId), me: readMe(db, userId) })
  })

  router.post('/demo/reset', (req, res) => {
    resetSeedUser(db)
    giveStarterOrder(db, userId) // back to the start: the first order's blooms, the first spots open
    res.json({ me: readMe(db, userId) })
  })

  return router
}
