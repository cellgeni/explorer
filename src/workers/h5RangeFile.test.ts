import { describe, expect, it, vi } from 'vitest'
import { addFetchNetworkListener, type FetchNetworkEvent } from '../data/fetchRetry'
import {
  featureBarcodeMatrixH5Reader,
  type H5FileLike,
} from '../data/featureBarcodeMatrixH5'
import { createH5Bytes, writeLargeFeatureBarcodeMatrix } from '../test/h5Fixtures'
import { zipArchive } from '../test/zipFixtures'
import { readZipDirectory } from '../data/zipArchive'
import { clearZipFolders, registerZipFolder } from '../data/zipFolder'
import {
  contentRangeSize,
  createFileReaderSyncRead,
  createRemoteRangeRead,
  createXhrRangeRead,
  mountRangeFile,
  type RangeFileSystem,
} from './h5RangeFile'
import { RangeBlockCache } from './rangeBlockCache'

const KiB = 1024
let nextMountNumber = 1

async function loadH5wasm() {
  const h5wasm = (await import('h5wasm')).default
  const { FS } = await h5wasm.ready
  return { h5wasm, fs: FS as unknown as RangeFileSystem }
}

async function createMatrixFile() {
  let matrix: ReturnType<typeof writeLargeFeatureBarcodeMatrix> | null = null
  const bytes = await createH5Bytes((file) => {
    matrix = writeLargeFeatureBarcodeMatrix(file)
  })

  return {
    bytes,
    matrix: matrix as unknown as ReturnType<typeof writeLargeFeatureBarcodeMatrix>,
  }
}

// Mounts `bytes` as a range file whose requests can be made to fail.
async function mountBytes(bytes: Uint8Array) {
  const { h5wasm, fs } = await loadH5wasm()
  let failFrom = Number.POSITIVE_INFINITY
  const cache = new RangeBlockCache(
    bytes.byteLength,
    (start, end) => {
      if (end > failFrom) {
        throw new Error(`HTTP 503 for bytes ${start}-${end - 1}`)
      }

      return bytes.slice(start, end)
    },
    { blockSize: 4 * KiB, firstFetchBytes: 16 * KiB, maxFetchBytes: 256 * KiB },
  )
  const name = `vitest-range-${nextMountNumber}.h5`
  nextMountNumber += 1
  const range = mountRangeFile(fs, name, cache)

  return {
    h5wasm,
    fs,
    cache,
    range,
    failFrom(position: number) {
      failFrom = position
    },
  }
}

describe('mountRangeFile', () => {
  it('lets h5wasm read a matrix while fetching a fraction of the file', async () => {
    const { bytes, matrix } = await createMatrixFile()
    const { h5wasm, fs, cache, range } = await mountBytes(bytes)
    const file = new h5wasm.File(range.path, 'r')

    try {
      const read = featureBarcodeMatrixH5Reader(file as unknown as H5FileLike)
      const ids = [matrix.barcodes[123] ?? '', matrix.barcodes[30_001] ?? '']
      const result = read(ids)

      expect(result.cells.get(ids[0] ?? '')).toEqual(matrix.cell(123))
      expect(result.cells.get(ids[1] ?? '')).toEqual(matrix.cell(30_001))
      expect(range.takeError()).toBeNull()
      // The 2 MiB of padding is never read.
      expect(bytes.byteLength).toBeGreaterThan(2 * 1024 * KiB)
      expect(cache.stats().fetchedBytes).toBeLessThan(bytes.byteLength / 2)
    } finally {
      file.close()
      fs.unlink(range.path)
    }
  })

  it('records a failed read that h5wasm would hide, and keeps working after it', async () => {
    const { bytes, matrix } = await createMatrixFile()
    const { h5wasm, fs, range, failFrom } = await mountBytes(bytes)
    const file = new h5wasm.File(range.path, 'r')

    try {
      const indptr = file.get('/matrix/indptr') as { readonly value: unknown }
      failFrom(0)

      // h5wasm returns or throws something; either way the cause is recorded.
      try {
        void (file.get('/matrix/data') as { readonly value: unknown }).value
      } catch {
        // Checked below.
      }

      expect(range.takeError()?.message).toMatch(/^HTTP 503 for bytes \d+-\d+$/)
      expect(range.takeError()).toBeNull()

      failFrom(Number.POSITIVE_INFINITY)
      const read = featureBarcodeMatrixH5Reader(file as unknown as H5FileLike)
      const id = matrix.barcodes[7] ?? ''
      expect(read([id]).cells.get(id)).toEqual(matrix.cell(7))
      expect(indptr.value).toBeInstanceOf(BigInt64Array)
      expect(range.takeError()).toBeNull()
    } finally {
      file.close()
      fs.unlink(range.path)
    }
  })

  it('reports the size of the remote file to HDF5', async () => {
    const { bytes } = await createMatrixFile()
    const { fs, range } = await mountBytes(bytes)
    const stat = (fs as unknown as { stat(path: string): { size: number } }).stat(
      range.path,
    )

    expect(stat.size).toBe(bytes.byteLength)
    fs.unlink(range.path)
  })
})

interface FakeReply {
  readonly status?: number
  readonly body?: ArrayBuffer | null
  readonly error?: Error
  // The reply's Content-Range, which CORS hides on some hosts.
  readonly contentRange?: string
}

// A synchronous XMLHttpRequest stand-in that answers from a list of replies.
function fakeRequests(replies: FakeReply[]) {
  const sent: { method: string; async: boolean; headers: Record<string, string> }[] = []
  const createRequest = () => {
    const reply = replies.shift() ?? { error: new Error('No reply left.') }
    const headers: Record<string, string> = {}
    let method = ''
    let async = true

    const request = {
      responseType: '',
      timeout: 0,
      status: 0,
      response: null as ArrayBuffer | null,
      open(nextMethod: string, _url: string, nextAsync: boolean) {
        method = nextMethod
        async = nextAsync
      },
      setRequestHeader(name: string, value: string) {
        headers[name] = value
      },
      getResponseHeader(name: string) {
        return name.toLowerCase() === 'content-range'
          ? (reply.contentRange ?? null)
          : null
      },
      send() {
        sent.push({ method, async, headers })

        if (reply.error !== undefined) {
          throw reply.error
        }

        request.status = reply.status ?? 206
        request.response = reply.body ?? null
      },
    }

    return request as unknown as XMLHttpRequest
  }

  return { sent, createRequest }
}

describe('createXhrRangeRead', () => {
  it('reads a range with one synchronous request', () => {
    const { sent, createRequest } = fakeRequests([
      { status: 206, body: new Uint8Array([1, 2, 3]).buffer },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    expect(read(10, 13)).toEqual(new Uint8Array([1, 2, 3]))
    expect(sent).toEqual([
      { method: 'GET', async: false, headers: { Range: 'bytes=10-12' } },
    ])
  })

  it('refuses a whole-file reply, an HTTP error and a short body', () => {
    const { createRequest } = fakeRequests([
      { status: 200, body: new ArrayBuffer(100) },
      { status: 403, body: null },
      { status: 206, body: new ArrayBuffer(2) },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    expect(() => read(0, 3)).toThrow(
      'm.h5 ignored a range request (HTTP 200 for bytes 0-2).',
    )
    expect(() => read(0, 3)).toThrow('m.h5 returned HTTP 403 for bytes 0-2.')
    expect(() => read(0, 3)).toThrow('m.h5 returned 2 bytes for bytes 0-2 (3 expected).')
  })

  it('reads a range whose Content-Range names it, and one whose Content-Range is hidden', () => {
    const { createRequest } = fakeRequests([
      { status: 206, body: new ArrayBuffer(3), contentRange: 'bytes 10-12/5000' },
      { status: 206, body: new ArrayBuffer(3), contentRange: 'bytes 10-12/*' },
      { status: 206, body: new ArrayBuffer(3) },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    expect(read(10, 13)).toHaveLength(3)
    expect(read(10, 13)).toHaveLength(3)
    // Hidden, a body from another offset cannot be seen; the length is checked.
    expect(read(10, 13)).toHaveLength(3)
  })

  it('refuses a range whose Content-Range names other bytes, of the right length', () => {
    const { createRequest } = fakeRequests([
      { status: 206, body: new ArrayBuffer(3), contentRange: 'bytes 0-2/5000' },
      { status: 206, body: new ArrayBuffer(3), contentRange: 'bytes 10-20/5000' },
      { status: 206, body: new ArrayBuffer(3), contentRange: 'pieces 10-12' },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    expect(() => read(10, 13)).toThrow(
      'm.h5 returned Content-Range bytes 0-2/5000 for bytes 10-12.',
    )
    expect(() => read(10, 13)).toThrow('Content-Range bytes 10-20/5000')
    expect(() => read(10, 13)).toThrow('Content-Range pieces 10-12')
  })

  it('does not try a mismatched range again, which would not change the answer', () => {
    const { sent, createRequest } = fakeRequests([
      { status: 206, body: new ArrayBuffer(3), contentRange: 'bytes 0-2/5000' },
      { status: 206, body: new ArrayBuffer(3), contentRange: 'bytes 10-12/5000' },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    expect(() => read(10, 13)).toThrow('Content-Range')
    expect(sent).toHaveLength(1)
  })

  it('retries a dropped connection and gives up after the last attempt', () => {
    const dropped = new Error('NetworkError')
    const { sent, createRequest } = fakeRequests([
      { error: dropped },
      { status: 0 },
      { status: 206, body: new ArrayBuffer(3) },
      { error: dropped },
      { error: dropped },
      { error: dropped },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    expect(read(0, 3)).toHaveLength(3)
    expect(sent).toHaveLength(3)
    expect(() => read(0, 3)).toThrow(
      'm.h5 bytes 0-2 failed after 3 attempts: NetworkError',
    )
  })

  it('says so to the loading list before each attempt that follows', () => {
    const events: FetchNetworkEvent[] = []
    const remove = addFetchNetworkListener((event) => {
      events.push(event)
    })
    const { createRequest } = fakeRequests([
      { error: new Error('NetworkError') },
      { status: 0 },
      { status: 503 },
    ])
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest,
    })

    try {
      expect(() => read(0, 3)).toThrow('m.h5 returned HTTP 503 for bytes 0-2.')
    } finally {
      remove()
    }

    // None after the last attempt.
    expect(
      events.map((event) =>
        event.kind === 'retry' ? [event.retry.attempt, event.retry.reason] : null,
      ),
    ).toEqual([
      [2, 'NetworkError'],
      [3, 'no HTTP status'],
    ])
  })

  it('tries 408, 429 and 5xx again, and times an attempt by its size', () => {
    const { createRequest } = fakeRequests([
      { status: 503 },
      { status: 429 },
      { status: 206, body: new ArrayBuffer(3) },
      { status: 500 },
      { status: 502 },
      { status: 504 },
    ])
    const timeouts: number[] = []
    const read = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest: () => {
        const request = createRequest()

        Object.defineProperty(request, 'send', {
          value: ((send) => () => {
            timeouts.push(request.timeout)
            send()
          })(request.send.bind(request)),
        })
        return request
      },
    })

    expect(read(0, 3)).toHaveLength(3)
    // The last answer's error goes to the caller.
    expect(() => read(0, 3)).toThrow('m.h5 returned HTTP 504 for bytes 0-2.')
    // 30 s with no bytes, plus 1 ms per 256 bytes.
    expect(timeouts[0]).toBe(30_001)

    const large = fakeRequests([{ status: 206, body: new ArrayBuffer(16 * 1024 * 1024) }])
    let largeTimeout = 0
    const readLarge = createXhrRangeRead('https://example.test/m.h5', 'm.h5', {
      createRequest: () => {
        const request = large.createRequest()

        Object.defineProperty(request, 'send', {
          value: ((send) => () => {
            largeTimeout = request.timeout
            send()
          })(request.send.bind(request)),
        })
        return request
      },
    })

    readLarge(0, 16 * 1024 * 1024)
    expect(largeTimeout).toBe(30_000 + 65_536)
  })
})

describe('createFileReaderSyncRead', () => {
  const content = Uint8Array.from({ length: 100 }, (_, index) => index)
  // What each slice of the file holds, which a worker's FileReaderSync reads
  // from the disk and jsdom, which has none, cannot.
  const slices = new WeakMap<Blob, Uint8Array>()
  const sliced: Blob[] = []

  class FakeFileReaderSync {
    readAsArrayBuffer(blob: Blob): ArrayBuffer {
      const bytes = slices.get(blob)
      if (bytes === undefined) throw new Error('A slice that was never cut.')
      return bytes.buffer as ArrayBuffer
    }
  }

  function pickedFile(): File {
    const file = new File([content], 'matrix.h5')
    file.slice = (start = 0, end = content.length) => {
      const slice = new Blob()
      slices.set(slice, content.slice(start, end))
      sliced.push(slice)
      return slice
    }
    return file
  }

  it('reads just the slice asked for, and refuses a short read', () => {
    vi.stubGlobal('FileReaderSync', FakeFileReaderSync)

    try {
      const read = createFileReaderSyncRead(pickedFile())

      expect(read(10, 14)).toEqual(Uint8Array.of(10, 11, 12, 13))
      expect(sliced).toHaveLength(1)
      // Past the end of a file that has shrunk since it was picked.
      expect(() => read(98, 104)).toThrow(
        'matrix.h5 returned 2 bytes for bytes 98-103 (6 expected); it may have changed since it was picked.',
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('contentRangeSize', () => {
  it('reads the total size, or null when there is none', () => {
    expect(contentRangeSize('bytes 0-1023/433324628')).toBe(433_324_628)
    expect(contentRangeSize('bytes 0-1023/*')).toBeNull()
    expect(contentRangeSize(null)).toBeNull()
    expect(contentRangeSize('nonsense')).toBeNull()
  })
})

describe('createRemoteRangeRead of a zip folder file (plan 1)', () => {
  it('reads the file from its zip, at the place its local header gives', async () => {
    const zipUrl = 'https://example.test/runs/run_outs.zip'
    const matrix = Uint8Array.from({ length: 3000 }, (_, index) => (index * 7) % 256)
    const zip = new Uint8Array(
      zipArchive([
        { name: 'outs/experiment.xenium', data: Uint8Array.of(1, 2, 3) },
        { name: 'outs/cell_feature_matrix.h5', data: matrix },
      ]),
    )
    const directory = await readZipDirectory(zipUrl, {
      fetcher: async (_input, init) => {
        const range = /bytes=(\d+)-(\d+)/.exec(
          new Headers(init?.headers).get('Range') ?? '',
        )
        return range === null
          ? new Response(zip, { headers: { 'Content-Length': String(zip.length) } })
          : new Response(zip.slice(Number(range[1]), Number(range[2]) + 1), {
              status: 206,
              headers: { 'Content-Range': `bytes ${range[1]}-${range[2]}/${zip.length}` },
            })
      },
    })
    registerZipFolder({ url: zipUrl, root: 'outs/', directory })
    const sent: { url: string; range: string }[] = []
    // A synchronous request answered from the zip's bytes.
    const createRequest = () => {
      let url = ''
      let range = ''
      const request = {
        responseType: '',
        timeout: 0,
        status: 0,
        response: null as ArrayBuffer | null,
        open(_method: string, nextUrl: string) {
          url = nextUrl
        },
        setRequestHeader(_name: string, value: string) {
          range = value
        },
        getResponseHeader: () => null,
        send() {
          sent.push({ url, range })
          const [, start = '0', end = '0'] = /bytes=(\d+)-(\d+)/.exec(range) ?? []
          request.status = 206
          request.response = zip.slice(Number(start), Number(end) + 1).buffer
        },
      }
      return request as unknown as XMLHttpRequest
    }

    try {
      const read = createRemoteRangeRead(`${zipUrl}/cell_feature_matrix.h5`, 'matrix', {
        createRequest,
      })

      expect(read(100, 200)).toEqual(matrix.subarray(100, 200))
      // Past the file's end, its last bytes.
      expect(read(2990, 4000)).toEqual(matrix.subarray(2990))
      expect(sent.map((request) => request.url)).toEqual([zipUrl, zipUrl, zipUrl])
      expect(sent).toHaveLength(3)
    } finally {
      clearZipFolders()
    }
  })
})
