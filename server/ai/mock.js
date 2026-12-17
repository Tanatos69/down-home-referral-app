// A stand-in for Seedream (AI_MODE=mock, the default). It takes the same inputs as generateImage
// and answers the same way, so the job runner and the tests never need the network or credits.
import sharp from 'sharp'
import { AI_RULES } from '../../shared/ai.config.js'
import { SeedreamError } from './seedream.js'

// What an opaque answer is flattened onto, and the colours of the made-up picture when the
// request carries no reference image.
const PAPER = { r: 244, g: 238, b: 224 }
const BLANK = { width: 256, height: 160, channels: 4, background: { r: 120, g: 160, b: 130, alpha: 0.6 } }

// The recolour: turn the hues and lightly tint the result. Transparent pixels stay transparent.
const HUE_DEGREES = 55
const TINT = '#a9c2e0'

export const MODES = ['success', 'fail', 'timeout']

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// mockGenerate({ images, background }, { mode, delayMs })
//   mode 'success' (default): the first reference, hue-shifted and tinted, same size and alpha.
//   mode 'fail': throws a SeedreamError HTTP_500 (status 500), after the delay.
//   mode 'timeout': a promise that never settles; the job runner enforces the timeout.
// Any other mode throws a RangeError (a typo must not quietly become a success).
// Returns { png, reportedBackground } like generateImage.
export async function mockGenerate({ images = [], background = 'transparent' } = {}, { mode = 'success', delayMs = AI_RULES.mockDelayMs } = {}) {
  if (!MODES.includes(mode)) throw new RangeError(`Unknown mock mode "${mode}": use ${MODES.join(', ')}`)
  if (mode === 'timeout') return new Promise(() => {})
  if (delayMs > 0) await wait(delayMs)
  if (mode === 'fail') throw new SeedreamError('HTTP_500', 'Mock generation failed', 500)

  let picture = images[0] ? sharp(images[0]) : sharp({ create: BLANK })
  picture = background === 'opaque' ? picture.flatten({ background: PAPER }).removeAlpha() : picture.ensureAlpha()
  picture = picture.modulate({ hue: HUE_DEGREES, saturation: 1.1 }).tint(TINT)
  return { png: await picture.png().toBuffer(), reportedBackground: background }
}
