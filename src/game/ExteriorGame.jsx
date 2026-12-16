import { useEffect, useRef, useState } from 'react'
import './game.css'
import manifest from '../../shared/exterior.manifest.json'
import placements from '../../shared/placements.json'
import { HOUSES, SPOTS } from '../../shared/game.config.js'
import { api } from '../api'
import Scene from './Scene'
import { useVisibilityPause } from './hooks/useVisibilityPause'

// The yard game. It loads as its own chunk (see App.jsx) when VITE_FEATURE_YARD=1.
// This task: fetch the member and their house's yard, draw the first scene, and remember
// which spot was tapped. The design panel, scene tabs, top bar and the rest come later.

const SPOT_LABEL = Object.fromEntries(SPOTS.map((spot) => [spot.id, spot.label]))

function describeError(error) {
  if (error?.error) return `The server said: ${error.error}.`
  return 'The server did not answer. Is it running?'
}

export default function ExteriorGame() {
  const rootRef = useRef(null)
  const paused = useVisibilityPause(rootRef)
  const [attempt, setAttempt] = useState(0)
  const [load, setLoad] = useState({ status: 'loading' })
  const [selectedSpot, setSelectedSpot] = useState(null)

  useEffect(() => {
    let cancelled = false
    async function run() {
      try {
        const me = await api.get('/api/me')
        const yard = await api.get(`/api/yard/${me.house}`)
        if (!cancelled) setLoad({ status: 'ready', me, yard })
      } catch (error) {
        if (!cancelled) setLoad({ status: 'error', message: describeError(error) })
      }
    }
    run()
    return () => {
      cancelled = true
    }
  }, [attempt])

  function retry() {
    setLoad({ status: 'loading' })
    setAttempt((n) => n + 1)
  }

  let body
  if (load.status === 'loading') {
    body = (
      <div className="yard-note" role="status">
        <p>Loading your yard...</p>
      </div>
    )
  } else if (load.status === 'error') {
    body = (
      <div className="yard-note" role="alert">
        <p>We could not load your yard. {load.message}</p>
        <button type="button" onClick={retry}>
          Try again
        </button>
      </div>
    )
  } else {
    // A house can have several scenes; the tabs for them come with a later task, so the first one for now.
    const yardScene = load.yard.scenes[0]
    const scene = manifest.scenes.find((s) => s.id === yardScene?.sceneId)
    body = scene ? (
      <Scene
        key={scene.id}
        scene={scene}
        manifest={manifest}
        placements={placements}
        yardScene={yardScene}
        onSpot={setSelectedSpot}
        paused={paused}
      />
    ) : (
      <div className="yard-note" role="alert">
        <p>This house has no scene to show yet.</p>
      </div>
    )
  }

  const houseName = load.status === 'ready' ? HOUSES.find((h) => h.id === load.yard.house)?.name : null

  return (
    <section className="exterior-game" aria-label="Yard" ref={rootRef}>
      <h2>{houseName ? `${houseName} yard` : 'Your yard'}</h2>
      {body}
      {/* Status messages are announced here. For now it only echoes the tapped spot. */}
      <p className="yard-live" aria-live="polite">
        {selectedSpot ? `Selected: ${SPOT_LABEL[selectedSpot] ?? selectedSpot}` : ''}
      </p>
    </section>
  )
}
