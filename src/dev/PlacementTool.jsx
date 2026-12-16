import { useEffect, useMemo, useRef, useState } from 'react'
import './PlacementTool.css'
import manifest from '../../shared/exterior.manifest.json'
import { SCENES, SPOTS } from '../../shared/game.config.js'
import { api } from '../api'
import { HOME, href } from '../route'

// Dev-only tool (route #/dev/placement). It lays each option over its scene and
// saves where it sits to shared/placements.json through POST /api/dev/placements.
// Every coordinate is in scene pixels: the 1536x1024 picture. An option is drawn
// at {x, y, w}; its height is w * crop.h / crop.w (see scripts/compose-placements.mjs).

const CANVAS = { w: 1536, h: 1024 }
// Only these scenes have chores, visitors, ornaments and a feeder.
const ANCHOR_SCENES = new Set(['cottage', 'farmhouse'])
// Provisional anchor ids (ruling R15); Tasks 5.2 and 5.3 own the real lists.
const CHORE_IDS = ['leaves', 'weeds', 'puddle', 'droopy', 'sweep', 'water-door']
const VISITOR_IDS = ['robin', 'butterflies', 'cat', 'hedgehog', 'bluebird', 'fox']
const ORNAMENT_SLOTS = 2
const NUDGE = 1
const NUDGE_BIG = 10
const SCALE_MIN = 0.05
const SCALE_MAX = 2.5
const SCALE_STEP = 0.005
const OVERLAY_OPACITY = 0.5

const SCENE_LIST = SCENES.map((scene) => manifest.scenes.find((s) => s.id === scene.id)).filter(Boolean)
const SCENE_LABEL = Object.fromEntries(SCENES.map((s) => [s.id, `${s.house[0].toUpperCase()}${s.house.slice(1)} · ${s.label}`]))
const SPOT = Object.fromEntries(SPOTS.map((s) => [s.id, s]))

const cropDefault = (option) => ({ x: option.crop.x, y: option.crop.y, w: option.crop.w })
const heightOf = (option, w) => (w * option.crop.h) / option.crop.w
const pct = (value, total) => `${(value / total) * 100}%`

// Where the markers start when a scene has no saved anchors yet.
function defaultAnchors() {
  const row = (ids, y) => Object.fromEntries(ids.map((id, i) => [id, { x: 200 + i * 220, y }]))
  return {
    chores: row(CHORE_IDS, 880),
    visitors: row(VISITOR_IDS, 960),
    ornaments: Array.from({ length: ORNAMENT_SLOTS }, (_, i) => ({ x: 600 + i * 300, y: 780 })),
    feeder: { x: 1250, y: 520 },
  }
}

// Fills gaps and puts keys in a fixed order, so two equal states compare equal.
function normalizeAnchors(saved) {
  const base = defaultAnchors()
  const pick = (ids, group) => Object.fromEntries(ids.map((id) => [id, saved?.[group]?.[id] ?? base[group][id]]))
  return {
    chores: pick(CHORE_IDS, 'chores'),
    visitors: pick(VISITOR_IDS, 'visitors'),
    ornaments: base.ornaments.map((p, i) => saved?.ornaments?.[i] ?? p),
    feeder: saved?.feeder ?? base.feeder,
  }
}

// The whole file as the server expects it: every option, anchors for the scenes that have them.
function buildPayload(options, anchors) {
  return {
    options: Object.fromEntries(manifest.options.map((o) => [o.id, options[o.id] ?? cropDefault(o)])),
    anchors: Object.fromEntries([...ANCHOR_SCENES].map((id) => [id, normalizeAnchors(anchors[id])])),
  }
}

function toScene(stage, event) {
  const rect = stage.getBoundingClientRect()
  return {
    x: ((event.clientX - rect.left) / rect.width) * CANVAS.w,
    y: ((event.clientY - rect.top) / rect.height) * CANVAS.h,
  }
}

// Pointer-drag and arrow-key handlers for one thing on the stage. `value` is its
// {x, y}; `onChange` gets the new {x, y}.
function useMove(stageRef, value, onChange) {
  const drag = useRef(null)
  return {
    onPointerDown(event) {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { start: toScene(stageRef.current, event), origin: { x: value.x, y: value.y } }
    },
    onPointerMove(event) {
      if (!drag.current) return
      const p = toScene(stageRef.current, event)
      onChange({
        x: Math.round(drag.current.origin.x + p.x - drag.current.start.x),
        y: Math.round(drag.current.origin.y + p.y - drag.current.start.y),
      })
    },
    onPointerUp() {
      drag.current = null
    },
    onPointerCancel() {
      drag.current = null
    },
    onKeyDown(event) {
      const step = event.shiftKey ? NUDGE_BIG : NUDGE
      const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
      if (!delta) return
      event.preventDefault()
      onChange({ x: value.x + delta[0], y: value.y + delta[1] })
    },
  }
}

// A number box that lets you clear it and retype before committing: while it has
// focus it shows what you typed, otherwise the current value.
function NumberField({ label, value, onChange, min, disabled }) {
  const [draft, setDraft] = useState(null)
  return (
    <label className="pt-field">
      <span>{label}</span>
      <input
        type="number"
        step="1"
        min={min}
        value={draft ?? String(value)}
        disabled={disabled}
        onChange={(event) => {
          setDraft(event.target.value)
          const n = event.target.valueAsNumber
          if (Number.isFinite(n)) onChange(Math.round(min === undefined ? n : Math.max(min, n)))
        }}
        onBlur={() => setDraft(null)}
      />
    </label>
  )
}

// The option picture, absolutely placed in scene pixels (as percentages, so it
// scales with the stage). Draggable unless `locked`.
function OptionLayer({ option, placement, stageRef, onChange, selected, locked }) {
  const move = useMove(stageRef, placement, (p) => onChange({ ...placement, ...p }))
  const box = {
    left: pct(placement.x, CANVAS.w),
    top: pct(placement.y, CANVAS.h),
    width: pct(placement.w, CANVAS.w),
  }
  if (!selected) {
    return (
      <div className="pt-layer" style={box}>
        <img src={option.files.webp1536} alt="" draggable={false} />
      </div>
    )
  }
  return (
    <div
      className={`pt-layer pt-layer-selected ${locked ? 'pt-locked' : ''}`}
      style={box}
      role="button"
      tabIndex={locked ? -1 : 0}
      aria-label={`${option.name}. Drag to move, or use the arrow keys (Shift for 10 pixels).`}
      {...(locked ? {} : move)}
    >
      <img src={option.files.webp1536} alt="" draggable={false} />
    </div>
  )
}

// A marker for a chore, visitor, ornament or the feeder: a labelled dot at a point.
function Marker({ id, group, point, stageRef, onChange, selected, onSelect }) {
  const move = useMove(stageRef, point, onChange)
  return (
    <button
      type="button"
      className={`pt-marker pt-marker-${group} ${selected ? 'pt-marker-selected' : ''}`}
      style={{ left: pct(point.x, CANVAS.w), top: pct(point.y, CANVAS.h) }}
      aria-pressed={selected}
      aria-label={`${group} ${id}. Drag to move, or use the arrow keys.`}
      {...move}
      onPointerDown={(event) => {
        onSelect()
        move.onPointerDown(event)
      }}
      onFocus={onSelect}
    >
      <span className="pt-marker-dot" />
      <span className="pt-marker-label">{id}</span>
    </button>
  )
}

function Tool() {
  const [sceneId, setSceneId] = useState(SCENE_LIST[0].id)
  const [optionId, setOptionId] = useState(null)
  const [options, setOptions] = useState({}) // optionId -> {x, y, w}; missing means the crop default
  const [anchors, setAnchors] = useState({}) // sceneId -> anchors
  const [saved, setSaved] = useState(null) // payload as last loaded or saved
  const [status, setStatus] = useState('Loading placements...')
  const [online, setOnline] = useState(false)
  const [anchorMode, setAnchorMode] = useState(false)
  const [picked, setPicked] = useState(null) // {group, id}: the marker being edited
  const [showOthers, setShowOthers] = useState(true)
  const [overlayOn, setOverlayOn] = useState(false)
  const [overlayKind, setOverlayKind] = useState('example')
  const [overlayOpacity, setOverlayOpacity] = useState(OVERLAY_OPACITY)
  const stageRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    api
      .get('/api/dev/placements')
      .then((file) => {
        if (cancelled) return
        const nextOptions = {}
        for (const o of manifest.options) if (file.options?.[o.id]) nextOptions[o.id] = file.options[o.id]
        const nextAnchors = {}
        for (const id of ANCHOR_SCENES) nextAnchors[id] = normalizeAnchors(file.anchors?.[id])
        setOptions(nextOptions)
        setAnchors(nextAnchors)
        setSaved(JSON.stringify(buildPayload(nextOptions, nextAnchors)))
        setOnline(true)
        setStatus('Loaded shared/placements.json.')
      })
      .catch((error) => {
        if (cancelled) return
        setStatus(`Could not load placements (${error?.error ?? error?.message ?? 'server not reachable'}). Start the API with "npm run dev:all". Showing crop defaults; saving is off.`)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const scene = SCENE_LIST.find((s) => s.id === sceneId)
  const sceneSpotIds = useMemo(() => new Set(SPOTS.filter((s) => s.scene === sceneId).map((s) => s.id)), [sceneId])
  const sceneOptions = useMemo(() => manifest.options.filter((o) => sceneSpotIds.has(o.spotId)), [sceneSpotIds])
  const option = sceneOptions.find((o) => o.id === optionId) ?? sceneOptions[0]
  const placementOf = (o) => options[o.id] ?? cropDefault(o)
  const placement = placementOf(option)
  const hasAnchors = ANCHOR_SCENES.has(sceneId)
  const sceneAnchors = hasAnchors ? normalizeAnchors(anchors[sceneId]) : null
  const isSwap = option.mode === 'swap'
  const editingAnchors = anchorMode && hasAnchors

  const payload = buildPayload(options, anchors)
  const dirty = saved !== null && JSON.stringify(payload) !== saved

  const setPlacement = (next) => setOptions((all) => ({ ...all, [option.id]: next }))
  const setAnchor = (group, id, point) =>
    setAnchors((all) => {
      const current = normalizeAnchors(all[sceneId])
      const next =
        group === 'feeder'
          ? { ...current, feeder: point }
          : group === 'ornaments'
            ? { ...current, ornaments: current.ornaments.map((p, i) => (i === id ? point : p)) }
            : { ...current, [group]: { ...current[group], [id]: point } }
      return { ...all, [sceneId]: next }
    })

  function pickScene(id) {
    setSceneId(id)
    setOptionId(null)
    setPicked(null)
    if (!ANCHOR_SCENES.has(id)) setAnchorMode(false)
  }

  // Scale about the picture's centre so it grows in place.
  function setScale(scale) {
    const w = Math.max(1, Math.round(option.crop.w * scale))
    const cx = placement.x + placement.w / 2
    const cy = placement.y + heightOf(option, placement.w) / 2
    setPlacement({ x: Math.round(cx - w / 2), y: Math.round(cy - heightOf(option, w) / 2), w })
  }

  async function save() {
    setStatus('Saving...')
    try {
      await api.post('/api/dev/placements', payload)
      setSaved(JSON.stringify(payload))
      setStatus(`Saved ${manifest.options.length} placements at ${new Date().toLocaleTimeString()}.`)
    } catch (error) {
      setStatus(`Save failed: ${error?.error ?? error?.message ?? 'unknown error'}`)
    }
  }

  const overlayKinds = [scene.example && 'example', scene.overview && 'overview'].filter(Boolean)
  const effectiveKind = overlayKinds.includes(overlayKind) ? overlayKind : overlayKinds[0]
  const overlayImage = effectiveKind === 'overview' ? scene.overview?.webp : scene.example?.webp

  // The first option of every other spot of this scene, drawn under the selected one.
  const others = showOthers
    ? [...sceneSpotIds].filter((id) => id !== option.spotId).map((id) => sceneOptions.find((o) => o.spotId === id))
    : []

  const pickedPoint =
    picked && sceneAnchors
      ? picked.group === 'feeder'
        ? sceneAnchors.feeder
        : picked.group === 'ornaments'
          ? sceneAnchors.ornaments[picked.id]
          : sceneAnchors[picked.group][picked.id]
      : null

  const markers = []
  if (sceneAnchors) {
    for (const id of CHORE_IDS) markers.push({ group: 'chores', id, point: sceneAnchors.chores[id] })
    for (const id of VISITOR_IDS) markers.push({ group: 'visitors', id, point: sceneAnchors.visitors[id] })
    sceneAnchors.ornaments.forEach((point, i) => markers.push({ group: 'ornaments', id: i, label: `ornament ${i + 1}`, point }))
    markers.push({ group: 'feeder', id: 'feeder', point: sceneAnchors.feeder })
  }

  return (
    <div className="pt-root">
      <header className="pt-header">
        <a href={href(HOME)}>Back to the app</a>
        <h1>Placement tool</h1>
        <span className="pt-badge">dev only</span>
        <div className="pt-header-actions">
          <span className={`pt-dirty ${dirty ? 'pt-dirty-on' : ''}`}>{dirty ? 'Unsaved changes' : 'All saved'}</span>
          <button type="button" className="pt-primary" onClick={save} disabled={!online || !dirty}>
            Save
          </button>
        </div>
      </header>
      <p className="pt-status" role="status" aria-live="polite">
        {status}
      </p>

      <div className="pt-body">
        <aside className="pt-side">
          <label className="pt-field pt-field-wide">
            <span>Scene</span>
            <select value={sceneId} onChange={(event) => pickScene(event.target.value)}>
              {SCENE_LIST.map((s) => (
                <option key={s.id} value={s.id}>
                  {SCENE_LABEL[s.id]}
                </option>
              ))}
            </select>
          </label>

          <h2>Options</h2>
          <ul className="pt-options">
            {sceneOptions.map((o) => {
              const p = placementOf(o)
              const moved = p.x !== o.crop.x || p.y !== o.crop.y || p.w !== o.crop.w
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    className="pt-option"
                    aria-pressed={o.id === option.id}
                    onClick={() => {
                      setOptionId(o.id)
                      setAnchorMode(false)
                    }}
                  >
                    <img src={o.files.thumb} alt="" />
                    <span>
                      <strong>{SPOT[o.spotId].label}</strong> · {o.name}
                      <small>
                        {o.id} {o.mode === 'swap' ? '(swap)' : `x ${p.x}, y ${p.y}, w ${p.w}`}
                        {moved ? ' · moved' : ''}
                      </small>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>

          <h2>Placement</h2>
          {isSwap && <p className="pt-note">Swap option: it replaces the whole scene picture, so it needs no placement.</p>}
          <div className="pt-fields">
            <NumberField label="x" value={placement.x} disabled={isSwap} onChange={(x) => setPlacement({ ...placement, x })} />
            <NumberField label="y" value={placement.y} disabled={isSwap} onChange={(y) => setPlacement({ ...placement, y })} />
            <NumberField label="w" value={placement.w} min={1} disabled={isSwap} onChange={(w) => setPlacement({ ...placement, w })} />
          </div>
          <label className="pt-field pt-field-wide">
            <span>Scale {Math.round((placement.w / option.crop.w) * 1000) / 10}%</span>
            <input
              type="range"
              min={SCALE_MIN}
              max={SCALE_MAX}
              step={SCALE_STEP}
              value={placement.w / option.crop.w}
              disabled={isSwap}
              onChange={(event) => setScale(Number(event.target.value))}
            />
          </label>
          <p className="pt-note">
            Height {Math.round(heightOf(option, placement.w))} px. Crop box: x {option.crop.x}, y {option.crop.y}, w {option.crop.w}.
          </p>
          <button type="button" onClick={() => setPlacement(cropDefault(option))} disabled={isSwap}>
            Reset option
          </button>

          <h2>View</h2>
          {others.length > 0 && (
            <label className="pt-check">
              <input type="checkbox" checked={showOthers} onChange={(event) => setShowOthers(event.target.checked)} />
              Show the other spot (its first option)
            </label>
          )}
          <label className="pt-check">
            <input
              type="checkbox"
              checked={overlayOn}
              disabled={overlayKinds.length === 0}
              onChange={(event) => setOverlayOn(event.target.checked)}
            />
            Example overlay{overlayKinds.length === 0 ? ' (none for this scene)' : ` (${effectiveKind})`}
          </label>
          {overlayOn && overlayKinds.length > 0 && (
            <div className="pt-overlay-controls">
              {overlayKinds.length > 1 && (
                <label className="pt-field">
                  <span>Picture</span>
                  <select value={effectiveKind} onChange={(event) => setOverlayKind(event.target.value)}>
                    {overlayKinds.map((k) => (
                      <option key={k} value={k}>
                        {k === 'example' ? 'Example' : 'Overview'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="pt-field pt-field-wide">
                <span>Opacity {Math.round(overlayOpacity * 100)}%</span>
                <input type="range" min="0.1" max="1" step="0.05" value={overlayOpacity} onChange={(event) => setOverlayOpacity(Number(event.target.value))} />
              </label>
            </div>
          )}

          <h2>Anchors</h2>
          <label className="pt-check">
            <input type="checkbox" checked={editingAnchors} disabled={!hasAnchors} onChange={(event) => setAnchorMode(event.target.checked)} />
            Anchor mode{hasAnchors ? '' : ' (Cottage and Farmhouse only)'}
          </label>
          {editingAnchors && (
            <>
              <p className="pt-note">Drag a marker, or pick one below and type its position.</p>
              <ul className="pt-anchor-list">
                {markers.map((m) => (
                  <li key={`${m.group}-${m.id}`}>
                    <button
                      type="button"
                      aria-pressed={picked?.group === m.group && picked?.id === m.id}
                      onClick={() => setPicked({ group: m.group, id: m.id })}
                    >
                      {m.group === 'feeder' ? 'feeder' : `${m.group.replace(/s$/, '')}: ${m.label ?? m.id}`}
                    </button>
                  </li>
                ))}
              </ul>
              {pickedPoint && (
                <div className="pt-fields">
                  <NumberField label="x" value={pickedPoint.x} onChange={(x) => setAnchor(picked.group, picked.id, { ...pickedPoint, x })} />
                  <NumberField label="y" value={pickedPoint.y} onChange={(y) => setAnchor(picked.group, picked.id, { ...pickedPoint, y })} />
                </div>
              )}
            </>
          )}
        </aside>

        <main className="pt-main">
          <div className="pt-stage" ref={stageRef}>
            <img className="pt-base" src={isSwap ? option.files.webp1536 : scene.base.webp} alt="" draggable={false} />
            {!isSwap &&
              others.map((o) => (
                <OptionLayer key={o.id} option={o} placement={placementOf(o)} stageRef={stageRef} onChange={() => {}} selected={false} locked />
              ))}
            {!isSwap && (
              <OptionLayer
                key={option.id}
                option={option}
                placement={placement}
                stageRef={stageRef}
                onChange={setPlacement}
                selected
                locked={editingAnchors}
              />
            )}
            {overlayOn && overlayImage && (
              <img className="pt-overlay" src={overlayImage} alt="" draggable={false} style={{ opacity: overlayOpacity }} />
            )}
            {editingAnchors &&
              markers.map((m) => (
                <Marker
                  key={`${m.group}-${m.id}`}
                  id={m.label ?? m.id}
                  group={m.group}
                  point={m.point}
                  stageRef={stageRef}
                  onChange={(p) => setAnchor(m.group, m.id, p)}
                  selected={picked?.group === m.group && picked?.id === m.id}
                  onSelect={() => setPicked({ group: m.group, id: m.id })}
                />
              ))}
          </div>
          <p className="pt-note">
            {SCENE_LABEL[sceneId]}: {option.id} at x {placement.x}, y {placement.y}, w {placement.w}.
          </p>
        </main>
      </div>
    </div>
  )
}

export default function PlacementTool() {
  // The route also checks this; the guard keeps the tool out of anything but dev.
  return import.meta.env.DEV ? <Tool /> : null
}
