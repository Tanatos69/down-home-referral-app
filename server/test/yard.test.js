// Tests for blooms, auto-unlock, buying and equipping (server/domain/{blooms,yard}.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OTHER_DESIGN_COST, SPOTS } from '../../shared/game.config.js'
import { openDb } from '../db/index.js'
import { autoUnlock, creditBlooms, debitBlooms, nextSpot, spendBlooms } from '../domain/blooms.js'
import { recordFriendJoin, recordOrder, returnOrder } from '../domain/points.js'
import { buyDesign, equip, getYard, markRevealed, pickFree } from '../domain/yard.js'

const getUser = async (db) => db.prepare('select * from users where id = 1').get()

// Direct edits for test setup.
async function setUser(db, fields) {
  const names = Object.keys(fields)
  await db.prepare(`update users set ${names.map((name) => `${name} = ?`).join(', ')} where id = 1`).run(
    ...Object.values(fields),
  )
}

// Sets the blooms balance with a ledger row for the difference, so the ledger still adds up.
async function setBlooms(db, blooms) {
  const change = blooms - (await getUser(db)).blooms
  await db.prepare("insert into blooms_ledger (user_id, amount, reason) values (1, ?, 'test')").run(change)
  await setUser(db, { blooms })
}

const ledgerBlooms = async (db) =>
  (await db.prepare('select coalesce(sum(amount), 0) as n from blooms_ledger where user_id = 1').get()).n

// unlocked_spots has no id or seq column, so the unlock order is the SPOTS order.
const unlockedIds = async (db) =>
  (await db.prepare('select spot_id from unlocked_spots where user_id = 1').all())
    .map((row) => row.spot_id)
    .sort((a, b) => SPOTS.findIndex((spot) => spot.id === a) - SPOTS.findIndex((spot) => spot.id === b))

const eventNames = async (db) =>
  (
    await db
      .prepare('select name from events where user_id = 1 order by id')
      .all()
  ).map((row) => row.name)

const count = async (db, table) => (await db.prepare(`select count(*) as n from ${table}`).get()).n

// A member who has unlocked the two Cottage spots and has picked cottage-path-1.
async function cottageWithPick() {
  const db = await openDb(':memory:')
  await setBlooms(db, 35)
  await autoUnlock(db, 1)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  return db
}

// A member in the Farmhouse (400 earned) with every Cottage and Farmhouse spot unlocked.
async function farmhouseUnlocked() {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 400 })
  await setBlooms(db, 90)
  await autoUnlock(db, 1)
  return db
}

// An Estate member with all 12 spots unlocked and 90 blooms left.
async function estateUnlocked() {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 9000 })
  await setBlooms(db, 600)
  await autoUnlock(db, 1)
  return db
}

// ---------- auto-unlock ----------

test('3 blooms plus a $120 order (12) reach 15: the Cottage path unlocks and the meter empties', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)

  assert.equal((await getUser(db)).blooms, 0)
  assert.deepEqual(await unlockedIds(db), ['cottage-path'])
  const row = await db.prepare("select * from unlocked_spots where spot_id = 'cottage-path'").get()
  assert.equal(row.revealed, 0)
  assert.equal(row.bloomed, 0)
  // The ledger shows the credit and the spend, and still adds up to the balance.
  const rows = (
    await db
      .prepare('select amount, reason, ref from blooms_ledger where user_id = 1 order by id')
      .all()
  ).map((r) => ({ ...r }))
  assert.deepEqual(rows.slice(1).map((r) => [r.amount, r.reason]), [
    [12, 'order'],
    [-15, 'unlock'],
  ])
  assert.equal(rows[2].ref, 'cottage-path')
  assert.equal(await ledgerBlooms(db), 0)
})

test('an unlock is logged as a spot_unlock event with the spot and its cost', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)
  const event = await db.prepare("select data from events where name = 'spot_unlock'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', cost: 15 })
})

test('one short of the cost unlocks nothing', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 110) // 3 + 11 = 14
  assert.equal((await getUser(db)).blooms, 14)
  assert.deepEqual(await unlockedIds(db), [])
})

test('creditBlooms credits, then unlocks every spot the new total pays for, in order', async () => {
  const db = await openDb(':memory:')
  const unlocked = await creditBlooms(db, 1, 35, 'test', 'ref-1') // 3 + 35 = 38: path 15 + flowers 20
  assert.deepEqual(unlocked, ['cottage-path', 'cottage-flowers'])
  assert.deepEqual(await unlockedIds(db), ['cottage-path', 'cottage-flowers'])
  assert.equal((await getUser(db)).blooms, 3)
  assert.equal(await ledgerBlooms(db), 3)
})

test('creditBlooms refuses a negative or fractional amount', async () => {
  const db = await openDb(':memory:')
  for (const bad of [-1, 1.5, NaN, '5']) {
    await assert.rejects(() => creditBlooms(db, 1, bad, 'test', 'x'), RangeError, `n = ${String(bad)}`)
  }
  assert.equal((await getUser(db)).blooms, 3)
})

test('banked blooms at a fully unlocked Cottage: 100 blooms unlock 2 spots, 65 stay banked', async () => {
  const db = await openDb(':memory:')
  await setBlooms(db, 100)
  await autoUnlock(db, 1)
  assert.deepEqual(await unlockedIds(db), ['cottage-path', 'cottage-flowers'])
  assert.equal((await getUser(db)).blooms, 65) // 100 - 35; the Farmhouse spots wait for the Farmhouse
})

test('moving to the Farmhouse spends the banked blooms on its two spots right away', async () => {
  const db = await openDb(':memory:')
  await setBlooms(db, 100)
  await autoUnlock(db, 1)

  await setUser(db, { total_earned: 400 }) // moving house
  assert.deepEqual(await autoUnlock(db, 1), ['farmhouse-seating', 'farmhouse-beds'])
  assert.equal((await getUser(db)).blooms, 10) // 65 - 25 - 30
  assert.equal(await ledgerBlooms(db), 10)
})

test('an order whose points move the member into a new house unlocks with the banked blooms, even when it pays 0 blooms', async () => {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 395 })
  await setBlooms(db, 100)
  await autoUnlock(db, 1)
  assert.deepEqual(await unlockedIds(db), ['cottage-path', 'cottage-flowers'])
  assert.equal((await getUser(db)).blooms, 65)

  // $2.50 is 5 points (395 -> 400, the Farmhouse) and floor(2.5 / 10) = 0 blooms.
  assert.equal((await recordOrder(db, 1, 2.5)).blooms, 0)
  assert.deepEqual((await unlockedIds(db)).slice(2), ['farmhouse-seating', 'farmhouse-beds'])
  assert.equal((await getUser(db)).blooms, 10) // 65 - 25 - 30
})

test('a friend join whose points move the member into a new house unlocks that house\'s spots', async () => {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 395 }) // a join is worth 10 points: 405 is the Farmhouse
  await setBlooms(db, 100)
  await recordFriendJoin(db, 1) // 105 blooms
  assert.deepEqual(await unlockedIds(db), ['cottage-path', 'cottage-flowers', 'farmhouse-seating', 'farmhouse-beds'])
  assert.equal((await getUser(db)).blooms, 15)
})

test('a spot in a higher house stays locked however many blooms there are, and spots unlock in order', async () => {
  const db = await openDb(':memory:') // Cottage
  await setBlooms(db, 1000)
  await autoUnlock(db, 1)
  assert.deepEqual(await unlockedIds(db), ['cottage-path', 'cottage-flowers'])

  await setUser(db, { total_earned: 1900 }) // Manor: Farmhouse and Manor spots, but not the Estate
  await autoUnlock(db, 1)
  assert.deepEqual(await unlockedIds(db), SPOTS.slice(0, 6).map((spot) => spot.id))
  assert.equal((await getUser(db)).blooms, 1000 - (15 + 20 + 25 + 30 + 35 + 40))
})

test('an Estate member unlocks all 12 spots in order', async () => {
  const db = await estateUnlocked()
  assert.deepEqual(await unlockedIds(db), SPOTS.map((spot) => spot.id))
  assert.equal((await getUser(db)).blooms, 600 - SPOTS.reduce((sum, spot) => sum + spot.cost, 0))
  assert.equal(await nextSpot(db, 1), null)
})

test('autoUnlock with nothing to do changes nothing and returns an empty list', async () => {
  const db = await openDb(':memory:')
  assert.deepEqual(await autoUnlock(db, 1), [])
  assert.equal(await count(db, 'blooms_ledger'), 1)
})

test('nextSpot is the lowest spot not yet unlocked, with its cost', async () => {
  const db = await openDb(':memory:')
  assert.deepEqual(await nextSpot(db, 1), { spotId: 'cottage-path', cost: 15 })
  await recordOrder(db, 1, 120)
  assert.deepEqual(await nextSpot(db, 1), { spotId: 'cottage-flowers', cost: 20 })
})

test('a return takes blooms off, floors at 0 and never unlocks anything', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 100) // 3 + 10 = 13: nothing unlocked
  await setUser(db, { blooms: 100 }) // a big balance that autoUnlock would spend
  await returnOrder(db, 1, order.orderId)
  assert.equal((await getUser(db)).blooms, 90)
  assert.deepEqual(await unlockedIds(db), []) // only a credit unlocks
})

test('debitBlooms floors at 0 and reports what was really taken off', async () => {
  const db = await openDb(':memory:')
  assert.equal(await debitBlooms(db, 1, 10, 'return', 'x'), -3)
  assert.equal((await getUser(db)).blooms, 0)
  assert.equal(await debitBlooms(db, 1, 10, 'return', 'x'), 0)
  assert.equal(await ledgerBlooms(db), 0)
})

test('spendBlooms takes blooms off, and throws INSUFFICIENT_BLOOMS (409) when short', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => spendBlooms(db, 1, 4, 'buy', 'x'), { status: 409, code: 'INSUFFICIENT_BLOOMS' })
  assert.equal((await getUser(db)).blooms, 3)
  await spendBlooms(db, 1, 3, 'buy', 'x')
  assert.equal((await getUser(db)).blooms, 0)
})

test('a failure in the middle of an unlock rolls back the credit, the points and the events', async () => {
  const db = await openDb(':memory:')
  await db.exec(`create function fail_unlock_fn() returns trigger language plpgsql as $$
           begin raise exception 'disk full'; end $$;
         create trigger fail_unlock before insert on unlocked_spots
           for each row execute function fail_unlock_fn()`)
  const before = {
    user: { ...(await getUser(db)) },
    points: await count(db, 'points_ledger'),
    blooms: await count(db, 'blooms_ledger'),
    events: await count(db, 'events'),
  }

  await assert.rejects(() => recordOrder(db, 1, 120), /disk full/) // 3 + 12 = 15 starts an unlock
  assert.deepEqual({ ...(await getUser(db)) }, before.user)
  assert.equal(await count(db, 'points_ledger'), before.points)
  assert.equal(await count(db, 'blooms_ledger'), before.blooms)
  assert.equal(await count(db, 'events'), before.events)
})

// ---------- getYard ----------

test('a new member sees an empty Cottage and a meter at 3 of 15', async () => {
  const db = await openDb(':memory:')
  const yard = await getYard(db, 1, 'cottage')
  const empty = { unlocked: false, revealed: false, equipped: null, owned: [], canCreate: false, aiDesigns: [] }
  assert.deepEqual(yard, {
    house: 'cottage',
    locked: false,
    scenes: [
      {
        sceneId: 'cottage',
        spots: [
          { spotId: 'cottage-path', ...empty },
          { spotId: 'cottage-flowers', ...empty },
        ],
      },
    ],
    meter: { blooms: 3, nextCost: 15 },
    newSpots: [],
  })
})

test('a freshly unlocked spot is a new spot until it is revealed', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)
  let yard = await getYard(db, 1, 'cottage')
  assert.deepEqual(yard.newSpots, ['cottage-path'])
  assert.deepEqual(yard.scenes[0].spots[0], {
    spotId: 'cottage-path',
    unlocked: true,
    revealed: false,
    equipped: null,
    owned: [],
    canCreate: false,
    aiDesigns: [],
  })
  assert.deepEqual(yard.meter, { blooms: 0, nextCost: 20 })

  await markRevealed(db, 1, 'cottage-path')
  yard = await getYard(db, 1, 'cottage')
  assert.deepEqual(yard.newSpots, [])
  assert.equal(yard.scenes[0].spots[0].revealed, true)
})

test('a house above the member shows its scenes and spot ids but nothing about owned or equipped designs', async () => {
  const db = await openDb(':memory:')
  const farmhouse = await getYard(db, 1, 'farmhouse')
  assert.equal(farmhouse.locked, true)
  assert.equal(farmhouse.house, 'farmhouse')
  assert.deepEqual(
    farmhouse.scenes.map((scene) => [scene.sceneId, scene.spots.map((spot) => spot.spotId)]),
    [['farmhouse', ['farmhouse-seating', 'farmhouse-beds']]],
  )
  assert.deepEqual(farmhouse.newSpots, [])

  const manor = await getYard(db, 1, 'manor')
  assert.deepEqual(manor.scenes.map((scene) => scene.sceneId), ['manor-garden', 'manor-space'])
  const estate = await getYard(db, 1, 'estate')
  assert.equal(estate.scenes.length, 6)
  assert.equal(estate.scenes.flatMap((scene) => scene.spots).length, 6)
  for (const spot of [...farmhouse.scenes, ...manor.scenes, ...estate.scenes].flatMap((scene) => scene.spots)) {
    assert.deepEqual(
      { ...spot, spotId: undefined },
      { spotId: undefined, unlocked: false, revealed: false, equipped: null, owned: [], canCreate: false, aiDesigns: [] },
    )
  }
  assert.deepEqual(farmhouse.meter, { blooms: 3, nextCost: 15 }) // the meter does not depend on the house viewed
})

test('after a return drops the member out of a house, that house is fogged and hides what they have there', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 25) // 350 -> 400: Farmhouse
  await setBlooms(db, 1000)
  await autoUnlock(db, 1)
  await pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-2')
  assert.equal((await getYard(db, 1, 'farmhouse')).scenes[0].spots[0].equipped, 'farmhouse-seating-2')

  await returnOrder(db, 1, order.orderId) // back to 350: Cottage
  const yard = await getYard(db, 1, 'farmhouse')
  assert.equal(yard.locked, true)
  assert.equal(yard.scenes[0].spots[0].equipped, null)
  assert.deepEqual(yard.scenes[0].spots[0].owned, [])
  assert.equal(await count(db, 'owned_designs'), 1) // still owned, just not shown
  assert.equal((await getYard(db, 1, 'cottage')).locked, false)
})

test('an unknown house is a 404', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => getYard(db, 1, 'castle'), { status: 404 })
  await assert.rejects(() => getYard(db, 1, undefined), { status: 404 })
})

test('the meter has no next cost once every spot is unlocked', async () => {
  const db = await estateUnlocked()
  assert.deepEqual((await getYard(db, 1, 'estate')).meter, { blooms: 90, nextCost: null })
})

test('owned lists every design in the spot and equipped names the one in use', async () => {
  const db = await cottageWithPick()
  await setBlooms(db, 25)
  await buyDesign(db, 1, 'cottage-path-3')
  const spot = (await getYard(db, 1, 'cottage')).scenes[0].spots[0]
  assert.deepEqual(spot.owned, ['cottage-path-1', 'cottage-path-3'])
  assert.equal(spot.equipped, 'cottage-path-1')
})

test('owned and equipped also work with AI design ids', async () => {
  const db = await cottageWithPick()
  await db.prepare("insert into owned_designs (user_id, design_ref, spot_id, source) values (1, '7', 'cottage-path', 'ai')").run()
  await equip(db, 1, 'cottage-path', '7')
  const spot = (await getYard(db, 1, 'cottage')).scenes[0].spots[0]
  assert.deepEqual(spot.owned, ['cottage-path-1', '7'])
  assert.equal(spot.equipped, '7')
})

test('canCreate: false on an empty spot and on the Estate Court, true on an equipped layer spot', async () => {
  const db = await cottageWithPick()
  const cottage = (await getYard(db, 1, 'cottage')).scenes[0].spots
  assert.equal(cottage[0].canCreate, true) // path has an equipped design
  assert.equal(cottage[1].canCreate, false) // flower beds are empty

  const estate = await estateUnlocked()
  const estateYard = await getYard(estate, 1, 'estate')
  const spots = Object.fromEntries(
    estateYard.scenes.flatMap((scene) => scene.spots).map((spot) => [spot.spotId, spot]),
  )
  assert.equal(spots['estate-court'].equipped, 'estate-court-1') // equipped, but a whole-scene swap
  assert.equal(spots['estate-court'].canCreate, false)
  assert.equal(spots['estate-lawn'].canCreate, false) // unlocked and empty
  await pickFree(estate, 1, 'estate-lawn', 'estate-lawn-1')
  const estateAfter = await getYard(estate, 1, 'estate')
  assert.equal(
    estateAfter.scenes.flatMap((scene) => scene.spots).find((s) => s.spotId === 'estate-lawn').canCreate,
    true,
  )
})

// ---------- Estate Court ----------

test('unlocking the Estate Court owns and equips the tennis design, and the free pick refuses it', async () => {
  const db = await estateUnlocked()
  const court = await db.prepare("select * from owned_designs where spot_id = 'estate-court'").all()
  assert.equal(court.length, 1)
  assert.equal(court[0].design_ref, 'estate-court-1')
  assert.equal(court[0].source, 'design')
  assert.equal(court[0].ever_equipped, 1)
  assert.equal(
    (await db.prepare("select design_ref from equipped where spot_id = 'estate-court'").get()).design_ref,
    'estate-court-1',
  )
  await assert.rejects(() => pickFree(db, 1, 'estate-court', 'estate-court-2'), { status: 409 })
  // No other spot owns or equips anything on unlock.
  assert.equal(await count(db, 'owned_designs'), 1)
  assert.equal(await count(db, 'equipped'), 1)
})

test('the Estate Court can buy another design (70) and swap to it', async () => {
  const db = await estateUnlocked()
  await setBlooms(db, 70)
  await buyDesign(db, 1, 'estate-court-2')
  assert.equal((await getUser(db)).blooms, 0)
  await equip(db, 1, 'estate-court', 'estate-court-2')
  const court = (await getYard(db, 1, 'estate')).scenes.flatMap((scene) => scene.spots).find((s) => s.spotId === 'estate-court')
  assert.deepEqual(court.owned, ['estate-court-1', 'estate-court-2'])
  assert.equal(court.equipped, 'estate-court-2')
})

// ---------- pickFree ----------

test('pickFree owns and equips the design, costs nothing and logs design_pick', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120) // unlocks the path
  await setBlooms(db, 9)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-2')

  const owned = await db.prepare('select * from owned_designs').all()
  assert.equal(owned.length, 1)
  assert.deepEqual(
    { ref: owned[0].design_ref, spot: owned[0].spot_id, source: owned[0].source, ever: owned[0].ever_equipped },
    { ref: 'cottage-path-2', spot: 'cottage-path', source: 'design', ever: 1 },
  )
  assert.equal((await db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get()).design_ref, 'cottage-path-2')
  assert.equal((await getUser(db)).blooms, 9)
  const event = await db.prepare("select data from events where name = 'design_pick'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', optionId: 'cottage-path-2' })
})

test('pickFree needs an unlocked spot and a spot with no owned design yet', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => pickFree(db, 1, 'cottage-path', 'cottage-path-1'), { status: 409 }) // locked
  assert.equal(await count(db, 'owned_designs'), 0)

  await recordOrder(db, 1, 120)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  await assert.rejects(() => pickFree(db, 1, 'cottage-path', 'cottage-path-2'), { status: 409 }) // already picked
  assert.equal(await count(db, 'owned_designs'), 1)
  assert.equal((await eventNames(db)).filter((name) => name === 'design_pick').length, 1)
})

test('pickFree answers 404 for an unknown spot or option, and 400 for a bad id', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)
  await assert.rejects(() => pickFree(db, 1, 'cottage-moat', 'cottage-path-1'), { status: 404 })
  await assert.rejects(() => pickFree(db, 1, 'cottage-path', 'cottage-path-9'), { status: 404 })
  await assert.rejects(() => pickFree(db, 1, 'cottage-path', 'cottage-flowers-1'), { status: 404 }) // another spot's design
  await assert.rejects(() => pickFree(db, 1, undefined, 'cottage-path-1'), { status: 400 })
  await assert.rejects(() => pickFree(db, 1, 'cottage-path', 42), { status: 400 })
  assert.equal(await count(db, 'owned_designs'), 0)
})

// ---------- buyDesign ----------

test('buyDesign at 24 blooms for a Cottage design is INSUFFICIENT_BLOOMS; at 25 it is owned and the meter drops to 0', async () => {
  const db = await cottageWithPick()
  await setBlooms(db, 24)
  await assert.rejects(() => buyDesign(db, 1, 'cottage-path-2'), { status: 409, code: 'INSUFFICIENT_BLOOMS' })
  assert.equal((await getUser(db)).blooms, 24)
  assert.equal(await count(db, 'owned_designs'), 1)
  assert.equal((await eventNames(db)).includes('design_buy'), false)

  await setBlooms(db, 25)
  await buyDesign(db, 1, 'cottage-path-2')
  assert.equal((await getUser(db)).blooms, 0)
  const bought = await db.prepare("select * from owned_designs where design_ref = 'cottage-path-2'").get()
  assert.deepEqual(
    { spot: bought.spot_id, source: bought.source, ever: bought.ever_equipped },
    { spot: 'cottage-path', source: 'design', ever: 0 },
  )
  // It owns only: the free pick stays in use.
  assert.equal((await db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get()).design_ref, 'cottage-path-1')
  const ledger = await db.prepare("select amount, reason, ref from blooms_ledger where reason = 'buy'").get()
  assert.deepEqual({ ...ledger }, { amount: -25, reason: 'buy', ref: 'cottage-path-2' })
  assert.equal(await ledgerBlooms(db), 0)
  const event = await db.prepare("select data from events where name = 'design_buy'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', optionId: 'cottage-path-2', cost: 25 })
})

test('the price of another design follows the house of its spot', async () => {
  const db = await farmhouseUnlocked()
  assert.equal((await getUser(db)).blooms, 90 - (15 + 20 + 25 + 30))
  await pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  await setBlooms(db, OTHER_DESIGN_COST.farmhouse - 1)
  await assert.rejects(() => buyDesign(db, 1, 'farmhouse-seating-2'), { code: 'INSUFFICIENT_BLOOMS' })
  await setBlooms(db, OTHER_DESIGN_COST.farmhouse)
  await buyDesign(db, 1, 'farmhouse-seating-2')
  assert.equal((await getUser(db)).blooms, 0)
  assert.equal(OTHER_DESIGN_COST.farmhouse, 40)
})

// A refusal that is about the spot or the design, not about the balance.
const notAboutBlooms = (error) => error.status === 409 && error.code !== 'INSUFFICIENT_BLOOMS'

test('buyDesign needs an unlocked spot, a free pick first, and a design not yet owned', async () => {
  const db = await openDb(':memory:')
  await setBlooms(db, 100) // plenty, but nothing has been unlocked yet
  await assert.rejects(() => buyDesign(db, 1, 'cottage-path-2'), notAboutBlooms) // locked
  await autoUnlock(db, 1)
  await assert.rejects(() => buyDesign(db, 1, 'cottage-path-2'), notAboutBlooms) // no free pick yet
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  await assert.rejects(() => buyDesign(db, 1, 'cottage-path-1'), notAboutBlooms) // the free pick is owned
  await buyDesign(db, 1, 'cottage-path-2')
  await assert.rejects(() => buyDesign(db, 1, 'cottage-path-2'), notAboutBlooms) // twice
  assert.equal((await getUser(db)).blooms, 65 - 25)
  assert.equal(await count(db, 'owned_designs'), 2)
})

test('buyDesign refuses a spot in a house above the member, and unknown designs', async () => {
  const db = await farmhouseUnlocked()
  await pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  await setBlooms(db, 100)
  await setUser(db, { total_earned: 350 }) // dropped back to the Cottage after a return
  await assert.rejects(() => buyDesign(db, 1, 'farmhouse-seating-2'), notAboutBlooms)
  await assert.rejects(() => buyDesign(db, 1, 'farmhouse-seating-9'), { status: 404 })
  await assert.rejects(() => buyDesign(db, 1, 17), { status: 400 })
  assert.equal((await getUser(db)).blooms, 100)
})

// ---------- equip ----------

test('equip switches to an owned design, marks it as used and logs design_swap', async () => {
  const db = await cottageWithPick()
  await setBlooms(db, 25)
  await buyDesign(db, 1, 'cottage-path-2')
  assert.equal(
    (await db.prepare("select ever_equipped from owned_designs where design_ref = 'cottage-path-2'").get()).ever_equipped,
    0,
  )

  await equip(db, 1, 'cottage-path', 'cottage-path-2')
  assert.equal((await db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get()).design_ref, 'cottage-path-2')
  assert.equal(
    (await db.prepare("select ever_equipped from owned_designs where design_ref = 'cottage-path-2'").get()).ever_equipped,
    1,
  )
  assert.equal(await count(db, 'equipped'), 1)
  const event = await db.prepare("select data from events where name = 'design_swap'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', designRef: 'cottage-path-2', from: 'cottage-path-1' })
  assert.equal((await getUser(db)).blooms, 0) // equipping is free
})

test('equipping the design already in use changes nothing and logs nothing', async () => {
  const db = await cottageWithPick()
  await equip(db, 1, 'cottage-path', 'cottage-path-1')
  assert.equal((await eventNames(db)).includes('design_swap'), false)
})

test('equip refuses a design that is not owned, not owned for that spot, or in a locked spot', async () => {
  const db = await cottageWithPick()
  await assert.rejects(() => equip(db, 1, 'cottage-path', 'cottage-path-2'), { status: 409 }) // not owned
  await assert.rejects(() => equip(db, 1, 'cottage-flowers', 'cottage-path-1'), { status: 409 }) // owned for another spot
  await assert.rejects(() => equip(db, 1, 'farmhouse-seating', 'farmhouse-seating-1'), { status: 409 }) // locked
  await assert.rejects(() => equip(db, 1, 'cottage-moat', 'x'), { status: 404 })
  await assert.rejects(() => equip(db, 1, 'cottage-path', undefined), { status: 400 })
  assert.equal((await db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get()).design_ref, 'cottage-path-1')
  assert.equal((await eventNames(db)).includes('design_swap'), false)
})

test('pickFree on the Estate Court says the starting design is already in place', async () => {
  const db = await estateUnlocked()
  await assert.rejects(() => pickFree(db, 1, 'estate-court', 'estate-court-2'), (error) => {
    assert.equal(error.status, 409)
    assert.match(error.message, /court/i)
    assert.match(error.message, /starting design is already in place/)
    return true
  })
})

// ---------- a house the member has dropped out of ----------

test('a return that drops the member below a house locks its spots until the house is earned back', async () => {
  const db = await openDb(':memory:')
  const up = await recordOrder(db, 1, 25) // 350 -> 400: Farmhouse
  await setBlooms(db, 1000)
  await autoUnlock(db, 1)
  await pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-2')
  await buyDesign(db, 1, 'farmhouse-seating-1')
  assert.equal(await count(db, 'owned_designs'), 2)

  await returnOrder(db, 1, up.orderId) // back to 350: Cottage
  await assert.rejects(() => pickFree(db, 1, 'farmhouse-beds', 'farmhouse-beds-1'), { status: 409 }) // not picked yet
  await assert.rejects(() => equip(db, 1, 'farmhouse-seating', 'farmhouse-seating-1'), { status: 409 }) // owned
  assert.equal(await count(db, 'owned_designs'), 2) // nothing is deleted
  assert.equal((await db.prepare("select design_ref from equipped where spot_id = 'farmhouse-seating'").get()).design_ref, 'farmhouse-seating-2')

  await recordOrder(db, 1, 25) // 350 -> 400 again: Farmhouse
  await equip(db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  assert.equal((await db.prepare("select design_ref from equipped where spot_id = 'farmhouse-seating'").get()).design_ref, 'farmhouse-seating-1')
  await pickFree(db, 1, 'farmhouse-beds', 'farmhouse-beds-1')
  assert.equal(await count(db, 'owned_designs'), 3)
})

// ---------- markRevealed ----------

test('markRevealed sets revealed once and logs design_reveal once', async () => {
  const db = await openDb(':memory:')
  await recordOrder(db, 1, 120)
  assert.equal(await markRevealed(db, 1, 'cottage-path'), true)
  assert.equal((await db.prepare("select revealed from unlocked_spots where spot_id = 'cottage-path'").get()).revealed, 1)
  assert.equal(await markRevealed(db, 1, 'cottage-path'), false) // already revealed
  assert.equal((await eventNames(db)).filter((name) => name === 'design_reveal').length, 1)
  const event = await db.prepare("select data from events where name = 'design_reveal'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path' })
})

test('markRevealed refuses a locked spot and an unknown one', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => markRevealed(db, 1, 'cottage-path'), { status: 409 })
  await assert.rejects(() => markRevealed(db, 1, 'cottage-moat'), { status: 404 })
  await assert.rejects(() => markRevealed(db, 1, null), { status: 400 })
})

// ---------- whole-game consistency ----------

test('the blooms ledger adds up to the balance after unlocks, buys and returns', async () => {
  const db = await openDb(':memory:')
  const a = await recordOrder(db, 1, 120)
  await recordOrder(db, 1, 200, { friend: 'later' })
  await recordFriendJoin(db, 1)
  await pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  await creditBlooms(db, 1, 60, 'test', 'x') // pays for the flower beds and the Farmhouse seating, leaving 25
  await buyDesign(db, 1, 'cottage-path-3')
  await returnOrder(db, 1, a.orderId)
  assert.equal(await ledgerBlooms(db), (await getUser(db)).blooms)
})
