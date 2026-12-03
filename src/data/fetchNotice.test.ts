import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchNotice, FETCH_RETRY_NOTICE_MS, subscribeFetchNotice } from './fetchNotice'
import { fetchWithRetry, noteFetchRetry } from './fetchRetry'

const URL_A = 'https://data.example.org/run/cells.parquet'

// A fetch that sends nothing until the request is aborted.
const hangingFetch = ((_input: RequestInfo | URL, init: RequestInit = {}) =>
  new Promise<Response>((_, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason)
    })
  })) as typeof fetch

describe('fetchNotice', () => {
  let unsubscribe = () => {}
  let changes = 0

  beforeEach(() => {
    vi.useFakeTimers()
    changes = 0
    unsubscribe = subscribeFetchNotice(() => {
      changes += 1
    })
  })

  afterEach(() => {
    unsubscribe()
    vi.useRealTimers()
  })

  it('names the host a read has waited on for 10 s, counting up, until it answers', async () => {
    const controller = new AbortController()
    const read = fetchWithRetry(
      URL_A,
      { signal: controller.signal },
      { fetcher: hangingFetch },
    ).catch(() => null)

    await vi.advanceTimersByTimeAsync(9_999)
    expect(fetchNotice()).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchNotice()).toEqual({
      kind: 'waiting',
      host: 'data.example.org',
      seconds: 10,
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchNotice()).toEqual({
      kind: 'waiting',
      host: 'data.example.org',
      seconds: 12,
    })
    // Once a second, and not between.
    expect(changes).toBe(3)

    controller.abort()
    await read
    expect(fetchNotice()).toBeNull()
  })

  it('names a retry for 10 s', async () => {
    // A request to the host first: only hosts the page asks are named.
    await fetchWithRetry(URL_A, {}, { fetcher: async () => new Response('') })
    noteFetchRetry({
      url: URL_A,
      attempt: 2,
      attempts: 3,
      reason: 'HTTP 503',
      delayMs: 0,
    })

    expect(fetchNotice()).toEqual({
      kind: 'retrying',
      host: 'data.example.org',
      attempt: 2,
      attempts: 3,
      reason: 'HTTP 503',
    })
    await vi.advanceTimersByTimeAsync(FETCH_RETRY_NOTICE_MS)
    expect(fetchNotice()).toBeNull()
  })

  it('leaves out hosts the page has not asked, such as another tab’s', () => {
    noteFetchRetry({
      url: 'https://elsewhere.example.org/file.h5ad',
      attempt: 2,
      attempts: 3,
      reason: 'HTTP 503',
      delayMs: 0,
    })

    expect(fetchNotice()).toBeNull()
    expect(changes).toBe(0)
  })

  it('forgets everything once nothing subscribes', async () => {
    await fetchWithRetry(URL_A, {}, { fetcher: async () => new Response('') })
    noteFetchRetry({ url: URL_A, attempt: 2, attempts: 3, reason: 'x', delayMs: 0 })
    expect(fetchNotice()).not.toBeNull()

    unsubscribe()
    expect(fetchNotice()).toBeNull()
    unsubscribe = subscribeFetchNotice(() => {})
    expect(fetchNotice()).toBeNull()
  })
})
