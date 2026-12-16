// Tests for the points, blooms and holds rules (server/domain/{house,points,events}.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDb } from '../db/index.js'
import { houseFor } from '../domain/house.js'
import {
  availablePoints,
  chargeHold,
  holdPoints,
  recordFriendJoin,
  recordOrder,
  releaseHold,
  returnOrder,
} from '../domain/points.js'

const getUser = (db) => db.prepare('select * from users where id = 1').get()

// Direct edits for test setup (no ledger rows, unless a test checks the ledgers).
function setUser(db, fields) {
  const names = Object.keys(fields)
  db.prepare(`update users set ${names.map((name) => `${name} = ?`).join(', ')} where id = 1`).run(
    ...Object.values(fields),
  )
}

// What the ledgers say the balances should be. Holds only count once charged.
function ledgerSums(db) {
  const points = db
    .prepare(
      `select coalesce(sum(case when hold_state is null then amount
                                when hold_state = 'charged' then -amount
                                else 0 end), 0) as n
       from points_ledger where user_id = 1`,
    )
    .get().n
  const blooms = db.prepare('select coalesce(sum(amount), 0) as n from blooms_ledger where user_id = 1').get().n
  return { points, blooms }
}

const eventNames = (db) =>
  db
    .prepare('select name from events where user_id = 1 order by id')
    .all()
    .map((row) => row.name)

test('houseFor picks the highest house whose threshold is reached', () => {
  assert.equal(houseFor(0), 'cottage')
  assert.equal(houseFor(399), 'cottage')
  assert.equal(houseFor(400), 'farmhouse')
  assert.equal(houseFor(1899), 'farmhouse')
  assert.equal(houseFor(1900), 'manor')
  assert.equal(houseFor(8999), 'manor')
  assert.equal(houseFor(9000), 'estate')
})

// ---------- own orders ----------

test('a $100 order at Cottage earns 200 points and 10 blooms', () => {
  const db = openDb(':memory:')
  const result = recordOrder(db, 1, 100)

  assert.equal(typeof result.orderId, 'string')
  assert.equal(result.points, 200)
  assert.equal(result.blooms, 10)
  const user = getUser(db)
  assert.equal(user.point_balance, 550)
  assert.equal(user.total_earned, 550)
  assert.equal(user.blooms, 13)
})

test('a $250 order at Farmhouse earns 500 points (capped at $200 x 2 x 1.25) and 20 blooms', () => {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 400, point_balance: 400 })

  const result = recordOrder(db, 1, 250)
  assert.equal(result.points, 500)
  assert.equal(result.blooms, 20)
  assert.equal(getUser(db).point_balance, 900)
})

test('points use the house the member is in before the order, not the one it reaches', () => {
  const db = openDb(':memory:') // 350 earned: Cottage, 50 short of Farmhouse
  assert.equal(recordOrder(db, 1, 100).points, 200) // boost 1.0, even though it crosses 400
  assert.equal(houseFor(getUser(db).total_earned), 'farmhouse')
  assert.equal(recordOrder(db, 1, 100).points, 250) // now boost 1.25
})

test('the boost grows with the house', () => {
  const cases = [
    [0, 200],
    [400, 250],
    [1900, 300],
    [9000, 400],
  ]
  for (const [earned, points] of cases) {
    const db = openDb(':memory:')
    setUser(db, { total_earned: earned })
    assert.equal(recordOrder(db, 1, 100).points, points, `${earned} earned`)
  }
})

test('points are rounded down, with exact math on cents', () => {
  const db = openDb(':memory:')
  assert.equal(recordOrder(db, 1, 33.33).points, 66) // 66.66
  setUser(db, { total_earned: 400 })
  assert.equal(recordOrder(db, 1, 10.99).points, 27) // 27.475
  // 3 x 5.6 x 1.25 is exactly 21; a floating point product would give 20.99999...
  assert.equal(recordOrder(db, 1, 5.6, { friend: 'first' }).points, 21)
})

test('own order blooms are 1 per $10, rounded down, up to 20', () => {
  const db = openDb(':memory:')
  assert.equal(recordOrder(db, 1, 9.99).blooms, 0)
  assert.equal(recordOrder(db, 1, 10).blooms, 1)
  assert.equal(recordOrder(db, 1, 99.99).blooms, 9)
  assert.equal(recordOrder(db, 1, 200).blooms, 20)
  assert.equal(recordOrder(db, 1, 1000).blooms, 20)
  // Some of it went on unlocking the Cottage spots; the ledger shows what the orders paid.
  const paid = db.prepare("select coalesce(sum(amount), 0) as n from blooms_ledger where reason = 'order'").get().n
  assert.equal(paid, 0 + 1 + 9 + 20 + 20)
})

test('an order too small to earn anything still gets an id, and can be returned', () => {
  const db = openDb(':memory:')
  const result = recordOrder(db, 1, 0.4)
  assert.equal(result.points, 0)
  assert.equal(result.blooms, 0)
  assert.equal(getUser(db).point_balance, 350)
  assert.deepEqual(returnOrder(db, 1, result.orderId), { points: 0, blooms: 0 })
})

test('recordOrder rejects dollars that are not a positive number', () => {
  const db = openDb(':memory:')
  for (const bad of [0, -5, NaN, Infinity, '100', null, undefined]) {
    assert.throws(() => recordOrder(db, 1, bad), { status: 400 }, `dollars = ${String(bad)}`)
  }
  assert.equal(getUser(db).point_balance, 350)
})

test('recordOrder rejects an unknown friend value', () => {
  const db = openDb(':memory:')
  assert.throws(() => recordOrder(db, 1, 100, { friend: 'second' }), { status: 400 })
  assert.equal(getUser(db).point_balance, 350)
})

// ---------- friend orders ----------

test("a friend's first $100 order at Cottage earns 300 points and 30 blooms", () => {
  const db = openDb(':memory:')
  const result = recordOrder(db, 1, 100, { friend: 'first' })
  assert.equal(result.points, 300)
  assert.equal(result.blooms, 30)
  assert.equal(getUser(db).point_balance, 650)
  assert.equal(getUser(db).blooms, 3 + 30 - 15) // 33 pays for the Cottage path (15)
})

test("a friend's later $100 order at Cottage earns 100 points and 5 blooms", () => {
  const db = openDb(':memory:')
  const result = recordOrder(db, 1, 100, { friend: 'later' })
  assert.equal(result.points, 100)
  assert.equal(result.blooms, 5)
})

test("friend orders use the member's house boost and the $200 cap, but blooms do not scale", () => {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 400 })
  assert.deepEqual(
    { ...recordOrder(db, 1, 100, { friend: 'first' }), orderId: undefined },
    { orderId: undefined, points: 375, blooms: 30 },
  )
  assert.deepEqual(
    { ...recordOrder(db, 1, 500, { friend: 'later' }), orderId: undefined },
    { orderId: undefined, points: 250, blooms: 5 },
  )
})

// ---------- friend joins ----------

test('a friend join earns 10 points and 5 blooms, up to 5 a calendar month', () => {
  const db = openDb(':memory:')
  const now = new Date('2026-12-15T17:00:00Z')

  for (let i = 1; i <= 5; i++) {
    assert.deepEqual(recordFriendJoin(db, 1, { now }), { points: 10, blooms: 5 }, `join ${i}`)
  }
  assert.equal(getUser(db).point_balance, 350 + 50)
  assert.equal(getUser(db).blooms, 3 + 25 - 15) // the 3rd join reaches 18 and pays for the Cottage path (15)

  // The 6th gives nothing and leaves no ledger row (so it never counts toward the limit).
  assert.deepEqual(recordFriendJoin(db, 1, { now }), { points: 0, blooms: 0 })
  assert.equal(getUser(db).point_balance, 400)
  assert.equal(getUser(db).blooms, 13)
  assert.equal(db.prepare("select count(*) as n from points_ledger where kind = 'friend_join'").get().n, 5)
})

test('the friend join limit starts over in the next calendar month', () => {
  const db = openDb(':memory:')
  const december = new Date('2026-12-15T17:00:00Z')
  for (let i = 0; i < 5; i++) recordFriendJoin(db, 1, { now: december })

  const january = new Date('2027-01-02T17:00:00Z')
  assert.deepEqual(recordFriendJoin(db, 1, { now: january }), { points: 10, blooms: 5 })
  // ...and December is still full.
  assert.deepEqual(recordFriendJoin(db, 1, { now: december }), { points: 0, blooms: 0 })
})

test('skipping days can carry the member into the next game month', () => {
  const db = openDb(':memory:')
  const now = new Date('2026-12-28T17:00:00Z')
  for (let i = 0; i < 5; i++) recordFriendJoin(db, 1, { now })
  assert.deepEqual(recordFriendJoin(db, 1, { now }), { points: 0, blooms: 0 })

  setUser(db, { day_offset: 5 }) // 28 Dec + 5 days = 2 Jan
  assert.deepEqual(recordFriendJoin(db, 1, { now }), { points: 10, blooms: 5 })
})

test('a friend join counts toward total earned', () => {
  const db = openDb(':memory:')
  recordFriendJoin(db, 1)
  assert.equal(getUser(db).total_earned, 360)
})

// ---------- houses move with total earned ----------

test('crossing 400 total earned moves the member to Farmhouse', () => {
  const db = openDb(':memory:')
  setUser(db, { total_earned: 380, point_balance: 380 })
  assert.equal(houseFor(getUser(db).total_earned), 'cottage')

  assert.equal(recordOrder(db, 1, 10).points, 20)
  assert.equal(getUser(db).total_earned, 400)
  assert.equal(houseFor(getUser(db).total_earned), 'farmhouse')
})

// ---------- returns ----------

test('a return after the blooms were spent floors blooms at 0 and keeps unlocked spots', () => {
  const db = openDb(':memory:')
  // Start from an empty meter with matching ledgers: the order then makes blooms 10.
  setUser(db, { blooms: 0 })
  db.exec('delete from blooms_ledger')

  const order = recordOrder(db, 1, 100)
  assert.equal(getUser(db).blooms, 10)

  // Spend 8 and unlock a spot (done by hand: real spending arrives in Task 2.2).
  db.prepare("insert into blooms_ledger (user_id, amount, reason, ref) values (1, -8, 'unlock', 'cottage-path')").run()
  setUser(db, { blooms: 2 })
  db.prepare("insert into unlocked_spots (user_id, spot_id) values (1, 'cottage-path')").run()

  const returned = returnOrder(db, 1, order.orderId)
  assert.equal(getUser(db).blooms, 0) // not -8
  assert.deepEqual(returned, { points: -200, blooms: -2 }) // blooms: what was actually taken off
  assert.equal(
    db.prepare("select count(*) as n from unlocked_spots where spot_id = 'cottage-path'").get().n,
    1,
  )
  // The ledger records the applied change, so it still adds up to the balance.
  assert.equal(ledgerSums(db).blooms, 0)
})

test('a return takes the order points off the balance and total earned, and the house can drop', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 100) // 350 -> 550: Farmhouse
  assert.equal(houseFor(getUser(db).total_earned), 'farmhouse')

  returnOrder(db, 1, order.orderId)
  const user = getUser(db)
  assert.equal(user.point_balance, 350)
  assert.equal(user.total_earned, 350)
  assert.equal(houseFor(user.total_earned), 'cottage')
  assert.equal(user.blooms, 3)
})

test('a return may take the point balance below zero, but total earned stops at 0', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 100) // balance and total earned 550
  const hold = holdPoints(db, 1, 500, 'job-1')
  chargeHold(db, hold) // balance 50, total earned still 550
  setUser(db, { total_earned: 120 }) // the order's 200 is more than what is left

  returnOrder(db, 1, order.orderId)
  const user = getUser(db)
  assert.equal(user.point_balance, -150)
  assert.equal(user.total_earned, 0)
})

test('returning a friend order takes off its points and blooms', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 100, { friend: 'first' }) // +300 points, +30 blooms: 33, the Cottage path costs 15
  assert.deepEqual(returnOrder(db, 1, order.orderId), { points: -300, blooms: -18 }) // only 18 are left to take off
  assert.equal(getUser(db).point_balance, 350)
  assert.equal(getUser(db).blooms, 0)
  assert.equal(db.prepare('select count(*) as n from unlocked_spots').get().n, 1) // the spot stays
})

test('an order can only be returned once, and only if it exists', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 100)
  returnOrder(db, 1, order.orderId)
  assert.throws(() => returnOrder(db, 1, order.orderId), { status: 409 })
  assert.throws(() => returnOrder(db, 1, 'no-such-order'), { status: 404 })
  assert.equal(getUser(db).point_balance, 350)
})

test('only orders can be returned, not holds or friend joins', () => {
  const db = openDb(':memory:')
  holdPoints(db, 1, 100, 'job-1')
  recordFriendJoin(db, 1, { now: new Date('2026-12-15T17:00:00Z') })
  assert.throws(() => returnOrder(db, 1, 'job-1'), { status: 404 })
  assert.throws(() => returnOrder(db, 1, '2026-12-15'), { status: 404 })
  assert.equal(getUser(db).point_balance, 360)
})

// ---------- holds ----------

test('a hold of 100 on a balance of 350 leaves 250 available, and a release gives it back', () => {
  const db = openDb(':memory:')
  assert.equal(availablePoints(db, 1), 350)

  const hold = holdPoints(db, 1, 100, 'job-1')
  assert.equal(availablePoints(db, 1), 250)
  assert.equal(getUser(db).point_balance, 350) // a hold does not move the balance

  releaseHold(db, hold)
  assert.equal(availablePoints(db, 1), 350)
  assert.equal(getUser(db).point_balance, 350)
})

test('charging a hold takes the points off the balance', () => {
  const db = openDb(':memory:')
  const hold = holdPoints(db, 1, 100, 'job-1')

  chargeHold(db, hold)
  assert.equal(getUser(db).point_balance, 250)
  assert.equal(availablePoints(db, 1), 250) // no longer held, now spent
  assert.equal(getUser(db).total_earned, 350) // spending never lowers total earned
})

test('a hold row records its size, ref and state', () => {
  const db = openDb(':memory:')
  const hold = holdPoints(db, 1, 100, 'job-1')
  const row = db.prepare('select * from points_ledger where id = ?').get(hold)
  assert.equal(row.amount, 100)
  assert.equal(row.ref, 'job-1')
  assert.equal(row.hold_state, 'active')
  chargeHold(db, hold)
  assert.equal(db.prepare('select hold_state from points_ledger where id = ?').get(hold).hold_state, 'charged')
})

test('several active holds all reduce the available balance', () => {
  const db = openDb(':memory:')
  holdPoints(db, 1, 100, 'job-1')
  const second = holdPoints(db, 1, 200, 'job-2')
  assert.equal(availablePoints(db, 1), 50)
  releaseHold(db, second)
  assert.equal(availablePoints(db, 1), 250)
})

test('a hold cannot be charged or released twice, or after the other', () => {
  const db = openDb(':memory:')
  const charged = holdPoints(db, 1, 100, 'job-1')
  chargeHold(db, charged)
  assert.throws(() => chargeHold(db, charged), { status: 409 })
  assert.throws(() => releaseHold(db, charged), { status: 409 })

  const released = holdPoints(db, 1, 100, 'job-2')
  releaseHold(db, released)
  assert.throws(() => releaseHold(db, released), { status: 409 })
  assert.throws(() => chargeHold(db, released), { status: 409 })

  assert.equal(getUser(db).point_balance, 250) // only the first hold was charged, once
})

test('charging or releasing something that is not a hold throws', () => {
  const db = openDb(':memory:')
  assert.throws(() => chargeHold(db, 9999), { status: 404 })
  assert.throws(() => releaseHold(db, 9999), { status: 404 })
  const openingRow = db.prepare("select id from points_ledger where kind = 'opening'").get().id
  assert.throws(() => chargeHold(db, openingRow), { status: 409 }) // a normal row has no hold state
  assert.equal(getUser(db).point_balance, 350)
})

test('a hold needs a positive whole amount that fits in the available balance', () => {
  const db = openDb(':memory:')
  for (const bad of [0, -10, 1.5, NaN, '100']) {
    assert.throws(() => holdPoints(db, 1, bad, 'job-1'), { status: 400 }, `amount = ${String(bad)}`)
  }
  assert.throws(() => holdPoints(db, 1, 351, 'job-1'), { status: 409 })
  holdPoints(db, 1, 300, 'job-1')
  assert.throws(() => holdPoints(db, 1, 51, 'job-2'), { status: 409 }) // only 50 is available now
  assert.equal(availablePoints(db, 1), 50)
})

// ---------- ledgers and events ----------

test('the ledgers add up to the balances after any mix of operations', () => {
  const db = openDb(':memory:')
  assert.deepEqual(ledgerSums(db), { points: 350, blooms: 3 })

  const a = recordOrder(db, 1, 100)
  recordOrder(db, 1, 40, { friend: 'later' })
  recordFriendJoin(db, 1)
  chargeHold(db, holdPoints(db, 1, 100, 'job-1'))
  releaseHold(db, holdPoints(db, 1, 100, 'job-2'))
  holdPoints(db, 1, 50, 'job-3') // stays active
  returnOrder(db, 1, a.orderId)

  const user = getUser(db)
  assert.deepEqual(ledgerSums(db), { points: user.point_balance, blooms: user.blooms })
})

test('orders, friend joins and returns are logged as events', () => {
  const db = openDb(':memory:')
  const order = recordOrder(db, 1, 100)
  recordOrder(db, 1, 100, { friend: 'first' })
  recordFriendJoin(db, 1)
  returnOrder(db, 1, order.orderId)

  // The friend's first order pays 30 blooms, which unlock the two Cottage spots (the unlock
  // events come before the order's own event, which is written last).
  assert.deepEqual(eventNames(db), [
    'order',
    'spot_unlock',
    'spot_unlock',
    'friend_order',
    'friend_join',
    'order_return',
  ])
  const first = db.prepare("select data from events where name = 'order'").get()
  assert.deepEqual(JSON.parse(first.data), { orderId: order.orderId, dollars: 100, points: 200, blooms: 10 })
})

test('a rejected operation writes nothing and logs no event', () => {
  const db = openDb(':memory:')
  const before = db.prepare('select count(*) as n from points_ledger').get().n
  assert.throws(() => returnOrder(db, 1, 'no-such-order'))
  assert.throws(() => recordOrder(db, 1, -1))
  assert.equal(db.prepare('select count(*) as n from points_ledger').get().n, before)
  assert.deepEqual(eventNames(db), [])
})

// Makes every insert into `table` fail, as a disk error would.
function failInsertsInto(db, table) {
  db.exec(`create trigger fail_${table} before insert on ${table} begin select raise(abort, 'disk full'); end`)
}

// Everything the operations below write to, so a test can show none of it changed.
function snapshot(db) {
  const count = (table) => db.prepare(`select count(*) as n from ${table}`).get().n
  return {
    user: { ...getUser(db) },
    points: count('points_ledger'),
    blooms: count('blooms_ledger'),
    events: count('events'),
  }
}

test('a failure after some writes rolls the whole operation back', () => {
  for (const [name, run] of [
    ['recordOrder', (db) => recordOrder(db, 1, 100)],
    ['recordFriendJoin', (db) => recordFriendJoin(db, 1)],
    ['returnOrder', (db, order) => returnOrder(db, 1, order.orderId)],
  ]) {
    const db = openDb(':memory:')
    const order = recordOrder(db, 1, 100)
    const before = snapshot(db)
    // The blooms ledger is written after the points ledger and the balances.
    failInsertsInto(db, 'blooms_ledger')

    assert.throws(() => run(db, order), /disk full/, name)
    assert.deepEqual(snapshot(db), before, name)
    assert.equal(db.isTransaction, false, name)
  }
})
