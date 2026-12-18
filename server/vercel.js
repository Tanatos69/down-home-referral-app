// The server as a Vercel Function (api/index.js re-exports it). Vercel starts a function instance when a
// request arrives and may keep it for later requests; the first request opens the database, gives a new
// one its starting point and builds the Express app, and the instance reuses all of that afterwards.
// AI jobs run in waitUntil (ai/queue.js) so they can outlive the request that created them.
import { designStoreFromEnv } from './ai/designStore.js'
import { createWaitUntilQueue } from './ai/queue.js'
import { bootstrap } from './bootstrap.js'

// `openDb` is for tests; by default the database is the one DATABASE_URL names.
export function createHandler({ openDb } = {}) {
  let starting = null
  const app = () => {
    starting ??= bootstrap({ openDb, makeQueue: (db) => createWaitUntilQueue(db, { store: designStoreFromEnv() }) }).then(
      ({ app }) => app,
      (error) => {
        starting = null // a failed start is not kept: the next request tries again
        throw error
      },
    )
    return starting
  }

  return async function handler(req, res) {
    try {
      ;(await app())(req, res)
    } catch (error) {
      console.error('[vercel] the server could not start:', error)
      res.statusCode = 503
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: 'The server could not start', database: 'down' }))
    }
  }
}

export default createHandler()
