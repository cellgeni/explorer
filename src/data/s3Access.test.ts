import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  S3AccessError,
  endedS3Access,
  fetchWithS3Access,
  grantS3Access,
  isPrivateS3Address,
  presignS3Url,
  resetS3Access,
  revokeS3Access,
  s3AccessFor,
  s3AccessGrants,
  setS3AccessClock,
  setS3UrlLifetime,
  subscribeS3Access,
} from './s3Access'

// The example in Amazon's "Authenticating Requests: Using Query Parameters
// (AWS Signature Version 4)": a GET of test.txt, signed 2013-05-24 for one
// day.
const AWS_EXAMPLE = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
}
const AWS_EXAMPLE_DATE = Date.UTC(2013, 4, 24)
const KEYS = { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret-key' }
const CUSTOM = { endpoint: 'https://s3.example.test', region: 'eu-west-2' }

afterEach(() => {
  resetS3Access()
})

function query(url: string): URLSearchParams {
  return new URL(url).searchParams
}

describe('presignS3Url', () => {
  it('signs Amazon’s published example', async () => {
    setS3AccessClock(() => AWS_EXAMPLE_DATE)
    setS3UrlLifetime(86_400_000)
    grantS3Access(
      {
        bucket: 'examplebucket',
        settings: { endpoint: 'https://s3.amazonaws.com', style: 'virtual' },
      },
      AWS_EXAMPLE,
    )

    expect(
      await presignS3Url('GET', 'https://examplebucket.s3.amazonaws.com/test.txt'),
    ).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt?' +
        'X-Amz-Algorithm=AWS4-HMAC-SHA256' +
        '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request' +
        '&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400' +
        '&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404' +
        '&X-Amz-SignedHeaders=host',
    )
  })

  it('signs GET and HEAD apart, and reuses each until it is renewed', async () => {
    let now = Date.UTC(2026, 11, 3, 12)
    setS3AccessClock(() => now)
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    const object = 'https://s3.example.test/lab/run/cells.parquet'

    const get = await presignS3Url('GET', object)
    const head = await presignS3Url('HEAD', object)
    expect(get).not.toBe(head)
    expect(query(get).get('X-Amz-Expires')).toBe('900')
    expect(query(get).get('X-Amz-SignedHeaders')).toBe('host')
    expect(query(get).get('X-Amz-Credential')).toBe(
      'AKIDTEST/20261203/eu-west-2/s3/aws4_request',
    )

    now += 13 * 60_000
    expect(await presignS3Url('GET', object)).toBe(get)

    // Within a minute of its end it is renewed.
    now += 60_001
    const renewed = await presignS3Url('GET', object)
    expect(renewed).not.toBe(get)
    expect(query(renewed).get('X-Amz-Date')).toBe('20261203T121400Z')
  })

  it('signs one renewal of an address however many reads ask at once', async () => {
    setS3AccessClock(() => Date.UTC(2026, 11, 3))
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    const object = 'https://s3.example.test/lab/a.h5ad'

    const urls = await Promise.all([1, 2, 3].map(() => presignS3Url('GET', object)))
    expect(new Set(urls).size).toBe(1)
  })

  it('carries a session token, signed with the rest', async () => {
    setS3AccessClock(() => Date.UTC(2026, 11, 3))
    grantS3Access(
      { bucket: 'lab', settings: CUSTOM },
      { ...KEYS, sessionToken: 'session/token+1=' },
    )

    const url = await presignS3Url('GET', 'https://s3.example.test/lab/a.h5ad')
    expect(query(url).get('X-Amz-Security-Token')).toBe('session/token+1=')
    expect(url).toContain('X-Amz-Security-Token=session%2Ftoken%2B1%3D')
  })

  it('signs the key as the resolver encodes it, and a versionId', async () => {
    setS3AccessClock(() => Date.UTC(2026, 11, 3))
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)

    const url = await presignS3Url(
      'GET',
      'https://s3.example.test/lab/Run%201/a%2Bb.h5ad?versionId=3%2F4',
    )
    expect(url.startsWith('https://s3.example.test/lab/Run%201/a%2Bb.h5ad?')).toBe(true)
    expect(query(url).get('versionId')).toBe('3/4')
  })

  it('ends with the credentials, and refuses credentials that have ended', async () => {
    const now = Date.UTC(2026, 11, 3)
    setS3AccessClock(() => now)
    grantS3Access(
      { bucket: 'lab', settings: CUSTOM },
      { ...KEYS, sessionToken: 't', expiration: new Date(now + 5 * 60_000) },
    )
    expect(
      query(await presignS3Url('GET', 'https://s3.example.test/lab/a')).get(
        'X-Amz-Expires',
      ),
    ).toBe('300')

    grantS3Access(
      { bucket: 'lab', settings: CUSTOM },
      { ...KEYS, sessionToken: 't', expiration: new Date(now - 1) },
    )
    await expect(
      presignS3Url('GET', 'https://s3.example.test/lab/a'),
    ).rejects.toMatchObject({
      name: 'S3AccessError',
      needsCredentials: true,
    })
  })
})

describe('s3AccessFor', () => {
  it('reads only the granted bucket’s objects and listing, path style', () => {
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)

    expect(s3AccessFor('https://s3.example.test/lab/a/b.zarr/.zattrs')?.operation).toBe(
      'object',
    )
    expect(
      s3AccessFor('https://s3.example.test/lab?list-type=2&delimiter=%2F&prefix=a%2F')
        ?.operation,
    ).toBe('list')
    expect(
      s3AccessFor(
        'https://s3.example.test/lab/?list-type=2&prefix=a%2F&continuation-token=abc',
      )?.operation,
    ).toBe('list')

    for (const address of [
      // Another bucket on the endpoint, one whose name starts the same, and
      // the endpoint's root.
      'https://s3.example.test/other/a',
      'https://s3.example.test/lab2/a',
      'https://s3.example.test/lab',
      'https://s3.example.test/?list-type=2',
      // The same bucket on another endpoint or scheme.
      'https://s3.other.test/lab/a',
      'http://s3.example.test/lab/a',
      // Not a recognised read.
      'https://s3.example.test/lab/a?acl',
      'https://s3.example.test/lab?list-type=1',
      'https://s3.example.test/lab?uploads',
      's3://lab/a',
    ]) {
      expect(s3AccessFor(address), address).toBeUndefined()
    }
  })

  it('reads a virtual-hosted bucket by its host', () => {
    grantS3Access(
      {
        bucket: 'lab',
        settings: { endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' },
      },
      KEYS,
    )

    expect(isPrivateS3Address('https://lab.cog.sanger.ac.uk/a.h5ad#obs.x')).toBe(true)
    expect(s3AccessFor('https://lab.cog.sanger.ac.uk/?list-type=2')?.operation).toBe(
      'list',
    )
    expect(isPrivateS3Address('https://other.cog.sanger.ac.uk/a.h5ad')).toBe(false)
    expect(isPrivateS3Address('https://cog.sanger.ac.uk/lab/a.h5ad')).toBe(false)
  })

  it('needs a grant for each bucket', () => {
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    grantS3Access({ bucket: 'shared', settings: CUSTOM }, KEYS)

    expect(s3AccessGrants().map((grant) => grant.label)).toEqual([
      's3://lab on s3.example.test (eu-west-2)',
      's3://shared on s3.example.test (eu-west-2)',
    ])
  })
})

describe('replacing and revoking credentials', () => {
  it('gives a new generation, and never reuses what the old one signed', async () => {
    setS3AccessClock(() => Date.UTC(2026, 11, 3))
    const first = grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    const object = 'https://s3.example.test/lab/a.h5ad'
    const before = await presignS3Url('GET', object)
    const listener = vi.fn()
    subscribeS3Access(listener)

    const second = grantS3Access(
      { bucket: 'lab', settings: CUSTOM },
      { accessKeyId: 'AKIDOTHER', secretAccessKey: 'other' },
    )
    expect(second.generation).not.toBe(first.generation)
    expect(s3AccessGrants()).toHaveLength(1)
    const after = await presignS3Url('GET', object)
    expect(after).not.toBe(before)
    expect(query(after).get('X-Amz-Credential')).toMatch(/^AKIDOTHER\//)

    revokeS3Access(second.generation)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(s3AccessFor(object)).toBeUndefined()
    await expect(presignS3Url('GET', object)).rejects.toBeInstanceOf(S3AccessError)
  })

  it('refuses a disconnected bucket’s reads unsent, and keeps them out of caches', async () => {
    const grant = grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    const object = 'https://s3.example.test/lab/a.h5ad'
    const fetcher = vi.fn<typeof fetch>()

    revokeS3Access(grant.generation)

    expect(isPrivateS3Address(object)).toBe(true)
    expect(endedS3Access(object)).toBe('s3://lab on s3.example.test (eu-west-2)')
    await expect(fetchWithS3Access(object, undefined, fetcher)).rejects.toMatchObject({
      name: 'S3AccessError',
      needsCredentials: true,
      message: expect.stringContaining('were disconnected or replaced'),
    })
    expect(fetcher).not.toHaveBeenCalled()
    // Another bucket on the endpoint is read as before.
    expect(isPrivateS3Address('https://s3.example.test/other/a.h5ad')).toBe(false)

    // New credentials read it again.
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    expect(endedS3Access(object)).toBeUndefined()
    fetcher.mockResolvedValue(new Response('ok'))
    await fetchWithS3Access(object, undefined, fetcher)
    expect(query(String(fetcher.mock.calls[0]?.[0])).has('X-Amz-Signature')).toBe(true)
  })

  it('keeps the secret out of every grant it shows', () => {
    const grant = grantS3Access(
      { bucket: 'lab', settings: CUSTOM },
      { ...KEYS, sessionToken: 'token-value' },
    )

    for (const shown of [grant, ...s3AccessGrants()]) {
      const text = JSON.stringify(shown)
      expect(text).not.toContain('test-secret-key')
      expect(text).not.toContain('AKIDTEST')
      expect(text).not.toContain('token-value')
    }
  })
})

describe('fetchWithS3Access', () => {
  const object = 'https://s3.example.test/lab/a.h5ad'

  function grant() {
    setS3AccessClock(() => Date.UTC(2026, 11, 3))
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
  }

  function s3Error(code: string, message = '') {
    return new Response(
      `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`,
      { status: 403 },
    )
  }

  it('reads a granted object at its presigned address, with the Range unsigned', async () => {
    grant()
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ab', { status: 206 }))

    const response = await fetchWithS3Access(
      object,
      { headers: { Range: 'bytes=0-1' } },
      fetchImpl,
    )

    expect(response.status).toBe(206)
    const [url, init] = fetchImpl.mock.calls[0] ?? []
    expect(String(url)).toMatch(/^https:\/\/s3\.example\.test\/lab\/a\.h5ad\?X-Amz-/)
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      headers: { Range: 'bytes=0-1' },
    })
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    // The reader is told its own address, never the signed one.
    expect(response.url).toBe(object)
  })

  it('leaves other addresses as they are', async () => {
    grant()
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('ok'))

    await fetchWithS3Access('https://public.example.test/a.h5ad', {}, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledWith('https://public.example.test/a.h5ad', {})
  })

  it('signs a HEAD as a HEAD', async () => {
    grant()
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null))

    await fetchWithS3Access(object, { method: 'HEAD' }, fetchImpl)
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(await presignS3Url('HEAD', object))
  })

  it('renews an expired signature and sends the read once more', async () => {
    let now = Date.UTC(2026, 11, 3)
    setS3AccessClock(() => now)
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        now += 1000
        return s3Error('AccessDenied', 'Request has expired')
      })
      .mockImplementationOnce(async () => new Response('ok'))

    await expect((await fetchWithS3Access(object, {}, fetchImpl)).text()).resolves.toBe(
      'ok',
    )
    const [first, second] = fetchImpl.mock.calls.map(([url]) => String(url))
    expect(second).not.toBe(first)
  })

  it('renews once when the refusal is hidden but the signature has ended', async () => {
    let now = Date.UTC(2026, 11, 3)
    setS3AccessClock(() => now)
    setS3UrlLifetime(10_000)
    grantS3Access({ bucket: 'lab', settings: CUSTOM }, KEYS)
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        now += 11_000
        return new Response(null, { status: 403 })
      })
      .mockImplementationOnce(async () => new Response(null, { status: 200 }))

    expect((await fetchWithS3Access(object, { method: 'HEAD' }, fetchImpl)).status).toBe(
      200,
    )
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('passes a plain denial back, for the reader to report or take as missing', async () => {
    grant()
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      s3Error('AccessDenied', 'Access Denied'),
    )

    expect((await fetchWithS3Access(object, {}, fetchImpl)).status).toBe(403)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('stops on credentials that are refused, ended or out of step with the clock', async () => {
    for (const [code, needsCredentials] of [
      ['SignatureDoesNotMatch', true],
      ['InvalidAccessKeyId', true],
      ['ExpiredToken', true],
      ['RequestTimeTooSkewed', false],
    ] as const) {
      grant()
      const fetchImpl = vi.fn<typeof fetch>(async () => s3Error(code))
      const rejection = fetchWithS3Access(object, {}, fetchImpl)

      await expect(rejection, code).rejects.toMatchObject({
        name: 'S3AccessError',
        status: 403,
        needsCredentials,
      })
      const message = await rejection.catch((error: unknown) => String(error))
      expect(message).toContain('s3://lab on s3.example.test (eu-west-2)')
      expect(message).not.toContain('X-Amz-')
      resetS3Access()
    }
  })

  it('does not follow a redirect with the signature', async () => {
    grant()
    const redirect = vi.fn<typeof fetch>(async () => new Response(null, { status: 301 }))

    await expect(fetchWithS3Access(object, {}, redirect)).rejects.toThrow(
      /redirect, which signed reads do not follow/,
    )
  })

  it('reads nothing for a caller that has aborted', async () => {
    grant()
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn<typeof fetch>()

    await expect(
      fetchWithS3Access(object, { signal: controller.signal }, fetchImpl),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('signs no method but GET and HEAD', async () => {
    grant()

    await expect(
      fetchWithS3Access(object, { method: 'PUT' }, vi.fn<typeof fetch>()),
    ).rejects.toThrow(/only GET and HEAD are signed/)
  })
})

describe('workers', () => {
  type Access = typeof import('./s3Access')
  const closers: (() => void)[] = []

  afterEach(() => {
    for (const close of closers.splice(0)) close()
  })

  // The page and a worker, each with its own copy of the module, joined as
  // connectS3Access and acceptS3Access join them; `seen` holds what the
  // worker's own handler is given.
  async function pageAndWorker(): Promise<{
    readonly page: Access
    readonly worker: Access
    readonly posted: unknown[]
    readonly seen: unknown[]
    connect(): void
  }> {
    vi.resetModules()
    const page = await import('./s3Access')
    vi.resetModules()
    const worker = await import('./s3Access')
    const scope = new EventTarget()
    const posted: unknown[] = []
    const seen: unknown[] = []

    worker.acceptS3Access(scope)
    scope.addEventListener('message', (event) => {
      seen.push((event as MessageEvent).data)
    })
    closers.push(() => {
      page.resetS3Access()
      worker.resetS3Access()
    })

    return {
      page,
      worker,
      posted,
      seen,
      connect() {
        const close = page.connectS3Access({
          postMessage(message, transfer) {
            posted.push(message)
            scope.dispatchEvent(
              Object.assign(new Event('message'), { data: message, ports: transfer }),
            )
          },
        })
        if (close !== undefined) closers.push(close)
      },
    }
  }

  const OBJECT = 'https://s3.example.test/private/run/cells.parquet'

  it('signs a worker’s reads on the page, and gives the worker no credentials', async () => {
    const { page, worker, posted, seen, connect } = await pageAndWorker()
    page.grantS3Access(
      { bucket: 'private', settings: CUSTOM },
      {
        ...KEYS,
        sessionToken: 'test-session-token',
      },
    )
    connect()
    const fetcher = vi.fn<typeof fetch>(async () => new Response('ok'))

    expect(worker.isPrivateS3Address(OBJECT)).toBe(true)
    await worker.fetchWithS3Access(OBJECT, { headers: { Range: 'bytes=0-3' } }, fetcher)

    const sent = String(fetcher.mock.calls[0]?.[0])
    expect(query(sent).get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(query(sent).get('X-Amz-Security-Token')).toBe('test-session-token')
    // Only the page's routes reached the worker, and its handler saw nothing.
    expect(JSON.stringify(posted)).not.toMatch(
      /test-secret-key|test-session-token|AKIDTEST/,
    )
    expect(seen).toEqual([])
  })

  it('keeps the worker to the page’s grants as they change', async () => {
    const { page, worker, connect } = await pageAndWorker()
    const first = page.grantS3Access({ bucket: 'private', settings: CUSTOM }, KEYS)
    connect()
    const fetcher = vi.fn<typeof fetch>(async () => new Response('ok'))
    await worker.presignS3Url('GET', OBJECT)

    page.revokeS3Access(first.generation)
    await vi.waitFor(() => {
      expect(worker.s3AccessFor(OBJECT)).toBeUndefined()
    })
    expect(worker.signedS3UrlNow('GET', OBJECT)).toBeUndefined()
    await expect(
      worker.fetchWithS3Access(OBJECT, undefined, fetcher),
    ).rejects.toMatchObject({
      name: 'S3AccessError',
    })
    expect(fetcher).not.toHaveBeenCalled()

    page.grantS3Access({ bucket: 'private', settings: CUSTOM }, KEYS)
    await vi.waitFor(() => {
      expect(worker.s3AccessFor(OBJECT)).toBeDefined()
    })
    await worker.fetchWithS3Access(OBJECT, undefined, fetcher)
    expect(query(String(fetcher.mock.calls[0]?.[0])).has('X-Amz-Signature')).toBe(true)
  })

  it('refuses a read started under credentials that were since replaced', async () => {
    const { page, worker, connect } = await pageAndWorker()
    page.grantS3Access({ bucket: 'private', settings: CUSTOM }, KEYS)
    connect()
    // The worker asks before it hears of the replacement.
    const asked = worker.presignS3Url('GET', OBJECT)
    page.grantS3Access({ bucket: 'private', settings: CUSTOM }, KEYS)

    await expect(asked).rejects.toMatchObject({
      name: 'S3AccessError',
      message: expect.stringContaining('replaced or disconnected'),
    })
  })

  it('keeps a signed address for synchronous reads until it ends', async () => {
    let now = Date.UTC(2026, 11, 3, 12)
    const { page, worker, connect } = await pageAndWorker()
    page.setS3AccessClock(() => now)
    worker.setS3AccessClock(() => now)
    page.grantS3Access({ bucket: 'private', settings: CUSTOM }, KEYS)
    connect()

    expect(worker.signedS3UrlNow('GET', OBJECT)).toBeUndefined()
    const url = await worker.presignS3Url('GET', OBJECT)
    expect(worker.signedS3UrlNow('GET', OBJECT)).toBe(url)
    expect(worker.signedS3UrlNow('HEAD', OBJECT)).toBeUndefined()

    // Asked to last five minutes more, it is signed again.
    now += 11 * 60_000
    const longer = await worker.presignS3Url('GET', OBJECT, { atLeastMs: 5 * 60_000 })
    expect(longer).not.toBe(url)
    now += 15 * 60_000
    expect(worker.signedS3UrlNow('GET', OBJECT)).toBeUndefined()
  })

  it('sends a worker nothing while the tab has no credentials', async () => {
    const { posted, connect } = await pageAndWorker()
    connect()
    expect(posted).toEqual([])
  })
})
