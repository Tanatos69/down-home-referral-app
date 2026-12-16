import express from 'express'
import { demoRouter } from './routes/demo.js'
import { devRouter } from './routes/dev.js'
import { meRouter } from './routes/me.js'

// `placementsFile` lets tests write somewhere other than shared/placements.json.
export function createApp(db, { placementsFile } = {}) {
  const app = express()
  app.use(express.json())

  app.get('/api/health', (req, res) => {
    const row = db.prepare('select sqlite_version() as version').get()
    res.json({ server: 'ok', database: 'ok', sqlite: row.version })
  })
  app.use('/api', meRouter(db))
  app.use('/api', demoRouter(db))
  app.use('/api', devRouter({ placementsFile }))

  return app
}
