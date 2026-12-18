// Analytics, kept on our own server. `data` is any JSON-friendly object.
export async function logEvent(db, userId, name, data = {}) {
  await db.prepare('insert into events (user_id, name, data) values (?, ?, ?)').run(userId, name, JSON.stringify(data))
}
