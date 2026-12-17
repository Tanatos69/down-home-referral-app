// Tests for the AI building blocks (server/ai/{seedream,mock,prompt}.js and shared/ai.config.js).
// No test makes a real network call: every request goes through a stub `fetchImpl`, and every
// call passes its own `apiKey` (or `keyFile`) so the real key file is never read.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import * as gameConfig from '../../shared/game.config.js'
import { AI_CREATE_LABEL, AI_RULES, CHIPS, SPOT_AI } from '../../shared/ai.config.js'
import { mockGenerate } from '../ai/mock.js'
import { buildRemixPrompt } from '../ai/prompt.js'
import { SeedreamError, generateImage, resolveApiKey, safetyIdentifier } from '../ai/seedream.js'

const KEY = 'ark-secret-key-0123456789'
const PNG_PREFIX = 'data:image/png;base64,'

async function makePng(width, height, rgba) {
  return sharp({ create: { width, height, channels: 4, background: rgba } }).png().toBuffer()
}

// A stub fetch that records the call and answers with `reply` (a status and a JSON body).
function stubFetch(reply) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : undefined })
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    }
  }
  return { fetchImpl, calls }
}

async function okReply() {
  const png = await makePng(8, 8, { r: 10, g: 120, b: 30, alpha: 0.5 })
  return { png, reply: { status: 200, body: { data: [{ b64_json: png.toString('base64') }] } } }
}

// Sets environment variables for one test, then puts them back.
function withEnv(t, vars) {
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

// The error generateImage throws for a reply (the test fails when nothing is thrown).
async function failure(reply, options = {}) {
  const { fetchImpl } = stubFetch(reply)
  const error = await generateImage(
    { prompt: 'p', images: [], background: 'transparent', size: '1536x1024' },
    { fetchImpl, apiKey: KEY, userId: 1, ...options },
  ).then(
    () => assert.fail('expected generateImage to throw'),
    (e) => e,
  )
  assert.ok(!JSON.stringify(error.message).includes(KEY), 'the key must not be in the error message')
  return error
}

// ---------- generateImage: the request ----------

test('generateImage sends the exact request body, headers and URL', async (t) => {
  withEnv(t, { ARK_ENDPOINT: undefined, ARK_MODEL: undefined, AI_WATERMARK: undefined })
  const { png, reply } = await okReply()
  const { fetchImpl, calls } = stubFetch(reply)
  const ref1 = await makePng(4, 4, { r: 255, g: 0, b: 0, alpha: 1 })
  const ref2 = await makePng(4, 4, { r: 0, g: 0, b: 255, alpha: 1 })

  const result = await generateImage(
    { prompt: 'a pretty prompt', images: [ref1, ref2], background: 'transparent', size: '1536x1024' },
    { fetchImpl, apiKey: KEY, userId: 7 },
  )

  assert.equal(calls.length, 1)
  const { url, init, body } = calls[0]
  assert.equal(url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`)
  assert.equal(init.headers['Content-Type'], 'application/json')

  assert.deepEqual(Object.keys(body).sort(), [
    'background',
    'image',
    'model',
    'output_format',
    'prompt',
    'response_format',
    'safety_identifier',
    'size',
    'stream',
    'watermark',
  ])
  assert.equal(body.model, 'doubao-seedream-5-5-261028')
  assert.equal(body.prompt, 'a pretty prompt')
  assert.equal(body.size, '1536x1024')
  assert.equal(body.output_format, 'png')
  assert.equal(body.response_format, 'b64_json')
  assert.equal(body.background, 'transparent')
  assert.equal(body.stream, false)
  assert.equal(body.watermark, true)
  assert.deepEqual(body.image, [PNG_PREFIX + ref1.toString('base64'), PNG_PREFIX + ref2.toString('base64')])
  for (const image of body.image) assert.ok(image.startsWith('data:image/png;base64,'))

  assert.ok(Buffer.isBuffer(result.png))
  assert.deepEqual(result.png, png)
  assert.equal(result.reportedBackground, 'transparent')
})

test('safety_identifier is the sha256 hex of the user id (salted), never the id itself', async () => {
  const { reply } = await okReply()
  const { fetchImpl, calls } = stubFetch(reply)
  await generateImage(
    { prompt: 'p', images: [], background: 'transparent', size: '1536x1024' },
    { fetchImpl, apiKey: KEY, userId: 42 },
  )
  const id = calls[0].body.safety_identifier
  assert.match(id, /^[0-9a-f]{64}$/)
  assert.equal(id, safetyIdentifier(42))
  assert.equal(id, createHash('sha256').update(`${AI_RULES.safetyIdSalt}:42`).digest('hex'))
  assert.notEqual(safetyIdentifier(42), safetyIdentifier(43))
})

test('an opaque request leaves the background field out, and a call without references leaves out image', async () => {
  const { reply } = await okReply()
  const { fetchImpl, calls } = stubFetch(reply)
  const result = await generateImage(
    { prompt: 'p', images: [], background: 'opaque', size: '1536x1024' },
    { fetchImpl, apiKey: KEY, userId: 1 },
  )
  assert.equal('background' in calls[0].body, false)
  assert.equal('image' in calls[0].body, false)
  assert.equal(result.reportedBackground, 'opaque')
  assert.match(calls[0].body.safety_identifier, /^[0-9a-f]{64}$/)
})

test('size defaults to the configured size', async () => {
  const { reply } = await okReply()
  const { fetchImpl, calls } = stubFetch(reply)
  await generateImage({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl, apiKey: KEY, userId: 1 })
  assert.equal(calls[0].body.size, AI_RULES.size)
  assert.equal(AI_RULES.size, '1536x1024')
})

test('more reference images than Seedream accepts is refused before any call', async () => {
  const { fetchImpl, calls } = stubFetch({ status: 200, body: {} })
  const images = Array.from({ length: AI_RULES.maxReferenceImages + 1 }, () => Buffer.from('x'))
  await assert.rejects(
    generateImage({ prompt: 'p', images, background: 'transparent' }, { fetchImpl, apiKey: KEY, userId: 1 }),
    (e) => e.code === 'TOO_MANY_IMAGES',
  )
  assert.equal(calls.length, 0)
})

test('model, endpoint and watermark are read from the environment on every call', async (t) => {
  const { reply } = await okReply()
  const { fetchImpl, calls } = stubFetch(reply)
  const call = () =>
    generateImage({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl, apiKey: KEY, userId: 1 })

  withEnv(t, { ARK_ENDPOINT: 'https://example.test/v3/images', ARK_MODEL: 'some-other-model', AI_WATERMARK: 'false' })
  await call()
  assert.equal(calls[0].url, 'https://example.test/v3/images')
  assert.equal(calls[0].body.model, 'some-other-model')
  assert.equal(calls[0].body.watermark, false)

  process.env.AI_WATERMARK = 'true'
  delete process.env.ARK_ENDPOINT
  delete process.env.ARK_MODEL
  await call()
  assert.equal(calls[1].url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(calls[1].body.model, 'doubao-seedream-5-5-261028')
  assert.equal(calls[1].body.watermark, true)

  delete process.env.AI_WATERMARK
  await call()
  assert.equal(calls[2].body.watermark, AI_RULES.watermarkDefault)
  assert.equal(AI_RULES.watermarkDefault, true)
})

// ---------- generateImage: the key ----------

test('the key comes from options.apiKey, then ARK_API_KEY, then ~/.ark-api-key (one line)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dh-key-'))
  const keyFile = join(dir, '.ark-api-key')
  writeFileSync(keyFile, 'file-key-123\n')

  withEnv(t, { ARK_API_KEY: ' env-key-456 ' })
  assert.equal(await resolveApiKey({ keyFile }), 'env-key-456')
  assert.equal(await resolveApiKey({ apiKey: 'given-key', keyFile }), 'given-key')

  delete process.env.ARK_API_KEY
  assert.equal(await resolveApiKey({ keyFile }), 'file-key-123')

  assert.equal(await resolveApiKey({ keyFile: join(dir, 'missing') }), null)
})

test('no key anywhere stops the call before the network, without a key in the message', async (t) => {
  withEnv(t, { ARK_API_KEY: undefined })
  const dir = mkdtempSync(join(tmpdir(), 'dh-key-'))
  const { fetchImpl, calls } = stubFetch({ status: 200, body: {} })
  await assert.rejects(
    generateImage(
      { prompt: 'p', images: [], background: 'transparent' },
      { fetchImpl, userId: 1, keyFile: join(dir, 'missing') },
    ),
    (e) => e.code === 'NO_API_KEY',
  )
  assert.equal(calls.length, 0)
})

test('a real call without a user id throws NO_USER before any network call', async () => {
  const { fetchImpl, calls } = stubFetch({ status: 200, body: {} })
  for (const userId of [undefined, null]) {
    await assert.rejects(
      generateImage({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl, apiKey: KEY, userId }),
      (e) => e instanceof SeedreamError && e.code === 'NO_USER',
    )
  }
  await assert.rejects(
    generateImage({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl, apiKey: KEY }),
    (e) => e.code === 'NO_USER',
  )
  assert.equal(calls.length, 0)
  assert.throws(() => safetyIdentifier(undefined), (e) => e.code === 'NO_USER')
})

// ---------- generateImage: failures ----------

test('a 400 with a content-filter code maps to FILTERED', async () => {
  for (const code of [
    'OutputImageSensitiveContentDetected',
    'InputTextSensitiveContentDetected',
    'InputImageSensitiveContentDetected',
    'content_filter',
  ]) {
    const error = await failure({ status: 400, body: { error: { code, message: `blocked: ${code}` } } })
    assert.equal(error.code, 'FILTERED', code)
  }
})

test('a filter error that comes back inside a 200 reply is FILTERED too', async () => {
  const error = await failure({
    status: 200,
    body: { data: [{ error: { code: 'OutputImageSensitiveContentDetected', message: 'no' } }] },
  })
  assert.equal(error.code, 'FILTERED')
})

test('429 maps to RATE_LIMIT; other statuses map to HTTP_<n>', async () => {
  const limited = await failure({ status: 429, body: { error: { code: 'RateLimitExceeded', message: 'slow down' } } })
  assert.equal(limited.code, 'RATE_LIMIT')

  const bad = await failure({ status: 400, body: { error: { code: 'InvalidParameter', message: 'bad size' } } })
  assert.equal(bad.code, 'HTTP_400')

  const down = await failure({ status: 503, body: { error: { code: 'ServerOverloaded', message: 'busy' } } })
  assert.equal(down.code, 'HTTP_503')

  const noBody = await failure({ status: 500, body: undefined })
  assert.equal(noBody.code, 'HTTP_500')
})

test('the key never appears in an error, even when the server or fetch echoes it', async () => {
  const echoed = await failure({
    status: 401,
    body: { error: { code: 'AuthenticationError', message: `The key ${KEY} is wrong` } },
  })
  assert.equal(echoed.code, 'HTTP_401')
  assert.ok(!echoed.message.includes(KEY))
  assert.ok(!String(echoed.stack).includes(KEY))

  const fetchImpl = async () => {
    throw new TypeError(`fetch failed (Authorization: Bearer ${KEY})`)
  }
  const error = await generateImage(
    { prompt: 'p', images: [], background: 'transparent' },
    { fetchImpl, apiKey: KEY, userId: 1 },
  ).then(
    () => assert.fail('expected a throw'),
    (e) => e,
  )
  assert.equal(error.code, 'NETWORK')
  assert.ok(!error.message.includes(KEY))
})

test('an aborted or timed-out request maps to TIMEOUT', async () => {
  const fetchImpl = async () => {
    throw new DOMException('The operation was aborted', 'AbortError')
  }
  await assert.rejects(
    generateImage({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl, apiKey: KEY, userId: 1 }),
    (e) => e.code === 'TIMEOUT',
  )

  // A fetch that never answers is cut off by timeoutMs (the stub honours the abort signal).
  const hanging = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    })
  await assert.rejects(
    generateImage(
      { prompt: 'p', images: [], background: 'transparent' },
      { fetchImpl: hanging, apiKey: KEY, userId: 1, timeoutMs: 20 },
    ),
    (e) => e.code === 'TIMEOUT',
  )
})

test('an abort or timeout while the reply body is being read is TIMEOUT, not BAD_RESPONSE', async () => {
  // The headers arrive, then the body never does; the stub honours the abort signal like fetch does.
  const slowBody = async (url, init) => ({
    ok: true,
    status: 200,
    json: () =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason))
      }),
  })
  await assert.rejects(
    generateImage(
      { prompt: 'p', images: [], background: 'transparent' },
      { fetchImpl: slowBody, apiKey: KEY, userId: 1, timeoutMs: 20 },
    ),
    (e) => e.code === 'TIMEOUT',
  )

  const controller = new AbortController()
  const pending = generateImage(
    { prompt: 'p', images: [], background: 'transparent' },
    { fetchImpl: slowBody, apiKey: KEY, userId: 1, signal: controller.signal, timeoutMs: 0 },
  )
  setTimeout(() => controller.abort(new Error('cancelled by the job runner')), 10)
  await assert.rejects(pending, (e) => e.code === 'TIMEOUT')

  // A body that is not JSON at all is still a bad reply.
  const notJson = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token') } })
  await assert.rejects(
    generateImage({ prompt: 'p', images: [], background: 'transparent' }, { fetchImpl: notJson, apiKey: KEY, userId: 1 }),
    (e) => e.code === 'BAD_RESPONSE',
  )
})

test('the caller signal aborts generateImage, with any abort reason', async () => {
  let seen
  const hanging = (url, init) =>
    new Promise((resolve, reject) => {
      seen = init.signal
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    })
  const controller = new AbortController()
  const pending = generateImage(
    { prompt: 'p', images: [], background: 'transparent' },
    { fetchImpl: hanging, apiKey: KEY, userId: 1, signal: controller.signal, timeoutMs: 0 },
  )
  setTimeout(() => controller.abort(new Error('the job timed out')), 10)
  await assert.rejects(pending, (e) => e instanceof SeedreamError && e.code === 'TIMEOUT')
  assert.equal(seen.aborted, true)

  // Already aborted before the call: no request is worth sending.
  const done = new AbortController()
  done.abort(new Error('too late'))
  await assert.rejects(
    generateImage(
      { prompt: 'p', images: [], background: 'transparent' },
      { fetchImpl: hanging, apiKey: KEY, userId: 1, signal: done.signal },
    ),
    (e) => e.code === 'TIMEOUT',
  )
})

test('a reply with no image is a BAD_RESPONSE', async () => {
  const error = await failure({ status: 200, body: { data: [{}] } })
  assert.equal(error.code, 'BAD_RESPONSE')
})

// ---------- buildRemixPrompt ----------

test('buildRemixPrompt fills the template (the Cottage flower beds example)', () => {
  const prompt = buildRemixPrompt('cottage-flowers', {
    colour: 'cool',
    season: 'winter',
    style: 'romantic',
    extra: 'roses',
  })
  assert.ok(prompt.includes('soft blues, lavender and silver-green'))
  assert.ok(prompt.includes('Transparent background'))
  assert.ok(prompt.startsWith('Hand-drawn storybook illustration, soft watercolor washes'))
  assert.ok(
    prompt.includes(
      'Restyle the pair of flower beds from the first reference image.\n' +
        'Change: soft blues, lavender and silver-green, a light dusting of snow and frost, romantic and soft, with roses.\n' +
        'Keep its shape, footprint and placement the same.\n' +
        'Draw only the pair of flower beds.',
    ),
  )
  assert.ok(prompt.includes('no text, no people, no animals, no frame.'))
  assert.ok(!prompt.includes('{'), 'no unfilled placeholder is left')
})

test('buildRemixPrompt takes any subset of the chips but at least one', () => {
  const prompt = buildRemixPrompt('cottage-path', { season: 'autumn' })
  assert.ok(prompt.includes('Change: autumn colours with a few fallen leaves.'))
  assert.ok(prompt.includes('Restyle the garden path'))
  assert.ok(buildRemixPrompt('cottage-path', { colour: 'warm', extra: null }).includes('Change: warm peach, coral and golden tones.'))
  assert.throws(() => buildRemixPrompt('cottage-path', {}), (e) => e.code === 'BAD_CHIP')
  assert.throws(() => buildRemixPrompt('cottage-path'), (e) => e.code === 'BAD_CHIP')
})

test('buildRemixPrompt rejects chip values that are not on the list', () => {
  const bad = (chips, spot = 'cottage-flowers') => () => buildRemixPrompt(spot, chips)
  const isBadChip = (e) => e.code === 'BAD_CHIP' && e.status === 400
  assert.throws(bad({ colour: 'neon' }), isBadChip)
  assert.throws(bad({ colour: 'cool', season: 'monsoon' }), isBadChip)
  assert.throws(bad({ style: 'brutalist' }), isBadChip)
  assert.throws(bad({ colour: 'cool', extra: 'cacti' }), isBadChip)
  assert.throws(bad({ colour: 'cool', mood: 'happy' }), isBadChip) // a chip group that does not exist
  assert.throws(bad({ colour: 'Cool' }), isBadChip) // ids are exact, lowercase
  assert.throws(bad({ colour: 'constructor' }), isBadChip) // not a lookup into Object.prototype
  assert.throws(bad({ colour: 'cool', extra: 'roses' }, 'cottage-path'), isBadChip) // a flower on a path
  assert.throws(bad({ colour: 'cool', extra: 'anything' }, 'estate-lawn'), isBadChip) // no extras on that spot
  assert.throws(bad({ colour: 'cool' }, 'no-such-spot'), (e) => e.code === 'BAD_SPOT')
})

test('buildRemixPrompt can ask for a flat #FF00FF background instead of a transparent one (the backup attempt)', () => {
  const chips = { colour: 'cool', extra: 'roses' }
  const normal = buildRemixPrompt('cottage-flowers', chips)
  const magenta = buildRemixPrompt('cottage-flowers', chips, { background: 'magenta' })
  assert.notEqual(magenta, normal)
  assert.ok(magenta.includes('#FF00FF'))
  assert.ok(!magenta.includes('Transparent background'))
  assert.ok(!normal.includes('#FF00FF'))
  // Everything else is the same text: the anchors, the chips and the object.
  assert.ok(magenta.startsWith('Hand-drawn storybook illustration'))
  assert.ok(magenta.includes('soft blues, lavender and silver-green'))
  assert.ok(magenta.includes('Restyle the pair of flower beds from the first reference image.'))
  assert.ok(magenta.includes('Draw only the pair of flower beds.'))
  assert.ok(!magenta.includes('{'), 'no unfilled placeholder is left')
  assert.throws(() => buildRemixPrompt('cottage-flowers', chips, { background: 'purple' }), (e) => e.status === 400)
})

test('Estate Court is excluded from AI', () => {
  assert.throws(
    () => buildRemixPrompt('estate-court', { colour: 'cool' }),
    (e) => e.code === 'AI_NOT_AVAILABLE' && e.status === 400,
  )
})

test('every spot except Estate Court has an AI row, and every chip builds a prompt', () => {
  const ids = gameConfig.SPOTS.map((s) => s.id)
  assert.deepEqual(
    ids.filter((id) => !SPOT_AI[id]),
    ['estate-court'],
  )
  assert.deepEqual(Object.keys(SPOT_AI).filter((id) => !ids.includes(id)), [])
  assert.deepEqual(AI_RULES.excludedSpots, ['estate-court'])

  for (const id of Object.keys(SPOT_AI)) {
    for (const group of Object.keys(CHIPS)) {
      for (const chip of CHIPS[group]) {
        const prompt = buildRemixPrompt(id, { [group]: chip.id })
        assert.ok(prompt.includes(chip.phrase.replace(/^, /, '')), `${id} ${group} ${chip.id}`)
        assert.ok(prompt.includes(`Restyle the ${SPOT_AI[id].objectName}`))
      }
    }
    for (const extra of SPOT_AI[id].extras?.options ?? []) {
      const prompt = buildRemixPrompt(id, { colour: 'warm', extra: extra.id })
      assert.ok(prompt.includes(extra.phrase), `${id} extra ${extra.id}`)
    }
  }
})

test('the chip lists are the ones in the design (ids and phrases)', () => {
  assert.deepEqual(CHIPS.colour.map((c) => c.id), ['warm', 'cool', 'pastel', 'white'])
  assert.deepEqual(CHIPS.season.map((c) => c.id), ['spring', 'summer', 'autumn', 'winter'])
  assert.deepEqual(CHIPS.style.map((c) => c.id), ['rustic', 'romantic', 'grand'])
  assert.deepEqual(SPOT_AI['cottage-flowers'].extras.options.map((o) => o.id), [
    'lavender',
    'roses',
    'daisies',
    'tulips',
    'wildflowers',
  ])
  assert.equal(SPOT_AI['cottage-flowers'].extras.options.find((o) => o.id === 'roses').phrase, ', with roses')
  assert.equal(SPOT_AI['cottage-path'].objectName, 'garden path')
  assert.equal(SPOT_AI['farmhouse-seating'].objectName, 'outdoor seating set')
  assert.equal(SPOT_AI['estate-lake'].objectName, 'lakeside pavilion with boat')
})

// ---------- the shared AI rules and the Create label ----------

test('the AI rules are the agreed numbers, and the Create label follows the price', () => {
  assert.equal(AI_RULES.pricePoints, 100)
  assert.equal(AI_RULES.paidJobsPerUserPerDay, 3)
  assert.equal(AI_RULES.globalDailyCap, 200)
  assert.equal(AI_RULES.timeoutMs, 90000)
  assert.equal(AI_RULES.freeRetriesPerPaidJob, 1)
  assert.equal(AI_RULES.autoRetries, 1)
  assert.deepEqual(AI_RULES.queue, { concurrency: 2, perMinute: 50 })
  assert.equal(AI_CREATE_LABEL, '✨ Create a new one · 100 pts')
  assert.equal('AI_CREATE_LABEL' in gameConfig, false, 'the label moved to ai.config.js')
})

// ---------- mockGenerate ----------

test('mockGenerate recolours the first reference and keeps its size and transparency', async () => {
  const red = await sharp({
    create: { width: 40, height: 24, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 1 } },
  })
    .composite([
      // A hole in the middle: an opaque square that dest-out cuts away.
      {
        input: await makePng(10, 10, { r: 0, g: 0, b: 0, alpha: 1 }),
        left: 15,
        top: 7,
        blend: 'dest-out',
      },
    ])
    .png()
    .toBuffer()
  const other = await makePng(4, 4, { r: 0, g: 0, b: 0, alpha: 1 })

  const result = await mockGenerate({ images: [red, other] }, { mode: 'success', delayMs: 0 })

  assert.ok(Buffer.isBuffer(result.png))
  assert.equal(result.reportedBackground, 'transparent')
  const before = await sharp(red).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const after = await sharp(result.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.equal(after.info.width, 40)
  assert.equal(after.info.height, 24)
  assert.notDeepEqual(after.data, before.data, 'the colours changed')
  const at = (img, x, y) => Array.from(img.data.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4))
  assert.equal(at(after, 20, 12)[3], 0, 'the hole is still transparent')
  assert.equal(at(after, 2, 2)[3], 255, 'the rest is still opaque')
  const [r0, g0, b0] = at(before, 2, 2)
  const [r1, g1, b1] = at(after, 2, 2)
  assert.notDeepEqual([r1, g1, b1], [r0, g0, b0])
})

test('mockGenerate can answer an opaque request with an opaque picture, and works without references', async () => {
  const ref = await makePng(8, 8, { r: 10, g: 120, b: 30, alpha: 0.4 })
  const opaque = await mockGenerate({ images: [ref], background: 'opaque' }, { delayMs: 0 })
  assert.equal(opaque.reportedBackground, 'opaque')
  const { channels } = await sharp(opaque.png).metadata()
  assert.equal(channels, 3, 'no alpha channel left')

  const blank = await mockGenerate({ images: [] }, { delayMs: 0 })
  assert.ok((await sharp(blank.png).metadata()).width > 0)
})

test('mockGenerate in fail mode throws a SeedreamError HTTP_500 (status 500), after the delay', async () => {
  const started = Date.now()
  await assert.rejects(mockGenerate({ images: [] }, { mode: 'fail', delayMs: 30 }), (e) => {
    assert.ok(e instanceof SeedreamError)
    assert.equal(e.code, 'HTTP_500')
    assert.equal(e.status, 500)
    assert.match(e.message, /mock/i)
    return true
  })
  assert.ok(Date.now() - started >= 25)
})

test('mockGenerate refuses a mode it does not know', async () => {
  await assert.rejects(mockGenerate({ images: [] }, { mode: 'sucess', delayMs: 0 }), (e) => e instanceof RangeError && /sucess/.test(e.message))
  await assert.rejects(mockGenerate({ images: [] }, { mode: '', delayMs: 0 }), RangeError)
})

test('mockGenerate in timeout mode never settles (the job runner enforces the timeout)', async () => {
  let settled = false
  mockGenerate({ images: [] }, { mode: 'timeout', delayMs: 0 }).then(
    () => (settled = true),
    () => (settled = true),
  )
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(settled, false)
})

test('mockGenerate delay is small by default and configurable', async () => {
  assert.ok(AI_RULES.mockDelayMs <= 200)
  const ref = await makePng(4, 4, { r: 1, g: 2, b: 3, alpha: 1 })
  const started = Date.now()
  await mockGenerate({ images: [ref] }, { delayMs: 60 })
  assert.ok(Date.now() - started >= 55)
})
