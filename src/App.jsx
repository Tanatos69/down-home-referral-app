import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import './App.css'
import { api } from './api'
import { SAMPLE_ACTIVITY, STARTING_AVAILABLE_POINTS, TIERS } from './data'
import { HOME, TITLES, href, useRoute } from './route'
import AppShell from './components/AppShell'
import HousePanel from './components/HousePanel'
import HouseRewardModal from './components/HouseRewardModal'
import ActivityDetail from './pages/ActivityDetail'
import Placeholder from './pages/Placeholder'

// The yard game is its own chunk, loaded only when the feature flag is on.
const ExteriorGame = lazy(() => import('./game/ExteriorGame'))
const SHOW_YARD = import.meta.env.VITE_FEATURE_YARD === '1'

// The placement tool (#/dev/placement) exists only under `vite` (dev). In a
// production build import.meta.env.DEV is false, so this import is dropped and
// the tool never ships.
const PlacementTool = import.meta.env.DEV ? lazy(() => import('./dev/PlacementTool')) : null
const PLACEMENT_ROUTE = '/dev/placement'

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
  // The header's available points are the server's (GET /api/me: the balance minus points held for AI
  // designs). The starting figure shows only until the first answer, or when the server does not answer.
  // The game tells the page whenever it fetches or changes the member (the dh:me-changed event).
  const [availablePoints, setAvailablePoints] = useState(STARTING_AVAILABLE_POINTS)
  useEffect(() => {
    let cancelled = false
    const takeIn = (me) => {
      if (!cancelled && Number.isFinite(me?.availablePoints)) setAvailablePoints(me.availablePoints)
    }
    api.get('/api/me').then(takeIn, () => {})
    const onChanged = (event) => takeIn(event.detail)
    window.addEventListener('dh:me-changed', onChanged)
    return () => {
      cancelled = true
      window.removeEventListener('dh:me-changed', onChanged)
    }
  }, [])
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

  if (PlacementTool && route === PLACEMENT_ROUTE) {
    return (
      <Suspense fallback={null}>
        <PlacementTool />
      </Suspense>
    )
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
        </div>

        {SHOW_YARD && (
          <Suspense fallback={null}>
            <ExteriorGame />
          </Suspense>
        )}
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
