import express from 'express'
import { DESIGNS_DIR } from './ai/postprocess.js'
import { demoRouter } from './routes/demo.js'
import { devRouter } from './routes/dev.js'
import { gameErrorHandler } from './routes/errors.js'
import { meRouter } from './routes/me.js'
import { yardRouter } from './routes/yard.js'

// `placementsFile` lets tests write somewhere other than shared/placements.json.
// `ai.designsDir` is where generated designs are kept and served from (a temp folder in tests).
export function createApp(db, { placementsFile, ai = {} } = {}) {
  const app = express()
  app.use(express.json())

  // Generated designs, read-only. Folders are named by the sha256 of the original, so a file at a
  // URL never changes; a day of caching is a safe middle for a demo.
  app.use('/files/designs', express.static(ai.designsDir ?? DESIGNS_DIR, { index: false, dotfiles: 'ignore', maxAge: '1d' }))

  app.get('/api/health', (req, res) => {
    const row = db.prepare('select sqlite_version() as version').get()
    res.json({ server: 'ok', database: 'ok', sqlite: row.version })
  })
  app.use('/api', meRouter(db))
  app.use('/api', demoRouter(db))
  app.use('/api', yardRouter(db))
  app.use('/api', devRouter({ placementsFile }))
  app.use(gameErrorHandler) // after the routers: Express 5 sends the errors they throw here

  return app
}
