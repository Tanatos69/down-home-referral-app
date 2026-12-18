// Where the pictures of a generated design are kept. A store holds files by path, `<sha256>/<file>`:
//   exists(path)                       -> Promise<boolean>
//   write(path, bytes, contentType)    -> Promise<void>; never replaces a file that is already there
//   read(path)                         -> Promise<Buffer>; rejects when there is no such file
// Two stores: the disk (local runs and tests, served by server/app.js at /files/designs) and Vercel Blob
// (production, where the pictures are public and the browser loads them from DESIGNS_BASE_URL).
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { put as blobPut } from '@vercel/blob'

// Where the disk store keeps the pictures by default: server/storage/designs, wherever the process started.
export const DESIGNS_DIR = resolve(import.meta.dirname, '../storage/designs')

export function diskStore(dir = DESIGNS_DIR) {
  const full = (path) => join(dir, path)
  return {
    kind: 'disk',
    dir,
    exists: (path) => access(full(path)).then(() => true, () => false),
    async write(path, bytes) {
      await mkdir(dirname(full(path)), { recursive: true })
      try {
        await writeFile(full(path), bytes, { flag: 'wx' }) // wx: fail rather than overwrite
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
    },
    read: (path) => readFile(full(path)),
  }
}

// `put` is @vercel/blob's put (a fake in tests); `baseUrl` is the public address of the `designs/` folder
// of the store, for example https://<store id>.public.blob.vercel-storage.com/designs.
export function blobStore({ put = blobPut, fetchImpl = globalThis.fetch, baseUrl }) {
  const url = (path) => `${baseUrl.replace(/\/+$/, '')}/${path}`
  return {
    kind: 'blob',
    async exists(path) {
      const reply = await fetchImpl(url(path), { method: 'HEAD' })
      return reply.ok
    },
    async write(path, bytes, contentType) {
      try {
        // The file name stays as it is (no random suffix), so the URL can be built from the path alone.
        await put(`designs/${path}`, bytes, { access: 'public', addRandomSuffix: false, allowOverwrite: false, contentType })
      } catch (error) {
        if (!/already exists/i.test(String(error?.message))) throw error
      }
    },
    async read(path) {
      const reply = await fetchImpl(url(path))
      if (!reply.ok) throw new Error(`The design file ${path} could not be read (HTTP ${reply.status})`)
      return Buffer.from(await reply.arrayBuffer())
    },
  }
}

// The store this process uses: Blob when BLOB_READ_WRITE_TOKEN is set (production), else the disk.
// Read from the environment on every call, because server/index.js loads .env after the imports.
export function designStoreFromEnv() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return diskStore()
  const baseUrl = process.env.DESIGNS_BASE_URL
  if (!baseUrl) throw new Error('DESIGNS_BASE_URL is needed when BLOB_READ_WRITE_TOKEN is set: it is the public address of the designs/ folder of the Blob store')
  return blobStore({ baseUrl })
}
