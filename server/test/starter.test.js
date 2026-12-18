// The starting point (server/domain/starter.js): a member who has already placed an order and can
// decorate the first house at once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SEED_USER, SPOTS, STARTER } from '../../shared/game.config.js'
import { openDb, resetSeedUser } from '../db/index.js'
import { readMe } from '../domain/me.js'
import { recordOrder } from '../domain/points.js'
import { giveStarterOrder, isUntouched } from '../domain/starter.js'
import { getYard, pickFree } from '../domain/yard.js'

const cottageSpots = SPOTS.filter((spot) => spot.house === 'cottage')

test('the starter order opens exactly the Cottage spots, leaves the member in the Cottage and keeps their points', async () => {
  const db = await openDb(':memory:')
  const unlocked = await giveStarterOrder(db)

  assert.deepEqual(unlocked, cottageSpots.map((spot) => spot.id))
  const me = await readMe(db, 1)
  assert.equal(me.house, 'cottage')
  assert.equal(me.blooms, 0, 'the seed blooms plus the starter blooms were exactly enough for the two Cottage spots')
  assert.equal(me.pointBalance, 350)
  assert.equal(me.totalEarned, 350)

  const spots = await db.prepare('select spot_id, revealed from unlocked_spots order by spot_id').all()
  assert.deepEqual(
    spots.map((row) => ({ ...row })),
    cottageSpots.map((spot) => ({ spot_id: spot.id, revealed: 0 })).sort((a, b) => a.spot_id.localeCompare(b.spot_id)),
  )
  assert.equal(
    SEED_USER.blooms + STARTER.blooms,
    cottageSpots.reduce((sum, spot) => sum + spot.cost, 0),
    'the blooms the member has pay for the Cottage spots, no more',
  )
})

test('the starter is booked like any other bloom credit: the ledger adds up and the unlocks are logged', async () => {
  const db = await openDb(':memory:')
  await giveStarterOrder(db)

  const ledger = (await db.prepare('select coalesce(sum(amount), 0) as total from blooms_ledger where user_id = 1').get()).total
  assert.equal(ledger, (await readMe(db, 1)).blooms)
  assert.deepEqual(
    (await db.prepare("select reason from blooms_ledger where reason = 'starter_order'").all()).map((row) => row.reason),
    ['starter_order'],
  )
  const logged = (await db.prepare("select data from events where name = 'spot_unlock'").all()).map((row) => JSON.parse(row.data).spotId)
  assert.deepEqual(logged, cottageSpots.map((spot) => spot.id))
})

test('after the starter the member can pick a free design in the first spot', async () => {
  const db = await openDb(':memory:')
  await giveStarterOrder(db)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')

  const path = (await getYard(db, 1, 'cottage')).scenes.flatMap((scene) => scene.spots).find((spot) => spot.spotId === 'cottage-path')
  assert.equal(path.unlocked, true)
  assert.equal(path.equipped, 'cottage-path-1')
})

test('isUntouched is true for the seed, false once anything has happened, and true again after a reset', async () => {
  const db = await openDb(':memory:')
  assert.equal(await isUntouched(db), true)

  await giveStarterOrder(db)
  assert.equal(await isUntouched(db), false, 'the starter itself counts')

  await resetSeedUser(db)
  assert.equal(await isUntouched(db), true)

  await recordOrder(db, 1, 40)
  assert.equal(await isUntouched(db), false, 'an order counts')
})
