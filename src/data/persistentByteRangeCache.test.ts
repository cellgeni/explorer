import {
  IDBFactory as FakeIDBFactory,
  IDBIndex as FakeIDBIndex,
  IDBObjectStore as FakeIDBObjectStore,
} from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  byteRangeCacheRecordId,
  clearPersistentByteRangeCache,
  byteRangeFileVersion,
  cacheFooterByteRanges,
  createIndexedDbByteRangeCache,
  DEFAULT_BYTE_RANGE_CACHE_NAME,
  DEFAULT_BYTE_RANGE_CACHE_VERSION,
  fetchByteRangeWithCache,
  fetchKeepingValidator,
  responseValidator,
} from './persistentByteRangeCache'
import type {
  AsyncByteSource,
  ByteRangeCacheKey,
  IndexedDbByteRangeCacheOptions,
  PersistentByteRangeCache,
} from './persistentByteRangeCache'

const FILE_VERSION = byteRangeFileVersion(4_096, '"etag-1"')

describe('persistent byte range cache', () => {
  it('reuses cached byte ranges before calling the network fetcher', async () => {
    const cache = new MemoryByteRangeCache()
    const fetchRange = vi.fn(async () => new Uint8Array([1, 2, 3, 4]))
    const options = {
      cache,
      namespace: 'tiles',
      url: 'https://example.test/image.ome.tif',
      version: FILE_VERSION,
      start: 10,
      end: 14,
      fetchRange,
    }

    await expect(fetchByteRangeWithCache(options)).resolves.toEqual(
      new Uint8Array([1, 2, 3, 4]),
    )
    await expect(fetchByteRangeWithCache(options)).resolves.toEqual(
      new Uint8Array([1, 2, 3, 4]),
    )

    expect(fetchRange).toHaveBeenCalledOnce()
    expect(cache.keys()).toEqual([
      byteRangeCacheRecordId({
        namespace: 'tiles',
        url: 'https://example.test/image.ome.tif',
        version: FILE_VERSION,
        start: 10,
        end: 14,
      }),
    ])
  })

  it('refetches a range once the file at its URL changes size or validator', async () => {
    const cache = new MemoryByteRangeCache()
    const read = (version: string, value: number) =>
      fetchByteRangeWithCache({
        cache,
        ...rangeKey(0),
        version,
        fetchRange: async () => filledBytes(value),
      })

    await expect(read(byteRangeFileVersion(4_096, '"etag-1"'), 1)).resolves.toEqual(
      filledBytes(1),
    )
    await expect(read(byteRangeFileVersion(4_096, '"etag-1"'), 9)).resolves.toEqual(
      filledBytes(1),
    )
    // Re-exported with a different size, or the same size and a new ETag or
    // Last-Modified date.
    await expect(read(byteRangeFileVersion(4_100, '"etag-1"'), 2)).resolves.toEqual(
      filledBytes(2),
    )
    await expect(read(byteRangeFileVersion(4_096, '"etag-2"'), 3)).resolves.toEqual(
      filledBytes(3),
    )
    await expect(
      read(byteRangeFileVersion(4_096, 'Mon, 16 Nov 2026 10:00:00 GMT'), 4),
    ).resolves.toEqual(filledBytes(4))
    await expect(read(byteRangeFileVersion(4_096), 5)).resolves.toEqual(filledBytes(5))
    expect(cache.keys()).toHaveLength(5)
  })

  it('caches ranges of a file whose version is unknown by URL alone', async () => {
    const cache = new MemoryByteRangeCache()
    const fetchRange = vi.fn(async () => filledBytes(1))
    const options = {
      cache,
      ...rangeKey(0),
      version: byteRangeFileVersion(null),
      fetchRange,
    }

    await fetchByteRangeWithCache(options)
    await fetchByteRangeWithCache(options)

    expect(fetchRange).toHaveBeenCalledOnce()
    expect(cache.keys()).toEqual([rangeId(0, '')])
  })

  it('takes the ETag, else the Last-Modified date, as the validator', () => {
    const lastModified = 'Mon, 16 Nov 2026 10:00:00 GMT'

    expect(
      responseValidator(new Headers({ ETag: '"abc"', 'Last-Modified': lastModified })),
    ).toBe('"abc"')
    expect(responseValidator(new Headers({ 'Last-Modified': lastModified }))).toBe(
      lastModified,
    )
    expect(responseValidator(new Headers())).toBeUndefined()
    expect(byteRangeFileVersion(4_096, '"abc"')).toBe('4096 "abc"')
    expect(byteRangeFileVersion(4_096)).toBe('4096')
    expect(byteRangeFileVersion(undefined, '"abc"')).toBe(' "abc"')
    expect(byteRangeFileVersion(Number.NaN)).toBe('')
  })

  it('keeps the validator of the first successful response', async () => {
    const responses = [
      new Response(null, { status: 403 }),
      new Response(null, { status: 206, headers: { ETag: '"first"' } }),
      new Response(null, { status: 206, headers: { ETag: '"second"' } }),
    ]
    const fetcher = fetchKeepingValidator(
      async () => responses.shift() ?? Response.error(),
    )

    expect(fetcher.validator()).toBeUndefined()
    await fetcher.fetch('https://example.test/cells.parquet', { method: 'HEAD' })
    expect(fetcher.validator()).toBeUndefined()
    await fetcher.fetch('https://example.test/cells.parquet')
    await fetcher.fetch('https://example.test/cells.parquet')
    expect(fetcher.validator()).toBe('"first"')
  })

  it('caches parquet footer-like slices while leaving data pages uncached', async () => {
    const cache = new MemoryByteRangeCache()
    const slice = vi.fn(async (start: number, end = 1_000) => {
      return new Uint8Array(end - start).buffer
    })
    const file = cacheFooterByteRanges(
      {
        byteLength: 1_000,
        slice,
      },
      {
        cache,
        footerByteLength: 100,
        namespace: 'parquet-footer',
        url: 'https://example.test/cells.parquet',
        validator: '"etag-1"',
      },
    )

    await file.slice(900, 1_000)
    await file.slice(900, 1_000)
    await file.slice(0, 100)
    await file.slice(0, 100)

    expect(slice.mock.calls).toEqual([
      [900, 1_000],
      [0, 100],
      [0, 100],
    ])
    expect(cache.keys()).toEqual([
      byteRangeCacheRecordId({
        namespace: 'parquet-footer',
        url: 'https://example.test/cells.parquet',
        version: byteRangeFileVersion(1_000, '"etag-1"'),
        start: 900,
        end: 1_000,
      }),
    ])
  })

  it('refuses a short range body and caches nothing, so a later read succeeds', async () => {
    const cache = new MemoryByteRangeCache()
    const key = {
      cache,
      namespace: 'tiff-tile',
      url: 'https://example.test/slide.tif',
      version: byteRangeFileVersion(1_000, '"x"'),
      start: 100,
      end: 200,
    }

    // 100 bytes asked for, 40 returned, as a truncated 206 body would be.
    await expect(
      fetchByteRangeWithCache({ ...key, fetchRange: async () => new Uint8Array(40) }),
    ).rejects.toThrow(
      'https://example.test/slide.tif returned 40 bytes for bytes 100-199 (100 expected).',
    )
    expect(cache.keys()).toEqual([])

    const honest = vi.fn(async () => new Uint8Array(100))
    await expect(
      fetchByteRangeWithCache({ ...key, fetchRange: honest }),
    ).resolves.toHaveLength(100)
    expect(honest).toHaveBeenCalledOnce()
  })

  it('reads again a short range an earlier version cached', async () => {
    const cache = new MemoryByteRangeCache()
    const key = {
      namespace: 'parquet-footer',
      url: 'https://example.test/cells.parquet',
      version: byteRangeFileVersion(1_000, '"x"'),
      start: 900,
      end: 1_000,
    }
    await cache.write(key, new Uint8Array(50))
    const honest = vi.fn(async () => new Uint8Array(100).fill(7))

    const bytes = await fetchByteRangeWithCache({ ...key, cache, fetchRange: honest })

    expect(honest).toHaveBeenCalledOnce()
    expect(bytes).toEqual(new Uint8Array(100).fill(7))
    expect(new Uint8Array((await cache.read(key)) ?? new ArrayBuffer(0))).toHaveLength(
      100,
    )
  })

  it('takes the bytes up to the end of a file of known size', async () => {
    const bytes = await fetchByteRangeWithCache({
      namespace: 'parquet-footer',
      url: 'https://example.test/cells.parquet',
      version: '',
      start: 900,
      end: 1_024,
      fileByteLength: 1_000,
      fetchRange: async () => new Uint8Array(100),
    })

    expect(bytes).toHaveLength(100)
  })

  it('fetches cached footer ranges itself, past the browser cache', async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(new Uint8Array(100), { status: 206 }),
    )
    const slice = vi.fn(
      async (start: number, end = 1_000) => new Uint8Array(end - start).buffer,
    )
    const file = cacheFooterByteRanges(
      { byteLength: 1_000, slice },
      {
        cache: new MemoryByteRangeCache(),
        footerByteLength: 100,
        url: 'https://example.test/cells.parquet',
        fetcher,
      },
    )

    await file.slice(900, 1_000)
    await file.slice(0, 100)

    // Chromium's HTTP cache can cut short a range two reads ask for at once.
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://example.test/cells.parquet',
      {
        cache: 'no-store',
        headers: { Range: 'bytes=900-999' },
      },
    )
    // Data pages still go through the file.
    expect(slice.mock.calls).toEqual([[0, 100]])
  })

  describe('footer ranges fetched by the cache itself', () => {
    const url = 'https://example.test/cells.parquet'
    const byteLength = 40 * 1024 * 1024
    const source: AsyncByteSource = {
      byteLength,
      slice: async () => new ArrayBuffer(0),
    }
    const footer = (fetcher: typeof fetch, cache = new MemoryByteRangeCache()) =>
      cacheFooterByteRanges(source, { cache, url, fetcher })

    it('cancels the whole file a host that ignores Range sends, and caches nothing', async () => {
      let pulled = 0
      let cancelled = false
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled += 1_000_000
            controller.enqueue(new Uint8Array(1_000_000))
          },
          cancel() {
            cancelled = true
          },
        },
        { highWaterMark: 0 },
      )
      const cache = new MemoryByteRangeCache()
      const file = footer(async () => new Response(stream, { status: 200 }), cache)

      await expect(file.slice(byteLength - 1_000, byteLength)).rejects.toThrow(
        `failed http request ${url}, the host ignored the range request (HTTP 200 for bytes ${byteLength - 1_000}-${byteLength - 1})`,
      )
      expect(cancelled).toBe(true)
      expect(pulled).toBe(0)
      expect(cache.keys()).toEqual([])
    })

    describe('a host that answers 200 to a range from byte 0', () => {
      const smallLength = 1_000
      const small: AsyncByteSource = {
        byteLength: smallLength,
        slice: async () => new ArrayBuffer(0),
      }
      const smallFooter = (fetcher: typeof fetch, cache = new MemoryByteRangeCache()) =>
        cacheFooterByteRanges(small, { cache, url, fetcher })

      it('is taken as the file when its Content-Length is no more than the range', async () => {
        const cache = new MemoryByteRangeCache()
        const file = smallFooter(
          async () =>
            new Response(new Uint8Array(smallLength).fill(9), {
              status: 200,
              headers: { 'Content-Length': String(smallLength) },
            }),
          cache,
        )

        const bytes = await file.slice(0, smallLength)

        expect(bytes.byteLength).toBe(smallLength)
        expect(new Uint8Array(bytes)[smallLength - 1]).toBe(9)
        expect(cache.keys()).toHaveLength(1)
      })

      it('is refused when its Content-Length is larger, and cancelled unread, caching nothing', async () => {
        let pulled = 0
        let cancelled = false
        const stream = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulled += 1_000_000
              controller.enqueue(new Uint8Array(1_000_000))
            },
            cancel() {
              cancelled = true
            },
          },
          { highWaterMark: 0 },
        )
        const cache = new MemoryByteRangeCache()
        const file = smallFooter(
          async () =>
            new Response(stream, { status: 200, headers: { 'Content-Length': '5000' } }),
          cache,
        )

        await expect(file.slice(0, smallLength)).rejects.toThrow(
          `failed http request ${url}, the host ignored the range request (HTTP 200 for bytes 0-${smallLength - 1})`,
        )
        expect(cancelled).toBe(true)
        expect(pulled).toBe(0)
        expect(cache.keys()).toEqual([])
      })

      it('is refused without a Content-Length, caching nothing', async () => {
        const cache = new MemoryByteRangeCache()
        const file = smallFooter(
          async () => new Response(new Uint8Array(smallLength), { status: 200 }),
          cache,
        )

        await expect(file.slice(0, smallLength)).rejects.toThrow(
          'the host ignored the range request',
        )
        expect(cache.keys()).toEqual([])
      })
    })

    it('refuses a range whose Content-Range names other bytes, of the right length', async () => {
      const cache = new MemoryByteRangeCache()
      const file = footer(
        async () =>
          new Response(new Uint8Array(1_000), {
            status: 206,
            headers: { 'Content-Range': `bytes 0-999/${byteLength}` },
          }),
        cache,
      )

      await expect(file.slice(byteLength - 1_000, byteLength)).rejects.toThrow(
        'does not match',
      )
      expect(cache.keys()).toEqual([])
    })

    it('refuses an error status and a body that ends short, caching neither', async () => {
      const cache = new MemoryByteRangeCache()

      await expect(
        footer(
          async () =>
            new Response(null, { status: 416, statusText: 'Range Not Satisfiable' }),
          cache,
        ).slice(byteLength - 1_000, byteLength),
      ).rejects.toThrow('status: 416')
      await expect(
        footer(
          async () => new Response(new Uint8Array(400), { status: 206 }),
          cache,
        ).slice(byteLength - 1_000, byteLength),
      ).rejects.toThrow('400 bytes returned')
      expect(cache.keys()).toEqual([])
    })

    it('takes a range that reaches past the end of the file as the bytes up to it', async () => {
      const file = footer(
        async () =>
          new Response(new Uint8Array(1_000), {
            status: 206,
            headers: {
              'Content-Range': `bytes ${byteLength - 1_000}-${byteLength - 1}/${byteLength}`,
            },
          }),
      )

      await expect(
        file.slice(byteLength - 1_000, byteLength + 5_000),
      ).resolves.toHaveProperty('byteLength', 1_000)
    })
  })

  it('misses footer ranges cached from a file of another size or validator', async () => {
    const cache = new MemoryByteRangeCache()
    const footer = async (byteLength: number, validator: string, value: number) => {
      const source: AsyncByteSource = {
        byteLength,
        slice: async () => filledBytes(value).buffer,
      }
      const file = cacheFooterByteRanges(source, {
        cache,
        url: 'https://example.test/cells.parquet',
        validator,
      })

      return Array.from(new Uint8Array(await file.slice(0, 4)))
    }

    await expect(footer(1_000, '"etag-1"', 1)).resolves.toEqual([1, 1, 1, 1])
    await expect(footer(1_000, '"etag-1"', 9)).resolves.toEqual([1, 1, 1, 1])
    await expect(footer(1_004, '"etag-1"', 2)).resolves.toEqual([2, 2, 2, 2])
    await expect(footer(1_000, '"etag-2"', 3)).resolves.toEqual([3, 3, 3, 3])
  })

  it('falls back to the fetcher when cache reads fail', async () => {
    const cache = {
      read: vi.fn(async () => {
        throw new Error('indexeddb unavailable')
      }),
      write: vi.fn(async () => undefined),
    }
    const fetchRange = vi.fn(async () => new Uint8Array([5]))

    await expect(
      fetchByteRangeWithCache({
        cache,
        namespace: 'tiles',
        url: 'https://example.test/image.ome.tif',
        version: FILE_VERSION,
        start: 0,
        end: 1,
        fetchRange,
      }),
    ).resolves.toEqual(new Uint8Array([5]))
    expect(fetchRange).toHaveBeenCalledOnce()
  })
})

describe('IndexedDB byte range cache', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reads back written ranges and skips empty or oversized ones', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxEntryBytes: 4 })

    await cache.write(rangeKey(0), filledBytes(1))
    await cache.write(rangeKey(10), new Uint8Array(0))
    await cache.write(rangeKey(20), filledBytes(2, 5))

    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([1, 1, 1, 1])
    await expect(cache.read(rangeKey(10))).resolves.toBeNull()
    await expect(cache.read(rangeKey(20))).resolves.toBeNull()
    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(0)],
      entryIds: [rangeId(0)],
      totals: { entries: 1, bytes: 4 },
    })
  })

  it('evicts the least recently read ranges over the byte limit', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxBytes: 12 })

    await cache.write(rangeKey(0), filledBytes(1))
    await cache.write(rangeKey(10), filledBytes(2))
    await cache.write(rangeKey(20), filledBytes(3))
    await readValues(cache, rangeKey(0))
    await cache.write(rangeKey(30), filledBytes(4))

    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(0), rangeId(20), rangeId(30)].sort(),
      entryIds: [rangeId(0), rangeId(20), rangeId(30)].sort(),
      totals: { entries: 3, bytes: 12 },
    })
    await expect(cache.read(rangeKey(10))).resolves.toBeNull()
    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([1, 1, 1, 1])
  })

  it('evicts the oldest ranges over the entry limit', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxEntries: 2 })

    await cache.write(rangeKey(0), filledBytes(1))
    await cache.write(rangeKey(10), filledBytes(2, 8))
    await cache.write(rangeKey(20), filledBytes(3))

    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(10), rangeId(20)],
      entryIds: [rangeId(10), rangeId(20)],
      totals: { entries: 2, bytes: 12 },
    })
  })

  it('counts a rewritten range once', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxEntries: 2, maxBytes: 8 })

    await cache.write(rangeKey(0), filledBytes(1))
    await cache.write(rangeKey(0), filledBytes(5))
    await cache.write(rangeKey(10), filledBytes(2))

    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([5, 5, 5, 5])
    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(0), rangeId(10)],
      entryIds: [rangeId(0), rangeId(10)],
      totals: { entries: 2, bytes: 8 },
    })
  })

  it('keeps the totals across connections', async () => {
    const indexedDB = new FakeIDBFactory()
    const now = clock()
    const first = indexedDbCache(indexedDB, { now })

    await first.write(rangeKey(0), filledBytes(1))
    await first.write(rangeKey(10), filledBytes(2))
    await first.write(rangeKey(20), filledBytes(3))

    const second = indexedDbCache(indexedDB, { maxBytes: 12, now })
    await second.write(rangeKey(30), filledBytes(4))

    await expect(second.read(rangeKey(0))).resolves.toBeNull()
    await expect(storedState(indexedDB)).resolves.toMatchObject({
      totals: { entries: 3, bytes: 12 },
    })
  })

  it('evicts without reading cached bytes', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxEntries: 3 })
    const storeReads = ['get', 'getAll', 'openCursor'] as const
    const spies = [
      ...storeReads.map((method) => vi.spyOn(FakeIDBObjectStore.prototype, method)),
      vi.spyOn(FakeIDBIndex.prototype, 'getAll'),
    ]

    for (let index = 0; index < 8; index += 1) {
      await cache.write(rangeKey(index * 10), filledBytes(index))
    }

    const storesRead = spies
      .flatMap((spy) => spy.mock.contexts)
      .map((context) =>
        context instanceof FakeIDBIndex
          ? context.objectStore.name
          : (context as IDBObjectStore).name,
      )
    expect(storesRead.length).toBeGreaterThan(0)
    expect(new Set(storesRead)).toEqual(new Set(['range-entries', 'range-totals']))
    await expect(storedState(indexedDB)).resolves.toMatchObject({
      entryIds: [rangeId(50), rangeId(60), rangeId(70)],
      totals: { entries: 3, bytes: 12 },
    })
  })

  it('keeps a range evicted while it was being read evicted', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxEntries: 1 })

    await cache.write(rangeKey(0), filledBytes(1))
    // The write's transaction is queued behind the read's and ahead of the
    // read's access-time update, so it evicts the range in between.
    const [read] = await Promise.all([
      readValues(cache, rangeKey(0)),
      cache.write(rangeKey(10), filledBytes(2)),
    ])
    await cache.write(rangeKey(20), filledBytes(3))

    expect(read).toEqual([1, 1, 1, 1])
    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(20)],
      entryIds: [rangeId(20)],
      totals: { entries: 1, bytes: 4 },
    })
  })

  it('resets overcounted totals once eviction has emptied the cache', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB, { maxEntries: 2 })

    await cache.write(rangeKey(0), filledBytes(1))
    const db = await openDatabase(indexedDB)
    const transaction = db.transaction('range-totals', 'readwrite')
    await requestResult(
      transaction.objectStore('range-totals').put({ entries: 100, bytes: 400 }, 'totals'),
    )
    db.close()
    await cache.write(rangeKey(10), filledBytes(2))
    await cache.write(rangeKey(20), filledBytes(3))

    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(20)],
      entryIds: [rangeId(20)],
      totals: { entries: 1, bytes: 4 },
    })
  })

  it('misses ranges written for another version of the file', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB)
    const resized = byteRangeFileVersion(4_100, '"etag-1"')
    const changed = byteRangeFileVersion(4_096, '"etag-2"')

    await cache.write(rangeKey(0), filledBytes(1))

    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([1, 1, 1, 1])
    await expect(cache.read(rangeKey(0, resized))).resolves.toBeNull()
    await expect(cache.read(rangeKey(0, changed))).resolves.toBeNull()

    await cache.write(rangeKey(0, changed), filledBytes(2))

    await expect(readValues(cache, rangeKey(0, changed))).resolves.toEqual([2, 2, 2, 2])
    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([1, 1, 1, 1])
  })

  it('drops version 2 ranges, keyed without the file version, when it upgrades', async () => {
    const indexedDB = new FakeIDBFactory()
    const version2 = await openVersion2Database(indexedDB)
    version2.close()

    const cache = indexedDbCache(indexedDB)
    await cache.write(rangeKey(10), filledBytes(7))

    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(10)],
      entryIds: [rangeId(10)],
      totals: { entries: 1, bytes: 4 },
    })
  })

  it('drops version 1 ranges when it upgrades the database', async () => {
    const indexedDB = new FakeIDBFactory()
    const version1 = await openVersion1Database(indexedDB)
    version1.close()

    const cache = indexedDbCache(indexedDB)
    await expect(cache.read(rangeKey(0))).resolves.toBeNull()
    await cache.write(rangeKey(0), filledBytes(7))

    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([7, 7, 7, 7])
    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(0)],
      entryIds: [rangeId(0)],
      totals: { entries: 1, bytes: 4 },
    })
    const db = await openDatabase(indexedDB)
    expect(Array.from(db.objectStoreNames)).toEqual([
      'range-bytes',
      'range-entries',
      'range-totals',
    ])
    db.close()
  })

  it('keeps no ranges of a signed address or one with a password (S2)', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB)
    const signed = {
      ...rangeKey(0),
      url: 'https://bucket.example.invalid/data.zarr.zip?X-Amz-Signature=fake&X-Amz-Credential=fake',
    }
    const userinfo = {
      ...rangeKey(0),
      url: 'https://user:fake-password@example.invalid/data.zarr.zip',
    }

    await cache.write(signed, filledBytes(5))
    await cache.write(userinfo, filledBytes(6))
    await cache.write(rangeKey(0), filledBytes(7))

    await expect(cache.read(signed)).resolves.toBeNull()
    await expect(cache.read(userinfo)).resolves.toBeNull()
    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([7, 7, 7, 7])
    const stored = await storedState(indexedDB)
    expect(stored.byteIds).toEqual([rangeId(0)])
    expect(JSON.stringify(stored)).not.toMatch(/fake/)

    const fetchRange = vi.fn(async () => filledBytes(5))
    await fetchByteRangeWithCache({ cache, ...signed, fetchRange })
    await fetchByteRangeWithCache({ cache, ...signed, fetchRange })
    expect(fetchRange).toHaveBeenCalledTimes(2)
  })

  it('deletes only version 3 ranges of addresses with credentials when it upgrades', async () => {
    const indexedDB = new FakeIDBFactory()
    const signedKey = {
      ...rangeKey(4),
      url: 'https://bucket.example.invalid/run.zip?sig=fake&se=2030',
    }
    const version3 = await openDatabase(indexedDB, 3, (db) => {
      const bytes = db.createObjectStore('range-bytes', { keyPath: 'id' })
      const entries = db.createObjectStore('range-entries', { keyPath: 'id' })
      entries.createIndex('lastAccessed', 'lastAccessed')
      for (const [key, value] of [
        [rangeKey(0), 1],
        [signedKey, 2],
      ] as const) {
        const id = byteRangeCacheRecordId(key)
        bytes.put({ id, bytes: filledBytes(value).buffer })
        entries.put({ id, byteLength: 4, lastAccessed: value })
      }
      db.createObjectStore('range-totals').put({ entries: 2, bytes: 8 }, 'totals')
    })
    version3.close()

    const cache = indexedDbCache(indexedDB)

    await expect(readValues(cache, rangeKey(0))).resolves.toEqual([1, 1, 1, 1])
    await expect(storedState(indexedDB)).resolves.toEqual({
      byteIds: [rangeId(0)],
      entryIds: [rangeId(0)],
      totals: { entries: 1, bytes: 4 },
    })
  })

  it('deletes every range on Clear Saved Data, and opens afresh after', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB)
    await cache.write(rangeKey(0), filledBytes(7))

    await clearPersistentByteRangeCache(indexedDB)

    const reopened = indexedDbCache(indexedDB)
    await expect(reopened.read(rangeKey(0))).resolves.toBeNull()
    await expect(cache.read(rangeKey(0))).rejects.toThrow()
  })

  it('fetches without the cache while an older version blocks the upgrade', async () => {
    const indexedDB = new FakeIDBFactory()
    const version1 = await openVersion1Database(indexedDB)
    const cache = indexedDbCache(indexedDB)
    const fetchRange = vi.fn(async () => filledBytes(3))

    await expect(cache.read(rangeKey(0))).rejects.toThrow(/older version/)
    await expect(
      fetchByteRangeWithCache({ cache, ...rangeKey(0), fetchRange }),
    ).resolves.toEqual(filledBytes(3))
    expect(fetchRange).toHaveBeenCalledOnce()
    version1.close()
  })

  it('closes its connection when a newer version opens', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = indexedDbCache(indexedDB)
    await cache.write(rangeKey(0), filledBytes(1))

    const newer = await openDatabase(indexedDB, DEFAULT_BYTE_RANGE_CACHE_VERSION + 1)
    newer.close()

    await expect(cache.read(rangeKey(0))).rejects.toMatchObject({
      name: 'InvalidStateError',
    })
  })
})

function indexedDbCache(
  indexedDB: IDBFactory,
  options: Omit<IndexedDbByteRangeCacheOptions, 'indexedDB'> = {},
): PersistentByteRangeCache {
  const cache = createIndexedDbByteRangeCache({ indexedDB, now: clock(), ...options })

  if (cache === null) {
    throw new Error('Expected an IndexedDB byte range cache.')
  }

  return cache
}

function clock(): () => number {
  let time = 0
  return () => (time += 1)
}

function rangeKey(start: number, version = FILE_VERSION): ByteRangeCacheKey {
  return {
    namespace: 'zarr-zip',
    url: 'https://example.test/data.zarr.zip',
    version,
    start,
    end: start + 4,
  }
}

function rangeId(start: number, version?: string): string {
  return byteRangeCacheRecordId(rangeKey(start, version))
}

function filledBytes(value: number, length = 4): Uint8Array<ArrayBuffer> {
  return new Uint8Array(length).fill(value)
}

async function readValues(
  cache: PersistentByteRangeCache,
  key: ByteRangeCacheKey,
): Promise<number[] | null> {
  const bytes = await cache.read(key)
  return bytes === null ? null : Array.from(new Uint8Array(bytes))
}

async function storedState(indexedDB: IDBFactory): Promise<{
  readonly byteIds: readonly IDBValidKey[]
  readonly entryIds: readonly IDBValidKey[]
  readonly totals: unknown
}> {
  const db = await openDatabase(indexedDB)
  const transaction = db.transaction(['range-bytes', 'range-entries', 'range-totals'])
  const [byteIds, entryIds, totals] = await Promise.all([
    requestResult(transaction.objectStore('range-bytes').getAllKeys()),
    requestResult(transaction.objectStore('range-entries').getAllKeys()),
    requestResult(transaction.objectStore('range-totals').get('totals')),
  ])

  db.close()
  return { byteIds, entryIds, totals }
}

// The version 1 schema, as an older build of the app left it.
async function openVersion1Database(indexedDB: IDBFactory): Promise<IDBDatabase> {
  return await openDatabase(indexedDB, 1, (db) => {
    const store = db.createObjectStore('byte-ranges', { keyPath: 'id' })

    store.createIndex('lastAccessed', 'lastAccessed')
    store.put({
      id: rangeId(0),
      ...rangeKey(0),
      byteLength: 4,
      lastAccessed: 1,
      bytes: filledBytes(9).buffer,
    })
  })
}

// The version 2 schema, whose record ids had no file version.
async function openVersion2Database(indexedDB: IDBFactory): Promise<IDBDatabase> {
  const key = rangeKey(0)
  const id = `${key.namespace}\n${key.url}\n${key.start}\n${key.end}`

  return await openDatabase(indexedDB, 2, (db) => {
    db.createObjectStore('range-bytes', { keyPath: 'id' }).put({
      id,
      bytes: filledBytes(9).buffer,
    })
    db.createObjectStore('range-entries', { keyPath: 'id' })
      .createIndex('lastAccessed', 'lastAccessed')
      .objectStore.put({ id, byteLength: 4, lastAccessed: 1 })
    db.createObjectStore('range-totals').put({ entries: 1, bytes: 4 }, 'totals')
  })
}

async function openDatabase(
  indexedDB: IDBFactory,
  version?: number,
  upgrade?: (db: IDBDatabase) => void,
): Promise<IDBDatabase> {
  const request = indexedDB.open(DEFAULT_BYTE_RANGE_CACHE_NAME, version)

  request.onupgradeneeded = () => {
    upgrade?.(request.result)
  }
  return await requestResult(request)
}

async function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return await new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error)
    }
  })
}

class MemoryByteRangeCache implements PersistentByteRangeCache {
  private readonly cache = new Map<string, ArrayBuffer>()

  async read(key: ByteRangeCacheKey): Promise<ArrayBuffer | null> {
    return this.cache.get(byteRangeCacheRecordId(key)) ?? null
  }

  async write(key: ByteRangeCacheKey, bytes: Uint8Array | ArrayBuffer): Promise<void> {
    this.cache.set(byteRangeCacheRecordId(key), copyToArrayBuffer(bytes))
  }

  keys(): readonly string[] {
    return [...this.cache.keys()]
  }
}

function copyToArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
  const source =
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes, 0, bytes.byteLength)
  const copy = new Uint8Array(source.byteLength)

  copy.set(source)
  return copy.buffer
}
