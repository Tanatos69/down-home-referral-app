// Thin JSON client for the Express server. Paths are relative (`/api/...`);
// Vite forwards them to the server in development.
//
// A failed call throws { status, error, code, ...the rest of the error body }: `status` is the HTTP
// status (0 when there was no answer at all: { status: 0, error: 'network', code: 'NETWORK' }).

async function request(method, path, body, idempotencyKey) {
  const headers = { Accept: 'application/json' }
  const init = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  let res
  let text
  try {
    res = await fetch(path, init)
    text = await res.text()
  } catch {
    // The request never got an answer (offline, the server is down, the connection dropped).
    throw { status: 0, error: 'network', code: 'NETWORK' }
  }
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }

  if (!res.ok) {
    // `jobId` and the like ride along: some refusals say which thing they are about (JOB_ACTIVE).
    throw { ...(data && typeof data === 'object' ? data : {}), status: res.status, error: data?.error ?? `HTTP ${res.status}`, code: data?.code }
  }
  return data
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body, { idempotencyKey } = {}) => request('POST', path, body, idempotencyKey),
}
