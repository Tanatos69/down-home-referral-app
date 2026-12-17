import express from 'express'
import { createJobQueue } from './ai/queue.js'
import { DESIGNS_DIR } from './ai/postprocess.js'
import { demoRouter } from './routes/demo.js'
import { aiRouter } from './routes/ai.js'
import { devRouter } from './routes/dev.js'
import { gameErrorHandler } from './routes/errors.js'
import { galleryRouter } from './routes/gallery.js'
import { meRouter } from './routes/me.js'
import { yardRouter } from './routes/yard.js'

// `placementsFile` lets tests write somewhere other than shared/placements.json.
// `ai` is for tests: `designsDir` (where generated designs are kept and served from), `publicDir`
// (where the scene and design pictures are read), `generator`, `timeoutMs`, `now`, or a whole `queue`.
// The job queue is on app.locals.aiQueue; server/index.js resumes it after a restart.
export function createApp(db, { placementsFile, ai = {} } = {}) {
  const app = express()
  app.use(express.json())

  const designsDir = ai.designsDir ?? DESIGNS_DIR
  const queue =
    ai.queue ??
    createJobQueue(db, {
      generator: ai.generator,
      timeoutMs: ai.timeoutMs,
      now: ai.now,
      designsDir,
      publicDir: ai.publicDir,
      placementsFile, // the placement tool saves here, and jobs read the same file
      manifestFile: ai.manifestFile,
      concurrency: ai.concurrency,
      perMinute: ai.perMinute,
    })
  app.locals.aiQueue = queue

  // Generated designs, read-only. Folders are named by the sha256 of the original, so a file at a
  // URL never changes; a day of caching is a safe middle for a demo.
  app.use('/files/designs', express.static(designsDir, { index: false, dotfiles: 'ignore', maxAge: '1d' }))

  app.get('/api/health', (req, res) => {
    const row = db.prepare('select sqlite_version() as version').get()
    res.json({ server: 'ok', database: 'ok', sqlite: row.version })
  })
  app.use('/api', meRouter(db))
  app.use('/api', demoRouter(db))
  app.use('/api', yardRouter(db))
  app.use('/api', aiRouter(db, { queue }))
  app.use('/api', galleryRouter(db))
  app.use('/api', devRouter({ placementsFile }))
  app.use(gameErrorHandler) // after the routers: Express 5 sends the errors they throw here

  return app
}
