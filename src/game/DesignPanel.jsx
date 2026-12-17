import { useEffect, useId, useRef } from 'react'
import { AI_CREATE_LABEL } from '../../shared/ai.config.js'
import { HOUSES, OTHER_DESIGN_COST } from '../../shared/game.config.js'

// The design panel of one spot: a bottom sheet on a phone, a side panel on a desktop
// (the layout is in game.css). It is a modal dialog: focus moves in when it opens and stays
// in while it is open, Esc and the close button close it, and the caller puts focus back on
// the spot's hotspot.
//
// What a spot's panel lists, top to bottom:
//   - its 3 standard designs, each with a thumbnail and a name and one button:
//       "On show" (it is on show), "Use" (owned), "Free pick" (nothing owned in this spot yet),
//       or "🔒 25 🌸" (buy it; the price follows the spot's house)
//   - any AI designs the member owns for the spot ("Yours · one of a kind")
//   - the "Create a new one" entry, always there and not usable yet
// A locked spot lists nothing to do, only why it is locked.
//
// Messages about what just happened (bought, on show, not enough blooms, a failed request)
// arrive as `status` and are shown and spoken inside the dialog.
//
// Buttons that cannot be used right now use aria-disabled, not `disabled`, so they stay
// reachable by keyboard and screen reader, with the reason read out through aria-describedby.
// The panel only sends intents: onPick(optionId), onBuy(optionId), onEquip(designRef).

const houseRank = (houseId) => HOUSES.findIndex((house) => house.id === houseId)
const houseName = (houseId) => HOUSES.find((house) => house.id === houseId)?.name ?? houseId

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path d="M2 2l10 10M12 2L2 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

// One design: a tile, a name, an optional note, and the one button. `action` is
// { label, ariaLabel, run, inactive, reason, variant }.
function DesignRow({ thumb, name, note, action, busy }) {
  const reasonId = useId()
  const inactive = action.inactive || busy
  return (
    <li className="yard-design">
      <span className="yard-thumb" aria-hidden="true">
        {thumb ? <img src={thumb} alt="" width="64" height="64" draggable={false} /> : <span className="yard-thumb-ai">✨</span>}
      </span>
      <span className="yard-design-text">
        <span className="yard-design-name">{name}</span>
        {note && <span className="yard-design-note">{note}</span>}
        {action.reason && (
          <span className="yard-design-note yard-design-note--reason" id={reasonId}>
            {action.reason}
          </span>
        )}
      </span>
      <button
        type="button"
        className={`yard-action yard-action--${action.variant}`}
        aria-label={action.ariaLabel}
        aria-disabled={inactive || undefined}
        aria-describedby={action.reason ? reasonId : undefined}
        onClick={() => {
          if (!inactive) action.run?.()
        }}
      >
        {action.label}
      </button>
    </li>
  )
}

export default function DesignPanel({
  spot,
  yardSpot,
  me,
  optionsById,
  busy = false,
  status = { text: '', empty: true, tone: 'info' },
  onPick,
  onBuy,
  onEquip,
  onClose,
}) {
  const titleId = useId()
  const createReasonId = useId()
  const dialogRef = useRef(null)
  const closeRef = useRef(onClose)

  useEffect(() => {
    closeRef.current = onClose
  })

  // Focus moves into the dialog when it opens; Esc closes it; Tab stays inside it.
  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.focus()

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const stops = [...dialog.querySelectorAll(FOCUSABLE)].filter((node) => !node.disabled)
      if (stops.length === 0) {
        event.preventDefault()
        return
      }
      const first = stops[0]
      const last = stops[stops.length - 1]
      const active = document.activeElement
      if (!dialog.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const unlocked = yardSpot?.unlocked === true
  const owned = yardSpot?.owned ?? []
  const equipped = yardSpot?.equipped ?? null
  const cost = OTHER_DESIGN_COST[spot.house]
  const standardIds = spot.options.map((option) => `${spot.id}-${option.n}`)

  // Why this spot cannot be changed yet. The member's house comes first: a spot in a house
  // above theirs cannot be unlocked by blooms alone.
  let lockedMessage = null
  let lockedNote = null
  if (houseRank(spot.house) > houseRank(me.house)) {
    lockedMessage = `Move into the ${houseName(spot.house)} to decorate here`
  } else if (!unlocked) {
    lockedMessage = `Unlocks at ${spot.cost} blooms`
    lockedNote = `You have ${me.blooms} blooms now.`
  }

  function standardRow(option, id) {
    const have = owned.includes(id)
    const name = option.name
    let action
    let note = null
    if (equipped === id) {
      action = { label: 'On show', ariaLabel: `${name}: on show`, inactive: true, variant: 'state' }
      note = 'On show now'
    } else if (have) {
      action = { label: 'Use', ariaLabel: `Use ${name}`, run: () => onEquip(id), variant: 'use' }
      note = 'Yours'
    } else if (owned.length === 0) {
      action = { label: 'Free pick', ariaLabel: `Pick ${name} for free`, run: () => onPick(id), variant: 'pick' }
    } else {
      const short = me.blooms < cost
      action = {
        label: `🔒 ${cost} 🌸`,
        ariaLabel: `Buy ${name} for ${cost} blooms`,
        run: () => onBuy(id),
        inactive: short,
        reason: short ? `Not enough blooms yet: you have ${me.blooms}, you need ${cost}` : null,
        variant: 'buy',
      }
    }
    return <DesignRow key={id} thumb={optionsById.get(id)?.files.thumb} name={name} note={note} action={action} busy={busy} />
  }

  const ownAiDesigns = owned.filter((ref) => !standardIds.includes(ref))
  function aiRow(ref, index) {
    const name = ownAiDesigns.length > 1 ? `Your design ${index + 1}` : 'Your design'
    const action =
      equipped === ref
        ? { label: 'On show', ariaLabel: `${name}: on show`, inactive: true, variant: 'state' }
        : { label: 'Use', ariaLabel: `Use ${name}`, run: () => onEquip(ref), variant: 'use' }
    return <DesignRow key={ref} name={name} note="✨ AI · Yours · one of a kind" action={action} busy={busy} />
  }

  let createReason = 'Coming soon'
  if (!unlocked) createReason = 'Unlock this spot first'
  else if (spot.mode === 'swap') createReason = 'Not available for the court'
  else if (!yardSpot?.canCreate) createReason = 'Pick a design first'

  const summary =
    owned.length === 0
      ? 'Choose your first design. It is free.'
      : `You have ${me.blooms} blooms. Another design costs ${cost}.`

  return (
    <>
      <div className="yard-scrim" onClick={onClose} aria-hidden="true" />
      <div
        className="yard-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        ref={dialogRef}
      >
        {/* The title and the status line stay at the top while the list scrolls, so a result is
            seen even on a short phone sheet. */}
        <div className="yard-panel-top">
          <div className="yard-panel-head">
            <h3 id={titleId}>{spot.label}</h3>
            <button type="button" className="yard-close" aria-label="Close" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>

          {/* Results and refusals of Buy and Use, shown and spoken here: with aria-modal the page behind
              (and its status line) is hidden from screen readers, and the scrim covers it. */}
          <p
            className={`yard-panel-status${status.tone === 'error' ? ' yard-panel-status--error' : ''}`}
            aria-live="polite"
            data-empty={status.empty}
          >
            {status.text}
          </p>
        </div>

        {lockedMessage ? (
          <div className="yard-panel-body">
            <p className="yard-panel-lead">{lockedMessage}</p>
            {lockedNote && <p className="yard-panel-sub">{lockedNote}</p>}
          </div>
        ) : (
          <div className="yard-panel-body">
            <p className="yard-panel-sub">{summary}</p>
            <ul className="yard-designs">
              {spot.options.map((option) => standardRow(option, `${spot.id}-${option.n}`))}
              {ownAiDesigns.map(aiRow)}
            </ul>
          </div>
        )}

        <div className="yard-create">
          <button
            type="button"
            className="yard-action yard-action--create"
            aria-disabled="true"
            aria-describedby={createReasonId}
          >
            {AI_CREATE_LABEL}
          </button>
          <p className="yard-design-note yard-design-note--reason" id={createReasonId}>
            {createReason}
          </p>
        </div>
      </div>
    </>
  )
}
