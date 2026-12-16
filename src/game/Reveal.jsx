import { useCallback, useEffect, useRef } from 'react'
import { REVEAL, SCENE_CANVAS } from '../../shared/game.config.js'
import { useReducedMotion } from './hooks/useReducedMotion'

// The reveal of a spot's design: a settle-in of REVEAL.ms (ghost, commit, dust, camera push).
// The design layer and the camera push are CSS animations that <Scene> starts at the same
// time (see the yard-reveal rules in game.css); this component paints the dust at the foot
// of the spot, and keeps the time: when it is over, or the member taps or presses a key to
// skip it, it calls onDone(spotId) once. The caller then marks the spot as revealed.
//
// It stands still with the rest of the game: while `paused` the clock stops (the CSS
// animations stop with it, see .yard-stage--still). With reduced motion it draws nothing
// and is over at once.
//
// `box` is where the spot is, { x, y, w, h } in scene pixels.
export default function Reveal({ spotId, box, paused = false, onDone }) {
  const reducedMotion = useReducedMotion()
  const finished = useRef(false)
  const doneRef = useRef(onDone)
  const remaining = useRef(REVEAL.ms)

  useEffect(() => {
    doneRef.current = onDone
  })

  const finish = useCallback(() => {
    if (finished.current) return
    finished.current = true
    doneRef.current?.(spotId)
  }, [spotId])

  // Instant under reduced motion.
  useEffect(() => {
    if (reducedMotion) finish()
  }, [reducedMotion, finish])

  // The clock. Pausing keeps what is left, and the next run waits only that long.
  useEffect(() => {
    if (reducedMotion || paused) return undefined
    const startedAt = performance.now()
    const timer = setTimeout(finish, remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (performance.now() - startedAt))
    }
  }, [reducedMotion, paused, finish])

  // A tap or any key skips it, but only while it is running. While it is paused (off screen,
  // another tab, the window without focus) the member has not seen it, so a touch that starts
  // a scroll, a Space or Tab, or the click that gives the window its focus back must not end it.
  // The listeners are armed two frames after each (re)start, so the input that caused the
  // restart (the refocusing click) is not taken for a skip.
  useEffect(() => {
    if (reducedMotion || paused) return undefined
    let armed = false
    let outer = 0
    let inner = 0
    outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        armed = true
      })
    })
    const skip = () => {
      if (armed) finish()
    }
    window.addEventListener('pointerdown', skip)
    window.addEventListener('keydown', skip)
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
      window.removeEventListener('pointerdown', skip)
      window.removeEventListener('keydown', skip)
    }
  }, [reducedMotion, paused, finish])

  if (reducedMotion) return null

  const pct = (value, total) => `${(value / total) * 100}%`
  return (
    <div
      className="yard-dust"
      aria-hidden="true"
      style={{
        left: pct(box.x, SCENE_CANVAS.w),
        top: pct(box.y, SCENE_CANVAS.h),
        width: pct(box.w, SCENE_CANVAS.w),
        height: pct(box.h, SCENE_CANVAS.h),
      }}
    >
      {Array.from({ length: REVEAL.dustPuffs }, (_, i) => (
        <span key={i} className="yard-dust-puff yard-reveal-anim" style={{ '--i': i, '--n': REVEAL.dustPuffs }} />
      ))}
    </div>
  )
}
