import {
  isS3Address,
  parseS3Address,
  s3HttpsUrl,
  type S3Settings,
} from '../utils/s3Address'
import { datasetFetch } from './datasetFetch'
import { readFolderListing } from './folderListing'
import { s3AccessFor } from './s3Access'
import { requestS3Listing } from './s3Listing'

// Browse Folder: the folder an address is in, as its host lists it. Nothing
// on the address says whether its host lists folders, so the listing is
// asked for: S3 ListObjectsV2 first, then an index page. An S3 address names
// its bucket and endpoint, so its listing is asked of that bucket alone. An
// HTTPS address could be a virtual-hosted bucket (the host is the bucket) or
// a path-style one (the first path segment is), so both are tried. A bucket
// that answers with an S3 error refusing access is a bucket whose policy
// allows reading objects but not listing them; its files still open by
// address.

export interface StorageEntry {
  // The child's name; a folder's ends in '/'.
  readonly name: string
  // Bytes, when the listing gives them (S3 does; index pages do not).
  readonly size?: number
}

export type StorageSource =
  | {
      readonly kind: 'S3 listing'
      // ListObjectsV2 is asked of this address.
      readonly endpoint: string
      // Keys are read under this address, which ends in '/'.
      readonly root: string
      readonly bucket: string
      // The bucket was named by an S3 address read with these settings, so
      // its entries are written as S3 addresses too.
      readonly s3?: S3Settings
    }
  | {
      readonly kind: 'index page'
      // The origin, ending in '/'.
      readonly root: string
    }

export interface StorageFolder {
  readonly source: StorageSource
  // The folder's path under the source's root: '' for the root, else ending
  // in '/'.
  readonly path: string
  readonly entries: readonly StorageEntry[]
  // The host has more entries than were read.
  readonly truncated: boolean
}

export type StorageListing =
  | {
      readonly status: 'listed'
      readonly folder: StorageFolder
      // The entry the address named, when it named one in the folder rather
      // than the folder itself.
      readonly selected?: string
    }
  // The host is an S3 bucket that refuses to list.
  | { readonly status: 'denied'; readonly bucket: string | null }
  // The host gives neither an S3 listing nor an index page the browser can
  // read.
  | { readonly status: 'unlisted' }

export interface StorageListingOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}

export interface OpenStorageFolderOptions extends StorageListingOptions {
  // The endpoint settings of an S3 address.
  readonly s3?: S3Settings
}

interface S3Candidate {
  readonly endpoint: string
  readonly root: string
  readonly bucket: string
  // The address's key under the root.
  readonly key: string
}

// Lists the folder the address names (one ending in '/') or the folder that
// holds the file or folder it names. Throws when the address cannot be read
// as one, or when `signal` aborts.
export async function openStorageFolder(
  address: string,
  options: OpenStorageFolderOptions = {},
): Promise<StorageListing> {
  const fetcher = options.fetcher ?? datasetFetch
  const listingOptions = options.signal === undefined ? {} : { signal: options.signal }
  const text = withoutQueryOrFragment(address.trim())

  if (isS3Address(text)) {
    const settings = options.s3 ?? {}
    const location = parseS3Address(text)
    const root = s3HttpsUrl({ bucket: location.bucket, key: '', keyText: '' }, settings)
    const source = {
      kind: 'S3 listing',
      endpoint: bucketEndpoint(root),
      root,
      bucket: location.bucket,
      s3: settings,
    } as const
    const { path, selected } = folderOf(location.key)
    const response = await requestS3Listing(
      fetcher,
      source.endpoint,
      path,
      listingOptions,
    )

    if (response === null) return { status: 'unlisted' }
    if (response.kind === 'denied') {
      return { status: 'denied', bucket: response.bucket ?? location.bucket }
    }

    return listed({ source, path, ...response }, selected)
  }

  const url = new URL(text)

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { status: 'unlisted' }
  }

  let deniedBucket: string | null | undefined

  for (const candidate of s3Candidates(url)) {
    const { path, selected } = folderOf(candidate.key)
    const response = await requestS3Listing(
      fetcher,
      candidate.endpoint,
      path,
      listingOptions,
    )

    if (response?.kind === 'listed') {
      const source = {
        kind: 'S3 listing',
        endpoint: candidate.endpoint,
        root: candidate.root,
        bucket: candidate.bucket,
      } as const
      return listed({ source, path, ...response }, selected)
    }

    if (response?.kind === 'denied' && deniedBucket === undefined) {
      deniedBucket = response.bucket ?? candidate.bucket
    }
  }

  const { path, selected } = folderOf(decodePath(url.pathname.replace(/^\/+/, '')))
  const source = { kind: 'index page', root: `${url.origin}/` } as const
  const listing = await readFolderListing(storageAddress(source, path), {
    fetcher,
    ...listingOptions,
  })

  if (listing !== null) {
    return listed(
      {
        source,
        path,
        folders: [],
        files: Array.from(listing.names, (name) => ({ name })),
        truncated: false,
      },
      selected,
    )
  }

  return deniedBucket === undefined
    ? { status: 'unlisted' }
    : { status: 'denied', bucket: deniedBucket }
}

// Another folder of a source that has listed one. Throws when it cannot be
// listed.
export async function listStorageFolder(
  source: StorageSource,
  path: string,
  options: StorageListingOptions = {},
): Promise<StorageFolder> {
  const fetcher = options.fetcher ?? datasetFetch
  const listingOptions = options.signal === undefined ? {} : { signal: options.signal }

  if (source.kind === 'S3 listing') {
    const response = await requestS3Listing(
      fetcher,
      source.endpoint,
      path,
      listingOptions,
    )

    if (response?.kind === 'listed') return folderFrom({ source, path, ...response })

    throw new Error(
      response?.kind === 'denied'
        ? `${source.bucket} refused to list ${path === '' ? 'its top folder' : path}.`
        : `The listing of ${path === '' ? 'the top folder' : path} could not be read.`,
    )
  }

  const listing = await readFolderListing(storageAddress(source, path), {
    fetcher,
    ...listingOptions,
  })

  if (listing === null) {
    throw new Error(
      `The index page of ${path === '' ? 'the top folder' : path} could not be read.`,
    )
  }

  return folderFrom({
    source,
    path,
    folders: [],
    files: Array.from(listing.names, (name) => ({ name })),
    truncated: false,
  })
}

// The address of a path under the source's root, as the dataset field takes
// it: an S3 address for a bucket named by one, otherwise HTTPS.
export function storageAddress(source: StorageSource, path: string): string {
  const escaped = escapeKey(path)

  if (source.kind === 'S3 listing' && source.s3 !== undefined) {
    return `s3://${source.bucket}/${escaped}`
  }

  return storageUrl(source, path)
}

// The HTTPS address a path under the source's root is read at, which the
// structure readers take.
export function storageUrl(source: StorageSource, path: string): string {
  return `${source.root}${escapeKey(path)}`
}

// What the root is called: the bucket, or the host of an index page.
export function storageRootLabel(source: StorageSource): string {
  return source.kind === 'S3 listing' ? source.bucket : new URL(source.root).host
}

function listed(
  parts: Parameters<typeof folderFrom>[0],
  selected: string | undefined,
): StorageListing {
  const folder = folderFrom(parts)
  return selected === undefined
    ? { status: 'listed', folder }
    : { status: 'listed', folder, selected }
}

function folderFrom({
  source,
  path,
  folders,
  files,
  truncated,
}: {
  readonly source: StorageSource
  readonly path: string
  readonly folders: readonly string[]
  readonly files: readonly StorageEntry[]
  readonly truncated: boolean
}): StorageFolder {
  return {
    source,
    path,
    entries: [...folders.map((name) => ({ name: `${name}/` })), ...files],
    truncated,
  }
}

// A private bucket's listing is its own route (s3Access.ts), whose addressing
// is known; another bucket's is guessed, virtual-hosted first.
function s3Candidates(url: URL): readonly S3Candidate[] {
  const href = `${url.origin}${url.pathname}`
  const grant = s3AccessFor(href)?.grant

  if (grant !== undefined) {
    return [
      {
        endpoint: bucketEndpoint(grant.root),
        root: grant.root,
        bucket: grant.bucket,
        key: decodePath(href.slice(grant.root.length)),
      },
    ]
  }

  const key = decodePath(url.pathname.replace(/^\/+/, ''))
  const [bucket = '', ...bucketKey] = key.split('/')
  const hostBucket = url.hostname.split('.')[0] ?? url.hostname

  return [
    { endpoint: `${url.origin}/`, root: `${url.origin}/`, bucket: hostBucket, key },
    ...(bucket === ''
      ? []
      : [
          {
            endpoint: `${url.origin}/${encodeURIComponent(bucket)}`,
            root: `${url.origin}/${encodeURIComponent(bucket)}/`,
            bucket,
            key: bucketKey.join('/'),
          },
        ]),
  ]
}

// A virtual-hosted bucket lists at its root, a path-style one at its path.
function bucketEndpoint(root: string): string {
  return new URL(root).pathname === '/' ? root : root.slice(0, -1)
}

// The folder a key names (one ending in '/', or the root) or holds the key's
// last segment, which is then `selected`.
function folderOf(key: string): { readonly path: string; readonly selected?: string } {
  if (key === '' || key.endsWith('/')) return { path: key }

  const slash = key.lastIndexOf('/')
  return { path: key.slice(0, slash + 1), selected: key.slice(slash + 1) }
}

function withoutQueryOrFragment(address: string): string {
  return address.replace(/[?#].*$/s, '')
}

// A key as an address writes it: the characters that would end the path or
// be read as escapes are escaped, and so is white space.
function escapeKey(key: string): string {
  return key.replace(/[%#?\s]/g, (character) => encodeURIComponent(character))
}

// A path with a stray `%`, such as `100%.zarr`, is kept as written.
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
