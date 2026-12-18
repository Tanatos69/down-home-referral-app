import express from 'express'
import { designStoreFromEnv, diskStore } from './ai/designStore.js'
import { createJobQueue } from './ai/queue.js'
import { demoRouter } from './routes/demo.js'
import { aiRouter } from './routes/ai.js'
import { devRouter } from './routes/dev.js'
import { gameErrorHandler } from './routes/errors.js'
import { galleryRouter } from './routes/gallery.js'
import { meRouter } from './routes/me.js'
import { yardRouter } from './routes/yard.js'

// `placementsFile` lets tests write somewhere other than shared/placements.json.
// `ai`: `store` (a design store, ai/designStore.js: where generated designs are kept; the default is the
// Blob store when BLOB_READ_WRITE_TOKEN is set, else the disk), `designsDir` (a disk store in that folder, for
// tests), `publicDir` (where the scene and design pictures are read), `generator`, `timeoutMs`, `now`, or a
// whole `queue` (Vercel passes a waitUntil queue). The job queue is on app.locals.aiQueue; server/index.js
// resumes it after a restart.
export function createApp(db, { placementsFile, ai = {} } = {}) {
  const app = express()
  app.use(express.json())

  const store = ai.store ?? (ai.designsDir ? diskStore(ai.designsDir) : designStoreFromEnv())
  const queue =
    ai.queue ??
    createJobQueue(db, {
      generator: ai.generator,
      timeoutMs: ai.timeoutMs,
      now: ai.now,
      store,
      publicDir: ai.publicDir,
      placementsFile, // the placement tool saves here, and jobs read the same file
      manifestFile: ai.manifestFile,
      concurrency: ai.concurrency,
      perMinute: ai.perMinute,
    })
  app.locals.aiQueue = queue

  // Generated designs on the disk store, read-only. Folders are named by the sha256 of the original, so a
  // file at a URL never changes; a day of caching is a safe middle for a demo. (With the Blob store the
  // browser loads them from Blob directly.)
  if (store.kind === 'disk') {
    app.use('/files/designs', express.static(store.dir, { index: false, dotfiles: 'ignore', maxAge: '1d' }))
  }

  app.get('/api/health', async (req, res) => {
    try {
      await db.prepare('select 1 as ok').get()
      res.json({ server: 'ok', database: 'ok' })
    } catch (error) {
      console.error('[health] the database did not answer:', error.message)
      res.status(503).json({ server: 'ok', database: 'down' })
    }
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
