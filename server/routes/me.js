import { Router } from 'express'
import { readMe } from '../domain/me.js'

export function meRouter(db) {
  const router = Router()

  router.get('/me', async (req, res) => {
    res.json(await readMe(db))
  })

  return router
}
