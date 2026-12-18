import { useEffect, useId, useRef, useState } from 'react'
import { api } from '../api'
import { AI_RULES } from '../../shared/ai.config.js'
import { DEMO } from '../../shared/game.config.js'

// The demo panel: buttons for every /api/demo/* route, to try the game without waiting for real
// orders and friends. It shows only in development, in a build made with VITE_DEMO_TOOLS=1 (a test
// link), or when the address has ?demo=1 (in the query before the "#", or after the route, as in
// #/my-down-home?demo=1). Everywhere else it draws nothing. The server answers 404 to these routes in
// production unless it runs with DEMO_TOOLS=1.
//
// It only calls the demo routes. What follows is the caller's: after each action it calls
// onChanged(summary, { reset }), which fetches the member and the yard again and announces the
// summary together with what changed (unlocks, a move to another house). A failure, or a
// request the panel will not send, goes to announce(text, { tone: 'error' }).
//
// The "AI mock" switch makes the pretend painter succeed, fail or hang until the job times out
// (POST /api/ai/mock-mode). The server answers 404 when it is in live mode or in production: the
// switch is then not shown at all.
//
// "Return last order" returns the orders made here in this session, newest first. The
// panel remembers their ids (it cannot ask the server which orders exist), so after a reload
// there is nothing to return until a new order is made.

function requestedInUrl() {
  const flag = (query) => new URLSearchParams(query).get('demo') === '1'
  const { search, hash } = window.location
  const inHash = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''
  return flag(search) || flag(inHash)
}

const MOCK_MODES = [
  { id: 'success', label: 'Succeeds' },
  { id: 'fail', label: 'Fails (points come back)' },
  { id: 'timeout', label: `Hangs (fails after ${AI_RULES.timeoutMs / 1000} s)` },
]

const signed = (n) => (n > 0 ? `+${n}` : String(n))
const gains = (result) => `${signed(result.points)} points, ${signed(result.blooms)} blooms`
const dollars = (n) => `$${n}`

// The sentence for a failed request: the server's own words when it gave some.
function failureText(failure) {
  if (failure?.status && failure?.error) return `The demo action did not work: ${failure.error}.`
  return 'We could not reach the server. Please try again.'
}

export default function DemoPanel({ onChanged, announce, inert = false }) {
  const [enabled] = useState(() => import.meta.env.DEV || import.meta.env.VITE_DEMO_TOOLS === '1' || requestedInUrl())
  const headingId = useId()
  const orderBoxId = useId()
  const friendBoxId = useId()
  const friendKindId = useId()
  const returnNoteId = useId()
  const [orderDollars, setOrderDollars] = useState(String(DEMO.defaultDollars))
  const [friendDollars, setFriendDollars] = useState(String(DEMO.defaultDollars))
  const [friendFirst, setFriendFirst] = useState('first')
  const [orderIds, setOrderIds] = useState([]) // newest first
  const [confirming, setConfirming] = useState(false)
  const aiModeId = useId()
  const [aiMode, setAiMode] = useState(null) // null: the switch is not offered (or not known yet)
  const [working, setWorking] = useState(false)
  const workingRef = useRef(false)
  const resetRef = useRef(null)
  const confirmRef = useRef(null)
  const wasConfirming = useRef(false)

  // The confirm step takes focus (the Reset button it replaced is hidden); cancelling gives it back.
  useEffect(() => {
    if (confirming) confirmRef.current?.focus()
    else if (wasConfirming.current) resetRef.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])

  // Asks whether the server has the AI mock switch (it does not in live mode or in production), and what it is set to.
  useEffect(() => {
    if (!enabled) return undefined
    let cancelled = false
    api.get('/api/ai/mock-mode').then(
      (answer) => {
        if (!cancelled) setAiMode(answer.mode)
      },
      () => {}, // 404 or no answer: no switch
    )
    return () => {
      cancelled = true
    }
  }, [enabled])

  if (!enabled) return null

  // Sends one demo request, one at a time, and hands the summary to the caller.
  // `describe(result)` turns the server's answer into the summary sentence. Resolves to
  // { result } when the server accepted it, { failure } when not, and null when another request
  // was still under way.
  async function run(path, body, describe, { reset = false } = {}) {
    if (workingRef.current) return null
    workingRef.current = true
    setWorking(true)
    try {
      const result = await api.post(path, body)
      if (reset) setOrderIds([])
      await onChanged(describe(result), { reset })
      return { result }
    } catch (failure) {
      announce(failureText(failure), { tone: 'error' })
      return { failure }
    } finally {
      workingRef.current = false
      setWorking(false)
    }
  }

  const amount = (text) => {
    const n = Number(text)
    return text.trim() !== '' && Number.isFinite(n) && n > 0 ? n : null
  }

  async function order() {
    const n = amount(orderDollars)
    if (n === null) return announce('Enter an order amount above $0.', { tone: 'error' })
    const done = await run('/api/demo/order', { dollars: n }, (r) => `Order of ${dollars(n)}: ${gains(r)}`)
    if (done?.result?.orderId) setOrderIds((ids) => [done.result.orderId, ...ids])
  }

  function friendJoins() {
    return run('/api/demo/friend-join', {}, (r) =>
      r.points === 0 && r.blooms === 0
        ? "A friend joined, but this month's limit for joins is used up: nothing earned"
        : `A friend joined: ${gains(r)}`,
    )
  }

  async function friendOrder() {
    const n = amount(friendDollars)
    if (n === null) return announce("Enter the friend's order amount above $0.", { tone: 'error' })
    const first = friendFirst === 'first'
    const done = await run(
      '/api/demo/friend-order',
      { dollars: n, first },
      (r) => `Friend's ${first ? 'first' : 'later'} order of ${dollars(n)}: ${gains(r)}`,
    )
    if (done?.result?.orderId) setOrderIds((ids) => [done.result.orderId, ...ids])
  }

  async function returnLast() {
    const orderId = orderIds[0]
    if (!orderId) return
    const done = await run('/api/demo/return', { orderId }, (r) => `Returned the last order: ${gains(r)}`)
    // Gone from the list once the server has dealt with it, or does not know it (the demo was
    // reset elsewhere) or has returned it already: asking again would only be refused again.
    const gone = done?.result || [404, 409].includes(done?.failure?.status)
    if (gone) setOrderIds((ids) => ids.filter((id) => id !== orderId))
  }

  function skipDay() {
    return run('/api/demo/skip-day', {}, (r) => `Skipped a day: it is now ${r.gameDay}`)
  }

  async function reset() {
    setConfirming(false)
    await run('/api/demo/reset', {}, () => 'Demo reset: back to the start', { reset: true })
  }

  async function chooseAiMode(mode) {
    const previous = aiMode
    setAiMode(mode)
    try {
      const answer = await api.post('/api/ai/mock-mode', { mode })
      setAiMode(answer.mode)
      announce(`AI mock: ${MOCK_MODES.find((option) => option.id === answer.mode)?.label.toLowerCase() ?? answer.mode}`)
    } catch (failure) {
      setAiMode(previous)
      announce(failureText(failure), { tone: 'error' })
    }
  }

  const noOrder = orderIds.length === 0
  // aria-disabled, not disabled: still reachable by keyboard and screen reader, with the reason read out.
  const lock = working ? { 'aria-disabled': true } : {}

  return (
    <section className="yard-demo" aria-labelledby={headingId} inert={inert}>
      <div className="yard-demo-head">
        <h3 id={headingId}>Demo tools</h3>
        <span className="yard-demo-tag">Demo only</span>
      </div>
      <p className="yard-demo-note">
        Not part of the real app. These make pretend orders and friends for the test member, so you can try the game quickly.
      </p>

      <div className="yard-demo-row">
        <label htmlFor={orderBoxId}>Order $</label>
        <input
          id={orderBoxId}
          type="number"
          inputMode="decimal"
          min="1"
          step="any"
          value={orderDollars}
          onChange={(event) => setOrderDollars(event.target.value)}
        />
        <button type="button" {...lock} onClick={() => !working && order()}>
          + Order
        </button>
      </div>

      {aiMode !== null && (
        <div className="yard-demo-row">
          <label htmlFor={aiModeId}>AI mock</label>
          <select id={aiModeId} value={aiMode} onChange={(event) => chooseAiMode(event.target.value)}>
            {MOCK_MODES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="yard-demo-row">
        <button type="button" {...lock} onClick={() => !working && friendJoins()}>
          Friend joins
        </button>
      </div>

      <div className="yard-demo-row">
        <label htmlFor={friendBoxId}>Friend order $</label>
        <input
          id={friendBoxId}
          type="number"
          inputMode="decimal"
          min="1"
          step="any"
          value={friendDollars}
          onChange={(event) => setFriendDollars(event.target.value)}
        />
        <label htmlFor={friendKindId} className="yard-sr">
          Which order it is
        </label>
        <select id={friendKindId} value={friendFirst} onChange={(event) => setFriendFirst(event.target.value)}>
          <option value="first">First order</option>
          <option value="later">Later order</option>
        </select>
        <button type="button" {...lock} onClick={() => !working && friendOrder()}>
          Friend&apos;s order
        </button>
      </div>

      <div className="yard-demo-row">
        <button
          type="button"
          aria-disabled={noOrder || working || undefined}
          aria-describedby={noOrder ? returnNoteId : undefined}
          onClick={() => !noOrder && !working && returnLast()}
        >
          Return last order
        </button>
        {noOrder && (
          <span className="yard-demo-hint" id={returnNoteId}>
            Make an order here first
          </span>
        )}
        <button type="button" {...lock} onClick={() => !working && skipDay()}>
          Skip a day
        </button>
        {confirming ? (
          <span className="yard-demo-confirm" role="group" aria-label="Confirm reset">
            <span>Start over from the beginning?</span>
            <button type="button" ref={confirmRef} className="yard-demo-danger" {...lock} onClick={() => !working && reset()}>
              Yes, reset
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" ref={resetRef} {...lock} onClick={() => !working && setConfirming(true)}>
            Reset
          </button>
        )}
      </div>
    </section>
  )
}
