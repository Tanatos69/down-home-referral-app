// Which generator makes the pictures: the real Seedream client (AI_MODE=live) or the mock
// (anything else, the default). AI_MODE is read on every call, because server/index.js loads
// .env after the imports. The mock's behaviour (success, fail, timeout) is a setting kept in memory,
// changed from the demo panel through POST /api/ai/mock-mode.
import { GameError } from '../domain/errors.js'
import { MODES as MOCK_MODES, mockGenerate } from './mock.js'
import { generateImage } from './seedream.js'

export { MOCK_MODES }

let mockMode = 'success'

export const getMockMode = () => mockMode

// Sets how the mock answers from now on. Throws a 400 (BAD_MODE) for a mode it does not have.
export function setMockMode(mode) {
  if (!MOCK_MODES.includes(mode)) {
    throw new GameError(`mode must be one of ${MOCK_MODES.join(', ')}`, 400, 'BAD_MODE')
  }
  mockMode = mode
}

// 'live' only when AI_MODE says so; a typo falls back to the mock, which costs nothing.
export const aiMode = () => (process.env.AI_MODE?.trim().toLowerCase() === 'live' ? 'live' : 'mock')

// A generator takes ({ prompt, images, background, size }, { userId, signal, ...clientOptions })
// and returns { png, reportedBackground }. Live mode hands every option on to generateImage (so a
// test can pass its own fetchImpl and apiKey); the mock ignores the options.
export function defaultGenerator(request, options = {}) {
  return aiMode() === 'live' ? generateImage(request, options) : mockGenerate(request, { mode: mockMode })
}
