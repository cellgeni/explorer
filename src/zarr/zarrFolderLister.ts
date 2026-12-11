import { datasetFetch } from '../data/datasetFetch'
import { readFolderListing } from '../data/folderListing'
import { requestS3Listing, type ListedFile } from '../data/s3Listing'
import { s3AccessFor } from '../data/s3Access'
import { s3BucketRootOf } from '../utils/s3Address'
import { urlSafeStoreKey } from './zarrStores'

// Zarr has no listing of its own, and plain HTTP has none either, so stores
// without consolidated metadata name only some children in their attributes.
// Many hosts list folders anyway: an S3 bucket that allows ListObjectsV2, or a
// server with index pages. This lists a store's folders where the host does.

export type FolderListingKind = 'S3 listing' | 'index page'
export type { ListedFile }

export interface FolderEntries {
  // Child folder names, without a trailing '/'.
  readonly folders: readonly string[]
  readonly files: readonly ListedFile[]
  // More children than the pages read (an S3 listing of a large folder).
  readonly truncated?: true
}

export interface ZarrFolderLister {
  // The folder's children, or null when the host offers no listing. `path` is
  // relative to the store root, without leading or trailing '/'.
  list(path: string): Promise<FolderEntries | null>
  // The listing used, once the first list() has settled it.
  kind(): FolderListingKind | null
}

const MAX_S3_LISTING_PAGES = 20

// The kind of listing is settled on first use: S3 ListObjectsV2, then an
// index page. A bucket is listed at its root: a private bucket's grant and a
// store opened by an S3 address know it; for another address it is tried at
// a virtual-hosted bucket (the host is the bucket), then at a path-style one
// (the first path segment is).
export function createZarrFolderLister(
  rootUrl: string,
  fetcher: typeof fetch | undefined,
): ZarrFolderLister {
  const root = new URL(rootUrl)
  const rootPath = root.pathname.replace(/\/+$/, '')
  const rootKey = decodePath(rootPath.replace(/^\/+/, ''))
  const [bucket = '', ...bucketKey] = rootKey.split('/')
  const fetchFn = fetcher ?? datasetFetch
  // A private bucket's listing is its own route (s3Access.ts); a public
  // bucket's is at the root its S3 address's settings build.
  const bucketRoot = s3AccessFor(rootUrl)?.grant.root ?? s3BucketRootOf(rootUrl)
  const s3Endpoints: readonly S3Endpoint[] =
    bucketRoot !== undefined
      ? [
          {
            url:
              new URL(bucketRoot).pathname === '/' ? bucketRoot : bucketRoot.slice(0, -1),
            prefix: decodePath(
              `${rootUrl.replace(/\/+$/, '')}/`
                .slice(bucketRoot.length)
                .replace(/\/+$/, ''),
            ),
          },
        ]
      : [
          { url: `${root.origin}/`, prefix: rootKey },
          ...(bucket === ''
            ? []
            : [
                {
                  url: `${root.origin}/${encodeURIComponent(bucket)}`,
                  prefix: bucketKey.join('/'),
                },
              ]),
        ]
  type Mode =
    | { readonly kind: 'S3 listing'; readonly endpoint: S3Endpoint }
    | { readonly kind: 'index page' }
  let settled: Promise<Mode | null> | undefined
  let settledKind: FolderListingKind | null = null

  const listS3 = (endpoint: S3Endpoint, path: string) =>
    listS3Folder(fetchFn, endpoint.url, joinKey(endpoint.prefix, path))
  const listIndexPage = async (path: string): Promise<FolderEntries | null> => {
    const folder = path === '' ? `${rootPath}/` : `${rootPath}/${urlSafeStoreKey(path)}/`
    const listing = await readFolderListing(`${root.origin}${folder}`, {
      fetcher: fetchFn,
    })

    if (listing === null) {
      return null
    }

    const names = Array.from(listing.names)
    return {
      folders: names
        .filter((name) => name.endsWith('/'))
        .map((name) => name.slice(0, -1)),
      files: names.filter((name) => !name.endsWith('/')).map((name) => ({ name })),
    }
  }
  const listWith = (mode: Mode, path: string) =>
    mode.kind === 'S3 listing' ? listS3(mode.endpoint, path) : listIndexPage(path)

  // Tries each listing on the first folder asked for.
  async function firstListing(
    path: string,
  ): Promise<{ readonly mode: Mode | null; readonly entries: FolderEntries | null }> {
    for (const endpoint of s3Endpoints) {
      const entries = await listS3(endpoint, path)

      if (entries !== null) {
        return { mode: { kind: 'S3 listing', endpoint }, entries }
      }
    }

    const entries = await listIndexPage(path)
    return { mode: entries === null ? null : { kind: 'index page' }, entries }
  }

  return {
    async list(path) {
      if (settled === undefined) {
        const first = firstListing(path)
        settled = first.then(({ mode }) => mode)
        const { mode, entries } = await first
        settledKind = mode?.kind ?? null
        return entries
      }

      const mode = await settled
      return mode === null ? null : listWith(mode, path)
    },
    kind() {
      return settledKind
    },
  }
}

interface S3Endpoint {
  readonly url: string
  // The store's key prefix in the bucket, without a trailing '/'.
  readonly prefix: string
}

// The S3 prefix of a folder, ending in '/', or '' for the bucket's root.
function joinKey(prefix: string, path: string): string {
  const key = [prefix, path].filter((part) => part.length > 0).join('/')
  return key === '' ? '' : `${key}/`
}

// Child folders and files under `prefix` (which ends in '/'), or null when
// the endpoint does not answer with an S3 ListBucketResult.
async function listS3Folder(
  fetcher: typeof fetch,
  endpointUrl: string,
  prefix: string,
): Promise<FolderEntries | null> {
  const response = await requestS3Listing(fetcher, endpointUrl, prefix, {
    maxPages: MAX_S3_LISTING_PAGES,
  })
  return response?.kind === 'listed'
    ? {
        folders: response.folders,
        files: response.files,
        ...(response.truncated ? { truncated: true } : {}),
      }
    : null
}

// A store address with a stray `%`, such as `100%.zarr`, keeps its path as
// written rather than throwing; the store's own reads accept it.
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
