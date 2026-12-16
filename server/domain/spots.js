// Lookups over the spots and designs in shared/game.config.js. Option ids are
// `<spotId>-<n>` (for example `cottage-path-1`), the same ids as shared/exterior.manifest.json.
import { HOUSES, SPOTS } from '../../shared/game.config.js'
import { GameError } from './errors.js'

// Unlock order: the lowest `order` first.
export const SPOTS_IN_ORDER = [...SPOTS].sort((a, b) => a.order - b.order)

const spotsById = new Map(SPOTS.map((spot) => [spot.id, spot]))
const optionsById = new Map(
  SPOTS.flatMap((spot) =>
    spot.options.map((option) => {
      const id = `${spot.id}-${option.n}`
      return [id, { id, spot, option }]
    }),
  ),
)

// Throws 400 for something that is not a string and 404 for an id that does not exist,
// so a bad request body and an unknown spot or design are told apart.
export function getSpot(spotId) {
  if (typeof spotId !== 'string') throw new GameError('spotId must be a string')
  const spot = spotsById.get(spotId)
  if (!spot) throw new GameError('Unknown spot', 404)
  return spot
}

// Returns { id, spot, option } for a standard design id.
export function getOption(optionId) {
  if (typeof optionId !== 'string') throw new GameError('optionId must be a string')
  const found = optionsById.get(optionId)
  if (!found) throw new GameError('Unknown design', 404)
  return found
}

// A spot with `mode: 'swap'` (Estate Court) has no empty state: its first option is what
// the scene shows from the start, and counts as the free pick.
export const starterOptionId = (spot) => `${spot.id}-${spot.options[0].n}`

// 0 for the first house. A spot is open to a member whose house ranks at least as high.
export const houseRank = (houseId) => HOUSES.findIndex((house) => house.id === houseId)
