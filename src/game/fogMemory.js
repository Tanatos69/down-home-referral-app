import { FOG, HOUSES } from '../../shared/game.config.js'

// Which houses' fog has already lifted in this browser (cosmetic: the server knows nothing
// about it). The first time a member sees a house's yard after moving in, the fog lifts; the
// browser then remembers it per house, so it happens once. The starting house (threshold 0)
// has no fog to lift. If the browser will not store anything, nothing plays: the fog could
// not be remembered, and it must not lift on every visit.

const STARTING_HOUSE = HOUSES.find((house) => house.threshold === 0)?.id

const keyFor = (house) => `${FOG.storagePrefix}${house}`

export function hasClearedFog(house) {
  if (house === STARTING_HOUSE) return true
  try {
    return window.localStorage.getItem(keyFor(house)) !== null
  } catch {
    return true
  }
}

export function markFogCleared(house) {
  try {
    window.localStorage.setItem(keyFor(house), '1')
  } catch {
    // Not remembered: hasClearedFog says "cleared" for such a browser anyway.
  }
}

// A demo reset starts the member over, so the fog of every house comes back.
export function forgetFogCleared() {
  try {
    for (const house of HOUSES) window.localStorage.removeItem(keyFor(house.id))
  } catch {
    // Nothing stored, nothing to forget.
  }
}
