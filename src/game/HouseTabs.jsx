import { HOUSES } from '../../shared/game.config.js'

// The house tabs above the yard, and the scene chips under them for a house with several scenes.
//
// Tabs (WAI-ARIA tabs, manual activation): one per house, in order. The selected tab is the
// one in the Tab order; the arrow keys, Home and End move focus along the row, and Enter or
// Space (a normal button press) shows that house. A house above the member's wears a fog
// mark; its panel is the fog view. The tab panel itself belongs to the caller: it gives it
// the id `panelId` and labels it with the tab's id, which is `tabIdOf(houseId)`.
//
// A tab or chip says "New" when its house or scene has a spot that was just unlocked and not
// shown yet (`fresh` is the set of house or scene ids). Chips are plain buttons with
// aria-pressed, one per scene.

const rank = (houseId) => HOUSES.findIndex((house) => house.id === houseId)

export function HouseTabs({ tabIdOf, panelId, selected, myHouse, fresh, onSelect }) {
  function onKeyDown(event) {
    const last = HOUSES.length - 1
    const here = rank(selected)
    // Focus moves from the tab that has it, which is not always the selected one.
    const focused = HOUSES.findIndex((house) => document.activeElement?.id === tabIdOf(house.id))
    const from = focused === -1 ? here : focused
    let to
    if (event.key === 'ArrowRight') to = from === last ? 0 : from + 1
    else if (event.key === 'ArrowLeft') to = from === 0 ? last : from - 1
    else if (event.key === 'Home') to = 0
    else if (event.key === 'End') to = last
    else return
    event.preventDefault()
    document.getElementById(tabIdOf(HOUSES[to].id))?.focus()
  }

  return (
    <div className="yard-tabs" role="tablist" aria-label="Houses" onKeyDown={onKeyDown}>
      {HOUSES.map((house) => {
        const foggy = rank(house.id) > rank(myHouse)
        const active = house.id === selected
        return (
          <button
            key={house.id}
            type="button"
            role="tab"
            id={tabIdOf(house.id)}
            className="yard-tab"
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            data-fog={foggy || undefined}
            onClick={() => onSelect(house.id)}
          >
            {house.name}
            {fresh.has(house.id) && <span className="yard-new-badge"> New</span>}
            {foggy && (
              <>
                {' '}
                <span aria-hidden="true">🌫️</span>
                <span className="yard-sr"> (not reached yet)</span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function SceneChips({ houseName, scenes, activeId, fresh, onSelect }) {
  return (
    <div className="yard-chips" role="group" aria-label={`Scenes in the ${houseName}`}>
      {scenes.map((scene) => (
        <button
          key={scene.id}
          type="button"
          className="yard-scene-chip"
          aria-pressed={scene.id === activeId}
          onClick={() => onSelect(scene.id)}
        >
          {scene.label}
          {fresh.has(scene.id) && <span className="yard-new-badge"> New</span>}
        </button>
      ))}
    </div>
  )
}
