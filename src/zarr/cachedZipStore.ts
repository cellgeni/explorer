import { datasetFetch } from '../data/datasetFetch'
import { ZipFileStore } from '@zarrita/storage'
import { fetchHead, readRangeReply } from '../data/hostResponses'
import { fetchWithRetry } from '../data/fetchRetry'
import { ZipArchiveError } from '../data/zipArchive'
import {
  byteRangeFileVersion,
  defaultPersistentByteRangeCache,
  fetchByteRangeWithCache,
  responseValidator,
  ZARR_ZIP_CACHE_NAMESPACE,
  type PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'

// Zipped Zarr stores read over HTTP byte ranges. Ranges go through the
// persistent byte-range cache, so reopening a dataset reuses the zip central
// directory and chunks already fetched.
export function cachedZipFileStoreFromUrl(url: string): ZipFileStore {
  const reader = new CachedHttpRangeReader(url, defaultPersistentByteRangeCache())

  return new ZipFileStore(reader, {
    transformEntries: (entries) => {
      reader.noteEntries(entries)
      return entries
    },
  })
}

// A zipped store read over byte ranges with `fetcher`, without the
// persistent cache.
export function uncachedZipFileStore(url: string, fetcher: typeof fetch): ZipFileStore {
  const reader = new CachedHttpRangeReader(url, null, fetcher)

  return new ZipFileStore(reader, {
    transformEntries: (entries) => {
      reader.noteEntries(entries)
      return entries
    },
  })
}

export interface ZipStoreWithEntries {
  readonly store: ZipFileStore
  // Every entry path in the zip, without a leading slash.
  readonly entryNames: readonly string[]
  // Where an entry is in the zip, for readers that fetch many entries in one
  // range (Atera's transcript scan); undefined for an entry not listed.
  readonly entryPlace: (name: string) => ZipEntryPlace | undefined
  // The zip's version, as the byte-range cache names it (byteRangeFileVersion).
  readonly version: () => Promise<string>
}

// An entry's local header offset in the zip, the length of its name, its
// size in the zip, and whether it is stored (not compressed by the zip).
export interface ZipEntryPlace {
  readonly offset: number
  readonly nameLength: number
  readonly compressedSize: number
  readonly stored: boolean
}

// Opens a zipped store and lists its entries, for stores without consolidated
// metadata whose layout has to be discovered from the zip directory.
export async function cachedZipFileStoreWithEntries(
  url: string,
  fetcher?: typeof fetch,
): Promise<ZipStoreWithEntries> {
  let entryNames: readonly string[] = []
  let listed: Readonly<Record<string, unknown>> = {}
  const reader = new CachedHttpRangeReader(
    url,
    defaultPersistentByteRangeCache(),
    fetcher,
  )
  const store = new ZipFileStore(reader, {
    transformEntries: (entries) => {
      reader.noteEntries(entries)
      entryNames = Object.keys(entries)
      listed = entries
      return entries
    },
  })

  // Any lookup waits for the central directory, which fills entryNames.
  await store.has('/.zgroup')
  return {
    store,
    entryNames,
    entryPlace: (name) =>
      Object.hasOwn(listed, name) ? zipEntryPlace(listed[name]) : undefined,
    version: () => reader.version(),
  }
}

// An entry's local header is 30 bytes, followed by its name and extra field,
// then its data.
const LOCAL_HEADER_BYTES = 30
// Room read past an entry's name for its local extra field, which may differ
// from the central directory's (zipArchive.ts reads the same).
const LOCAL_EXTRA_ALLOWANCE_BYTES = 1024
// An entry is read with its local header only up to this size. unzipit reads
// the header first, to find where the data starts, and then the data, a round
// trip after it. Asked for the header of an entry the directory lists, the
// reader reads the header and the data together: it is the whole entry that is
// read next in nearly every case (a zarr chunk file, a metadata file). A
// larger entry, such as a shard read in parts, keeps the two reads.
const MAX_ENTRY_READ_WITH_HEADER_BYTES = 4 * 1024 * 1024
// Entries read together with their headers whose data is yet to be asked for,
// and the bytes they hold.
const MAX_WAITING_ENTRIES = 16
const MAX_WAITING_BYTES = 16 * 1024 * 1024

// Files that are read in parts, a footer and then column chunks or tiles, by
// range, so that reading one whole at its first read would fetch what is not
// wanted. Their headers are read as they were.
const READ_IN_PARTS_NAME = /\.(?:parquet|tiff?|png|jpe?g|h5|hdf5|zip)$/i

// What an entry of the zip's directory says of its place in the file.
interface ListedEntry {
  readonly nameLength: number
  readonly compressedSize: number
}

// Bytes read ahead of the read that asks for them: `start` to `end`.
interface ReadAhead {
  readonly start: number
  readonly bytes: Uint8Array<ArrayBuffer>
}

interface ZipFileHead {
  readonly byteLength: number
  // The zip's version in the byte-range cache, from the same HEAD response.
  readonly version: string
}

export class CachedHttpRangeReader {
  private head: ZipFileHead | undefined
  // The entries of the zip's directory by the offset of their local headers.
  private readonly entries = new Map<number, ListedEntry>()
  private readonly readAhead: ReadAhead[] = []

  constructor(
    readonly url: string,
    private readonly cache: PersistentByteRangeCache | null,
    private readonly fetcher: typeof fetch = datasetFetch,
  ) {}

  async getLength(): Promise<number> {
    return (await this.readHead()).byteLength
  }

  async version(): Promise<string> {
    return (await this.readHead()).version
  }

  // Notes the entries of the zip's directory (`ZipInfo.entries`, from unzipit),
  // so that an entry's header is read together with its data. Entries the
  // reader cannot place are left as they are.
  noteEntries(entries: Readonly<Record<string, unknown>>): void {
    for (const entry of Object.values(entries)) {
      const listed = listedEntry(entry)

      if (listed !== undefined) {
        this.entries.set(listed.offset, listed.entry)
      }
    }
  }

  async read(offset: number, size: number): Promise<Uint8Array<ArrayBuffer>> {
    if (size === 0) {
      return new Uint8Array(0)
    }

    // unzipit reads the length before any range, so this makes no request.
    const { byteLength, version } = await this.readHead()
    const bytes = await fetchByteRangeWithCache({
      cache: this.cache,
      namespace: ZARR_ZIP_CACHE_NAMESPACE,
      url: this.url,
      version,
      start: offset,
      end: offset + size,
      fileByteLength: byteLength,
      fetchRange: async () =>
        this.takeReadAhead(offset, size) ??
        (await this.fetchRange(offset, size, byteLength)),
    })

    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy
  }

  // Reads `size` bytes at `offset` from the zip. The read of a listed entry's
  // local header reaches on to the end of its data, and the bytes after the
  // header wait for the read of the data (takeReadAhead). Reads of the cache
  // come first, so a header the cache holds is read as before.
  private async fetchRange(
    offset: number,
    size: number,
    byteLength: number,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const entry = size === LOCAL_HEADER_BYTES ? this.entries.get(offset) : undefined
    const end =
      entry === undefined ||
      entry.compressedSize === 0 ||
      entry.compressedSize > MAX_ENTRY_READ_WITH_HEADER_BYTES
        ? offset + size
        : Math.min(
            byteLength,
            offset +
              LOCAL_HEADER_BYTES +
              entry.nameLength +
              LOCAL_EXTRA_ALLOWANCE_BYTES +
              entry.compressedSize,
          )
    // Chromium's HTTP cache lets one Range request to a URL through at a
    // time, so without no-store every read of the zip (image tiles, table
    // chunks, shapes) waits behind the one in flight. The persistent
    // cache above keeps the ranges instead.
    const response = await fetchWithRetry(
      this.url,
      {
        cache: 'no-store',
        headers: {
          Range: `bytes=${offset}-${end - 1}`,
        },
      },
      { fetcher: this.fetcher },
    )

    // A host that ignores Range answers 200 with the whole zip, so
    // anything but 206 is refused unread, and a reply longer than asked
    // for is cancelled rather than downloaded.
    const bytes = await readRangeReply(response, {
      url: this.url,
      start: offset,
      end,
    })

    if (end > offset + size) {
      this.keepReadAhead(offset, bytes)
    }

    return bytes.subarray(0, size)
  }

  // Keeps an entry's header and what was read after it, for the read of its
  // data and for reads of the header again, as each read of a part of a stored
  // entry makes.
  private keepReadAhead(offset: number, bytes: Uint8Array<ArrayBuffer>): void {
    this.readAhead.push({ start: offset, bytes })

    while (
      this.readAhead.length > MAX_WAITING_ENTRIES ||
      (this.readAhead.length > 1 &&
        this.readAhead.reduce((sum, ahead) => sum + ahead.bytes.byteLength, 0) >
          MAX_WAITING_BYTES)
    ) {
      this.readAhead.shift()
    }
  }

  // The bytes of a read that an earlier read of a header has covered, which
  // the read of the entry's data is: dropped once the entry has been read to
  // its end, but kept for reads of a part.
  private takeReadAhead(
    offset: number,
    size: number,
  ): Uint8Array<ArrayBuffer> | undefined {
    const index = this.readAhead.findIndex(
      (ahead) =>
        offset >= ahead.start && offset + size <= ahead.start + ahead.bytes.byteLength,
    )
    const ahead = this.readAhead[index]

    if (ahead === undefined) {
      return undefined
    }

    // The data is the last of what was read ahead, up to the allowance: a read
    // that leaves the entry's tail behind is of a part of it.
    const bytes = ahead.bytes.subarray(offset - ahead.start, offset - ahead.start + size)

    if (
      offset + size >=
      ahead.start + ahead.bytes.byteLength - LOCAL_EXTRA_ALLOWANCE_BYTES
    ) {
      this.readAhead.splice(index, 1)
    }

    return bytes
  }

  private async readHead(): Promise<ZipFileHead> {
    if (this.head !== undefined) {
      return this.head
    }

    // fetchHead reads the first byte instead on hosts that answer GET but not
    // HEAD, such as GET-only CORS buckets and presigned URLs.
    const response = await fetchHead(this.fetcher, this.url)

    if (!response.ok) {
      throw new ZipArchiveError(this.url, `HEAD returned HTTP ${response.status}.`)
    }

    const length = response.headers.get('content-length')
    const byteLength = length === null ? Number.NaN : Number(length)

    // Without the size the zip's directory, at its end, cannot be found.
    if (!Number.isFinite(byteLength) || byteLength <= 0) {
      throw new ZipArchiveError(this.url, 'the host did not send the file size.')
    }

    this.head = {
      byteLength,
      version: byteRangeFileVersion(byteLength, responseValidator(response.headers)),
    }
    return this.head
  }
}

// unzipit's entry, read as listedEntry reads it; ZIP method 0 is stored.
export function zipEntryPlace(value: unknown): ZipEntryPlace | undefined {
  const entry = value as {
    readonly compressedSize?: unknown
    readonly compressionMethod?: unknown
    readonly nameBytes?: unknown
    readonly encrypted?: unknown
    readonly _rawEntry?: { readonly relativeOffsetOfLocalHeader?: unknown }
  } | null
  const offset = entry?._rawEntry?.relativeOffsetOfLocalHeader

  if (
    entry === null ||
    typeof offset !== 'number' ||
    typeof entry.compressedSize !== 'number' ||
    !(entry.nameBytes instanceof Uint8Array) ||
    entry.encrypted === true
  ) {
    return undefined
  }

  return {
    offset,
    nameLength: entry.nameBytes.byteLength,
    compressedSize: entry.compressedSize,
    stored: entry.compressionMethod === 0,
  }
}

// An entry of unzipit's directory: where its local header starts, and its
// sizes, when it has them. The offset is in a private field, which zarrita's
// ZipFileStore reads too.
function listedEntry(
  value: unknown,
): { readonly offset: number; readonly entry: ListedEntry } | undefined {
  const entry = value as {
    readonly name?: unknown
    readonly compressedSize?: unknown
    readonly nameBytes?: unknown
    readonly encrypted?: unknown
    readonly _rawEntry?: { readonly relativeOffsetOfLocalHeader?: unknown }
  } | null
  const offset = entry?._rawEntry?.relativeOffsetOfLocalHeader

  if (
    entry === null ||
    typeof offset !== 'number' ||
    typeof entry.name !== 'string' ||
    READ_IN_PARTS_NAME.test(entry.name) ||
    typeof entry.compressedSize !== 'number' ||
    !(entry.nameBytes instanceof Uint8Array) ||
    entry.encrypted === true
  ) {
    return undefined
  }

  return {
    offset,
    entry: {
      nameLength: entry.nameBytes.byteLength,
      compressedSize: entry.compressedSize,
    },
  }
}
