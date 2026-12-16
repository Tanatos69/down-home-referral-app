import { useCallback, useEffect, useRef, useState } from 'react'
import './game.css'
import manifest from '../../shared/exterior.manifest.json'
import placements from '../../shared/placements.json'
import { HOUSES, OTHER_DESIGN_COST, SPOTS } from '../../shared/game.config.js'
import DesignPanel from './DesignPanel'
import Scene from './Scene'
import { useReducedMotion } from './hooks/useReducedMotion'
import { useVisibilityPause } from './hooks/useVisibilityPause'
import { describeError, friendlyError, useApi } from './useApi'

// The yard game. It loads as its own chunk (see App.jsx) when VITE_FEATURE_YARD=1.
// So far: the first scene of the member's house, the design panel for a tapped spot (free
// pick, buy, swap), and the reveal of a design settling in. Scene tabs, the top bar and the
// rest come later.

const SPOT_BY_ID = new Map(SPOTS.map((spot) => [spot.id, spot]))
const OPTIONS_BY_ID = new Map(manifest.options.map((option) => [option.id, option]))
const PHONE = '(max-width: 699px)'

// What a design is called, for announcements: a standard design by name, else the member's own.
function designName(spot, designRef) {
  return spot.options.find((option) => `${spot.id}-${option.n}` === designRef)?.name ?? 'Your design'
}

const hotspotOf = (root, spotId) => root?.querySelector(`[data-spot-id="${spotId}"]`)

export default function ExteriorGame() {
  const rootRef = useRef(null)
  const sceneRef = useRef(null)
  const paused = useVisibilityPause(sceneRef)
  // Read by the scroll effects below, which must not run again when the setting changes.
  const reducedMotion = useReducedMotion()
  const scrollBehavior = useRef('smooth')
  useEffect(() => {
    scrollBehavior.current = reducedMotion ? 'auto' : 'smooth'
  })
  const game = useApi()
  const { me, yard, loading, busy, refresh } = game
  const { pick, buy, equip, markRevealed } = game

  const [selectedSpot, setSelectedSpot] = useState(null)
  // Spots whose reveal is over but not yet saved as revealed. A spot stays in here for good if
  // saving fails, so it cannot play again and again; once saved it leaves (a demo reset can
  // later give the spot a new reveal).
  const [handled, setHandled] = useState(() => new Set())
  // True for a moment after a reveal, so that a second one waiting starts from a clean frame.
  const [cooling, setCooling] = useState(false)
  // The latest message. `scope` is where it is shown and spoken: 'panel' (inside the open
  // dialog, where it can be seen and heard: with aria-modal the page behind is hidden from
  // screen readers and covered by the scrim) or 'page' (the status line under the scene).
  // `tone` is 'error' for a refusal.
  const [announcement, setAnnouncement] = useState({ text: '', count: 0, scope: 'page', tone: 'info' })

  // The count makes the same sentence read out again (a trailing no-break space on every other one).
  const announce = useCallback(
    (text, { scope = 'page', tone = 'info' } = {}) =>
      setAnnouncement((last) => ({ text, count: last.count + 1, scope, tone })),
    [],
  )
  const spoken = announcement.text + (announcement.count % 2 === 0 ? '' : '\u00a0')

  const forPanel = announcement.scope === 'panel' && announcement.text !== ''
  const panelStatus = forPanel
    ? { text: spoken, empty: false, tone: announcement.tone }
    : { text: '', empty: true, tone: 'info' }

  // Opening a panel starts with no message, so an old one is not shown as if it were new.
  const openPanel = useCallback(
    (spotId) => {
      announce('')
      setSelectedSpot(spotId)
    },
    [announce],
  )

  // A house can have several scenes; the tabs for them come with a later task, so the first one for now.
  const yardScene = yard?.scenes[0]
  const scene = manifest.scenes.find((s) => s.id === yardScene?.sceneId)

  // The spot whose design should settle in now: unlocked and on show, but its reveal has not
  // been marked yet. That is a spot that was just picked, or one whose reveal was cut short
  // by leaving the page. Not while a panel is open.
  const dueSpot =
    yardScene?.spots.find((spot) => spot.unlocked && !spot.revealed && spot.equipped && !handled.has(spot.spotId))
      ?.spotId ?? null
  const revealSpotId = selectedSpot || cooling ? null : dueSpot

  const finishReveal = useCallback(
    async (spotId) => {
      setHandled((previous) => new Set(previous).add(spotId))
      setCooling(true)
      requestAnimationFrame(() => requestAnimationFrame(() => setCooling(false)))
      const result = await markRevealed(spotId)
      if (result.ok) {
        setHandled((previous) => {
          const next = new Set(previous)
          next.delete(spotId)
          return next
        })
      }
    },
    [markRevealed],
  )

  // Focus goes back to the spot's hotspot when its panel closes. This runs after the page
  // behind the panel is no longer inert, so the hotspot can take it. On a phone the page
  // also scrolls the spot to the middle of the screen, where the reveal can be seen.
  const lastSpot = useRef(null)
  useEffect(() => {
    if (lastSpot.current && !selectedSpot) {
      const hotspot = hotspotOf(rootRef.current, lastSpot.current)
      hotspot?.focus({ preventScroll: true })
      if (window.matchMedia(PHONE).matches) {
        hotspot?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: scrollBehavior.current })
      }
    }
    lastSpot.current = selectedSpot
  }, [selectedSpot])

  // On a phone the sheet covers the lower part of the screen: scroll the page so the spot
  // sits in the part that is left, where a swap can be seen. (The section grows by the
  // sheet's height while it is open, so the page can scroll that far: see data-sheet.)
  useEffect(() => {
    if (!selectedSpot || !window.matchMedia(PHONE).matches) return undefined
    const frame = requestAnimationFrame(() => {
      const hotspot = hotspotOf(rootRef.current, selectedSpot)
      const sheet = rootRef.current?.querySelector('.yard-panel')
      if (!hotspot || !sheet) return
      const free = window.innerHeight - sheet.getBoundingClientRect().height
      const box = hotspot.getBoundingClientRect()
      const centre = box.top + box.height / 2
      if (centre > 0 && centre < free) return // already in sight
      window.scrollBy({ top: centre - free / 2, behavior: scrollBehavior.current })
    })
    return () => cancelAnimationFrame(frame)
  }, [selectedSpot])

  const closePanel = useCallback((spotId) => setSelectedSpot((current) => (current === spotId ? null : current)), [])

  const spotConfig = selectedSpot ? SPOT_BY_ID.get(selectedSpot) : null
  const yardSpot = yardScene?.spots.find((spot) => spot.spotId === selectedSpot)

  // The three things the panel can ask for. Each says what happened through the live region.
  const inPanel = { scope: 'panel' }
  const inPanelError = { scope: 'panel', tone: 'error' }

  async function pickDesign(optionId) {
    const result = await pick(spotConfig.id, optionId)
    if (result.ignored) return
    if (!result.ok) return announce(friendlyError(result.error), inPanelError)
    // The reveal plays on the scene, which the panel was covering, so the panel closes and the
    // message moves to the status line. Both in one go: the panel never shows it.
    closePanel(spotConfig.id)
    announce(`${designName(spotConfig, optionId)} is on show`)
  }

  async function buyDesign(optionId) {
    const result = await buy(optionId)
    if (result.ignored) return
    if (!result.ok) {
      return announce(friendlyError(result.error, { cost: OTHER_DESIGN_COST[spotConfig.house] }), inPanelError)
    }
    announce(`${designName(spotConfig, optionId)} is yours. Choose Use to show it`, inPanel)
  }

  async function useDesign(designRef) {
    const result = await equip(spotConfig.id, designRef)
    if (result.ignored) return
    if (!result.ok) return announce(friendlyError(result.error), inPanelError)
    announce(`${designName(spotConfig, designRef)} is on show`, inPanel)
  }

  let body
  if (loading) {
    body = (
      <div className="yard-note" role="status">
        <p>Loading your yard...</p>
      </div>
    )
  } else if (!yard) {
    body = (
      <div className="yard-note" role="status">
        <p>We could not load your yard. {describeError(game.error)}</p>
        <button type="button" onClick={() => refresh()}>
          Try again
        </button>
      </div>
    )
  } else if (scene) {
    body = (
      <Scene
        key={scene.id}
        scene={scene}
        manifest={manifest}
        placements={placements}
        yardScene={yardScene}
        onSpot={openPanel}
        paused={paused}
        revealSpotId={revealSpotId}
        onRevealDone={finishReveal}
      />
    )
  } else {
    body = (
      <div className="yard-note" role="status">
        <p>This house has no scene to show yet.</p>
      </div>
    )
  }

  const houseName = yard ? HOUSES.find((h) => h.id === yard.house)?.name : null
  const panelOpen = Boolean(spotConfig && yardSpot && me)

  return (
    <section className="exterior-game" aria-label="Yard" ref={rootRef} data-sheet={panelOpen ? 'open' : undefined}>
      {/* The page behind an open panel is inert: no taps, no Tab, hidden from screen readers. */}
      <div inert={panelOpen}>
        <h2>{houseName ? `${houseName} yard` : 'Your yard'}</h2>
        <div ref={sceneRef}>{body}</div>
      </div>

      {panelOpen && (
        <DesignPanel
          key={spotConfig.id}
          spot={spotConfig}
          yardSpot={yardSpot}
          me={me}
          optionsById={OPTIONS_BY_ID}
          busy={busy}
          status={panelStatus}
          onPick={pickDesign}
          onBuy={buyDesign}
          onEquip={useDesign}
          onClose={() => closePanel(spotConfig.id)}
        />
      )}

      {/* The polite live region for the page. While a panel is open its messages are shown and
          spoken inside the dialog instead (see DesignPanel), so each message has one voice. */}
      <p className="yard-live" aria-live="polite">
        {announcement.scope === 'page' ? spoken : ''}
      </p>
    </section>
  )
}
