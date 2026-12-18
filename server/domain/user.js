import { GameError } from './errors.js'

// The member's row. Throws a 404 for a member that does not exist.
export async function getUser(db, userId) {
  const user = await db.prepare('select * from users where id = ?').get(userId)
  if (!user) throw new GameError('Member not found', 404)
  return user
}

// Takes the member's row lock until the surrounding transaction ends, so two requests that change the
// same member's points, blooms or jobs run one after the other (Postgres runs requests side by side;
// SQLite never did). Call it first inside the transaction of every write that reads before it writes.
// Throws a 404 for a member that does not exist.
export async function lockUser(db, userId) {
  const row = await db.prepare('select id from users where id = ? for update').get(userId)
  if (!row) throw new GameError('Member not found', 404)
}
