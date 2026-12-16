import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { resetSeedUser } from '../db/index.js'
import { gameDay } from '../domain/clock.js'
import { GameError } from '../domain/errors.js'
import { recordFriendJoin, recordOrder, returnOrder } from '../domain/points.js'
import { readMe } from './me.js'

// Demo controls (the DemoPanel in the client). They all act on the one mock member and
// answer 404 when NODE_ENV is "production". Every answer is the domain result plus
// `me`, the member after the change in the shape of GET /api/me:
//   POST /api/demo/order        { dollars }          -> { orderId, points, blooms, me }
//   POST /api/demo/friend-join                       -> { points, blooms, me }
//   POST /api/demo/friend-order { dollars, first }   -> { orderId, points, blooms, me }
//   POST /api/demo/return       { orderId }          -> { points, blooms, me }  (signed changes)
//   POST /api/demo/skip-day                          -> { dayOffset, gameDay, me }
//   POST /api/demo/reset                             -> { me }
// Bad input answers 400, an unknown order 404, an order returned twice 409, each as { error }.
export function demoRouter(db) {
  const router = Router()
  const userId = SEED_USER.id

  router.use('/demo', (req, res, next) => {
    if (process.env.NODE_ENV === 'production') return res.status(404).json({ error: 'Not found' })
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
    const { dollars, first } = req.body ?? {}
    const result = recordOrder(db, userId, dollars, { friend: first === true ? 'first' : 'later' })
    res.json({ ...result, me: readMe(db, userId) })
  })

  router.post('/demo/return', (req, res) => {
    const { orderId } = req.body ?? {}
    if (typeof orderId !== 'string') throw new GameError('orderId must be a string')
    const result = returnOrder(db, userId, orderId)
    res.json({ ...result, me: readMe(db, userId) })
  })

  router.post('/demo/skip-day', (req, res) => {
    db.prepare('update users set day_offset = day_offset + 1 where id = ?').run(userId)
    const user = db.prepare('select day_offset from users where id = ?').get(userId)
    res.json({ dayOffset: user.day_offset, gameDay: gameDay(user), me: readMe(db, userId) })
  })

  router.post('/demo/reset', (req, res) => {
    resetSeedUser(db)
    res.json({ me: readMe(db, userId) })
  })

  // Express 5 sends errors thrown above here.
  router.use('/demo', (error, req, res, next) => {
    if (error instanceof GameError) return res.status(error.status).json({ error: error.message })
    next(error)
  })

  return router
}
