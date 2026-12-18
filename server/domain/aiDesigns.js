// A member's AI designs: the gallery rows, their ids and file URLs, and hiding them. The job
// runner (ai/jobs.js) adds a design when a job succeeds; the yard (domain/yard.js) lists them.
//
// A design is referred to by `ai:<ulid>` wherever a design ref is used (owned_designs,
// equipped, the equip route). Its files live in the design store (ai/designStore.js) under
// <sha256>/<file> and are served read-only at <designs base>/<sha256>/<file>.
import { randomBytes } from 'node:crypto'
import { transaction } from '../db/index.js'
import { equipDesign, ownDesign } from './designs.js'
import { GameError } from './errors.js'
import { logEvent } from './events.js'

export const AI_REF_PREFIX = 'ai:'
// Where the pictures are served from: this server's /files/designs, or (production) the Blob store's public
// address in DESIGNS_BASE_URL. Read on every call, because server/index.js loads .env after the imports.
export const DEFAULT_DESIGNS_URL = '/files/designs'
const designsBase = () => process.env.DESIGNS_BASE_URL?.replace(/\/+$/, '') || DEFAULT_DESIGNS_URL

export const isAiRef = (ref) => typeof ref === 'string' && ref.startsWith(AI_REF_PREFIX)
export const ulidOf = (ref) => ref.slice(AI_REF_PREFIX.length)

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // no I, L, O or U
const TIME_LIMIT = 2 ** 48

// A ULID: 10 characters for the time in milliseconds (48 bits), then 16 random ones (80 bits,
// from node:crypto). Ids made later sort later. Written here so the project needs no package.
export function ulid(now = Date.now()) {
  if (!Number.isInteger(now) || now < 0 || now >= TIME_LIMIT) throw new RangeError('ulid: time must be a whole number of milliseconds below 2^48')
  let time = ''
  for (let rest = now, i = 0; i < 10; i++, rest = Math.floor(rest / 32)) time = CROCKFORD[rest % 32] + time
  let random = ''
  for (let bits = BigInt(`0x${randomBytes(10).toString('hex')}`), i = 0; i < 16; i++, bits >>= 5n) {
    random = CROCKFORD[Number(bits & 31n)] + random
  }
  return time + random
}

// DH-<HOUSE>-<SPOT>-<serial6>: the house in capitals, the spot's id without its house prefix
// and with anything that is not a letter dropped, and the design row's id padded to 6 digits.
export function publicIdFor(spot, serial) {
  const house = spot.house.toUpperCase()
  const name = spot.id
    .slice(spot.house.length + 1)
    .replace(/[^a-z]/gi, '')
    .toUpperCase()
  return `DH-${house}-${name}-${String(serial).padStart(6, '0')}`
}

export const designUrl = (sha256, file) => `${designsBase()}/${sha256}/${file}`

// What the client needs to show a design: its ref, its public id and the URLs of its pictures.
// `layer` is a full scene-sized picture (1536 x 1024), drawn over the scene at its origin.
export function designView(row) {
  const files = JSON.parse(row.files)
  return {
    ref: `${AI_REF_PREFIX}${row.ulid}`,
    publicId: row.public_id,
    files: {
      webp1024: designUrl(row.sha256, files.webp1024),
      webp1536: designUrl(row.sha256, files.webp1536),
      thumb: designUrl(row.sha256, files.thumb),
    },
  }
}

// Every AI design the member has made, hidden ones included, oldest first.
export async function aiDesignRows(db, userId) {
  return db.prepare('select * from ai_designs where owner_id = ? order by id').all(userId)
}

// Records a finished design and makes the member own it (it is not put on show: the member
// previews it and keeps it). `spot` is the spot object from game.config.js, `files` what
// finalize returned, `params` anything worth keeping about how it was made. The serial in the
// public id is the row's id. Returns { id, ulid, ref, publicId }.
export async function addAiDesign(db, { userId, spot, sha256, files, params, now = new Date() }) {
  return transaction(db, async () => {
    // The next number from the table's own sequence: two jobs finishing together never get the same one.
    const { id } = await db.prepare("select nextval(pg_get_serial_sequence('ai_designs', 'id')) as id").get()
    const key = ulid(now.getTime())
    const publicId = publicIdFor(spot, id)
    await db.prepare(
      `insert into ai_designs (id, ulid, public_id, owner_id, spot_id, sha256, files, params, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, key, publicId, userId, spot.id, sha256, JSON.stringify(files), JSON.stringify(params), sqlTime(now))
    const ref = `${AI_REF_PREFIX}${key}`
    await ownDesign(db, userId, spot.id, ref, 'ai')
    return { id, ulid: key, ref, publicId }
  })
}

// 'YYYY-MM-DD HH:MM:SS' in UTC, the form the schema's created_at defaults write.
export const sqlTime = (date) => date.toISOString().slice(0, 19).replace('T', ' ')

// True when `ref` is a hidden AI design of the member.
export async function isHiddenAiRef(db, userId, ref) {
  if (!isAiRef(ref)) return false
  const row = await db.prepare('select hidden from ai_designs where ulid = ? and owner_id = ?').get(ulidOf(ref), userId)
  return row?.hidden === 1
}

// Hides an AI design: it drops out of the member's owned designs and cannot be put on show. The
// row and its files stay. If it was on show, the spot's most recent standard design takes its
// place (or the spot shows nothing). Pass { userId } to check the design belongs to that member
// (a member hiding their own); leave it out for a moderator. Hiding twice changes nothing.
// A design that does not exist, or is someone else's, is a 404. Returns { spotId }.
export async function hideAiDesign(db, designRef, { userId } = {}) {
  const notFound = () => new GameError('Design not found', 404)
  if (!isAiRef(designRef)) throw notFound()

  return transaction(db, async () => {
    const row = await db.prepare('select id, owner_id, spot_id, hidden from ai_designs where ulid = ?').get(ulidOf(designRef))
    if (!row || (userId !== undefined && row.owner_id !== userId)) throw notFound()
    if (row.hidden === 1) return { spotId: row.spot_id }

    await db.prepare('update ai_designs set hidden = 1 where id = ?').run(row.id)
    let fellBackTo = null
    const shown = await db.prepare('select design_ref from equipped where user_id = ? and spot_id = ?').get(row.owner_id, row.spot_id)
    if (shown?.design_ref === designRef) {
      const standard = await db
        .prepare(
          `select design_ref from owned_designs where user_id = ? and spot_id = ? and source = 'design'
           order by acquired_at desc, seq desc limit 1`,
        )
        .get(row.owner_id, row.spot_id)
      if (standard) {
        await equipDesign(db, row.owner_id, row.spot_id, standard.design_ref)
        fellBackTo = standard.design_ref
      } else {
        await db.prepare('delete from equipped where user_id = ? and spot_id = ?').run(row.owner_id, row.spot_id)
      }
    }
    await logEvent(db, row.owner_id, 'ai_hide', { spotId: row.spot_id, designRef, fellBackTo })
    return { spotId: row.spot_id }
  })
}
