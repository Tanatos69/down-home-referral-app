// Analytics, kept on our own server. `data` is any JSON-friendly object.
export function logEvent(db, userId, name, data = {}) {
  db.prepare('insert into events (user_id, name, data) values (?, ?, ?)').run(userId, name, JSON.stringify(data))
}
