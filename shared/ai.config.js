// Every tunable number and every piece of prompt text for the AI designs (AI Remix) lives in
// this file. Users never type a prompt: they tap chips and the server fills a template
// (server/ai/prompt.js). Source of the wording: 02-design/prompt-templates.md (sections 1, 2, 6).
// The sample text there is a first draft, to be tuned once Seedream test images are approved.

// The rules of the AI feature, and the settings sent with every Seedream call.
// `pricePoints`: what one paid job costs (held while it runs, charged on success, refunded on failure).
// `paidJobsPerUserPerDay`, `globalDailyCap`: paid jobs per member and across all members, per game day.
// `timeoutMs`: how long a job may run before it fails and the points are released.
// `liveTimeoutMs`: the same for the real Seedream. Uploading the reference pictures alone can take
// 30 s on a slow connection, and a picture without transparency means a second request.
// `freeRetriesPerPaidJob`: re-runs of the same chips after a paid job, not counted toward the caps.
// `autoRetries`: how many times the whole generation is run again, without the member doing
// anything, when the answer is blank or has no transparent background.
// `queue`: how many jobs run at once, and how many may start per minute.
// `watermarkDefault`: the "AI generated" mark on the picture; AI_WATERMARK=false turns it off.
// `size`, `maxReferenceImages`: sent with every request (Seedream takes up to 10 reference images).
// `safetyIdSalt`: mixed into the hashed member id sent as `safety_identifier` (never the raw id).
// `mockDelayMs`: how long the mock "paints" for. `excludedSpots`: spots with no AI (Estate Court
// swaps the whole scene picture, so there is no layer to restyle).
export const AI_RULES = {
  pricePoints: 100,
  paidJobsPerUserPerDay: 3,
  globalDailyCap: 200,
  timeoutMs: 90000,
  liveTimeoutMs: 240000,
  freeRetriesPerPaidJob: 1,
  autoRetries: 1,
  queue: { concurrency: 2, perMinute: 50 },
  watermarkDefault: true,
  size: '1536x1024',
  maxReferenceImages: 10,
  safetyIdSalt: 'dh-exterior',
  mockDelayMs: 50,
  excludedSpots: ['estate-court'],
}

// Where Seedream (Volcengine Ark) lives, and the fixed parts of every request. The environment
// can override `endpoint` (ARK_ENDPOINT) and `model` (ARK_MODEL). `keyFile` is looked for in the
// home folder when ARK_API_KEY is not set.
export const AI_PROVIDER = {
  endpoint: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
  model: 'doubao-seedream-5-5-261028',
  outputFormat: 'png',
  responseFormat: 'b64_json',
  keyFile: '.ark-api-key',
}

// What happens to a generated picture before it goes in the yard (server/ai/postprocess.js).
// Alpha is 0 (clear) to 255 (solid). A "fully transparent" pixel has alpha <= `transparentMaxAlpha`
// (0, so exactly clear) and an "opaque" pixel has alpha >= `opaqueMinAlpha`.
//   `usefulAlphaMinShare`: the least share of fully transparent pixels for a picture to count as
//     a real cut-out (below that Seedream ignored the request and sent a solid picture).
//   `blankMaxOpaqueShare`: a picture with a smaller share of opaque pixels than this is blank.
//   `trimMinAlpha`: pixels with alpha above this count as part of the object when trimming it.
//   `canvas`: the size of every finished layer, the same as the generated picture.
//   `magenta`: the backup background. A pixel is keyed out when red and blue are within
//     `tolerance` of 255 and green is within `tolerance` of 0. `featherPx` is how many pixels of
//     the object's edge are made semi-clear (`featherAlpha` of their alpha) to hide the jagged
//     seam, and edge pixels with a pink cast (red and blue more than `despillExcess` above
//     green) are greyed back to the green level.
//   `files`, `webp`: what finalize writes into the design's folder: `original` is the generator's
//     answer untouched, `layer` the fitted full-canvas picture, then the WebP copies of the layer
//     (`widths` in pixels, never enlarged) and `thumb`, the trimmed object alone, which fits inside
//     a `thumbWidth` square. Qualities are 1-100.
export const POSTPROCESS = {
  transparentMaxAlpha: 0,
  opaqueMinAlpha: 250,
  usefulAlphaMinShare: 0.05,
  blankMaxOpaqueShare: 0.01,
  trimMinAlpha: 8,
  canvas: { w: 1536, h: 1024 },
  magenta: { r: 255, g: 0, b: 255, tolerance: 70, featherPx: 1, featherAlpha: 0.5, despillExcess: 40 },
  files: { original: 'original.png', layer: 'layer.png', webp1024: '1024.webp', webp1536: '1536.webp', thumb: 'thumb.webp' },
  webp: { widths: { webp1024: 1024, webp1536: 1536 }, thumbWidth: 256, quality: 85, alphaQuality: 95 },
}

// The label of the design panel's "Create" button; the price is the one in AI_RULES.
export const AI_CREATE_LABEL = `✨ Create a new one · ${AI_RULES.pricePoints} pts`

// What the screen does while a job runs (src/game/AiCreate.jsx, useAiJob.js).
// `pollMs`: how often the job is asked for while it runs (not while the page is hidden).
// `stages`: what the member is told for each status of a running job, in order. They are honest
// about where the job is, and they are read out (aria-live) as they change.
export const AI_UI = {
  pollMs: 2000,
  stages: [
    { status: 'queued', text: 'Waiting for the studio…' },
    { status: 'sending', text: 'Sending your idea…' },
    { status: 'painting', text: 'Painting…' },
    { status: 'finishing', text: 'Finishing touches…' },
    { status: 'fitting', text: 'Fitting it into your yard…' },
  ],
}

// Section 1: sent with every prompt (matches the delivered art).
export const STYLE_ANCHOR =
  'Hand-drawn storybook illustration, soft watercolor washes with colored-pencil texture, ' +
  'fine warm-brown ink outlines, gentle shading, muted natural palette of sage green, cream, ' +
  'terracotta and dusty blue, cozy and calm, consistent with the reference images.'

// Section 1: the rules for a design that sits on the yard. {object_name} is filled in per spot.
export const LAYER_RULES =
  'Draw only the {object_name}. Keep exactly the same position, size and perspective as in the ' +
  'reference layer. Transparent background, no ground outside the object, no text, no people, ' +
  'no animals, no frame.'

// The same rules for the backup attempt, when Seedream ignored "transparent background": the object
// goes on a flat #FF00FF sheet, which server/ai/postprocess.js keys out. Used instead of LAYER_RULES.
export const MAGENTA_LAYER_RULES =
  'Draw only the {object_name}. Keep exactly the same position, size and perspective as in the ' +
  'reference layer. Place it on a flat, solid #FF00FF magenta background with no gradient, no ' +
  'shadow and no texture, and use no magenta or pink in the object itself. No ground outside the ' +
  'object, no text, no people, no animals, no frame.'

// Section 2: the Remix template (restyle an existing design). Every {placeholder} is filled by
// buildRemixPrompt: the two anchors first, then the object name and the four chip phrases.
export const REMIX_TEMPLATE = [
  '{STYLE_ANCHOR}',
  'Restyle the {object_name} from the first reference image.',
  'Change: {colour_phrase}{season_phrase}{style_phrase}{extra_phrase}.',
  'Keep its shape, footprint and placement the same.',
  '{LAYER_RULES}',
].join('\n')

// Chips shared by every spot. Each has a short lowercase `id` (what the client sends), a `label`
// (what the button says) and a `phrase` (what goes into the prompt). A phrase after the first
// starts with a comma; buildRemixPrompt drops the comma when it is the first phrase in the line.
export const CHIPS = {
  colour: [
    { id: 'warm', label: 'Warm sunset', phrase: 'warm peach, coral and golden tones' },
    { id: 'cool', label: 'Cool blues', phrase: 'soft blues, lavender and silver-green' },
    { id: 'pastel', label: 'Pastel', phrase: 'pale pink, mint and butter-yellow' },
    { id: 'white', label: 'Classic white', phrase: 'white and cream blooms with deep green leaves' },
  ],
  season: [
    { id: 'spring', label: 'Spring', phrase: ', fresh spring growth and blossoms' },
    { id: 'summer', label: 'Summer', phrase: ', full summer bloom' },
    { id: 'autumn', label: 'Autumn', phrase: ', autumn colours with a few fallen leaves' },
    { id: 'winter', label: 'Winter', phrase: ', a light dusting of snow and frost' },
  ],
  style: [
    { id: 'rustic', label: 'Rustic', phrase: ', rustic and slightly wild' },
    { id: 'romantic', label: 'Romantic', phrase: ', romantic and soft' },
    { id: 'grand', label: 'Grand', phrase: ', formal and elegant' },
  ],
}

// The chip groups in the order they appear in the prompt. `extra` is the spot's own group.
export const CHIP_GROUPS = ['colour', 'season', 'style', 'extra']

// Spot-specific object names and extra chips, keyed by the real spot ids in game.config.js.
// `extras` is one group per spot ({ label, options }) or null when the spot has none. Spots that
// are not in the design's table (the Estate lawn and dining) use a generic name and no extras.
// Estate Court is not here: it is excluded from AI (AI_RULES.excludedSpots).
export const SPOT_AI = {
  'cottage-path': {
    objectName: 'garden path',
    extras: {
      label: 'Material',
      options: [
        { id: 'stepping-stones', label: 'Stepping stones', phrase: ', made of stepping stones' },
        { id: 'brick', label: 'Brick', phrase: ', made of brick' },
        { id: 'gravel', label: 'Gravel', phrase: ', made of gravel' },
        { id: 'moss-stone', label: 'Moss and stone', phrase: ', made of moss and stone' },
        { id: 'timber', label: 'Timber', phrase: ', made of timber' },
      ],
    },
  },
  'cottage-flowers': {
    objectName: 'pair of flower beds',
    extras: {
      label: 'Flowers',
      options: [
        { id: 'lavender', label: 'Lavender', phrase: ', with lavender' },
        { id: 'roses', label: 'Roses', phrase: ', with roses' },
        { id: 'daisies', label: 'Daisies', phrase: ', with daisies' },
        { id: 'tulips', label: 'Tulips', phrase: ', with tulips' },
        { id: 'wildflowers', label: 'Wildflowers', phrase: ', with wildflowers' },
      ],
    },
  },
  'farmhouse-seating': {
    objectName: 'outdoor seating set',
    extras: {
      label: 'Material',
      options: [
        { id: 'weathered-wood', label: 'Weathered wood', phrase: ', made of weathered wood' },
        { id: 'wicker', label: 'Wicker', phrase: ', made of wicker' },
        { id: 'painted-metal', label: 'Painted metal', phrase: ', made of painted metal' },
        { id: 'blanket', label: 'With a checked blanket', phrase: ', with a checked blanket' },
      ],
    },
  },
  'farmhouse-beds': {
    objectName: 'raised garden beds',
    extras: {
      label: 'Planting',
      options: [
        { id: 'vegetables', label: 'Vegetables', phrase: ', planted with vegetables' },
        { id: 'herbs', label: 'Herbs', phrase: ', planted with herbs' },
        { id: 'cut-flowers', label: 'Cut flowers', phrase: ', planted with cut flowers' },
        { id: 'pumpkins', label: 'Pumpkins', phrase: ', planted with pumpkins' },
      ],
    },
  },
  'manor-garden': {
    objectName: 'formal garden',
    extras: {
      label: 'Feature',
      options: [
        { id: 'rose-arch', label: 'Rose arch', phrase: ', featuring a rose arch' },
        { id: 'topiary', label: 'Topiary', phrase: ', featuring topiary' },
        { id: 'sundial', label: 'Sundial', phrase: ', featuring a sundial' },
        { id: 'clipped-hedges', label: 'Clipped hedges', phrase: ', featuring clipped hedges' },
      ],
    },
  },
  'manor-patio': {
    objectName: 'patio furniture set',
    extras: {
      label: 'Feature',
      options: [
        { id: 'fire-pit', label: 'Fire pit', phrase: ', featuring a fire pit' },
        { id: 'parasol', label: 'Parasol', phrase: ', featuring a parasol' },
        { id: 'lanterns', label: 'Lanterns', phrase: ', featuring lanterns' },
        { id: 'potted-citrus', label: 'Potted citrus', phrase: ', featuring potted citrus' },
      ],
    },
  },
  'estate-entrance': {
    objectName: 'entrance centerpiece',
    extras: {
      label: 'Feature',
      options: [
        { id: 'tiered-fountain', label: 'Tiered fountain', phrase: ', featuring a tiered fountain' },
        { id: 'statue', label: 'Statue', phrase: ', featuring a statue' },
        { id: 'flower-urn', label: 'Flower urn', phrase: ', featuring a flower urn' },
        { id: 'obelisk', label: 'Obelisk', phrase: ', featuring an obelisk' },
      ],
    },
  },
  'estate-lawn': { objectName: 'lawn setting', extras: null },
  'estate-dining': { objectName: 'dining setting', extras: null },
  'estate-pool': {
    objectName: 'row of pool loungers and umbrellas',
    extras: {
      label: 'Umbrella',
      options: [
        { id: 'striped', label: 'Striped', phrase: ', with striped umbrellas' },
        { id: 'scalloped', label: 'Scalloped', phrase: ', with scalloped umbrellas' },
        { id: 'solid', label: 'Solid', phrase: ', with solid-colour umbrellas' },
      ],
    },
  },
  'estate-lake': {
    objectName: 'lakeside pavilion with boat',
    extras: {
      label: 'Structure or boat',
      options: [
        { id: 'gazebo', label: 'Gazebo', phrase: ', built as a gazebo' },
        { id: 'pergola', label: 'Pergola', phrase: ', built as a pergola' },
        { id: 'boathouse', label: 'Boathouse', phrase: ', built as a boathouse' },
        { id: 'canoe', label: 'Canoe', phrase: ', with a canoe' },
        { id: 'rowboat', label: 'Rowboat', phrase: ', with a rowboat' },
      ],
    },
  },
}
