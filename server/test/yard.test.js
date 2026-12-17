// Tests for blooms, auto-unlock, buying and equipping (server/domain/{blooms,yard}.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OTHER_DESIGN_COST, SPOTS } from '../../shared/game.config.js'
import { openDb } from '../db/index.js'
import { autoUnlock, creditBlooms, debitBlooms, nextSpot, spendBlooms } from '../domain/blooms.js'
import { recordFriendJoin, recordOrder, returnOrder } from '../domain/points.js'
import { buyDesign, equip, getYard, markRevealed, pickFree } from '../domain/yard.js'

const getUser = (db) => db.prepare('select * from users where id = 1').get()

// Direct edits for test setup.
function setUser(db, fields) {
  const names = Object.keys(fields)
  db.prepare(`update users set ${names.map((name) => `${name} = ?`).join(', ')} where id = 1`).run(
    ...Object.values(fields),
  )
}

// Sets the blooms balance with a ledger row for the difference, so the ledger still adds up.
function setBlooms(db, blooms) {
  const change = blooms - getUser(db).blooms
  db.prepare("insert into blooms_ledger (user_id, amount, reason) values (1, ?, 'test')").run(change)
  setUser(db, { blooms })
}

const ledgerBlooms = (db) => db.prepare('select coalesce(sum(amount), 0) as n from blooms_ledger where user_id = 1').get().n

const unlockedIds = (db) =>
  db
    .prepare('select spot_id from unlocked_spots where user_id = 1 order by rowid')
    .all()
    .map((row) => row.spot_id)

const eventNames = (db) =>
  db
    .prepare('select name from events where user_id = 1 order by id')
    .all()
    .map((row) => row.name)

const count = (db, table) => db.prepare(`select count(*) as n from ${table}`).get().n

// A member who has unlocked the two Cottage spots and has picked cottage-path-1.
function cottageWithPick() {
  const db = openDb(':memory:')
  setBlooms(db, 35)
  autoUnlock(db, 1)
  pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  return db
}

// A member in the Farmhouse (400 earned) with every Cottage and Farmhouse spot unlocked.
function farmhouseUnlocked() {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 400 })
  setBlooms(db, 90)
  autoUnlock(db, 1)
  return db
}

// An Estate member with all 12 spots unlocked and 90 blooms left.
function estateUnlocked() {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 9000 })
  setBlooms(db, 600)
  autoUnlock(db, 1)
  return db
}

// ---------- auto-unlock ----------

test('3 blooms plus a $120 order (12) reach 15: the Cottage path unlocks and the meter empties', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120)

  assert.equal(getUser(db).blooms, 0)
  assert.deepEqual(unlockedIds(db), ['cottage-path'])
  const row = db.prepare("select * from unlocked_spots where spot_id = 'cottage-path'").get()
  assert.equal(row.revealed, 0)
  assert.equal(row.bloomed, 0)
  // The ledger shows the credit and the spend, and still adds up to the balance.
  const rows = db
    .prepare('select amount, reason, ref from blooms_ledger where user_id = 1 order by id')
    .all()
    .map((r) => ({ ...r }))
  assert.deepEqual(rows.slice(1).map((r) => [r.amount, r.reason]), [
    [12, 'order'],
    [-15, 'unlock'],
  ])
  assert.equal(rows[2].ref, 'cottage-path')
  assert.equal(ledgerBlooms(db), 0)
})

test('an unlock is logged as a spot_unlock event with the spot and its cost', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120)
  const event = db.prepare("select data from events where name = 'spot_unlock'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', cost: 15 })
})

test('one short of the cost unlocks nothing', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 110) // 3 + 11 = 14
  assert.equal(getUser(db).blooms, 14)
  assert.deepEqual(unlockedIds(db), [])
})

test('creditBlooms credits, then unlocks every spot the new total pays for, in order', () => {
  const db = openDb(':memory:')
  const unlocked = creditBlooms(db, 1, 35, 'test', 'ref-1') // 3 + 35 = 38: path 15 + flowers 20
  assert.deepEqual(unlocked, ['cottage-path', 'cottage-flowers'])
  assert.deepEqual(unlockedIds(db), ['cottage-path', 'cottage-flowers'])
  assert.equal(getUser(db).blooms, 3)
  assert.equal(ledgerBlooms(db), 3)
})

test('creditBlooms refuses a negative or fractional amount', () => {
  const db = openDb(':memory:')
  for (const bad of [-1, 1.5, NaN, '5']) {
    assert.throws(() => creditBlooms(db, 1, bad, 'test', 'x'), RangeError, `n = ${String(bad)}`)
  }
  assert.equal(getUser(db).blooms, 3)
})

test('banked blooms at a fully unlocked Cottage: 100 blooms unlock 2 spots, 65 stay banked', () => {
  const db = openDb(':memory:')
  setBlooms(db, 100)
  autoUnlock(db, 1)
  assert.deepEqual(unlockedIds(db), ['cottage-path', 'cottage-flowers'])
  assert.equal(getUser(db).blooms, 65) // 100 - 35; the Farmhouse spots wait for the Farmhouse
})

test('moving to the Farmhouse spends the banked blooms on its two spots right away', () => {
  const db = openDb(':memory:')
  setBlooms(db, 100)
  autoUnlock(db, 1)

  setUser(db, { total_earned: 400 }) // moving house
  assert.deepEqual(autoUnlock(db, 1), ['farmhouse-seating', 'farmhouse-beds'])
  assert.equal(getUser(db).blooms, 10) // 65 - 25 - 30
  assert.equal(ledgerBlooms(db), 10)
})

test('an order whose points move the member into a new house unlocks with the banked blooms, even when it pays 0 blooms', () => {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 395 })
  setBlooms(db, 100)
  autoUnlock(db, 1)
  assert.deepEqual(unlockedIds(db), ['cottage-path', 'cottage-flowers'])
  assert.equal(getUser(db).blooms, 65)

  // $2.50 is 5 points (395 -> 400, the Farmhouse) and floor(2.5 / 10) = 0 blooms.
  assert.equal(recordOrder(db, 1, 2.5).blooms, 0)
  assert.deepEqual(unlockedIds(db).slice(2), ['farmhouse-seating', 'farmhouse-beds'])
  assert.equal(getUser(db).blooms, 10) // 65 - 25 - 30
})

test('a friend join whose points move the member into a new house unlocks that house\'s spots', () => {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 395 }) // a join is worth 10 points: 405 is the Farmhouse
  setBlooms(db, 100)
  recordFriendJoin(db, 1) // 105 blooms
  assert.deepEqual(unlockedIds(db), ['cottage-path', 'cottage-flowers', 'farmhouse-seating', 'farmhouse-beds'])
  assert.equal(getUser(db).blooms, 15)
})

test('a spot in a higher house stays locked however many blooms there are, and spots unlock in order', () => {
  const db = openDb(':memory:') // Cottage
  setBlooms(db, 1000)
  autoUnlock(db, 1)
  assert.deepEqual(unlockedIds(db), ['cottage-path', 'cottage-flowers'])

  setUser(db, { total_earned: 1900 }) // Manor: Farmhouse and Manor spots, but not the Estate
  autoUnlock(db, 1)
  assert.deepEqual(unlockedIds(db), SPOTS.slice(0, 6).map((spot) => spot.id))
  assert.equal(getUser(db).blooms, 1000 - (15 + 20 + 25 + 30 + 35 + 40))
})

test('an Estate member unlocks all 12 spots in order', () => {
  const db = estateUnlocked()
  assert.deepEqual(unlockedIds(db), SPOTS.map((spot) => spot.id))
  assert.equal(getUser(db).blooms, 600 - SPOTS.reduce((sum, spot) => sum + spot.cost, 0))
  assert.equal(nextSpot(db, 1), null)
})

test('autoUnlock with nothing to do changes nothing and returns an empty list', () => {
  const db = openDb(':memory:')
  assert.deepEqual(autoUnlock(db, 1), [])
  assert.equal(count(db, 'blooms_ledger'), 1)
})

test('nextSpot is the lowest spot not yet unlocked, with its cost', () => {
  const db = openDb(':memory:')
  assert.deepEqual(nextSpot(db, 1), { spotId: 'cottage-path', cost: 15 })
  recordOrder(db, 1, 120)
  assert.deepEqual(nextSpot(db, 1), { spotId: 'cottage-flowers', cost: 20 })
})

test('a return takes blooms off, floors at 0 and never unlocks anything', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 100) // 3 + 10 = 13: nothing unlocked
  setUser(db, { blooms: 100 }) // a big balance that autoUnlock would spend
  returnOrder(db, 1, order.orderId)
  assert.equal(getUser(db).blooms, 90)
  assert.deepEqual(unlockedIds(db), []) // only a credit unlocks
})

test('debitBlooms floors at 0 and reports what was really taken off', () => {
  const db = openDb(':memory:')
  assert.equal(debitBlooms(db, 1, 10, 'return', 'x'), -3)
  assert.equal(getUser(db).blooms, 0)
  assert.equal(debitBlooms(db, 1, 10, 'return', 'x'), 0)
  assert.equal(ledgerBlooms(db), 0)
})

test('spendBlooms takes blooms off, and throws INSUFFICIENT_BLOOMS (409) when short', () => {
  const db = openDb(':memory:')
  assert.throws(() => spendBlooms(db, 1, 4, 'buy', 'x'), { status: 409, code: 'INSUFFICIENT_BLOOMS' })
  assert.equal(getUser(db).blooms, 3)
  spendBlooms(db, 1, 3, 'buy', 'x')
  assert.equal(getUser(db).blooms, 0)
})

test('a failure in the middle of an unlock rolls back the credit, the points and the events', () => {
  const db = openDb(':memory:')
  db.exec(`create trigger fail_unlock before insert on unlocked_spots
           begin select raise(abort, 'disk full'); end`)
  const before = {
    user: { ...getUser(db) },
    points: count(db, 'points_ledger'),
    blooms: count(db, 'blooms_ledger'),
    events: count(db, 'events'),
  }

  assert.throws(() => recordOrder(db, 1, 120), /disk full/) // 3 + 12 = 15 starts an unlock
  assert.deepEqual({ ...getUser(db) }, before.user)
  assert.equal(count(db, 'points_ledger'), before.points)
  assert.equal(count(db, 'blooms_ledger'), before.blooms)
  assert.equal(count(db, 'events'), before.events)
  assert.equal(db.isTransaction, false)
})

// ---------- getYard ----------

test('a new member sees an empty Cottage and a meter at 3 of 15', () => {
  const db = openDb(':memory:')
  const yard = getYard(db, 1, 'cottage')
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

test('a freshly unlocked spot is a new spot until it is revealed', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120)
  let yard = getYard(db, 1, 'cottage')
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

  markRevealed(db, 1, 'cottage-path')
  yard = getYard(db, 1, 'cottage')
  assert.deepEqual(yard.newSpots, [])
  assert.equal(yard.scenes[0].spots[0].revealed, true)
})

test('a house above the member shows its scenes and spot ids but nothing about owned or equipped designs', () => {
  const db = openDb(':memory:')
  const farmhouse = getYard(db, 1, 'farmhouse')
  assert.equal(farmhouse.locked, true)
  assert.equal(farmhouse.house, 'farmhouse')
  assert.deepEqual(
    farmhouse.scenes.map((scene) => [scene.sceneId, scene.spots.map((spot) => spot.spotId)]),
    [['farmhouse', ['farmhouse-seating', 'farmhouse-beds']]],
  )
  assert.deepEqual(farmhouse.newSpots, [])

  const manor = getYard(db, 1, 'manor')
  assert.deepEqual(manor.scenes.map((scene) => scene.sceneId), ['manor-garden', 'manor-space'])
  const estate = getYard(db, 1, 'estate')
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

test('after a return drops the member out of a house, that house is fogged and hides what they have there', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 25) // 350 -> 400: Farmhouse
  setBlooms(db, 1000)
  autoUnlock(db, 1)
  pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-2')
  assert.equal(getYard(db, 1, 'farmhouse').scenes[0].spots[0].equipped, 'farmhouse-seating-2')

  returnOrder(db, 1, order.orderId) // back to 350: Cottage
  const yard = getYard(db, 1, 'farmhouse')
  assert.equal(yard.locked, true)
  assert.equal(yard.scenes[0].spots[0].equipped, null)
  assert.deepEqual(yard.scenes[0].spots[0].owned, [])
  assert.equal(count(db, 'owned_designs'), 1) // still owned, just not shown
  assert.equal(getYard(db, 1, 'cottage').locked, false)
})

test('an unknown house is a 404', () => {
  const db = openDb(':memory:')
  assert.throws(() => getYard(db, 1, 'castle'), { status: 404 })
  assert.throws(() => getYard(db, 1, undefined), { status: 404 })
})

test('the meter has no next cost once every spot is unlocked', () => {
  const db = estateUnlocked()
  assert.deepEqual(getYard(db, 1, 'estate').meter, { blooms: 90, nextCost: null })
})

test('owned lists every design in the spot and equipped names the one in use', () => {
  const db = cottageWithPick()
  setBlooms(db, 25)
  buyDesign(db, 1, 'cottage-path-3')
  const spot = getYard(db, 1, 'cottage').scenes[0].spots[0]
  assert.deepEqual(spot.owned, ['cottage-path-1', 'cottage-path-3'])
  assert.equal(spot.equipped, 'cottage-path-1')
})

test('owned and equipped also work with AI design ids', () => {
  const db = cottageWithPick()
  db.prepare("insert into owned_designs (user_id, design_ref, spot_id, source) values (1, '7', 'cottage-path', 'ai')").run()
  equip(db, 1, 'cottage-path', '7')
  const spot = getYard(db, 1, 'cottage').scenes[0].spots[0]
  assert.deepEqual(spot.owned, ['cottage-path-1', '7'])
  assert.equal(spot.equipped, '7')
})

test('canCreate: false on an empty spot and on the Estate Court, true on an equipped layer spot', () => {
  const db = cottageWithPick()
  const cottage = getYard(db, 1, 'cottage').scenes[0].spots
  assert.equal(cottage[0].canCreate, true) // path has an equipped design
  assert.equal(cottage[1].canCreate, false) // flower beds are empty

  const estate = estateUnlocked()
  const spots = Object.fromEntries(
    getYard(estate, 1, 'estate').scenes.flatMap((scene) => scene.spots).map((spot) => [spot.spotId, spot]),
  )
  assert.equal(spots['estate-court'].equipped, 'estate-court-1') // equipped, but a whole-scene swap
  assert.equal(spots['estate-court'].canCreate, false)
  assert.equal(spots['estate-lawn'].canCreate, false) // unlocked and empty
  pickFree(estate, 1, 'estate-lawn', 'estate-lawn-1')
  assert.equal(
    getYard(estate, 1, 'estate').scenes.flatMap((scene) => scene.spots).find((s) => s.spotId === 'estate-lawn').canCreate,
    true,
  )
})

// ---------- Estate Court ----------

test('unlocking the Estate Court owns and equips the tennis design, and the free pick refuses it', () => {
  const db = estateUnlocked()
  const court = db.prepare("select * from owned_designs where spot_id = 'estate-court'").all()
  assert.equal(court.length, 1)
  assert.equal(court[0].design_ref, 'estate-court-1')
  assert.equal(court[0].source, 'design')
  assert.equal(court[0].ever_equipped, 1)
  assert.equal(
    db.prepare("select design_ref from equipped where spot_id = 'estate-court'").get().design_ref,
    'estate-court-1',
  )
  assert.throws(() => pickFree(db, 1, 'estate-court', 'estate-court-2'), { status: 409 })
  // No other spot owns or equips anything on unlock.
  assert.equal(count(db, 'owned_designs'), 1)
  assert.equal(count(db, 'equipped'), 1)
})

test('the Estate Court can buy another design (70) and swap to it', () => {
  const db = estateUnlocked()
  setBlooms(db, 70)
  buyDesign(db, 1, 'estate-court-2')
  assert.equal(getUser(db).blooms, 0)
  equip(db, 1, 'estate-court', 'estate-court-2')
  const court = getYard(db, 1, 'estate').scenes.flatMap((scene) => scene.spots).find((s) => s.spotId === 'estate-court')
  assert.deepEqual(court.owned, ['estate-court-1', 'estate-court-2'])
  assert.equal(court.equipped, 'estate-court-2')
})

// ---------- pickFree ----------

test('pickFree owns and equips the design, costs nothing and logs design_pick', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120) // unlocks the path
  setBlooms(db, 9)
  pickFree(db, 1, 'cottage-path', 'cottage-path-2')

  const owned = db.prepare('select * from owned_designs').all()
  assert.equal(owned.length, 1)
  assert.deepEqual(
    { ref: owned[0].design_ref, spot: owned[0].spot_id, source: owned[0].source, ever: owned[0].ever_equipped },
    { ref: 'cottage-path-2', spot: 'cottage-path', source: 'design', ever: 1 },
  )
  assert.equal(db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get().design_ref, 'cottage-path-2')
  assert.equal(getUser(db).blooms, 9)
  const event = db.prepare("select data from events where name = 'design_pick'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', optionId: 'cottage-path-2' })
})

test('pickFree needs an unlocked spot and a spot with no owned design yet', () => {
  const db = openDb(':memory:')
  assert.throws(() => pickFree(db, 1, 'cottage-path', 'cottage-path-1'), { status: 409 }) // locked
  assert.equal(count(db, 'owned_designs'), 0)

  recordOrder(db, 1, 120)
  pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  assert.throws(() => pickFree(db, 1, 'cottage-path', 'cottage-path-2'), { status: 409 }) // already picked
  assert.equal(count(db, 'owned_designs'), 1)
  assert.equal(eventNames(db).filter((name) => name === 'design_pick').length, 1)
})

test('pickFree answers 404 for an unknown spot or option, and 400 for a bad id', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120)
  assert.throws(() => pickFree(db, 1, 'cottage-moat', 'cottage-path-1'), { status: 404 })
  assert.throws(() => pickFree(db, 1, 'cottage-path', 'cottage-path-9'), { status: 404 })
  assert.throws(() => pickFree(db, 1, 'cottage-path', 'cottage-flowers-1'), { status: 404 }) // another spot's design
  assert.throws(() => pickFree(db, 1, undefined, 'cottage-path-1'), { status: 400 })
  assert.throws(() => pickFree(db, 1, 'cottage-path', 42), { status: 400 })
  assert.equal(count(db, 'owned_designs'), 0)
})

// ---------- buyDesign ----------

test('buyDesign at 24 blooms for a Cottage design is INSUFFICIENT_BLOOMS; at 25 it is owned and the meter drops to 0', () => {
  const db = cottageWithPick()
  setBlooms(db, 24)
  assert.throws(() => buyDesign(db, 1, 'cottage-path-2'), { status: 409, code: 'INSUFFICIENT_BLOOMS' })
  assert.equal(getUser(db).blooms, 24)
  assert.equal(count(db, 'owned_designs'), 1)
  assert.equal(eventNames(db).includes('design_buy'), false)

  setBlooms(db, 25)
  buyDesign(db, 1, 'cottage-path-2')
  assert.equal(getUser(db).blooms, 0)
  const bought = db.prepare("select * from owned_designs where design_ref = 'cottage-path-2'").get()
  assert.deepEqual(
    { spot: bought.spot_id, source: bought.source, ever: bought.ever_equipped },
    { spot: 'cottage-path', source: 'design', ever: 0 },
  )
  // It owns only: the free pick stays in use.
  assert.equal(db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get().design_ref, 'cottage-path-1')
  const ledger = db.prepare("select amount, reason, ref from blooms_ledger where reason = 'buy'").get()
  assert.deepEqual({ ...ledger }, { amount: -25, reason: 'buy', ref: 'cottage-path-2' })
  assert.equal(ledgerBlooms(db), 0)
  const event = db.prepare("select data from events where name = 'design_buy'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', optionId: 'cottage-path-2', cost: 25 })
})

test('the price of another design follows the house of its spot', () => {
  const db = farmhouseUnlocked()
  assert.equal(getUser(db).blooms, 90 - (15 + 20 + 25 + 30))
  pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  setBlooms(db, OTHER_DESIGN_COST.farmhouse - 1)
  assert.throws(() => buyDesign(db, 1, 'farmhouse-seating-2'), { code: 'INSUFFICIENT_BLOOMS' })
  setBlooms(db, OTHER_DESIGN_COST.farmhouse)
  buyDesign(db, 1, 'farmhouse-seating-2')
  assert.equal(getUser(db).blooms, 0)
  assert.equal(OTHER_DESIGN_COST.farmhouse, 40)
})

// A refusal that is about the spot or the design, not about the balance.
const notAboutBlooms = (error) => error.status === 409 && error.code !== 'INSUFFICIENT_BLOOMS'

test('buyDesign needs an unlocked spot, a free pick first, and a design not yet owned', () => {
  const db = openDb(':memory:')
  setBlooms(db, 100) // plenty, but nothing has been unlocked yet
  assert.throws(() => buyDesign(db, 1, 'cottage-path-2'), notAboutBlooms) // locked
  autoUnlock(db, 1)
  assert.throws(() => buyDesign(db, 1, 'cottage-path-2'), notAboutBlooms) // no free pick yet
  pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  assert.throws(() => buyDesign(db, 1, 'cottage-path-1'), notAboutBlooms) // the free pick is owned
  buyDesign(db, 1, 'cottage-path-2')
  assert.throws(() => buyDesign(db, 1, 'cottage-path-2'), notAboutBlooms) // twice
  assert.equal(getUser(db).blooms, 65 - 25)
  assert.equal(count(db, 'owned_designs'), 2)
})

test('buyDesign refuses a spot in a house above the member, and unknown designs', () => {
  const db = farmhouseUnlocked()
  pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  setBlooms(db, 100)
  setUser(db, { total_earned: 350 }) // dropped back to the Cottage after a return
  assert.throws(() => buyDesign(db, 1, 'farmhouse-seating-2'), notAboutBlooms)
  assert.throws(() => buyDesign(db, 1, 'farmhouse-seating-9'), { status: 404 })
  assert.throws(() => buyDesign(db, 1, 17), { status: 400 })
  assert.equal(getUser(db).blooms, 100)
})

// ---------- equip ----------

test('equip switches to an owned design, marks it as used and logs design_swap', () => {
  const db = cottageWithPick()
  setBlooms(db, 25)
  buyDesign(db, 1, 'cottage-path-2')
  assert.equal(
    db.prepare("select ever_equipped from owned_designs where design_ref = 'cottage-path-2'").get().ever_equipped,
    0,
  )

  equip(db, 1, 'cottage-path', 'cottage-path-2')
  assert.equal(db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get().design_ref, 'cottage-path-2')
  assert.equal(
    db.prepare("select ever_equipped from owned_designs where design_ref = 'cottage-path-2'").get().ever_equipped,
    1,
  )
  assert.equal(count(db, 'equipped'), 1)
  const event = db.prepare("select data from events where name = 'design_swap'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path', designRef: 'cottage-path-2', from: 'cottage-path-1' })
  assert.equal(getUser(db).blooms, 0) // equipping is free
})

test('equipping the design already in use changes nothing and logs nothing', () => {
  const db = cottageWithPick()
  equip(db, 1, 'cottage-path', 'cottage-path-1')
  assert.equal(eventNames(db).includes('design_swap'), false)
})

test('equip refuses a design that is not owned, not owned for that spot, or in a locked spot', () => {
  const db = cottageWithPick()
  assert.throws(() => equip(db, 1, 'cottage-path', 'cottage-path-2'), { status: 409 }) // not owned
  assert.throws(() => equip(db, 1, 'cottage-flowers', 'cottage-path-1'), { status: 409 }) // owned for another spot
  assert.throws(() => equip(db, 1, 'farmhouse-seating', 'farmhouse-seating-1'), { status: 409 }) // locked
  assert.throws(() => equip(db, 1, 'cottage-moat', 'x'), { status: 404 })
  assert.throws(() => equip(db, 1, 'cottage-path', undefined), { status: 400 })
  assert.equal(db.prepare("select design_ref from equipped where spot_id = 'cottage-path'").get().design_ref, 'cottage-path-1')
  assert.equal(eventNames(db).includes('design_swap'), false)
})

test('pickFree on the Estate Court says the starting design is already in place', () => {
  const db = estateUnlocked()
  assert.throws(() => pickFree(db, 1, 'estate-court', 'estate-court-2'), (error) => {
    assert.equal(error.status, 409)
    assert.match(error.message, /court/i)
    assert.match(error.message, /starting design is already in place/)
    return true
  })
})

// ---------- a house the member has dropped out of ----------

test('a return that drops the member below a house locks its spots until the house is earned back', () => {
  const db = openDb(':memory:')
  const up = recordOrder(db, 1, 25) // 350 -> 400: Farmhouse
  setBlooms(db, 1000)
  autoUnlock(db, 1)
  pickFree(db, 1, 'farmhouse-seating', 'farmhouse-seating-2')
  buyDesign(db, 1, 'farmhouse-seating-1')
  assert.equal(count(db, 'owned_designs'), 2)

  returnOrder(db, 1, up.orderId) // back to 350: Cottage
  assert.throws(() => pickFree(db, 1, 'farmhouse-beds', 'farmhouse-beds-1'), { status: 409 }) // not picked yet
  assert.throws(() => equip(db, 1, 'farmhouse-seating', 'farmhouse-seating-1'), { status: 409 }) // owned
  assert.equal(count(db, 'owned_designs'), 2) // nothing is deleted
  assert.equal(db.prepare("select design_ref from equipped where spot_id = 'farmhouse-seating'").get().design_ref, 'farmhouse-seating-2')

  recordOrder(db, 1, 25) // 350 -> 400 again: Farmhouse
  equip(db, 1, 'farmhouse-seating', 'farmhouse-seating-1')
  assert.equal(db.prepare("select design_ref from equipped where spot_id = 'farmhouse-seating'").get().design_ref, 'farmhouse-seating-1')
  pickFree(db, 1, 'farmhouse-beds', 'farmhouse-beds-1')
  assert.equal(count(db, 'owned_designs'), 3)
})

// ---------- markRevealed ----------

test('markRevealed sets revealed once and logs design_reveal once', () => {
  const db = openDb(':memory:')
  recordOrder(db, 1, 120)
  assert.equal(markRevealed(db, 1, 'cottage-path'), true)
  assert.equal(db.prepare("select revealed from unlocked_spots where spot_id = 'cottage-path'").get().revealed, 1)
  assert.equal(markRevealed(db, 1, 'cottage-path'), false) // already revealed
  assert.equal(eventNames(db).filter((name) => name === 'design_reveal').length, 1)
  const event = db.prepare("select data from events where name = 'design_reveal'").get()
  assert.deepEqual(JSON.parse(event.data), { spotId: 'cottage-path' })
})

test('markRevealed refuses a locked spot and an unknown one', () => {
  const db = openDb(':memory:')
  assert.throws(() => markRevealed(db, 1, 'cottage-path'), { status: 409 })
  assert.throws(() => markRevealed(db, 1, 'cottage-moat'), { status: 404 })
  assert.throws(() => markRevealed(db, 1, null), { status: 400 })
})

// ---------- whole-game consistency ----------

test('the blooms ledger adds up to the balance after unlocks, buys and returns', () => {
  const db = openDb(':memory:')
  const a = recordOrder(db, 1, 120)
  recordOrder(db, 1, 200, { friend: 'later' })
  recordFriendJoin(db, 1)
  pickFree(db, 1, 'cottage-path', 'cottage-path-1')
  creditBlooms(db, 1, 60, 'test', 'x') // pays for the flower beds and the Farmhouse seating, leaving 25
  buyDesign(db, 1, 'cottage-path-3')
  returnOrder(db, 1, a.orderId)
  assert.equal(ledgerBlooms(db), getUser(db).blooms)
})
