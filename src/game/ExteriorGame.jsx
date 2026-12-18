import { useCallback, useEffect, useId, useRef, useState } from 'react'
import './game.css'
import manifest from '../../shared/exterior.manifest.json'
import placements from '../../shared/placements.json'
import { HOUSES, OTHER_DESIGN_COST, SCENES, SPOTS } from '../../shared/game.config.js'
import AiCreate from './AiCreate'
import DemoPanel from './DemoPanel'
import DesignPanel from './DesignPanel'
import FogView, { FogClear } from './FogView'
import Gallery from './Gallery'
import ReadyNotice from './ReadyNotice'
import { forgetFogCleared, hasClearedFog, markFogCleared } from './fogMemory'
import { HouseTabs, SceneChips } from './HouseTabs'
import Scene from './Scene'
import TopBar from './TopBar'
import { useReducedMotion } from './hooks/useReducedMotion'
import { useVisibilityPause } from './hooks/useVisibilityPause'
import { failedText, isRunning, shortId, stageText } from './aiText'
import { describeError, friendlyError, useApi } from './useApi'
import { useAiJob } from './useAiJob'

// The yard game. It loads as its own chunk (see App.jsx) when VITE_FEATURE_YARD=1.
// So far: the top bar, a tab for every house (a house the member has not reached is a fog
// view), scene chips for a house with several scenes, the scene with its hotspots, the design
// panel for a tapped spot (free pick, buy, swap), the reveal of a design settling in, the fog
// that lifts the first time a house's yard is seen, the demo panel, and the AI designs: the "Create a new
// one" panel (AiCreate), the glowing placeholder and the preview on the spot, a banner for a design that
// is being made or is ready while no panel is open, and the gallery. The rest comes later.
//
// The member's one AI job lives here (useAiJob), not in a panel, so it goes on when the panel is closed.

const SPOT_BY_ID = new Map(SPOTS.map((spot) => [spot.id, spot]))
const OPTIONS_BY_ID = new Map(manifest.options.map((option) => [option.id, option]))
const PHONE = '(max-width: 699px)'
const houseRank = (houseId) => HOUSES.findIndex((house) => house.id === houseId)
const houseNameOf = (houseId) => HOUSES.find((house) => house.id === houseId)?.name ?? houseId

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
  const { me, yard, pending, loading, fetching, busy, refresh, show } = game
  const { pick, buy, equip, act, markRevealed } = game
  const idPrefix = useId()
  const panelId = `${idPrefix}-panel`
  const tabIdOf = (houseId) => `${idPrefix}-tab-${houseId}`

  // The house tab on show. It starts as the member's own house. Moving into a higher house does not
  // take the view there: the member stays where they were looking (the spot they just unlocked is
  // there), and the new house's tab says "New". Only a house they have dropped out of is let go: it is
  // fog now, so the view goes to their own house. (Set while rendering, the way React asks for a
  // state that follows another.)
  const [viewHouse, setViewHouse] = useState(null)
  const [lastHouse, setLastHouse] = useState(null)
  // The scene chosen for each house with several scenes (the first one until chosen).
  const [chosenScenes, setChosenScenes] = useState({})
  // The house whose fog is lifting right now, and the last house whose fog was started (see below).
  const [fogHouse, setFogHouse] = useState(null)
  const [fogSeen, setFogSeen] = useState(null)
  if (me && me.house !== lastHouse) {
    setLastHouse(me.house)
    setViewHouse((current) => (current !== null && houseRank(current) <= houseRank(me.house) ? current : me.house))
    setFogHouse(null)
  }

  const [selectedSpot, setSelectedSpot] = useState(null)
  // What the spot's panel shows: its designs, or the AI "Create a new one" panel.
  const [panelMode, setPanelMode] = useState('designs')
  const [galleryOpen, setGalleryOpen] = useState(false)
  const galleryButton = useRef(null)
  // The "your design is ready" pop-up: the job it is about ({ jobId, spotId, publicId, thumb, freeRetry }), or null.
  const [readyNotice, setReadyNotice] = useState(null)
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

  // What is open, read when a job ends (it can end while any dialog is open, or none). Written after
  // each render, from what is really drawn (see `panelOpen` below), not from what was asked for.
  const open = useRef({ spot: null, mode: 'designs', gallery: false })

  // The job has ended: the points were charged or came back, so the member and the yard are fetched
  // again. A ready design is told by the pop-up, wherever the member is (it is read out when it opens).
  // A failure is told to whoever is looking: the AI panel says it itself (its live region), another
  // dialog or the page says it here.
  const afterAiJob = (view) => {
    refresh()
    if (view.status === 'ready') {
      setReadyNotice({
        jobId: view.jobId,
        spotId: view.spotId,
        publicId: view.design?.publicId ?? view.publicId,
        thumb: view.design?.files?.thumb,
        freeRetry: view.freeRetryAvailable,
      })
      return
    }
    const here = open.current
    if (here.spot === view.spotId && here.mode === 'create') return
    const scope = here.spot || here.gallery ? 'panel' : 'page'
    announce(failedText(view), { scope, tone: 'error' })
    ai.dismiss() // the message is all there is to say
  }
  const ai = useAiJob({ onSettled: afterAiJob })
  const aiJob = ai.job
  const clearAiError = ai.clearError
  // For the callbacks that must not change with the job (the demo panel's).
  const dismissAi = useRef(null)
  useEffect(() => {
    dismissAi.current = ai.dismiss
  })

  // The spots of the scene on show (set after each render): a spot that is not on show cannot be opened.
  const onShowSpots = useRef(new Set())

  // Opening a panel starts with no message, so an old one is not shown as if it were new.
  // The member is fetched again, so a balance that has changed elsewhere (a demo order, another
  // tab) is not what a Buy button is judged by. A spot is only opened when it is on show. The panel
  // starts with the spot's designs: a design being made or ready for the spot shows in its "Create"
  // entry and in the banner (which opens the AI panel itself), so the other designs stay in reach.
  const openPanel = useCallback(
    (spotId) => {
      if (!onShowSpots.current.has(spotId)) return
      announce('')
      setGalleryOpen(false)
      setPanelMode('designs')
      setSelectedSpot(spotId)
      refresh()
    },
    [announce, refresh],
  )

  // What is on show: the member's house tab, as a yard they can decorate or as fog.
  const foggy = viewHouse !== null && me !== null && houseRank(viewHouse) > houseRank(me.house)
  const yardShown = Boolean(yard && !foggy && yard.house === viewHouse)
  // A house can have several scenes (chips choose between them); the first one until chosen.
  const houseScenes = SCENES.filter((s) => s.house === viewHouse)
  const sceneId = chosenScenes[viewHouse] ?? houseScenes[0]?.id
  const yardScene = yardShown ? (yard.scenes.find((s) => s.sceneId === sceneId) ?? yard.scenes[0]) : null
  const scene = manifest.scenes.find((s) => s.id === yardScene?.sceneId)
  useEffect(() => {
    onShowSpots.current = new Set(yardScene?.spots.map((spot) => spot.spotId))
  })
  // Houses (not the one on show) that are new to the member, or have a spot unlocked and not yet shown:
  // their tab says so. A house is new until its yard has been seen once after moving in (the fog that
  // lifts then is the mark, see fogMemory.js).
  const freshHouses = new Set()
  if (me) {
    for (const house of HOUSES) {
      if (house.id === viewHouse || houseRank(house.id) > houseRank(me.house)) continue
      if ((pending[house.id]?.length ?? 0) > 0 || !hasClearedFog(house.id)) freshHouses.add(house.id)
    }
  }
  // Scenes (not the one on show) that have a spot unlocked and not yet shown.
  const freshScenes = new Set()
  if (yardShown) {
    for (const s of yard.scenes) {
      if (s !== yardScene && s.spots.some((spot) => yard.newSpots.includes(spot.spotId))) freshScenes.add(s.sceneId)
    }
  }

  // A spot picked for a panel that is not on show (the house or the scene was changed, or its yard
  // has not come yet and never will) must not wait in the background and pop its panel open when
  // that yard comes back. Once the yard on show is known and does not have the spot, it is let go.
  if (selectedSpot !== null && yardScene && !yardScene.spots.some((spot) => spot.spotId === selectedSpot)) {
    setSelectedSpot(null)
  }

  // The spot whose design should settle in now: unlocked and on show, but its reveal has not
  // been marked yet. That is a spot that was just picked, or one whose reveal was cut short
  // by leaving the page. Not while a panel is open.
  const dueSpot =
    yardScene?.spots.find((spot) => spot.unlocked && !spot.revealed && spot.equipped && !handled.has(spot.spotId))
      ?.spotId ?? null
  const revealSpotId = selectedSpot || cooling || readyNotice ? null : dueSpot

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
  }, [selectedSpot, panelMode])

  const closePanel = useCallback((spotId) => setSelectedSpot((current) => (current === spotId ? null : current)), [])

  const spotConfig = selectedSpot ? SPOT_BY_ID.get(selectedSpot) : null
  const yardSpot = yardScene?.spots.find((spot) => spot.spotId === selectedSpot)
  // A panel is open only when its spot is on show: this, not `selectedSpot`, says where a message can be read.
  const panelOpen = Boolean(spotConfig && yardSpot && me)
  useEffect(() => {
    open.current = { spot: panelOpen ? selectedSpot : null, mode: panelMode, gallery: galleryOpen }
  })

  // The three things the panel can ask for. Each says what happened through the live region:
  // inside the panel while it is still open, else (it was closed while the request was under
  // way) on the page's status line, so the answer is not lost.
  const openSpot = useRef(null)
  useEffect(() => {
    openSpot.current = panelOpen ? selectedSpot : null
  })
  const say = (spotId, text, tone = 'info') =>
    announce(text, { scope: openSpot.current === spotId ? 'panel' : 'page', tone })

  // The AI panel's three intents. Each answers { ok, ... } and the panel shows a refusal itself.
  async function createAi(chips) {
    const result = await ai.create(spotConfig.id, chips)
    if (result.ok) refresh() // the held points show
    return result
  }

  async function retryAi(job, chips) {
    const result = await ai.retry(job, chips)
    if (result.ok) refresh()
    return result
  }

  // Keep = put the ready design on show (the server logs ai_keep). The panel closes, and the
  // yard keeps drawing the same picture, now as the spot's own design.
  async function keepAi(job) {
    const result = await equip(job.spotId, job.design.ref)
    if (result.ignored) return result
    if (!result.ok) return { ok: false, text: friendlyError(result.error) }
    ai.dismiss()
    closePanel(job.spotId)
    announce(`Your new design ${shortId(job.design.publicId)} is on show`)
    return { ok: true }
  }

  // Closing the AI panel ends the preview, and nothing more: a design that is still being made carries on,
  // and a ready one waits for its Keep or free retry (the banner says so and reopens it, even after a
  // reload). A failed job has said its piece, so it goes.
  function closeAi() {
    if (aiJob?.status === 'failed' && aiJob.spotId === spotConfig.id) ai.dismiss()
    closePanel(spotConfig.id)
  }

  function backFromAi() {
    if (aiJob?.status === 'failed' && aiJob.spotId === spotConfig.id) ai.dismiss()
    setPanelMode('designs')
  }

  // What the gallery asks for: a design in the yard, or hidden. They change designs, perhaps of a house that
  // is not on show, so the answer is not drawn: the yard on show is fetched again instead (act).
  const describeItem = (item) =>
    item.kind === 'ai' ? `AI design ${shortId(item.publicId)}` : (OPTIONS_BY_ID.get(item.id)?.name ?? 'Your design')

  async function useFromGallery(item) {
    const result = await act('/api/yard/equip', { spotId: item.spotId, designRef: item.id })
    if (result.ignored) return result
    if (!result.ok) {
      announce(friendlyError(result.error), { scope: 'panel', tone: 'error' })
      return result
    }
    announce(`${describeItem(item)} is on show in ${SPOT_BY_ID.get(item.spotId)?.label ?? 'your yard'}`, { scope: 'panel' })
    return result
  }

  async function hideFromGallery(item) {
    const result = await act(`/api/gallery/${encodeURIComponent(item.id)}/hide`)
    if (result.ignored) return result
    if (!result.ok) {
      announce(friendlyError(result.error), { scope: 'panel', tone: 'error' })
      return result
    }
    if (aiJob?.design?.ref === item.id) ai.dismiss()
    announce(`${describeItem(item)} is hidden. It is no longer in your yard or your gallery.`, { scope: 'panel' })
    return result
  }

  function openGallery() {
    announce('')
    setSelectedSpot(null)
    setGalleryOpen(true)
  }

  // Focus goes back to the Gallery button when the gallery closes.
  const wasGalleryOpen = useRef(false)
  useEffect(() => {
    if (wasGalleryOpen.current && !galleryOpen) galleryButton.current?.focus()
    wasGalleryOpen.current = galleryOpen
  }, [galleryOpen])

  async function pickDesign(optionId) {
    const result = await pick(spotConfig.id, optionId)
    if (result.ignored) return
    if (!result.ok) return say(spotConfig.id, friendlyError(result.error), 'error')
    // The reveal plays on the scene, which the panel was covering, so the panel closes and the
    // message moves to the status line. Both in one go: the panel never shows it.
    closePanel(spotConfig.id)
    announce(`${designName(spotConfig, optionId)} is on show`)
  }

  async function buyDesign(optionId) {
    const result = await buy(optionId)
    if (result.ignored) return
    if (!result.ok) {
      return say(spotConfig.id, friendlyError(result.error, { cost: OTHER_DESIGN_COST[spotConfig.house] }), 'error')
    }
    say(spotConfig.id, `${designName(spotConfig, optionId)} is yours. Choose Use to show it`)
  }

  async function useDesign(designRef) {
    const result = await equip(spotConfig.id, designRef)
    if (result.ignored) return
    if (!result.ok) return say(spotConfig.id, friendlyError(result.error), 'error')
    say(spotConfig.id, `${designName(spotConfig, designRef)} is on show`)
  }

  // The first time the member sees a house's yard after moving in, the fog over it lifts. It is
  // remembered per house in this browser (fogMemory.js), marked as soon as it starts so it is
  // once and no more (`fogSeen` also keeps it from starting again if the browser will not save
  // the mark). With reduced motion it is not drawn, only marked.
  const fogDue = yardShown && !reducedMotion && !hasClearedFog(yard.house) ? yard.house : null
  if (fogDue !== null && fogDue !== fogSeen) {
    setFogSeen(fogDue)
    setFogHouse(fogDue)
  }
  useEffect(() => {
    if (fogHouse !== null) markFogCleared(fogHouse)
  }, [fogHouse])
  useEffect(() => {
    if (yardShown && reducedMotion && !hasClearedFog(yard.house)) markFogCleared(yard.house)
  }, [yardShown, yard, reducedMotion])

  // The yard held by the hook can be of another house than the tab (answers that arrived out of
  // order, or a member who moved house while a change was under way): when nothing is on its
  // way, ask for the tab's yard. Not after a failure (the note offers "Try again"), or a server
  // that keeps failing would be asked again and again.
  const wantsYard = me !== null && viewHouse !== null && yard !== null && !foggy && yard.house !== viewHouse
  useEffect(() => {
    if (wantsYard && !fetching && !game.error) show(viewHouse)
  }, [wantsYard, fetching, game.error, viewHouse, show])

  function selectHouse(houseId) {
    setSelectedSpot(null)
    setViewHouse(houseId)
    setFogHouse(null)
    if (houseRank(houseId) <= houseRank(me.house)) show(houseId) // a house to decorate: its yard
  }

  // The banner's button: take the member to the spot of their AI design, as if they had tapped its house
  // tab and its scene chip, then open the AI panel there. It waits for the yard to come when the spot is in
  // another house (the render guard above lets the spot go if it never comes).
  function showAiSpot() {
    const spot = SPOT_BY_ID.get(aiJob?.spotId)
    if (!spot || houseRank(spot.house) > houseRank(me.house)) return
    announce('')
    clearAiError()
    setGalleryOpen(false)
    if (spot.house !== viewHouse) selectHouse(spot.house)
    setChosenScenes((previous) => ({ ...previous, [spot.house]: spot.scene }))
    setPanelMode('create')
    setSelectedSpot(spot.id)
  }

  // OK on the pop-up: take the member to the design, where Keep and the free retry are.
  function acknowledgeReady() {
    const notice = readyNotice
    setReadyNotice(null)
    if (aiJob?.status === 'ready' && aiJob.jobId === notice?.jobId) showAiSpot()
  }

  // After a demo action: fetch the member and the yard again and say what happened, with
  // what the action opened up (the server does not list unlocks, so they are found by
  // comparing the spots that wait for their first look before and after) and a house move.
  const latest = useRef({ me: null, yard: null, pending: {} })
  useEffect(() => {
    latest.current = { me, yard, pending }
  })

  const afterDemo = useCallback(
    async (summary, { reset = false } = {}) => {
      const before = latest.current
      const fresh = await refresh()
      if (reset) {
        // Forgotten only now: the member is back in the first house, and the yard that was on
        // show (a higher house) must not see its fog come back for a moment.
        forgetFogCleared()
        dismissAi.current?.() // the reset wiped the member's jobs and AI designs
        setReadyNotice(null)
        setHandled(new Set())
        setChosenScenes({})
        setFogHouse(null)
        setFogSeen(null)
      }
      if (!fresh) return announce(`${summary}. The screen could not be refreshed: try again.`, { tone: 'error' })

      const parts = [`${summary}.`]
      if (before.me && fresh.me.house !== before.me.house) {
        const name = houseNameOf(fresh.me.house)
        parts.push(
          houseRank(fresh.me.house) > houseRank(before.me.house)
            ? `You moved into the ${name}!`
            : `You are back in the ${name}.`,
        )
      }
      // Spots that wait for their first look now and did not before, house by house: the one
      // on show first, then the others (their tab says "New").
      const houses = HOUSES.filter((house) => houseRank(house.id) <= houseRank(fresh.me.house)).map((house) => house.id)
      houses.sort((a, b) => Number(b === fresh.yard.house) - Number(a === fresh.yard.house))
      for (const houseId of houses) {
        const known = new Set(before.pending[houseId] ?? [])
        const opened = (fresh.pending[houseId] ?? before.pending[houseId] ?? [])
          .filter((spotId) => !known.has(spotId))
          .map((id) => SPOT_BY_ID.get(id)?.label ?? id)
        if (opened.length === 0) continue
        const list = opened.length > 1 ? `${opened.slice(0, -1).join(', ')} and ${opened.at(-1)}` : opened[0]
        const noun = opened.length > 1 ? 'New spots' : 'New spot'
        if (houseId === fresh.yard.house) {
          parts.push(`${noun} ready: ${list}. Tap ${opened.length > 1 ? 'one' : 'it'} to pick a design.`)
        } else {
          const name = houseNameOf(houseId)
          parts.push(`${noun} ready in the ${name}: ${list}. Open the ${name} tab to pick a design.`)
        }
      }
      announce(parts.join(' '))
    },
    [announce, refresh],
  )

  const houseName = viewHouse ? houseNameOf(viewHouse) : null

  // A ready design is drawn on its spot, in place of what is on show, while its AI panel is open.
  const previewing = Boolean(
    aiJob?.status === 'ready' && aiJob.design && panelMode === 'create' && selectedSpot === aiJob.spotId,
  )
  const aiPreview = previewing ? { spotId: aiJob.spotId, ref: aiJob.design.ref, files: aiJob.design.files } : null

  let body
  if (loading) {
    body = (
      <div className="yard-note" role="status">
        <p>Loading your yard...</p>
      </div>
    )
  } else if (!yard || !me) {
    body = (
      <div className="yard-note" role="status">
        <p>We could not load your yard. {describeError(game.error)}</p>
        <button type="button" onClick={() => refresh()}>
          Try again
        </button>
      </div>
    )
  } else if (foggy) {
    body = <FogView house={viewHouse} me={me} />
  } else if (!yardShown) {
    // Another house's yard was asked for and has not arrived (or could not).
    body = (
      <div className="yard-note" role="status">
        <p>{game.error ? `We could not load that yard. ${describeError(game.error)}` : 'Loading the yard...'}</p>
        {game.error && (
          <button type="button" onClick={() => show(viewHouse)}>
            Try again
          </button>
        )}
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
        aiPreview={aiPreview}
        waitingSpotId={ai.running ? aiJob.spotId : null}
      />
    )
  } else {
    body = (
      <div className="yard-note" role="status">
        <p>This house has no scene to show yet.</p>
      </div>
    )
  }

  const dialogOpen = panelOpen || (galleryOpen && Boolean(me))
  // Nothing behind the pop-up can be reached: not the page, not the panels (see useDialog), not the demo panel.
  const covered = dialogOpen || readyNotice !== null
  const ready = Boolean(me && yard && viewHouse)

  // What the AI job means for the open spot's "Create" entry.
  let aiState = 'idle'
  if (aiJob && isRunning(aiJob)) aiState = aiJob.spotId === selectedSpot ? 'running' : 'elsewhere'
  else if (aiJob?.status === 'ready' && aiJob.spotId === selectedSpot) aiState = 'ready'

  // The banner under the yard: a design that is being made, or is ready, while its AI panel is not open.
  const bannerSpot = aiJob ? SPOT_BY_ID.get(aiJob.spotId) : null
  const showBanner =
    ready && bannerSpot && (isRunning(aiJob) || aiJob.status === 'ready') && !(panelOpen && panelMode === 'create' && selectedSpot === aiJob.spotId)

  return (
    <section className="exterior-game" aria-label="Yard" ref={rootRef} data-sheet={dialogOpen ? 'open' : undefined}>
      {/* The page behind an open panel is inert: no taps, no Tab, hidden from screen readers. */}
      <div inert={covered}>
        <div className="yard-head">
          <h2>{houseName ? `${houseName} yard` : 'Your yard'}</h2>
          {ready && (
            <button type="button" className="yard-gallery-button" ref={galleryButton} onClick={openGallery}>
              <span aria-hidden="true">✨</span> Gallery
            </button>
          )}
        </div>
        {ready && <TopBar me={me} yard={yard} />}
        {ready && (
          <HouseTabs
            tabIdOf={tabIdOf}
            panelId={panelId}
            selected={viewHouse}
            myHouse={me.house}
            fresh={freshHouses}
            onSelect={selectHouse}
          />
        )}
        <div id={panelId} {...(ready && { role: 'tabpanel', 'aria-labelledby': tabIdOf(viewHouse) })}>
          {yardShown && houseScenes.length > 1 && (
            <SceneChips
              houseName={houseName}
              scenes={houseScenes}
              activeId={yardScene?.sceneId}
              fresh={freshScenes}
              onSelect={(id) => {
                setSelectedSpot(null)
                setChosenScenes((previous) => ({ ...previous, [viewHouse]: id }))
              }}
            />
          )}
          <div className="yard-frame" ref={sceneRef}>
            {body}
            {yardShown && fogHouse === viewHouse && <FogClear paused={paused} onDone={() => setFogHouse(null)} />}
          </div>
          {showBanner && (
            <div className="yard-ai-banner" data-state={aiJob.status === 'ready' ? 'ready' : 'running'}>
              <p>
                {aiJob.status === 'ready'
                  ? `✨ Your new design for ${bannerSpot.label} is ready.`
                  : `✨ A new design for ${bannerSpot.label} is being made. ${stageText(aiJob.status)}`}
              </p>
              <span className="yard-ai-banner-actions">
                <button type="button" className="yard-action" onClick={showAiSpot}>
                  {aiJob.status === 'ready' ? 'See it' : 'See how it is going'}
                </button>
                {aiJob.status === 'ready' && (
                  <button type="button" className="yard-action" onClick={ai.snooze}>
                    Not now
                  </button>
                )}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* The panels, made inert while the pop-up is over them. */}
      <div inert={readyNotice !== null}>
        {panelOpen && panelMode === 'designs' && (
          <DesignPanel
            key={spotConfig.id}
            spot={spotConfig}
            yardSpot={yardSpot}
            me={me}
            optionsById={OPTIONS_BY_ID}
            busy={busy}
            status={panelStatus}
            aiState={aiState}
            onPick={pickDesign}
            onBuy={buyDesign}
            onEquip={useDesign}
            onCreate={() => {
              clearAiError()
              setPanelMode('create')
            }}
            onClose={() => closePanel(spotConfig.id)}
          />
        )}

        {panelOpen && panelMode === 'create' && (
          <AiCreate
            key={spotConfig.id}
            spot={spotConfig}
            me={me}
            ai={ai}
            onCreate={createAi}
            onRetry={retryAi}
            onKeep={keepAi}
            onBack={backFromAi}
            onClose={closeAi}
          />
        )}

        {galleryOpen && me && (
          <Gallery
            me={me}
            job={aiJob}
            busy={busy}
            status={panelStatus}
            onUse={useFromGallery}
            onHide={hideFromGallery}
            onClose={() => setGalleryOpen(false)}
          />
        )}
      </div>

      {/* The polite live region for the page. While a panel is open its messages are shown and
          spoken inside the dialog instead (see DesignPanel), so each message has one voice. */}
      <p className="yard-live" aria-live="polite" data-tone={announcement.scope === 'page' ? announcement.tone : undefined}>
        {announcement.scope === 'page' ? spoken : ''}
      </p>

      <DemoPanel inert={covered} onChanged={afterDemo} announce={announce} />

      {readyNotice && (
        <ReadyNotice
          spotLabel={SPOT_BY_ID.get(readyNotice.spotId)?.label ?? 'yard'}
          publicId={readyNotice.publicId}
          thumb={readyNotice.thumb}
          freeRetry={readyNotice.freeRetry}
          onOk={acknowledgeReady}
        />
      )}
    </section>
  )
}
