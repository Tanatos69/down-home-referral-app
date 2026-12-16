import { useMemo, useState } from 'react'
import './App.css'
import { SAMPLE_ACTIVITY, STARTING_AVAILABLE_POINTS, STARTING_ROOM_POINTS, TIERS } from './data'
import { HOME, TITLES, href, useRoute } from './route'
import AppShell from './components/AppShell'
import HousePanel from './components/HousePanel'
import HouseRewardModal from './components/HouseRewardModal'
import DecorateSection from './components/DecorateSection'
import ActivityDetail from './pages/ActivityDetail'
import Placeholder from './pages/Placeholder'

// How many rooms of each house are unlocked, given the total rooms unlocked so far.
// A house unlocks together with its first room.
function tierProgress(progress) {
  let start = 0
  return TIERS.map((tier) => {
    const unlocked = Math.max(0, Math.min(tier.rooms.length, progress - start))
    start += tier.rooms.length
    return unlocked
  })
}

const TOTAL_ROOMS = TIERS.reduce((n, t) => n + t.rooms.length, 0)

function App() {
  const route = useRoute()

  // Mock account state. Nothing is saved; a page reload starts over.
  const [progress, setProgress] = useState(1)
  const [tierIndex, setTierIndex] = useState(0)
  const [availablePoints, setAvailablePoints] = useState(STARTING_AVAILABLE_POINTS)
  const [roomPoints, setRoomPoints] = useState(STARTING_ROOM_POINTS)
  const [owned, setOwned] = useState([])
  const [placements, setPlacements] = useState({})
  const [showReward, setShowReward] = useState(false)

  const unlockedPerTier = useMemo(() => tierProgress(progress), [progress])
  const tier = TIERS[tierIndex]
  const unlockedRooms = unlockedPerTier[tierIndex]
  const tierUnlocked = unlockedRooms > 0

  // The flag shows the highest house you have reached, whichever house you are viewing.
  const currentHouse = unlockedPerTier.findLastIndex((n) => n > 0)
  const currentTitle = TIERS[currentHouse].title

  function unlockNextRoom() {
    const next = Math.min(TOTAL_ROOMS, progress + 1)
    const before = tierProgress(progress)
    const after = tierProgress(next)
    setProgress(next)
    // Finishing a house opens its House Reward popup.
    if (TIERS.some((t, i) => before[i] < t.rooms.length && after[i] === t.rooms.length)) setShowReward(true)
  }

  // Redeeming points for discounts or merchandise also gives the same amount of room points.
  function redeem(amount) {
    setAvailablePoints((p) => p - amount)
    setRoomPoints((p) => p + amount)
  }

  let page
  if (route === HOME) {
    page = (
      <>
        <HousePanel
          tier={tier}
          unlockedRooms={unlockedRooms}
          tierUnlocked={tierUnlocked}
          currentTitle={currentTitle}
          availablePoints={availablePoints}
          canPrev={tierIndex > 0}
          canNext={tierIndex < TIERS.length - 1}
          onPrev={() => setTierIndex(tierIndex - 1)}
          onNext={() => setTierIndex(tierIndex + 1)}
          onOpenReward={() => setShowReward(true)}
        />

        <div className="demo-bar">
          <span>
            Demo controls · {progress} of {TOTAL_ROOMS} rooms unlocked
          </span>
          <button onClick={unlockNextRoom} disabled={progress >= TOTAL_ROOMS}>
            Unlock next room
          </button>
          <button onClick={() => setProgress((p) => Math.max(1, p - 1))} disabled={progress <= 1}>
            Lock last room
          </button>
          <button onClick={() => redeem(100)} disabled={availablePoints < 100}>
            Redeem 100 pts
          </button>
        </div>

        <DecorateSection
          tier={tier}
          unlockedRooms={unlockedRooms}
          tierUnlocked={tierUnlocked}
          roomPoints={roomPoints}
          setRoomPoints={setRoomPoints}
          owned={owned}
          setOwned={setOwned}
          placements={placements}
          setPlacements={setPlacements}
        />
      </>
    )
  } else if (route === '/rewards/activity') {
    page = <ActivityDetail activity={SAMPLE_ACTIVITY} />
  } else if (route === '/rewards') {
    page = (
      <Placeholder title="My Rewards">
        <a className="button-link" href={href('/rewards/activity')}>
          Open a recent activity
        </a>
      </Placeholder>
    )
  } else {
    page = <Placeholder title={TITLES[route] ?? 'Page not found'} />
  }

  return (
    <>
      <AppShell route={route} availablePoints={availablePoints}>
        {page}
      </AppShell>
      {showReward && <HouseRewardModal onClose={() => setShowReward(false)} />}
    </>
  )
}

export default App
