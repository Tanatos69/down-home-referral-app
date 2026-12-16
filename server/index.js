import { fileURLToPath } from 'node:url'
import { createApp } from './app.js'
import { openDb } from './db/index.js'

// Optional secrets and settings live in referral-app/.env (gitignored). Variables
// already in the environment win. Imported modules must read process.env lazily
// (inside functions), because imports run before this line.
try {
  process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)))
} catch {}

// The database is a single file next to this script unless DB_FILE says otherwise
const db = openDb(process.env.DB_FILE ?? fileURLToPath(new URL('./data.db', import.meta.url)))
const port = process.env.PORT ?? 3001

// PLACEMENTS_FILE moves where the dev placement tool saves (default shared/placements.json).
createApp(db, { placementsFile: process.env.PLACEMENTS_FILE }).listen(port, (error) => {
  if (error) throw error
  console.log(`Server running at http://localhost:${port}/api/health`)
})
