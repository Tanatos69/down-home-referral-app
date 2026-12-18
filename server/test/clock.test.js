// Tests for the game day (server/domain/clock.js): GAME_TZ plus the member's day_offset.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDb } from '../db/index.js'
import { gameDay, skipDay } from '../domain/clock.js'

// Runs `fn` with GAME_TZ set (or unset when undefined), then puts it back.
function withTimeZone(t, value) {
  const previous = process.env.GAME_TZ
  t.after(() => {
    if (previous === undefined) delete process.env.GAME_TZ
    else process.env.GAME_TZ = previous
  })
  if (value === undefined) delete process.env.GAME_TZ
  else process.env.GAME_TZ = value
}

const noon = new Date('2026-12-16T17:00:00Z') // midday in New York and the evening in Shanghai
const justAfterUtcMidnight = new Date('2026-12-16T03:00:00Z') // still the 15th in New York

test('the game day defaults to the America/New_York calendar day', (t) => {
  withTimeZone(t, undefined)
  assert.equal(gameDay({ day_offset: 0 }, noon), '2026-12-16')
  assert.equal(gameDay({ day_offset: 0 }, justAfterUtcMidnight), '2026-12-15')
})

test('GAME_TZ changes where the day starts, and is read on every call', (t) => {
  withTimeZone(t, 'Asia/Shanghai')
  assert.equal(gameDay({ day_offset: 0 }, justAfterUtcMidnight), '2026-12-16')
  process.env.GAME_TZ = 'America/New_York'
  assert.equal(gameDay({ day_offset: 0 }, justAfterUtcMidnight), '2026-12-15')
})

test('day_offset moves the game day forward, across months and years', (t) => {
  withTimeZone(t, undefined)
  assert.equal(gameDay({ day_offset: 1 }, noon), '2026-12-17')
  assert.equal(gameDay({ day_offset: 16 }, noon), '2027-01-01')
  assert.equal(gameDay({ day_offset: 76 }, noon), '2027-03-02')
})

test('the game day follows daylight saving time of the time zone', (t) => {
  withTimeZone(t, undefined)
  // 04:30 UTC is 00:30 in New York in July (EDT) but 23:30 the day before in January (EST).
  assert.equal(gameDay({ day_offset: 0 }, new Date('2026-07-10T04:30:00Z')), '2026-07-10')
  assert.equal(gameDay({ day_offset: 0 }, new Date('2026-01-10T04:30:00Z')), '2026-01-09')
})

test('the game day uses the current time when none is given', (t) => {
  withTimeZone(t, undefined)
  t.mock.timers.enable({ apis: ['Date'], now: noon })
  assert.equal(gameDay({ day_offset: 0 }), '2026-12-16')
})

test('skipDay moves the member one game day forward and reports it', async (t) => {
  withTimeZone(t, undefined)
  t.mock.timers.enable({ apis: ['Date'], now: noon })
  const db = await openDb(':memory:')

  assert.deepEqual(await skipDay(db, 1), { dayOffset: 1, gameDay: '2026-12-17' })
  assert.deepEqual(await skipDay(db, 1), { dayOffset: 2, gameDay: '2026-12-18' })
  assert.equal((await db.prepare('select day_offset from users where id = 1').get()).day_offset, 2)
})

test('skipDay for an unknown member is a 404', async () => {
  const db = await openDb(':memory:')
  await assert.rejects(() => skipDay(db, 99), { status: 404 })
})
