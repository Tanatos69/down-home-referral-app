import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { aiMode, getMockMode, setMockMode } from '../ai/generator.js'
import { createJob, readJob, recoverStaleJobs } from '../ai/jobs.js'
import { readMe } from '../domain/me.js'

// AI designs, for the one mock member. Every answer carries `me` (the member after the change, the
// shape of GET /api/me), so the client sees the held points at once and the charge or refund later.
//   POST /api/ai/jobs { spotId, chips, retryOf? } + header Idempotency-Key -> { jobId, status, me }
//        The same key again returns the same job and holds nothing more. `retryOf` is the id of a ready
//        paid job: a free retry of its chips (spotId and chips are then ignored).
//   GET  /api/ai/jobs/:id -> { jobId, status, spotId, paid, retryOf, refunded, freeRetryAvailable, me }
//        + error (a code) when failed, + designId, publicId, designRef, design { ref, publicId, files }
//        when a design exists. status: queued, sending, painting, finishing, fitting, ready, failed.
//   POST /api/ai/mock-mode { mode: 'success' | 'fail' | 'timeout' } -> { mode }  (dev only: 404 in
//        production or when AI_MODE is live)
// Errors are { error, code }: NO_IDEMPOTENCY_KEY 400, BAD_CHIP 400, NOT_ALLOWED 403, JOB_ACTIVE 409 (plus
// `jobId` of the running job), INSUFFICIENT_POINTS 409, DAILY_LIMIT 429, STUDIO_RESTING 429; 404 for a
// spot or job that does not exist.
export function aiRouter(db, { queue }) {
  const router = Router()
  const userId = SEED_USER.id

  router.post('/ai/jobs', (req, res) => {
    const { spotId, chips, retryOf } = req.body ?? {}
    const { jobId, status, created } = createJob(db, userId, { spotId, chips, retryOf, idempotencyKey: req.get('Idempotency-Key') })
    if (created) queue.enqueue(jobId)
    res.json({ jobId, status, me: readMe(db, userId) })
  })

  router.get('/ai/jobs/:id', (req, res) => {
    recoverStaleJobs(db) // a job a restart left behind shows as failed (and refunded) once it is 90 s old
    res.json({ ...readJob(db, userId, req.params.id), me: readMe(db, userId) })
  })

  router.use('/ai/mock-mode', (req, res, next) => {
    if (process.env.NODE_ENV === 'production' || aiMode() === 'live') return res.status(404).json({ error: 'Not found' })
    next()
  })

  router.post('/ai/mock-mode', (req, res) => {
    setMockMode(req.body?.mode)
    res.json({ mode: getMockMode() })
  })

  return router
}
