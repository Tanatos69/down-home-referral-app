import { useState } from 'react'
import './AppShell.css'
import { NAV, href } from '../route'
import logo from '../assets/template/logo.svg'
import avatar from '../assets/template/avatar.png'
import shopThumb from '../assets/template/shop-thumb.png'
import mailIcon from '../assets/template/icons/mail.svg'
import chevronDown from '../assets/template/icons/chevron-down.svg'
import chevronDownThin from '../assets/template/icons/chevron-down-thin.svg'
import logoutIcon from '../assets/template/icons/logout.svg'

function isActive(route, path) {
  return route === path || route.startsWith(`${path}/`)
}

function Sidebar({ route }) {
  // A group opens when you are on one of its pages; the chevron also toggles it.
  const [open, setOpen] = useState({})

  return (
    <aside className="sidebar">
      <a className="brand" href={href('/dashboard')} aria-label="Down Home">
        <img src={logo} alt="DOWN HOME" />
      </a>
      <nav>
        <ul>
          {NAV.map((item) => {
            if (!item.children) {
              return (
                <li key={item.path}>
                  <a className={`nav-item ${isActive(route, item.path) ? 'active' : ''}`} href={href(item.path)}>
                    {item.label}
                  </a>
                </li>
              )
            }
            const inGroup = isActive(route, item.path)
            const expanded = open[item.path] ?? inGroup
            return (
              <li key={item.path}>
                <button
                  className={`nav-item group ${inGroup ? 'in-group' : ''}`}
                  aria-expanded={expanded}
                  onClick={() => setOpen((o) => ({ ...o, [item.path]: !expanded }))}
                >
                  {item.label}
                  <img className={`chev ${expanded ? 'up' : ''}`} src={chevronDownThin} alt="" />
                </button>
                {expanded && (
                  <ul className="sub">
                    {item.children.map((child) => (
                      <li key={child.path}>
                        <a className={`nav-item child ${route === child.path ? 'active' : ''}`} href={href(child.path)}>
                          {child.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      </nav>
      {/* The template doesn't say where this goes yet, so it is not a link. */}
      <div className="shop-more">
        <img src={shopThumb} alt="" />
        <span>Shop More Our Products</span>
      </div>
    </aside>
  )
}

function Header({ availablePoints }) {
  // Mail, the points menu and Log out are not wired up in the mock.
  return (
    <header className="header">
      <span className="mail" title="Messages (mock)">
        <img src={mailIcon} alt="Messages" />
        <span className="dot" />
      </span>
      <span className="points-pill">
        <img className="avatar" src={avatar} alt="" />
        <span>{availablePoints.toLocaleString('en-US')} available points</span>
        <img src={chevronDown} alt="" />
      </span>
      <span className="divider" />
      <span className="logout" title="Log out (mock)">
        Log out <img src={logoutIcon} alt="" />
      </span>
    </header>
  )
}

export default function AppShell({ route, availablePoints, children }) {
  return (
    <div className="shell">
      <Sidebar route={route} />
      <div className="shell-main">
        <Header availablePoints={availablePoints} />
        <main className="content">{children}</main>
      </div>
    </div>
  )
}
