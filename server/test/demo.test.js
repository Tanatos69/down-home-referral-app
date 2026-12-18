// Tests for the demo routes (server/routes/demo.js).
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { PER_USER_TABLES, openDb } from '../db/index.js'
import { createApp } from '../app.js'
import { chargeHold, holdPoints } from '../domain/points.js'

async function start(t) {
  const db = await openDb(':memory:')
  const server = createApp(db).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return { db, base: `http://localhost:${server.address().port}` }
}

async function post(base, path, body = {}) {
  const res = await fetch(`${base}/api/demo/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

test('POST /api/demo/order books an order and answers with the result and the member', async (t) => {
  const { base } = await start(t)
  const { status, body } = await post(base, 'order', { dollars: 100 })

  assert.equal(status, 200)
  assert.equal(typeof body.orderId, 'string')
  assert.equal(body.points, 200)
  assert.equal(body.blooms, 10)
  // `me` has the shape of GET /api/me.
  assert.equal(body.me.pointBalance, 550)
  assert.equal(body.me.availablePoints, 550)
  assert.equal(body.me.blooms, 13)
  assert.equal(body.me.house, 'farmhouse')
  assert.deepEqual(body.me, await (await fetch(`${base}/api/me`)).json())
})

test('POST /api/demo/friend-join gives 10 points and 5 blooms, then nothing after 5 in a month', async (t) => {
  const { base } = await start(t)
  for (let i = 0; i < 5; i++) {
    const { body } = await post(base, 'friend-join')
    assert.deepEqual([body.points, body.blooms], [10, 5])
  }
  const { status, body } = await post(base, 'friend-join')
  assert.equal(status, 200)
  assert.deepEqual([body.points, body.blooms], [0, 0])
  assert.equal(body.me.pointBalance, 400)
})

test('POST /api/demo/friend-order uses first to pick the first or a later order', async (t) => {
  const { base } = await start(t)
  const first = await post(base, 'friend-order', { dollars: 100, first: true })
  assert.deepEqual([first.body.points, first.body.blooms], [300, 30])
  const later = await post(base, 'friend-order', { dollars: 100, first: false })
  // 650 points earned by now: Farmhouse, boost 1.25.
  assert.deepEqual([later.body.points, later.body.blooms], [125, 5])
  const omitted = await post(base, 'friend-order', { dollars: 100 })
  assert.deepEqual([omitted.body.points, omitted.body.blooms], [125, 5])
})

test('POST /api/demo/return reverses an order', async (t) => {
  const { base } = await start(t)
  const { body: order } = await post(base, 'order', { dollars: 100 })

  const { status, body } = await post(base, 'return', { orderId: order.orderId })
  assert.equal(status, 200)
  assert.deepEqual([body.points, body.blooms], [-200, -10])
  assert.equal(body.me.pointBalance, 350)
  assert.equal(body.me.blooms, 3)
  assert.equal(body.me.house, 'cottage')
})

test('POST /api/demo/skip-day moves the game day one day forward', async (t) => {
  const { base, db } = await start(t)
  const first = await post(base, 'skip-day')
  assert.equal(first.status, 200)
  assert.equal(first.body.dayOffset, 1)
  assert.match(first.body.gameDay, /^\d{4}-\d{2}-\d{2}$/)

  const second = await post(base, 'skip-day')
  assert.equal(second.body.dayOffset, 2)
  assert.equal((await db.prepare('select day_offset from users where id = 1').get()).day_offset, 2)
  const gap = (new Date(second.body.gameDay) - new Date(first.body.gameDay)) / 86400000
  assert.equal(gap, 1)
})

test('the demo routes answer 400 for bad input and 404 or 409 for orders that cannot be returned', async (t) => {
  const { base } = await start(t)
  assert.equal((await post(base, 'order', {})).status, 400)
  assert.equal((await post(base, 'order', { dollars: -5 })).status, 400)
  assert.equal((await post(base, 'order', { dollars: '100' })).status, 400)
  assert.equal((await post(base, 'friend-order', { first: true })).status, 400)
  // `first` is a boolean, or left out.
  for (const first of ['yes', 'true', 1, 0, null, [], {}]) {
    assert.equal((await post(base, 'friend-order', { dollars: 100, first })).status, 400, JSON.stringify(first))
  }
  assert.equal((await post(base, 'return', {})).status, 400)
  assert.equal((await post(base, 'return', { orderId: 42 })).status, 400)
  // No JSON body at all.
  for (const path of ['order', 'friend-order', 'return']) {
    const res = await fetch(`${base}/api/demo/${path}`, { method: 'POST' })
    assert.equal(res.status, 400, path)
  }

  const missing = await post(base, 'return', { orderId: 'no-such-order' })
  assert.equal(missing.status, 404)
  assert.equal(typeof missing.body.error, 'string')

  const { body: order } = await post(base, 'order', { dollars: 100 })
  assert.equal((await post(base, 'return', { orderId: order.orderId })).status, 200)
  assert.equal((await post(base, 'return', { orderId: order.orderId })).status, 409)
})

// One row in every per-user table, so a reset has something to remove from each.
async function fillEveryTable(db) {
  await db.exec(`
    insert into unlocked_spots (user_id, spot_id) values (1, 'cottage-path') on conflict do nothing; -- the orders above may have unlocked it
    insert into equipped (user_id, spot_id, design_ref) values (1, 'cottage-path', 'cottage-path-1');
    insert into owned_designs (user_id, design_ref, spot_id, source) values (1, 'cottage-path-1', 'cottage-path', 'design');
    insert into ai_designs (ulid, public_id, owner_id, spot_id, sha256, files, params)
      values ('u1', 'DH-COTTAGE-PATH-000001', 1, 'cottage-path', 'abc', '[]', '{}');
    insert into chores (user_id, game_day, chore_id) values (1, '2026-12-16', 'leaves');
    insert into xp_ledger (user_id, amount, source) values (1, 20, 'chore');
    insert into keepsakes (user_id, keepsake, level) values (1, 'gnome', 2);
    insert into visitors_met (user_id, visitor_id) values (1, 'robin');
  `)
  const hold = await holdPoints(db, 1, 100, 'job-1')
  await chargeHold(db, hold)
  await db.prepare(
    `insert into ai_jobs (id, user_id, spot_id, idempotency_key, hold_id, design_id)
     values ('job-1', 1, 'cottage-path', 'key-1', ?, 1)`,
  ).run(hold)
  await db.exec('update users set day_offset = 3, last_visit = \'2026-12-19\', blooms = 40')
}

test('POST /api/demo/reset puts the member back to the starting point and clears every per-user table', async (t) => {
  const { base, db } = await start(t)
  await post(base, 'order', { dollars: 100 })
  await post(base, 'friend-join')
  await fillEveryTable(db)

  const { status, body } = await post(base, 'reset')
  assert.equal(status, 200)
  assert.deepEqual(body.me, {
    id: 1,
    firstName: 'Frank',
    referralCode: 'FRANK-DH',
    pointBalance: 350,
    availablePoints: 350,
    totalEarned: 350,
    blooms: 0, // the seed's 3 and the starter order's 32 paid for the two Cottage spots
    house: 'cottage',
    level: 1,
    xp: 0,
  })

  const user = await db.prepare('select * from users where id = 1').get()
  assert.equal(user.day_offset, 0)
  assert.equal(user.last_visit, null)
  // What is left is the starting point and nothing else: the two Cottage spots, opened by the
  // starter order (unlocking is logged), and the ledger rows that say so.
  const left = { points_ledger: 1, blooms_ledger: 4, unlocked_spots: 2, events: 2 }
  for (const [table, column] of PER_USER_TABLES) {
    const count = (await db.prepare(`select count(*) as n from ${table} where ${column} = 1`).get()).n
    assert.equal(count, left[table] ?? 0, table)
  }
  assert.deepEqual((await db.prepare('select kind, amount from points_ledger').all()).map((r) => ({ ...r })), [
    { kind: 'opening', amount: 350 },
  ])
  assert.deepEqual((await db.prepare('select reason, amount from blooms_ledger order by id').all()).map((r) => ({ ...r })), [
    { reason: 'opening', amount: 3 },
    { reason: 'starter_order', amount: 32 },
    { reason: 'unlock', amount: -15 },
    { reason: 'unlock', amount: -20 },
  ])
  assert.deepEqual(
    (await db.prepare('select spot_id from unlocked_spots order by spot_id').all()).map((r) => r.spot_id),
    ['cottage-flowers', 'cottage-path'],
  )
})

test('reset works on a fresh database and can be repeated', async (t) => {
  const { base, db } = await start(t)
  assert.equal((await post(base, 'reset')).status, 200)
  assert.equal((await post(base, 'reset')).status, 200)
  assert.equal((await db.prepare('select count(*) as n from users').get()).n, 1)
  assert.equal((await db.prepare('select count(*) as n from points_ledger').get()).n, 1)
})

test('every demo route answers 404 in production and changes nothing', async (t) => {
  const { base, db } = await start(t)
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
  })

  const calls = [
    ['order', { dollars: 100 }],
    ['friend-join', {}],
    ['friend-order', { dollars: 100, first: true }],
    ['return', { orderId: 'x' }],
    ['skip-day', {}],
    ['reset', {}],
  ]
  for (const [path, body] of calls) {
    assert.equal((await post(base, path, body)).status, 404, path)
  }
  const user = await db.prepare('select * from users where id = 1').get()
  assert.equal(user.point_balance, 350)
  assert.equal(user.day_offset, 0)
  assert.equal((await db.prepare('select count(*) as n from events').get()).n, 0)
})

test('DEMO_TOOLS=1 turns the demo routes on in production, and leaves the placement editor locked', async (t) => {
  const { base } = await start(t)
  const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_TOOLS: process.env.DEMO_TOOLS }
  process.env.NODE_ENV = 'production'
  process.env.DEMO_TOOLS = '1'
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  const order = await post(base, 'order', { dollars: 100 })
  assert.equal(order.status, 200)
  assert.equal(order.body.points, 200)
  assert.equal((await post(base, 'reset')).status, 200)

  // The tool that writes shared/placements.json is not a demo control: it follows NODE_ENV alone.
  assert.equal((await fetch(`${base}/api/dev/placements`)).status, 404)
  const write = await fetch(`${base}/api/dev/placements`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(write.status, 404)
})

test('DEMO_TOOLS set to anything but 1 does not turn the demo routes on in production', async (t) => {
  const { base } = await start(t)
  const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_TOOLS: process.env.DEMO_TOOLS }
  process.env.NODE_ENV = 'production'
  process.env.DEMO_TOOLS = 'true'
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  assert.equal((await post(base, 'order', { dollars: 100 })).status, 404)
})
