// Builds the Seedream prompt for an AI Remix from the member's chip choices. The member never
// types text: each chip is an id from shared/ai.config.js, and every word of the prompt comes
// from that file. Anything not on the list is refused, so a prompt cannot be injected.
import {
  AI_RULES,
  CHIPS,
  CHIP_GROUPS,
  LAYER_RULES,
  MAGENTA_LAYER_RULES,
  REMIX_TEMPLATE,
  SPOT_AI,
  STYLE_ANCHOR,
} from '../../shared/ai.config.js'
import { GameError } from '../domain/errors.js'

const badChip = (message) => new GameError(message, 400, 'BAD_CHIP')

// The option with this id in a chip group's list (ids are exact; inherited names never match).
function findOption(options, id) {
  return typeof id === 'string' ? options.find((option) => option.id === id) : undefined
}

// The phrase for one chip group, or '' when the member left it alone. Throws on a bad value.
function phraseFor(group, options, id) {
  if (id === undefined || id === null || id === '') return ''
  const option = findOption(options, id)
  if (!option) throw badChip(`"${String(id).slice(0, 40)}" is not a choice for ${group}`)
  return option.phrase
}

// buildRemixPrompt('cottage-flowers', { colour: 'cool', season: 'winter', style: 'romantic', extra: 'roses' })
// Every chip is optional but at least one must be set. Throws a GameError: BAD_SPOT (no such spot),
// AI_NOT_AVAILABLE (Estate Court) or BAD_CHIP (a value, or a chip group, that is not on the list).
// `background: 'magenta'` swaps "transparent background" for a flat #FF00FF one (the backup attempt
// when Seedream ignored the first request); the default is 'transparent'. Anything else is a 400.
export function buildRemixPrompt(spotId, chips = {}, { background = 'transparent' } = {}) {
  if (background !== 'transparent' && background !== 'magenta') {
    throw new GameError('background must be "transparent" or "magenta"', 400, 'BAD_BACKGROUND')
  }
  if (AI_RULES.excludedSpots.includes(spotId)) {
    throw new GameError('AI designs are not available for this spot', 400, 'AI_NOT_AVAILABLE')
  }
  const spot = Object.hasOwn(SPOT_AI, spotId) ? SPOT_AI[spotId] : undefined
  if (!spot) throw new GameError('Unknown spot', 400, 'BAD_SPOT')

  const chosen = chips ?? {}
  for (const name of Object.keys(chosen)) {
    if (!CHIP_GROUPS.includes(name)) throw badChip(`"${name.slice(0, 40)}" is not a choice group`)
  }

  const options = { ...CHIPS, extra: spot.extras?.options ?? [] }
  const phrases = CHIP_GROUPS.map((group) => phraseFor(group, options[group], chosen[group]))
  const used = phrases.findIndex((phrase) => phrase !== '')
  if (used < 0) throw badChip('Pick at least one option')
  // The template glues the phrases together; the line starts with the first one that is set.
  phrases[used] = phrases[used].replace(/^,\s*/, '')

  const values = {
    object_name: spot.objectName,
    colour_phrase: phrases[0],
    season_phrase: phrases[1],
    style_phrase: phrases[2],
    extra_phrase: phrases[3],
  }
  return REMIX_TEMPLATE.replaceAll('{STYLE_ANCHOR}', () => STYLE_ANCHOR)
    .replaceAll('{LAYER_RULES}', () => (background === 'magenta' ? MAGENTA_LAYER_RULES : LAYER_RULES))
    .replace(/\{(\w+)\}/g, (placeholder, name) => (Object.hasOwn(values, name) ? values[name] : placeholder))
}
