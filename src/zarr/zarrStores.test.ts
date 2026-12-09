import { describe, expect, it, vi } from 'vitest'
import * as zarr from 'zarrita'
import {
  byteRangeCacheRecordId,
  type PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'
import {
  consolidatedZarrStore,
  createZarrFetchStore,
  storeWithSignal,
  ZarrChunkUnavailableError,
  zarrChunkKeys,
  zarrChunkKeysAt,
} from './zarrStores'
import { clearMissingZarrChunks, missingZarrChunks } from './zarrMissingChunks'

describe('Zarr stores', () => {
  it('records absent numeric chunks and reads them as fill values', async () => {
    const store = consolidatedZarrStore(
      { get: vi.fn(async () => undefined) },
      new Map<string, unknown>([
        ['/.zgroup', { zarr_format: 2 }],
        ['/counts/.zarray', v2Array('<i4', [4], [2])],
      ]),
    )
    const array = await zarr.open.v2(zarr.root(store).resolve('counts'), {
      kind: 'array',
    })

    const values = await zarr.get(array)

    expect(Array.from(values.data as Int32Array)).toEqual([0, 0, 0, 0])
    expect(store.missingChunkKeys()).toEqual(['counts/0', 'counts/1'])
  })

  it('fails fast when a string array chunk is absent', async () => {
    const store = consolidatedZarrStore(
      { get: vi.fn(async () => undefined) },
      new Map<string, unknown>([
        ['/.zgroup', { zarr_format: 2 }],
        [
          '/var/_index/.zarray',
          { ...v2Array('|O', [2], [2]), filters: [{ id: 'vlen-utf8' }] },
        ],
      ]),
    )
    const array = await zarr.open.v2(zarr.root(store).resolve('var/_index'), {
      kind: 'array',
    })

    await expect(zarr.get(array)).rejects.toMatchObject({
      name: 'ZarrChunkUnavailableError',
      key: '/var/_index/0',
      status: 404,
    })
  })

  it('reads a cached big-endian chunk the same every time', async () => {
    const store = consolidatedZarrStore(
      { get: vi.fn(async () => new Uint8Array([0, 1, 0, 2, 0, 3, 0, 4])) },
      new Map<string, unknown>([['/X/.zarray', v2Array('>i2', [4], [4])]]),
      { chunkCacheMaxBytes: 1024 },
    )
    const array = await zarr.open.v2(zarr.root(store).resolve('X'), { kind: 'array' })

    // zarrita swaps a big-endian chunk's bytes in place.
    for (let read = 0; read < 3; read += 1) {
      expect(Array.from((await zarr.get(array)).data as Int16Array)).toEqual([1, 2, 3, 4])
    }
  })

  it('reports forbidden chunks with their store key', async () => {
    // The host answers 404 for a key it does not have, so its 403 is a refusal.
    const fetcher = hostFetcher({ absentKeyStatus: 404 })
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
    })

    await expect(store.get('/images/he/0/.zarray')).resolves.toBeUndefined()
    const error = await store.get('/images/he/0/0.0').catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(ZarrChunkUnavailableError)
    expect(error).toMatchObject({ key: '/images/he/0/0.0', status: 403 })
    expect((error as Error).message).toBe(
      'Zarr chunk images/he/0/0.0 could not be read (HTTP 403). The host answers 404 for files it does not have, so the object is there but not publicly readable.',
    )
    expect(requestedUrls(fetcher)).toContain(
      'https://example.test/data/store.zarr/explorer-absent-key-check/0',
    )
  })

  it('reads refused chunks as missing when the host refuses missing keys too', async () => {
    clearMissingZarrChunks()
    const fetcher = hostFetcher({ absentKeyStatus: 403 })
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
    })

    await expect(
      Promise.all([store.get('/X/0.0'), store.get('/X/0.1'), store.get('/X/1.0')]),
    ).resolves.toEqual([undefined, undefined, undefined])
    // A shard read asks for the shard's size first.
    await expect(
      store.getRange('/obs/mask/c/0', { suffixLength: 16 }),
    ).resolves.toBeUndefined()

    // The host is asked once what it answers for a missing key.
    expect(
      requestedUrls(fetcher).filter((url) => url.includes('explorer-absent-key-check')),
    ).toHaveLength(1)
    await vi.waitFor(() => {
      expect(missingZarrChunks().chunks).toEqual([
        { store: 'https://example.test/data/store.zarr', key: 'X/0.0', status: 403 },
        { store: 'https://example.test/data/store.zarr', key: 'X/0.1', status: 403 },
        { store: 'https://example.test/data/store.zarr', key: 'X/1.0', status: 403 },
        {
          store: 'https://example.test/data/store.zarr',
          key: 'obs/mask/c/0',
          status: 403,
        },
      ])
    })
  })

  it('keeps refused chunks as errors when the host gives no answer for a missing key', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = (input as Request).url

      // An error response without CORS headers reaches the page as a network
      // failure.
      if (url.includes('explorer-absent-key-check')) {
        throw new TypeError('Failed to fetch')
      }

      return new Response('denied', { status: 403 })
    }) as unknown as typeof fetch
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
    })

    await expect(store.get('/X/0.0')).rejects.toThrow(
      'Zarr chunk X/0.0 could not be read (HTTP 403). The object is missing or not publicly readable.',
    )
  })

  it('records chunks the host does not have, but not metadata', async () => {
    clearMissingZarrChunks()
    const fetcher = hostFetcher({ missingStatus: 404 })
    const store = createZarrFetchStore('https://example.test/data/store.zarr?v=2', {
      fetcher,
    })

    await expect(store.get('/X/.zattrs')).resolves.toBeUndefined()
    await expect(store.get('/X/c/0/0')).resolves.toBeUndefined()

    await vi.waitFor(() => {
      expect(missingZarrChunks().chunks).toEqual([
        // The store's address without its query.
        { store: 'https://example.test/data/store.zarr', key: 'X/c/0/0', status: 404 },
      ])
    })
    // A 404 needs no check of what the host answers.
    expect(requestedUrls(fetcher).some((url) => url.includes('absent-key-check'))).toBe(
      false,
    )
  })

  it('refuses a whole file sent for a Range read', async () => {
    let cancelled = false
    const fetcher = vi.fn(async (input: RequestInfo | URL) =>
      (input as Request).headers.has('Range')
        ? // A host that ignores Range starts sending the whole file.
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(64))
              },
              cancel() {
                cancelled = true
              },
            }),
          )
        : new Response(new Uint8Array(4)),
    ) as unknown as typeof fetch
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
    })

    await expect(store.getRange('/0/c/0/0', { offset: 8, length: 4 })).rejects.toThrow(
      'Zarr chunk 0/c/0/0 cannot be range-read. Expected HTTP 206 for Range: bytes=8-11, received HTTP 200. Configure the host to honor byte-range GET requests for https://example.test/data/store.zarr/.',
    )
    expect(cancelled).toBe(true)
    // A read of a whole object is still answered with 200.
    await expect(store.get('/0/c/0/0')).resolves.toHaveLength(4)
  })

  it('sends Range reads past the HTTP cache', async () => {
    const requests: Request[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      requests.push(input as Request)
      return new Response(new Uint8Array(4), { status: 206 })
    }) as unknown as typeof fetch
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
    })

    await store.get('/0/zarr.json')
    await store.getRange('/0/c/0/0', { offset: 8, length: 4 })

    expect(
      requests.map((request) => [request.headers.get('Range'), request.cache]),
    ).toEqual([
      [null, 'default'],
      ['bytes=8-11', 'no-store'],
    ])
  })

  it("keeps a shard's ranges across loads, versioned by the shard's HEAD (O14)", async () => {
    const shard = Uint8Array.from({ length: 64 }, (_, index) => index)
    const host = { etag: '"a"' }
    const sent: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request
      const range = request.headers.get('Range')
      sent.push(`${request.method} ${range ?? ''}`.trim())
      if (request.method === 'HEAD') {
        return new Response(null, {
          headers: { ETag: host.etag, 'Content-Length': String(shard.length) },
        })
      }

      const [start, last] = (range ?? '').replace('bytes=', '').split('-').map(Number)
      const body = shard.slice(start, (last ?? 0) + 1)
      // A range reply's Content-Length is the range's.
      return new Response(body, {
        status: 206,
        headers: { ETag: host.etag, 'Content-Length': String(body.length) },
      })
    }) as unknown as typeof fetch
    const records = new Map<string, ArrayBuffer>()
    const rangeCache: PersistentByteRangeCache = {
      read: async (key) => records.get(byteRangeCacheRecordId(key)) ?? null,
      write: async (key, bytes) => {
        records.set(byteRangeCacheRecordId(key), new Uint8Array(bytes).slice().buffer)
      },
    }
    // Each load opens the store again, as a new page would.
    const load = async () => {
      const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
        fetcher,
        rangeCache,
      })
      const index = await store.getRange('/0/c/0/0', { suffixLength: 16 })
      const chunk = await store.getRange('/0/c/0/0', { offset: 8, length: 4 })
      await vi.waitFor(() => expect(records.size).toBeGreaterThanOrEqual(2))
      return [Array.from(index ?? []), Array.from(chunk ?? [])]
    }

    const first = await load()
    expect(sent.splice(0)).toEqual(['HEAD', 'GET bytes=48-63', 'GET bytes=8-11'])
    expect(first).toEqual([Array.from(shard.slice(48)), [8, 9, 10, 11]])

    // Only the HEAD is sent again.
    await expect(load()).resolves.toEqual(first)
    expect(sent.splice(0)).toEqual(['HEAD'])

    // A shard written again at the same URL is read again.
    host.etag = '"b"'
    await expect(load()).resolves.toEqual(first)
    expect(sent.splice(0)).toEqual(['HEAD', 'GET bytes=48-63', 'GET bytes=8-11'])
  })

  it('refuses a shard range that is cut short or names other bytes, and caches neither', async () => {
    const shard = Uint8Array.from({ length: 64 }, (_, index) => index)
    const replies = [
      // The body ends short, with no Content-Range to say so.
      () => new Response(shard.slice(8, 10), { status: 206 }),
      // The right length, from other bytes.
      () =>
        new Response(shard.slice(0, 4), {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-3/64' },
        }),
    ]

    for (const reply of replies) {
      const write = vi.fn(async () => {})
      const fetcher = vi.fn(async (input: RequestInfo | URL) =>
        (input as Request).method === 'HEAD'
          ? new Response(null, { headers: { 'Content-Length': '64' } })
          : reply(),
      ) as unknown as typeof fetch
      const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
        fetcher,
        rangeCache: { read: async () => null, write },
      })

      await store.getRange('/0/c/0/0', { suffixLength: 16 }).catch(() => undefined)
      await expect(store.getRange('/0/c/0/0', { offset: 8, length: 4 })).rejects.toThrow(
        /failed http request https:\/\/example\.test\/data\/store\.zarr\/0\/c\/0\/0, /,
      )
      expect(write).not.toHaveBeenCalled()
    }
  })

  describe('a shard range two readers ask for together', () => {
    const KEY = '/0/c/0/0'
    const STORE_URL = 'https://example.test/data/store.zarr/'
    const shard = Uint8Array.from({ length: 64 }, (_, index) => index)

    // A host that answers the shard's HEAD and index read at once and holds
    // the inner chunk's reply until `release` is called.
    function heldHost(chunkStatus = 206) {
      const gets: Request[] = []
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const fetcher = vi.fn(async (input: RequestInfo | URL) => {
        const request = input as Request

        if (request.method === 'HEAD') {
          return new Response(null, { headers: { 'Content-Length': '64' } })
        }

        gets.push(request)

        if (request.headers.get('Range') === 'bytes=48-63') {
          return new Response(shard.slice(48), {
            status: 206,
            headers: { 'Content-Length': '16' },
          })
        }

        await held
        return chunkStatus === 206
          ? new Response(shard.slice(8, 12), {
              status: 206,
              headers: { 'Content-Length': '4' },
            })
          : new Response(null, { status: chunkStatus })
      }) as unknown as typeof fetch
      const records = new Map<string, ArrayBuffer>()
      const rangeCache: PersistentByteRangeCache = {
        read: async (key) => records.get(byteRangeCacheRecordId(key)) ?? null,
        write: async (key, bytes) => {
          records.set(byteRangeCacheRecordId(key), new Uint8Array(bytes).slice().buffer)
        },
      }

      return { fetcher, gets, release, records, rangeCache }
    }

    async function openShard(host: ReturnType<typeof heldHost>) {
      const store = createZarrFetchStore(STORE_URL, {
        fetcher: host.fetcher,
        rangeCache: host.rangeCache,
      })

      // The shard's HEAD and index, which give its version.
      await store.getRange(KEY, { suffixLength: 16 })
      host.gets.length = 0
      return store
    }

    it('is read once, and each reader gets bytes of its own', async () => {
      const host = heldHost()
      const store = await openShard(host)
      const first = store.getRange(KEY, { offset: 8, length: 4 })
      const second = store.getRange(KEY, { offset: 8, length: 4 })

      host.release()
      const [one, two] = await Promise.all([first, second])

      expect(host.gets.map((request) => request.headers.get('Range'))).toEqual([
        'bytes=8-11',
      ])
      expect(Array.from(one ?? [])).toEqual([8, 9, 10, 11])
      expect(Array.from(two ?? [])).toEqual([8, 9, 10, 11])
      // zarrita's codecs change a chunk's bytes in place.
      one?.fill(0)
      expect(Array.from(two ?? [])).toEqual([8, 9, 10, 11])
    })

    it('is read from the cache by a reader that asks after it ended, not shared again', async () => {
      const host = heldHost()
      const store = await openShard(host)
      const first = store.getRange(KEY, { offset: 8, length: 4 })

      host.release()
      await first
      await vi.waitFor(() => expect(host.records.size).toBeGreaterThanOrEqual(2))
      await store.getRange(KEY, { offset: 8, length: 4 })

      expect(host.gets).toHaveLength(1)
    })

    it('goes on for a reader when the other one aborts, and stops when both have', async () => {
      const host = heldHost()
      const store = await openShard(host)
      const first = new AbortController()
      const second = new AbortController()
      const kept = store.getRange(KEY, { offset: 8, length: 4 }, { signal: first.signal })
      const dropped = store.getRange(
        KEY,
        { offset: 8, length: 4 },
        { signal: second.signal },
      )
      const droppedFailure = dropped.catch((error: unknown) => error)

      second.abort()
      await expect(droppedFailure).resolves.toMatchObject({ name: 'AbortError' })
      host.release()
      expect(Array.from((await kept) ?? [])).toEqual([8, 9, 10, 11])
      expect(host.gets).toHaveLength(1)

      const all = heldHost()
      const other = await openShard(all)
      const a = new AbortController()
      const b = new AbortController()
      const readers = [
        other.getRange(KEY, { offset: 8, length: 4 }, { signal: a.signal }),
        other.getRange(KEY, { offset: 8, length: 4 }, { signal: b.signal }),
      ].map((read) => read.catch((error: unknown) => error))

      a.abort()
      b.abort()
      await expect(Promise.all(readers)).resolves.toMatchObject([
        { name: 'AbortError' },
        { name: 'AbortError' },
      ])
      expect(all.gets).toHaveLength(1)
      expect(all.gets[0]?.signal.aborted).toBe(true)
    })

    it('gives every reader the status of a reply that was not the range', async () => {
      const host = heldHost(404)
      const store = await openShard(host)
      const first = store.getRange(KEY, { offset: 8, length: 4 })
      const second = store.getRange(KEY, { offset: 8, length: 4 })

      host.release()

      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined])
      expect(host.gets).toHaveLength(1)
    })

    it('is shared by readers of a store with no range cache too', async () => {
      const host = heldHost()
      const store = createZarrFetchStore(STORE_URL, { fetcher: host.fetcher })
      const first = store.getRange(KEY, { offset: 8, length: 4 })
      const second = store.getRange(KEY, { offset: 8, length: 4 })

      host.release()
      const [one, two] = await Promise.all([first, second])

      expect(host.gets.map((request) => request.headers.get('Range'))).toEqual([
        'bytes=8-11',
      ])
      expect(Array.from(one ?? [])).toEqual([8, 9, 10, 11])
      expect(Array.from(two ?? [])).toEqual([8, 9, 10, 11])

      // Once it has ended a read is not shared: a later reader asks again.
      const later = await store.getRange(KEY, { offset: 8, length: 4 })

      expect(Array.from(later ?? [])).toEqual([8, 9, 10, 11])
      expect(host.gets).toHaveLength(2)
    })

    it('is read separately for another range of the shard', async () => {
      const host = heldHost()
      const store = await openShard(host)
      const first = store.getRange(KEY, { offset: 8, length: 4 })
      const second = store.getRange(KEY, { offset: 0, length: 8 })

      host.release()
      await Promise.allSettled([first, second])

      expect(host.gets.map((request) => request.headers.get('Range')).sort()).toEqual([
        'bytes=0-7',
        'bytes=8-11',
      ])
    })
  })

  it('passes a range reply that is not 206 through, and caches no range without a HEAD', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const request = input as Request

      if (request.method === 'HEAD') {
        return new Response(null, { headers: { 'Content-Length': '64' } })
      }

      // The shard went between its HEAD and its range.
      return request.url.endsWith('/gone')
        ? new Response(null, { status: 404 })
        : new Response(new Uint8Array(4), { status: 206 })
    }) as unknown as typeof fetch
    const write = vi.fn(async () => {})
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
      rangeCache: { read: async () => null, write },
    })

    await expect(store.getRange('/0/c/gone', { suffixLength: 16 })).resolves.toBe(
      undefined,
    )
    await store.getRange('/0/c/0/0', { offset: 8, length: 4 })
    await store.getRange('/0/c/0/0', { offset: 8, length: 4 })

    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(write).not.toHaveBeenCalled()
  })

  it('reads a chunk again after a 503 or a body that breaks off (O7)', async () => {
    let sent = false
    const answers = [
      () => new Response(null, { status: 503 }),
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            // Two bytes, then the connection drops.
            pull(controller) {
              if (sent) {
                controller.error(new TypeError('network error'))
                return
              }

              sent = true
              controller.enqueue(new Uint8Array([1, 2]))
            },
          }),
          { status: 206 },
        ),
      () => new Response(new Uint8Array([3, 4]), { status: 206 }),
    ]
    const ranges: (string | null)[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      ranges.push((input as Request).headers.get('Range'))
      return answers.shift()!()
    }) as unknown as typeof fetch
    const store = createZarrFetchStore('https://example.test/data/store.zarr/', {
      fetcher,
    })

    await expect(store.getRange('/0/c/0/0', { offset: 8, length: 4 })).resolves.toEqual(
      new Uint8Array([1, 2, 3, 4]),
    )
    // The third attempt asks for the bytes the second did not bring.
    expect(ranges).toEqual(['bytes=8-11', 'bytes=8-11', 'bytes=10-11'])
  })

  it('reads keys whose names hold %, # and ? at their own URLs', async () => {
    const urls: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      urls.push((input as Request).url)
      return new Response(new Uint8Array(4), { status: 206 })
    }) as unknown as typeof fetch
    const store = createZarrFetchStore('https://example.test/data/store.zarr?token=1', {
      fetcher,
    })

    await store.get('/obs/% mito #1?/.zarray')
    await store.getRange('/obs/a%41/0', { offset: 0, length: 4 })

    expect(urls).toEqual([
      'https://example.test/data/store.zarr/obs/%25%20mito%20%231%3F/.zarray?token=1',
      'https://example.test/data/store.zarr/obs/a%2541/0?token=1',
    ])
  })

  it('enumerates chunk keys for v2 and v3 encodings', () => {
    expect(zarrChunkKeys(v2Array('<f4', [5, 3], [2, 2]))).toEqual([
      '0.0',
      '0.1',
      '1.0',
      '1.1',
      '2.0',
      '2.1',
    ])
    expect(
      zarrChunkKeys({ ...v2Array('<f4', [4], [2]), dimension_separator: '/' }),
    ).toEqual(['0', '1'])
    expect(zarrChunkKeys(v2Array('<U7', [], []))).toEqual(['0'])
    expect(
      zarrChunkKeys(
        {
          zarr_format: 3,
          node_type: 'array',
          shape: [3, 4],
          chunk_grid: { name: 'regular', configuration: { chunk_shape: [2, 4] } },
          chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
        },
        { limit: 1 },
      ),
    ).toEqual(['c/0/0'])
  })

  it('names the chunks at given places, leaving out those outside the array', () => {
    expect(
      zarrChunkKeysAt(v2Array('<f4', [5, 3], [2, 2]), [5, 0, 3, 6, -1, 1.5]),
    ).toEqual(['2.1', '0.0', '1.1'])
  })
})

function v2Array(dtype: string, shape: readonly number[], chunks: readonly number[]) {
  return {
    zarr_format: 2,
    shape,
    chunks,
    dtype,
    compressor: null,
    fill_value: 0,
    order: 'C',
    filters: null,
  }
}

describe('storeWithSignal', () => {
  it("reads every key with the signal, and the read's own", async () => {
    const signals: (AbortSignal | undefined)[] = []
    const store: zarr.AsyncReadable = {
      get: (_key, options) => {
        signals.push(options?.signal)
        return Promise.resolve(new Uint8Array([1]))
      },
      getRange: (_key, _range, options) => {
        signals.push(options?.signal)
        return Promise.resolve(new Uint8Array([2]))
      },
    }
    const read = new AbortController()
    const own = new AbortController()
    const withSignal = storeWithSignal(store, read.signal)

    await expect(withSignal.get('/a')).resolves.toEqual(new Uint8Array([1]))
    await expect(
      withSignal.getRange?.('/b', { offset: 0, length: 1 }, { signal: own.signal }),
    ).resolves.toEqual(new Uint8Array([2]))
    expect(signals[0]).toBe(read.signal)
    own.abort()
    expect(signals.map((signal) => signal?.aborted)).toEqual([false, true])
    read.abort()
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true])
  })

  it('leaves out getRange when the store has none', () => {
    const store: zarr.AsyncReadable = { get: () => Promise.resolve(undefined) }

    expect(storeWithSignal(store, new AbortController().signal).getRange).toBeUndefined()
  })
})

// A host with no files: metadata keys answer 403 or `missingStatus`, chunk keys
// `missingStatus` (403 by default), and the store's check of a missing key
// `absentKeyStatus`.
function hostFetcher(
  options: { readonly missingStatus?: number; readonly absentKeyStatus?: number } = {},
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = (input as Request).url
    const status = url.includes('/explorer-absent-key-check/')
      ? (options.absentKeyStatus ?? options.missingStatus ?? 403)
      : (options.missingStatus ?? 403)

    return new Response(status === 404 ? null : 'denied', { status })
  }) as unknown as typeof fetch
}

function requestedUrls(fetcher: typeof fetch): string[] {
  return vi.mocked(fetcher).mock.calls.map(([input]) => (input as Request).url)
}
