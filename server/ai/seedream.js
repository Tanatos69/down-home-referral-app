// The one client for Seedream (Doubao, Volcengine Ark). Only the server calls it, and only in
// live mode (AI_MODE=live); the mock in mock.js answers the same way for everything else.
//
// The API key comes from options.apiKey, then ARK_API_KEY, then the file ~/.ark-api-key (one
// line). It is never logged and never put in an error message. The environment is read inside
// the functions, not at import time, because server/index.js loads .env after its imports.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AI_PROVIDER, AI_RULES } from '../../shared/ai.config.js'

// The error generateImage throws. `code` is one of FILTERED (the content filter said no),
// RATE_LIMIT (429), HTTP_<n> (any other bad reply), TIMEOUT (aborted or too slow, also while the
// reply is being read), NETWORK (no reply at all), BAD_RESPONSE (a reply without an image), NO_API_KEY,
// NO_USER (no member id to hash) or TOO_MANY_IMAGES (nothing sent).
// `status` is the HTTP status when there was one.
export class SeedreamError extends Error {
  constructor(code, message, status = undefined) {
    super(message)
    this.name = 'SeedreamError'
    this.code = code
    this.status = status
  }
}

// What a hashed member id looks like on Seedream's side: sha256 hex of "<salt>:<user id>".
// Throws NO_USER without an id: one shared "anonymous" hash would hide every member from safety review.
export function safetyIdentifier(userId) {
  if (userId === undefined || userId === null) {
    throw new SeedreamError('NO_USER', 'A real call needs the id of the member it is for')
  }
  return createHash('sha256').update(`${AI_RULES.safetyIdSalt}:${userId}`).digest('hex')
}

// The API key: options.apiKey, else ARK_API_KEY, else the first line of the key file. Null if none.
export async function resolveApiKey({ apiKey, env = process.env, keyFile = join(homedir(), AI_PROVIDER.keyFile) } = {}) {
  if (apiKey) return String(apiKey).trim()
  if (env.ARK_API_KEY?.trim()) return env.ARK_API_KEY.trim()
  try {
    const firstLine = (await readFile(keyFile, 'utf8')).split(/\r?\n/)[0].trim()
    return firstLine || null
  } catch {
    return null
  }
}

// A content-filter refusal has a code such as OutputImageSensitiveContentDetected.
const FILTER_CODE = /sensitive|content[_ -]?filter|content[_ -]?policy/i

const clip = (text) => String(text ?? '').slice(0, 300)

// Turns a failed reply (status plus the `error` object in its body) into a SeedreamError.
function replyError(status, error, key) {
  const apiCode = typeof error?.code === 'string' ? error.code : ''
  let code = `HTTP_${status}`
  if (status === 429) code = 'RATE_LIMIT'
  else if (FILTER_CODE.test(apiCode)) code = 'FILTERED'
  const detail = [apiCode, error?.message].filter(Boolean).join(': ')
  return new SeedreamError(code, scrub(`Seedream ${code}${detail ? ` (${clip(detail)})` : ''}`, key), status)
}

// Removes the key from text that may echo it.
function scrub(text, key) {
  return key ? String(text).split(key).join('***') : String(text)
}

// generateImage({ prompt, images, background, size }, { fetchImpl, apiKey, userId, signal, timeoutMs, env, keyFile })
//   images: PNG Buffers (up to AI_RULES.maxReferenceImages), sent as data URIs.
//   background: 'transparent' asks Seedream for a transparent PNG; 'opaque' leaves the field out.
//   userId: required, hashed into safety_identifier (NO_USER without it). signal / timeoutMs: abort the
//   request, including while the reply is read (default timeout is AI_RULES.liveTimeoutMs; the job runner
//   also enforces its own).
// Returns { png: Buffer, reportedBackground }: the background the call asked for. Seedream does not
// describe the picture, so whether it really is transparent is decided by the alpha check.
// Throws a SeedreamError (see above).
export async function generateImage(
  { prompt, images = [], background = 'transparent', size = AI_RULES.size },
  { fetchImpl = globalThis.fetch, apiKey, userId, signal, timeoutMs = AI_RULES.liveTimeoutMs, env = process.env, keyFile } = {},
) {
  if (images.length > AI_RULES.maxReferenceImages) {
    throw new SeedreamError('TOO_MANY_IMAGES', `At most ${AI_RULES.maxReferenceImages} reference images can be sent`)
  }
  const safetyId = safetyIdentifier(userId)
  const key = await resolveApiKey({ apiKey, env, ...(keyFile ? { keyFile } : {}) })
  if (!key) {
    throw new SeedreamError('NO_API_KEY', 'No Seedream API key: set ARK_API_KEY or save it in ~/.ark-api-key')
  }

  const body = {
    model: env.ARK_MODEL || AI_PROVIDER.model,
    prompt,
    ...(images.length ? { image: images.map((png) => `data:image/png;base64,${png.toString('base64')}`) } : {}),
    size,
    ...(background === 'transparent' ? { background: 'transparent' } : {}),
    output_format: AI_PROVIDER.outputFormat,
    response_format: AI_PROVIDER.responseFormat,
    stream: false,
    watermark: env.AI_WATERMARK === undefined ? AI_RULES.watermarkDefault : env.AI_WATERMARK !== 'false',
    safety_identifier: safetyId,
  }

  const signals = [signal, timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined].filter(Boolean)
  // An abort may carry any reason (the job runner's own error), so look at the signals, not the error's name.
  const wasAborted = (e) => signals.some((s) => s.aborted) || e?.name === 'AbortError' || e?.name === 'TimeoutError'
  const timedOut = () => new SeedreamError('TIMEOUT', 'Seedream did not answer in time')
  if (wasAborted()) throw timedOut()
  let res
  try {
    res = await fetchImpl(env.ARK_ENDPOINT || AI_PROVIDER.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
    })
  } catch (e) {
    if (wasAborted(e)) throw timedOut()
    throw new SeedreamError('NETWORK', scrub(`Could not reach Seedream: ${clip([e?.message, e?.cause?.code].filter(Boolean).join(': '))}`, key))
  }

  let reply
  try {
    reply = await res.json()
  } catch (e) {
    if (wasAborted(e)) throw timedOut() // cut off while the body was coming in
    reply = {} // not JSON: handled below as a bad reply
  }
  const item = reply?.data?.[0]
  if (!res.ok) throw replyError(res.status, reply?.error, key)
  if (reply?.error || item?.error) throw replyError(res.status, reply.error ?? item.error, key)
  if (!item?.b64_json) throw new SeedreamError('BAD_RESPONSE', 'Seedream sent no image', res.status)
  return { png: Buffer.from(item.b64_json, 'base64'), reportedBackground: background }
}
