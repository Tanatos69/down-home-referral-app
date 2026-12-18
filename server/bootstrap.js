// Starts the game's server pieces: opens the database, gives a new database its starting point and builds the
// Express app. server/index.js (a long-running local server) and server/vercel.js (a Vercel Function) both
// use it. `openDb` and `makeQueue` are for the caller to replace: tests pass their own database, Vercel
// passes the waitUntil queue (made after the database exists, so it can run jobs on it).
import { SEED_USER } from '../shared/game.config.js'
import { createApp } from './app.js'
import { openDb as defaultOpenDb, transaction } from './db/index.js'
import { giveStarterOrder, isUntouched } from './domain/starter.js'
import { lockUser } from './domain/user.js'

export async function bootstrap({ openDb = defaultOpenDb, makeQueue } = {}) {
  const db = await openDb()

  // A new database starts where the member has already placed an order and can decorate at once. Under the
  // member's row lock, so two instances that start together give the starter order once.
  await transaction(db, async () => {
    await lockUser(db, SEED_USER.id)
    if (await isUntouched(db)) await giveStarterOrder(db)
  })

  // PLACEMENTS_FILE moves where the dev placement tool saves (default shared/placements.json).
  const app = createApp(db, { placementsFile: process.env.PLACEMENTS_FILE, ai: { queue: makeQueue?.(db) } })
  return { db, app }
}
