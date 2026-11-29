import * as zarr from 'zarrita'
import { describe, expect, it } from 'vitest'
import {
  ICECHUNK_FIXTURE_ORIGIN,
  icechunkFixtureFetcher,
  type IcechunkFixtureRequest,
} from '../test/icechunkFixtures'
import { createAsyncLimiter } from '../utils/asyncLimiter'
import { FetcherStorage, openIcechunkRepository } from './icechunkStore'
import { icechunkCompanionFileUrl, isIcechunkUrl } from './icechunkUrl'

const TINY_X_DATA = [1, 5, 2, 3, 4, 6, 1, 7, 8, 2, 3, 1]

// The fixture host, except that paths containing `blocked` answer `status`.
function refusing(blocked: string, status: number): typeof fetch {
  const fetcher = icechunkFixtureFetcher()
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    return new URL(request.url).pathname.includes(blocked)
      ? new Response(null, { status })
      : fetcher(request)
  }) as typeof fetch
}

describe('openIcechunkRepository', () => {
  it('lists every node and its metadata from the snapshot', async () => {
    const requests: IcechunkFixtureRequest[] = []
    const repository = await openIcechunkRepository(
      `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk/`,
      { fetcher: icechunkFixtureFetcher({ requests }) },
    )

    expect(repository.url).toBe(`${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk`)
    expect(repository.rootAttributes).toMatchObject({ 'encoding-type': 'anndata' })
    expect(repository.nodes[0]).toEqual({ path: '', kind: 'group' })
    expect(repository.nodes).toContainEqual({ path: 'X', kind: 'group' })
    expect(repository.nodes).toContainEqual({ path: 'X/data', kind: 'array' })
    expect(repository.nodes).toContainEqual({ path: 'obsm/spatial', kind: 'array' })
    expect(repository.metadata.get('/X/data/zarr.json')).toMatchObject({
      node_type: 'array',
      shape: [12],
    })
    // The repo file and one snapshot; no listing or per-node metadata.
    expect(requests.map((request) => request.path)).toEqual([
      '/anndata.icechunk/repo',
      expect.stringMatching(/^\/anndata\.icechunk\/snapshots\//),
    ])

    const data = await zarr.get(
      await zarr.open.v3(zarr.root(repository.store).resolve('X/data'), {
        kind: 'array',
      }),
    )
    expect(Array.from(data.data as Float32Array)).toEqual(TINY_X_DATA)
  })

  it('reads virtual chunks from the locations the repository stores', async () => {
    const requests: IcechunkFixtureRequest[] = []
    const repository = await openIcechunkRepository(
      `${ICECHUNK_FIXTURE_ORIGIN}/copy.icechunk`,
      {
        fetcher: icechunkFixtureFetcher({
          aliases: { '/copy.icechunk': '/tiny.h5ad.icechunk' },
          requests,
        }),
      },
    )
    const data = await zarr.get(
      await zarr.open.v3(zarr.root(repository.store).resolve('X/data'), {
        kind: 'array',
      }),
    )

    expect(Array.from(data.data as Float32Array)).toEqual(TINY_X_DATA)
    expect(requests).toContainEqual({
      method: 'GET',
      path: '/tiny.h5ad',
      range: expect.stringMatching(/^bytes=\d+-\d+$/),
    })
  })

  it('reads virtual chunks from virtualChunkUrl when given', async () => {
    const requests: IcechunkFixtureRequest[] = []
    const repository = await openIcechunkRepository(
      `${ICECHUNK_FIXTURE_ORIGIN}/tiny.h5ad.icechunk`,
      {
        fetcher: icechunkFixtureFetcher({
          aliases: { '/moved.h5ad': '/tiny.h5ad' },
          requests,
        }),
        virtualChunkUrl: `${ICECHUNK_FIXTURE_ORIGIN}/moved.h5ad?token=abc`,
      },
    )
    const indices = await zarr.get(
      await zarr.open.v3(zarr.root(repository.store).resolve('X/indices'), {
        kind: 'array',
      }),
    )

    expect(Array.from(indices.data as Int32Array)).toEqual([
      0, 2, 0, 1, 1, 2, 3, 0, 2, 3, 0, 1,
    ])
    expect(requests.some((request) => request.path === '/tiny.h5ad')).toBe(false)
    expect(requests).toContainEqual(expect.objectContaining({ path: '/moved.h5ad' }))
  })

  it('reads from hosts that ignore Range', async () => {
    const repository = await openIcechunkRepository(
      `${ICECHUNK_FIXTURE_ORIGIN}/tiny.h5ad.icechunk`,
      { fetcher: icechunkFixtureFetcher({ ignoreRange: true }) },
    )
    const data = await zarr.get(
      await zarr.open.v3(zarr.root(repository.store).resolve('X/data'), {
        kind: 'array',
      }),
    )

    expect(Array.from(data.data as Float32Array)).toEqual(TINY_X_DATA)
  })

  it('reports a missing repository on hosts that answer 403 for missing objects', async () => {
    await expect(
      openIcechunkRepository(`${ICECHUNK_FIXTURE_ORIGIN}/missing.icechunk`, {
        fetcher: icechunkFixtureFetcher({ missingStatus: 403 }),
      }),
    ).rejects.toMatchObject({
      name: 'IcechunkRepositoryUnavailableError',
      found: false,
      message: expect.stringContaining(
        `No readable Icechunk repository at ${ICECHUNK_FIXTURE_ORIGIN}/missing.icechunk`,
      ),
    })
  })

  it.each([403, 404])(
    'fails a read whose manifest answers %i instead of reading zeros',
    async (status) => {
      const repository = await openIcechunkRepository(
        `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk?manifests=${status}`,
        { fetcher: refusing('/manifests/', status) },
      )
      const array = await zarr.open.v3(zarr.root(repository.store).resolve('X/data'), {
        kind: 'array',
      })

      await expect(zarr.get(array)).rejects.toThrow(
        new RegExp(
          `^HTTP ${status} for ${ICECHUNK_FIXTURE_ORIGIN}/anndata\\.icechunk/manifests/`,
        ),
      )
    },
  )

  it('reports a refused snapshot as a repository that was found', async () => {
    await expect(
      openIcechunkRepository(
        `${ICECHUNK_FIXTURE_ORIGIN}/anndata.icechunk?snapshots=403`,
        {
          fetcher: refusing('/snapshots/', 403),
        },
      ),
    ).rejects.toMatchObject({
      name: 'IcechunkRepositoryUnavailableError',
      found: true,
      message: expect.stringContaining('HTTP 403 for'),
    })
  })

  it('reuses a repository opened with the same fetcher', async () => {
    const requests: IcechunkFixtureRequest[] = []
    const fetcher = icechunkFixtureFetcher({ requests })
    const url = `${ICECHUNK_FIXTURE_ORIGIN}/image.icechunk`
    const first = await openIcechunkRepository(url, { fetcher })

    await expect(openIcechunkRepository(`${url}/`, { fetcher })).resolves.toBe(first)
    await expect(
      openIcechunkRepository(url, { fetcher: icechunkFixtureFetcher() }),
    ).resolves.not.toBe(first)
    expect(requests.filter((request) => request.path.endsWith('/repo'))).toHaveLength(1)
  })

  it('prefetches manifests once, for arrays only', async () => {
    const requests: IcechunkFixtureRequest[] = []
    const repository = await openIcechunkRepository(
      `${ICECHUNK_FIXTURE_ORIGIN}/tiny.h5ad.icechunk`,
      { fetcher: icechunkFixtureFetcher({ requests }) },
    )
    const manifestRequests = () =>
      requests.filter((request) => request.path.includes('/manifests/'))

    repository.prefetchManifests(['X/data', 'X/indices', 'X', 'obs/missing'])
    repository.prefetchManifests(['X/data'])
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(manifestRequests()).toHaveLength(2)

    for (const path of ['X/data', 'X/indices']) {
      await zarr.get(
        await zarr.open.v3(zarr.root(repository.store).resolve(path), { kind: 'array' }),
      )
    }

    expect(manifestRequests()).toHaveLength(2)
  })
})

describe('FetcherStorage ranged reads', () => {
  const BASE = 'https://example.test/repo.icechunk'
  const OBJECT = Uint8Array.from({ length: 100 }, (_, index) => index)
  const read = (
    reply: (request: Request) => Response | Promise<Response>,
    range = { start: 10, end: 20 },
  ) => {
    const requests: Request[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      requests.push(request)
      return reply(request)
    }) as typeof fetch
    const storage = new FetcherStorage(BASE, fetcher, createAsyncLimiter(6))

    return { requests, result: () => storage.getObject('chunks/ABC', range) }
  }
  // A body of 1 MB chunks without end, and whether it was read or cancelled.
  const endlessBody = () => {
    const state = { pulled: 0, cancelled: false }
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          state.pulled += 1_000_000
          controller.enqueue(new Uint8Array(1_000_000))
        },
        cancel() {
          state.cancelled = true
        },
      },
      { highWaterMark: 0 },
    )

    return { state, stream }
  }

  it('reads the range of a 206, with or without a Content-Range that names it', async () => {
    for (const headers of [{}, { 'Content-Range': 'bytes 10-19/100' }]) {
      const { requests, result } = read(
        () => new Response(OBJECT.slice(10, 20), { status: 206, headers }),
      )

      await expect(result()).resolves.toEqual(OBJECT.slice(10, 20))
      expect(requests[0]?.headers.get('Range')).toBe('bytes=10-19')
    }
  })

  it('refuses a 206 whose Content-Range names other bytes, of the right length', async () => {
    const { result } = read(
      () =>
        new Response(OBJECT.slice(0, 10), {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-9/100' },
        }),
    )

    await expect(result()).rejects.toThrow(
      `failed http request ${BASE}/chunks/ABC, Content-Range bytes 0-9/100 does not match bytes 10-19`,
    )
  })

  it('refuses a 206 that ends short or runs on', async () => {
    for (const body of [OBJECT.slice(10, 17), OBJECT.slice(10, 40)]) {
      const { result } = read(() => new Response(body, { status: 206 }))

      await expect(result()).rejects.toThrow(/bytes returned for bytes 10-19/)
    }
  })

  it('cuts a small whole object a host without Range sends to the range', async () => {
    const { result } = read(() => new Response(OBJECT.slice(), { status: 200 }))

    await expect(result()).resolves.toEqual(OBJECT.slice(10, 20))
  })

  it('takes a whole object that is exactly the range, as a host without Range sends', async () => {
    const whole = OBJECT.slice(0, 20)
    const { result } = read(() => new Response(whole.slice(), { status: 200 }), {
      start: 0,
      end: 20,
    })

    await expect(result()).resolves.toEqual(whole)
  })

  it('refuses a whole object that does not reach the end of the range', async () => {
    const { result } = read(() => new Response(OBJECT.slice(0, 15), { status: 200 }))

    await expect(result()).rejects.toThrow(
      'the host ignored the range request (HTTP 200 for bytes 10-19) and its whole object of 15 bytes does not reach the range',
    )
  })

  it('refuses a whole object over 8 MiB by its Content-Length, reading none of it', async () => {
    const body = endlessBody()
    const { result } = read(
      () =>
        new Response(body.stream, {
          status: 200,
          headers: { 'Content-Length': String(50 * 1024 * 1024) },
        }),
    )

    await expect(result()).rejects.toThrow(
      'the host ignored the range request (HTTP 200 for bytes 10-19) and sent a file over 8,388,608 bytes',
    )
    expect(body.state).toEqual({ pulled: 0, cancelled: true })
  })

  it('stops reading a whole object of no declared length when it passes 8 MiB', async () => {
    const body = endlessBody()
    const { result } = read(() => new Response(body.stream, { status: 200 }))

    await expect(result()).rejects.toThrow('sent a file over 8,388,608 bytes')
    expect(body.state.cancelled).toBe(true)
    expect(body.state.pulled).toBe(9_000_000)
  })

  it('names the status of an error reply', async () => {
    const { result } = read(() => new Response(null, { status: 503 }))

    await expect(result()).rejects.toThrow(`HTTP 503 for ${BASE}/chunks/ABC`)
  })

  it('reads a whole object without a range as it did, and counts each read once', async () => {
    const requests: Request[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      return new Response(OBJECT.slice(), { status: 200 })
    }) as typeof fetch
    const storage = new FetcherStorage(BASE, fetcher, createAsyncLimiter(6))

    await expect(storage.getObject('snapshots/ABC')).resolves.toEqual(OBJECT)
    expect(requests[0]?.headers.get('Range')).toBeNull()
    expect(storage.readCount).toBe(1)
  })
})

describe('Icechunk URLs', () => {
  it('recognises repositories by suffix', () => {
    expect(isIcechunkUrl('https://example.test/data.icechunk')).toBe(true)
    expect(isIcechunkUrl('https://example.test/data.icechunk/?token=1')).toBe(true)
    expect(isIcechunkUrl('https://example.test/data.icechunk/repo')).toBe(false)
    expect(isIcechunkUrl('https://example.test/data.zarr')).toBe(false)
  })

  it('names the H5AD of a companion repository', () => {
    expect(
      icechunkCompanionFileUrl('https://example.test/a/sample.h5ad.icechunk/?token=1#x'),
    ).toBe('https://example.test/a/sample.h5ad?token=1')
    expect(icechunkCompanionFileUrl('https://example.test/data.icechunk')).toBeUndefined()
  })
})
