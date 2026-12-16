// Every tunable number of the exterior game lives in this file (and ai.config.js).
// Sections are added task by task; this first version has houses, boosts and the seed user.

// Houses in order. A member lives in the highest house whose `threshold`
// (Total Points Earned) they have reached. `boost` multiplies points earned.
export const HOUSES = [
  { id: 'cottage', name: 'Cottage', threshold: 0, boost: 1.0 },
  { id: 'farmhouse', name: 'Farmhouse', threshold: 400, boost: 1.25 },
  { id: 'manor', name: 'Manor', threshold: 1900, boost: 1.5 },
  { id: 'estate', name: 'Estate', threshold: 9000, boost: 2.0 },
]

// The one hard-coded mock member. Blooms start at 25% of the first spot's
// cost (15), rounded down: 3.
export const SEED_USER = {
  id: 1,
  firstName: 'Frank',
  referralCode: 'FRANK-DH',
  totalEarned: 350,
  pointBalance: 350,
  blooms: 3,
}
