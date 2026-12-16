import { useEffect, useRef } from 'react'
import './HouseRewardModal.css'
import { href } from '../route'
import giftBox from '../assets/template/gift-box.png'
import coupon from '../assets/template/coupon-sailboat.png'
import closeIcon from '../assets/template/icons/close.svg'

// The "House Reward" popup from the template (等级礼物交互: tier gift interaction).
export default function HouseRewardModal({ onClose }) {
  const closeRef = useRef(null)

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="reward-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reward-title"
        onClick={(e) => e.stopPropagation()}
      >
        <button ref={closeRef} className="close" onClick={onClose} aria-label="Close">
          <img src={closeIcon} alt="" />
        </button>
        <img className="gift" src={giftBox} alt="" />
        <h2 id="reward-title">House Reward</h2>
        <p>
          Surprise! You have received a special gift. Something special is waiting for you — don&apos;t miss out, open
          it now to discover what&apos;s inside.
        </p>
        <img className="coupon" src={coupon} alt="Coupon card with a sailboat" />
        <a className="cta" href={href('/store')} onClick={onClose}>
          Coupon Shop
        </a>
      </div>
    </div>
  )
}
