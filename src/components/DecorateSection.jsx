import { useState } from 'react'
import './DecorateSection.css'
import { CATEGORIES, GARDEN, ITEMS, ITEM_BY_ID, SLOTS_PER_ZONE } from '../data'

// The room-decorating mini-game. Not in the Figma template yet, so it keeps its own simple look.

function RoomCanvas({ roomLabel, isGarden, placedIds, onRemove }) {
  const zones = isGarden
    ? [{ id: 'garden', label: 'Garden', category: 'outdoor' }]
    : [
        { id: 'wall', label: 'Wall', category: 'decor' },
        { id: 'surface', label: 'Tables & shelves', category: 'tools' },
        { id: 'floor', label: 'Floor', category: 'furniture' },
      ]

  return (
    <div className={`canvas ${isGarden ? 'garden' : 'room'}`} aria-label={`${roomLabel} editor`}>
      {zones.map((zone) => {
        const placed = placedIds.map((id) => ITEM_BY_ID[id]).filter((i) => i.category === zone.category)
        const empties = Math.max(0, SLOTS_PER_ZONE - placed.length)
        return (
          <div key={zone.id} className={`zone zone-${zone.id}`}>
            <span className="zone-label">{zone.label}</span>
            <div className="slots">
              {placed.map((item) => (
                <button
                  key={item.id}
                  className="slot filled"
                  title={`${item.name} (click to remove)`}
                  onClick={() => onRemove(item.id)}
                >
                  {item.icon}
                </button>
              ))}
              {Array.from({ length: empties }, (_, i) => (
                <div key={i} className="slot empty" />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// Owned items and placements live in App so they survive switching pages.
export default function DecorateSection({
  tier,
  unlockedRooms,
  tierUnlocked,
  roomPoints,
  setRoomPoints,
  owned,
  setOwned,
  placements, // "tierId|room" -> [itemId]
  setPlacements,
}) {
  const [activeRoom, setActiveRoom] = useState(null)
  const [shopCategory, setShopCategory] = useState(CATEGORIES[0].id)
  const [message, setMessage] = useState('')

  const editableRooms = [...tier.rooms.slice(0, unlockedRooms), ...(tierUnlocked ? [GARDEN] : [])]
  const room = editableRooms.includes(activeRoom) ? activeRoom : editableRooms[0]
  const isGarden = room === GARDEN
  const roomKey = `${tier.id}|${room}`
  const placedHere = placements[roomKey] ?? []
  const placedAnywhere = new Set(Object.values(placements).flat())

  function flash(text) {
    setMessage(text)
    setTimeout(() => setMessage(''), 2500)
  }

  function buy(item) {
    if (owned.includes(item.id)) return
    if (roomPoints < item.price) {
      flash(`Not enough room points for ${item.name}.`)
      return
    }
    setRoomPoints((p) => p - item.price)
    setOwned((o) => [...o, item.id])
    flash(`Bought ${item.name} for ${item.price} room points.`)
  }

  function place(item) {
    if (!room) return
    const wantsGarden = item.category === 'outdoor'
    if (wantsGarden !== isGarden) {
      flash(wantsGarden ? 'Outdoor items go in the Garden tab.' : 'Indoor items go inside a room.')
      return
    }
    const sameZone = placedHere.filter((id) => ITEM_BY_ID[id].category === item.category)
    if (sameZone.length >= SLOTS_PER_ZONE) {
      flash('That area is full. Remove something first.')
      return
    }
    setPlacements((p) => ({ ...p, [roomKey]: [...(p[roomKey] ?? []), item.id] }))
  }

  function remove(itemId) {
    setPlacements((p) => ({ ...p, [roomKey]: (p[roomKey] ?? []).filter((id) => id !== itemId) }))
  }

  const shopItems = ITEMS.filter((i) => i.category === shopCategory)
  const inventory = owned.filter((id) => !placedAnywhere.has(id)).map((id) => ITEM_BY_ID[id])

  return (
    <section className="decorate">
      <div className="decorate-head">
        <h2>Decorate your {tier.name}</h2>
        <span
          className="room-points"
          title="Room points are earned when you redeem points for discounts or merchandise"
        >
          Room points <b>{roomPoints}</b>
        </span>
      </div>

      {message && (
        <div className="toast" role="status">
          {message}
        </div>
      )}

      <div className="columns">
        <section className="panel">
          <h3>Rooms</h3>
          {tierUnlocked ? (
            <>
              <div className="tabs">
                {editableRooms.map((r) => (
                  <button key={r} className={r === room ? 'tab active' : 'tab'} onClick={() => setActiveRoom(r)}>
                    {r}
                  </button>
                ))}
              </div>
              <RoomCanvas roomLabel={room} isGarden={isGarden} placedIds={placedHere} onRemove={remove} />
              <h4>Your items (not placed)</h4>
              {inventory.length === 0 ? (
                <p className="muted">Buy something from the shop, then place it here.</p>
              ) : (
                <div className="chips">
                  {inventory.map((item) => (
                    <button key={item.id} className="chip" onClick={() => place(item)} title={`Place in ${room}`}>
                      <span>{item.icon}</span> {item.name}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="muted">This house is locked. Unlock it to decorate its rooms.</p>
          )}
        </section>

        <section className="panel">
          <h3>Shop</h3>
          <div className="tabs">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                className={c.id === shopCategory ? 'tab active' : 'tab'}
                onClick={() => setShopCategory(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>
          <ul className="shop">
            {shopItems.map((item) => {
              const has = owned.includes(item.id)
              return (
                <li key={item.id}>
                  <span className="icon">{item.icon}</span>
                  <span className="name">{item.name}</span>
                  <button onClick={() => buy(item)} disabled={has || roomPoints < item.price}>
                    {has ? 'Owned' : `${item.price} pts`}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      </div>
    </section>
  )
}
