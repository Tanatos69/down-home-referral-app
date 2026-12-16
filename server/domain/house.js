import { HOUSES } from '../../shared/game.config.js'

// The highest house whose threshold (Total Points Earned) has been reached.
function houseAt(totalEarned) {
  return HOUSES.findLast((house) => totalEarned >= house.threshold) ?? HOUSES[0]
}

export const houseFor = (totalEarned) => houseAt(totalEarned).id

// Multiplier on points earned while living in that house.
export const boostFor = (totalEarned) => houseAt(totalEarned).boost
