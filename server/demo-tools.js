// Whether the demo controls (orders, friends, skip a day, reset) answer. They are on everywhere except in
// production, where DEMO_TOOLS=1 turns them back on for a test link. Only the exact value 1 counts.
//
// This is not the lock of the placement editor (routes/dev.js): that tool writes shared/placements.json,
// so it follows NODE_ENV alone and stays locked in production whatever DEMO_TOOLS says.
export const demoToolsOn = () => process.env.NODE_ENV !== 'production' || process.env.DEMO_TOOLS === '1'
