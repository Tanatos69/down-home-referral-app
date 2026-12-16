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
