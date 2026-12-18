// bootstrap (server/bootstrap.js): the database gets its starting point once, even when several
// instances start at the same time (Vercel cold starts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SPOTS } from '../../shared/game.config.js'
import { bootstrap } from '../bootstrap.js'
import { openDb } from '../db/index.js'

const cottageSpots = SPOTS.filter((spot) => spot.house === 'cottage')

test('bootstrap gives a new database the starter order: the Cottage spots are open', async () => {
  const sharedDb = await openDb(':memory:')
  const { db, app } = await bootstrap({ openDb: async () => sharedDb })
  assert.equal(db, sharedDb)
  assert.equal(typeof app, 'function')
  const rows = await db.prepare('select spot_id from unlocked_spots').all()
  assert.deepEqual(rows.map((row) => row.spot_id).sort(), cottageSpots.map((spot) => spot.id).sort())
})

test('two bootstraps started together on one database give the starter order once', async () => {
  const sharedDb = await openDb(':memory:')
  await Promise.all([bootstrap({ openDb: async () => sharedDb }), bootstrap({ openDb: async () => sharedDb })])

  const unlocked = await sharedDb.prepare('select count(*) as n from unlocked_spots').get()
  assert.equal(unlocked.n, cottageSpots.length)
  const blooms = await sharedDb.prepare('select reason, count(*) as n from blooms_ledger group by reason order by reason').all()
  assert.deepEqual(
    blooms.filter((row) => row.reason === 'opening' || row.reason === 'starter_order'),
    [
      { reason: 'opening', n: 1 },
      { reason: 'starter_order', n: 1 },
    ],
  )
})

test('bootstrap leaves a member who has already played alone', async () => {
  const sharedDb = await openDb(':memory:')
  await bootstrap({ openDb: async () => sharedDb })
  const before = await sharedDb.prepare('select count(*) as n from blooms_ledger').get()
  await bootstrap({ openDb: async () => sharedDb })
  const after = await sharedDb.prepare('select count(*) as n from blooms_ledger').get()
  assert.equal(after.n, before.n)
})

test('bootstrap passes the queue made by makeQueue to the app', async () => {
  const sharedDb = await openDb(':memory:')
  const queue = { enqueue() {}, async resume() { return [] }, async idle() {} }
  const seen = []
  const { app } = await bootstrap({ openDb: async () => sharedDb, makeQueue: (db) => (seen.push(db), queue) })
  assert.deepEqual(seen, [sharedDb])
  assert.equal(app.locals.aiQueue, queue)
})
