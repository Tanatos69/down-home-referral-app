import { useEffect, useRef, useState } from 'react'
import { AMBIENT, REVEAL, SCENE_CANVAS, SCENES, SPOTS, SWAP_HOTSPOT } from '../../shared/game.config.js'
import Reveal from './Reveal'
import { useReducedMotion } from './hooks/useReducedMotion'

// One scene of the yard: the base picture, the designs the member has on show, a little
// ambient motion, a paper-grain overlay, and a <button> hotspot for every spot.
//
// Everything is placed in scene pixels (the 1536x1024 picture) as percentages of the stage,
// so it scales with the stage. See shared/game.config.js (SCENE_CANVAS) and
// shared/placements.json.
//
// A member's AI design is a full-canvas layer (1536x1024, transparent): it is drawn at the scene's
// origin at the scene's width, stacked like the others, not at a placement. The yard gives it with
// the spot (`spot.aiDesigns`, matched by the spot's `equipped` ref). Two props bring the AI screens
// onto the scene: `aiPreview` ({ spotId, ref, files }) draws a design that is not on show yet, in
// place of the one that is (a ready job, until it is kept or closed), and `waitingSpotId` puts a soft
// glowing placeholder on the spot while its design is being made (one ambient loop: opacity only).
//
// While `revealSpotId` is set, that spot's design settles in (the reveal): its layer eases in,
// dust rises at its foot (<Reveal>), and the stage pushes in a little towards it. All of it is
// transform and opacity in CSS (game.css, "The reveal"); <Reveal> keeps the time and calls
// onRevealDone(spotId) when it is over or skipped.

const SPOT_BY_ID = new Map(SPOTS.map((spot) => [spot.id, spot]))
const pct = (value, total) => `${(value / total) * 100}%`

// A design picture: AVIF with a WebP fallback, each in two sizes. The width descriptors are
// the files' real widths (the 1536 file is the crop itself; the 1024 file is it scaled).
function Art({ option, sizes, className, style }) {
  const { files, crop } = option
  const mediumW = Math.round((crop.w * SCENE_CANVAS.mediumW) / SCENE_CANVAS.w)
  const srcSet = (kind) => `${files[`${kind}1024`]} ${mediumW}w, ${files[`${kind}1536`]} ${crop.w}w`
  return (
    <picture className={className} style={style}>
      <source type="image/avif" srcSet={srcSet('avif')} sizes={sizes} />
      <img src={files.webp1536} srcSet={srcSet('webp')} sizes={sizes} alt="" draggable={false} decoding="async" />
    </picture>
  )
}

// An AI design picture: the full-canvas WebP in its two sizes (1024 and 1536 px wide).
function AiArt({ files, sizes, className, style }) {
  const srcSet = `${files.webp1024} ${SCENE_CANVAS.mediumW}w, ${files.webp1536} ${SCENE_CANVAS.w}w`
  return (
    <picture className={className} style={style}>
      <img src={files.webp1536} srcSet={srcSet} sizes={sizes} alt="" draggable={false} decoding="async" />
    </picture>
  )
}

function LockIcon() {
  return (
    <svg className="yard-lock" width="10" height="12" viewBox="0 0 10 12" aria-hidden="true" focusable="false">
      <path d="M2.5 5V3.5a2.5 2.5 0 0 1 5 0V5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <rect x="1" y="5" width="8" height="6.5" rx="1.5" fill="currentColor" />
    </svg>
  )
}

// The loops this scene runs, in the order they matter. Never more than AMBIENT.maxLoops, and `reserved`
// of those places are kept for loops that are not listed here (the AI placeholder's glow).
function ambientLoops(sceneId, swayingSpotIds, reserved = 0) {
  const loops = []
  for (let n = 1; n <= (AMBIENT.clouds[sceneId] ?? 0); n += 1) loops.push({ kind: 'cloud', n })
  if (AMBIENT.shimmer[sceneId]) loops.push({ kind: 'shimmer', box: AMBIENT.shimmer[sceneId] })
  for (const spotId of swayingSpotIds) loops.push({ kind: 'sway', spotId })
  return loops.slice(0, AMBIENT.maxLoops - reserved)
}

// Where an option is drawn, {x, y, w} in scene pixels: its saved placement, else its crop.
const placementOf = (placements, option) =>
  placements.options?.[option.id] ?? { x: option.crop.x, y: option.crop.y, w: option.crop.w }

// Where a spot's hotspot sits, as {x, y, w, h} in scene pixels: the picture that is on
// show, else the spot's first design. A swap spot is a box in the middle of the scene.
function hotspotBox(spot, shown, firstOption, placements) {
  if (spot.mode === 'swap') {
    const w = SCENE_CANVAS.w * SWAP_HOTSPOT
    const h = SCENE_CANVAS.h * SWAP_HOTSPOT
    return { x: (SCENE_CANVAS.w - w) / 2, y: (SCENE_CANVAS.h - h) / 2, w, h }
  }
  const option = shown ?? firstOption
  if (!option) return { x: SCENE_CANVAS.w * 0.4, y: SCENE_CANVAS.h * 0.4, w: SCENE_CANVAS.w * 0.2, h: SCENE_CANVAS.h * 0.2 }
  const placed = placementOf(placements, option)
  return { x: placed.x, y: placed.y, w: placed.w, h: (placed.w * option.crop.h) / option.crop.w }
}

function hotspotLabel(spot, config, shown, waiting) {
  if (!spot.unlocked) return `${config.label}: locked, ${config.cost} blooms`
  if (waiting) return `${config.label}: a new design is being painted`
  if (spot.equipped) return `${config.label}: ${shown?.name ?? 'Your design'}`
  return `${config.label}: empty, pick a design`
}

export default function Scene({
  scene,
  manifest,
  placements,
  yardScene,
  onSpot,
  paused,
  revealSpotId = null,
  onRevealDone,
  aiPreview = null,
  waitingSpotId = null,
}) {
  const reducedMotion = useReducedMotion()
  const still = paused || reducedMotion
  const viewportRef = useRef(null)
  const stageRef = useRef(null)
  const [stageWidth, setStageWidth] = useState(0)

  const optionsById = new Map(manifest.options.map((option) => [option.id, option]))

  // What is on show: a standard design from the manifest, or an AI design from the spot's own list.
  // The preview of a ready job takes the place of what is on show in its spot.
  const layers = []
  let swapOption = null
  let swapSpotId = null
  for (const spot of yardScene.spots) {
    if (aiPreview && aiPreview.spotId === spot.spotId) {
      layers.push({ spotId: spot.spotId, ai: aiPreview, fresh: true })
      continue
    }
    const option = spot.equipped ? optionsById.get(spot.equipped) : null
    if (!option) {
      const ai = spot.equipped ? spot.aiDesigns?.find((design) => design.ref === spot.equipped) : null
      if (ai) layers.push({ spotId: spot.spotId, ai, fresh: false })
      continue
    }
    if (option.mode === 'swap') {
      swapOption = option
      swapSpotId = spot.spotId
    } else layers.push({ spotId: spot.spotId, option })
  }

  // One hotspot per spot, in config order (that is the Tab order).
  const hotspots = []
  for (const spot of yardScene.spots) {
    const config = SPOT_BY_ID.get(spot.spotId)
    if (!config) continue
    const shown = spot.equipped ? (optionsById.get(spot.equipped) ?? null) : null
    hotspots.push({ spot, config, shown, box: hotspotBox(config, shown, optionsById.get(`${config.id}-1`), placements) })
  }
  // Where hotspots overlap (a wide flower bed over a path), the smaller one goes on top so
  // it can still be tapped. z-index, not DOM order, so the Tab order stays as it is.
  const byArea = [...hotspots].sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)
  const stacking = new Map(byArea.map(({ spot }, rank) => [spot.spotId, rank + 1]))

  const revealing = hotspots.find(({ spot }) => spot.spotId === revealSpotId) ?? null
  const waiting = hotspots.find(({ spot }) => spot.spotId === waitingSpotId) ?? null
  // Nothing moves under reduced motion: <Reveal> then ends the reveal at once.
  const animateReveal = revealing !== null && !reducedMotion

  const swayable = new Set(AMBIENT.swaySpots)
  // An AI layer is the whole canvas, so a sway about its bottom middle would swing the whole picture:
  // it stands still.
  const loops = ambientLoops(
    scene.id,
    layers.filter((layer) => swayable.has(layer.spotId) && !layer.ai).map((layer) => layer.spotId),
    waiting ? 1 : 0,
  )
  const swaying = new Set(loops.filter((loop) => loop.kind === 'sway').map((loop) => loop.spotId))
  const clouds = loops.filter((loop) => loop.kind === 'cloud')
  const shimmer = loops.find((loop) => loop.kind === 'shimmer')

  // The stage's width in CSS pixels, so `sizes` lets the browser pick the right file.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver((entries) => setStageWidth(Math.round(entries[entries.length - 1].contentRect.width)))
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  // On a phone the stage is wider than the screen: start in the middle.
  useEffect(() => {
    const viewport = viewportRef.current
    if (viewport && viewport.scrollWidth > viewport.clientWidth) {
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2
    }
  }, [scene.id])

  const sizesFor = (widthInScene) =>
    stageWidth > 0
      ? `${Math.max(1, Math.round((stageWidth * widthInScene) / SCENE_CANVAS.w))}px`
      : `${(widthInScene / SCENE_CANVAS.w) * 100}vw`

  // Scrolls the tapped hotspot to the middle of the screen (only when the stage pans).
  function centreOn(target) {
    const viewport = viewportRef.current
    if (!viewport || viewport.scrollWidth <= viewport.clientWidth) return
    const box = target.getBoundingClientRect()
    const view = viewport.getBoundingClientRect()
    const left = viewport.scrollLeft + (box.left + box.width / 2) - (view.left + view.width / 2)
    viewport.scrollTo({ left, behavior: reducedMotion ? 'auto' : 'smooth' })
  }

  const sceneLabel = SCENES.find((s) => s.id === scene.id)?.label ?? scene.id

  return (
    <div className="yard-viewport" ref={viewportRef}>
      <div
        className={`yard-stage${still ? ' yard-stage--still' : ''}${animateReveal ? ' yard-stage--push yard-reveal-anim' : ''}`}
        ref={stageRef}
        role="group"
        aria-label={`Yard scene: ${sceneLabel}`}
        style={{
          aspectRatio: `${SCENE_CANVAS.w} / ${SCENE_CANVAS.h}`,
          '--scene-ratio': SCENE_CANVAS.w / SCENE_CANVAS.h,
          ...(animateReveal && {
            '--reveal-ms': `${REVEAL.ms}ms`,
            '--reveal-push': REVEAL.pushScale,
            '--push-x': pct(revealing.box.x + revealing.box.w / 2, SCENE_CANVAS.w),
            '--push-y': pct(revealing.box.y + revealing.box.h / 2, SCENE_CANVAS.h),
          }),
        }}
      >
        {clouds.length > 0 && (
          <div className="yard-sky" aria-hidden="true">
            {clouds.map((cloud) => (
              <div key={cloud.n} className={`yard-cloud yard-cloud--${cloud.n} yard-loop`} />
            ))}
          </div>
        )}

        {swapOption ? (
          <Art
            key={swapOption.id}
            option={swapOption}
            sizes={sizesFor(SCENE_CANVAS.w)}
            className={`yard-base${animateReveal && revealSpotId === swapSpotId ? ' yard-base--reveal yard-reveal-anim' : ''}`}
          />
        ) : (
          <picture className="yard-base">
            <source type="image/avif" srcSet={scene.base.avif} />
            <img src={scene.base.webp} alt="" draggable={false} decoding="async" />
          </picture>
        )}

        {shimmer && (
          <div
            className="yard-shimmer"
            aria-hidden="true"
            style={{
              left: pct(shimmer.box.x, SCENE_CANVAS.w),
              top: pct(shimmer.box.y, SCENE_CANVAS.h),
              width: pct(shimmer.box.w, SCENE_CANVAS.w),
              height: pct(shimmer.box.h, SCENE_CANVAS.h),
            }}
          >
            <div className="yard-shimmer-band yard-loop" />
          </div>
        )}

        {layers.map(({ spotId, option, ai, fresh }) => {
          if (ai) {
            return (
              <AiArt
                key={ai.ref}
                files={ai.files}
                sizes={sizesFor(SCENE_CANVAS.w)}
                className={`yard-layer yard-layer--ai${fresh ? ' yard-layer--fresh' : ''}`}
                style={{ left: 0, top: 0, width: '100%' }}
              />
            )
          }
          const placed = placementOf(placements, option)
          // A layer that is being revealed does not sway: both would animate its transform.
          const classes =
            animateReveal && spotId === revealSpotId
              ? ' yard-layer--reveal yard-reveal-anim'
              : swaying.has(spotId)
                ? ' yard-layer--sway yard-loop'
                : ''
          return (
            <Art
              key={option.id}
              option={option}
              sizes={sizesFor(placed.w)}
              className={`yard-layer${classes}`}
              style={{
                left: pct(placed.x, SCENE_CANVAS.w),
                top: pct(placed.y, SCENE_CANVAS.h),
                width: pct(placed.w, SCENE_CANVAS.w),
              }}
            />
          )
        })}

        {waiting && (
          <div
            className="yard-ai-glow yard-loop"
            aria-hidden="true"
            style={{
              left: pct(waiting.box.x, SCENE_CANVAS.w),
              top: pct(waiting.box.y, SCENE_CANVAS.h),
              width: pct(waiting.box.w, SCENE_CANVAS.w),
              height: pct(waiting.box.h, SCENE_CANVAS.h),
            }}
          >
            <span className="yard-ai-glow-mark">✨</span>
          </div>
        )}

        {revealing && (
          <Reveal key={revealSpotId} spotId={revealSpotId} box={revealing.box} paused={still} onDone={onRevealDone} />
        )}

        <div className="yard-grain" aria-hidden="true" />

        {hotspots.map(({ spot, config, shown, box }) => {
          const state = !spot.unlocked ? 'locked' : spot.equipped ? 'equipped' : 'empty'
          return (
            <button
              key={spot.spotId}
              type="button"
              className="yard-hotspot"
              data-state={state}
              data-spot-id={spot.spotId}
              aria-label={hotspotLabel(spot, config, shown, spot.spotId === waitingSpotId)}
              style={{
                left: pct(box.x + box.w / 2, SCENE_CANVAS.w),
                top: pct(box.y + box.h / 2, SCENE_CANVAS.h),
                width: pct(box.w, SCENE_CANVAS.w),
                height: pct(box.h, SCENE_CANVAS.h),
                zIndex: stacking.get(spot.spotId),
              }}
              onClick={(event) => {
                onSpot(spot.spotId)
                centreOn(event.currentTarget)
              }}
            >
              {state === 'empty' && (
                <span className="yard-chip" aria-hidden="true">
                  +
                </span>
              )}
              {state === 'locked' && (
                <span className="yard-chip" aria-hidden="true">
                  <LockIcon />
                  {config.cost}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
