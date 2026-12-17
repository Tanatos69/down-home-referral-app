import { useEffect, useId, useRef, useState } from 'react'
import { AI_RULES, CHIPS, CHIP_GROUPS, SPOT_AI } from '../../shared/ai.config.js'
import { failedText, isRunning, shortId, stageShare, stageText } from './aiText'
import { useDialog } from './hooks/useDialog'

// "Create a new one": the AI design panel of one spot. Like the design panel it is a bottom sheet on a
// phone and a side panel on a desktop, and a modal dialog (focus moves in and stays, Esc closes).
//
// It has four views, chosen by the job the game holds (ai.job), which is the member's one job:
//   choose   chip groups (colour, season, style, and the spot's own group): at least one idea, then Create.
//            Also the form of the free retry: the same ideas, which can be changed, no price.
//   wait     the job is running: what it is doing now, read out as it changes. The panel may be closed;
//            the job keeps going, and the yard shows a glowing placeholder on the spot.
//   ready    the design is shown on the yard as a preview (the scene draws it): Keep it (puts it on show)
//            or the free retry, once per paid job.
//   failed   "Something went wrong, your 100 pts are back." Try again, or back to the designs.
//
// The panel only sends intents, through the callbacks. They answer { ok, ... } like the game's other
// changes; a refusal is shown here, in the live region (aria-live="polite"), which is the one voice
// of this panel: it says what the job is doing, and what went wrong.
//   onCreate(chips)  start a paid job            onRetry(job, chips)  start the free retry of `job`
//   onKeep(job)      put the ready design on show (the game then closes the panel)
//   onBack()         back to the list of designs   onClose()  close the panel (the job continues)

const GROUP_LABELS = { colour: 'Colour', season: 'Season', style: 'Style' }

// The groups of chips for a spot: each { key, label, options }, the spot's own group last.
function groupsFor(spotId) {
  const groups = []
  for (const key of CHIP_GROUPS) {
    if (key === 'extra') {
      const extras = SPOT_AI[spotId]?.extras
      if (extras) groups.push({ key, label: extras.label, options: extras.options })
    } else groups.push({ key, label: GROUP_LABELS[key] ?? key, options: CHIPS[key] })
  }
  return groups
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path d="M2 2l10 10M12 2L2 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

// What the chips chosen so far look like when sent: only the groups with a choice.
const chosenOnly = (chips) => Object.fromEntries(Object.entries(chips).filter(([, id]) => Boolean(id)))

function ChipGroups({ spotId, chips, onChange, disabled }) {
  return (
    <div className="yard-ai-groups">
      {groupsFor(spotId).map((group) => (
        <fieldset key={group.key} className="yard-ai-group" disabled={disabled}>
          <legend>{group.label}</legend>
          <div className="yard-ai-picks">
            {group.options.map((option) => {
              const on = chips[group.key] === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  className="yard-pick"
                  aria-pressed={on}
                  onClick={() => onChange({ ...chips, [group.key]: on ? undefined : option.id })}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </fieldset>
      ))}
    </div>
  )
}

export default function AiCreate({ spot, me, ai, onCreate, onRetry, onKeep, onBack, onClose }) {
  const titleId = useId()
  const reasonId = useId()
  const dialogRef = useRef(null)
  useDialog(dialogRef, onClose)

  const { creating, createError } = ai
  // The job counts for this panel only when it is this spot's.
  const job = ai.job && ai.job.spotId === spot.id ? ai.job : null

  // The chips being chosen, and the job (if any) they were taken from: a free retry or a try again
  // (`editing` is that job's id) starts from its chips, a new design from nothing.
  const [editing, setEditing] = useState(null)
  const [chips, setChips] = useState({})
  const [notice, setNotice] = useState(null) // { text, key }: a refusal of Keep, shown until the job changes
  const [keeping, setKeeping] = useState(false)

  const key = `${job?.jobId}:${job?.status}`
  const editingThis = job !== null && editing === job.jobId
  let view = 'choose'
  if (creating || isRunning(job)) view = 'wait'
  else if (job && !editingThis) view = job.status === 'ready' ? 'ready' : 'failed'

  // The words the live region speaks.
  let live = ''
  let tone = 'info'
  if (notice?.key === key) {
    live = notice.text
    tone = 'error'
  } else if (createError && view === 'choose') {
    live = createError
    tone = 'error'
  } else if (view === 'wait') live = job && isRunning(job) ? stageText(job.status) : 'Starting…'
  else if (view === 'ready') {
    live = job.freeRetryAvailable
      ? 'Your new design is ready, shown on your yard. Keep it, or try once more for free.'
      : 'Your new design is ready, shown on your yard.'
  } else if (view === 'failed') {
    live = failedText(job)
    tone = 'error'
  }

  // When the view changes, the control that had focus is gone: focus goes to the dialog, as when it opened.
  const lastView = useRef(view)
  useEffect(() => {
    if (lastView.current !== view) dialogRef.current?.focus()
    lastView.current = view
  }, [view])

  function beginEditing(from) {
    setChips({ ...from.chips })
    setEditing(from.jobId)
    setNotice(null)
  }

  const isRetryForm = editingThis && job.status === 'ready' // the free retry; a failed job's form is a new paid job
  const picked = chosenOnly(chips)
  const hasIdea = Object.keys(picked).length > 0
  const price = AI_RULES.pricePoints
  let reason = null
  if (!hasIdea) reason = 'Choose at least one idea'
  else if (!isRetryForm && me.availablePoints < price) {
    reason = `You need ${price} available points. You have ${me.availablePoints}.`
  }
  const submitInactive = creating || reason !== null
  // A free retry holds nothing: while one is being asked for, the old (paid) job is still `job`.
  const freeRun = isRunning(job) ? job.paid === false : ai.creatingFree

  // Back from the free retry's form goes to the ready design; from anywhere else, to the designs.
  function back() {
    if (isRetryForm) {
      setEditing(null)
      setNotice(null)
    } else onBack()
  }

  async function submit() {
    if (submitInactive) return
    setNotice(null)
    if (isRetryForm) await onRetry(job, picked)
    else await onCreate(picked)
  }

  async function keep() {
    if (keeping) return
    setKeeping(true)
    try {
      const result = await onKeep(job)
      if (result && !result.ok && !result.ignored) setNotice({ text: result.text, key })
    } finally {
      setKeeping(false)
    }
  }

  return (
    <>
      <div className="yard-scrim" onClick={onClose} aria-hidden="true" />
      <div
        className="yard-panel yard-ai"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="yard-panel-top">
          <div className="yard-panel-head">
            <h3 id={titleId}>✨ New design: {spot.label}</h3>
            <button type="button" className="yard-close" aria-label="Close" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
          <p
            className={`yard-panel-status${tone === 'error' ? ' yard-panel-status--error' : ''}`}
            aria-live="polite"
            data-empty={live === ''}
          >
            {live}
          </p>
        </div>

        {view === 'choose' && (
          <div className="yard-panel-body">
            <p className="yard-panel-sub">
              {isRetryForm
                ? 'Your free retry: the same ideas, and you can change them. It costs nothing.'
                : `Choose the look you want. It costs ${price} pts, held while it paints and given back if it does not work out.`}
            </p>
            <ChipGroups spotId={spot.id} chips={chips} onChange={setChips} disabled={creating} />
            <div className="yard-ai-submit">
              <button
                type="button"
                className="yard-action yard-action--use yard-ai-main"
                aria-disabled={submitInactive || undefined}
                aria-describedby={reason ? reasonId : undefined}
                onClick={submit}
              >
                {isRetryForm ? 'Free retry' : `✨ Create · ${price} pts`}
              </button>
              {reason && (
                <p className="yard-design-note yard-design-note--reason" id={reasonId}>
                  {reason}
                </p>
              )}
              <button type="button" className="yard-action yard-ai-back" onClick={back}>
                {isRetryForm ? 'Back' : 'Back to designs'}
              </button>
            </div>
          </div>
        )}

        {view === 'wait' && (
          <div className="yard-panel-body">
            <div className="yard-ai-progress" aria-hidden="true">
              <span
                className="yard-ai-progress-fill"
                style={{ transform: `scaleX(${job && isRunning(job) ? stageShare(job.status) : 0})` }}
              />
            </div>
            <p className="yard-panel-sub">
              {freeRun
                ? 'This one is a free retry. Nothing is charged.'
                : `Your ${price} points are on hold. They come back if it does not work out.`}
            </p>
            <p className="yard-panel-sub">
              You can close this and keep playing. It keeps painting, and the yard shows when it is ready.
            </p>
            <div className="yard-ai-submit">
              <button type="button" className="yard-action yard-ai-back" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        )}

        {view === 'ready' && (
          <div className="yard-panel-body">
            <p className="yard-ai-id">
              <span className="yard-ai-tag">✨ AI</span> <strong>✨ {shortId(job.publicId)}</strong>
            </p>
            <p className="yard-panel-sub">Yours · one of a kind. This is how it looks in your yard. Keep it to put it on show.</p>
            {job.retryOf && <p className="yard-panel-sub">Your first try is saved too. Find it in your designs.</p>}
            <div className="yard-ai-submit">
              <button
                type="button"
                className="yard-action yard-action--use yard-ai-main"
                aria-disabled={keeping || undefined}
                onClick={keep}
              >
                Keep
              </button>
              {job.freeRetryAvailable && (
                <button type="button" className="yard-action yard-ai-main" onClick={() => beginEditing(job)}>
                  Free retry
                </button>
              )}
            </div>
          </div>
        )}

        {view === 'failed' && (
          <div className="yard-panel-body">
            <div className="yard-ai-submit">
              {job.paid ? (
                <button type="button" className="yard-action yard-action--use yard-ai-main" onClick={() => beginEditing(job)}>
                  Try again
                </button>
              ) : null}
              <button type="button" className="yard-action yard-ai-back" onClick={onBack}>
                Back to designs
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  )
}
