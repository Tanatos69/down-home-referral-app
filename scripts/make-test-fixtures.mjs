// Rebuilds the small pictures in server/test/fixtures (run: node scripts/make-test-fixtures.mjs).
// The pictures are committed, so tests never need to run this; it is here so they can be remade.
// It lives here and not beside them because `node --test` runs every .js/.mjs file under a
// folder called test, which would run this script (and rewrite the pictures) during the tests.
// All three show the same made-up object, a green bush on a brown pot, 96 x 64 pixels:
//   transparent-object.png  the object on a clear background (what a good Seedream answer looks like)
//   on-magenta.png          the object on solid #FF00FF (the backup request)
//   opaque-white.png        the object on solid white, no alpha channel (a solid answer to a
//                           request for a clear background)
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const WIDTH = 96
const HEIGHT = 64

const OBJECT = `
  <svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
    <ellipse cx="48" cy="26" rx="26" ry="20" fill="#3c8a4a"/>
    <rect x="36" y="44" width="24" height="16" rx="3" fill="#8a5a3a"/>
  </svg>`

const here = (name) => fileURLToPath(new URL(`../server/test/fixtures/${name}`, import.meta.url))
const object = () => sharp(Buffer.from(OBJECT))

await writeFile(here('transparent-object.png'), await object().png().toBuffer())

// flatten() paints the clear pixels with the colour and drops the alpha channel.
const onColour = async (background, file) => writeFile(here(file), await object().flatten({ background }).png().toBuffer())
await onColour({ r: 255, g: 0, b: 255 }, 'on-magenta.png')
await onColour({ r: 255, g: 255, b: 255 }, 'opaque-white.png')
