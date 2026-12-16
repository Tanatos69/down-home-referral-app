// The yard: what a member sees in a house, and the choices they make there (the free
// pick, buying and swapping designs, the reveal of a new spot). Blooms and unlocks are in
// blooms.js. Every public function that writes is one transaction; the server decides
// costs and who may do what, the client only sends intents.
//
// A design is referred to by `design_ref`: a standard option id ('cottage-path-1') or, for
// the member's own AI designs (Task 4.3), an ai_designs id. Lists of designs are generic.
import { HOUSES, OTHER_DESIGN_COST, SCENES, SPOTS } from '../../shared/game.config.js'
import { transaction } from '../db/index.js'
import { nextSpot, spendBlooms } from './blooms.js'
import { equipDesign, ownDesign } from './designs.js'
import { GameError } from './errors.js'
import { logEvent } from './events.js'
import { houseFor } from './house.js'
import { getOption, getSpot, houseRank } from './spots.js'
import { getUser } from './user.js'

const HOUSE_MOVE_MESSAGE = 'Move into this house to change its designs'

const ownedCount = (db, userId, spotId) =>
  db.prepare('select count(*) as n from owned_designs where user_id = ? and spot_id = ?').get(userId, spotId).n

// Throws a 409 unless the spot is unlocked. Returns the unlocked_spots row.
function requireUnlocked(db, userId, spot) {
  const row = db.prepare('select revealed from unlocked_spots where user_id = ? and spot_id = ?').get(userId, spot.id)
  if (!row) throw new GameError('That spot is still locked', 409)
  return row
}

// Throws a 409 when the spot's house is above the member's. A return can drop the member
// out of a house: its unlocks and owned designs are kept, but nothing there can change
// until the house is earned back.
function requireHouse(db, userId, spot, message) {
  if (houseRank(spot.house) > houseRank(houseFor(getUser(db, userId).total_earned))) {
    throw new GameError(message, 409)
  }
}

// The yard of one house: its scenes and spots, the blooms meter and the spots that were
// unlocked but have not had their reveal yet (`newSpots`, in this house).
// A house above the member's is `locked`: the fog view lists the scenes and spot ids and
// nothing about what the member has there.
export function getYard(db, userId, house) {
  if (!HOUSES.some((candidate) => candidate.id === house)) throw new GameError('Unknown house', 404)
  const user = getUser(db, userId)
  const locked = houseRank(house) > houseRank(houseFor(user.total_earned))

  const unlockedSpots = new Map( // spot id -> has the reveal played
    db
      .prepare('select spot_id, revealed from unlocked_spots where user_id = ?')
      .all(userId)
      .map((row) => [row.spot_id, row.revealed === 1]),
  )
  const equipped = new Map(
    db
      .prepare('select spot_id, design_ref from equipped where user_id = ?')
      .all(userId)
      .map((row) => [row.spot_id, row.design_ref]),
  )
  const owned = new Map()
  for (const row of db.prepare('select spot_id, design_ref from owned_designs where user_id = ? order by rowid').all(userId)) {
    owned.set(row.spot_id, [...(owned.get(row.spot_id) ?? []), row.design_ref])
  }

  const spotView = (spot) => {
    if (locked) return { spotId: spot.id, unlocked: false, revealed: false, equipped: null, owned: [], canCreate: false }
    const equippedDesign = equipped.get(spot.id) ?? null
    return {
      spotId: spot.id,
      unlocked: unlockedSpots.has(spot.id),
      revealed: unlockedSpots.get(spot.id) ?? false,
      equipped: equippedDesign,
      owned: owned.get(spot.id) ?? [],
      // AI "Create" restyles the equipped design. The Estate Court swaps the whole scene, so it has none.
      canCreate: equippedDesign !== null && spot.mode !== 'swap',
    }
  }

  const scenes = SCENES.filter((scene) => scene.house === house).map((scene) => ({
    sceneId: scene.id,
    spots: SPOTS.filter((spot) => spot.scene === scene.id).map(spotView),
  }))
  const next = nextSpot(db, userId)
  return {
    house,
    locked,
    scenes,
    meter: { blooms: user.blooms, nextCost: next?.cost ?? null },
    newSpots: scenes
      .flatMap((scene) => scene.spots)
      .filter((spot) => spot.unlocked && !spot.revealed)
      .map((spot) => spot.spotId),
  }
}

// The free design of a spot: owns it and puts it on show. Only for an unlocked spot where
// the member owns nothing yet (so never the Estate Court, which unlocks with its design).
export function pickFree(db, userId, spotId, optionId) {
  const spot = getSpot(spotId)
  const { id, spot: optionSpot } = getOption(optionId)
  if (optionSpot.id !== spot.id) throw new GameError('Unknown design', 404)

  transaction(db, () => {
    requireUnlocked(db, userId, spot)
    requireHouse(db, userId, spot, HOUSE_MOVE_MESSAGE)
    if (spot.mode === 'swap') throw new GameError("The Estate Court's starting design is already in place", 409)
    if (ownedCount(db, userId, spot.id) > 0) throw new GameError('You already picked a design for this spot', 409)
    ownDesign(db, userId, spot.id, id)
    equipDesign(db, userId, spot.id, id)
    logEvent(db, userId, 'design_pick', { spotId: spot.id, optionId: id })
  })
}

// Buys another standard design for blooms. It is owned, not equipped: swapping is `equip`.
// The spot must be unlocked, in the member's house or lower, and already have a design
// (the free pick comes first). The price follows the spot's house.
export function buyDesign(db, userId, optionId) {
  const { id, spot } = getOption(optionId)

  transaction(db, () => {
    requireUnlocked(db, userId, spot)
    requireHouse(db, userId, spot, 'Move into this house to buy designs for it')
    if (ownedCount(db, userId, spot.id) === 0) throw new GameError('Pick your free design for this spot first', 409)
    if (db.prepare('select 1 from owned_designs where user_id = ? and design_ref = ?').get(userId, id)) {
      throw new GameError('You already have this design', 409)
    }
    const cost = OTHER_DESIGN_COST[spot.house]
    spendBlooms(db, userId, cost, 'buy', id)
    ownDesign(db, userId, spot.id, id)
    logEvent(db, userId, 'design_buy', { spotId: spot.id, optionId: id, cost })
  })
}

// Puts a design the member owns for this spot on show. Equipping what is already on
// show changes nothing.
export function equip(db, userId, spotId, designRef) {
  const spot = getSpot(spotId)
  if (typeof designRef !== 'string') throw new GameError('designRef must be a string')

  transaction(db, () => {
    requireUnlocked(db, userId, spot)
    requireHouse(db, userId, spot, HOUSE_MOVE_MESSAGE)
    const owned = db
      .prepare('select 1 from owned_designs where user_id = ? and spot_id = ? and design_ref = ?')
      .get(userId, spot.id, designRef)
    if (!owned) throw new GameError('You do not have this design for this spot', 409)

    const current = db.prepare('select design_ref from equipped where user_id = ? and spot_id = ?').get(userId, spot.id)
    const from = current?.design_ref ?? null
    if (from === designRef) return
    equipDesign(db, userId, spot.id, designRef)
    logEvent(db, userId, 'design_swap', { spotId: spot.id, designRef, from })
  })
}

// The reveal of a newly unlocked spot has played. Returns true the first time, false when
// it had already been marked (so later tasks can pay the first-reveal XP once).
export function markRevealed(db, userId, spotId) {
  const spot = getSpot(spotId)
  return transaction(db, () => {
    if (requireUnlocked(db, userId, spot).revealed === 1) return false
    db.prepare('update unlocked_spots set revealed = 1 where user_id = ? and spot_id = ?').run(userId, spot.id)
    logEvent(db, userId, 'design_reveal', { spotId: spot.id })
    return true
  })
}
