import { afterEach, describe, expect, it, vi } from 'vitest'
import { grantS3Access, resetS3Access } from '../data/s3Access'
import { createZarrFolderLister } from './zarrFolderLister'
import { forgetS3Sources, resolveS3Address } from '../utils/s3Address'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetS3Access()
})

interface PageSpec {
  // Prefixes and keys are the XML text S3 sends, so '&' is written '&amp;'.
  readonly folders?: readonly string[]
  readonly files?: readonly (readonly [key: string, size?: number])[]
  // The continuation token, which also marks the page truncated.
  readonly next?: string
  readonly truncated?: boolean
  // Markup placed last in the result, for entries a real host would not send.
  readonly extra?: string
}

// One page of an S3 ListObjectsV2 answer. The page's own <Prefix> is there
// because the lister must not take it for a folder.
function s3Page(page: PageSpec = {}): string {
  const { folders = [], files = [], next, truncated = next !== undefined } = page

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
    '<Name>bucket</Name><Prefix>s.zarr/</Prefix><Delimiter>/</Delimiter>',
    `<IsTruncated>${String(truncated)}</IsTruncated>`,
    next === undefined ? '' : `<NextContinuationToken>${next}</NextContinuationToken>`,
    ...files.map(
      ([key, size]) =>
        `<Contents><Key>${key}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified>${
          size === undefined ? '' : `<Size>${String(size)}</Size>`
        }<StorageClass>STANDARD</StorageClass></Contents>`,
    ),
    ...folders.map(
      (prefix) => `<CommonPrefixes><Prefix>${prefix}</Prefix></CommonPrefixes>`,
    ),
    page.extra ?? '',
    '</ListBucketResult>',
  ].join('')
}

const xml = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'application/xml' } })
const notFound = () => new Response(null, { status: 404 })
const isListing = (url: URL) => url.searchParams.has('list-type')

// A fetch that records each requested URL, in order, and answers with
// `answer(url, index of the request)`.
function fakeFetch(
  answer: (url: URL, call: number, init?: RequestInit) => Response | Promise<Response>,
) {
  const requests: string[] = []
  const fetcher = (async (input: string, init?: RequestInit) => {
    requests.push(input)
    return answer(new URL(input), requests.length - 1, init)
  }) as typeof fetch

  return { fetcher, requests }
}

describe('Zarr folder listings', () => {
  it('reads the index page of a folder whose name holds %, # and ?', async () => {
    const urls: string[] = []
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      urls.push(request.url)

      // No S3 listing, so the lister falls back to index pages.
      return new URL(request.url).searchParams.has('list-type')
        ? new Response(null, { status: 404 })
        : new Response(
            '<title>Index of /s.zarr/obs/</title><a href="0">0</a><a href=".zarray">.zarray</a>',
            { headers: { 'Content-Type': 'text/html' } },
          )
    }) as typeof fetch
    const lister = createZarrFolderLister('https://example.test/s.zarr', fetcher)

    await expect(lister.list('obs/% mito #1?')).resolves.toMatchObject({
      files: expect.arrayContaining([{ name: '0' }]),
    })
    expect(urls.at(-1)).toBe('https://example.test/s.zarr/obs/%25%20mito%20%231%3F/')
  })

  it('lists the folders and files of an index page, and keeps to index pages', async () => {
    const { fetcher, requests } = fakeFetch((url) => {
      if (isListing(url)) {
        return notFound()
      }

      return new Response(
        url.pathname === '/s.zarr/'
          ? '<title>Index of /s.zarr/</title><a href="../">Parent</a><a href="obs/">obs/</a><a href=".zattrs">.zattrs</a><a href="0">0</a>'
          : '<title>Index of /s.zarr/obs/sub/</title><a href="x.bin">x.bin</a>',
        { headers: { 'Content-Type': 'text/html' } },
      )
    })
    const lister = createZarrFolderLister('https://example.test/s.zarr', fetcher)

    expect(lister.kind()).toBeNull()
    await expect(lister.list('')).resolves.toEqual({
      folders: ['obs'],
      files: [{ name: '.zattrs' }, { name: '0' }],
    })
    expect(lister.kind()).toBe('index page')
    await expect(lister.list('obs/sub')).resolves.toEqual({
      folders: [],
      files: [{ name: 'x.bin' }],
    })
    // The first folder tried both S3 endpoints; the second went straight to
    // its index page.
    expect(requests).toEqual([
      'https://example.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
      'https://example.test/s.zarr?list-type=2&delimiter=%2F&prefix=',
      'https://example.test/s.zarr/',
      'https://example.test/s.zarr/obs/sub/',
    ])
  })

  describe('S3 listings', () => {
    it('lists a virtual-hosted bucket under the store prefix, with file sizes', async () => {
      const { fetcher, requests } = fakeFetch((url) =>
        xml(
          url.searchParams.get('prefix') === 's.zarr/obs/'
            ? s3Page({ folders: ['s.zarr/obs/0/'], files: [['s.zarr/obs/.zarray', 3]] })
            : s3Page({
                folders: ['s.zarr/obs/', 's.zarr/X/'],
                files: [
                  ['s.zarr/.zattrs', 12],
                  ['s.zarr/.zgroup', 24],
                ],
              }),
        ),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      expect(lister.kind()).toBeNull()
      await expect(lister.list('')).resolves.toEqual({
        folders: ['obs', 'X'],
        files: [
          { name: '.zattrs', size: 12 },
          { name: '.zgroup', size: 24 },
        ],
      })
      expect(lister.kind()).toBe('S3 listing')
      // Later folders ask only the endpoint that answered.
      await expect(lister.list('obs')).resolves.toEqual({
        folders: ['0'],
        files: [{ name: '.zarray', size: 3 }],
      })
      expect(requests).toEqual([
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2Fobs%2F',
      ])
    })

    it('falls back to a path-style bucket when the host is not the bucket', async () => {
      const { fetcher, requests } = fakeFetch((url) =>
        isListing(url) && url.pathname === '/bucket'
          ? xml(
              s3Page({
                folders: ['s.zarr/obs/'],
                files: [['s.zarr/.zattrs', 12]],
              }),
            )
          : notFound(),
      )
      const lister = createZarrFolderLister('https://s3.test/bucket/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: ['obs'],
        files: [{ name: '.zattrs', size: 12 }],
      })
      expect(lister.kind()).toBe('S3 listing')
      await lister.list('obs')
      expect(requests).toEqual([
        'https://s3.test/?list-type=2&delimiter=%2F&prefix=bucket%2Fs.zarr%2F',
        'https://s3.test/bucket?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
        'https://s3.test/bucket?list-type=2&delimiter=%2F&prefix=s.zarr%2Fobs%2F',
      ])
    })

    it('lists the root of a path-style bucket with an empty prefix', async () => {
      const { fetcher, requests } = fakeFetch((url) =>
        isListing(url) && url.pathname === '/bucket'
          ? xml(
              s3Page({
                folders: [url.searchParams.get('prefix') === '' ? 'obs/' : 'obs/0/'],
              }),
            )
          : notFound(),
      )
      const lister = createZarrFolderLister('https://s3.test/bucket/', fetcher)

      await expect(lister.list('')).resolves.toEqual({ folders: ['obs'], files: [] })
      await expect(lister.list('obs')).resolves.toEqual({ folders: ['0'], files: [] })
      expect(requests).toEqual([
        'https://s3.test/?list-type=2&delimiter=%2F&prefix=bucket%2F',
        'https://s3.test/bucket?list-type=2&delimiter=%2F&prefix=',
        'https://s3.test/bucket?list-type=2&delimiter=%2F&prefix=obs%2F',
      ])
    })

    it('tries one S3 endpoint at a host with no path, then its index page', async () => {
      // A host with no path has no bucket name in it, so only one S3 endpoint.
      const { fetcher, requests } = fakeFetch(() => notFound())
      const lister = createZarrFolderLister('https://bucket.s3.test/', fetcher)

      await expect(lister.list('')).resolves.toBeNull()
      expect(requests).toEqual([
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=',
        'https://bucket.s3.test/',
      ])
    })

    it('encodes a store prefix with spaces, plus signs and non-ASCII characters', async () => {
      // A server decodes the query, so '+' must not reach it as a space.
      const { fetcher, requests } = fakeFetch((url) =>
        xml(
          url.searchParams.get('prefix') === 'data/my store+v2é.zarr/'
            ? s3Page({ files: [['data/my store+v2é.zarr/.zattrs', 1]] })
            : s3Page(),
        ),
      )
      const lister = createZarrFolderLister(
        'https://bucket.s3.test/data/my%20store+v2%C3%A9.zarr//',
        fetcher,
      )

      await expect(lister.list('')).resolves.toEqual({
        folders: [],
        files: [{ name: '.zattrs', size: 1 }],
      })
      expect(requests).toEqual([
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=data%2Fmy%20store%2Bv2%C3%A9.zarr%2F',
      ])
    })

    it('uses the global fetch when none is given', async () => {
      const globalFetch = vi.fn(() =>
        Promise.resolve(xml(s3Page({ folders: ['s.zarr/obs/'] }))),
      )
      vi.stubGlobal('fetch', globalFetch)
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', undefined)

      await expect(lister.list('')).resolves.toEqual({ folders: ['obs'], files: [] })
      expect(globalFetch).toHaveBeenCalledWith(
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
        expect.anything(),
      )
    })

    it('reads every page of a listing, passing each continuation token on', async () => {
      // The tokens are opaque: base64 with '/', '+' and '=', and XML-escaped.
      // The fake answers by the token the way a server decodes it, so a token
      // sent unencoded finds no page.
      const pages = new Map<string | null, string>([
        [
          null,
          s3Page({
            folders: ['s.zarr/a/', 's.zarr/b/'],
            files: [['s.zarr/.zattrs', 5]],
            next: 'token/1+=',
          }),
        ],
        ['token/1+=', s3Page({ folders: ['s.zarr/c/'], next: 'a&amp;b&#43;c&#x2F;d' })],
        ['a&b+c/d', s3Page({ files: [['s.zarr/.zgroup', 7]] })],
      ])
      const { fetcher, requests } = fakeFetch((url) => {
        const page = pages.get(url.searchParams.get('continuation-token'))

        return page === undefined ? notFound() : xml(page)
      })
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: ['a', 'b', 'c'],
        files: [
          { name: '.zattrs', size: 5 },
          { name: '.zgroup', size: 7 },
        ],
      })
      expect(requests).toEqual([
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F&continuation-token=token%2F1%2B%3D',
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F&continuation-token=a%26b%2Bc%2Fd',
      ])
    })

    it('says when a folder lists past the pages it reads', async () => {
      // Every page names one more page.
      const { fetcher } = fakeFetch((url) =>
        xml(
          s3Page({
            files: [[`s.zarr/c/${url.searchParams.get('continuation-token') ?? '0'}`, 1]],
            next: String(Number(url.searchParams.get('continuation-token') ?? 0) + 1),
          }),
        ),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)
      const listed = await lister.list('c')

      expect(listed?.files).toHaveLength(20)
      expect(listed?.truncated).toBe(true)
    })

    it('pages a folder asked for after the listing settled', async () => {
      const { fetcher, requests } = fakeFetch((url) => {
        const token = url.searchParams.get('continuation-token')

        if (url.searchParams.get('prefix') !== 's.zarr/obs/') {
          return xml(s3Page())
        }

        return xml(
          token === null
            ? s3Page({ folders: ['s.zarr/obs/0/'], next: 'more' })
            : s3Page({ folders: ['s.zarr/obs/1/'] }),
        )
      })
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await lister.list('')
      await expect(lister.list('obs')).resolves.toEqual({
        folders: ['0', '1'],
        files: [],
      })
      expect(requests.slice(1)).toEqual([
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2Fobs%2F',
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2Fobs%2F&continuation-token=more',
      ])
    })

    it.each([
      [
        'a truncated page that names no continuation token',
        s3Page({ truncated: true, files: [['s.zarr/.zattrs', 5]] }),
      ],
      [
        'a continuation token on a page that is not truncated',
        s3Page({ truncated: false, next: 'stale', files: [['s.zarr/.zattrs', 5]] }),
      ],
    ])('stops at %s', async (_name, page) => {
      const { fetcher, requests } = fakeFetch(() => xml(page))
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: [],
        files: [{ name: '.zattrs', size: 5 }],
      })
      expect(requests).toHaveLength(1)
    })

    it('reads on through an empty truncated page', async () => {
      const { fetcher, requests } = fakeFetch((url) =>
        xml(
          url.searchParams.has('continuation-token')
            ? s3Page({ files: [['s.zarr/.zattrs', 5]] })
            : s3Page({ next: 'skip' }),
        ),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: [],
        files: [{ name: '.zattrs', size: 5 }],
      })
      expect(requests).toHaveLength(2)
    })

    it('lists an empty folder as empty, not as having no listing', async () => {
      const { fetcher, requests } = fakeFetch(() => xml(s3Page()))
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({ folders: [], files: [] })
      expect(lister.kind()).toBe('S3 listing')
      expect(requests).toHaveLength(1)
    })

    it('stops after 20 pages of a listing that never ends, keeping what it read', async () => {
      // A host that repeats one token would otherwise be asked forever.
      const { fetcher, requests } = fakeFetch((_url, call) =>
        xml(s3Page({ files: [[`s.zarr/f${String(call)}`, call]], next: 'again' })),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)
      const listed = await lister.list('')

      expect(requests).toHaveLength(20)
      expect(
        requests.slice(1).every((url) => url.endsWith('&continuation-token=again')),
      ).toBe(true)
      expect(listed?.files).toEqual(
        Array.from({ length: 20 }, (_, index) => ({
          name: `f${String(index)}`,
          size: index,
        })),
      )
      expect(lister.kind()).toBe('S3 listing')
    })

    it('reads a pretty-printed listing', async () => {
      const pages = [
        `<?xml version="1.0"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>bucket</Name>
  <Prefix>s.zarr/</Prefix>
  <IsTruncated> true </IsTruncated>
  <NextContinuationToken>t1</NextContinuationToken>
  <Contents>
    <Key>s.zarr/.zattrs</Key>
    <Size> 12 </Size>
  </Contents>
  <CommonPrefixes>
    <Prefix>s.zarr/obs/</Prefix>
  </CommonPrefixes>
</ListBucketResult>`,
        // No namespace on the root element.
        '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>s.zarr/.zgroup</Key><Size>3</Size></Contents></ListBucketResult>',
      ]
      const { fetcher } = fakeFetch((_url, call) => xml(pages[call] ?? ''))
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: ['obs'],
        files: [
          { name: '.zattrs', size: 12 },
          { name: '.zgroup', size: 3 },
        ],
      })
    })

    it('keeps a reference past U+10FFFF as written rather than failing the listing', async () => {
      const { fetcher } = fakeFetch(() =>
        xml(
          s3Page({ folders: ['s.zarr/&#x110000;/', 's.zarr/&#1114112;/', 's.zarr/ok/'] }),
        ),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: ['&#x110000;', '&#1114112;', 'ok'],
        files: [],
      })
    })

    it('lists a store whose address has a stray percent sign', async () => {
      const { fetcher, requests } = fakeFetch(() =>
        xml(s3Page({ files: [['100%.zarr/.zattrs', 2]] })),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/100%.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: [],
        files: [{ name: '.zattrs', size: 2 }],
      })
      expect(new URL(requests[0] ?? '').searchParams.get('prefix')).toBe('100%.zarr/')
    })

    it('decodes XML entities in prefixes and keys', async () => {
      const prefix = 'a b&amp;c.zarr/'
      const { fetcher, requests } = fakeFetch(() =>
        xml(
          s3Page({
            folders: [
              `${prefix}obs &amp; x/`,
              `${prefix}&lt;l&gt; &quot;q&quot; &apos;s&apos;/`,
              // Hexadecimal (either X), decimal and an astral code point.
              `${prefix}&#x41;&#X42;&#67;&#x1F9EC;/`,
              // Entity names are case-insensitive; unknown ones stay as written.
              `${prefix}&AMP;&nbsp;&bogus;/`,
            ],
            files: [
              [`${prefix}.zattrs`, 3],
              // One pass only: '&amp;lt;' is the text '&lt;', not '<'.
              [`${prefix}&amp;lt;.txt`, 4],
            ],
          }),
        ),
      )
      const lister = createZarrFolderLister(
        'https://bucket.s3.test/a%20b%26c.zarr',
        fetcher,
      )

      await expect(lister.list('')).resolves.toEqual({
        folders: ['obs & x', '<l> "q" \'s\'', 'ABC🧬', '&&nbsp;&bogus;'],
        files: [
          { name: '.zattrs', size: 3 },
          { name: '&lt;.txt', size: 4 },
        ],
      })
      expect(requests).toEqual([
        'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=a%20b%26c.zarr%2F',
      ])
    })

    it('ignores keys that are not direct children of the folder', async () => {
      const { fetcher } = fakeFetch(() =>
        xml(
          s3Page({
            folders: [
              // The folder itself, and one outside it.
              's.zarr/',
              'other/',
              's.zarr/obs/',
            ],
            files: [
              // The folder's marker object, a key outside it, and a nested key
              // from a host that ignores the delimiter.
              ['s.zarr/', 0],
              ['other/file', 1],
              ['s.zarr/obs/.zarray', 2],
              ['s.zarr/.zattrs', 3],
            ],
            // A <Contents> with no <Key>.
            extra: '<Contents><Size>9</Size></Contents>',
          }),
        ),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: ['obs'],
        files: [{ name: '.zattrs', size: 3 }],
      })
    })

    it('gives a file a size only when the listing gives a number', async () => {
      const { fetcher } = fakeFetch(() =>
        xml(
          s3Page({
            files: [['s.zarr/empty', 0], ['s.zarr/unsized']],
            extra:
              '<Contents><Key>s.zarr/odd</Key><Size>abc</Size></Contents><Contents><Key>s.zarr/big</Key><Size>5368709120</Size></Contents>',
          }),
        ),
      )
      const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

      await expect(lister.list('')).resolves.toEqual({
        folders: [],
        files: [
          { name: 'empty', size: 0 },
          { name: 'unsized' },
          { name: 'odd' },
          { name: 'big', size: 5_368_709_120 },
        ],
      })
    })

    it('settles on the first answering endpoint when folders are asked at once', async () => {
      const { fetcher, requests } = fakeFetch((url) =>
        isListing(url) && url.pathname === '/bucket' ? xml(s3Page()) : notFound(),
      )
      const lister = createZarrFolderLister('https://s3.test/bucket/s.zarr', fetcher)

      await expect(Promise.all([lister.list('a'), lister.list('b')])).resolves.toEqual([
        { folders: [], files: [] },
        { folders: [], files: [] },
      ])
      // The second waited for the first to settle, then skipped the probing.
      expect(requests).toEqual([
        'https://s3.test/?list-type=2&delimiter=%2F&prefix=bucket%2Fs.zarr%2Fa%2F',
        'https://s3.test/bucket?list-type=2&delimiter=%2F&prefix=s.zarr%2Fa%2F',
        'https://s3.test/bucket?list-type=2&delimiter=%2F&prefix=s.zarr%2Fb%2F',
      ])
    })

    it('gives each page request a 15 s timeout and gives up on a page that hangs', async () => {
      const timeouts: number[] = []
      const controllers: AbortController[] = []
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
        timeouts.push(milliseconds)
        const controller = new AbortController()
        controllers.push(controller)
        return controller.signal
      })
      const { fetcher, requests } = fakeFetch((url, call, init) => {
        if (!isListing(url)) {
          return notFound()
        }

        if (call === 0) {
          return xml(s3Page({ files: [['s.zarr/.zattrs', 5]], next: 'more' }))
        }

        // The second page never answers; its timeout fires.
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation timed out.', 'TimeoutError'))
          })
          controllers[1]?.abort()
        })
      })
      const lister = createZarrFolderLister('https://bucket.s3.test/', fetcher)

      await expect(lister.list('')).resolves.toBeNull()
      expect(timeouts).toEqual([15_000, 15_000])
      expect(requests).toHaveLength(3)
      expect(lister.kind()).toBeNull()
    })

    describe('when an endpoint does not answer', () => {
      it.each([
        ['an error status', () => new Response('denied', { status: 403 })],
        ['a server error', () => new Response(null, { status: 500 })],
        ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
        [
          'a web page',
          () =>
            new Response('<html><body>Not a bucket</body></html>', {
              headers: { 'Content-Type': 'text/html' },
            }),
        ],
        [
          'the bucket list of an account',
          () => xml('<ListAllMyBucketsResult><Buckets/></ListAllMyBucketsResult>'),
        ],
        [
          'an S3 error document',
          () => xml('<Error><Code>AccessDenied</Code><Message>Denied</Message></Error>'),
        ],
        [
          'a root element that only starts like a listing',
          () =>
            xml(
              '<ListBucketResults><IsTruncated>false</IsTruncated></ListBucketResults>',
            ),
        ],
      ])('reports no listing for %s', async (_name, answerListing) => {
        const { fetcher, requests } = fakeFetch((url) =>
          isListing(url) ? answerListing() : notFound(),
        )
        const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

        await expect(lister.list('')).resolves.toBeNull()
        expect(lister.kind()).toBeNull()
        // Both S3 endpoints, then the index page.
        expect(requests).toEqual([
          'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
          'https://bucket.s3.test/s.zarr?list-type=2&delimiter=%2F&prefix=',
          'https://bucket.s3.test/s.zarr/',
        ])
        // The host is settled as having no listing, so later folders cost nothing.
        await expect(lister.list('obs')).resolves.toBeNull()
        expect(requests).toHaveLength(3)
      })

      it('cancels the body of an error answer', async () => {
        let cancelled = 0
        const { fetcher } = fakeFetch((url) =>
          isListing(url)
            ? new Response(
                new ReadableStream({
                  cancel() {
                    cancelled += 1
                  },
                }),
                { status: 403 },
              )
            : notFound(),
        )
        const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

        await lister.list('')
        // One for each S3 endpoint.
        expect(cancelled).toBe(2)
      })

      it('drops the pages of an endpoint that fails part way and tries the next', async () => {
        const { fetcher, requests } = fakeFetch((url) => {
          if (!isListing(url)) {
            return notFound()
          }

          // The virtual-hosted endpoint serves one page and then fails; the
          // path-style one serves its own listing in a single page.
          if (url.pathname === '/') {
            return url.searchParams.has('continuation-token')
              ? new Response(null, { status: 500 })
              : xml(s3Page({ folders: ['s.zarr/lost/'], next: 'more' }))
          }

          return xml(s3Page({ folders: ['obs/'] }))
        })
        const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

        await expect(lister.list('')).resolves.toEqual({ folders: ['obs'], files: [] })
        expect(lister.kind()).toBe('S3 listing')
        expect(requests).toEqual([
          'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F',
          'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=s.zarr%2F&continuation-token=more',
          'https://bucket.s3.test/s.zarr?list-type=2&delimiter=%2F&prefix=',
        ])
      })

      it('reports no listing when every endpoint fails part way', async () => {
        const { fetcher, requests } = fakeFetch((url) => {
          if (!isListing(url)) {
            return notFound()
          }

          return url.searchParams.has('continuation-token')
            ? new Response(null, { status: 500 })
            : xml(s3Page({ files: [['s.zarr/.zattrs', 5]], next: 'more' }))
        })
        const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

        await expect(lister.list('')).resolves.toBeNull()
        expect(lister.kind()).toBeNull()
        expect(requests).toHaveLength(5)
      })

      it('reports a folder as unlisted when a later page of it fails, and stays on S3', async () => {
        const { fetcher, requests } = fakeFetch((url) => {
          if (url.searchParams.get('prefix') !== 's.zarr/obs/') {
            return xml(s3Page())
          }

          return url.searchParams.has('continuation-token')
            ? new Response(null, { status: 503 })
            : xml(s3Page({ folders: ['s.zarr/obs/0/'], next: 'more' }))
        })
        const lister = createZarrFolderLister('https://bucket.s3.test/s.zarr', fetcher)

        await lister.list('')
        await expect(lister.list('obs')).resolves.toBeNull()
        // It is not tried again on another endpoint or as an index page.
        expect(requests).toHaveLength(3)
        expect(lister.kind()).toBe('S3 listing')
      })
    })
  })
})

describe('a private bucket’s folder listings', () => {
  const KEYS = { accessKeyId: 'AKIDTEST', secretAccessKey: 'test-secret-key' }

  it.each([
    [
      'path-style',
      { endpoint: 'https://s3.example.test' },
      'https://s3.example.test/lab',
      'https://s3.example.test/lab/run/s.zarr',
    ],
    [
      'virtual-hosted',
      { endpoint: 'https://s3.example.test', style: 'virtual' as const },
      'https://lab.s3.example.test/',
      'https://lab.s3.example.test/run/s.zarr',
    ],
  ])(
    'lists a %s bucket at its own route, signed, and nowhere else',
    async (_style, settings, listing, store) => {
      grantS3Access({ bucket: 'lab', settings }, KEYS)
      const fetched: string[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          fetched.push(String(input))
          return xml(
            s3Page({ folders: ['run/s.zarr/0/'], files: [['run/s.zarr/zarr.json', 9]] }),
          )
        }),
      )

      const lister = createZarrFolderLister(store, undefined)

      await expect(lister.list('')).resolves.toEqual({
        folders: ['0'],
        files: [{ name: 'zarr.json', size: 9 }],
      })
      expect(fetched).toHaveLength(1)
      const sent = new URL(fetched[0] ?? '')
      expect(`${sent.origin}${sent.pathname}`).toBe(listing)
      expect(sent.searchParams.get('prefix')).toBe('run/s.zarr/')
      expect(sent.searchParams.has('X-Amz-Signature')).toBe(true)
    },
  )
})

describe('a public bucket opened by an S3 address', () => {
  afterEach(() => {
    forgetS3Sources()
  })

  // Asked first at the host, a path-style endpoint that answers its own
  // ListBuckets or another bucket's listing would be taken for this one.
  it.each([
    [
      'path-style',
      's3://lab/run/s.zarr/',
      { endpoint: 'https://s3.example.test' },
      'https://s3.example.test/lab',
    ],
    [
      'virtual-hosted',
      's3://lab/run/s.zarr/',
      { endpoint: 'https://s3.example.test', style: 'virtual' as const },
      'https://lab.s3.example.test/',
    ],
  ])(
    'lists a %s bucket at the root its settings build, from a folder within the store',
    async (_style, address, settings, listing) => {
      const store = resolveS3Address(address, settings).url
      const { fetcher, requests } = fakeFetch(() =>
        xml(s3Page({ folders: ['run/s.zarr/tables/table/obs/'] })),
      )

      const lister = createZarrFolderLister(`${store}tables/table`, fetcher)

      await expect(lister.list('')).resolves.toEqual({ folders: ['obs'], files: [] })
      expect(requests).toHaveLength(1)
      const sent = new URL(requests[0] ?? '')
      expect(`${sent.origin}${sent.pathname}`).toBe(listing)
      expect(sent.searchParams.get('prefix')).toBe('run/s.zarr/tables/table/')
    },
  )
})
