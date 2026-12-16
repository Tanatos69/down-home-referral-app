import { useEffect, useState } from 'react'

// Tiny hash router: the page lives in the URL after "#", e.g. #/rewards/activity.
// A hash keeps links working with Vite's dev server and any static host, with no server setup.
export const HOME = '/my-down-home'

// A query after the path (#/my-down-home?demo=1) is not part of the route.
function current() {
  return window.location.hash.slice(1).split('?')[0] || HOME
}

export function useRoute() {
  const [route, setRoute] = useState(current)
  useEffect(() => {
    const onChange = () => {
      setRoute(current())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}

export const href = (path) => `#${path}`

// Sidebar items, in the order of the template's sidebar.
export const NAV = [
  { label: 'Dashboard', path: '/dashboard' },
  { label: 'My Rewards', path: '/rewards' },
  { label: 'Refer a Friend', path: '/refer' },
  {
    label: 'My Down Home',
    path: '/my-down-home',
    children: [
      { label: 'House Tiers', path: '/my-down-home' },
      { label: 'Rules', path: '/my-down-home/rules' },
    ],
  },
  {
    label: 'How to Earn',
    path: '/earn',
    children: [
      { label: 'Actions', path: '/earn/actions' },
      { label: 'Milestones', path: '/earn/milestones' },
    ],
  },
  { label: 'Rewards Store', path: '/store' },
  { label: 'My Profile', path: '/profile' },
  { label: 'FAQ', path: '/faq' },
]

// Every page title the app knows, so placeholder pages can name themselves.
export const TITLES = Object.fromEntries(
  NAV.flatMap((item) => [[item.path, item.label], ...(item.children ?? []).map((c) => [c.path, c.label])]),
)
TITLES['/my-down-home'] = 'My Down Home'
TITLES['/earn'] = 'How to Earn'
