// What the job runner throws and stores. `code` is a short machine-readable name that ends up in
// ai_jobs.error and in the answer of GET /api/ai/jobs/:id: TIMEOUT (took too long), STALE (a restart
// left the job behind), BAD_REFERENCE (the pictures of the design could not be loaded),
// BAD_RESPONSE (the generator sent no picture), GONE (the job was settled or removed while it ran).
// Errors from the generator (SeedreamError: FILTERED, RATE_LIMIT, HTTP_<n>, NETWORK, ...) and from
// postprocess.js (BLANK, OPAQUE) carry their own codes; anything without one is INTERNAL.
export class JobError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'JobError'
    this.code = code
  }
}
