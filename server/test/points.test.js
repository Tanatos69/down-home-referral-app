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
async function setUser(db, fields) {
  const names = Object.keys(fields)
  await db
    .prepare(`update users set ${names.map((name) => `${name} = ?`).join(', ')} where id = 1`)
    .run(...Object.values(fields))
}

// What the ledgers say the balances should be. Holds only count once charged.
async function ledgerSums(db) {
  const points = (
    await db
      .prepare(
        `select coalesce(sum(case when hold_state is null then amount
                                  when hold_state = 'charged' then -amount
                                  else 0 end), 0) as n
         from points_ledger where user_id = 1`,
      )
      .get()
  ).n
  const blooms = (await db.prepare('select coalesce(sum(amount), 0) as n from blooms_ledger where user_id = 1').get()).n
  return { points, blooms }
}

const eventNames = async (db) =>
  (await db.prepare('select name from events where user_id = 1 order by id').all()).map((row) => row.name)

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

test('a $100 order at Cottage earns 200 points and 10 blooms', async () => {
  const db = await openDb(':memory:')
  const result = await recordOrder(db, 1, 100)

  assert.equal(typeof result.orderId, 'string')
  assert.equal(result.points, 200)
  assert.equal(result.blooms, 10)
  const user = await getUser(db)
  assert.equal(user.point_balance, 550)
  assert.equal(user.total_earned, 550)
  assert.equal(user.blooms, 13)
})

test('a $250 order at Farmhouse earns 500 points (capped at $200 x 2 x 1.25) and 20 blooms', async () => {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 400, point_balance: 400 })

  const result = await recordOrder(db, 1, 250)
  assert.equal(result.points, 500)
  assert.equal(result.blooms, 20)
  assert.equal((await getUser(db)).point_balance, 900)
})

test('points use the house the member is in before the order, not the one it reaches', async () => {
  const db = await openDb(':memory:') // 350 earned: Cottage, 50 short of Farmhouse
  assert.equal((await recordOrder(db, 1, 100)).points, 200) // boost 1.0, even though it crosses 400
  assert.equal(houseFor((await getUser(db)).total_earned), 'farmhouse')
  assert.equal((await recordOrder(db, 1, 100)).points, 250) // now boost 1.25
})

test('the boost grows with the house', async () => {
  const cases = [
    [0, 200],
    [400, 250],
    [1900, 300],
    [9000, 400],
  ]
  for (const [earned, points] of cases) {
    const db = await openDb(':memory:')
    await setUser(db, { total_earned: earned })
    assert.equal((await recordOrder(db, 1, 100)).points, points, `${earned} earned`)
  }
})

test('points are rounded down, with exact math on cents', async () => {
  const db = await openDb(':memory:')
  assert.equal((await recordOrder(db, 1, 33.33)).points, 66) // 66.66
  await setUser(db, { total_earned: 400 })
  assert.equal((await recordOrder(db, 1, 10.99)).points, 27) // 27.475
  // 3 x 5.6 x 1.25 is exactly 21; a floating point product would give 20.99999...
  assert.equal((await recordOrder(db, 1, 5.6, { friend: 'first' })).points, 21)
})

test('own order blooms are 1 per $10, rounded down, up to 20', async () => {
  const db = await openDb(':memory:')
  assert.equal((await recordOrder(db, 1, 9.99)).blooms, 0)
  assert.equal((await recordOrder(db, 1, 10)).blooms, 1)
  assert.equal((await recordOrder(db, 1, 99.99)).blooms, 9)
  assert.equal((await recordOrder(db, 1, 200)).blooms, 20)
  assert.equal((await recordOrder(db, 1, 1000)).blooms, 20)
  // Some of it went on unlocking the Cottage spots; the ledger shows what the orders paid.
  const paid = (
    await db.prepare("select coalesce(sum(amount), 0) as n from blooms_ledger where reason = 'order'").get()
  ).n
  assert.equal(paid, 0 + 1 + 9 + 20 + 20)
})

test('an order too small to earn anything still gets an id, and can be returned', async () => {
  const db = await openDb(':memory:')
  const result = await recordOrder(db, 1, 0.4)
  assert.equal(result.points, 0)
  assert.equal(result.blooms, 0)
  assert.equal((await getUser(db)).point_balance, 350)
  assert.deepEqual(await returnOrder(db, 1, result.orderId), { points: 0, blooms: 0 })
})

test('recordOrder rejects dollars that are not a positive number', async () => {
  const db = await openDb(':memory:')
  for (const bad of [0, -5, NaN, Infinity, '100', null, undefined]) {
    await assert.rejects(() => recordOrder(db, 1, bad), { status: 400 }, `dollars = ${String(bad)}`)
  }
  assert.equal((await getUser(db)).point_balance, 350)
})

test('recordOrder rejects an unknown friend value', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => recordOrder(db, 1, 100, { friend: 'second' }), { status: 400 })
  assert.equal((await getUser(db)).point_balance, 350)
})

// ---------- friend orders ----------

test("a friend's first $100 order at Cottage earns 300 points and 30 blooms", async () => {
  const db = await openDb(':memory:')
  const result = await recordOrder(db, 1, 100, { friend: 'first' })
  assert.equal(result.points, 300)
  assert.equal(result.blooms, 30)
  assert.equal((await getUser(db)).point_balance, 650)
  assert.equal((await getUser(db)).blooms, 3 + 30 - 15) // 33 pays for the Cottage path (15)
})

test("a friend's later $100 order at Cottage earns 100 points and 5 blooms", async () => {
  const db = await openDb(':memory:')
  const result = await recordOrder(db, 1, 100, { friend: 'later' })
  assert.equal(result.points, 100)
  assert.equal(result.blooms, 5)
})

test("friend orders use the member's house boost and the $200 cap, but blooms do not scale", async () => {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 400 })
  assert.deepEqual(
    { ...(await recordOrder(db, 1, 100, { friend: 'first' })), orderId: undefined },
    { orderId: undefined, points: 375, blooms: 30 },
  )
  assert.deepEqual(
    { ...(await recordOrder(db, 1, 500, { friend: 'later' })), orderId: undefined },
    { orderId: undefined, points: 250, blooms: 5 },
  )
})

// ---------- friend joins ----------

test('a friend join earns 10 points and 5 blooms, up to 5 a calendar month', async () => {
  const db = await openDb(':memory:')
  const now = new Date('2026-12-15T17:00:00Z')

  for (let i = 1; i <= 5; i++) {
    assert.deepEqual(await recordFriendJoin(db, 1, { now }), { points: 10, blooms: 5 }, `join ${i}`)
  }
  assert.equal((await getUser(db)).point_balance, 350 + 50)
  assert.equal((await getUser(db)).blooms, 3 + 25 - 15) // the 3rd join reaches 18 and pays for the Cottage path (15)

  // The 6th gives nothing and leaves no ledger row (so it never counts toward the limit).
  assert.deepEqual(await recordFriendJoin(db, 1, { now }), { points: 0, blooms: 0 })
  assert.equal((await getUser(db)).point_balance, 400)
  assert.equal((await getUser(db)).blooms, 13)
  assert.equal(
    (await db.prepare("select count(*) as n from points_ledger where kind = 'friend_join'").get()).n,
    5,
  )
})

test('the friend join limit starts over in the next calendar month', async () => {
  const db = await openDb(':memory:')
  const december = new Date('2026-12-15T17:00:00Z')
  for (let i = 0; i < 5; i++) await recordFriendJoin(db, 1, { now: december })

  const january = new Date('2027-01-02T17:00:00Z')
  assert.deepEqual(await recordFriendJoin(db, 1, { now: january }), { points: 10, blooms: 5 })
  // ...and December is still full.
  assert.deepEqual(await recordFriendJoin(db, 1, { now: december }), { points: 0, blooms: 0 })
})

test('skipping days can carry the member into the next game month', async () => {
  const db = await openDb(':memory:')
  const now = new Date('2026-12-28T17:00:00Z')
  for (let i = 0; i < 5; i++) await recordFriendJoin(db, 1, { now })
  assert.deepEqual(await recordFriendJoin(db, 1, { now }), { points: 0, blooms: 0 })

  await setUser(db, { day_offset: 5 }) // 28 Dec + 5 days = 2 Jan
  assert.deepEqual(await recordFriendJoin(db, 1, { now }), { points: 10, blooms: 5 })
})

test('a friend join counts toward total earned', async () => {
  const db = await openDb(':memory:')
  await recordFriendJoin(db, 1)
  assert.equal((await getUser(db)).total_earned, 360)
})

// ---------- houses move with total earned ----------

test('crossing 400 total earned moves the member to Farmhouse', async () => {
  const db = await openDb(':memory:')
  await setUser(db, { total_earned: 380, point_balance: 380 })
  assert.equal(houseFor((await getUser(db)).total_earned), 'cottage')

  assert.equal((await recordOrder(db, 1, 10)).points, 20)
  assert.equal((await getUser(db)).total_earned, 400)
  assert.equal(houseFor((await getUser(db)).total_earned), 'farmhouse')
})

// ---------- returns ----------

test('a return after the blooms were spent floors blooms at 0 and keeps unlocked spots', async () => {
  const db = await openDb(':memory:')
  // Start from an empty meter with matching ledgers: the order then makes blooms 10.
  await setUser(db, { blooms: 0 })
  await db.exec('delete from blooms_ledger')

  const order = await recordOrder(db, 1, 100)
  assert.equal((await getUser(db)).blooms, 10)

  // Spend 8 and unlock a spot (done by hand: real spending arrives in Task 2.2).
  await db
    .prepare("insert into blooms_ledger (user_id, amount, reason, ref) values (1, -8, 'unlock', 'cottage-path')")
    .run()
  await setUser(db, { blooms: 2 })
  await db.prepare("insert into unlocked_spots (user_id, spot_id) values (1, 'cottage-path')").run()

  const returned = await returnOrder(db, 1, order.orderId)
  assert.equal((await getUser(db)).blooms, 0) // not -8
  assert.deepEqual(returned, { points: -200, blooms: -2 }) // blooms: what was actually taken off
  assert.equal(
    (await db.prepare("select count(*) as n from unlocked_spots where spot_id = 'cottage-path'").get()).n,
    1,
  )
  // The ledger records the applied change, so it still adds up to the balance.
  assert.equal((await ledgerSums(db)).blooms, 0)
})

test('a return takes the order points off the balance and total earned, and the house can drop', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 100) // 350 -> 550: Farmhouse
  assert.equal(houseFor((await getUser(db)).total_earned), 'farmhouse')

  await returnOrder(db, 1, order.orderId)
  const user = await getUser(db)
  assert.equal(user.point_balance, 350)
  assert.equal(user.total_earned, 350)
  assert.equal(houseFor(user.total_earned), 'cottage')
  assert.equal(user.blooms, 3)
})

test('a return may take the point balance below zero, but total earned stops at 0', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 100) // balance and total earned 550
  const hold = await holdPoints(db, 1, 500, 'job-1')
  await chargeHold(db, hold) // balance 50, total earned still 550
  await setUser(db, { total_earned: 120 }) // the order's 200 is more than what is left

  await returnOrder(db, 1, order.orderId)
  const user = await getUser(db)
  assert.equal(user.point_balance, -150)
  assert.equal(user.total_earned, 0)
})

test('returning a friend order takes off its points and blooms', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 100, { friend: 'first' }) // +300 points, +30 blooms: 33, the Cottage path costs 15
  assert.deepEqual(await returnOrder(db, 1, order.orderId), { points: -300, blooms: -18 }) // only 18 are left to take off
  assert.equal((await getUser(db)).point_balance, 350)
  assert.equal((await getUser(db)).blooms, 0)
  assert.equal((await db.prepare('select count(*) as n from unlocked_spots').get()).n, 1) // the spot stays
})

test('an order can only be returned once, and only if it exists', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 100)
  await returnOrder(db, 1, order.orderId)
  await assert.rejects(() => returnOrder(db, 1, order.orderId), { status: 409 })
  await assert.rejects(() => returnOrder(db, 1, 'no-such-order'), { status: 404 })
  assert.equal((await getUser(db)).point_balance, 350)
})

test('only orders can be returned, not holds or friend joins', async () => {
  const db = await openDb(':memory:')
  await holdPoints(db, 1, 100, 'job-1')
  await recordFriendJoin(db, 1, { now: new Date('2026-12-15T17:00:00Z') })
  await assert.rejects(() => returnOrder(db, 1, 'job-1'), { status: 404 })
  await assert.rejects(() => returnOrder(db, 1, '2026-12-15'), { status: 404 })
  assert.equal((await getUser(db)).point_balance, 360)
})

// ---------- holds ----------

test('a hold of 100 on a balance of 350 leaves 250 available, and a release gives it back', async () => {
  const db = await openDb(':memory:')
  assert.equal(await availablePoints(db, 1), 350)

  const hold = await holdPoints(db, 1, 100, 'job-1')
  assert.equal(await availablePoints(db, 1), 250)
  assert.equal((await getUser(db)).point_balance, 350) // a hold does not move the balance

  await releaseHold(db, hold)
  assert.equal(await availablePoints(db, 1), 350)
  assert.equal((await getUser(db)).point_balance, 350)
})

test('charging a hold takes the points off the balance', async () => {
  const db = await openDb(':memory:')
  const hold = await holdPoints(db, 1, 100, 'job-1')

  await chargeHold(db, hold)
  assert.equal((await getUser(db)).point_balance, 250)
  assert.equal(await availablePoints(db, 1), 250) // no longer held, now spent
  assert.equal((await getUser(db)).total_earned, 350) // spending never lowers total earned
})

test('a hold row records its size, ref and state', async () => {
  const db = await openDb(':memory:')
  const hold = await holdPoints(db, 1, 100, 'job-1')
  const row = await db.prepare('select * from points_ledger where id = ?').get(hold)
  assert.equal(row.amount, 100)
  assert.equal(row.ref, 'job-1')
  assert.equal(row.hold_state, 'active')
  await chargeHold(db, hold)
  assert.equal((await db.prepare('select hold_state from points_ledger where id = ?').get(hold)).hold_state, 'charged')
})

test('several active holds all reduce the available balance', async () => {
  const db = await openDb(':memory:')
  await holdPoints(db, 1, 100, 'job-1')
  const second = await holdPoints(db, 1, 200, 'job-2')
  assert.equal(await availablePoints(db, 1), 50)
  await releaseHold(db, second)
  assert.equal(await availablePoints(db, 1), 250)
})

test('a hold cannot be charged or released twice, or after the other', async () => {
  const db = await openDb(':memory:')
  const charged = await holdPoints(db, 1, 100, 'job-1')
  await chargeHold(db, charged)
  await assert.rejects(() => chargeHold(db, charged), { status: 409 })
  await assert.rejects(() => releaseHold(db, charged), { status: 409 })

  const released = await holdPoints(db, 1, 100, 'job-2')
  await releaseHold(db, released)
  await assert.rejects(() => releaseHold(db, released), { status: 409 })
  await assert.rejects(() => chargeHold(db, released), { status: 409 })

  assert.equal((await getUser(db)).point_balance, 250) // only the first hold was charged, once
})

test('charging or releasing something that is not a hold throws', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => chargeHold(db, 9999), { status: 404 })
  await assert.rejects(() => releaseHold(db, 9999), { status: 404 })
  const openingRow = (await db.prepare("select id from points_ledger where kind = 'opening'").get()).id
  await assert.rejects(() => chargeHold(db, openingRow), { status: 409 }) // a normal row has no hold state
  assert.equal((await getUser(db)).point_balance, 350)
})

test('a hold needs a positive whole amount that fits in the available balance', async () => {
  const db = await openDb(':memory:')
  for (const bad of [0, -10, 1.5, NaN, '100']) {
    await assert.rejects(() => holdPoints(db, 1, bad, 'job-1'), { status: 400 }, `amount = ${String(bad)}`)
  }
  await assert.rejects(() => holdPoints(db, 1, 351, 'job-1'), { status: 409 })
  await holdPoints(db, 1, 300, 'job-1')
  await assert.rejects(() => holdPoints(db, 1, 51, 'job-2'), { status: 409 }) // only 50 is available now
  assert.equal(await availablePoints(db, 1), 50)
})

// ---------- ledgers and events ----------

test('the ledgers add up to the balances after any mix of operations', async () => {
  const db = await openDb(':memory:')
  assert.deepEqual(await ledgerSums(db), { points: 350, blooms: 3 })

  const a = await recordOrder(db, 1, 100)
  await recordOrder(db, 1, 40, { friend: 'later' })
  await recordFriendJoin(db, 1)
  await chargeHold(db, await holdPoints(db, 1, 100, 'job-1'))
  await releaseHold(db, await holdPoints(db, 1, 100, 'job-2'))
  await holdPoints(db, 1, 50, 'job-3') // stays active
  await returnOrder(db, 1, a.orderId)

  const user = await getUser(db)
  assert.deepEqual(await ledgerSums(db), { points: user.point_balance, blooms: user.blooms })
})

test('orders, friend joins and returns are logged as events', async () => {
  const db = await openDb(':memory:')
  const order = await recordOrder(db, 1, 100)
  await recordOrder(db, 1, 100, { friend: 'first' })
  await recordFriendJoin(db, 1)
  await returnOrder(db, 1, order.orderId)

  // The friend's first order pays 30 blooms, which unlock the two Cottage spots (the unlock
  // events come before the order's own event, which is written last).
  assert.deepEqual(await eventNames(db), [
    'order',
    'spot_unlock',
    'spot_unlock',
    'friend_order',
    'friend_join',
    'order_return',
  ])
  const first = await db.prepare("select data from events where name = 'order'").get()
  assert.deepEqual(JSON.parse(first.data), { orderId: order.orderId, dollars: 100, points: 200, blooms: 10 })
})

test('a rejected operation writes nothing and logs no event', async () => {
  const db = await openDb(':memory:')
  const before = (await db.prepare('select count(*) as n from points_ledger').get()).n
  await assert.rejects(() => returnOrder(db, 1, 'no-such-order'))
  await assert.rejects(() => recordOrder(db, 1, -1))
  assert.equal((await db.prepare('select count(*) as n from points_ledger').get()).n, before)
  assert.deepEqual(await eventNames(db), [])
})

// Makes every insert into `table` fail, as a disk error would.
async function failInsertsInto(db, table) {
  await db.exec(
    "create or replace function fail_insert() returns trigger language plpgsql as $$ begin raise exception 'disk full'; end $$",
  )
  await db.exec(`create trigger fail_${table} before insert on ${table} for each row execute function fail_insert()`)
}

// Everything the operations below write to, so a test can show none of it changed.
async function snapshot(db) {
  const count = async (table) => (await db.prepare(`select count(*) as n from ${table}`).get()).n
  return {
    user: { ...(await getUser(db)) },
    points: await count('points_ledger'),
    blooms: await count('blooms_ledger'),
    events: await count('events'),
  }
}

test('a failure after some writes rolls the whole operation back', async () => {
  for (const [name, run] of [
    ['recordOrder', (db) => recordOrder(db, 1, 100)],
    ['recordFriendJoin', (db) => recordFriendJoin(db, 1)],
    ['returnOrder', (db, order) => returnOrder(db, 1, order.orderId)],
  ]) {
    const db = await openDb(':memory:')
    const order = await recordOrder(db, 1, 100)
    const before = await snapshot(db)
    // The blooms ledger is written after the points ledger and the balances.
    await failInsertsInto(db, 'blooms_ledger')

    await assert.rejects(() => run(db, order), /disk full/, name)
    assert.deepEqual(await snapshot(db), before, name)
  }
})
