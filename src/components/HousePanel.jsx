import { useLayoutEffect, useRef, useState } from 'react'
import './HousePanel.css'
import { bgHills } from '../data'
import { href } from '../route'
import flag from '../assets/template/flag.png'
import hat from '../assets/template/hat-3.png'
import ticketSpeed from '../assets/template/ticket-speed.png'
import ticketDiscount from '../assets/template/ticket-discount.png'
import giftCoins from '../assets/template/gift-coins.png'
import rulesFaq from '../assets/template/rules-faq.png'
import arrowCircle from '../assets/template/icons/arrow-circle.svg'
import arrowRight from '../assets/template/icons/arrow-right.svg'
import checkWhite from '../assets/template/icons/check-circle-white.svg'

// The panel is laid out at the template's exact size (1092 x 743) and scaled to fit its column.
const W = 1092
const H = 743

function useFitScale() {
  const ref = useRef(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / W))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, scale]
}

function Bonus({ className, ticket, label, detail }) {
  // Hovering (or focusing) a badge opens its full description, as in the template's hover frames.
  return (
    <div className={`bonus ${className}`} tabIndex={0}>
      <div className="bonus-art">
        <img src={ticket} alt="" />
      </div>
      <div className="bonus-label">{label}</div>
      <p className="bonus-detail">{detail}</p>
    </div>
  )
}

// Stand-in for house art that hasn't been downloaded yet.
function Silhouette() {
  return (
    <svg className="silhouette" viewBox="0 0 590 450" aria-hidden="true">
      <path d="M70 440V225L295 75l225 150v215z M405 125h38v68l-38-25z" />
    </svg>
  )
}

function Tag({ tone, children }) {
  return (
    <span className={`tag ${tone}`}>
      {tone === 'done' && <img src={checkWhite} alt="" />}
      {children}
    </span>
  )
}

export default function HousePanel({
  tier,
  unlockedRooms,
  tierUnlocked,
  currentTitle,
  availablePoints,
  canPrev,
  canNext,
  onPrev,
  onNext,
  onOpenReward,
}) {
  const [frameRef, scale] = useFitScale()
  const total = tier.rooms.length
  const allDone = tierUnlocked && unlockedRooms === total
  const nextRoom = tierUnlocked && !allDone ? tier.rooms[unlockedRooms] : null
  const art = tier.stages && tierUnlocked ? tier.stages[unlockedRooms] : null
  const pct = Math.round((unlockedRooms / total) * 100)

  return (
    <section className="hp-frame" ref={frameRef} style={{ height: H * scale }} aria-label={`${tier.name} house`}>
      <div className={`hp ${tierUnlocked ? '' : 'locked'}`} style={{ transform: `scale(${scale})` }}>
        <img className="hp-hills" src={bgHills} alt="" />

        {/* Current tier: stays the same whichever house you are looking at. */}
        <div className="hp-flag">
          <img className="flag" src={flag} alt="" />
          <img className="hat" src={hat} alt="" />
          <div className="flag-text">
            <span>Current Tier</span>
            <strong>{currentTitle}</strong>
          </div>
        </div>

        <div className="hp-title">
          <h1>{tier.name}</h1>
          <p>Earn points, unlock rooms, enjoy rewards as you settle in.</p>
        </div>

        <Bonus
          className="b1"
          ticket={ticketSpeed}
          label={`+${tier.boost}x Speed`}
          detail={`Purchases earn ${tier.boost}x points in the ${tier.name}.`}
        />
        <Bonus
          className="b2"
          ticket={ticketDiscount}
          label={`${tier.discount}% OFF`}
          detail={`Redeem coupons up to ${tier.discount}% off in the ${tier.name}.`}
        />

        <div className={`hp-art ${art ? 'cover' : ''}`}>
          {art ? (
            <img src={art} alt={`${tier.name} with ${unlockedRooms} of ${total} rooms unlocked`} />
          ) : (
            <>
              <Silhouette />
              {tierUnlocked ? (
                <small className="no-art">{tier.name} art not downloaded yet</small>
              ) : (
                <span className="mystery">?</span>
              )}
            </>
          )}
          {nextRoom && tier.roomX && (
            <div className="next-room" style={{ left: `${tier.roomX[unlockedRooms] * 100}%` }}>
              <div className="bubble">
                <strong>{nextRoom}</strong>
                <span>Next to unlock</span>
                <i aria-hidden="true">!</i>
              </div>
            </div>
          )}
        </div>

        {canPrev && (
          <button className="hp-arrow prev" onClick={onPrev} aria-label="Previous house">
            <img src={arrowCircle} alt="" />
          </button>
        )}
        {canNext && (
          <button className="hp-arrow next" onClick={onNext} aria-label="Next house">
            <img src={arrowCircle} alt="" />
          </button>
        )}

        <div className="hp-bottom">
          <div className="card status">
            <div className="your-points">
              <span>Your Points</span>
              <strong>{availablePoints}</strong>
            </div>
            <span className="rule" />
            {allDone && (
              <>
                <div className="status-text">
                  <div className="status-head">
                    <h2>All Rooms Unlocked</h2>
                    <Tag tone="done">Unlocked</Tag>
                  </div>
                  <p>You&apos;ve unlocked every room in your {tier.name}!</p>
                </div>
                <button className="gift" onClick={onOpenReward} aria-label="Open your house reward">
                  <span className="shadow" />
                  <img src={giftCoins} alt="" />
                </button>
              </>
            )}
            {nextRoom && (
              <div className="status-text progress">
                <h3>Next Room: {nextRoom}</h3>
                <div className="track" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={unlockedRooms}>
                  <div className="fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="progress-label">
                  <span>
                    {unlockedRooms} / {total} rooms unlocked in your {tier.name}
                  </span>
                  <span>{pct}%</span>
                </div>
              </div>
            )}
            {!tierUnlocked && (
              <div className="status-text">
                <div className="status-head">
                  <h2>More Rooms to Unlock</h2>
                  <Tag tone="locked">Locked</Tag>
                </div>
                <p>Keep earning points to unlock more rooms.</p>
              </div>
            )}
          </div>
          <a className="card rules" href={href('/my-down-home/rules')}>
            <img src={rulesFaq} alt="" />
            <span>
              Rules <img src={arrowRight} alt="" />
            </span>
          </a>
        </div>
      </div>
    </section>
  )
}
