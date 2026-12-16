import { GameError } from './errors.js'

// The member's row. Throws a 404 for a member that does not exist.
export function getUser(db, userId) {
  const user = db.prepare('select * from users where id = ?').get(userId)
  if (!user) throw new GameError('Member not found', 404)
  return user
}
