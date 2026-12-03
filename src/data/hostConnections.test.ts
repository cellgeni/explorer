import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureHostWarming, warmHostConnections } from './hostConnections'

const URL_A = 'https://ftp.example.test/S-BIAD/491/scan.qptiff'
const WARMING_READ = {
  headers: { Range: 'bytes=0-0' },
  cache: 'no-store',
  priority: 'low',
}

let restoreWarming: () => void

beforeEach(() => {
  // The test setup turns warming off for every other test.
  restoreWarming = configureHostWarming(true)
  vi.useFakeTimers()
})

afterEach(() => {
  restoreWarming()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('host warming', () => {
  it("opens the host's other five connections with one-byte reads, after the caller's read", async () => {
    const fetch = stubFetch(async () => new Response(new Uint8Array(1), { status: 206 }))

    warmHostConnections(URL_A, 0)

    // The caller's read goes through the HTTP cache and these do not, so
    // they wait for it to take any open connection first.
    expect(fetch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(50)
    expect(fetch.mock.calls).toEqual(
      Array.from({ length: 5 }, () => [URL_A, WARMING_READ]),
    )
  })

  it('warms a host again only once its connections may have closed', async () => {
    const fetch = stubFetch(async () => new Response(new Uint8Array(1), { status: 206 }))

    warmHostConnections(URL_A, 0)
    // Another file on the host, while the connections are open.
    warmHostConnections('https://ftp.example.test/other.svs', 9_999)
    await vi.advanceTimersByTimeAsync(50)
    expect(fetch).toHaveBeenCalledTimes(5)

    warmHostConnections(URL_A, 10_000)
    warmHostConnections('https://other.example.test/scan.qptiff', 10_000)
    await vi.advanceTimersByTimeAsync(50)
    expect(fetch).toHaveBeenCalledTimes(15)
  })

  it('cancels the body when a host ignores the range and sends the whole file', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ cancel })
    stubFetch(async () => new Response(body, { status: 200 }))

    warmHostConnections(URL_A, 0)
    await vi.advanceTimersByTimeAsync(50)

    await vi.waitFor(() => {
      expect(cancel).toHaveBeenCalled()
    })
  })

  // Vitest fails the run on an unhandled rejection.
  it('reports nothing when a warming read fails', async () => {
    const fetch = stubFetch(async () => {
      throw new TypeError('Failed to fetch')
    })

    warmHostConnections(URL_A, 0)
    await vi.advanceTimersByTimeAsync(50)

    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('leaves URLs that are not HTTP alone, and does nothing when turned off', async () => {
    const fetch = stubFetch(async () => new Response(new Uint8Array(1), { status: 206 }))

    warmHostConnections('blob:https://app.example.test/4f1c', 0)
    warmHostConnections('not a url', 0)
    configureHostWarming(false)
    warmHostConnections(URL_A, 0)
    await vi.advanceTimersByTimeAsync(50)

    expect(fetch).not.toHaveBeenCalled()
  })
})

function stubFetch(
  answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  const fetch = vi.fn(answer)

  vi.stubGlobal('fetch', fetch)
  return fetch
}
