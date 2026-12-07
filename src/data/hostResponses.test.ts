import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  boundedRangeBody,
  checkRangeReply,
  clearHostResponses,
  fetchHead,
  isExpectedFile,
  isKnownFile,
  likelyMissingFileError,
  LikelyMissingFileError,
  noteExpectedFile,
  noteKnownFile,
  noteReadableResponse,
  RangeReplyError,
  rangeReplyHeadError,
  readRangeReply,
} from './hostResponses'

const URL_ON_HOST = 'https://ftp.example.test/run-1/morphology_focus/ch0000.ome.tif'

afterEach(() => {
  clearHostResponses()
})

describe('failed requests on hosts that hide error responses', () => {
  it('reports a failed fetch as a likely missing file once the host has answered', () => {
    noteReadableResponse('https://ftp.example.test/run-1/experiment.xenium', 200)
    const cause = new TypeError('Failed to fetch')

    expect(likelyMissingFileError('ch0000.ome.tif', URL_ON_HOST, cause)).toMatchObject({
      name: 'LikelyMissingFileError',
      message: expect.stringContaining(
        `ch0000.ome.tif could not be read. The request for ${URL_ON_HOST} failed without a readable response, although other files on ftp.example.test were readable, so the file is most likely missing.`,
      ),
      cause,
    })
  })

  it('keeps the original error for hosts that never answered', () => {
    expect(
      likelyMissingFileError(
        'ch0000.ome.tif',
        URL_ON_HOST,
        new TypeError('Failed to fetch'),
      ),
    ).toBeUndefined()
  })

  it('keeps the original error for hosts that send CORS headers with errors', () => {
    noteReadableResponse('https://ftp.example.test/run-1/experiment.xenium', 200)
    noteReadableResponse('https://ftp.example.test/run-1/explorer.json', 404)

    expect(
      likelyMissingFileError(
        'ch0000.ome.tif',
        URL_ON_HOST,
        new TypeError('Failed to fetch'),
      ),
    ).toBeUndefined()
  })

  it('keeps the original error for a file that answered before, or that a listing names', () => {
    const cause = new TypeError('Failed to fetch')
    const listed = 'https://ftp.example.test/run-1/cells.parquet'

    noteReadableResponse(URL_ON_HOST, 206)
    noteKnownFile(listed)

    expect(isKnownFile(URL_ON_HOST)).toBe(true)
    expect(isKnownFile(`${URL_ON_HOST}#c=1`)).toBe(true)
    expect(likelyMissingFileError('Image', URL_ON_HOST, cause)).toBeUndefined()
    expect(likelyMissingFileError('Cells', listed, cause)).toBeUndefined()
  })

  it('still reports a file the user named as likely missing, since a name can be wrong', () => {
    const named = 'https://ftp.example.test/run-1/masks.npy'

    noteReadableResponse(URL_ON_HOST, 200)
    noteExpectedFile(named)

    expect(isExpectedFile(named)).toBe(true)
    expect(isKnownFile(named)).toBe(false)
    expect(
      likelyMissingFileError('Segmentation', named, new TypeError('Failed to fetch')),
    ).toBeInstanceOf(LikelyMissingFileError)
  })

  it('does not take an error status as a file that is there', () => {
    noteReadableResponse(URL_ON_HOST, 404)

    expect(isKnownFile(URL_ON_HOST)).toBe(false)
  })

  it('keeps errors that are not failed fetches', () => {
    noteReadableResponse('https://ftp.example.test/run-1/experiment.xenium', 200)

    expect(
      likelyMissingFileError('ch0000.ome.tif', URL_ON_HOST, new Error('decode failed')),
    ).toBeUndefined()
  })
})

describe('HEAD requests on hosts whose CORS rules allow GET only', () => {
  const FILE_URL = 'https://bucket.example.test/store.zarr/X/data/0'

  function getOnlyHost(file: Response | (() => Response)) {
    const requests: string[] = []
    const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      requests.push(`${method} ${new Headers(init?.headers).get('Range') ?? ''}`.trim())

      if (method === 'HEAD') {
        throw new TypeError('Failed to fetch')
      }

      return typeof file === 'function' ? file() : file
    }) as typeof fetch
    return { fetcher, requests }
  }

  it('reads the size from a one-byte Range GET when HEAD fails', async () => {
    const { fetcher, requests } = getOnlyHost(
      () =>
        new Response(new Uint8Array([1]), {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-0/53246462', 'Content-Length': '1' },
        }),
    )

    const response = await fetchHead(fetcher, FILE_URL)

    expect(response.status).toBe(200)
    expect(response.ok).toBe(true)
    expect(response.headers.get('Content-Length')).toBe('53246462')
    expect(response.body).toBeNull()
    // HEAD is sent a second time before the origin is taken to refuse it.
    expect(requests).toEqual(['HEAD', 'GET bytes=0-0', 'HEAD'])

    // The origin answered GET, so it is not sent HEAD again.
    await fetchHead(fetcher, 'https://bucket.example.test/store.zarr/obs/.zattrs')
    expect(requests).toEqual(['HEAD', 'GET bytes=0-0', 'HEAD', 'GET bytes=0-0'])
  })

  it('keeps HEAD for an origin whose HEAD failed once, as a refused connection does', async () => {
    const requests: string[] = []
    let refused = false
    const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      requests.push(method)

      if (method === 'HEAD' && !refused) {
        refused = true
        throw new TypeError('Failed to fetch')
      }

      // The BioImage Archive hides Content-Range from the page.
      return method === 'HEAD'
        ? new Response(null, { headers: { 'Content-Length': '21778432' } })
        : new Response(new Uint8Array([1]), { status: 206 })
    }) as typeof fetch

    const response = await fetchHead(fetcher, FILE_URL)

    expect(response.headers.get('Content-Length')).toBe('21778432')
    expect(requests).toEqual(['HEAD', 'GET', 'HEAD'])

    await fetchHead(fetcher, 'https://bucket.example.test/other.nd2')
    expect(requests).toEqual(['HEAD', 'GET', 'HEAD', 'HEAD'])
  })

  it('tries HEAD again next time when the GET cannot tell the size', async () => {
    const { fetcher, requests } = getOnlyHost(
      () => new Response(new Uint8Array([1]), { status: 206 }),
    )

    const response = await fetchHead(fetcher, FILE_URL)

    expect(response.status).toBe(200)
    expect(response.headers.has('Content-Length')).toBe(false)
    await fetchHead(fetcher, FILE_URL)
    expect(requests).toEqual([
      'HEAD',
      'GET bytes=0-0',
      'HEAD',
      'HEAD',
      'GET bytes=0-0',
      'HEAD',
    ])
  })

  it('passes on the status of a missing file', async () => {
    const { fetcher } = getOnlyHost(() => new Response(null, { status: 404 }))

    const response = await fetchHead(fetcher, FILE_URL)

    expect(response.status).toBe(404)
    expect(response.ok).toBe(false)
  })

  it('keeps the size of a whole-file answer from a host that ignores Range', async () => {
    const { fetcher } = getOnlyHost(
      () => new Response('{"zarr_format":2}', { headers: { 'Content-Length': '17' } }),
    )

    const response = await fetchHead(fetcher, FILE_URL)

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Length')).toBe('17')
  })

  it('throws the HEAD failure when the GET fails too', async () => {
    const cause = new TypeError('Failed to fetch')
    const fetcher = vi.fn(async () => {
      throw cause
    }) as unknown as typeof fetch

    await expect(fetchHead(fetcher, FILE_URL)).rejects.toBe(cause)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not fall back on an origin that has answered HEAD', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (String(_input).endsWith('/missing')) {
        throw new TypeError('Failed to fetch')
      }

      return new Response(null, { status: init?.method === 'HEAD' ? 200 : 206 })
    }) as unknown as typeof fetch

    await fetchHead(fetcher, 'https://bucket.example.test/present')
    await expect(
      fetchHead(fetcher, 'https://bucket.example.test/missing'),
    ).rejects.toThrow('Failed to fetch')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not fall back when a HEAD sent alongside succeeds first', async () => {
    let failMissing: (error: Error) => void = () => undefined
    const fetcher = vi.fn((input: RequestInfo | URL) =>
      String(input).endsWith('/missing')
        ? new Promise<Response>((_resolve, reject) => {
            failMissing = reject
          })
        : Promise.resolve(new Response(null, { status: 200 })),
    ) as unknown as typeof fetch

    const missing = fetchHead(fetcher, 'https://bucket.example.test/missing')
    await fetchHead(fetcher, 'https://bucket.example.test/present')
    failMissing(new TypeError('Failed to fetch'))

    await expect(missing).rejects.toThrow('Failed to fetch')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

describe('replies to range requests', () => {
  const URL_OF_FILE = 'https://example.test/run/file.bin'
  // Bytes 100 to 109 of a 1,000-byte file.
  const ask = { url: URL_OF_FILE, start: 100, end: 110 }

  // A body of `total` bytes in chunks of `chunk`, which counts what was pulled
  // and whether it was cancelled.
  function countedBody(total: number, chunk = 4) {
    const state = { pulled: 0, cancelled: false }
    const stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        pull(controller) {
          if (state.pulled >= total) {
            controller.close()
            return
          }

          const size = Math.min(chunk, total - state.pulled)
          controller.enqueue(new Uint8Array(size).fill(7))
          state.pulled += size
        },
        cancel() {
          state.cancelled = true
        },
      },
      { highWaterMark: 0 },
    )

    return { stream, state }
  }

  const partial = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Response(body, { status: 206, headers })

  it('reads the bytes of a 206 that names the range asked for', async () => {
    const response = partial(new Uint8Array(10).fill(3), {
      'Content-Range': 'bytes 100-109/1000',
      'Content-Length': '10',
    })

    const bytes = await readRangeReply(response, { ...ask, fileByteLength: 1_000 })

    expect(Array.from(bytes)).toEqual(new Array<number>(10).fill(3))
  })

  it('accepts a reply whose headers the host hides, on its length', async () => {
    // Content-Range is often not exposed across origins, and Content-Length is
    // not sent for a chunked reply: the body's length is what is checked.
    const bytes = await readRangeReply(partial(new Uint8Array(10)), ask)

    expect(bytes.byteLength).toBe(10)
    // A wrong offset cannot be seen without Content-Range: a body of the right
    // length from other bytes is taken for the range.
  })

  it('refuses a Content-Range that names other bytes, of the right length', async () => {
    const body = countedBody(10)

    await expect(
      readRangeReply(partial(body.stream, { 'Content-Range': 'bytes 0-9/1000' }), ask),
    ).rejects.toThrow(
      `failed http request ${URL_OF_FILE}, Content-Range bytes 0-9/1000 does not match bytes 100-109`,
    )
    expect(body.state.cancelled).toBe(true)
    expect(body.state.pulled).toBe(0)
  })

  it('refuses a Content-Range that is malformed or ends elsewhere', async () => {
    for (const range of ['bytes 100-120/1000', 'bytes 100-105/1000', 'pieces 100-109']) {
      await expect(
        readRangeReply(partial(new Uint8Array(10), { 'Content-Range': range }), ask),
      ).rejects.toThrow(RangeReplyError)
    }
  })

  it("refuses a Content-Range for a file of another size than the reader's", async () => {
    await expect(
      readRangeReply(
        partial(new Uint8Array(10), { 'Content-Range': 'bytes 100-109/2000' }),
        { ...ask, fileByteLength: 1_000 },
      ),
    ).rejects.toThrow('is for a file of 2000 bytes, not 1000')
  })

  it('refuses a Content-Length other than the length asked for before reading', async () => {
    const body = countedBody(10)

    await expect(
      readRangeReply(partial(body.stream, { 'Content-Length': '1000' }), ask),
    ).rejects.toThrow('1000 bytes returned for bytes 100-109 (10 expected)')
    expect(body.state.cancelled).toBe(true)
    expect(body.state.pulled).toBe(0)
  })

  it('refuses a body that ends short, naming the URL and range', async () => {
    await expect(readRangeReply(partial(new Uint8Array(6)), ask)).rejects.toThrow(
      `failed http request ${URL_OF_FILE}, 6 bytes returned for bytes 100-109 (10 expected)`,
    )
  })

  it('stops reading a body that runs past the range', async () => {
    const body = countedBody(1_000_000, 4)

    await expect(readRangeReply(partial(body.stream), ask)).rejects.toThrow(
      'more than 10 bytes returned for bytes 100-109',
    )
    expect(body.state.cancelled).toBe(true)
    expect(body.state.pulled).toBe(12)
  })

  it('refuses a 200 to a range request, and cancels the whole file it sends', async () => {
    const body = countedBody(100_000_000, 1_000_000)

    await expect(
      readRangeReply(new Response(body.stream, { status: 200 }), ask),
    ).rejects.toThrow(
      `failed http request ${URL_OF_FILE}, the host ignored the range request (HTTP 200 for bytes 100-109)`,
    )
    expect(body.state.cancelled).toBe(true)
    expect(body.state.pulled).toBe(0)
  })

  describe('a whole file sent for a range from its start', () => {
    const whole = (length: number, headers: Record<string, string> = {}) =>
      new Response(new Uint8Array(length).fill(5), {
        status: 200,
        headers: { 'Content-Length': String(length), ...headers },
      })
    const fromStart = { url: URL_OF_FILE, start: 0, end: 1_000 }

    it('is the range when its Content-Length is no more than the range asked for', async () => {
      const bytes = await readRangeReply(whole(1_000), fromStart)

      expect(bytes.byteLength).toBe(1_000)
      expect(bytes[999]).toBe(5)
      // A file shorter than the range, as a host that clamps at the end sends.
      await expect(readRangeReply(whole(400), fromStart)).resolves.toHaveProperty(
        'byteLength',
        400,
      )
      await expect(
        readRangeReply(whole(1_000), { ...fromStart, fileByteLength: 1_000 }),
      ).resolves.toHaveProperty('byteLength', 1_000)
    })

    it('is refused when it is larger than the range, whose body is cancelled unread', async () => {
      const body = countedBody(100_000_000, 1_000_000)

      await expect(
        readRangeReply(
          new Response(body.stream, {
            status: 200,
            headers: { 'Content-Length': '5000' },
          }),
          fromStart,
        ),
      ).rejects.toThrow('the host ignored the range request (HTTP 200 for bytes 0-999)')
      expect(body.state).toEqual({ pulled: 0, cancelled: true })
    })

    it('is refused without a readable Content-Length, or with an encoded body', async () => {
      for (const reply of [
        new Response(new Uint8Array(10), { status: 200 }),
        whole(10, { 'Content-Length': 'abc' }),
        whole(10, { 'Content-Encoding': 'gzip' }),
      ]) {
        await expect(readRangeReply(reply, fromStart)).rejects.toThrow(
          'the host ignored the range request',
        )
      }
    })

    it('is refused for a range that does not start at the beginning of the file', async () => {
      await expect(
        readRangeReply(whole(10), { url: URL_OF_FILE, start: 5, end: 1_000 }),
      ).rejects.toThrow('the host ignored the range request (HTTP 200 for bytes 5-999)')
    })

    it('is refused when the file is not the size the reader knows', async () => {
      await expect(
        readRangeReply(whole(500), { ...fromStart, fileByteLength: 1_000 }),
      ).rejects.toThrow(
        'whole file of 500 bytes for bytes 0-999, not the 1000 of the file',
      )
    })

    it('is taken by a reader that reads the body itself on the same terms', () => {
      const headError = (response: Response, start: number, end: number | undefined) =>
        rangeReplyHeadError(URL_OF_FILE, response, { start, end })

      expect(headError(whole(1_000), 0, 999)).toBeUndefined()
      expect(headError(whole(5_000), 0, 999)).toBeInstanceOf(RangeReplyError)
      expect(headError(new Response(null, { status: 200 }), 0, 999)).toBeInstanceOf(
        RangeReplyError,
      )
      expect(headError(whole(1_000), 0, undefined)).toBeInstanceOf(RangeReplyError)
      expect(headError(whole(10), 5, 999)).toBeInstanceOf(RangeReplyError)
    })
  })

  it('names the status of any other reply, a 416 among them', async () => {
    for (const [status, statusText] of [
      [416, 'Range Not Satisfiable'],
      [503, 'Service Unavailable'],
      [404, 'Not Found'],
    ] as const) {
      const body = countedBody(10)

      await expect(
        readRangeReply(new Response(body.stream, { status, statusText }), ask),
      ).rejects.toThrow(
        `failed http request ${URL_OF_FILE}, status: ${status} for bytes 100-109: ${statusText}`,
      )
      expect(body.state.cancelled).toBe(true)
    }
  })

  it('takes a range past the end of a file of known size as the bytes up to it', async () => {
    const reply = () =>
      partial(new Uint8Array(4), {
        'Content-Range': 'bytes 996-999/1000',
        'Content-Length': '4',
      })
    const past = { url: URL_OF_FILE, start: 996, end: 1_100 }

    await expect(
      readRangeReply(reply(), { ...past, fileByteLength: 1_000 }),
    ).resolves.toHaveProperty('byteLength', 4)
    // With the Content-Range total visible, no size is needed.
    await expect(readRangeReply(reply(), past)).resolves.toHaveProperty('byteLength', 4)
    // Without either, a short reply is a cut-short one.
    await expect(readRangeReply(partial(new Uint8Array(4)), past)).rejects.toThrow(
      '4 bytes returned',
    )
  })

  it('accepts a short reply for a range that may end early', async () => {
    const past = { url: URL_OF_FILE, start: 0, end: 4_096, mayEndEarly: true }

    await expect(
      readRangeReply(partial(new Uint8Array(900), { 'Content-Length': '900' }), past),
    ).resolves.toHaveProperty('byteLength', 900)
    await expect(
      readRangeReply(partial(new Uint8Array(900)), past),
    ).resolves.toHaveProperty('byteLength', 900)
    // Still not longer than asked for.
    await expect(readRangeReply(partial(new Uint8Array(5_000)), past)).rejects.toThrow(
      'more than 4096 bytes',
    )
    // When Content-Range gives the size, the reply must reach the end.
    await expect(
      readRangeReply(
        partial(new Uint8Array(900), { 'Content-Range': 'bytes 0-899/1000' }),
        past,
      ),
    ).rejects.toThrow('Content-Range bytes 0-899/1000 does not match')
  })

  it('checks the headers of a body it leaves to a streaming reader', async () => {
    const body = countedBody(6)
    const reply = await checkRangeReply(partial(body.stream), ask)

    expect(reply).toMatchObject({ maximum: 10, exact: true })
    await expect(new Response(boundedRangeBody(reply)).arrayBuffer()).rejects.toThrow()
  })

  it('fails a streamed body that runs past the range or stops short of it', async () => {
    const short = await checkRangeReply(partial(countedBody(6).stream), ask)
    const long = await checkRangeReply(partial(countedBody(40).stream), ask)
    const exact = await checkRangeReply(partial(countedBody(10, 3).stream), ask)

    const read = async (stream: ReadableStream<Uint8Array<ArrayBuffer>>) => {
      const reader = stream.getReader()
      let total = 0

      for (;;) {
        const { done, value } = await reader.read()

        if (done) {
          return total
        }

        total += value.byteLength
      }
    }

    await expect(read(boundedRangeBody(short))).rejects.toThrow(
      '6 bytes returned for bytes 100-109 (10 expected)',
    )
    await expect(read(boundedRangeBody(long))).rejects.toThrow(
      'more than 10 bytes returned',
    )
    await expect(read(boundedRangeBody(exact))).resolves.toBe(10)
  })
})
