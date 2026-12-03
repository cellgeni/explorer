import { afterEach, describe, expect, it } from 'vitest'
import { grantS3Access, resetS3Access } from './s3Access'
import {
  listStorageFolder,
  openStorageFolder,
  storageAddress,
  storageRootLabel,
  storageUrl,
  type StorageListing,
} from './storageListing'

afterEach(() => {
  resetS3Access()
})

interface PageSpec {
  readonly prefix?: string
  readonly folders?: readonly string[]
  readonly files?: readonly (readonly [key: string, size: number])[]
  // The continuation token, which also marks the page truncated.
  readonly next?: string
}

function s3Page({ prefix = '', folders = [], files = [], next }: PageSpec): Response {
  return xml(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">',
      `<Name>bucket</Name><Prefix>${prefix}</Prefix><Delimiter>/</Delimiter>`,
      `<IsTruncated>${String(next !== undefined)}</IsTruncated>`,
      next === undefined ? '' : `<NextContinuationToken>${next}</NextContinuationToken>`,
      ...files.map(
        ([key, size]) =>
          `<Contents><Key>${key}</Key><Size>${String(size)}</Size></Contents>`,
      ),
      ...folders.map(
        (folder) => `<CommonPrefixes><Prefix>${folder}</Prefix></CommonPrefixes>`,
      ),
      '</ListBucketResult>',
    ].join(''),
  )
}

// What a Ceph or Amazon bucket answers a listing its policy refuses.
function accessDenied(bucket?: string): Response {
  return xml(
    `<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message></Message>${
      bucket === undefined ? '' : `<BucketName>${bucket}</BucketName>`
    }<RequestId>tx0</RequestId></Error>`,
    403,
  )
}

const xml = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/xml' } })
const notFound = () => new Response('Not found', { status: 404 })
const webPage = () =>
  new Response('<!doctype html><title>Home</title>', {
    headers: { 'Content-Type': 'text/html' },
  })

// A fetch that records each requested URL and answers with `answer(url)`.
function fakeFetch(answer: (url: URL) => Response | Promise<Response>) {
  const requests: string[] = []
  const fetcher = (async (input: string) => {
    requests.push(input)
    return answer(new URL(input))
  }) as typeof fetch

  return { fetcher, requests }
}

function listedFolder(listing: StorageListing) {
  if (listing.status !== 'listed') throw new Error(`Not listed: ${listing.status}`)
  return listing
}

describe('openStorageFolder', () => {
  it('lists the folder holding a store at a virtual-hosted bucket, the store selected', async () => {
    const { fetcher, requests } = fakeFetch((url) =>
      url.pathname === '/' && url.searchParams.get('list-type') === '2'
        ? s3Page({
            prefix: 'SE_ISS/',
            folders: ['SE_ISS/human.sdata/', 'SE_ISS/mouse.sdata/'],
            files: [['SE_ISS/README.md', 1_234]],
          })
        : notFound(),
    )

    const listing = listedFolder(
      await openStorageFolder('https://atlas.bucket.test/SE_ISS/mouse.sdata', {
        fetcher,
      }),
    )

    expect(requests).toEqual([
      'https://atlas.bucket.test/?list-type=2&delimiter=%2F&prefix=SE_ISS%2F',
    ])
    expect(listing.selected).toBe('mouse.sdata')
    expect(listing.folder).toEqual({
      source: {
        kind: 'S3 listing',
        endpoint: 'https://atlas.bucket.test/',
        root: 'https://atlas.bucket.test/',
        bucket: 'atlas',
      },
      path: 'SE_ISS/',
      entries: [
        { name: 'human.sdata/' },
        { name: 'mouse.sdata/' },
        { name: 'README.md', size: 1_234 },
      ],
      truncated: false,
    })
    expect(storageUrl(listing.folder.source, 'SE_ISS/mouse.sdata/')).toBe(
      'https://atlas.bucket.test/SE_ISS/mouse.sdata/',
    )
  })

  it('lists the folder itself when the address ends in a slash', async () => {
    const { fetcher, requests } = fakeFetch(() =>
      s3Page({
        prefix: 'SE_ISS/mouse.sdata/',
        files: [['SE_ISS/mouse.sdata/.zgroup', 24]],
      }),
    )

    const listing = listedFolder(
      await openStorageFolder('https://atlas.bucket.test/SE_ISS/mouse.sdata/', {
        fetcher,
      }),
    )

    expect(requests).toEqual([
      'https://atlas.bucket.test/?list-type=2&delimiter=%2F&prefix=SE_ISS%2Fmouse.sdata%2F',
    ])
    expect(listing.selected).toBeUndefined()
    expect(listing.folder.entries).toEqual([{ name: '.zgroup', size: 24 }])
  })

  it('finds a path-style bucket after the host refuses as one', async () => {
    const { fetcher, requests } = fakeFetch((url) =>
      url.pathname === '/'
        ? accessDenied()
        : url.pathname === '/data'
          ? s3Page({ prefix: 'runs/', files: [['runs/a.h5ad', 10]] })
          : notFound(),
    )

    const listing = listedFolder(
      await openStorageFolder('https://s3.example.test/data/runs/a.h5ad', { fetcher }),
    )

    expect(requests).toEqual([
      'https://s3.example.test/?list-type=2&delimiter=%2F&prefix=data%2Fruns%2F',
      'https://s3.example.test/data?list-type=2&delimiter=%2F&prefix=runs%2F',
    ])
    expect(listing.folder.source).toEqual({
      kind: 'S3 listing',
      endpoint: 'https://s3.example.test/data',
      root: 'https://s3.example.test/data/',
      bucket: 'data',
    })
    expect(listing.selected).toBe('a.h5ad')
    expect(storageAddress(listing.folder.source, 'runs/a.h5ad')).toBe(
      'https://s3.example.test/data/runs/a.h5ad',
    )
  })

  it('says a bucket refuses to list, by the name its answer gives', async () => {
    // Both addressings are refused: the path-style one is an object read.
    const { fetcher, requests } = fakeFetch(() => accessDenied('webatlasdata1'))

    await expect(
      openStorageFolder('https://webatlasdata1.cog.test/SE_ISS/mouse.sdata/', {
        fetcher,
      }),
    ).resolves.toEqual({ status: 'denied', bucket: 'webatlasdata1' })
    // The index page is tried last, and answers no page.
    expect(requests).toHaveLength(3)
    expect(requests[2]).toBe('https://webatlasdata1.cog.test/SE_ISS/mouse.sdata/')
  })

  it('takes the host for the bucket of a refusal that names none', async () => {
    const { fetcher } = fakeFetch((url) =>
      url.pathname === '/' ? accessDenied() : notFound(),
    )

    await expect(
      openStorageFolder('https://my-bucket.s3.amazonaws.test/', { fetcher }),
    ).resolves.toEqual({ status: 'denied', bucket: 'my-bucket' })
  })

  it('does not take a 403 that is no S3 error for a refusing bucket', async () => {
    const { fetcher } = fakeFetch(
      () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }),
    )

    await expect(
      openStorageFolder('https://host.test/folder/', { fetcher }),
    ).resolves.toEqual({ status: 'unlisted' })
  })

  it('reads an index page where the host has no S3 listing', async () => {
    const { fetcher } = fakeFetch((url) =>
      url.searchParams.has('list-type')
        ? webPage()
        : url.pathname === '/pub/runs/'
          ? new Response(
              '<title>Index of /pub/runs/</title><a href="../">Parent</a><a href="a%20b/">a b/</a><a href="x.zip">x.zip</a>',
              { headers: { 'Content-Type': 'text/html' } },
            )
          : notFound(),
    )

    const listing = listedFolder(
      await openStorageFolder('https://ftp.test/pub/runs/x.zip', { fetcher }),
    )

    expect(listing.folder.source).toEqual({
      kind: 'index page',
      root: 'https://ftp.test/',
    })
    expect(listing.folder.path).toBe('pub/runs/')
    expect(listing.folder.entries.map((entry) => entry.name).sort()).toEqual([
      'a b/',
      'x.zip',
    ])
    expect(listing.selected).toBe('x.zip')
    expect(storageRootLabel(listing.folder.source)).toBe('ftp.test')
    // White space is escaped in the address the dataset field is given.
    expect(storageAddress(listing.folder.source, 'pub/runs/a b/')).toBe(
      'https://ftp.test/pub/runs/a%20b/',
    )
  })

  it('says a host lists nothing when it answers neither way', async () => {
    const { fetcher } = fakeFetch(webPage)

    await expect(
      openStorageFolder('https://example.test/data/file.h5ad?download=1', { fetcher }),
    ).resolves.toEqual({ status: 'unlisted' })
  })

  it('lists an S3 address at its own bucket, and writes its entries as S3 addresses', async () => {
    const { fetcher, requests } = fakeFetch(() =>
      s3Page({
        prefix: 'cell-census/',
        folders: ['cell-census/2025-11-08/'],
        files: [['cell-census/notes 100%.txt', 5]],
      }),
    )

    const listing = listedFolder(
      await openStorageFolder('s3://census-bucket/cell-census/', {
        fetcher,
        s3: { region: 'us-west-2' },
      }),
    )

    expect(requests).toEqual([
      'https://census-bucket.s3.us-west-2.amazonaws.com/?list-type=2&delimiter=%2F&prefix=cell-census%2F',
    ])
    const { source } = listing.folder
    expect(storageRootLabel(source)).toBe('census-bucket')
    expect(storageAddress(source, 'cell-census/notes 100%.txt')).toBe(
      's3://census-bucket/cell-census/notes%20100%25.txt',
    )
    expect(storageUrl(source, 'cell-census/2025-11-08/')).toBe(
      'https://census-bucket.s3.us-west-2.amazonaws.com/cell-census/2025-11-08/',
    )
  })

  it('lists a path-style S3 address at its endpoint', async () => {
    const { fetcher, requests } = fakeFetch(() => accessDenied())

    await expect(
      openStorageFolder('s3://webatlasdata1/SE_ISS/mouse.sdata/', {
        fetcher,
        s3: { endpoint: 'https://cog.sanger.test' },
      }),
    ).resolves.toEqual({ status: 'denied', bucket: 'webatlasdata1' })
    expect(requests).toEqual([
      'https://cog.sanger.test/webatlasdata1?list-type=2&delimiter=%2F&prefix=SE_ISS%2Fmouse.sdata%2F',
    ])
  })

  it('reads every page of a long listing', async () => {
    const { fetcher, requests } = fakeFetch((url) =>
      url.searchParams.get('continuation-token') === 'page 2'
        ? s3Page({ files: [['b.h5ad', 2]] })
        : s3Page({ files: [['a.h5ad', 1]], next: 'page 2' }),
    )

    const listing = listedFolder(
      await openStorageFolder('https://bucket.s3.test/', { fetcher }),
    )

    expect(requests[1]).toBe(
      'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=&continuation-token=page%202',
    )
    expect(listing.folder.entries).toEqual([
      { name: 'a.h5ad', size: 1 },
      { name: 'b.h5ad', size: 2 },
    ])
    expect(listing.folder.truncated).toBe(false)
  })

  it('lists a private bucket at its own route', async () => {
    grantS3Access(
      { bucket: 'private', settings: { endpoint: 'https://minio.test', style: 'path' } },
      { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
    )
    const { fetcher, requests } = fakeFetch(() =>
      s3Page({ prefix: 'runs/', files: [['runs/a.h5ad', 1]] }),
    )

    const listing = listedFolder(
      await openStorageFolder('https://minio.test/private/runs/a.h5ad', { fetcher }),
    )

    expect(requests).toEqual([
      'https://minio.test/private?list-type=2&delimiter=%2F&prefix=runs%2F',
    ])
    expect(listing.folder.source).toMatchObject({
      bucket: 'private',
      root: 'https://minio.test/private/',
    })
  })

  it('stops when its signal aborts', async () => {
    const controller = new AbortController()
    const fetcher = ((_input: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason)
        })
        controller.abort(new DOMException('Stopped', 'AbortError'))
      })) as typeof fetch

    await expect(
      openStorageFolder('https://bucket.s3.test/', {
        fetcher,
        signal: controller.signal,
      }),
    ).rejects.toThrow('Stopped')
  })
})

describe('listStorageFolder', () => {
  const source = {
    kind: 'S3 listing',
    endpoint: 'https://bucket.s3.test/',
    root: 'https://bucket.s3.test/',
    bucket: 'bucket',
  } as const

  it('lists another folder of a listed bucket', async () => {
    const { fetcher, requests } = fakeFetch(() =>
      s3Page({ prefix: 'a/b/', folders: ['a/b/c/'] }),
    )

    await expect(listStorageFolder(source, 'a/b/', { fetcher })).resolves.toEqual({
      source,
      path: 'a/b/',
      entries: [{ name: 'c/' }],
      truncated: false,
    })
    expect(requests).toEqual([
      'https://bucket.s3.test/?list-type=2&delimiter=%2F&prefix=a%2Fb%2F',
    ])
  })

  it('throws when a folder cannot be listed', async () => {
    const { fetcher } = fakeFetch(() => accessDenied('bucket'))

    await expect(listStorageFolder(source, 'a/', { fetcher })).rejects.toThrow(
      'bucket refused to list a/.',
    )
  })
})
