// The BigDataViewer fixtures in src/test/fixtures/bdv (written by
// make_bdv_fixtures.py with the HDF5 library), served to the readers as
// byte sources and fetches.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Hdf5ByteSource } from '../hdf5/hdf5File'

export const BDV_FIXTURE_FOLDER = join(__dirname, 'fixtures', 'bdv')

export function bdvFixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(BDV_FIXTURE_FOLDER, name)))
}

// A cell's value in the fixtures; stored as uint16 bits.
export function bdvFixtureValue(
  setup: number,
  timepoint: number,
  level: number,
  z: number,
  y: number,
  x: number,
): number {
  return (
    (5000 + setup * 10000 + timepoint * 1000 + level * 500 + z * 50 + y * 2 + x) % 65536
  )
}

export interface CountingByteSource extends Hdf5ByteSource {
  readonly reads: { readonly start: number; readonly end: number }[]
}

export function fixtureByteSource(name: string): CountingByteSource {
  const bytes = bdvFixtureBytes(name)
  const reads: { start: number; end: number }[] = []

  return {
    url: `https://example.org/bdv/${name}`,
    reads,
    read(start, end) {
      reads.push({ start, end })
      return Promise.resolve(bytes.slice(start, Math.min(end, bytes.byteLength)))
    },
  }
}

// A fetch that serves the fixture folder at https://example.org/bdv/ with
// Range support, Content-Range exposed, and the requests it got; `extra`
// adds files of its own, such as an XML written by a test, or hides a
// fixture (null).
export function bdvFixtureFetcher(
  extra: Readonly<Record<string, string | null>> = {},
): typeof fetch & {
  readonly requests: { readonly url: string; readonly range: string | null }[]
} {
  const requests: { url: string; range: string | null }[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    const headers = new Headers(init?.headers)
    const range = headers.get('Range')
    requests.push({ url, range })
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\/bdv\//, ''))
    let bytes: Uint8Array

    const own = extra[name]

    if (own === null) {
      return new Response('missing', { status: 404 })
    }

    try {
      bytes = own === undefined ? bdvFixtureBytes(name) : new TextEncoder().encode(own)
    } catch {
      return new Response('missing', { status: 404 })
    }

    if (init?.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'Content-Length': bytes.byteLength.toString() },
      })
    }

    const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')

    if (match === null) {
      return new Response(bytes.slice(), {
        status: 200,
        headers: { 'Content-Length': bytes.byteLength.toString() },
      })
    }

    const start = Number(match[1])
    const end = Math.min(Number(match[2]) + 1, bytes.byteLength)
    const body = bytes.slice(start, end)

    return new Response(body, {
      status: 206,
      headers: {
        'Content-Length': body.byteLength.toString(),
        'Content-Range': `bytes ${start.toString()}-${(end - 1).toString()}/${bytes.byteLength.toString()}`,
        ETag: `"${name}"`,
      },
    })
  }) as typeof fetch & { requests: typeof requests }

  Object.defineProperty(fetcher, 'requests', { value: requests })
  return fetcher
}
