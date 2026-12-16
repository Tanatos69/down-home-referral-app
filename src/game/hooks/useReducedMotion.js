import { useSyncExternalStore } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

function subscribe(onChange) {
  const media = window.matchMedia(QUERY)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

const getSnapshot = () => window.matchMedia(QUERY).matches

// True while the system asks for reduced motion. It follows the setting live: switching it
// on or off in the OS updates every component that uses it without a reload.
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

export default useReducedMotion
