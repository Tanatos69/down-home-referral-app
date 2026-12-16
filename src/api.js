// Thin JSON client for the Express server. Paths are relative (`/api/...`);
// Vite forwards them to the server in development.

async function request(method, path, body, idempotencyKey) {
  const headers = { Accept: 'application/json' }
  const init = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  const res = await fetch(path, init)
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }

  if (!res.ok) {
    throw { status: res.status, error: data?.error ?? res.statusText, code: data?.code }
  }
  return data
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body, { idempotencyKey } = {}) => request('POST', path, body, idempotencyKey),
}
