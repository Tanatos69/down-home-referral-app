import { Router } from 'express'
import { readMe } from '../domain/me.js'

export function meRouter(db) {
  const router = Router()

  router.get('/me', (req, res) => {
    res.json(readMe(db))
  })

  return router
}
