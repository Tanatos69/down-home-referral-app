import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'

// The game's one door to the server. It holds the member (`me`) and the yard of the house
// on show, and every change goes through a helper here that stores the server's answer
// ({ ...yard, me }). The server decides everything; the helpers only send intents.
//
//   const { me, yard, loading, error, busy, refresh, pick, buy, equip, markRevealed } = useApi()
//
// The helpers return { ok: true }, { ok: false, error } (error is { status, error, code }), or
// { ok: false, ignored: true } for a change started while another was still under way. The
// caller decides what to say. After a refusal the state is refetched, because the
// screen was probably out of date.

// A short sentence for a failed load.
export function describeError(error) {
  if (error?.error) return `The server said: ${error.error}.`
  return 'The server did not answer. Is it running?'
}

// A friendly sentence for a refused or failed action. `cost` is the price of what was
// being bought, for the "not enough blooms" case.
export function friendlyError(error, { cost } = {}) {
  if (error?.code === 'INSUFFICIENT_BLOOMS') {
    return cost ? `Not enough blooms yet: you need ${cost}` : 'Not enough blooms yet'
  }
  if (error?.status === 409 && error.error) return `${error.error}.`
  if (error?.status) return 'That did not work. Please try again.'
  return 'We could not reach the server. Please try again.'
}

export function useApi() {
  const [data, setData] = useState({ me: null, yard: null })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const shownHouse = useRef(null) // the house whose yard is on show
  // Answers can arrive out of order. Each request takes a number when it starts, and an
  // answer is used only if no later request has been used already.
  const issued = useRef(0)
  const used = useRef(0)

  const accept = useCallback((ticket, next) => {
    if (ticket < used.current) return false
    used.current = ticket
    shownHouse.current = next.yard.house
    setData(next)
    setError(null)
    return true
  }, [])

  // Fetches the member and a yard: `house`, else the one on show, else the member's own.
  const fetchAll = useCallback(
    async (house) => {
      const ticket = ++issued.current
      try {
        const me = await api.get('/api/me')
        const yard = await api.get(`/api/yard/${house ?? shownHouse.current ?? me.house}`)
        accept(ticket, { me, yard })
      } catch (failure) {
        if (ticket >= used.current) setError(failure)
      }
    },
    [accept],
  )

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  // Starts a refetch of the member and the yard on show (called from handlers; the answer
  // lands in `me` and `yard`). Clears an earlier load error so the screen can say "loading".
  const refresh = useCallback(
    (house) => {
      setError(null)
      return fetchAll(house)
    },
    [fetchAll],
  )

  const send = useCallback(
    async (path, body) => {
      const ticket = ++issued.current
      try {
        const { me, ...yard } = await api.post(path, body)
        accept(ticket, { me, yard })
        return { ok: true }
      } catch (failure) {
        if (failure?.status) fetchAll() // the server answered "no": see what is true now
        return { ok: false, error: failure }
      }
    },
    [accept, fetchAll],
  )

  // Changes the member's designs, one at a time: a second tap while one is under way is ignored.
  const change = useCallback(
    async (path, body) => {
      if (busyRef.current) return { ok: false, ignored: true } // a second tap on the way
      busyRef.current = true
      setBusy(true)
      try {
        return await send(path, body)
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    },
    [send],
  )

  const pick = useCallback((spotId, optionId) => change('/api/yard/pick', { spotId, optionId }), [change])
  const buy = useCallback((optionId) => change('/api/yard/buy', { optionId }), [change])
  const equip = useCallback((spotId, designRef) => change('/api/yard/equip', { spotId, designRef }), [change])
  // The reveal has played. It is not "busy" work: it must never be dropped.
  const markRevealed = useCallback((spotId) => send('/api/yard/revealed', { spotId }), [send])

  return {
    me: data.me,
    yard: data.yard,
    loading: data.yard === null && error === null,
    error,
    busy,
    refresh,
    pick,
    buy,
    equip,
    markRevealed,
  }
}

export default useApi
