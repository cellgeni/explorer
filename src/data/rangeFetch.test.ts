import { describe, expect, it, vi } from 'vitest'
import { rangeReadsWithoutHttpCache } from './rangeFetch'

const URL = 'https://example.test/xenium/cells.parquet'

// A reply to a request: 206 for one with a Range header, else 200.
const answering = (request: RequestInfo | URL, init?: RequestInit) => {
  const ranged = new Headers(
    init?.headers ?? (request instanceof Request ? request.headers : undefined),
  ).has('Range')

  return new Response(null, { status: ranged ? 206 : 200 })
}

// A body that sends 1 MB at a time without end, and whether it was read or
// cancelled.
function endlessBody() {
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

describe('rangeReadsWithoutHttpCache', () => {
  it('sends Range requests with no-store and others as they are', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      answering(input, init),
    )
    const signal = new AbortController().signal
    const fetchRange = rangeReadsWithoutHttpCache(fetcher)

    await fetchRange(URL, { headers: { Range: 'bytes=0-9' }, signal })
    await fetchRange(URL, { headers: new Headers({ range: 'bytes=10-19' }) })
    await fetchRange(URL, { method: 'HEAD', signal })
    await fetchRange(URL)

    expect(fetcher.mock.calls).toEqual([
      [URL, { headers: { Range: 'bytes=0-9' }, signal, cache: 'no-store' }],
      [URL, { headers: new Headers({ range: 'bytes=10-19' }), cache: 'no-store' }],
      [URL, { method: 'HEAD', signal }],
      [URL, undefined],
    ])
  })

  it("reads a Request's own Range header", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      answering(input, init),
    )
    const request = new Request(URL, { headers: { Range: 'bytes=0-9' } })

    await rangeReadsWithoutHttpCache(fetcher)(request)

    expect(fetcher).toHaveBeenCalledWith(request, { cache: 'no-store' })
  })

  it('passes on a 206 untouched, with or without a Content-Range that agrees', async () => {
    for (const headers of [{}, { 'Content-Range': 'bytes 100-199/5000' }]) {
      const reply = new Response(new Uint8Array(100), { status: 206, headers })
      const fetchRange = rangeReadsWithoutHttpCache(async () => reply)

      const response = await fetchRange(URL, { headers: { Range: 'bytes=100-199' } })

      expect(response).toBe(reply)
      expect((await response.arrayBuffer()).byteLength).toBe(100)
    }
  })

  it('refuses a 200 to a Range request, cancelling the whole file it sends unread', async () => {
    const body = endlessBody()
    const fetchRange = rangeReadsWithoutHttpCache(
      async () => new Response(body.stream, { status: 200 }),
    )

    await expect(
      fetchRange(URL, { headers: { Range: 'bytes=4096-8191' } }),
    ).rejects.toThrow(
      `failed http request ${URL}, the host ignored the range request (HTTP 200 for bytes 4096-8191)`,
    )
    expect(body.state).toEqual({ pulled: 0, cancelled: true })
  })

  it('takes a 200 for a range from byte 0 when its Content-Length is no more than the range', async () => {
    const reply = new Response(new Uint8Array(1_000), {
      status: 200,
      headers: { 'Content-Length': '1000' },
    })
    const fetchRange = rangeReadsWithoutHttpCache(async () => reply)

    const response = await fetchRange(URL, { headers: { Range: 'bytes=0-999' } })

    expect(response).toBe(reply)
    expect((await response.arrayBuffer()).byteLength).toBe(1_000)
  })

  it('refuses a 200 for a range from byte 0 whose Content-Length is larger, or is not given', async () => {
    for (const headers of [{ 'Content-Length': '5000' }, {}]) {
      const body = endlessBody()
      const fetchRange = rangeReadsWithoutHttpCache(
        async () => new Response(body.stream, { status: 200, headers }),
      )

      await expect(
        fetchRange(URL, { headers: { Range: 'bytes=0-999' } }),
      ).rejects.toThrow(
        `failed http request ${URL}, the host ignored the range request (HTTP 200 for bytes 0-999)`,
      )
      expect(body.state).toEqual({ pulled: 0, cancelled: true })
    }
  })

  it('reads a small file in one range through hyparquet from a host that answers 200 to it', async () => {
    const { asyncBufferFromUrl } = await import('hyparquet')
    const file = Uint8Array.from({ length: 1000 }, (_, index) => index % 251)
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)

      return new Response(request.method === 'HEAD' ? null : file, {
        status: 200,
        headers: { 'Content-Length': '1000' },
      })
    }) as typeof fetch
    const buffer = await asyncBufferFromUrl({
      url: URL,
      fetch: rangeReadsWithoutHttpCache(fetcher),
    })

    expect(new Uint8Array(await buffer.slice(0, 1000))).toEqual(file)
    expect(new Uint8Array(await buffer.slice(100, 110))).toEqual(file.slice(100, 110))
  })

  it('refuses a 200 to a Range request made as a Request, and to an open-ended range', async () => {
    for (const range of ['bytes=10-19', 'bytes=10-']) {
      const body = endlessBody()
      const fetchRange = rangeReadsWithoutHttpCache(
        async () => new Response(body.stream, { status: 200 }),
      )

      await expect(
        fetchRange(new Request(URL, { headers: { Range: range } })),
      ).rejects.toThrow('the host ignored the range request (HTTP 200 for bytes 10-')
      expect(body.state.cancelled).toBe(true)
    }
  })

  it('refuses a Content-Range that starts elsewhere, before the body is read', async () => {
    const body = endlessBody()
    const fetchRange = rangeReadsWithoutHttpCache(
      async () =>
        new Response(body.stream, {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-99/5000' },
        }),
    )

    await expect(
      fetchRange(URL, { headers: { Range: 'bytes=100-199' } }),
    ).rejects.toThrow('Content-Range bytes 0-99/5000 does not match bytes 100-199')
    expect(body.state).toEqual({ pulled: 0, cancelled: true })
  })

  it("leaves an error status to hyparquet's own report", async () => {
    for (const status of [403, 404, 416, 429, 503]) {
      const reply = new Response(null, { status })
      const fetchRange = rangeReadsWithoutHttpCache(async () => reply)

      await expect(fetchRange(URL, { headers: { Range: 'bytes=0-9' } })).resolves.toBe(
        reply,
      )
    }
  })

  it('does not touch requests without a Range header, a whole file among them', async () => {
    const reply = new Response(new Uint8Array(10), { status: 200 })
    const fetchRange = rangeReadsWithoutHttpCache(async () => reply)

    await expect(fetchRange(URL)).resolves.toBe(reply)
    await expect(fetchRange(URL, { method: 'HEAD' })).resolves.toBe(reply)
  })

  it("lets hyparquet's one-byte size probe take the length of a whole file, which it aborts itself", async () => {
    const body = endlessBody()
    const reply = new Response(body.stream, {
      status: 200,
      headers: { 'Content-Length': '9446073' },
    })
    const fetchRange = rangeReadsWithoutHttpCache(async () => reply)

    const response = await fetchRange(URL, { headers: { Range: 'bytes=0-0' } })

    expect(response).toBe(reply)
    expect(response.headers.get('Content-Length')).toBe('9446073')
    expect(body.state).toEqual({ pulled: 0, cancelled: false })
  })

  it('reads the data pages of a file whose host answers ranges, through hyparquet', async () => {
    const { asyncBufferFromUrl } = await import('hyparquet')
    const file = Uint8Array.from({ length: 1000 }, (_, index) => index % 251)
    const requests: (string | null)[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const range = request.headers.get('Range')
      requests.push(range)

      if (request.method === 'HEAD') {
        return new Response(null, { headers: { 'Content-Length': '1000' } })
      }

      const [start, last] = (range ?? '').replace('bytes=', '').split('-').map(Number)
      return new Response(file.slice(start, (last ?? 0) + 1), {
        status: 206,
        headers: { 'Content-Range': `bytes ${start}-${last}/1000` },
      })
    }) as typeof fetch
    const buffer = await asyncBufferFromUrl({
      url: URL,
      fetch: rangeReadsWithoutHttpCache(fetcher),
    })

    expect(new Uint8Array(await buffer.slice(100, 110))).toEqual(file.slice(100, 110))
    expect(requests).toEqual([null, 'bytes=100-109'])
  })

  it('fails a hyparquet read of data from a host that ignores Range, rather than keeping the file', async () => {
    const { asyncBufferFromUrl } = await import('hyparquet')
    const body = endlessBody()
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)

      return request.method === 'HEAD'
        ? new Response(null, { headers: { 'Content-Length': '1000' } })
        : new Response(body.stream, { status: 200 })
    }) as typeof fetch
    const buffer = await asyncBufferFromUrl({
      url: URL,
      fetch: rangeReadsWithoutHttpCache(fetcher),
    })

    await expect(buffer.slice(100, 110)).rejects.toThrow(
      'the host ignored the range request (HTTP 200 for bytes 100-109)',
    )
    expect(body.state).toEqual({ pulled: 0, cancelled: true })
  })
})
