import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addFetchNetworkListener,
  addFetchRetryListener,
  configureFetchRetry,
  fetchWithRetry,
  FetchTimeoutError,
  hasAskedOrigin,
  noteFetchRetry,
  TruncatedBodyError,
  type FetchNetworkEvent,
  type FetchRetry,
} from './fetchRetry'
import { clearHostResponses, noteExpectedFile } from './hostResponses'

const IDLE_MS = 40
const URL_A = 'https://example.org/file.bin'
const URL_B = 'https://example.org/masks.npy'

// What one call of the fake fetch does. A body sends its chunks, then ends,
// fails, or waits for the request's abort.
type Step =
  | { readonly kind: 'hang' }
  | { readonly kind: 'fail'; readonly error?: Error }
  | {
      readonly kind: 'answer'
      readonly status?: number
      readonly headers?: Record<string, string>
      readonly chunks?: readonly number[][]
      readonly then?: 'end' | 'hang' | 'fail'
    }

function fakeFetch(steps: readonly Step[]) {
  const queue = [...steps]
  const calls: { readonly url: string; readonly init: RequestInit }[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const step = queue.shift()
    const signal = (input instanceof Request ? input.signal : init.signal) ?? undefined

    calls.push({ url: input instanceof Request ? input.url : String(input), init })
    if (step === undefined) {
      throw new Error('No more fake answers.')
    }

    if (step.kind === 'fail') {
      throw step.error ?? new TypeError('Failed to fetch')
    }

    if (step.kind === 'hang') {
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => {
          reject(signal.reason)
        })
      })
    }

    const chunks = [...(step.chunks ?? [])]
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        signal?.addEventListener('abort', () => {
          controller.error(signal.reason)
        })
      },
      pull(controller) {
        const chunk = chunks.shift()

        if (chunk !== undefined) {
          controller.enqueue(new Uint8Array(chunk))
          return
        }

        if (step.then === 'fail') {
          controller.error(new TypeError('network error'))
        } else if (step.then !== 'hang') {
          controller.close()
        }

        // A hang leaves the read waiting until the abort.
        return new Promise<void>(() => undefined)
      },
    })

    return new Response(body, { status: step.status ?? 200, headers: step.headers ?? {} })
  })

  return { fetcher: fetcher as unknown as typeof fetch, calls, spy: fetcher }
}

function options(fetcher: typeof fetch) {
  return { fetcher, idleTimeoutMs: IDLE_MS, retryDelayMs: () => 0 }
}

function bytes(buffer: ArrayBuffer): number[] {
  return [...new Uint8Array(buffer)]
}

function rangeOf(init: RequestInit): string | undefined {
  return new Headers(init.headers).get('Range') ?? undefined
}

describe('fetchWithRetry (O7)', () => {
  beforeEach(() => {
    clearHostResponses()
  })

  it('answers as fetch does when nothing fails', async () => {
    const fake = fakeFetch([
      {
        kind: 'answer',
        status: 206,
        headers: { 'Content-Range': 'bytes 0-3/10' },
        chunks: [
          [1, 2],
          [3, 4],
        ],
      },
    ])
    const response = await fetchWithRetry(
      URL_A,
      { headers: { Range: 'bytes=0-3' }, cache: 'no-store' },
      options(fake.fetcher),
    )

    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 0-3/10')
    expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3, 4])
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.init).toMatchObject({
      headers: { Range: 'bytes=0-3' },
      cache: 'no-store',
    })
  })

  it('tries a request with no answer again, and times out after three attempts', async () => {
    const fake = fakeFetch([{ kind: 'hang' }, { kind: 'hang' }, { kind: 'hang' }])
    const started = Date.now()
    const failure = await fetchWithRetry(URL_A, {}, options(fake.fetcher)).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(FetchTimeoutError)
    expect((failure as Error).name).toBe('TimeoutError')
    expect((failure as Error).message).toContain(URL_A)
    expect(fake.calls).toHaveLength(3)
    expect(Date.now() - started).toBeGreaterThanOrEqual(3 * IDLE_MS - 5)
  })

  it('tries network failures and 408, 429 and 5xx again, but not other errors or a 4xx', async () => {
    const recovered = fakeFetch([
      { kind: 'fail' },
      { kind: 'answer', status: 503 },
      { kind: 'answer', chunks: [[7]] },
    ])

    expect(
      bytes(
        await (await fetchWithRetry(URL_A, {}, options(recovered.fetcher))).arrayBuffer(),
      ),
    ).toEqual([7])
    expect(recovered.calls).toHaveLength(3)

    for (const status of [408, 429, 500, 504]) {
      const busy = fakeFetch([
        { kind: 'answer', status },
        { kind: 'answer', status },
        { kind: 'answer', status },
      ])

      // The last answer goes to the caller, as fetch's would.
      expect((await fetchWithRetry(URL_A, {}, options(busy.fetcher))).status).toBe(status)
      expect(busy.calls).toHaveLength(3)
    }

    for (const status of [403, 404, 416]) {
      const refused = fakeFetch([{ kind: 'answer', status }])

      expect((await fetchWithRetry(URL_A, {}, options(refused.fetcher))).status).toBe(
        status,
      )
      expect(refused.calls).toHaveLength(1)
    }

    const odd = fakeFetch([{ kind: 'fail', error: new RangeError('bad range') }])

    await expect(fetchWithRetry(URL_A, {}, options(odd.fetcher))).rejects.toThrow(
      'bad range',
    )
    expect(odd.calls).toHaveLength(1)

    const posted = fakeFetch([{ kind: 'fail' }])

    await expect(
      fetchWithRetry(URL_A, { method: 'POST' }, options(posted.fetcher)),
    ).rejects.toThrow('Failed to fetch')
    expect(posted.calls).toHaveLength(1)
  })

  it('sends a Request as a Request, with the rest of a range on a resume', async () => {
    const fake = fakeFetch([
      { kind: 'answer', status: 206, chunks: [[1, 2]], then: 'fail' },
      { kind: 'answer', status: 206, chunks: [[3, 4]] },
    ])
    const caller = new AbortController()
    const response = await fetchWithRetry(
      new Request(URL_A, {
        headers: { Range: 'bytes=8-11' },
        cache: 'no-store',
        signal: caller.signal,
      }),
      undefined,
      options(fake.fetcher),
    )

    expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3, 4])

    const sent = fake.spy.mock.calls.map(([input]) => input as Request)

    expect(sent.map((request) => request.headers.get('Range'))).toEqual([
      'bytes=8-11',
      'bytes=10-11',
    ])
    expect(sent.every((request) => request.cache === 'no-store')).toBe(true)
  })

  it('takes a failed fetch for a hidden error response on a host that hides them', async () => {
    const hiding = fakeFetch([{ kind: 'answer' }, { kind: 'fail' }])

    await (await fetchWithRetry(URL_A, {}, options(hiding.fetcher))).arrayBuffer()
    // As zarrita's probe of an optional file the host does not have.
    await expect(
      fetchWithRetry(`${URL_A}.zattrs`, {}, options(hiding.fetcher)),
    ).rejects.toThrow('Failed to fetch')
    expect(hiding.calls).toHaveLength(2)

    // Once the host has let the page read an error status, a failed fetch
    // there is a network failure.
    const telling = fakeFetch([
      { kind: 'answer', status: 404 },
      { kind: 'fail' },
      { kind: 'answer' },
    ])

    await fetchWithRetry(`${URL_A}.missing`, {}, options(telling.fetcher))
    expect((await fetchWithRetry(URL_A, {}, options(telling.fetcher))).status).toBe(200)
    expect(telling.calls).toHaveLength(3)
  })

  describe('on a host that hides its error responses', () => {
    // The host has served another file, but no error status the page could
    // read, so a failed fetch there may be a hidden 404.
    async function hidingHost(fetcher: typeof fetch): Promise<void> {
      await (await fetchWithRetry(URL_A, {}, options(fetcher))).arrayBuffer()
    }

    it('tries a failed fetch again for a file that has answered, as a refused connection', async () => {
      const fake = fakeFetch([
        { kind: 'answer' },
        { kind: 'fail' },
        { kind: 'answer', status: 206, chunks: [[1]] },
      ])

      await hidingHost(fake.fetcher)
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-0' } },
        options(fake.fetcher),
      )

      expect(response.status).toBe(206)
      expect(fake.calls).toHaveLength(3)
    })

    it('tries a failed fetch again for a file the user named', async () => {
      const fake = fakeFetch([{ kind: 'answer' }, { kind: 'fail' }, { kind: 'answer' }])

      await hidingHost(fake.fetcher)
      noteExpectedFile(URL_B)

      expect((await fetchWithRetry(URL_B, {}, options(fake.fetcher))).status).toBe(200)
      expect(fake.calls).toHaveLength(3)
    })

    it('tries a failed HEAD again when the range read sent alongside it answers', async () => {
      const calls: string[] = []
      let heads = 0
      const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input)
        const method = init.method ?? 'GET'

        calls.push(`${method} ${url}`)
        if (url === URL_A) {
          return new Response('served')
        }

        if (method === 'HEAD') {
          heads += 1
          if (heads === 1) {
            throw new TypeError('Failed to fetch')
          }

          return new Response(null, { headers: { 'Content-Length': '10' } })
        }

        await new Promise((resolve) => setTimeout(resolve, 10))
        return new Response(new Uint8Array([1, 2]), { status: 206 })
      }) as typeof fetch

      await hidingHost(fetcher)
      const [head, range] = await Promise.all([
        fetchWithRetry(URL_B, { method: 'HEAD' }, options(fetcher)),
        fetchWithRetry(URL_B, { headers: { Range: 'bytes=0-1' } }, options(fetcher)),
      ])

      expect(head.headers.get('Content-Length')).toBe('10')
      expect(range.status).toBe(206)
      expect(calls).toEqual([
        `GET ${URL_A}`,
        `HEAD ${URL_B}`,
        `GET ${URL_B}`,
        `HEAD ${URL_B}`,
      ])
    })

    it('takes a failed fetch for a hidden error response when the request alongside fails too', async () => {
      const calls: string[] = []
      const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input)

        calls.push(`${init.method ?? 'GET'} ${url}`)
        if (url === URL_A) {
          return new Response('served')
        }

        await new Promise((resolve) =>
          setTimeout(resolve, init.method === 'HEAD' ? 0 : 10),
        )
        throw new TypeError('Failed to fetch')
      }) as typeof fetch

      await hidingHost(fetcher)
      const results = await Promise.allSettled([
        fetchWithRetry(URL_B, { method: 'HEAD' }, options(fetcher)),
        fetchWithRetry(URL_B, {}, options(fetcher)),
      ])

      expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
      expect(calls).toHaveLength(3)
    })

    it('does not try a failed fetch again once the back-off shows the host hides its errors', async () => {
      // A host first asked by two requests at once: the probe of a missing
      // file fails before the other file answers.
      const calls: string[] = []
      const fetcher = (async (input: RequestInfo | URL) => {
        const url = String(input)

        calls.push(url)
        if (url.endsWith('.zattrs')) {
          throw new TypeError('Failed to fetch')
        }

        await new Promise((resolve) => setTimeout(resolve, 5))
        return new Response('{}')
      }) as typeof fetch
      const slowBackOff = { ...options(fetcher), retryDelayMs: () => 30 }

      const [missing, present] = await Promise.allSettled([
        fetchWithRetry(`${URL_A}.zattrs`, {}, slowBackOff),
        fetchWithRetry(URL_A, {}, slowBackOff),
      ])

      expect(missing.status).toBe('rejected')
      expect(present.status).toBe('fulfilled')
      expect(calls).toEqual([`${URL_A}.zattrs`, URL_A])
    })
  })

  describe('retries to one host', () => {
    // Fails each URL's first attempt, then answers after `answerMs`.
    function refusingOnce(answerMs: number) {
      const tries = new Map<string, number>()
      let open = 0
      let most = 0
      const fetcher = (async (input: RequestInfo | URL) => {
        const url = String(input)
        const attempt = (tries.get(url) ?? 0) + 1

        tries.set(url, attempt)
        if (attempt === 1) {
          throw new TypeError('Failed to fetch')
        }

        open += 1
        most = Math.max(most, open)
        await new Promise((resolve) => setTimeout(resolve, answerMs))
        open -= 1
        return new Response('ok')
      }) as typeof fetch

      return { fetcher, tries, mostAtOnce: () => most }
    }

    it('go one at a time', async () => {
      const host = refusingOnce(5)
      const urls = [1, 2, 3, 4].map((n) => `https://example.org/tile-${n}`)

      const responses = await Promise.all(
        urls.map((url) => fetchWithRetry(url, {}, options(host.fetcher))),
      )

      expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200])
      expect(host.mostAtOnce()).toBe(1)
    })

    it("stop waiting for their turn at the caller's abort, which holds up no other", async () => {
      const host = refusingOnce(30)
      const controller = new AbortController()

      const first = fetchWithRetry('https://example.org/a', {}, options(host.fetcher))
      const second = fetchWithRetry(
        'https://example.org/b',
        { signal: controller.signal },
        options(host.fetcher),
      )
      await new Promise((resolve) => setTimeout(resolve, 5))
      controller.abort()

      await expect(second).rejects.toMatchObject({ name: 'AbortError' })
      expect(host.tries.get('https://example.org/b')).toBe(1)
      expect((await first).status).toBe(200)
      // Named, so that its failure on a host that hides errors is retried.
      noteExpectedFile('https://example.org/c')
      expect(
        (await fetchWithRetry('https://example.org/c', {}, options(host.fetcher))).status,
      ).toBe(200)
    })
  })

  it('resumes a range read that stops part way, from the next byte', async () => {
    const fake = fakeFetch([
      { kind: 'answer', status: 206, chunks: [[10, 11], [12]], then: 'hang' },
      { kind: 'answer', status: 206, chunks: [[13, 14]], then: 'fail' },
      { kind: 'answer', status: 206, chunks: [[15], [16, 17, 18, 19]] },
    ])
    const response = await fetchWithRetry(
      URL_A,
      { headers: { Range: 'bytes=100-109' } },
      options(fake.fetcher),
    )

    expect(bytes(await response.arrayBuffer())).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ])
    expect(fake.calls.map(({ init }) => rangeOf(init))).toEqual([
      'bytes=100-109',
      'bytes=103-109',
      'bytes=105-109',
    ])
  })

  it('resumes a whole-file read by sending it again and skipping what was read', async () => {
    const fake = fakeFetch([
      { kind: 'answer', chunks: [[1, 2, 3]], then: 'fail' },
      { kind: 'answer', chunks: [[1], [2, 3, 4], [5]] },
    ])
    const response = await fetchWithRetry(URL_A, {}, options(fake.fetcher))

    expect(await response.text()).toBe(String.fromCharCode(1, 2, 3, 4, 5))
    expect(fake.calls).toHaveLength(2)
    expect(rangeOf(fake.calls[1]!.init)).toBeUndefined()
  })

  it('reports the timeout, not "Failed to fetch", when a body runs out of attempts', async () => {
    const fake = fakeFetch([
      { kind: 'answer', status: 206, chunks: [[1]], then: 'hang' },
      { kind: 'answer', status: 206, chunks: [[2]], then: 'hang' },
      { kind: 'answer', status: 206, chunks: [[3]], then: 'hang' },
    ])
    const response = await fetchWithRetry(
      URL_A,
      { headers: { Range: 'bytes=0-9' } },
      options(fake.fetcher),
    )

    await expect(response.arrayBuffer()).rejects.toBeInstanceOf(FetchTimeoutError)
    expect(fake.calls).toHaveLength(3)
  })

  it('does not join a body to bytes other than those asked for', async () => {
    const fake = fakeFetch([
      { kind: 'answer', status: 206, chunks: [[1]], then: 'fail' },
      // The host answered the resume from the start of the range again.
      {
        kind: 'answer',
        status: 206,
        headers: { 'Content-Range': 'bytes 0-1/10' },
        chunks: [[1, 2]],
      },
    ])
    const response = await fetchWithRetry(
      URL_A,
      { headers: { Range: 'bytes=0-1' } },
      options(fake.fetcher),
    )

    await expect(response.arrayBuffer()).rejects.toThrow('network error')
    expect(rangeOf(fake.calls[1]!.init)).toBe('bytes=1-1')
  })

  it('does not join a body to a changed file', async () => {
    const fake = fakeFetch([
      {
        kind: 'answer',
        status: 206,
        headers: { ETag: '"a"' },
        chunks: [[1]],
        then: 'fail',
      },
      { kind: 'answer', status: 206, headers: { ETag: '"b"' }, chunks: [[2]] },
    ])
    const response = await fetchWithRetry(
      URL_A,
      { headers: { Range: 'bytes=0-1' } },
      options(fake.fetcher),
    )

    await expect(response.arrayBuffer()).rejects.toThrow('network error')
  })

  describe('a 206 body that ends cleanly short of its headers', () => {
    it('is resumed from the next byte, by Content-Length', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '10' },
          chunks: [[10, 11, 12, 13, 14, 15]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '4' },
          chunks: [[16, 17, 18, 19]],
        },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=100-109' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([
        10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
      ])
      expect(fake.calls.map(({ init }) => rangeOf(init))).toEqual([
        'bytes=100-109',
        'bytes=106-109',
      ])
    })

    it('is resumed by Content-Range when Content-Length is not sent', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Range': 'bytes 100-109/5000' },
          chunks: [[10, 11, 12]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Range': 'bytes 103-109/5000' },
          chunks: [[13, 14, 15, 16, 17, 18, 19]],
        },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=100-109' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([
        10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
      ])
    })

    it('is resumed again when the resumed body ends short too, and must end at the total', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '6' },
          chunks: [[1, 2]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '4' },
          chunks: [[3, 4]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '2' },
          chunks: [[5, 6]],
        },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-5' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3, 4, 5, 6])
      expect(fake.calls.map(({ init }) => rangeOf(init))).toEqual([
        'bytes=0-5',
        'bytes=2-5',
        'bytes=4-5',
      ])
    })

    it('fails once the attempts run out, naming the bytes it got', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '10' },
          chunks: [[1]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '9' },
          chunks: [[2]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '8' },
          chunks: [[3]],
        },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-9' } },
        options(fake.fetcher),
      )

      const failure = await response.arrayBuffer().catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(TruncatedBodyError)
      expect((failure as Error).message).toBe(
        `The reply from ${URL_A} ended after 3 of 10 bytes.`,
      )
      expect(fake.calls).toHaveLength(3)
    })

    it('says so to the retry listeners, as for any body cut off', async () => {
      const retries: FetchRetry[] = []
      const remove = addFetchRetryListener((retry) => retries.push(retry))
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '4' },
          chunks: [[1]],
        },
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '3' },
          chunks: [[2, 3, 4]],
        },
      ])

      try {
        const response = await fetchWithRetry(
          URL_A,
          { headers: { Range: 'bytes=0-3' } },
          options(fake.fetcher),
        )
        await response.arrayBuffer()
      } finally {
        remove()
      }

      expect(retries).toMatchObject([
        { attempt: 2, reason: expect.stringContaining('ended after 1 of 4 bytes') },
      ])
    })

    it('is not measured by a 200, whose Content-Length may count a compressed body', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 200,
          headers: { 'Content-Length': '10' },
          chunks: [[1, 2, 3]],
        },
      ])
      const response = await fetchWithRetry(URL_A, {}, options(fake.fetcher))

      expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3])
      expect(fake.calls).toHaveLength(1)
    })

    it('is not measured by a Content-Length that counts a compressed body', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '2', 'Content-Encoding': 'gzip' },
          chunks: [[1, 2, 3, 4]],
        },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-3' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3, 4])
      expect(fake.calls).toHaveLength(1)
    })

    it('is passed on when the host gives no length, which a range past the end of a file is short of', async () => {
      const fake = fakeFetch([{ kind: 'answer', status: 206, chunks: [[1, 2, 3]] }])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-9' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3])
      expect(fake.calls).toHaveLength(1)
    })

    it('is read to the end of a range that the file ends within, as its headers say', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '3', 'Content-Range': 'bytes 0-2/3' },
          chunks: [[1, 2, 3]],
        },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-9' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3])
      expect(fake.calls).toHaveLength(1)
    })

    it('stops a resumed body at the end of the range', async () => {
      const fake = fakeFetch([
        {
          kind: 'answer',
          status: 206,
          headers: { 'Content-Length': '4' },
          chunks: [[1, 2]],
          then: 'fail',
        },
        // The host sends on past the range's end.
        { kind: 'answer', status: 206, chunks: [[3, 4, 5, 6], [7]] },
      ])
      const response = await fetchWithRetry(
        URL_A,
        { headers: { Range: 'bytes=0-3' } },
        options(fake.fetcher),
      )

      expect(bytes(await response.arrayBuffer())).toEqual([1, 2, 3, 4])
    })
  })

  it('waits for a request queued behind another while the host sends that one bytes', async () => {
    // Fake timers: on a loaded machine a real 20 ms timer can run late enough
    // that the host looks quiet for the 40 ms timeout, and the queued request
    // is sent again.
    vi.useFakeTimers()

    try {
      let streamed = () => {}
      const slowEnded = new Promise<void>((resolve) => {
        streamed = resolve
      })
      let sent = 0
      const calls: string[] = []
      const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        calls.push(String(input))
        if (String(input).endsWith('/slow.bin')) {
          // A chunk every 20 ms for 240 ms, each sooner than the 40 ms timeout.
          return new Response(
            new ReadableStream<Uint8Array<ArrayBuffer>>({
              async pull(controller) {
                await new Promise((resolve) => setTimeout(resolve, 20))
                sent += 1
                if (sent > 12) {
                  streamed()
                  controller.close()
                } else {
                  controller.enqueue(new Uint8Array([sent]))
                }
              },
            }),
          )
        }

        // As Chromium holds a request while the host's connections are busy.
        await slowEnded
        if (init.signal?.aborted === true) throw init.signal.reason
        return new Response(new Uint8Array([9]))
      }) as typeof fetch
      const slow = fetchWithRetry('https://example.org/slow.bin', {}, options(fetcher))
      const queued = fetchWithRetry(
        'https://example.org/queued.bin',
        {},
        options(fetcher),
      )
      const slowBody = slow.then((response) => response.arrayBuffer())

      await vi.runAllTimersAsync()
      await slowBody
      expect(bytes(await (await queued).arrayBuffer())).toEqual([9])
      expect(calls.filter((url) => url.endsWith('/queued.bin'))).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("hears of bytes the page's other realms get from a host", async () => {
    const restore = configureFetchRetry({ shareActivity: true })
    const worker = new BroadcastChannel('cellgeni-fetch-activity')
    const fake = fakeFetch([{ kind: 'hang' }, { kind: 'hang' }, { kind: 'hang' }])
    const pings = setInterval(() => {
      worker.postMessage({ origin: 'https://example.org', at: Date.now() })
    }, 10)

    try {
      const pending = fetchWithRetry(URL_A, {}, options(fake.fetcher)).catch(
        (error: unknown) => error,
      )

      // A worker's reads from the host go on for 200 ms; the request waits.
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(fake.calls).toHaveLength(1)
      clearInterval(pings)
      // Then the host is quiet, and the request times out.
      await expect(pending).resolves.toBeInstanceOf(FetchTimeoutError)
    } finally {
      clearInterval(pings)
      worker.close()
      restore()
    }
  })

  it('does not time out while the caller is not reading', async () => {
    const fake = fakeFetch([{ kind: 'answer', chunks: [[1], [2], [3]] }])
    const response = await fetchWithRetry(URL_A, {}, options(fake.fetcher))
    const reader = response.body!.getReader()
    const read: number[] = []

    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, IDLE_MS * 2))

      const { done, value } = await reader.read()

      if (done) {
        break
      }

      read.push(...value)
    }

    expect(read).toEqual([1, 2, 3])
    expect(fake.calls).toHaveLength(1)
  })

  it("stops at the caller's abort, before the headers, between attempts, or in the body", async () => {
    const hanging = fakeFetch([{ kind: 'hang' }])
    const beforeHeaders = new AbortController()
    const pending = fetchWithRetry(
      URL_A,
      { signal: beforeHeaders.signal },
      options(hanging.fetcher),
    )

    beforeHeaders.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })

    const failing = fakeFetch([{ kind: 'fail' }, { kind: 'answer' }])
    const betweenAttempts = new AbortController()
    const waiting = fetchWithRetry(
      URL_A,
      { signal: betweenAttempts.signal },
      { fetcher: failing.fetcher, idleTimeoutMs: IDLE_MS, retryDelayMs: () => 10_000 },
    )

    await vi.waitFor(() => {
      expect(failing.calls).toHaveLength(1)
    })
    betweenAttempts.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    expect(failing.calls).toHaveLength(1)

    const stalled = fakeFetch([{ kind: 'answer', chunks: [[1]], then: 'hang' }])
    const inBody = new AbortController()
    const response = await fetchWithRetry(
      URL_A,
      { signal: inBody.signal },
      { ...options(stalled.fetcher), idleTimeoutMs: 10_000 },
    )
    const body = response.arrayBuffer()

    inBody.abort()
    await expect(body).rejects.toMatchObject({ name: 'AbortError' })
    expect(stalled.calls).toHaveLength(1)
  })

  it('tells listeners about each retry', async () => {
    const retries: FetchRetry[] = []
    const remove = addFetchRetryListener((retry) => {
      retries.push(retry)
    })
    const fake = fakeFetch([
      { kind: 'hang' },
      { kind: 'answer', status: 502 },
      { kind: 'answer' },
    ])

    try {
      await fetchWithRetry(URL_A, {}, options(fake.fetcher))
    } finally {
      remove()
    }

    expect(retries).toEqual([
      { url: URL_A, attempt: 2, attempts: 3, reason: 'no data for 40 ms', delayMs: 0 },
      { url: URL_A, attempt: 3, attempts: 3, reason: 'HTTP 502', delayMs: 0 },
    ])
  })

  describe('network events, for the loading list', () => {
    it('says a read has stalled once its host has been quiet a while, and when it resumes', async () => {
      vi.useFakeTimers()
      const restore = configureFetchRetry({ stallNoticeMs: 100 })
      const events: FetchNetworkEvent[] = []
      const remove = addFetchNetworkListener((event) => {
        events.push(event)
      })

      try {
        // The second chunk comes 150 ms after the first.
        const fetcher = (async () =>
          new Response(
            new ReadableStream<Uint8Array<ArrayBuffer>>({
              start(controller) {
                controller.enqueue(new Uint8Array([1]))
                setTimeout(() => {
                  controller.enqueue(new Uint8Array([2]))
                  controller.close()
                }, 150)
              },
            }),
          )) as typeof fetch
        const body = fetchWithRetry(URL_A, {}, { fetcher, idleTimeoutMs: 1_000 }).then(
          (response) => response.arrayBuffer(),
        )
        const startedAt = Date.now()

        await vi.advanceTimersByTimeAsync(99)
        expect(events).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(events).toEqual([
          {
            kind: 'stalled',
            read: expect.any(String) as string,
            origin: 'https://example.org',
            since: startedAt,
          },
        ])
        await vi.advanceTimersByTimeAsync(50)
        expect(bytes(await body)).toEqual([1, 2])
        // The same read, by name.
        const [stall] = events
        expect(events.slice(1)).toEqual([
          { kind: 'resumed', read: stall?.kind === 'stalled' ? stall.read : null },
        ])
        expect(hasAskedOrigin('https://example.org')).toBe(true)
      } finally {
        remove()
        restore()
        vi.useRealTimers()
      }
    })

    it('says nothing of a wait shorter than the notice', async () => {
      const events: FetchNetworkEvent[] = []
      const remove = addFetchNetworkListener((event) => {
        events.push(event)
      })
      const fake = fakeFetch([{ kind: 'hang' }, { kind: 'answer', chunks: [[1]] }])

      try {
        await fetchWithRetry(URL_A, {}, options(fake.fetcher))
      } finally {
        remove()
      }

      // The 10 s notice is longer than the 40 ms timeout: only the retry.
      expect(events.map((event) => event.kind)).toEqual(['retry'])
    })

    it('tells them about retries, here and from the H5 worker', async () => {
      const events: FetchNetworkEvent[] = []
      const remove = addFetchNetworkListener((event) => {
        events.push(event)
      })
      const fake = fakeFetch([{ kind: 'answer', status: 503 }, { kind: 'answer' }])
      const h5Retry = {
        url: URL_A,
        attempt: 2,
        attempts: 3,
        reason: 'HTTP 500',
        delayMs: 0,
      }

      try {
        await fetchWithRetry(URL_A, {}, options(fake.fetcher))
        noteFetchRetry(h5Retry)
      } finally {
        remove()
      }

      expect(events).toEqual([
        {
          kind: 'retry',
          retry: { url: URL_A, attempt: 2, attempts: 3, reason: 'HTTP 503', delayMs: 0 },
          at: expect.any(Number) as number,
        },
        { kind: 'retry', retry: h5Retry, at: expect.any(Number) as number },
      ])
    })

    it("hears the page's other realms, and ignores what is not an event", async () => {
      const restore = configureFetchRetry({ shareActivity: true })
      const worker = new BroadcastChannel('cellgeni-fetch-activity')
      const events: FetchNetworkEvent[] = []
      const remove = addFetchNetworkListener((event) => {
        events.push(event)
      })
      const stalled = {
        kind: 'stalled',
        read: 'worker:1',
        origin: 'https://example.org',
        since: 5,
      }

      try {
        worker.postMessage({ network: { kind: 'stalled', read: 'worker:2' } })
        worker.postMessage({ network: { kind: 'shrug' } })
        worker.postMessage({ network: stalled })
        worker.postMessage({ network: { kind: 'resumed', read: 'worker:1' } })
        await vi.waitFor(() => {
          expect(events).toEqual([stalled, { kind: 'resumed', read: 'worker:1' }])
        })
      } finally {
        remove()
        worker.close()
        restore()
      }
    })
  })
})
