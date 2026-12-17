import { useCallback, useEffect, useRef, useState } from 'react'
import { AI_UI } from '../../shared/ai.config.js'
import { api } from '../api'
import { aiErrorText, isRunning } from './aiText'

// The member's AI job, held by the game (ExteriorGame) so it outlives the panel: the member can close
// the panel while the design is painted, and the placeholder on the yard, the gallery's "Blooming…" card
// and the result all stay.
//
//   const ai = useAiJob({ onSettled })
//   ai.job         the latest server view of the job ({ jobId, status, spotId, chips, paid, freeRetryAvailable,
//                  design?, error?, ... }), or null. Stays after the job is over until dismissed.
//   ai.running     the job is queued, sending, painting, finishing or fitting
//   ai.creating    a create request is under way;  ai.creatingFree   and it is a free retry
//   ai.createError a sentence for the last refused request, or null
//   ai.create(spotId, chips)   start a paid job;  ai.retry(job, chips?)   start the free retry of a ready paid job
//   ai.dismiss()   forget the job (it was kept, or failed);  ai.clearError()   forget the last refusal
//   ai.snooze()    "Not now" for a ready design nobody has kept: forget it, also after a reload (this browser session)
//
// After a reload the server may still hand back a ready design that was neither kept nor retried (GET
// /api/ai/jobs/active), so Keep and the free retry are not lost by closing a panel or the page; "Not now"
// (snooze) is remembered for the browser session so that design is not offered again.
//
// The job is asked for every AI_UI.pollMs while it runs, once at the start. Asking stops when the job is over
// and when the game goes away, and waits while the page is hidden (it asks again at once when it is shown).
// `onSettled(view)` is called once when a job the hook was watching ends (ready or failed).
//
// Every create request carries a fresh Idempotency-Key, so a double tap or a flaky network never holds
// the points twice. A job already running (JOB_ACTIVE) is picked up instead of started.

// crypto.randomUUID() exists only on secure pages (https or localhost); a phone on the local network
// has plain http, so fall back to random bytes.
function newKey() {
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The ready designs the member said "Not now" to, in this browser session.
const SNOOZED_KEY = 'dh-ai-snoozed'
function snoozedJobs() {
  try {
    return JSON.parse(sessionStorage.getItem(SNOOZED_KEY) ?? '[]')
  } catch {
    return []
  }
}
function snoozeJob(jobId) {
  try {
    sessionStorage.setItem(SNOOZED_KEY, JSON.stringify([...snoozedJobs(), jobId]))
  } catch {
    // no storage: it is offered again after a reload, which is harmless
  }
}

export function useAiJob({ onSettled } = {}) {
  const [job, setJob] = useState(null)
  const jobRef = useRef(null)
  useEffect(() => {
    jobRef.current = job
  })
  const [creating, setCreating] = useState(false)
  const [creatingFree, setCreatingFree] = useState(false)
  const [createError, setCreateError] = useState(null)
  const creatingRef = useRef(false)
  const settledRef = useRef(onSettled)
  useEffect(() => {
    settledRef.current = onSettled
  })

  // After a reload: pick up the job that was running, or the ready design still waiting for its Keep.
  useEffect(() => {
    let cancelled = false
    api.get('/api/ai/jobs/active').then(
      (answer) => {
        const found = answer?.job
        if (cancelled || !found) return
        if (!isRunning(found) && snoozedJobs().includes(found.jobId)) return
        setJob((current) => current ?? found)
      },
      () => {}, // no answer: nothing to restore
    )
    return () => {
      cancelled = true
    }
  }, [])

  // Asking after the running job.
  const jobId = job?.jobId ?? null
  const running = isRunning(job)
  useEffect(() => {
    if (!jobId || !running) return undefined
    let stopped = false
    let asking = false
    let timer = null

    async function ask() {
      clearTimeout(timer)
      timer = null
      if (stopped || asking || document.hidden) return
      asking = true
      try {
        const view = await api.get(`/api/ai/jobs/${jobId}`)
        if (stopped) return
        setJob((current) => (current?.jobId === jobId ? view : current))
        if (!isRunning(view)) {
          stopped = true
          settledRef.current?.(view)
          return
        }
      } catch (failure) {
        if (stopped) return
        if (failure?.status === 404) {
          // Not the member's (a demo reset wiped it): nothing to wait for.
          stopped = true
          setJob((current) => (current?.jobId === jobId ? null : current))
          return
        }
        // Anything else is a blip: ask again at the next beat.
      } finally {
        asking = false
      }
      if (!stopped) timer = setTimeout(ask, AI_UI.pollMs)
    }

    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer)
        timer = null
      } else ask()
    }
    document.addEventListener('visibilitychange', onVisibility)
    ask()
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [jobId, running])

  // Takes up a job that is already running (the server said JOB_ACTIVE).
  const attach = useCallback(async (id) => {
    try {
      const view = await api.get(`/api/ai/jobs/${id}`)
      setJob(view)
      setCreateError(null) // the wait view shows how it is going; "already being painted" needs no more words
      if (!isRunning(view)) settledRef.current?.(view)
    } catch {
      // It will show on the next load; the error sentence already says what happened.
    }
  }, [])

  const start = useCallback(
    async (body, stub) => {
      if (creatingRef.current) return { ok: false, ignored: true } // a second tap on the way
      creatingRef.current = true
      setCreating(true)
      setCreatingFree(stub.paid === false)
      setCreateError(null)
      try {
        const answer = await api.post('/api/ai/jobs', body, { idempotencyKey: newKey() })
        setJob({ ...stub, jobId: answer.jobId, status: answer.status })
        return { ok: true, jobId: answer.jobId }
      } catch (failure) {
        setCreateError(aiErrorText(failure))
        if (failure?.code === 'JOB_ACTIVE' && failure.jobId) await attach(failure.jobId)
        return { ok: false, error: failure }
      } finally {
        creatingRef.current = false
        setCreating(false)
        setCreatingFree(false)
      }
    },
    [attach],
  )

  const create = useCallback(
    (spotId, chips) => start({ spotId, chips }, { spotId, chips, paid: true, retryOf: null, refunded: false, freeRetryAvailable: false }),
    [start],
  )

  // The free retry of `from`, a ready paid job. `chips` changes them; leave it out for the same ones.
  const retry = useCallback(
    (from, chips = from.chips) =>
      start({ retryOf: from.jobId, chips }, { spotId: from.spotId, chips, paid: false, retryOf: from.jobId, refunded: false, freeRetryAvailable: false }),
    [start],
  )

  const dismiss = useCallback(() => {
    setJob(null)
    setCreateError(null)
  }, [])
  const clearError = useCallback(() => setCreateError(null), [])
  const snooze = useCallback(() => {
    if (jobRef.current) snoozeJob(jobRef.current.jobId)
    dismiss()
  }, [dismiss])

  return { job, running, creating, creatingFree, createError, create, retry, dismiss, clearError, snooze }
}

export default useAiJob
