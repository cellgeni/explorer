import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import {
  clearTranscriptScanCache,
  createTranscriptScanCache,
  TRANSCRIPT_SCAN_CACHE_NAME,
  type TranscriptScanKey,
} from './transcriptScanCache'

const KEY: TranscriptScanKey = {
  namespace: 'atera-scan',
  url: 'https://example.test/outs.zip/transcripts.zarr.zip',
  version: '48600000000 "etag"',
  selection: '{"kind":"box","bbox":{"minX":0,"minY":0,"maxX":100,"maxY":100}}',
}

describe('transcript scan cache', () => {
  it('keeps a scan by file version and selection, in its own database', async () => {
    const indexedDb = new FakeIDBFactory()
    const cache = createTranscriptScanCache({ indexedDB: indexedDb })

    await cache?.write(KEY, Uint8Array.from([1, 2, 3, 4]))

    expect(Array.from(new Uint8Array((await cache?.read(KEY)) ?? []))).toEqual([
      1, 2, 3, 4,
    ])
    expect(await cache?.read({ ...KEY, selection: '{"kind":"box"}' })).toBeNull()
    expect(await cache?.read({ ...KEY, version: '48600000000 "other"' })).toBeNull()
    expect((await indexedDb.databases()).map((database) => database.name)).toEqual([
      TRANSCRIPT_SCAN_CACHE_NAME,
    ])
  })

  it('keeps a scan larger than a cached range', async () => {
    const cache = createTranscriptScanCache({ indexedDB: new FakeIDBFactory() })
    const bytes = new Uint8Array(12 * 1024 * 1024).fill(7)

    await cache?.write(KEY, bytes)

    expect((await cache?.read(KEY))?.byteLength).toBe(bytes.byteLength)
  })

  it('keeps nothing for an address with credentials', async () => {
    const cache = createTranscriptScanCache({ indexedDB: new FakeIDBFactory() })
    const signed = { ...KEY, url: `${KEY.url}?X-Amz-Signature=fake-signature` }

    await cache?.write(signed, Uint8Array.from([1]))

    expect(await cache?.read(signed)).toBeNull()
  })

  it('is deleted by Clear Saved Data', async () => {
    const indexedDb = new FakeIDBFactory()
    await createTranscriptScanCache({ indexedDB: indexedDb })?.write(
      KEY,
      Uint8Array.from([1]),
    )

    await clearTranscriptScanCache(indexedDb)

    expect(await indexedDb.databases()).toEqual([])
  })
})
