import { useEffect, useRef } from 'react'

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

// Makes the element `ref` points to behave as a modal dialog: focus moves into it when it
// mounts, Esc calls onClose, and Tab stays inside (it wraps from the last stop to the first and
// back). A dialog that has been made inert (another dialog is over it) ignores the keys.
// Putting focus back where it came from, when the dialog closes, is the caller's job
// (each dialog knows its opener).
//
// `onClose` may change between renders: the latest one is called. Give the dialog
// tabIndex={-1} so it can take the first focus.
export function useDialog(ref, onClose) {
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    const dialog = ref.current
    dialog?.focus()

    function onKeyDown(event) {
      // A dialog with another one over it (the page behind a pop-up is inert) leaves the keys to the top one.
      if (dialog?.closest('[inert]')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const stops = [...dialog.querySelectorAll(FOCUSABLE)].filter((node) => !node.disabled)
      if (stops.length === 0) {
        event.preventDefault()
        return
      }
      const first = stops[0]
      const last = stops[stops.length - 1]
      const active = document.activeElement
      if (!dialog.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [ref])
}

export default useDialog
