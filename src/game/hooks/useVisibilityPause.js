import { useEffect, useState } from 'react'
import { AMBIENT } from '../../../shared/game.config.js'

// True when the game should stand still: the tab is hidden, the window has no focus, or less
// than AMBIENT.pauseBelowVisible of the element `ref` points to is on screen.
// `ref` must already be attached when the component first renders (do not hang it on
// something that only appears after loading). Point it at the scene, not at a taller
// section that also holds a panel, or the panel would count as "off screen".
export function useVisibilityPause(ref) {
  const [hidden, setHidden] = useState(() => document.hidden)
  // Asked of the document each time, never toggled by hand: a window that opens without
  // focus starts paused, and the next focus event un-pauses it, so it cannot stay stuck.
  const [blurred, setBlurred] = useState(() => !document.hasFocus())
  const [offscreen, setOffscreen] = useState(false)

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden)
    const onFocusChange = () => setBlurred(!document.hasFocus())
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onFocusChange)
    window.addEventListener('focus', onFocusChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onFocusChange)
      window.removeEventListener('focus', onFocusChange)
    }
  }, [])

  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return undefined
    const min = AMBIENT.pauseBelowVisible
    const observer = new IntersectionObserver(
      (entries) => setOffscreen(entries[entries.length - 1].intersectionRatio < min),
      { threshold: [0, min] },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])

  return hidden || blurred || offscreen
}

export default useVisibilityPause
