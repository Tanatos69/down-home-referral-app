// A problem the caller caused and should be told about: bad input, an order that does
// not exist, a hold that was already charged. Routes turn `status` into the HTTP status.
// Anything else thrown is a bug and stays a 500.
export class GameError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'GameError'
    this.status = status
  }
}
