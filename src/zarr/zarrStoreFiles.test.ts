import { describe, expect, it } from 'vitest'
import { listStoreFolder, withListedFolder, canListStoreFiles } from './zarrStoreFiles'
import {
  DEFAULT_MAX_STRUCTURE_NODES,
  readZarrStructure,
  type ZarrStructure,
  type ZarrStructureNode,
} from './zarrStructure'

const ORIGIN = 'https://sdata.test'
const STORE = `${ORIGIN}/sample.zarr`

// A consolidated SpatialData store: shapes and points elements whose Parquet
// files the metadata does not list.
const CONSOLIDATED = {
  zarr_consolidated_format: 1,
  metadata: {
    '.zgroup': { zarr_format: 2 },
    'points/.zgroup': { zarr_format: 2 },
    'points/transcripts/.zgroup': { zarr_format: 2 },
    'points/transcripts/.zattrs': { 'encoding-type': 'ngff:points' },
    'shapes/.zgroup': { zarr_format: 2 },
    'shapes/cells/.zgroup': { zarr_format: 2 },
    'shapes/cells/.zattrs': { 'encoding-type': 'ngff:shapes' },
  },
}

// Object keys and their sizes, as the host holds them.
const KEYS: Readonly<Record<string, number>> = {
  'sample.zarr/.zmetadata': 900,
  'sample.zarr/.zgroup': 20,
  'sample.zarr/points/.zgroup': 20,
  'sample.zarr/points/transcripts/.zgroup': 20,
  'sample.zarr/points/transcripts/.zattrs': 40,
  'sample.zarr/points/transcripts/points.parquet/part.0.parquet': 1_000,
  'sample.zarr/points/transcripts/points.parquet/part.1.parquet': 2_000,
  'sample.zarr/points/transcripts/points.parquet/part.10.parquet': 3_000,
  'sample.zarr/shapes/.zgroup': 20,
  'sample.zarr/shapes/cells/.zgroup': 20,
  'sample.zarr/shapes/cells/.zattrs': 40,
  'sample.zarr/shapes/cells/shapes.parquet': 1_492,
}

interface HostOptions {
  // Answers ListObjectsV2 like an S3 bucket at the origin.
  readonly s3?: boolean
}

// A host holding KEYS: the consolidated metadata, optionally a bucket listing.
// Each request's path and query go to `requests`.
function host(requests: string[], options: HostOptions = {}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    requests.push(`${url.pathname}${url.search}`)

    if (url.searchParams.get('list-type') === '2') {
      if (options.s3 !== true) {
        return new Response(null, { status: 403 })
      }

      const prefix = url.searchParams.get('prefix') ?? ''
      const rest = Object.entries(KEYS)
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, size]) => [key.slice(prefix.length), size] as const)
      const folders = new Set(
        rest.filter(([name]) => name.includes('/')).map(([name]) => name.split('/')[0]),
      )
      return new Response(
        `<ListBucketResult>${[
          ...Array.from(
            folders,
            (name) =>
              `<CommonPrefixes><Prefix>${prefix}${name}/</Prefix></CommonPrefixes>`,
          ),
          ...rest
            .filter(([name]) => !name.includes('/'))
            .map(
              ([name, size]) =>
                `<Contents><Key>${prefix}${name}</Key><Size>${size}</Size></Contents>`,
            ),
        ].join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`,
      )
    }

    return url.pathname === '/sample.zarr/.zmetadata'
      ? new Response(JSON.stringify(CONSOLIDATED))
      : new Response(null, { status: 404 })
  }) as typeof fetch
}

function find(node: ZarrStructureNode, path: string): ZarrStructureNode | undefined {
  if (node.path === path) return node

  for (const child of node.children) {
    const found = find(child, path)
    if (found !== undefined) return found
  }

  return undefined
}

const names = (node: ZarrStructureNode | undefined) =>
  node?.children.map((child) => `${child.name} (${child.kind})`)

async function readStore(requests: string[], options?: HostOptions) {
  return readZarrStructure(STORE, { fetcher: host(requests, options) })
}

describe('files of a consolidated store', () => {
  it('lists none until a folder is asked for', async () => {
    const requests: string[] = []
    const structure = await readStore(requests, { s3: true })

    expect(structure.source).toBe('consolidated')
    expect(canListStoreFiles(structure)).toBe(true)
    expect(structure.fileCount).toBe(0)
    expect(requests.filter((request) => request.includes('list-type'))).toEqual([])
  })

  it('adds the files and folders of a listed group, with their sizes', async () => {
    const requests: string[] = []
    const fetcher = host(requests, { s3: true })
    const structure = await readStore(requests, { s3: true })
    requests.length = 0

    const listing = await listStoreFolder(structure, 'shapes/cells', { fetcher })
    const listed = withListedFolder(structure, 'shapes/cells', listing!)

    // One request, for this folder only; the zarr files are left out.
    expect(requests).toEqual([
      '/?list-type=2&delimiter=%2F&prefix=sample.zarr%2Fshapes%2Fcells%2F',
    ])
    const cells = find(listed.root, 'shapes/cells')
    expect(names(cells)).toEqual(['shapes.parquet (file)'])
    expect(cells?.children[0]).toMatchObject({
      path: 'shapes/cells/shapes.parquet',
      storedBytes: 1_492,
    })
    expect(cells?.listed).toBe(true)
    expect(listed).toMatchObject({ fileCount: 1, listing: 'S3 listing' })
    // The structure it was made from is as it was.
    expect(structure.fileCount).toBe(0)
    expect(find(structure.root, 'shapes/cells')?.children).toEqual([])
  })

  it('finds a points element’s parts folder, then its parts in natural order', async () => {
    const requests: string[] = []
    const fetcher = host(requests, { s3: true })
    const structure = await readStore(requests, { s3: true })

    let listed = withListedFolder(
      structure,
      'points/transcripts',
      (await listStoreFolder(structure, 'points/transcripts', { fetcher }))!,
    )
    expect(names(find(listed.root, 'points/transcripts'))).toEqual([
      'points.parquet (folder)',
    ])

    listed = withListedFolder(
      listed,
      'points/transcripts/points.parquet',
      (await listStoreFolder(structure, 'points/transcripts/points.parquet', {
        fetcher,
      }))!,
    )
    expect(names(find(listed.root, 'points/transcripts/points.parquet'))).toEqual([
      'part.0.parquet (file)',
      'part.1.parquet (file)',
      'part.10.parquet (file)',
    ])
    expect(listed.fileCount).toBe(3)
  })

  it('asks a host without a listing once, then not at all', async () => {
    const requests: string[] = []
    const fetcher = host(requests)
    const structure = await readStore(requests)
    requests.length = 0

    expect(await listStoreFolder(structure, 'shapes/cells', { fetcher })).toBeNull()
    // The first folder settles the kind: both S3 forms and an index page.
    expect(requests.length).toBeLessThanOrEqual(3)

    requests.length = 0
    expect(await listStoreFolder(structure, 'points/transcripts', { fetcher })).toBeNull()
    expect(requests).toEqual([])
  })

  it('does not list the other kinds of structure', async () => {
    const walked: ZarrStructure = { ...(await readStore([])), source: 'walked' }
    expect(canListStoreFiles(walked)).toBe(false)
    expect(canListStoreFiles({ ...walked, source: 'zip' })).toBe(false)
    expect(canListStoreFiles({ ...walked, source: 'icechunk' })).toBe(false)
  })

  it('keeps what the tree already holds, and leaves out the store’s own files', async () => {
    const structure = await readStore([], { s3: true })
    const listed = withListedFolder(structure, 'points', {
      kind: 'S3 listing',
      entries: {
        folders: ['transcripts', 'extra'],
        files: [{ name: '.zgroup', size: 20 }, { name: 'notes.txt' }],
      },
    })

    expect(names(find(listed.root, 'points'))).toEqual([
      'transcripts (group)',
      'extra (folder)',
      'notes.txt (file)',
    ])
    expect(find(listed.root, 'points/notes.txt')).not.toHaveProperty('storedBytes')
    expect(find(listed.root, 'points/transcripts')?.kind).toBe('group')
  })

  it('stops adding past the node limit and says the tree is cut', async () => {
    const structure = await readStore([], { s3: true })
    const files = Array.from({ length: DEFAULT_MAX_STRUCTURE_NODES + 5 }, (_, index) => ({
      name: `part.${index}.parquet`,
    }))
    const listed = withListedFolder(structure, 'points/transcripts', {
      kind: 'S3 listing',
      entries: { folders: [], files },
    })

    expect(find(listed.root, 'points/transcripts')?.children).toHaveLength(
      DEFAULT_MAX_STRUCTURE_NODES,
    )
    expect(listed).toMatchObject({
      truncated: true,
      fileCount: DEFAULT_MAX_STRUCTURE_NODES,
    })
  })

  it('leaves the structure alone for a path it does not hold', async () => {
    const structure = await readStore([], { s3: true })

    expect(
      withListedFolder(structure, 'images/he', {
        kind: 'S3 listing',
        entries: { folders: [], files: [{ name: 'a.txt' }] },
      }),
    ).toBe(structure)
  })
})
