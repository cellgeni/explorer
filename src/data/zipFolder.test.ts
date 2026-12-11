import { afterEach, describe, expect, it, vi } from 'vitest'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { datasetFetch } from './datasetFetch'
import { grantS3Access, resetS3Access } from './s3Access'
import { readZipDirectory, type ZipDirectory } from './zipArchive'
import {
  acceptZipFolders,
  clearZipFolders,
  connectZipFolders,
  installZipFolderFetch,
  registerZipFolder,
  withZipFolders,
  ZipFolderError,
  zipFolderFor,
  zipFolderRoot,
  zipFolderStoredFile,
  zipFolderStoredRange,
} from './zipFolder'

const ZIP = 'https://example.test/runs/run_outs.zip'
const image = Uint8Array.from({ length: 1000 }, (_, index) => (index * 31) % 251)
const notes = new TextEncoder().encode('notes '.repeat(200))
const experiment = new TextEncoder().encode('{"pixel_size": 0.2125}')

function archive(zip64: boolean): Uint8Array {
  return zipArchive(
    [
      { name: '__MACOSX/outs/._experiment.spatial', data: Uint8Array.of(1) },
      { name: 'outs/', data: new Uint8Array(0) },
      { name: 'outs/experiment.spatial', data: experiment },
      { name: 'outs/morphology 2d/image.tif', data: image },
      { name: 'outs/notes.txt', data: notes, deflate: true },
      { name: 'outs/empty.bin', data: new Uint8Array(0) },
    ],
    { zip64 },
  )
}

// The zip's host, which also sends an ETag.
function zipHost(zip64 = false) {
  const requests: ByteRangeRequest[] = []
  const files = byteRangeFetcher(new Map([[ZIP, archive(zip64)]]), requests)
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await files(input, init)
    const headers = new Headers(response.headers)
    headers.set('ETag', '"zip-etag"')
    return new Response(response.body, { status: response.status, headers })
  })

  return { requests, fetcher: fetcher as typeof fetch & typeof fetcher }
}

async function openFolder(zip64 = false) {
  const host = zipHost(zip64)
  const directory = await readZipDirectory(ZIP, { fetcher: host.fetcher })
  registerZipFolder({ url: ZIP, root: 'outs/', directory }, host.fetcher)
  host.requests.length = 0
  host.fetcher.mockClear()
  const elsewhere = vi.fn(async () => new Response('elsewhere'))

  return {
    ...host,
    elsewhere,
    fetch: withZipFolders(elsewhere as unknown as typeof fetch),
  }
}

async function bytes(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer())
}

afterEach(() => {
  clearZipFolders()
})

describe('zip folders', () => {
  it.each([false, true])(
    'reads ranges of a stored file at its place in the zip (ZIP64 %s)',
    async (zip64) => {
      const { fetch, fetcher, requests } = await openFolder(zip64)

      const first = await fetch(`${ZIP}/morphology 2d/image.tif`, {
        headers: { Range: 'bytes=10-19' },
      })

      expect(first.status).toBe(206)
      expect(first.headers.get('Content-Range')).toBe('bytes 10-19/1000')
      expect(first.headers.get('Content-Length')).toBe('10')
      expect(first.headers.get('ETag')).toBe('"zip-etag"')
      expect(await bytes(first)).toEqual(image.slice(10, 20))

      // An encoded URL names the same file; a range past the end is clamped.
      const last = await fetch(new URL(`${ZIP}/morphology%202d/image.tif`), {
        headers: { Range: 'bytes=990-2000' },
      })

      expect(last.headers.get('Content-Range')).toBe('bytes 990-999/1000')
      expect(await bytes(last)).toEqual(image.slice(990))

      // The local header is read once; every read skips the HTTP cache.
      expect(requests).toHaveLength(3)
      expect(requests.every((request) => request.url === ZIP)).toBe(true)
      expect(fetcher.mock.calls.map(([, init]) => init?.cache)).toEqual([
        'no-store',
        'no-store',
        'no-store',
      ])
    },
  )

  it('answers open, suffix, and unsatisfiable ranges as a host would', async () => {
    const { fetch } = await openFolder()
    const url = `${ZIP}/morphology 2d/image.tif`

    const suffix = await fetch(url, { headers: { Range: 'bytes=-5' } })
    expect(suffix.headers.get('Content-Range')).toBe('bytes 995-999/1000')
    expect(await bytes(suffix)).toEqual(image.slice(995))

    const open = await fetch(new Request(url, { headers: { Range: 'bytes=998-' } }))
    expect(await bytes(open)).toEqual(image.slice(998))

    const beyond = await fetch(url, { headers: { Range: 'bytes=1000-' } })
    expect(beyond.status).toBe(416)
    expect(beyond.headers.get('Content-Range')).toBe('bytes */1000')

    await expect(
      fetch(url, { headers: { Range: 'bytes=0-1,5-6' } }),
    ).rejects.toBeInstanceOf(ZipFolderError)
  })

  it('answers HEAD from the zip directory and a whole GET in one range', async () => {
    const { fetch, requests } = await openFolder()
    const url = `${ZIP}/morphology 2d/image.tif`

    const head = await fetch(url, { method: 'HEAD' })

    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe('1000')
    expect(head.headers.get('Accept-Ranges')).toBe('bytes')
    expect(head.headers.get('ETag')).toBe('"zip-etag"')
    expect(requests).toHaveLength(0)

    const whole = await fetch(url)

    expect(whole.status).toBe(200)
    expect(whole.headers.get('Content-Length')).toBe('1000')
    expect(await bytes(whole)).toEqual(image)
    expect(JSON.parse(await (await fetch(`${ZIP}/experiment.spatial`)).text())).toEqual({
      pixel_size: 0.2125,
    })

    const empty = await fetch(`${ZIP}/empty.bin`)
    expect(empty.status).toBe(200)
    expect(await bytes(empty)).toEqual(new Uint8Array(0))
  })

  it('inflates a deflated file whole, and ranges of it when it is small', async () => {
    const { fetch } = await openFolder()
    const url = `${ZIP}/notes.txt`

    expect((await fetch(url, { method: 'HEAD' })).headers.get('Accept-Ranges')).toBe(
      'none',
    )
    expect(await (await fetch(url)).text()).toBe('notes '.repeat(200))

    const range = await fetch(url, { headers: { Range: 'bytes=6-10' } })

    expect(range.status).toBe(206)
    expect(range.headers.get('Content-Range')).toBe(`bytes 6-10/${notes.length}`)
    expect(await range.text()).toBe('notes')
  })

  it('refuses ranges of a large deflated file without reading the zip', async () => {
    const fetcher = vi.fn()
    const directory: ZipDirectory = {
      url: ZIP,
      byteLength: 1_000_000,
      entries: new Map([
        [
          'transcripts.zarr.zip',
          {
            name: 'transcripts.zarr.zip',
            method: 8,
            compressedSize: 100,
            size: 64 * 1024 * 1024,
            localHeaderOffset: 0,
          },
        ],
      ]),
    }
    registerZipFolder({ url: ZIP, root: '', directory }, fetcher)

    await expect(
      withZipFolders(fetcher)(`${ZIP}/transcripts.zarr.zip`, {
        headers: { Range: 'bytes=0-99' },
      }),
    ).rejects.toThrow(
      'transcripts.zarr.zip in run_outs.zip is compressed in the zip, so it cannot be read in parts.',
    )
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('reads a range of a deflated file with the HTTP cache skipped too', async () => {
    const { fetch, fetcher } = await openFolder()
    const range = await fetch(`${ZIP}/notes.txt`, { headers: { Range: 'bytes=0-5' } })

    await expect(range.text()).resolves.toBe('notes ')
    // The entry is read whole (readZipEntry) to answer the range.
    expect(fetcher).toHaveBeenCalled()
    expect(fetcher.mock.calls.every(([, init]) => init?.cache === 'no-store')).toBe(true)
  })

  it('answers files of a zip whose URL has a query, as a presigned URL does', async () => {
    const signed = `${ZIP}?X-Amz-Signature=abc`
    const requests: ByteRangeRequest[] = []
    const host = byteRangeFetcher(new Map([[signed, archive(false)]]), requests)
    const directory = await readZipDirectory(signed, { fetcher: host })
    registerZipFolder({ url: signed, root: 'outs/', directory }, host)
    const elsewhere = vi.fn(async () => new Response('elsewhere'))
    const fetch = withZipFolders(elsewhere as unknown as typeof fetch)

    // Readers append the file's path to the dataset URL, after its query.
    await expect((await fetch(`${signed}/experiment.spatial`)).text()).resolves.toBe(
      '{"pixel_size": 0.2125}',
    )
    expect(elsewhere).not.toHaveBeenCalled()
    expect(requests.every((request) => request.url === signed)).toBe(true)
  })

  it('answers 404 for files the zip lacks and passes other URLs on', async () => {
    const { fetch, requests, elsewhere } = await openFolder()

    expect((await fetch(`${ZIP}/explorer.json`)).status).toBe(404)
    expect((await fetch(`${ZIP}/`)).status).toBe(404)
    // Paths are relative to the folder holding the dataset.
    expect((await fetch(`${ZIP}/outs/experiment.spatial`)).status).toBe(404)
    expect(requests).toHaveLength(0)

    expect(await (await fetch(ZIP)).text()).toBe('elsewhere')
    expect(await (await fetch('https://example.test/runs/other.zip/a')).text()).toBe(
      'elsewhere',
    )
    expect(elsewhere).toHaveBeenCalledTimes(2)
    expect(zipFolderFor(`${ZIP}`)?.root).toBe('outs/')
  })

  it("lets one reader's abort leave a shared local header read to the others", async () => {
    const { fetch } = await openFolder()
    const url = `${ZIP}/morphology 2d/image.tif`
    const controller = new AbortController()

    const aborted = fetch(url, {
      headers: { Range: 'bytes=0-9' },
      signal: controller.signal,
    })
    const other = fetch(url, { headers: { Range: 'bytes=0-9' } })
    controller.abort()

    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    expect(await bytes(await other)).toEqual(image.slice(0, 10))
    await expect(fetch(url, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('rejects a cancelled read with the abort, not the failure it caused', async () => {
    const zip = archive(false)
    const host = byteRangeFetcher(new Map([[ZIP, zip]]))
    const directory = await readZipDirectory(ZIP, { fetcher: host })
    const localHeaderOffset = directory.entries.get('outs/morphology 2d/image.tif')
      ?.localHeaderOffset as number
    // Reads of the file's data stall until cancelled, then fail as Chromium
    // reports a failed body read of a Response built from a stream. Its local
    // header, read first, is answered.
    registerZipFolder({ url: ZIP, root: 'outs/', directory }, async (input, init) => {
      const signal = init?.signal

      if (
        signal === undefined ||
        signal === null ||
        new Headers(init?.headers).get('Range') ===
          `bytes=${localHeaderOffset}-${localHeaderOffset + 29}`
      ) {
        return host(input, init)
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener('abort', () => {
            controller.error(new TypeError('Failed to fetch'))
          })
        },
      })
      return new Response(body, { status: 206 })
    })
    const controller = new AbortController()

    const response = await withZipFolders(vi.fn())(`${ZIP}/morphology 2d/image.tif`, {
      headers: { Range: 'bytes=0-9' },
      signal: controller.signal,
    })
    const read = response.arrayBuffer()
    controller.abort()

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('reports a host that ignores ranges', async () => {
    const zip = archive(false)
    const directory = await readZipDirectory(ZIP, {
      fetcher: byteRangeFetcher(new Map([[ZIP, zip]])),
    })
    registerZipFolder(
      { url: ZIP, root: 'outs/', directory },
      async () => new Response(Uint8Array.from(zip), { status: 200 }),
    )

    await expect(
      withZipFolders(vi.fn())(`${ZIP}/morphology 2d/image.tif`, {
        headers: { Range: 'bytes=0-9' },
      }),
    ).rejects.toThrow(
      'run_outs.zip: the host does not answer byte-range requests, so outs/morphology 2d/image.tif cannot be read from the zip.',
    )
  })

  describe("when the zip's replies are not the ranges asked for", () => {
    // Registers the zip with a host that answers every range with `reply`.
    async function register(
      reply: (bytes: Uint8Array<ArrayBuffer>, start: number, end: number) => Response,
    ) {
      const zip = archive(false)
      const directory = await readZipDirectory(ZIP, {
        fetcher: byteRangeFetcher(new Map([[ZIP, zip]])),
      })
      const host = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const match = /^bytes=(\d+)-(\d+)$/.exec(
          new Headers(init?.headers).get('Range') ?? '',
        )
        const start = Number(match?.[1])
        const end = Math.min(Number(match?.[2]), zip.length - 1)

        return reply(Uint8Array.from(zip.slice(start, end + 1)), start, end)
      }) as typeof fetch

      registerZipFolder({ url: ZIP, root: 'outs/', directory }, host)
    }

    const read = (path: string, range: string) =>
      withZipFolders(vi.fn())(`${ZIP}/${path}`, { headers: { Range: range } })

    it('fails the body of a range that ends short, rather than ending it', async () => {
      // The 30-byte local header read is whole; the data's is cut short.
      await register(
        (bytes) =>
          new Response(bytes.length === 100 ? bytes.slice(0, 97) : bytes, {
            status: 206,
          }),
      )

      const response = await read('morphology 2d/image.tif', 'bytes=0-99')

      await expect(response.arrayBuffer()).rejects.toThrow()
    })

    it('refuses a Content-Range that names other bytes before reading the body', async () => {
      await register(
        (bytes) =>
          new Response(bytes, {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-1/1' },
          }),
      )

      await expect(read('morphology 2d/image.tif', 'bytes=0-99')).rejects.toThrow()
    })

    it('reads a range the host answers exactly', async () => {
      await register((bytes) => new Response(bytes, { status: 206 }))

      const response = await read('morphology 2d/image.tif', 'bytes=10-19')

      expect(await bytes(response)).toEqual(image.slice(10, 20))
    })
  })

  it('finds the shallowest folder holding a file, ignoring macOS folders', () => {
    expect(
      zipFolderRoot(
        [
          '__MACOSX/experiment.spatial',
          'run/outs/experiment.spatial',
          'run/experiment.spatial',
        ],
        'experiment.spatial',
      ),
    ).toBe('run/')
    expect(zipFolderRoot(['experiment.spatial'], 'experiment.spatial')).toBe('')
    expect(zipFolderRoot(['a/experiment.xenium'], 'experiment.spatial')).toBeUndefined()
  })
})

describe('a zip folder in a private bucket', () => {
  afterEach(() => {
    resetS3Access()
    vi.unstubAllGlobals()
  })

  it('answers its files from the zip, which alone is read signed', async () => {
    const zip = 'https://s3.example.test/lab/run_outs.zip'
    grantS3Access(
      { bucket: 'lab', settings: { endpoint: 'https://s3.example.test' } },
      { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret-key' },
    )
    const sent: string[] = []
    const files = byteRangeFetcher(new Map([[zip, archive(false)]]), [])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(String(input))
        return files(String(input).split('?')[0] ?? '', init)
      }),
    )
    installZipFolderFetch()

    const directory = await readZipDirectory(zip, { fetcher: datasetFetch })
    registerZipFolder({ url: zip, root: 'outs/', directory })
    const response = await datasetFetch(`${zip}/experiment.spatial`)

    expect(await response.text()).toBe('{"pixel_size": 0.2125}')
    expect(sent.length).toBeGreaterThan(0)
    expect(
      sent.every((url) => url.startsWith(`${zip}?`) && url.includes('X-Amz-Signature=')),
    ).toBe(true)
  })
})

describe('zip folders in workers (plan 1)', () => {
  it('posts the folders to a worker, and again when they change, until closed', async () => {
    await openFolder()
    const worker = { postMessage: vi.fn() }
    const close = connectZipFolders(worker)
    const [[message]] = worker.postMessage.mock.calls as [[Record<string, unknown>]]

    expect(message).toEqual({
      explorerZipFolders: [
        { url: ZIP, root: 'outs/', directory: zipFolderFor(ZIP)?.directory },
      ],
    })

    // The worker's side: it registers them, and its handlers never see them.
    clearZipFolders()
    const scope = new EventTarget()
    const seen = vi.fn()
    acceptZipFolders(scope)
    scope.addEventListener('message', seen)
    scope.dispatchEvent(Object.assign(new Event('message'), { data: message }))
    expect(zipFolderFor(ZIP)?.root).toBe('outs/')
    expect(seen).not.toHaveBeenCalled()

    registerZipFolder({ url: `${ZIP}2`, root: '', directory: emptyDirectory() })
    expect(worker.postMessage).toHaveBeenCalledTimes(2)
    close()
    registerZipFolder({ url: `${ZIP}3`, root: '', directory: emptyDirectory() })
    expect(worker.postMessage).toHaveBeenCalledTimes(2)
  })

  it('posts nothing to a worker while no folder is registered', () => {
    const worker = { postMessage: vi.fn() }
    connectZipFolders(worker)()
    expect(worker.postMessage).not.toHaveBeenCalled()
  })

  it('gives a stored file’s place in the zip, and refuses a compressed one', async () => {
    const { fetcher } = await openFolder()
    const range = await zipFolderStoredRange(`${ZIP}/morphology%202d/image.tif`)

    expect(range).toMatchObject({ zipUrl: ZIP, size: image.byteLength })
    const read = await fetcher(ZIP, {
      headers: {
        Range: `bytes=${range?.start ?? 0}-${(range?.start ?? 0) + image.byteLength - 1}`,
      },
    })
    expect(await bytes(read)).toEqual(image)
    expect(zipFolderStoredFile('https://example.test/elsewhere/cells.parquet')).toBe(
      undefined,
    )
    expect(() => zipFolderStoredFile(`${ZIP}/notes.txt`)).toThrow(
      'is compressed in the zip, so it cannot be read in parts',
    )
    expect(() => zipFolderStoredFile(`${ZIP}/missing.parquet`)).toThrow(
      'holds no outs/missing.parquet',
    )
  })
})

function emptyDirectory(): ZipDirectory {
  return { url: ZIP, byteLength: 0, entries: new Map() }
}
