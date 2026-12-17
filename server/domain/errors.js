// A problem the caller caused and should be told about: bad input, an order that does
// not exist, a hold that was already charged. Routes turn `status` into the HTTP status.
// `code` is an optional machine-readable name (for example INSUFFICIENT_BLOOMS) that the
// client can act on without reading the message. `details` is an optional object of extra
// fields for the client (for example { jobId } with JOB_ACTIVE); the error handler adds them to
// the JSON body next to `error` and `code`.
// Anything else thrown is a bug and stays a 500.
export class GameError extends Error {
  constructor(message, status = 400, code = undefined, details = undefined) {
    super(message)
    this.name = 'GameError'
    this.status = status
    this.code = code
    this.details = details
  }
}
