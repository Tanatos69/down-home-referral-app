import { GameError } from '../domain/errors.js'

// Express error middleware for the whole app: a GameError becomes its HTTP status and
// { error, code?, ...details }. Anything else is a bug and goes on to Express's own 500. Express 5
// passes errors thrown (or rejected) in a route to this.
export function gameErrorHandler(error, req, res, next) {
  if (!(error instanceof GameError)) return next(error)
  res.status(error.status).json({ ...error.details, error: error.message, ...(error.code && { code: error.code }) })
}
