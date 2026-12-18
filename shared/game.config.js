// Every tunable number of the exterior game lives in this file (and ai.config.js).
// Sections are added task by task: houses, boosts, the seed user, points and bloom rules,
// scenes and spots so far.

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

// Where the proof of concept starts: the member has already placed an order. The blooms from it are
// in the bank, so the first spots open straight away and there is something to decorate. With the 3 the
// seed member already has, 32 makes 35: the Path (15) plus the Flower beds (20), the two Cottage spots,
// so the member starts in the Cottage with nothing else open. Used on a first start and by the demo
// "reset"; the seed above stays as it is.
export const STARTER = { blooms: 32 }

// Points (rules page). An order counts for at most `orderCapDollars`. `perDollar` is
// points per dollar before the house boost: your own orders, a friend's first order and
// a friend's later orders. A friend who joins with your link is worth `friendJoin` points.
export const POINTS_RULES = {
  orderCapDollars: 200,
  perDollar: { own: 2, friendFirst: 3, friendLater: 1 },
  friendJoin: 10,
}

// Blooms (meter). Your own order: 1 bloom per `dollarsPerBloom`, at most `ownOrderMax`.
// The friend amounts are flat and do not depend on the order size.
export const BLOOM_RULES = {
  dollarsPerBloom: 10,
  ownOrderMax: 20,
  friendJoin: 5,
  friendFirstOrder: 30,
  friendLaterOrder: 5,
}

// Friend joins that pay out in one calendar month (game month, see server/domain/clock.js).
export const FRIEND_JOINS_PER_MONTH = 5

// Time zone of the game day when the GAME_TZ environment variable is not set.
export const DEFAULT_GAME_TZ = 'America/New_York'

// Cost in blooms of "another design" for a house (the 2nd, 3rd... design in
// a spot's gallery). Keyed by house id.
export const OTHER_DESIGN_COST = { cottage: 25, farmhouse: 40, manor: 55, estate: 70 }

// Scenes: one picture of a yard that spots are drawn on. Some houses have
// several (Manor 2, Estate 6). `baseFile` is the empty scene and
// `overviewFile` (first scene of a house only) is the whole property; both
// are relative to the design team's art folder. Read by the asset prep
// script, the renderer and the placement tool.
export const SCENES = [
  { id: 'cottage', house: 'cottage', label: 'Cottage', baseFile: '1.0 Cottage/Cottage.png', overviewFile: '1.0 Cottage/Cottage Overview.png' },
  { id: 'farmhouse', house: 'farmhouse', label: 'Farmhouse', baseFile: '2.0 Farmhouse/Farmhouse.png', overviewFile: '2.0 Farmhouse/Farmhouse Overview.png' },
  { id: 'manor-garden', house: 'manor', label: 'Garden', baseFile: '3.0 Manor/1 Garden.png', overviewFile: '3.0 Manor/Manor Overview.png' },
  { id: 'manor-space', house: 'manor', label: 'Patio', baseFile: '3.0 Manor/2 Space.png' },
  { id: 'estate-entrance', house: 'estate', label: 'Entrance', baseFile: '4.0 Estate/1 Entrance.png', overviewFile: '4.0 Estate/Estate Overview.png' },
  { id: 'estate-lawn', house: 'estate', label: 'Lawn', baseFile: '4.0 Estate/2 Lawn.png' },
  { id: 'estate-court', house: 'estate', label: 'Court', baseFile: '4.0 Estate/3 Court.png' },
  { id: 'estate-dining', house: 'estate', label: 'Dining', baseFile: '4.0 Estate/4 Dining.png' },
  { id: 'estate-pool', house: 'estate', label: 'Pool', baseFile: '4.0 Estate/5 Pool.png' },
  { id: 'estate-lake', house: 'estate', label: 'Lake', baseFile: '4.0 Estate/6 Lake.png' },
]

// The size of every scene picture, in "scene pixels". Placements (shared/placements.json),
// crops and hotspots are all in these units. `mediumW` is the width of the smaller "1024"
// files: the same picture scaled down (scripts/prepare-assets.mjs makes both).
export const SCENE_CANVAS = { w: 1536, h: 1024, mediumW: 1024 }

// A swap spot (Estate Court) has no small picture to click, so its hotspot is a box in the
// middle of the scene: this fraction of the canvas width and height.
export const SWAP_HOTSPOT = 0.5

// Ambient loops: slow CSS motion that makes the scene feel alive (transform and opacity only).
// `maxLoops` is the most that may run in one scene; the renderer drops any extras.
// `pauseBelowVisible`: pause everything when less of the game than this is on screen.
// `clouds`: scenes with open sky, and how many clouds drift across (1 or 2).
// `swaySpots`: spots whose design layer sways gently.
// `shimmer`: water that glints, as a box in scene pixels.
// The manors have no sky (their picture is letterboxed), so they get no clouds.
export const AMBIENT = {
  maxLoops: 5,
  pauseBelowVisible: 0.1,
  clouds: {
    cottage: 2,
    farmhouse: 2,
    'estate-entrance': 1,
    'estate-lawn': 2,
    'estate-court': 2,
    'estate-dining': 2,
    'estate-pool': 1,
    'estate-lake': 2,
  },
  swaySpots: ['cottage-flowers', 'farmhouse-beds', 'manor-garden'],
  shimmer: {
    'estate-pool': { x: 215, y: 700, w: 1130, h: 185 },
    'estate-lake': { x: 140, y: 830, w: 1260, h: 180 },
  },
}

// The reveal of a spot's design: one settle-in (ghost, commit, dust, a gentle camera push)
// of `ms` milliseconds, kept between 1.5 and 2 s, that a tap or key skips.
// `pushScale`: how far the camera pushes in on the spot (1 = not at all).
// `dustPuffs`: how many painted dust puffs rise at the spot's foot.
export const REVEAL = { ms: 1800, pushScale: 1.04, dustPuffs: 7 }

// The fog over houses the member has not reached, and the fog that lifts the first time they see
// a house's yard after moving in. `clearMs`: how long it takes to lift. `storagePrefix`: where the
// browser remembers, per house, that it has played (cosmetic, kept only in this browser).
export const FOG = { clearMs: 2400, storagePrefix: 'dh-yard-fog-cleared-' }

// The demo panel (shown in development and with ?demo=1). `defaultDollars`: what the two
// dollar boxes start with.
export const DEMO = { defaultDollars: 100 }

// Spots: the 12 places you can decorate, in unlock order. Each has 3 design
// options (`n` is 1..3). `cost` is the bloom cost to unlock the spot.
// `sourceDir` and each option's `file` locate the art, relative to the design
// team's art folder. `mode` is 'layer' (drawn over the scene) or 'swap'
// (replaces the whole scene picture: Estate Court only).
export const SPOTS = [
  {
    id: 'cottage-path', house: 'cottage', scene: 'cottage', label: 'Path', order: 1, cost: 15, mode: 'layer',
    sourceDir: '1.0 Cottage',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Stepping stones' },
      { n: 2, file: 'Variation 2.png', name: 'Gravel' },
      { n: 3, file: 'Variation 3.png', name: 'Brick' },
    ],
  },
  {
    id: 'cottage-flowers', house: 'cottage', scene: 'cottage', label: 'Flower beds', order: 2, cost: 20, mode: 'layer',
    sourceDir: '1.0 Cottage',
    options: [
      { n: 1, file: 'Variation 4.png', name: 'Pink & lavender' },
      { n: 2, file: 'Variation 5.png', name: 'Marigold' },
      { n: 3, file: 'Variation 6.png', name: 'Blue & lavender' },
    ],
  },
  {
    id: 'farmhouse-seating', house: 'farmhouse', scene: 'farmhouse', label: 'Seating', order: 3, cost: 25, mode: 'layer',
    sourceDir: '2.0 Farmhouse',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Picnic table' },
      { n: 2, file: 'Variation 2.png', name: 'Porch swing' },
      { n: 3, file: 'Variation 3.png', name: 'Wicker chairs' },
    ],
  },
  {
    id: 'farmhouse-beds', house: 'farmhouse', scene: 'farmhouse', label: 'Garden beds', order: 4, cost: 30, mode: 'layer',
    sourceDir: '2.0 Farmhouse',
    options: [
      { n: 1, file: 'Variation 4.png', name: 'Vegetable beds' },
      { n: 2, file: 'Variation 5.png', name: 'Herb planter' },
      { n: 3, file: 'Variation 6.png', name: 'Flower beds' },
    ],
  },
  {
    id: 'manor-garden', house: 'manor', scene: 'manor-garden', label: 'Garden', order: 5, cost: 35, mode: 'layer',
    sourceDir: '3.0 Manor/1 Garden',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Rose parterre with arch' },
      { n: 2, file: 'Variation 2.png', name: 'Kitchen garden' },
      { n: 3, file: 'Variation 3.png', name: 'Hedge maze' },
    ],
  },
  {
    id: 'manor-patio', house: 'manor', scene: 'manor-space', label: 'Patio', order: 6, cost: 40, mode: 'layer',
    sourceDir: '3.0 Manor/2 Space',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Loungers & hot tub' },
      { n: 2, file: 'Variation 2.png', name: 'Dining set' },
      { n: 3, file: 'Variation 3.png', name: 'Sofa & fire pit' },
    ],
  },
  {
    id: 'estate-entrance', house: 'estate', scene: 'estate-entrance', label: 'Entrance', order: 7, cost: 45, mode: 'layer',
    sourceDir: '4.0 Estate/1 Entrance Options',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Tiered fountain' },
      { n: 2, file: 'Variation 2.png', name: 'Low fountain' },
      { n: 3, file: 'Variation 3.png', name: 'Heron statue' },
    ],
  },
  {
    id: 'estate-lawn', house: 'estate', scene: 'estate-lawn', label: 'Lawn', order: 8, cost: 50, mode: 'layer',
    sourceDir: '4.0 Estate/2 Lawn Options',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Croquet' },
      { n: 2, file: 'Variation 2.png', name: 'Path & bench' },
      { n: 3, file: 'Variation 3.png', name: 'Picnic' },
    ],
  },
  {
    id: 'estate-court', house: 'estate', scene: 'estate-court', label: 'Court', order: 9, cost: 55, mode: 'swap',
    sourceDir: '4.0 Estate/3 Court Options',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Tennis' },
      { n: 2, file: 'Variation 2.png', name: 'Basketball' },
      { n: 3, file: 'Variation 3.png', name: 'Bocce' },
    ],
  },
  {
    id: 'estate-dining', house: 'estate', scene: 'estate-dining', label: 'Dining', order: 10, cost: 60, mode: 'layer',
    sourceDir: '4.0 Estate/4 Dining Options',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Long table' },
      { n: 2, file: 'Variation 2.png', name: 'Giant chess' },
      { n: 3, file: 'Variation 3.png', name: 'Loungers' },
    ],
  },
  {
    id: 'estate-pool', house: 'estate', scene: 'estate-pool', label: 'Pool', order: 11, cost: 65, mode: 'layer',
    sourceDir: '4.0 Estate/5 Pool Options',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Umbrella & lounger set A' },
      { n: 2, file: 'Variation 2.png', name: 'Umbrella & lounger set B' },
      { n: 3, file: 'Variation 3.png', name: 'Umbrella & lounger set C' },
    ],
  },
  {
    id: 'estate-lake', house: 'estate', scene: 'estate-lake', label: 'Lake', order: 12, cost: 70, mode: 'layer',
    sourceDir: '4.0 Estate/6 Lake Options',
    options: [
      { n: 1, file: 'Variation 1.png', name: 'Pergola & canoe' },
      { n: 2, file: 'Variation 2.png', name: 'Glass pavilion & boat' },
      { n: 3, file: 'Variation 3.png', name: 'Wooden gazebo & rowboat' },
    ],
  },
]
