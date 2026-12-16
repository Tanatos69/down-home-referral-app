// The two writes behind "this design is mine" and "this design is on show", shared by
// the free pick, an Estate Court unlock and equipping. Callers have already checked the
// rules; these only write.

// Adds a design to the member's collection (nothing happens if they already have it).
// `source` is 'design' for a standard option or 'ai' for the member's own AI design.
export function ownDesign(db, userId, spotId, designRef, source = 'design') {
  db.prepare('insert or ignore into owned_designs (user_id, design_ref, spot_id, source) values (?, ?, ?, ?)').run(
    userId,
    designRef,
    spotId,
    source,
  )
}

// Shows an owned design in its spot, and records that it has been used (the AI keep rate).
export function equipDesign(db, userId, spotId, designRef) {
  db.prepare(
    `insert into equipped (user_id, spot_id, design_ref) values (?, ?, ?)
     on conflict (user_id, spot_id) do update set design_ref = excluded.design_ref`,
  ).run(userId, spotId, designRef)
  db.prepare('update owned_designs set ever_equipped = 1 where user_id = ? and design_ref = ?').run(userId, designRef)
}
