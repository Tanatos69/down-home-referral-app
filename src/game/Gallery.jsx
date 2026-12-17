import { useEffect, useId, useRef, useState } from 'react'
import { HOUSES, SPOTS } from '../../shared/game.config.js'
import { api } from '../api'
import { isRunning, stageText } from './aiText'
import { useDialog } from './hooks/useDialog'

// The gallery: every design the member has, in a grid. A side panel on a desktop, a bottom sheet on a
// phone, a modal dialog like the design panel (focus moves in and stays, Esc and the close button close it).
//
//   - "Blooming…" cards for a design that is being made (the game's running job), with what it is doing.
//   - AI designs, newest first, each with the "✨ AI" tag, its public ID, "Yours · one of a kind",
//     "Use in yard" and "Hide" (which asks first). Hidden designs are not listed.
//   - The standard designs the member has, by name, with "Use in yard".
//
// "Use in yard" shows only for a design whose house the member can decorate (otherwise the card says which
// house to move into), and says "On show" for the design that is on show. The gallery reads the gallery and
// the yards itself when it opens, and again after each change and when the job ends. The panel only
// sends intents: onUse(item) and onHide(item) answer { ok, ... } like the game's other changes, and
// say what happened through `status` (the dialog's live region, aria-live="polite").

const houseRank = (houseId) => HOUSES.findIndex((house) => house.id === houseId)
const SPOT_BY_ID = new Map(SPOTS.map((spot) => [spot.id, spot]))
const houseName = (houseId) => HOUSES.find((house) => house.id === houseId)?.name ?? houseId

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path d="M2 2l10 10M12 2L2 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

// What a design is called: a standard one by its name, an AI one by its public ID.
function nameOf(item) {
  if (item.kind === 'ai') return item.publicId
  const spot = SPOT_BY_ID.get(item.spotId)
  return spot?.options.find((option) => `${spot.id}-${option.n}` === item.id)?.name ?? 'Design'
}

// The gallery, and which design is on show in each spot: { state: 'ready', items, equipped }.
async function readGallery(house) {
  const houses = HOUSES.filter((candidate) => houseRank(candidate.id) <= houseRank(house))
  const [items, ...yards] = await Promise.all([api.get('/api/gallery'), ...houses.map((candidate) => api.get(`/api/yard/${candidate.id}`))])
  const spots = yards.flatMap((yard) => yard.scenes.flatMap((scene) => scene.spots))
  return { state: 'ready', items, equipped: new Map(spots.map((spot) => [spot.spotId, spot.equipped])) }
}

function Card({ item, me, equipped, busy, confirming, onUse, onAskHide, onCancelHide, onHide }) {
  const spot = SPOT_BY_ID.get(item.spotId)
  const ai = item.kind === 'ai'
  const name = nameOf(item)
  const usable = spot && houseRank(spot.house) <= houseRank(me.house)
  const onShow = equipped.get(item.spotId) === item.id
  const where = spot ? `${houseName(spot.house)} · ${spot.label}` : item.spotId
  return (
    <li className="yard-gcard" data-kind={item.kind}>
      <span className="yard-gthumb" aria-hidden="true">
        {item.thumb ? <img src={item.thumb} alt="" loading="lazy" draggable={false} /> : <span className="yard-thumb-ai">✨</span>}
      </span>
      <span className="yard-gtext">
        {ai && <span className="yard-ai-tag">✨ AI</span>}
        <span className={`yard-design-name${ai ? ' yard-gid' : ''}`}>{name}</span>
        <span className="yard-design-note">{where}</span>
        {ai && <span className="yard-design-note">Yours · one of a kind</span>}
        {!usable && spot && <span className="yard-design-note">Move into the {houseName(spot.house)} to use it</span>}
      </span>
      {confirming ? (
        <span className="yard-gconfirm" role="group" aria-label={`Hide ${name}?`}>
          <span>Hide this design? It leaves your yard and your gallery.</span>
          <span className="yard-gactions">
            <button type="button" className="yard-action yard-action--danger" aria-disabled={busy || undefined} onClick={() => !busy && onHide(item)}>
              Yes, hide it
            </button>
            <button type="button" className="yard-action" onClick={onCancelHide}>
              Keep it
            </button>
          </span>
        </span>
      ) : (
        <span className="yard-gactions">
          {usable &&
            (onShow ? (
              <button type="button" className="yard-action yard-action--state" aria-disabled="true" aria-label={`${name}: on show`}>
                On show
              </button>
            ) : (
              <button
                type="button"
                className="yard-action yard-action--use"
                aria-label={`Use ${name} in the yard`}
                aria-disabled={busy || undefined}
                onClick={() => !busy && onUse(item)}
              >
                Use in yard
              </button>
            ))}
          {ai && (
            <button type="button" className="yard-action" aria-label={`Hide ${name}`} onClick={() => onAskHide(item)}>
              Hide
            </button>
          )}
        </span>
      )}
    </li>
  )
}

export default function Gallery({ me, job, busy = false, status = { text: '', empty: true, tone: 'info' }, onUse, onHide, onClose }) {
  const titleId = useId()
  const dialogRef = useRef(null)
  const [data, setData] = useState({ state: 'loading', items: [], equipped: new Map() })
  const [confirming, setConfirming] = useState(null) // the id of the design being asked about
  useDialog(dialogRef, () => (confirming ? setConfirming(null) : onClose()))

  // The gallery, and which design is on show in each spot (read from the yards the member can decorate).
  // Read when it opens, whenever the job moves on (a "Blooming…" card turns into a design), and again
  // after each change made here (`load`).
  const house = me.house
  const [reads, setReads] = useState(0)
  const load = () => setReads((count) => count + 1)
  const jobKey = `${job?.jobId}:${job?.status}`
  useEffect(() => {
    let cancelled = false
    readGallery(house).then(
      (next) => {
        if (!cancelled) setData(next)
      },
      () => {
        if (!cancelled) setData((previous) => (previous.state === 'ready' ? previous : { ...previous, state: 'error' }))
      },
    )
    return () => {
      cancelled = true
    }
  }, [house, jobKey, reads])

  const blooming = isRunning(job) ? job : null
  const visible = data.items.filter((item) => !item.hidden)
  const aiItems = visible.filter((item) => item.kind === 'ai')
  const standardItems = visible.filter((item) => item.kind === 'standard')

  const card = (item) => (
    <Card
      key={item.id}
      item={item}
      me={me}
      equipped={data.equipped}
      busy={busy}
      confirming={confirming === item.id}
      onUse={async (target) => {
        await onUse(target)
        load()
      }}
      onAskHide={(target) => setConfirming(target.id)}
      onCancelHide={() => setConfirming(null)}
      onHide={async (target) => {
        const result = await onHide(target)
        if (result?.ok) setConfirming(null)
        load()
      }}
    />
  )

  return (
    <>
      <div className="yard-scrim" onClick={onClose} aria-hidden="true" />
      <div className="yard-panel yard-panel--wide yard-gallery" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={dialogRef}>
        <div className="yard-panel-top">
          <div className="yard-panel-head">
            <h3 id={titleId}>Gallery</h3>
            <button type="button" className="yard-close" aria-label="Close" onClick={onClose}>
              <CloseIcon />
            </button>
          </div>
          <p
            className={`yard-panel-status${status.tone === 'error' ? ' yard-panel-status--error' : ''}`}
            aria-live="polite"
            data-empty={status.empty}
          >
            {status.text}
          </p>
        </div>

        <div className="yard-panel-body">
          {data.state === 'loading' && <p className="yard-panel-sub">Loading your designs…</p>}
          {data.state === 'error' && (
            <p className="yard-panel-sub">
              We could not load your gallery.{' '}
              <button type="button" className="yard-action" onClick={load}>
                Try again
              </button>
            </p>
          )}

          {data.state === 'ready' && (
            <>
              <h4 className="yard-gheading">✨ AI designs</h4>
              {blooming || aiItems.length > 0 ? (
                <ul className="yard-ggrid">
                  {blooming && (
                    <li className="yard-gcard yard-gcard--blooming" data-kind="blooming">
                      <span className="yard-gthumb" aria-hidden="true">
                        <span className="yard-gbloom" />
                      </span>
                      <span className="yard-gtext">
                        <span className="yard-ai-tag">✨ AI</span>
                        <span className="yard-design-name">Blooming…</span>
                        <span className="yard-design-note">{SPOT_BY_ID.get(blooming.spotId)?.label ?? 'Your yard'}</span>
                        <span className="yard-design-note">{stageText(blooming.status)}</span>
                      </span>
                    </li>
                  )}
                  {aiItems.map(card)}
                </ul>
              ) : (
                <p className="yard-panel-sub">No AI designs yet. Choose a spot and tap Create a new one.</p>
              )}

              <h4 className="yard-gheading">Designs from the collection</h4>
              {standardItems.length > 0 ? (
                <ul className="yard-ggrid">{standardItems.map(card)}</ul>
              ) : (
                <p className="yard-panel-sub">Nothing here yet. Pick a design for a spot and it will show up here.</p>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}
