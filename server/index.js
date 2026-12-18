import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { recoverStaleJobs } from './ai/jobs.js'
import { openDb } from './db/index.js'
import { giveStarterOrder, isUntouched } from './domain/starter.js'

// Optional secrets and settings live in referral-app/.env (gitignored). Variables
// already in the environment win. Imported modules must read process.env lazily
// (inside functions), because imports run before this line.
try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)))
} catch {}

// The database is a single file next to this script unless DB_FILE says otherwise
const db = openDb(process.env.DB_FILE ?? fileURLToPath(new URL('./data.db', import.meta.url)))

// A new database starts where the member has already placed an order and can decorate at once.
if (isUntouched(db)) giveStarterOrder(db)
const port = process.env.PORT ?? 3001

// PLACEMENTS_FILE moves where the dev placement tool saves (default shared/placements.json).
const app = createApp(db, { placementsFile: process.env.PLACEMENTS_FILE })

// A restart forgets the in-memory job queue. Jobs older than the job timeout are failed and their
// held points released; younger ones go back in the queue and run again.
const failed = recoverStaleJobs(db)
const resumed = app.locals.aiQueue.resume()
if (failed.length > 0 || resumed.length > 0) {
  console.log(`AI jobs after the restart: ${failed.length} failed and refunded, ${resumed.length} resumed`)
}

app.listen(port, (error) => {
  if (error) throw error
  console.log(`Server running at http://localhost:${port}/api/health`)
})
