// The design store (server/ai/designStore.js): where the pictures of a generated design are kept. The
// disk store is used locally and in tests, the Blob store in production. The Blob store is tested
// with fakes for `put` and `fetch`, so no test touches the network.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { blobStore, designStoreFromEnv, diskStore } from '../ai/designStore.js'

const BASE = 'https://store123.public.blob.vercel-storage.com/designs'

// A pretend Blob service: `put` keeps bytes by pathname and refuses to overwrite, like the real one;
// `fetch` serves them back at BASE/<path>.
function fakeBlob() {
  const files = new Map()
  const puts = []
  return {
    files,
    puts,
    put: async (pathname, body, options) => {
      puts.push({ pathname, options })
      if (files.has(pathname)) throw new Error('Vercel Blob: This blob already exists, use `allowOverwrite: true` if you want to overwrite it.')
      files.set(pathname, Buffer.from(body))
      return { url: `${BASE}/${pathname.slice('designs/'.length)}` }
    },
    fetchImpl: async (url, { method = 'GET' } = {}) => {
      const bytes = files.get(`designs/${String(url).slice(BASE.length + 1)}`)
      if (!bytes) return { ok: false, status: 404 }
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), method }
    },
  }
}

function stores(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dh-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const blob = fakeBlob()
  return [
    ['disk', diskStore(dir)],
    ['blob', blobStore({ put: blob.put, fetchImpl: blob.fetchImpl, baseUrl: BASE })],
  ]
}

test('both stores: a written file exists and reads back as the same bytes', async (t) => {
  for (const [name, store] of stores(t)) {
    assert.equal(await store.exists('abc/thumb.webp'), false, `${name}: not there yet`)
    await store.write('abc/thumb.webp', Buffer.from('one'), 'image/webp')
    assert.equal(await store.exists('abc/thumb.webp'), true, `${name}: now there`)
    assert.deepEqual(await store.read('abc/thumb.webp'), Buffer.from('one'), name)
  }
})

test('both stores: writing a path that already has a file leaves the first file alone and does not throw', async (t) => {
  for (const [name, store] of stores(t)) {
    await store.write('abc/original.png', Buffer.from('first'), 'image/png')
    await store.write('abc/original.png', Buffer.from('second'), 'image/png')
    assert.deepEqual(await store.read('abc/original.png'), Buffer.from('first'), name)
  }
})

test('both stores: reading a file that is not there rejects', async (t) => {
  for (const [name, store] of stores(t)) {
    await assert.rejects(() => store.read('nope/layer.png'), undefined, name)
  }
})

test('the Blob store writes under designs/, public, with the file name kept and its content type', async () => {
  const blob = fakeBlob()
  const store = blobStore({ put: blob.put, fetchImpl: blob.fetchImpl, baseUrl: BASE })
  await store.write('abc/layer.png', Buffer.from('x'), 'image/png')
  assert.equal(blob.puts.length, 1)
  assert.equal(blob.puts[0].pathname, 'designs/abc/layer.png')
  assert.equal(blob.puts[0].options.access, 'public')
  assert.equal(blob.puts[0].options.addRandomSuffix, false)
  assert.equal(blob.puts[0].options.allowOverwrite, false)
  assert.equal(blob.puts[0].options.contentType, 'image/png')
})

test('the Blob store passes on any put error that is not "already exists"', async () => {
  const store = blobStore({ put: async () => { throw new Error('Vercel Blob: No token found') }, fetchImpl: async () => ({ ok: false, status: 404 }), baseUrl: BASE })
  await assert.rejects(() => store.write('abc/x.png', Buffer.from('x'), 'image/png'), /No token/)
})

test('designStoreFromEnv picks the disk store without a Blob token and the Blob store with one', () => {
  const saved = { token: process.env.BLOB_READ_WRITE_TOKEN, base: process.env.DESIGNS_BASE_URL }
  try {
    delete process.env.BLOB_READ_WRITE_TOKEN
    assert.equal(designStoreFromEnv().kind, 'disk')

    process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_test_secret'
    delete process.env.DESIGNS_BASE_URL
    assert.throws(() => designStoreFromEnv(), /DESIGNS_BASE_URL/)
    process.env.DESIGNS_BASE_URL = BASE
    assert.equal(designStoreFromEnv().kind, 'blob')
  } finally {
    for (const [key, value] of [['BLOB_READ_WRITE_TOKEN', saved.token], ['DESIGNS_BASE_URL', saved.base]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
