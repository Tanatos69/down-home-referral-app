import manifest from '../../shared/exterior.manifest.json'
import { FOG, HOUSES, SCENES, SPOTS } from '../../shared/game.config.js'

// The fog: a house above the member's, seen through mist, and the mist that lifts the first
// time they see a house's yard after moving in.
//
//   <FogView house me />   the house's overview picture under fog, a "?" for every spot it has,
//                          and how far the member is from moving in ("Move into the Manor at
//                          1,900 points", with a progress bar from me.totalEarned)
//   <FogClear paused onDone />   the mist over a yard, lifting once; calls onDone() when it is gone.
//                          Put it in a box that is `position: relative`; ExteriorGame decides
//                          when it plays (see fogMemory.js) and does not render it under
//                          reduced motion.
//
// Both draw the same mist (<Fog>). Only transform and opacity animate (game.css, "The fog").
// The mist is decoration: hidden from screen readers, and it never takes a tap.

const points = (n) => n.toLocaleString('en-US')

function Fog({ clearing = false, paused = false, onDone }) {
  return (
    <div
      className={`yard-fog${clearing ? ' yard-fog--clearing' : ''}`}
      data-paused={paused || undefined}
      style={clearing ? { '--fog-ms': `${FOG.clearMs}ms` } : undefined}
      aria-hidden="true"
    >
      <span
        className="yard-fog-wash"
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) onDone?.()
        }}
      />
      <span className="yard-fog-bank yard-fog-bank--1" />
      <span className="yard-fog-bank yard-fog-bank--2" />
      <span className="yard-fog-bank yard-fog-bank--3" />
      <span className="yard-fog-bank yard-fog-bank--4" />
    </div>
  )
}

export function FogClear({ paused = false, onDone }) {
  return <Fog clearing paused={paused} onDone={onDone} />
}

export default function FogView({ house, me }) {
  const config = HOUSES.find((candidate) => candidate.id === house)
  const firstScene = SCENES.find((scene) => scene.house === house)
  const overview = manifest.scenes.find((scene) => scene.id === firstScene?.id)?.overview
  const spotCount = SPOTS.filter((spot) => spot.house === house).length
  if (!config) return null

  const earned = me.totalEarned
  const share = config.threshold > 0 ? Math.min(1, earned / config.threshold) : 1
  const remaining = Math.max(0, config.threshold - earned)
  const spotWord = spotCount === 1 ? 'spot' : 'spots'

  return (
    <div className="yard-fogview">
      <div className="yard-fogview-art">
        {overview && <img src={overview.webp} alt="" draggable={false} decoding="async" />}
        <Fog />
        <ul className="yard-fog-marks" aria-hidden="true">
          {Array.from({ length: spotCount }, (_, index) => (
            <li key={index} className="yard-fog-mark">
              ?
            </li>
          ))}
        </ul>
      </div>

      <div className="yard-fogview-info">
        <h3>
          Move into the {config.name} at {points(config.threshold)} points
        </h3>
        <p>
          {spotCount} {spotWord} to discover here.
        </p>
        <div
          className="yard-meter"
          role="progressbar"
          aria-label={`Points toward the ${config.name}`}
          aria-valuemin={0}
          aria-valuemax={config.threshold}
          aria-valuenow={Math.min(earned, config.threshold)}
          aria-valuetext={`${points(earned)} of ${points(config.threshold)} points`}
        >
          <span className="yard-meter-fill" style={{ transform: `scaleX(${share})` }} />
        </div>
        <p className="yard-fogview-progress">
          {points(earned)} of {points(config.threshold)} points
          {remaining > 0 && ` · ${points(remaining)} to go`}
        </p>
      </div>
    </div>
  )
}
