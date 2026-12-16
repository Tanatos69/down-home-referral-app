import express from 'express'
import { meRouter } from './routes/me.js'

export function createApp(db) {
  const app = express()
  app.use(express.json())

  app.get('/api/health', (req, res) => {
    const row = db.prepare('select sqlite_version() as version').get()
    res.json({ server: 'ok', database: 'ok', sqlite: row.version })
  })
  app.use('/api', meRouter(db))

  return app
}
