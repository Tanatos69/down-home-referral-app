// The gallery: every design the member has, for the Gallery screen. AI designs first (newest first,
// hidden ones included and marked), then the standard designs they own, newest first.
import { readFileSync } from 'node:fs'
import { MANIFEST_FILE } from '../ai/references.js'
import { aiDesignRows, designView } from './aiDesigns.js'

// The database's 'YYYY-MM-DD HH:MM:SS' (UTC) as an ISO time the browser parses the same way everywhere.
const isoTime = (text) => new Date(`${text.replace(' ', 'T')}Z`).toISOString()

// [{ id, publicId, spotId, thumb, createdAt, hidden, kind }]
//   id        the design ref ('ai:<ulid>' or a standard option id): what equip and hide take
//   publicId  DH-<HOUSE>-<SPOT>-<serial6> for an AI design, null for a standard one
//   thumb     a URL: the stored thumbnail, or the option's thumbnail from the manifest
//   kind      'ai' or 'standard'
export async function listGallery(db, userId, { manifestFile = MANIFEST_FILE } = {}) {
  const ai = (await aiDesignRows(db, userId))
    .reverse()
    .map((row) => ({
      id: designView(row).ref,
      publicId: row.public_id,
      spotId: row.spot_id,
      thumb: designView(row).files.thumb,
      createdAt: isoTime(row.created_at),
      hidden: row.hidden === 1,
      kind: 'ai',
    }))

  const thumbs = new Map(JSON.parse(readFileSync(manifestFile, 'utf8')).options.map((option) => [option.id, option.files.thumb]))
  const standard = (
    await db
      .prepare("select design_ref, spot_id, acquired_at from owned_designs where user_id = ? and source = 'design' order by seq desc")
      .all(userId)
  ).map((row) => ({
      id: row.design_ref,
      publicId: null,
      spotId: row.spot_id,
      thumb: thumbs.get(row.design_ref) ?? null,
      createdAt: isoTime(row.acquired_at),
      hidden: false,
      kind: 'standard',
    }))
  return [...ai, ...standard]
}
