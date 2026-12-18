import { DEFAULT_GAME_TZ } from '../../shared/game.config.js'
import { transaction } from '../db/index.js'
import { getUser, lockUser } from './user.js'

// The member's game day as 'YYYY-MM-DD': today's date in the GAME_TZ time zone, moved
// forward by the member's day_offset (the demo "skip a day"). GAME_TZ is read on every
// call because server/index.js loads .env after the imports have run.
export function gameDay(user, now = new Date()) {
  const timeZone = process.env.GAME_TZ ?? DEFAULT_GAME_TZ
  // The en-CA locale writes dates as YYYY-MM-DD.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  const day = new Date(`${today}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() + user.day_offset)
  return day.toISOString().slice(0, 10)
}

// Demo "skip a day": moves the member one game day forward for good.
// Returns { dayOffset, gameDay } after the move.
export async function skipDay(db, userId) {
  return transaction(db, async () => {
    await lockUser(db, userId)
    await db.prepare('update users set day_offset = day_offset + 1 where id = ?').run(userId)
    const user = await getUser(db, userId)
    return { dayOffset: user.day_offset, gameDay: gameDay(user) }
  })
}
