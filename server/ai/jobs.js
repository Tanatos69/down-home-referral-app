// AI jobs: one generation of a new look for a spot's design (a Remix). The life of a job:
//
//   createJob     checks the request and the limits, holds the price (a paid job) and queues it
//   runJob        queued -> sending -> painting -> finishing -> fitting -> ready | failed
//   recoverStaleJobs  fails the jobs a restart left behind and releases their holds
//
// The money rule: the price is held when the job is created, charged when the design exists, and
// released on every other ending (a refund). A free retry (retry_of set) holds nothing. The
// server is authoritative: the client sends a spot, chips and a key, nothing else.
import { randomUUID } from 'node:crypto'
import { AI_RULES } from '../../shared/ai.config.js'
import { transaction } from '../db/index.js'
import { AI_REF_PREFIX, addAiDesign, designView, isHiddenAiRef, sqlTime } from '../domain/aiDesigns.js'
import { gameDay } from '../domain/clock.js'
import { GameError } from '../domain/errors.js'
import { logEvent } from '../domain/events.js'
import { houseFor } from '../domain/house.js'
import { availablePoints, chargeHold, holdPoints, releaseHold } from '../domain/points.js'
import { getSpot, houseRank } from '../domain/spots.js'
import { getUser, lockUser } from '../domain/user.js'
import { JobError } from './errors.js'
import { aiMode, defaultGenerator } from './generator.js'
import { designStoreFromEnv, diskStore } from './designStore.js'
import { PostprocessError, finalize, fitToBox, hasUsefulAlpha, keyMagenta, rejectIfBad } from './postprocess.js'
import { buildRemixPrompt } from './prompt.js'
import { loadReferences } from './references.js'

// A job that is not over. Everything else (ready, failed) is final.
export const ACTIVE_STATUSES = ['queued', 'sending', 'painting', 'finishing', 'fitting']
const ACTIVE_SQL = ACTIVE_STATUSES.map((status) => `'${status}'`).join(', ')

const MAX_KEY_LENGTH = 200
// The global cap counts jobs of one game day in GAME_TZ. A day is 23 to 25 hours long, so rows from the
// last two days are enough to find every job of today.
const GLOBAL_LOOKBACK_MS = 48 * 60 * 60 * 1000

// `now` is a Date, a function that returns one (a clock that ticks, for tests) or nothing (the real time).
const clockOf = (now) => (typeof now === 'function' ? now : now instanceof Date ? () => now : () => new Date())

const notAllowed = (message) => new GameError(message, 403, 'NOT_ALLOWED')

// Paid jobs across all members per game day. AI_GLOBAL_DAILY_CAP (a whole number above 0) overrides the config,
// so a shared test link can be kept to a few designs a day without touching shared/ai.config.js.
const globalCap = () => {
  const fromEnv = Number(process.env.AI_GLOBAL_DAILY_CAP)
  return Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : AI_RULES.globalDailyCap
}

// How long a job may take. The runner and the stale-job check must agree, or a poll fails a job that is still working.
const jobTimeoutMs = () => (aiMode() === 'live' ? AI_RULES.liveTimeoutMs : AI_RULES.timeoutMs)

// ---------- creating a job ----------

// Throws NOT_ALLOWED unless the member may make AI designs for the spot: not the Estate Court, unlocked,
// and in the member's house or lower.
async function requireSpotOpen(db, user, spot) {
  if (AI_RULES.excludedSpots.includes(spot.id)) throw notAllowed('AI designs are not available for this spot')
  if (!(await db.prepare('select 1 from unlocked_spots where user_id = ? and spot_id = ?').get(user.id, spot.id))) {
    throw notAllowed('That spot is still locked')
  }
  if (houseRank(spot.house) > houseRank(houseFor(user.total_earned))) throw notAllowed('Move into this house to create designs for it')
}

// The chips as a plain object ready to store. buildRemixPrompt checks every value against the lists.
function cleanChips(chips) {
  const chosen = chips ?? {}
  if (typeof chosen !== 'object' || Array.isArray(chosen)) throw new GameError('chips must be an object', 400, 'BAD_CHIP')
  return chosen
}

// What a request for a free retry asks for, from the paid job it repeats: its spot and the design it
// restyled, and its chips unless the request brings new ones (the member may change them before the retry;
// they are checked like any chips). NOT_ALLOWED unless that job is the member's own, paid, ready and has no
// retry yet.
async function planRetry(db, user, retryOf, chips) {
  const original = typeof retryOf === 'string' ? await db.prepare('select * from ai_jobs where id = ? and user_id = ?').get(retryOf, user.id) : undefined
  const retries = original ? (await db.prepare('select count(*) as n from ai_jobs where retry_of = ?').get(original.id)).n : 0
  if (!original || original.retry_of !== null || original.status !== 'ready') {
    throw notAllowed('Only a finished design can be retried, and only once')
  }
  if (retries >= AI_RULES.freeRetriesPerPaidJob) throw notAllowed('This design has already had its free retry')
  const spot = getSpot(original.spot_id)
  await requireSpotOpen(db, user, spot)
  const same = chips === undefined || chips === null
  const chosen = same ? JSON.parse(original.chips) : cleanChips(chips)
  if (!same) buildRemixPrompt(spot.id, chosen) // a bad chip is a 400 before anything is queued
  return { spot, chips: chosen, baseRef: original.base_ref ?? (await currentDesign(db, user.id, spot.id)) }
}

const currentDesign = async (db, userId, spotId) =>
  (await db.prepare('select design_ref from equipped where user_id = ? and spot_id = ?').get(userId, spotId))?.design_ref ?? null

// What a request for a new paid job asks for: the spot, the checked chips and the design on show.
async function planNew(db, user, spotId, chips) {
  const spot = getSpot(spotId)
  await requireSpotOpen(db, user, spot)
  const baseRef = await currentDesign(db, user.id, spot.id)
  if (baseRef === null || (await isHiddenAiRef(db, user.id, baseRef))) throw notAllowed('Pick a design for this spot first')
  const chosen = cleanChips(chips)
  buildRemixPrompt(spot.id, chosen) // a bad chip is a 400 before any points are held
  return { spot, chips: chosen, baseRef }
}

// Paid jobs of the member's game day that were not refunded (the daily limit), and of today's GAME_TZ
// day across all members, with no day offset (the global cap).
async function paidToday(db, userId, day) {
  const row = await db.prepare('select count(*) as n from ai_jobs where user_id = ? and game_day = ? and retry_of is null and refunded = 0').get(userId, day)
  return row.n
}

async function paidTodayEveryone(db, at) {
  const today = gameDay({ day_offset: 0 }, at)
  const since = sqlTime(new Date(at.getTime() - GLOBAL_LOOKBACK_MS))
  const rows = await db.prepare('select created_at from ai_jobs where retry_of is null and refunded = 0 and created_at >= ?').all(since)
  return rows
    .filter((row) => gameDay({ day_offset: 0 }, new Date(`${row.created_at.replace(' ', 'T')}Z`)) === today).length
}

// Creates a job from { spotId, chips } (a new paid job) or { retryOf, chips? } (a free retry of a ready paid
// job; its spot comes from that job and the request's spotId is ignored; its chips too, unless the request
// carries new ones). `idempotencyKey` makes the call safe
// to repeat: the same key from the same member returns the job it made the first time and does nothing else.
// Returns { jobId, status, created }; `created` is false for a repeat, so the caller queues new jobs only.
//
// Errors (GameError, `code`): NO_IDEMPOTENCY_KEY 400, BAD_CHIP 400, NOT_ALLOWED 403 (Estate Court, nothing on
// show, locked spot or house, a retry that is not allowed), JOB_ACTIVE 409 (with `details.jobId`),
// DAILY_LIMIT 429, STUDIO_RESTING 429 (the global cap), INSUFFICIENT_POINTS 409. Nothing is held on an error.
export async function createJob(db, userId, { spotId, chips, retryOf, idempotencyKey } = {}, { now } = {}) {
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '' || idempotencyKey.length > MAX_KEY_LENGTH) {
    throw new GameError('An Idempotency-Key header is required', 400, 'NO_IDEMPOTENCY_KEY')
  }
  const at = clockOf(now)()

  return transaction(db, async () => {
    // One request at a time per member: two clicks at once see each other's job and hold.
    await lockUser(db, userId)
    await recoverStaleJobs(db, at) // a job a restart left behind must not block the member
    const user = await getUser(db, userId)
    const repeat = await db.prepare('select id, status from ai_jobs where user_id = ? and idempotency_key = ?').get(userId, idempotencyKey)
    if (repeat) return { jobId: repeat.id, status: repeat.status, created: false }

    const isRetry = retryOf !== undefined && retryOf !== null
    const plan = isRetry ? await planRetry(db, user, retryOf, chips) : await planNew(db, user, spotId, chips)

    const active = await db.prepare(`select id from ai_jobs where user_id = ? and status in (${ACTIVE_SQL}) limit 1`).get(userId)
    if (active) throw new GameError('A design is already being created', 409, 'JOB_ACTIVE', { jobId: active.id })

    const day = gameDay(user, at)
    const jobId = randomUUID()
    let holdId = null
    if (!isRetry) {
      if ((await paidToday(db, userId, day)) >= AI_RULES.paidJobsPerUserPerDay) {
        throw new GameError(`You can create ${AI_RULES.paidJobsPerUserPerDay} designs a day`, 429, 'DAILY_LIMIT')
      }
      if ((await paidTodayEveryone(db, at)) >= globalCap()) {
        throw new GameError('The studio is resting for today. Please come back tomorrow.', 429, 'STUDIO_RESTING')
      }
      if ((await availablePoints(db, userId)) < AI_RULES.pricePoints) throw new GameError('Not enough points', 409, 'INSUFFICIENT_POINTS')
      holdId = await holdPoints(db, userId, AI_RULES.pricePoints, jobId)
    }

    const stamp = sqlTime(at)
    await db.prepare(
      `insert into ai_jobs (id, user_id, spot_id, idempotency_key, status, chips, retry_of, hold_id, game_day, base_ref, created_at, updated_at)
       values (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(jobId, userId, plan.spot.id, idempotencyKey, JSON.stringify(plan.chips), isRetry ? retryOf : null, holdId, day, plan.baseRef, stamp, stamp)
    if (isRetry) await logEvent(db, userId, 'ai_retry', { jobId, retryOf, spotId: plan.spot.id })
    else await logEvent(db, userId, 'ai_job_start', { jobId, spotId: plan.spot.id, chips: plan.chips, price: AI_RULES.pricePoints })
    return { jobId, status: 'queued', created: true }
  })
}

// ---------- reading a job ----------

// What the client is told about a job (GET /api/ai/jobs/:id), or a 404 if it is not the member's:
//   { jobId, status, spotId, chips, paid, retryOf, refunded, freeRetryAvailable }
//   + error (a code) when it failed, designId, publicId, designRef and design ({ ref, publicId, files })
//   when a design exists.
export async function readJob(db, userId, jobId) {
  const job = await db.prepare('select * from ai_jobs where id = ? and user_id = ?').get(jobId, userId)
  if (!job) throw new GameError('Job not found', 404)
  const paid = job.retry_of === null
  const retries = (await db.prepare('select count(*) as n from ai_jobs where retry_of = ?').get(job.id)).n
  const view = {
    jobId: job.id,
    status: job.status,
    spotId: job.spot_id,
    chips: job.chips ? JSON.parse(job.chips) : {},
    paid,
    retryOf: job.retry_of,
    refunded: job.refunded === 1,
    ...(job.status === 'failed' && job.error && { error: job.error }),
    freeRetryAvailable: paid && job.status === 'ready' && retries < AI_RULES.freeRetriesPerPaidJob,
  }
  const design = job.design_id ? await db.prepare('select * from ai_designs where id = ?').get(job.design_id) : undefined
  if (design) {
    const shown = designView(design)
    Object.assign(view, { designId: design.id, publicId: design.public_id, designRef: shown.ref, design: shown })
  }
  return view
}

// What GET /api/ai/jobs/active tells, in the shape of readJob, or null:
//   1. the member's job that is not over (queued ... fitting), the newest if there are several, else
//   2. their newest ready job, if its design is still waiting for the member's decision: it was not kept
//      (never put on show), has no free retry made from it, and is not hidden. So closing the panel, or the
//      page, does not lose "Keep" or the free retry.
// A job a restart left behind is failed first, so it does not show here.
export async function readActiveJob(db, userId, now = new Date()) {
  await recoverStaleJobs(db, now)
  const running = await db
    .prepare(`select id from ai_jobs where user_id = ? and status in (${ACTIVE_SQL}) order by created_at desc, seq desc limit 1`)
    .get(userId)
  if (running) return readJob(db, userId, running.id)

  const latest = await db
    .prepare("select id, design_id from ai_jobs where user_id = ? and status = 'ready' and design_id is not null order by created_at desc, seq desc limit 1")
    .get(userId)
  if (!latest) return null
  const design = await db.prepare('select ulid, hidden from ai_designs where id = ?').get(latest.design_id)
  const keptRow = await db
    .prepare('select ever_equipped from owned_designs where user_id = ? and design_ref = ?')
    .get(userId, `${AI_REF_PREFIX}${design?.ulid}`)
  const kept = keptRow?.ever_equipped
  const retried = (await db.prepare('select count(*) as n from ai_jobs where retry_of = ?').get(latest.id)).n
  if (!design || design.hidden === 1 || kept === 1 || retried > 0) return null
  return readJob(db, userId, latest.id)
}

// ---------- ending a job ----------

// Ends an active job as failed: releases its hold (if it has one) and records why. `error.code` is stored
// (INTERNAL when there is none). Does nothing, and returns false, for a job that is gone or already over,
// so a late failure can never undo a success or refund twice. Never leaves a hold active.
async function failJob(db, jobId, error, now) {
  return transaction(db, async () => {
    const found = await db.prepare('select user_id from ai_jobs where id = ?').get(jobId)
    if (!found) return false
    await lockUser(db, found.user_id) // then look again: a success or another failure may have settled the job meanwhile
    const job = await db.prepare('select * from ai_jobs where id = ?').get(jobId)
    if (!job || !ACTIVE_STATUSES.includes(job.status)) return false
    const code = typeof error?.code === 'string' && error.code ? error.code : 'INTERNAL'

    const hold = job.hold_id ? await db.prepare('select amount, hold_state from points_ledger where id = ?').get(job.hold_id) : undefined
    const refund = hold?.hold_state === 'active'
    if (refund) await releaseHold(db, job.hold_id)

    await db.prepare("update ai_jobs set status = 'failed', error = ?, refunded = ?, updated_at = ? where id = ?").run(
      code,
      refund ? 1 : 0,
      sqlTime(now),
      jobId,
    )
    await logEvent(db, job.user_id, 'ai_job_fail', {
      jobId,
      spotId: job.spot_id,
      error: code,
      retry: job.retry_of !== null,
      stage: job.status,
      detail: String(error?.message ?? '').slice(0, 400),
    })
    if (refund) await logEvent(db, job.user_id, 'ai_job_refund', { jobId, amount: hold.amount })
    return true
  })
}

// Fails every job that is not over and has not moved for `maxAgeMs` (the job timeout), releasing
// their holds. A job being worked on moves at every step and times itself out, so one that is this old
// belongs to a process that is gone. Runs when the server starts, and before a job is created or read.
// Returns the ids it failed.
export async function recoverStaleJobs(db, now = new Date(), { maxAgeMs = jobTimeoutMs() } = {}) {
  const at = clockOf(now)()
  const cutoff = sqlTime(new Date(at.getTime() - maxAgeMs))
  const stale = (await db.prepare(`select id from ai_jobs where status in (${ACTIVE_SQL}) and updated_at < ? order by created_at, seq`).all(cutoff)).map((row) => row.id)
  const failed = []
  for (const id of stale) {
    if (await failJob(db, id, new JobError('STALE', 'The job did not finish'), at)) failed.push(id)
  }
  return failed
}

// ---------- running a job ----------

// Rejects when `signal` aborts, with its reason; otherwise settles like `promise`.
function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

// One generation: a transparent request first; if the answer has no real transparency, ONE magenta
// request, keyed out. Returns { raw, cutOut }: the answer as it came, and the cut-out made from it.
async function generateCutOut({ generator, request, magentaPrompt, userId, signal, attempts }) {
  const ask = async (prompt, background) => {
    const answer = await generator({ ...request, prompt, background }, { userId, signal })
    signal.throwIfAborted()
    if (!Buffer.isBuffer(answer?.png)) throw new JobError('BAD_RESPONSE', 'The generator sent no picture')
    return answer.png
  }

  const first = await ask(request.prompt, 'transparent')
  if (await hasUsefulAlpha(first)) {
    attempts.push({ background: 'transparent', usefulAlpha: true })
    return { raw: first, cutOut: first }
  }
  attempts.push({ background: 'transparent', usefulAlpha: false })
  const second = await ask(magentaPrompt, 'opaque')
  attempts.push({ background: 'opaque', keyed: 'magenta' })
  return { raw: second, cutOut: await keyMagenta(second) }
}

// The whole pipeline up to the files on disk: references, generation (run again once when the answer is
// blank or opaque), the alpha check BEFORE the fit, fit, finalize. Writes only the job's status; the
// design record, the charge and the success event are runJob's single commit.
async function produce(db, job, { generator, signal, now, paths }) {
  const advance = async (status) => {
    signal.throwIfAborted()
    const { changes } = await db
      .prepare(`update ai_jobs set status = ?, updated_at = ? where id = ? and status in (${ACTIVE_SQL})`)
      .run(status, sqlTime(now()), job.id)
    if (changes === 0) throw new JobError('GONE', 'The job was settled while it ran')
  }

  await advance('sending')
  const chips = JSON.parse(job.chips)
  const prompt = buildRemixPrompt(job.spot_id, chips)
  const magentaPrompt = buildRemixPrompt(job.spot_id, chips, { background: 'magenta' })
  const baseRef = job.base_ref ?? (await currentDesign(db, job.user_id, job.spot_id))
  const { images, box } = await loadReferences(db, { userId: job.user_id, spotId: job.spot_id, baseRef }, paths)
  const request = { prompt, images, size: AI_RULES.size }

  const attempts = []
  let answer
  for (let round = 0; ; round++) {
    await advance('painting')
    answer = await generateCutOut({ generator, request, magentaPrompt, userId: job.user_id, signal, attempts })
    await advance('finishing')
    try {
      await rejectIfBad(answer.cutOut)
      break
    } catch (error) {
      if (!(error instanceof PostprocessError)) throw error
      attempts.at(-1).rejected = error.code
      if (round >= AI_RULES.autoRetries) throw error
    }
  }

  await advance('fitting')
  const layer = await fitToBox(answer.cutOut, box)
  const { sha256, files } = await finalize({ raw: answer.raw, layer }, { store: paths.store })
  const params = {
    chips,
    prompt,
    mode: aiMode(),
    box,
    baseRef,
    jobId: job.id,
    ...(job.retry_of && { retryOf: job.retry_of }),
    attempts,
  }
  return { sha256, files, params }
}

// The success commit, one transaction: the design record, ownership, the charge, the job's status and
// the event all happen or none does. Throws GONE if the job was settled or removed meanwhile.
async function commitSuccess(db, job, made, now) {
  return transaction(db, async () => {
    await lockUser(db, job.user_id)
    const current = await db.prepare('select status, hold_id from ai_jobs where id = ?').get(job.id)
    if (!current || !ACTIVE_STATUSES.includes(current.status)) throw new JobError('GONE', 'The job was settled while it ran')
    const at = now()
    const design = await addAiDesign(db, { userId: job.user_id, spot: getSpot(job.spot_id), ...made, now: at })
    if (current.hold_id) await chargeHold(db, current.hold_id)
    await db.prepare("update ai_jobs set status = 'ready', design_id = ?, updated_at = ? where id = ?").run(design.id, sqlTime(now()), job.id)
    await logEvent(db, job.user_id, 'ai_job_success', {
      jobId: job.id,
      spotId: job.spot_id,
      designRef: design.ref,
      publicId: design.publicId,
      retry: job.retry_of !== null,
    })
  })
}

// Runs a queued job to its end: ready (the design exists, the price is charged) or failed (the hold is
// released and the member is told why). Never throws for a job's own failure, and never leaves a hold active.
//   generator  async (request, { userId, signal }) => { png }  (default: the live client or the mock, by AI_MODE)
//   timeoutMs  the whole job's limit; at that moment the generator's signal aborts and the job fails with TIMEOUT
//   now        a Date or a function returning one, for the timestamps (tests)
//   store      the design store the pictures go to (default: the Blob store in production, else the disk)
//   designsDir a folder for a disk store (tests); store wins when both are given
//   publicDir, placementsFile, manifestFile  where the scene pictures and placements are read (tests)
// Does nothing for a job that is unknown or no longer queued (already failed by recoverStaleJobs, or run).
export async function runJob(
  db,
  jobId,
  { generator = defaultGenerator, timeoutMs = jobTimeoutMs(), now, designsDir, store, publicDir, placementsFile, manifestFile } = {},
) {
  const clock = clockOf(now)
  const job = await db.prepare('select * from ai_jobs where id = ?').get(jobId)
  if (!job || job.status !== 'queued') return

  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(() => controller.abort(new JobError('TIMEOUT', 'The design took too long')), timeoutMs)
  try {
    const designStore = store ?? (designsDir ? diskStore(designsDir) : designStoreFromEnv())
    const paths = { designsDir, store: designStore, publicDir, placementsFile, manifestFile }
    const made = await untilAborted(produce(db, job, { generator, signal, now: clock, paths }), signal)
    signal.throwIfAborted() // past this line the timeout no longer matters: the commit is one transaction, all or nothing
    await commitSuccess(db, job, made, clock)
  } catch (error) {
    await failJob(db, jobId, error, clock())
    if (typeof error?.code !== 'string') console.error(`[ai] job ${jobId} failed unexpectedly:`, error)
  } finally {
    clearTimeout(timer)
  }
}
