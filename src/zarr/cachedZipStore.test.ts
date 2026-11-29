import { ZipFileStore } from '@zarrita/storage'
import { describe, expect, it } from 'vitest'
import {
  byteRangeCacheRecordId,
  ZARR_ZIP_CACHE_NAMESPACE,
} from '../data/persistentByteRangeCache'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { CachedHttpRangeReader, cachedZipFileStoreWithEntries } from './cachedZipStore'
import type {
  ByteRangeCacheKey,
  PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'

const ZIP_URL = 'https://example.test/stores/sample.zarr.zip'

describe('cached zip range reader', () => {
  it('caches ranges under the size and ETag from the HEAD it already makes', async () => {
    const cache = new MemoryByteRangeCache()
    const original = zipServer({ byteLength: 1_000, etag: '"etag-1"', value: 1 })
    const reader = new CachedHttpRangeReader(ZIP_URL, cache, original.fetcher)

    await expect(reader.getLength()).resolves.toBe(1_000)
    await reader.read(996, 4)

    expect(original.requests).toEqual(['HEAD', 'bytes=996-999'])
    expect(cache.keys()).toEqual([
      byteRangeCacheRecordId({
        namespace: ZARR_ZIP_CACHE_NAMESPACE,
        url: ZIP_URL,
        version: '1000 "etag-1"',
        start: 996,
        end: 1_000,
      }),
    ])
  })

  it('misses ranges cached from the zip it replaced at the URL', async () => {
    const cache = new MemoryByteRangeCache()
    const readTail = async (server: ReturnType<typeof zipServer>) => {
      const reader = new CachedHttpRangeReader(ZIP_URL, cache, server.fetcher)
      await reader.getLength()
      return Array.from(await reader.read(996, 4))
    }
    const reopened = zipServer({ byteLength: 1_000, etag: '"etag-1"', value: 9 })
    const resized = zipServer({ byteLength: 1_200, etag: '"etag-1"', value: 2 })
    const rewritten = zipServer({ byteLength: 1_000, etag: '"etag-2"', value: 3 })

    await readTail(zipServer({ byteLength: 1_000, etag: '"etag-1"', value: 1 }))

    await expect(readTail(reopened)).resolves.toEqual([1, 1, 1, 1])
    expect(reopened.requests).toEqual(['HEAD'])
    await expect(readTail(resized)).resolves.toEqual([2, 2, 2, 2])
    await expect(readTail(rewritten)).resolves.toEqual([3, 3, 3, 3])
  })

  it('reads the size with a one-byte GET on hosts that refuse HEAD', async () => {
    const url = 'https://get-only.example.test/stores/sample.zarr.zip'
    const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        throw new TypeError('Failed to fetch')
      }

      return new Response(new Uint8Array(1), {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-0/1000' },
      })
    }) as typeof fetch

    await expect(
      new CachedHttpRangeReader(url, new MemoryByteRangeCache(), fetcher).getLength(),
    ).resolves.toBe(1_000)
  })

  it('says when the host sends no size', async () => {
    const fetcher = (async () => new Response(null, { status: 200 })) as typeof fetch

    await expect(
      new CachedHttpRangeReader(ZIP_URL, new MemoryByteRangeCache(), fetcher).getLength(),
    ).rejects.toThrow('sample.zarr.zip: the host did not send the file size.')
  })

  it('refuses a host that ignores Range without reading the whole zip', async () => {
    const cache = new MemoryByteRangeCache()
    const body = countedBody(100, 10)
    const reader = new CachedHttpRangeReader(
      ZIP_URL,
      cache,
      rangeReplies(() => new Response(body.stream, { status: 200 })),
    )

    await expect(reader.read(96, 4)).rejects.toThrow(
      'the host ignored the range request (HTTP 200 for bytes 96-99)',
    )
    expect(body.cancelled()).toBe(true)
    expect(body.pulled()).toBeLessThan(100)
    expect(cache.keys()).toEqual([])
  })

  it('refuses a range shorter than asked for', async () => {
    const cache = new MemoryByteRangeCache()
    const reader = new CachedHttpRangeReader(
      ZIP_URL,
      cache,
      rangeReplies(() => new Response(new Uint8Array(3), { status: 206 })),
    )

    await expect(reader.read(96, 4)).rejects.toThrow(
      '3 bytes returned for bytes 96-99 (4 expected)',
    )
    expect(cache.keys()).toEqual([])
  })

  it('stops reading a range longer than asked for', async () => {
    const body = countedBody(1_000, 10)
    const reader = new CachedHttpRangeReader(
      ZIP_URL,
      null,
      rangeReplies(() => new Response(body.stream, { status: 206 })),
    )

    await expect(reader.read(96, 4)).rejects.toThrow(
      'more than 4 bytes returned for bytes 96-99',
    )
    expect(body.cancelled()).toBe(true)
    expect(body.pulled()).toBe(10)
  })

  it('refuses a range whose headers name other bytes before reading it', async () => {
    const replies = [
      { 'Content-Range': 'bytes 0-3/100' },
      { 'Content-Range': 'bytes 0-99/100' },
      { 'Content-Length': '100' },
    ]

    for (const headers of replies) {
      const body = countedBody(4, 4)
      const reader = new CachedHttpRangeReader(
        ZIP_URL,
        null,
        rangeReplies(() => new Response(body.stream, { status: 206, headers })),
      )

      await expect(reader.read(96, 4)).rejects.toThrow('bytes 96-99')
      expect(body.cancelled()).toBe(true)
      expect(body.pulled()).toBe(0)
    }
  })

  it('reads a range whose headers match it', async () => {
    const reader = new CachedHttpRangeReader(
      ZIP_URL,
      null,
      rangeReplies(
        () =>
          new Response(Uint8Array.of(1, 2, 3, 4), {
            status: 206,
            headers: { 'Content-Range': 'bytes 96-99/100', 'Content-Length': '4' },
          }),
      ),
    )

    await expect(reader.read(96, 4)).resolves.toEqual(Uint8Array.of(1, 2, 3, 4))
  })
})

// Reads a zip's entries through unzipit and zarrita's zip store, as the
// viewer does, and counts the requests each takes.
describe("an entry's header and data", () => {
  const URL = 'https://example.test/matrix.zarr.zip'
  const chunk = (value: number, length: number) => new Uint8Array(length).fill(value)
  // The length of each byte range of a request, or of a cache key.
  const lengthOf = (range: string | null | undefined) => {
    const [start = 0, end = 0] = (/(\d+)-(\d+)$/.exec(range ?? '') ?? [])
      .slice(1)
      .map(Number)
    return end - start + 1
  }
  const keyLength = (key: string) => {
    const [start = 0, end = 0] = key.split('\n').slice(-2).map(Number)
    return end - start
  }
  const entries = [
    { name: 'a/.zarray', data: chunk(1, 200) },
    { name: 'a/0', data: chunk(2, 70_000), deflate: true },
    { name: 'a/1', data: chunk(3, 50_000) },
    { name: 'big/0', data: chunk(4, 5 * 1024 * 1024) },
  ]

  // A store over the zip, its requests after the directory was read, and the
  // cache it keeps ranges in.
  async function openStore(
    options: {
      readonly cache?: MemoryByteRangeCache
      readonly files?: typeof entries
    } = {},
  ) {
    const requests: ByteRangeRequest[] = []
    const fetcher = byteRangeFetcher(
      new Map([[URL, zipArchive(options.files ?? entries)]]),
      requests,
    )
    const reader = new CachedHttpRangeReader(URL, options.cache ?? null, fetcher)
    const store = new ZipFileStore(reader, {
      transformEntries: (listed) => {
        reader.noteEntries(listed)
        return listed
      },
    })

    await store.has('/a/.zarray')
    requests.length = 0
    return { store, requests }
  }

  it('are read in one request after the directory, where they took two', async () => {
    const { store, requests } = await openStore()

    await expect(store.get('/a/.zarray')).resolves.toEqual(chunk(1, 200))
    expect(requests).toHaveLength(1)
    await expect(store.get('/a/0')).resolves.toEqual(chunk(2, 70_000))
    await expect(store.get('/a/1')).resolves.toEqual(chunk(3, 50_000))
    expect(requests).toHaveLength(3)
  })

  it('are read for entries asked for together in one round', async () => {
    const { store, requests } = await openStore()

    const read = await Promise.all(
      (['/a/.zarray', '/a/0', '/a/1'] as const).map((key) => store.get(key)),
    )

    expect(read.map((bytes) => bytes?.byteLength)).toEqual([200, 70_000, 50_000])
    // A request each, none waiting for a header.
    expect(requests).toHaveLength(3)
  })

  it('reach no further than the end of the entry and the room for a longer local extra field', async () => {
    const { store, requests } = await openStore()

    await store.get('/a/1')

    // 30 bytes of header, the name, 1 KiB of room and the data.
    expect(lengthOf(requests[0]?.range)).toBe(30 + 'a/1'.length + 1024 + 50_000)
  })

  it('take one round of requests for entries read together, where they took two', async () => {
    const files = new Map([[URL, zipArchive(entries)]])
    const answer = byteRangeFetcher(files)
    const waiting: (() => void)[] = []
    let holding = false
    // Holds each range request until its round is released.
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (holding && new Headers(init?.headers).has('Range')) {
        await new Promise<void>((resolve) => waiting.push(resolve))
      }

      return answer(input, init)
    }) as typeof fetch
    const reader = new CachedHttpRangeReader(URL, null, fetcher)
    const store = new ZipFileStore(reader, {
      transformEntries: (listed) => {
        reader.noteEntries(listed)
        return listed
      },
    })

    await store.has('/a/.zarray')
    holding = true

    let settled = false
    const reads = Promise.all(
      (['/a/.zarray', '/a/0', '/a/1'] as const).map((key) => store.get(key)),
    ).then(() => {
      settled = true
    })
    let rounds = 0

    while (!settled) {
      await new Promise((resolve) => setTimeout(resolve, 0))

      if (waiting.length > 0) {
        rounds += 1
        waiting.splice(0).forEach((release) => release())
      }
    }

    await reads
    expect(rounds).toBe(1)
  })

  it('serve reads of a part of a stored entry from the same read', async () => {
    const { store, requests } = await openStore()

    await expect(store.getRange('/a/1', { offset: 10, length: 20 })).resolves.toEqual(
      chunk(3, 20),
    )
    await expect(
      store.getRange('/a/1', { offset: 20_000, length: 1_000 }),
    ).resolves.toEqual(chunk(3, 1_000))
    await expect(store.getRange('/a/1', { suffixLength: 100 })).resolves.toEqual(
      chunk(3, 100),
    )
    expect(requests).toHaveLength(1)
  })

  it('are read in two requests when the entry is too large to read with its header', async () => {
    const { store, requests } = await openStore()

    await expect(store.getRange('/big/0', { offset: 100, length: 50 })).resolves.toEqual(
      chunk(4, 50),
    )
    expect(requests.map((request) => lengthOf(request.range))).toEqual([30, 50])
  })

  it('are read in two requests when the local extra field is longer than the room read for it', async () => {
    const { store, requests } = await openStore({
      files: [
        { name: 'a/.zarray', data: chunk(1, 200) },
        { name: 'a/1', data: chunk(3, 50_000), localExtra: new Uint8Array(3_000) },
      ] as unknown as typeof entries,
    })

    await expect(store.get('/a/1')).resolves.toEqual(chunk(3, 50_000))
    expect(requests).toHaveLength(2)
  })

  it('keep the cache as it was: a header and its data, each under its own range', async () => {
    const cache = new MemoryByteRangeCache()
    const first = await openStore({ cache })

    await first.store.get('/a/1')
    await first.store.get('/a/.zarray')

    // The header (30 bytes) and the data of each entry are cached, and not the
    // longer read that held them together.
    const lengths = cache.keys().map(keyLength)

    expect(lengths).toEqual(expect.arrayContaining([30, 200, 50_000]))
    expect(lengths).not.toContain(30 + 'a/1'.length + 1024 + 50_000)

    // A second load reads nothing but the zip's size.
    const second = await openStore({ cache })

    await expect(second.store.get('/a/1')).resolves.toEqual(chunk(3, 50_000))
    await expect(second.store.get('/a/.zarray')).resolves.toEqual(chunk(1, 200))
    expect(second.requests).toEqual([])
  })

  it('are read as before for files read in parts, such as Parquet', async () => {
    const parquet = new Uint8Array(30_000).fill(5)
    const { store, requests } = await openStore({
      files: [
        { name: 'a/.zarray', data: chunk(1, 200) },
        { name: 'shapes/cells/shapes.parquet', data: parquet },
      ] as unknown as typeof entries,
    })

    await expect(
      store.getRange('/shapes/cells/shapes.parquet', { suffixLength: 8 }),
    ).resolves.toEqual(parquet.slice(-8))
    // The header, then the 8 bytes; not the whole file.
    expect(requests.map((request) => lengthOf(request.range))).toEqual([30, 8])
  })

  it('read the header of an entry the directory does not list as before', async () => {
    const requests: ByteRangeRequest[] = []
    const reader = new CachedHttpRangeReader(
      URL,
      null,
      byteRangeFetcher(new Map([[URL, zipArchive(entries)]]), requests),
    )

    await expect(reader.read(0, 30)).resolves.toHaveLength(30)
    expect(requests.filter((request) => request.range !== null)).toHaveLength(1)
    expect(requests.at(-1)?.range).toBe('bytes=0-29')
  })

  it('are noted by the stores the viewer opens, so that Atera and analysis zips read in one request each', async () => {
    const requests: ByteRangeRequest[] = []
    const { store } = await cachedZipFileStoreWithEntries(
      URL,
      byteRangeFetcher(new Map([[URL, zipArchive(entries)]]), requests),
    )
    requests.length = 0

    await expect(store.get('/a/1')).resolves.toEqual(chunk(3, 50_000))
    expect(requests).toHaveLength(1)
  })
})

// A 100-byte zip whose range requests get `reply`.
function rangeReplies(reply: () => Response): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? new Response(null, { headers: { 'Content-Length': '100' } })
      : reply()) as typeof fetch
}

// A body of `byteLength` bytes sent `chunkLength` at a time, counting the
// bytes the reader pulled and whether it was cancelled.
function countedBody(
  byteLength: number,
  chunkLength: number,
): {
  readonly stream: ReadableStream<Uint8Array>
  readonly pulled: () => number
  readonly cancelled: () => boolean
} {
  let pulled = 0
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const length = Math.min(chunkLength, byteLength - pulled)

        if (length === 0) {
          controller.close()
          return
        }

        pulled += length
        controller.enqueue(new Uint8Array(length))
      },
      cancel() {
        cancelled = true
      },
    },
    { highWaterMark: 0 },
  )

  return { stream, pulled: () => pulled, cancelled: () => cancelled }
}

// A zip of `byteLength` bytes, all `value`, recording each request.
function zipServer(file: {
  readonly byteLength: number
  readonly etag: string
  readonly value: number
}): { readonly fetcher: typeof fetch; readonly requests: string[] } {
  const requests: string[] = []
  const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)

    if (init?.method === 'HEAD') {
      requests.push('HEAD')
      return new Response(null, {
        headers: { 'Content-Length': String(file.byteLength), ETag: file.etag },
      })
    }

    const range = headers.get('Range') ?? ''
    const [start = 0, end = 0] = (/^bytes=(\d+)-(\d+)$/.exec(range) ?? [])
      .slice(1)
      .map(Number)
    requests.push(range)
    return new Response(new Uint8Array(end - start + 1).fill(file.value), {
      status: 206,
      headers: { ETag: file.etag },
    })
  }) as typeof fetch

  return { fetcher, requests }
}

class MemoryByteRangeCache implements PersistentByteRangeCache {
  private readonly cache = new Map<string, ArrayBuffer>()

  async read(key: ByteRangeCacheKey): Promise<ArrayBuffer | null> {
    return this.cache.get(byteRangeCacheRecordId(key)) ?? null
  }

  async write(key: ByteRangeCacheKey, bytes: Uint8Array | ArrayBuffer): Promise<void> {
    this.cache.set(byteRangeCacheRecordId(key), new Uint8Array(bytes).slice().buffer)
  }

  keys(): readonly string[] {
    return [...this.cache.keys()]
  }
}
