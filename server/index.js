import { fileURLToPath } from 'node:url'
import { recoverStaleJobs } from './ai/jobs.js'
import { bootstrap } from './bootstrap.js'

// Optional secrets and settings live in referral-app/.env (gitignored). Variables
// already in the environment win. Imported modules must read process.env lazily
// (inside functions), because imports run before this line.
try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)))
} catch {}

// The database is Postgres (DATABASE_URL), or PGlite saved in server/pgdata (DB_DIR moves it).
const { app, db } = await bootstrap()
const port = process.env.PORT ?? 3001

// A restart forgets the in-memory job queue. Jobs older than the job timeout are failed and their
// held points released; younger ones go back in the queue and run again.
const failed = await recoverStaleJobs(db)
const resumed = await app.locals.aiQueue.resume()
if (failed.length > 0 || resumed.length > 0) {
  console.log(`AI jobs after the restart: ${failed.length} failed and refunded, ${resumed.length} resumed`)
}

app.listen(port, (error) => {
  if (error) throw error
  console.log(`Server running at http://localhost:${port}/api/health`)
})
