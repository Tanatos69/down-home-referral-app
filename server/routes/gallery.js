import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { hideAiDesign } from '../domain/aiDesigns.js'
import { listGallery } from '../domain/gallery.js'
import { readMe } from '../domain/me.js'
import { getSpot } from '../domain/spots.js'
import { getYard } from '../domain/yard.js'

// The gallery of the one mock member.
//   GET  /api/gallery           -> [{ id, publicId, spotId, thumb, createdAt, hidden, kind: 'ai' | 'standard' }]
//        AI designs first (newest first, hidden ones too, with hidden: true), then owned standard designs.
//        `id` is the design ref; `thumb` and every file are URLs the browser can load.
//   POST /api/gallery/:id/hide  -> the yard of the design's house + `me` (like the yard POSTs)
//        Hides one of the member's AI designs: it leaves the yard and cannot be put on show; if it was
//        on show, the spot falls back to its latest standard design. 404 for anything else.
export function galleryRouter(db) {
  const router = Router()
  const userId = SEED_USER.id

  router.get('/gallery', async (req, res) => {
    res.json(await listGallery(db, userId))
  })

  router.post('/gallery/:id/hide', async (req, res) => {
    const { spotId } = await hideAiDesign(db, req.params.id, { userId })
    res.json({ ...(await getYard(db, userId, getSpot(spotId).house)), me: await readMe(db, userId) })
  })

  return router
}
