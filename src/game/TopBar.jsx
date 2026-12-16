// The bar above the yard: the blooms meter (blooms against the cost of the next spot) and the
// member's Gardener level and XP. The meter comes from the yard on show (`yard.meter`), the level
// and XP from `me`. Curb appeal stars join the bar in a later task.
//
// The blooms are one balance: spots take their cost from it when it reaches that cost, and a
// design bought for blooms lowers it. When the next spot is in a house the member has not
// reached, the blooms wait, so the meter can be full without anything opening.

export default function TopBar({ me, yard }) {
  const { blooms, nextCost } = yard.meter
  const allOpen = nextCost === null
  const waiting = !allOpen && blooms >= nextCost
  const share = allOpen || waiting ? 1 : blooms / nextCost

  let detail
  if (allOpen) detail = 'All spots open'
  else if (waiting) detail = 'Saved for your next house'
  else detail = `${nextCost - blooms} more for the next spot`

  return (
    <div className="yard-topbar">
      <div className="yard-topbar-blooms">
        <p className="yard-topbar-line">
          <span aria-hidden="true">🌸</span>{' '}
          <strong>{allOpen || waiting ? blooms : `${blooms} / ${nextCost}`}</strong> blooms
          <span className="yard-topbar-detail"> · {detail}</span>
        </p>
        {allOpen ? (
          <div className="yard-meter" aria-hidden="true">
            <span className="yard-meter-fill" style={{ transform: 'scaleX(1)' }} />
          </div>
        ) : (
          <div
            className="yard-meter"
            role="progressbar"
            aria-label="Blooms toward the next spot"
            aria-valuemin={0}
            aria-valuemax={nextCost}
            aria-valuenow={Math.min(blooms, nextCost)}
            aria-valuetext={`${blooms} of ${nextCost} blooms`}
          >
            <span className="yard-meter-fill" style={{ transform: `scaleX(${share})` }} />
          </div>
        )}
      </div>
      <p className="yard-topbar-level">
        Gardener Lv {me.level} · {me.xp} XP
      </p>
    </div>
  )
}
