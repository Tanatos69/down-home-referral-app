import bgHills from './assets/figma/bg-hills.png'
import cottage10 from './assets/figma/cottage-1-0.png'
import cottage11 from './assets/figma/cottage-1-1.png'
import cottage12 from './assets/figma/cottage-1-2.png'
import cottageFinal from './assets/figma/cottage-final.png'

export { bgHills }

// Houses and rooms. Room lists come from the annotations in the Figma "Referral" page.
// Boost and discount come from the rewards rules (reference/down-home-referral-rules.html)
// and match the badges on the "后台" template page.
// `title` is the top tier of each house (the one with a keepsake in the rules).
// `stages[n]` is the full-house image with n rooms unlocked (stage 0 = all doors locked).
// `roomX` is where each room's door sits across the house image (0 = left edge, 1 = right edge).
// Only the Cottage art has been downloaded so far; the other houses show a placeholder silhouette.
export const TIERS = [
  {
    id: 'cottage',
    name: 'Cottage',
    title: 'Cottage Caretaker',
    boost: '1.0',
    discount: 5,
    rooms: ['Bedroom', 'Living room', 'Kitchen'],
    stages: [cottage10, cottage11, cottage12, cottageFinal],
    roomX: [0.27, 0.5, 0.73],
  },
  {
    id: 'farmhouse',
    name: 'Farmhouse',
    title: 'Farmhouse Founder',
    boost: '1.25',
    discount: 10,
    rooms: ['Bedroom', 'Living room', 'Kitchen', 'Shed'],
    stages: null,
  },
  {
    id: 'manor',
    name: 'Manor',
    title: 'Manor Monarch',
    boost: '1.5',
    discount: 20,
    rooms: ['Left wing', 'Right wing', 'Guesthouse'],
    stages: null,
  },
  {
    id: 'estate',
    name: 'Estate',
    title: 'Estate Elder',
    boost: '2.0',
    discount: 30,
    rooms: ['Bedroom', 'Library', 'Right wing'],
    stages: null,
  },
]

export const GARDEN = 'Garden'

// Mock account. 2,000 points is the figure the template shows.
export const STARTING_AVAILABLE_POINTS = 2000

// The sample shown on the template's "Recent activity" screen.
export const SAMPLE_ACTIVITY = {
  title: 'Bought Chateau Floral Quilt ($80.99)',
  status: 'Completed',
  points: 300,
  tierPoints: 300,
  details: [
    { icon: 'tag', label: 'Transaction Type', value: 'Earned' },
    { icon: 'coins', label: 'Source', value: 'Order' },
    { icon: 'id', label: 'Order ID', value: 'DH-2026C330' },
    { icon: 'calendar', label: 'Date & Time', value: 'Jun 18, 2024 . 2:32 PM' },
  ],
}

// Placeholder shop items. Emoji stand in for art until the design team delivers real assets.
export const CATEGORIES = [
  { id: 'furniture', label: 'Furniture', zone: 'floor' },
  { id: 'decor', label: 'Decor', zone: 'wall' },
  { id: 'tools', label: 'Small tools', zone: 'surface' },
  { id: 'outdoor', label: 'Outdoor', zone: 'garden' },
]

export const ITEMS = [
  { id: 'armchair', name: 'Armchair', icon: '🛋️', price: 120, category: 'furniture' },
  { id: 'bed', name: 'Bed', icon: '🛏️', price: 200, category: 'furniture' },
  { id: 'chair', name: 'Chair', icon: '🪑', price: 60, category: 'furniture' },
  { id: 'books', name: 'Bookshelf', icon: '📚', price: 90, category: 'furniture' },
  { id: 'rug', name: 'Rug', icon: '🧶', price: 70, category: 'furniture' },

  { id: 'painting', name: 'Painting', icon: '🖼️', price: 50, category: 'decor' },
  { id: 'plant', name: 'Plant', icon: '🪴', price: 40, category: 'decor' },
  { id: 'mirror', name: 'Mirror', icon: '🪞', price: 60, category: 'decor' },
  { id: 'clock', name: 'Wall clock', icon: '🕰️', price: 45, category: 'decor' },
  { id: 'flowers', name: 'Flowers', icon: '💐', price: 35, category: 'decor' },

  { id: 'lamp', name: 'Lamp', icon: '💡', price: 30, category: 'tools' },
  { id: 'kettle', name: 'Kettle', icon: '☕', price: 25, category: 'tools' },
  { id: 'toolbox', name: 'Toolbox', icon: '🧰', price: 40, category: 'tools' },
  { id: 'radio', name: 'Radio', icon: '📻', price: 55, category: 'tools' },

  { id: 'tree', name: 'Tree', icon: '🌳', price: 80, category: 'outdoor' },
  { id: 'mailbox', name: 'Mailbox', icon: '📮', price: 30, category: 'outdoor' },
  { id: 'birdhouse', name: 'Birdhouse', icon: '🐦', price: 35, category: 'outdoor' },
  { id: 'lantern', name: 'Lantern', icon: '🏮', price: 45, category: 'outdoor' },
  { id: 'bench', name: 'Garden bench', icon: '🪵', price: 65, category: 'outdoor' },
]

export const ITEM_BY_ID = Object.fromEntries(ITEMS.map((i) => [i.id, i]))
export const SLOTS_PER_ZONE = 4
export const STARTING_ROOM_POINTS = 500
