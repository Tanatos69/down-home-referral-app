import './ActivityDetail.css'
import { href } from '../route'
import coinsArt from '../assets/template/coins.png'
import bedroom from '../assets/template/bedroom-banner.png'
import chevron from '../assets/template/icons/chevron-right.svg'
import checkWhite from '../assets/template/icons/check-circle-white.svg'
import tag from '../assets/template/icons/tag.svg'
import coins from '../assets/template/icons/coins.svg'
import id from '../assets/template/icons/id.svg'
import calendar from '../assets/template/icons/calendar.svg'

const ICONS = { tag, coins, id, calendar }

// "Recent activity" screen from the template (one transaction, opened from My Rewards).
export default function ActivityDetail({ activity }) {
  return (
    <article className="activity">
      <a className="back" href={href('/rewards')}>
        <img src={chevron} alt="" />
        Back to My Rewards
      </a>

      <header className="activity-head">
        <h1>{activity.title}</h1>
        <span className="status-pill">
          <img src={checkWhite} alt="" />
          {activity.status}
        </span>
      </header>

      <div className="activity-grid">
        <section className="box details">
          <div className="details-head">
            <h2>Activity Details</h2>
            <span>{activity.details.length} line items total</span>
          </div>
          <ul>
            {activity.details.map((row) => (
              <li key={row.label}>
                <img src={ICONS[row.icon]} alt="" />
                <strong>{row.label}</strong>
                <span>{row.value}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="box earned">
          <img src={coinsArt} alt="" />
          <h2>Points Earned</h2>
          <p className="big">+{activity.points}pts</p>
          <p>
            Your points have been successfully added to your balance. You can view your updated total in your account
            and use them toward your next reward.
          </p>
        </section>
      </div>

      <section className="tier-banner">
        <div>
          <p className="big">+{activity.tierPoints} tier pts</p>
          <p>These points count toward your Down Home Tier progress.</p>
        </div>
        <img src={bedroom} alt="" />
      </section>
    </article>
  )
}
