// Tests for the yard routes (server/routes/yard.js).
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../app.js'
import { openDb } from '../db/index.js'

async function start(t) {
  const db = await openDb(':memory:')
  const server = createApp(db).listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return { db, base: `http://localhost:${server.address().port}/api` }
}

async function post(base, path, body = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}

async function get(base, path) {
  const res = await fetch(`${base}${path}`)
  return { status: res.status, body: await res.json() }
}

// A $120 order pays 12 blooms: 3 + 12 = 15 unlocks the Cottage path.
const unlockPath = (base) => post(base, '/demo/order', { dollars: 120 })

const pathSpot = (yard) => yard.scenes[0].spots.find((spot) => spot.spotId === 'cottage-path')

test('GET /api/yard/:house answers with the yard and the member', async (t) => {
  const { base } = await start(t)
  const { status, body } = await get(base, '/yard/cottage')
  assert.equal(status, 200)
  assert.equal(body.house, 'cottage')
  assert.equal(body.locked, false)
  assert.deepEqual(body.meter, { blooms: 3, nextCost: 15 })
  assert.deepEqual(body.newSpots, [])
  assert.deepEqual(body.scenes[0].spots.map((spot) => spot.spotId), ['cottage-path', 'cottage-flowers'])
  assert.deepEqual(body.me, (await get(base, '/me')).body)
})

test('GET /api/yard/:house shows fog for a house above the member, and 404 for an unknown house', async (t) => {
  const { base } = await start(t)
  const fog = await get(base, '/yard/manor')
  assert.equal(fog.status, 200)
  assert.equal(fog.body.locked, true)
  assert.equal(fog.body.scenes.length, 2)

  const missing = await get(base, '/yard/castle')
  assert.equal(missing.status, 404)
  assert.equal(typeof missing.body.error, 'string')
})

test('a full round: order, unlock, reveal, pick, buy and swap, each answering with the updated yard and member', async (t) => {
  const { base, db } = await start(t)
  const order = await unlockPath(base)
  assert.equal(order.body.me.blooms, 0)
  assert.deepEqual((await get(base, '/yard/cottage')).body.newSpots, ['cottage-path'])

  const revealed = await post(base, '/yard/revealed', { spotId: 'cottage-path' })
  assert.equal(revealed.status, 200)
  assert.deepEqual(revealed.body.newSpots, [])
  assert.equal(pathSpot(revealed.body).revealed, true)

  const picked = await post(base, '/yard/pick', { spotId: 'cottage-path', optionId: 'cottage-path-1' })
  assert.equal(picked.status, 200)
  assert.equal(pathSpot(picked.body).equipped, 'cottage-path-1')
  assert.deepEqual(pathSpot(picked.body).owned, ['cottage-path-1'])
  assert.equal(pathSpot(picked.body).canCreate, true)

  await db.exec('update users set blooms = 25') // setup: exactly the price of another Cottage design
  const bought = await post(base, '/yard/buy', { optionId: 'cottage-path-2' })
  assert.equal(bought.status, 200)
  assert.deepEqual(pathSpot(bought.body).owned, ['cottage-path-1', 'cottage-path-2'])
  assert.equal(pathSpot(bought.body).equipped, 'cottage-path-1') // buying does not equip
  assert.equal(bought.body.me.blooms, 0)
  assert.equal(bought.body.meter.blooms, 0)

  const swapped = await post(base, '/yard/equip', { spotId: 'cottage-path', designRef: 'cottage-path-2' })
  assert.equal(swapped.status, 200)
  assert.equal(pathSpot(swapped.body).equipped, 'cottage-path-2')
})

test('the yard routes answer 400 for a bad body, 404 for unknown ids and 409 for a refused action', async (t) => {
  const { base } = await start(t)
  assert.equal((await post(base, '/yard/pick', {})).status, 400)
  assert.equal((await post(base, '/yard/pick', { spotId: 'cottage-path' })).status, 400)
  assert.equal((await post(base, '/yard/buy', {})).status, 400)
  assert.equal((await post(base, '/yard/equip', { spotId: 'cottage-path' })).status, 400)
  assert.equal((await post(base, '/yard/revealed', { spotId: 5 })).status, 400)
  // No JSON body at all.
  for (const path of ['pick', 'buy', 'equip', 'revealed']) {
    const res = await fetch(`${base}/yard/${path}`, { method: 'POST' })
    assert.equal(res.status, 400, path)
  }

  assert.equal((await post(base, '/yard/pick', { spotId: 'cottage-moat', optionId: 'x-1' })).status, 404)
  assert.equal((await post(base, '/yard/pick', { spotId: 'cottage-path', optionId: 'cottage-path-9' })).status, 404)
  assert.equal((await post(base, '/yard/buy', { optionId: 'nowhere-1' })).status, 404)
  assert.equal((await post(base, '/yard/revealed', { spotId: 'cottage-moat' })).status, 404)

  // The path is still locked.
  const locked = await post(base, '/yard/pick', { spotId: 'cottage-path', optionId: 'cottage-path-1' })
  assert.equal(locked.status, 409)
  assert.equal(typeof locked.body.error, 'string')
  assert.equal((await post(base, '/yard/revealed', { spotId: 'cottage-path' })).status, 409)
})

test('buying without enough blooms answers 409 with the code INSUFFICIENT_BLOOMS and changes nothing', async (t) => {
  const { base, db } = await start(t)
  await unlockPath(base)
  await post(base, '/yard/pick', { spotId: 'cottage-path', optionId: 'cottage-path-1' })
  await post(base, '/demo/order', { dollars: 100 }) // 10 blooms: less than 25

  const { status, body } = await post(base, '/yard/buy', { optionId: 'cottage-path-2' })
  assert.equal(status, 409)
  assert.equal(body.code, 'INSUFFICIENT_BLOOMS')
  assert.equal(typeof body.error, 'string')
  assert.equal((await db.prepare('select blooms from users where id = 1').get()).blooms, 10)
  assert.equal((await db.prepare('select count(*) as n from owned_designs').get()).n, 1)
})

test('equipping a design that is not owned answers 409', async (t) => {
  const { base } = await start(t)
  await unlockPath(base)
  await post(base, '/yard/pick', { spotId: 'cottage-path', optionId: 'cottage-path-1' })
  const { status } = await post(base, '/yard/equip', { spotId: 'cottage-path', designRef: 'cottage-path-3' })
  assert.equal(status, 409)
})

test('POST /api/yard/equip in a house the member has dropped out of answers 409', async (t) => {
  const { db, base } = await start(t)
  const up = await post(base, '/demo/order', { dollars: 25 }) // 350 -> 400: Farmhouse
  // Blooms for the Cottage and the Farmhouse's first spots, added directly so the next
  // order's credit runs the unlocks (a plain order only pays 2 blooms).
  await db.prepare("insert into blooms_ledger (user_id, amount, reason) values (1, 100, 'test')").run()
  await db.prepare('update users set blooms = blooms + 100 where id = 1').run()
  const second = await post(base, '/demo/order', { dollars: 25 })
  await post(base, '/yard/pick', { spotId: 'farmhouse-seating', optionId: 'farmhouse-seating-1' })
  await post(base, '/demo/return', { orderId: up.body.orderId }) // 400 -> 350: Cottage
  await post(base, '/demo/return', { orderId: second.body.orderId }) // 400 -> 350: Cottage

  const { status, body } = await post(base, '/yard/equip', { spotId: 'farmhouse-seating', designRef: 'farmhouse-seating-1' })
  assert.equal(status, 409)
  assert.match(body.error, /move into this house/i)
})
