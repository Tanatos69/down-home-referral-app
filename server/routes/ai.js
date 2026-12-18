import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { aiMode, getMockMode, setMockMode } from '../ai/generator.js'
import { createJob, readActiveJob, readJob, recoverStaleJobs } from '../ai/jobs.js'
import { readMe } from '../domain/me.js'

// AI designs, for the one mock member. Every answer carries `me` (the member after the change, the
// shape of GET /api/me), so the client sees the held points at once and the charge or refund later.
//   POST /api/ai/jobs { spotId, chips, retryOf? } + header Idempotency-Key -> { jobId, status, me }
//        The same key again returns the same job and holds nothing more. `retryOf` is the id of a ready
//        paid job: a free retry (its spot is used, the request's spotId is ignored; its chips too, unless
//        the request carries `chips`: the member may change them before the retry).
//   GET  /api/ai/jobs/active -> { job } (the shape of the next route, `me` included), or { job: null }.
//        The member's job that is not over; else their newest ready job if its design has not been kept,
//        retried or hidden yet (so Keep and the free retry survive a closed panel and a reload).
//   GET  /api/ai/jobs/:id -> { jobId, status, spotId, chips, paid, retryOf, refunded, freeRetryAvailable, me }
//        + error (a code) when failed, + designId, publicId, designRef, design { ref, publicId, files }
//        when a design exists. status: queued, sending, painting, finishing, fitting, ready, failed.
//   POST /api/ai/mock-mode { mode: 'success' | 'fail' | 'timeout' } -> { mode }  (dev only: 404 in
//        production or when AI_MODE is live); GET /api/ai/mock-mode -> { mode } (the same 404), so the
//        demo panel can tell whether it is offered, and what is set
// Errors are { error, code }: NO_IDEMPOTENCY_KEY 400, BAD_CHIP 400, NOT_ALLOWED 403, JOB_ACTIVE 409 (plus
// `jobId` of the running job), INSUFFICIENT_POINTS 409, DAILY_LIMIT 429, STUDIO_RESTING 429; 404 for a
// spot or job that does not exist.
export function aiRouter(db, { queue }) {
  const router = Router()
  const userId = SEED_USER.id

  router.post('/ai/jobs', async (req, res) => {
    const { spotId, chips, retryOf } = req.body ?? {}
    const { jobId, status, created } = await createJob(db, userId, { spotId, chips, retryOf, idempotencyKey: req.get('Idempotency-Key') })
    if (created) queue.enqueue(jobId)
    res.json({ jobId, status, me: await readMe(db, userId) })
  })

  // Before '/ai/jobs/:id', or "active" would be read as a job id.
  router.get('/ai/jobs/active', async (req, res) => {
    const job = await readActiveJob(db, userId)
    res.json({ job: job && { ...job, me: await readMe(db, userId) } })
  })

  router.get('/ai/jobs/:id', async (req, res) => {
    await recoverStaleJobs(db) // a job whose process is gone (a restart, a function that was stopped) shows as failed, and refunded, once it is older than the job timeout
    res.json({ ...(await readJob(db, userId, req.params.id)), me: await readMe(db, userId) })
  })

  router.use('/ai/mock-mode', (req, res, next) => {
    if (process.env.NODE_ENV === 'production' || aiMode() === 'live') return res.status(404).json({ error: 'Not found' })
    next()
  })

  router.get('/ai/mock-mode', (req, res) => {
    res.json({ mode: getMockMode() })
  })

  router.post('/ai/mock-mode', (req, res) => {
    setMockMode(req.body?.mode)
    res.json({ mode: getMockMode() })
  })

  return router
}
