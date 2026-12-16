import { useEffect, useState } from 'react'
import { AMBIENT } from '../../../shared/game.config.js'

// True when the game should stand still: the tab is hidden, the window lost focus, or less
// than AMBIENT.pauseBelowVisible of the element `ref` points to is on screen.
// `ref` must already be attached when the component first renders (do not hang it on
// something that only appears after loading).
export function useVisibilityPause(ref) {
  const [hidden, setHidden] = useState(() => document.hidden)
  // Starts false and only the window's focus and blur events change it, so a window that
  // opens without focus keeps running until its first event.
  const [blurred, setBlurred] = useState(false)
  const [offscreen, setOffscreen] = useState(false)

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden)
    const onBlur = () => setBlurred(true)
    const onFocus = () => setBlurred(false)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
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
