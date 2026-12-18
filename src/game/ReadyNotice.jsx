import { useEffect, useId, useRef } from 'react'
import { shortId } from './aiText'
import { useDialog } from './hooks/useDialog'

// The pop-up that says a new AI design is ready. It does not go away by itself: the member presses OK
// (Esc does the same, as the keyboard's OK; a tap on the dimmed page does nothing). It shows over
// everything, so a member who has gone off to do something else, or is looking at the "wait" view of
// the panel, cannot miss it.
//
//   spotLabel  where the design is for ("Path")      publicId  its id ("DH-COTTAGE-PATH-000123")
//   thumb      a small picture of it, or undefined   freeRetry  the member still has a free retry
//   onOk()     the member pressed OK (or Esc): the game takes them to the design
//
// It is an alertdialog, so a screen reader reads the title and the sentence when it opens. When it
// closes, focus goes back to where it came from, else to the open panel.

export default function ReadyNotice({ spotLabel, publicId, thumb, freeRetry, onOk }) {
  const titleId = useId()
  const textId = useId()
  const dialogRef = useRef(null)
  const cameFrom = useRef(null)
  // Declared before useDialog, so it runs first and sees where focus was before the dialog takes it.
  useEffect(() => {
    cameFrom.current = document.activeElement
    return () => {
      const back = cameFrom.current
      if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true })
      else document.querySelector('.yard-panel')?.focus({ preventScroll: true })
    }
  }, [])
  useDialog(dialogRef, onOk)

  return (
    <div className="yard-notice-wrap">
      <div
        className="yard-notice"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="yard-notice-pic" aria-hidden="true">
          {thumb ? <img src={thumb} alt="" draggable={false} /> : <span>✨</span>}
        </div>
        <h3 id={titleId}>Your new design is ready!</h3>
        <p id={textId}>
          Your new {spotLabel} design {shortId(publicId)} has been made. Press OK to see it in your yard, then keep it
          {freeRetry ? ', or try once more for free' : ''}.
        </p>
        <button type="button" className="yard-action yard-action--use yard-notice-ok" onClick={onOk}>
          OK
        </button>
      </div>
    </div>
  )
}
