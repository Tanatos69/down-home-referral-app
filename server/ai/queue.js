// The in-process job queue: jobs wait here until a worker is free, at most `concurrency` run at once
// and at most `perMinute` start in any `windowMs` (a minute). It lives in memory, so a restart
// forgets it; resume() puts back what the database still shows as unfinished.
import { waitUntil as vercelWaitUntil } from '@vercel/functions'
import { AI_RULES } from '../../shared/ai.config.js'
import { sqlTime } from '../domain/aiDesigns.js'
import { ACTIVE_STATUSES, runJob } from './jobs.js'

const ACTIVE_SQL = ACTIVE_STATUSES.map((status) => `'${status}'`).join(', ')

// createJobQueue(db, options): `run(jobId)` does the work (default: runJob with the remaining options,
// which are runJob's: generator, timeoutMs, designsDir, publicDir, placementsFile, now ...).
// Returns { enqueue(jobId), resume(), idle() }.
export function createJobQueue(
  db,
  { run, concurrency = AI_RULES.queue.concurrency, perMinute = AI_RULES.queue.perMinute, windowMs = 60000, ...runOptions } = {},
) {
  const work = run ?? ((jobId) => runJob(db, jobId, runOptions))
  const waiting = []
  const starts = [] // when the jobs of the current window started
  const idlers = []
  let running = 0
  let wake = null

  function settleIdle() {
    if (running === 0 && waiting.length === 0) idlers.splice(0).forEach((resolve) => resolve())
  }

  function pump() {
    while (waiting.length > 0 && running < concurrency) {
      const now = Date.now()
      while (starts.length > 0 && now - starts[0] >= windowMs) starts.shift()
      if (starts.length >= perMinute) {
        // The window is full: try again when its oldest start has left it.
        wake ??= setTimeout(() => {
          wake = null
          pump()
        }, starts[0] + windowMs - now)
        return
      }
      starts.push(now)
      running++
      const jobId = waiting.shift()
      Promise.resolve()
        .then(() => work(jobId))
        .catch((error) => console.error(`[ai] queue: job ${jobId} threw:`, error))
        .finally(() => {
          running--
          pump()
        })
    }
    settleIdle()
  }

  return {
    enqueue(jobId) {
      waiting.push(jobId)
      pump()
    },

    // Queues every job the database shows as unfinished, oldest first; one that was already running when
    // the server stopped goes back to 'queued' and starts again. Call it once at start, after
    // recoverStaleJobs has failed the ones that are too old. Returns their ids.
    async resume() {
      const rows = await db.prepare(`select id, status from ai_jobs where status in (${ACTIVE_SQL}) order by created_at, seq`).all()
      for (const row of rows) {
        if (row.status !== 'queued') {
          await db.prepare("update ai_jobs set status = 'queued', updated_at = ? where id = ?").run(sqlTime(new Date()), row.id)
        }
        this.enqueue(row.id)
      }
      return rows.map((row) => row.id)
    },

    // Resolves when nothing is running or waiting.
    idle() {
      if (running === 0 && waiting.length === 0) return Promise.resolve()
      return new Promise((resolve) => idlers.push(resolve))
    },
  }
}

// The queue for Vercel: a job runs inside `waitUntil`, which keeps the function alive after it has answered
// the request, up to the function's maxDuration. There is no memory shared between requests, so there is no
// waiting list: the one-job-per-member rule and the daily caps (checked when the job is created) are the limits.
// `waitUntil` is injectable for tests. Returns the same shape as createJobQueue.
export function createWaitUntilQueue(db, runOptions = {}, { waitUntil = vercelWaitUntil } = {}) {
  const running = new Set()
  return {
    enqueue(jobId) {
      const work = runJob(db, jobId, runOptions).catch((error) => console.error(`[ai] job ${jobId} threw:`, error))
      running.add(work)
      work.finally(() => running.delete(work))
      waitUntil(work)
    },
    // Nothing is remembered between instances; stale jobs are failed (and refunded) by recoverStaleJobs.
    async resume() {
      return []
    },
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running])
    },
  }
}
