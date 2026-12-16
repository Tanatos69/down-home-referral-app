import { Router } from 'express'
import { SEED_USER } from '../../shared/game.config.js'
import { readMe } from '../domain/me.js'
import { getOption, getSpot } from '../domain/spots.js'
import { buyDesign, equip, getYard, markRevealed, pickFree } from '../domain/yard.js'

// The yard of the one mock member. Every answer is the yard of one house (the shape of
// getYard in domain/yard.js) plus `me`, the member after the change in the shape of
// GET /api/me, so the client can redraw the scene and the meter from one answer:
//   GET  /api/yard/:house                    -> yard + me   (a house above the member: locked)
//   POST /api/yard/pick     { spotId, optionId }   -> the free design, owned and equipped
//   POST /api/yard/buy      { optionId }           -> another design, owned (not equipped)
//   POST /api/yard/equip    { spotId, designRef }  -> show an owned design
//   POST /api/yard/revealed { spotId }             -> the reveal of a new spot has played
// The POST answers carry the yard of the house the spot is in. Errors are { error, code? }:
// 400 for a bad body, 404 for an unknown house, spot or design, 409 for a refused action
// (a locked spot, a design not owned or already owned, not enough blooms: code
// INSUFFICIENT_BLOOMS).
export function yardRouter(db) {
  const router = Router()
  const userId = SEED_USER.id

  const answer = (house) => ({ ...getYard(db, userId, house), me: readMe(db, userId) })

  router.get('/yard/:house', (req, res) => {
    res.json(answer(req.params.house))
  })

  router.post('/yard/pick', (req, res) => {
    const { spotId, optionId } = req.body ?? {}
    pickFree(db, userId, spotId, optionId)
    res.json(answer(getSpot(spotId).house))
  })

  router.post('/yard/buy', (req, res) => {
    const { optionId } = req.body ?? {}
    buyDesign(db, userId, optionId)
    res.json(answer(getOption(optionId).spot.house))
  })

  router.post('/yard/equip', (req, res) => {
    const { spotId, designRef } = req.body ?? {}
    equip(db, userId, spotId, designRef)
    res.json(answer(getSpot(spotId).house))
  })

  router.post('/yard/revealed', (req, res) => {
    const { spotId } = req.body ?? {}
    markRevealed(db, userId, spotId)
    res.json(answer(getSpot(spotId).house))
  })

  return router
}
