import { useCallback, useEffect, useRef, useState } from 'react'
import { HOUSES } from '../../shared/game.config.js'
import { api } from '../api'

// The game's one door to the server. It holds the member (`me`) and the yard of the house
// on show, and every change goes through a helper here that stores the server's answer
// ({ ...yard, me }). The server decides everything; the helpers only send intents.
//
//   const { me, yard, pending, loading, fetching, error, busy, refresh, show, pick, buy, equip, act, markRevealed } = useApi()
//
// `fetching` is true while any request to the server is under way.
// `refresh()` refetches the member and the yard on show; `show(house)` fetches another house's
// yard to show. Both resolve to { me, yard, pending } (what the server said), or null when the
// request failed. A member who has moved house is followed: the next refetch shows the new house.
//
// `pending` is { [houseId]: spotIds }: the spots unlocked but not yet shown (the yard's
// `newSpots`), for the house on show and, after a refetch, for every other house the member
// can decorate, so that a spot unlocked in a house that is not on show is not missed.
//
// `act(path, body)` is a change that is not the yard's own (the gallery's hide, or "Use in yard" for a
// design in another house): it posts, then fetches the yard on show again instead of showing the answer.
//
// The change helpers return { ok: true }, { ok: false, error } (error is { status, error, code }), or
// { ok: false, ignored: true } for a change started while another was still under way. The
// caller decides what to say. After a refusal the state is refetched, because the
// screen was probably out of date.

const houseRank = (houseId) => HOUSES.findIndex((house) => house.id === houseId)

// A short sentence for a failed load.
export function describeError(error) {
  if (error?.status && error?.error) return `The server said: ${error.error}.`
  return 'The server did not answer. Is it running?'
}

// Told to the page whenever the member is fetched or changed (detail: the `me` of the answer), so
// parts of the app outside the game (the header's available points) stay in step with it.
export const ME_CHANGED = 'dh:me-changed'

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
  const [data, setData] = useState({ me: null, yard: null, pending: {} })
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [fetching, setFetching] = useState(false)
  const inFlight = useRef(0)
  // The house whose yard is on show: written only when an answer is used (see `accept`), so an
  // answer that arrives too late and is dropped cannot leave it pointing at the wrong house.
  const shownHouse = useRef(null)
  const knownHouse = useRef(null) // the member's own house in the last answer used
  // Answers can arrive out of order. Each request takes a number when it starts, and an
  // answer is used only if no later request has been used already.
  const issued = useRef(0)
  const used = useRef(0)

  const accept = useCallback((ticket, next) => {
    if (ticket < used.current) return false
    used.current = ticket
    shownHouse.current = next.yard.house
    knownHouse.current = next.me.house
    window.dispatchEvent(new CustomEvent(ME_CHANGED, { detail: next.me }))
    // Houses not fetched this time keep what was last known about them.
    setData((previous) => ({ ...next, pending: { ...previous.pending, ...next.pending } }))
    setError(null)
    return true
  }, [])

  // Runs a request and keeps count of the ones under way (`fetching`).
  const track = useCallback(async (work) => {
    inFlight.current += 1
    setFetching(true)
    try {
      return await work()
    } finally {
      inFlight.current -= 1
      if (inFlight.current === 0) setFetching(false)
    }
  }, [])

  // Fetches the member and a yard: `house`, else the member's own house when it has changed
  // since the last answer, else the one on show, else the member's own.
  const fetchAll = useCallback(
    (house) =>
      track(async () => {
        const ticket = ++issued.current
        try {
          const me = await api.get('/api/me')
          const moved = knownHouse.current !== null && me.house !== knownHouse.current
          const target = house ?? (moved ? me.house : (shownHouse.current ?? me.house))
          const yard = await api.get(`/api/yard/${target}`)
          // The other houses the member can decorate: only to know what waits for a first look.
          const others = HOUSES.filter((other) => other.id !== target && houseRank(other.id) <= houseRank(me.house))
          const looked = await Promise.all(
            others.map((other) => api.get(`/api/yard/${other.id}`).then((got) => [other.id, got.newSpots], () => null)),
          )
          const pending = { [target]: yard.newSpots, ...Object.fromEntries(looked.filter(Boolean)) }
          accept(ticket, { me, yard, pending })
          return { me, yard, pending }
        } catch (failure) {
          if (ticket >= used.current) setError(failure)
          return null
        }
      }),
    [accept, track],
  )

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  // Starts a refetch of the member and the yard on show (called from handlers; the answer
  // lands in `me` and `yard`). Clears an earlier load error so the screen can say "loading".
  const refresh = useCallback(() => {
    setError(null)
    return fetchAll()
  }, [fetchAll])

  // Fetches the yard of another house (a tab) and shows it, with the member.
  const show = useCallback(
    (house) => {
      setError(null)
      return fetchAll(house)
    },
    [fetchAll],
  )

  const send = useCallback(
    (path, body, { refetch = false } = {}) =>
      track(async () => {
        const ticket = ++issued.current
        try {
          if (refetch) {
            await api.post(path, body)
            await fetchAll()
            return { ok: true }
          }
          const { me, ...yard } = await api.post(path, body)
          accept(ticket, { me, yard, pending: { [yard.house]: yard.newSpots } })
          return { ok: true }
        } catch (failure) {
          if (failure?.status) fetchAll() // the server answered "no": see what is true now
          return { ok: false, error: failure }
        }
      }),
    [accept, fetchAll, track],
  )

  // Changes the member's designs, one at a time: a second tap while one is under way is ignored.
  const change = useCallback(
    async (path, body, options) => {
      if (busyRef.current) return { ok: false, ignored: true } // a second tap on the way
      busyRef.current = true
      setBusy(true)
      try {
        return await send(path, body, options)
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
  const act = useCallback((path, body) => change(path, body, { refetch: true }), [change])
  // The reveal has played. It is not "busy" work: it must never be dropped.
  const markRevealed = useCallback((spotId) => send('/api/yard/revealed', { spotId }), [send])

  return {
    me: data.me,
    yard: data.yard,
    pending: data.pending,
    loading: data.yard === null && error === null,
    fetching,
    error,
    busy,
    refresh,
    show,
    pick,
    buy,
    equip,
    act,
    markRevealed,
  }
}

export default useApi
