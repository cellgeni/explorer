// Reads single entries from a large zip over HTTP: the central directory
// from the archive's tail (ZIP64 too), then one entry's bytes in one ranged
// request, streamed through DecompressionStream when deflated. Ranges skip
// the HTTP cache: Chromium serialises requests that share a URL's cache
// entry, and every file of a zipped run is one URL. Used for
// MERSCOPE `.vzg` archives (11-23 GB), whose image pyramids are deflated
// entries of up to a few hundred MB. A deflate stream cannot be read from the
// middle, so an entry is always read whole.

import {
  checkRangeReply,
  fetchHead,
  RangeReplyError,
  readRangeReply,
} from './hostResponses'
import { fetchWithRetry } from './fetchRetry'
import { responseValidator } from './persistentByteRangeCache'

export interface ZipEntry {
  readonly name: string
  // 0 stored, 8 deflated.
  readonly method: number
  readonly compressedSize: number
  readonly size: number
  readonly localHeaderOffset: number
}

export interface ZipDirectory {
  readonly url: string
  readonly byteLength: number
  // The archive's ETag or Last-Modified from HEAD, when readable.
  readonly validator?: string
  readonly entries: ReadonlyMap<string, ZipEntry>
}

export interface ZipReadOptions {
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
}

// What kind of fault an archive has, for the load error classifier
// (loadErrorModel.ts): `too-large` is a directory or an entry over the size
// this reader accepts, `damaged` is an archive whose directory says what cannot
// be true of the file. Neither is set for the other errors, such as a host
// that did not answer.
export type ZipArchiveErrorKind = 'too-large' | 'damaged'

export class ZipArchiveError extends Error {
  readonly kind: ZipArchiveErrorKind | undefined

  constructor(
    url: string,
    message: string,
    options: { readonly kind?: ZipArchiveErrorKind; readonly cause?: unknown } = {},
  ) {
    super(
      `${zipName(url)}: ${message}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.name = 'ZipArchiveError'
    this.kind = options.kind
  }
}

const EOCD_SIGNATURE = 0x06054b50
const EOCD_SIZE = 22
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_LOCATOR_SIZE = 20
const ZIP64_EOCD_SIGNATURE = 0x06064b50
// The fixed part of the ZIP64 end record, which holds the counts and offsets.
const ZIP64_EOCD_SIZE = 56
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const LOCAL_HEADER_SIGNATURE = 0x04034b50
const LOCAL_HEADER_SIZE = 30
const ZIP64_EXTRA_ID = 0x0001
// The end of central directory record follows a comment of up to 64 KiB.
const TAIL_BYTES = EOCD_SIZE + 0xffff + ZIP64_LOCATOR_SIZE
// Room read past an entry's name for a local extra field, which may differ
// from the central directory's.
const LOCAL_EXTRA_ALLOWANCE = 1024

export const ZIP_METHOD_STORED = 0
export const ZIP_METHOD_DEFLATED = 8

// The central directory is read whole, so its size is bounded before it is
// requested. An entry takes 46 bytes plus its name and extra field, about 100
// to 150 in practice. Measured 2026-11-28 from the end records of the
// largest zipped stores known: a MERSCOPE `.vzg` lists a few hundred entries,
// an Atera run folder zipped whole 23, the 460-plex SpatialData zip 1,739, a
// STHELAR slide up to 65,496 (7.4 MiB), and the BioImage Archive S-BIAD3559
// synthetic OME-Zarr zips 5,412 entries at 1 GB, 173,898 (18.9 MiB) at 35 GB
// and 338,926 (37.1 MiB, 115 bytes each) at 69 GB, which doubles with each
// doubling of the image. 256 MiB holds some 2,000,000 entries, and is small
// enough that a damaged or hostile end record cannot make the reader download
// a whole archive; the directory must also lie inside the file.
export const ZIP_MAX_DIRECTORY_BYTES = 256 * 1024 * 1024
// The most one entry may inflate to when `readZipEntry` is not given a limit,
// checked before its output is allocated. MERSCOPE `.vzg` pyramids, the
// largest entries read, are a few hundred MB; 1 GiB leaves several times that
// of room and stays well inside what a tab or worker can allocate in one
// array.
export const ZIP_MAX_ENTRY_BYTES = 1024 * 1024 * 1024
// A deflate stream cannot inflate to more than 1032 times its length (a
// 258-byte match coded in two bits), plus a few bytes for its block headers.
const DEFLATE_MAX_RATIO = 1032
const DEFLATE_RATIO_SLACK_BYTES = 256
const CENTRAL_HEADER_FIXED_BYTES = 46
// General purpose flag bit 0: the entry is encrypted, so a stored entry's
// compressed size also counts its encryption header.
const ZIP_FLAG_ENCRYPTED = 0x1

// Lists the archive's entries. Needs the size from HEAD, because hosts such
// as EBI hide Content-Range from scripts.
export async function readZipDirectory(
  url: string,
  options: ZipReadOptions = {},
): Promise<ZipDirectory> {
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis)
  const head = await fetchHead(
    fetcher,
    url,
    options.signal === undefined ? {} : { signal: options.signal },
  )

  if (!head.ok) {
    throw new ZipArchiveError(url, `HEAD returned HTTP ${head.status}.`)
  }

  const byteLength = Number(head.headers.get('Content-Length'))

  if (!Number.isFinite(byteLength) || byteLength < EOCD_SIZE) {
    throw new ZipArchiveError(url, 'the host did not send the file size.')
  }

  const tailStart = Math.max(0, byteLength - TAIL_BYTES)
  const tail = await readRange(url, tailStart, byteLength, fetcher, options.signal)
  const tailView = view(tail)
  let eocd = -1

  // The record is the one whose comment ends the file; a comment can hold the
  // signature too. Failing that, as for a zip with bytes appended, the last
  // signature is taken.
  for (let offset = tail.length - EOCD_SIZE; offset >= 0; offset -= 1) {
    if (tailView.getUint32(offset, true) !== EOCD_SIGNATURE) {
      continue
    }

    if (eocd < 0) {
      eocd = offset
    }

    if (offset + EOCD_SIZE + tailView.getUint16(offset + 20, true) === tail.length) {
      eocd = offset
      break
    }
  }

  if (eocd < 0) {
    throw new ZipArchiveError(url, 'is not a zip (no end of central directory).')
  }

  let entryCount = tailView.getUint16(eocd + 10, true)
  let directorySize = tailView.getUint32(eocd + 12, true)
  let directoryOffset = tailView.getUint32(eocd + 16, true)
  const locator = eocd - ZIP64_LOCATOR_SIZE

  if (locator >= 0 && tailView.getUint32(locator, true) === ZIP64_LOCATOR_SIGNATURE) {
    const zip64Offset = readUint64(tailView, locator + 8)

    if (zip64Offset + ZIP64_EOCD_SIZE > byteLength) {
      throw new ZipArchiveError(url, 'has a damaged ZIP64 end of central directory.', {
        kind: 'damaged',
      })
    }

    const record =
      zip64Offset >= tailStart
        ? tail.subarray(
            zip64Offset - tailStart,
            zip64Offset - tailStart + ZIP64_EOCD_SIZE,
          )
        : await readRange(
            url,
            zip64Offset,
            zip64Offset + ZIP64_EOCD_SIZE,
            fetcher,
            options.signal,
          )
    const recordView = view(record)

    if (recordView.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) {
      throw new ZipArchiveError(url, 'has a damaged ZIP64 end of central directory.', {
        kind: 'damaged',
      })
    }

    entryCount = readUint64(recordView, 32)
    directorySize = readUint64(recordView, 40)
    directoryOffset = readUint64(recordView, 48)
  }

  // The end record is read from the file, so its numbers are checked before
  // they size a request.
  if (directorySize > ZIP_MAX_DIRECTORY_BYTES) {
    throw new ZipArchiveError(
      url,
      `has a central directory of ${directorySize.toLocaleString()} bytes, over the ${ZIP_MAX_DIRECTORY_BYTES.toLocaleString()} this reader accepts.`,
      { kind: 'too-large' },
    )
  }

  if (directoryOffset + directorySize > byteLength) {
    throw new ZipArchiveError(
      url,
      'has a central directory that runs past the end of the file.',
      { kind: 'damaged' },
    )
  }

  if (entryCount * CENTRAL_HEADER_FIXED_BYTES > directorySize) {
    throw new ZipArchiveError(
      url,
      `lists ${entryCount.toLocaleString()} entries in a central directory of only ${directorySize.toLocaleString()} bytes.`,
      { kind: 'damaged' },
    )
  }

  const directory =
    directoryOffset >= tailStart
      ? tail.subarray(
          directoryOffset - tailStart,
          directoryOffset - tailStart + directorySize,
        )
      : await readRange(
          url,
          directoryOffset,
          directoryOffset + directorySize,
          fetcher,
          options.signal,
        )

  const validator = responseValidator(head.headers)

  return {
    url,
    byteLength,
    ...(validator === undefined ? {} : { validator }),
    entries: parseCentralDirectory(url, directory, entryCount, byteLength),
  }
}

// `byteLength` is the archive's size: an entry that starts or ends past it, or
// whose sizes cannot go together, makes the directory damaged.
export function parseCentralDirectory(
  url: string,
  directory: Uint8Array,
  entryCount: number,
  byteLength: number,
): Map<string, ZipEntry> {
  const directoryView = view(directory)
  const decoder = new TextDecoder()
  const entries = new Map<string, ZipEntry>()
  let offset = 0

  for (let index = 0; index < entryCount; index += 1) {
    if (
      offset + 46 > directory.length ||
      directoryView.getUint32(offset, true) !== CENTRAL_HEADER_SIGNATURE
    ) {
      throw new ZipArchiveError(url, `central directory entry ${index} is damaged.`, {
        kind: 'damaged',
      })
    }

    const flags = directoryView.getUint16(offset + 8, true)
    const method = directoryView.getUint16(offset + 10, true)
    let compressedSize = directoryView.getUint32(offset + 20, true)
    let size = directoryView.getUint32(offset + 24, true)
    const nameLength = directoryView.getUint16(offset + 28, true)
    const extraLength = directoryView.getUint16(offset + 30, true)
    const commentLength = directoryView.getUint16(offset + 32, true)
    let localHeaderOffset = directoryView.getUint32(offset + 42, true)
    // Some Windows tools, such as PowerShell 5.1's Compress-Archive, write
    // backslashes between folders.
    const name = decoder
      .decode(directory.subarray(offset + 46, offset + 46 + nameLength))
      .replaceAll('\\', '/')
    let extra = offset + 46 + nameLength
    const extraEnd = extra + extraLength

    // The ZIP64 extra field holds, in order, only the values whose 32-bit
    // fields are saturated.
    while (extra + 4 <= extraEnd) {
      const id = directoryView.getUint16(extra, true)
      const length = directoryView.getUint16(extra + 2, true)

      if (id === ZIP64_EXTRA_ID) {
        let field = extra + 4

        if (size === 0xffffffff) {
          size = readUint64(directoryView, field)
          field += 8
        }

        if (compressedSize === 0xffffffff) {
          compressedSize = readUint64(directoryView, field)
          field += 8
        }

        if (localHeaderOffset === 0xffffffff) {
          localHeaderOffset = readUint64(directoryView, field)
        }
      }

      extra += 4 + length
    }

    if (!name.endsWith('/')) {
      assertEntryWithinArchive(
        url,
        { name, method, compressedSize, size, localHeaderOffset },
        nameLength,
        flags,
        byteLength,
      )
      entries.set(name, { name, method, compressedSize, size, localHeaderOffset })
    }

    offset = extraEnd + commentLength
  }

  return entries
}

// Throws when what the directory says about an entry cannot be true of the
// archive, so that nothing is requested or allocated from it.
function assertEntryWithinArchive(
  url: string,
  entry: ZipEntry,
  nameLength: number,
  flags: number,
  byteLength: number,
): void {
  const { name, method, compressedSize, size, localHeaderOffset } = entry

  if (localHeaderOffset + LOCAL_HEADER_SIZE + nameLength + compressedSize > byteLength) {
    throw new ZipArchiveError(
      url,
      `${name} ends past the end of the file, so the archive is damaged or cut short.`,
      { kind: 'damaged' },
    )
  }

  if (
    method === ZIP_METHOD_STORED &&
    (flags & ZIP_FLAG_ENCRYPTED) === 0 &&
    size !== compressedSize
  ) {
    throw new ZipArchiveError(
      url,
      `${name} is stored but its size (${size.toLocaleString()}) differs from its compressed size (${compressedSize.toLocaleString()}).`,
      { kind: 'damaged' },
    )
  }

  if (
    method === ZIP_METHOD_DEFLATED &&
    size > DEFLATE_MAX_RATIO * compressedSize + DEFLATE_RATIO_SLACK_BYTES
  ) {
    throw new ZipArchiveError(
      url,
      `${name} is ${size.toLocaleString()} bytes from ${compressedSize.toLocaleString()} deflated, more than deflate can produce.`,
      { kind: 'damaged' },
    )
  }
}

export interface ReadZipEntryOptions extends ZipReadOptions {
  // The most the entry may inflate to, checked before its output is
  // allocated. ZIP_MAX_ENTRY_BYTES when not given.
  readonly maxBytes?: number
  // Compressed bytes received so far, and the entry's compressed size.
  readonly onProgress?: (received: number, total: number) => void
}

// One entry's uncompressed bytes, read in one request from its local header.
export async function readZipEntry(
  url: string,
  entry: ZipEntry,
  options: ReadZipEntryOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  if (entry.method !== ZIP_METHOD_STORED && entry.method !== ZIP_METHOD_DEFLATED) {
    throw new ZipArchiveError(
      url,
      `${entry.name} uses compression method ${entry.method}; only stored and deflated entries can be read.`,
    )
  }

  if (entry.method === ZIP_METHOD_DEFLATED && typeof DecompressionStream !== 'function') {
    throw new ZipArchiveError(url, 'this browser cannot inflate zip entries.')
  }

  const maxBytes = options.maxBytes ?? ZIP_MAX_ENTRY_BYTES

  if (entry.size > maxBytes) {
    throw new ZipArchiveError(
      url,
      `${entry.name} is ${entry.size.toLocaleString()} bytes, over the ${maxBytes.toLocaleString()} this read allows.`,
      { kind: 'too-large' },
    )
  }

  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis)
  const requestRange = async (
    start: number,
    stop: number,
  ): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> => {
    const response = await fetchWithRetry(
      url,
      {
        cache: 'no-store',
        headers: { Range: `bytes=${start}-${stop - 1}` },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      { fetcher },
    )

    // Only the headers are checked: the range reaches past the entry's data,
    // and past the end of a small archive, so its body is read as far as the
    // entry needs and then cancelled.
    try {
      return (
        await checkRangeReply(response, { url, start, end: stop, mayEndEarly: true })
      ).body
    } catch (error) {
      throw zipRangeError(url, error)
    }
  }
  const end =
    entry.localHeaderOffset +
    LOCAL_HEADER_SIZE +
    new TextEncoder().encode(entry.name).length +
    LOCAL_EXTRA_ALLOWANCE +
    entry.compressedSize
  let reader = (await requestRange(entry.localHeaderOffset, end)).getReader()
  const output = new Uint8Array(entry.size)
  let written = 0
  const write = (chunk: Uint8Array) => {
    if (written + chunk.length > output.length) {
      throw new ZipArchiveError(url, `${entry.name} is longer than its directory entry.`)
    }

    output.set(chunk, written)
    written += chunk.length
  }
  const inflater =
    entry.method === ZIP_METHOD_DEFLATED ? new DecompressionStream('deflate-raw') : null
  const inflaterWriter = inflater?.writable.getWriter()
  let drainError: unknown = null
  // Inflated chunks are copied out as they come. If that fails, the stream
  // is aborted so a write waiting on it settles.
  const drained =
    inflater === null
      ? Promise.resolve()
      : (async () => {
          const inflated = inflater.readable.getReader()

          for (;;) {
            const { done, value } = await inflated.read()

            if (done) {
              return
            }

            write(value)
          }
        })().catch((error: unknown) => {
          drainError = error
          void inflaterWriter?.abort(error).catch(() => undefined)
        })
  let header: Uint8Array<ArrayBuffer> | null = new Uint8Array(0)
  // Where the data starts, from the entry's local header, once read.
  let dataStart: number | undefined
  let streamed = 0
  let remaining = entry.compressedSize
  let received = 0

  // Reads the entry's bytes from `reader` until they or the response end.
  const consume = async (): Promise<void> => {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        return
      }

      streamed += value.length
      let chunk: Uint8Array<ArrayBuffer> = value

      // The local header's name and extra lengths say where the data starts.
      if (header !== null) {
        const joined = concat(header, chunk)

        if (joined.length < LOCAL_HEADER_SIZE) {
          header = joined
          continue
        }

        const headerView = view(joined)

        if (headerView.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
          throw new ZipArchiveError(url, `${entry.name} has no local header.`)
        }

        dataStart =
          LOCAL_HEADER_SIZE +
          headerView.getUint16(26, true) +
          headerView.getUint16(28, true)

        if (joined.length < dataStart) {
          header = joined
          continue
        }

        header = null
        chunk = joined.subarray(dataStart)
      }

      const data = chunk.subarray(0, remaining)
      remaining -= data.length
      received += data.length
      options.onProgress?.(received, entry.compressedSize)

      if (inflaterWriter === undefined) {
        write(data)
      } else if (data.length > 0) {
        await inflaterWriter.write(data)
      }

      if (remaining === 0) {
        await reader.cancel()
        return
      }
    }
  }

  try {
    await consume()

    // Writers that pad entries for alignment can write a local extra field
    // longer than LOCAL_EXTRA_ALLOWANCE, so the data runs past the range read.
    if (
      remaining > 0 &&
      dataStart !== undefined &&
      entry.localHeaderOffset + streamed === end
    ) {
      reader = (
        await requestRange(
          end,
          entry.localHeaderOffset + dataStart + entry.compressedSize,
        )
      ).getReader()
      await consume()
    }

    if (remaining > 0) {
      throw new ZipArchiveError(url, `${entry.name} ended early.`)
    }

    await inflaterWriter?.close()
    await drained
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    await inflaterWriter?.abort(error).catch(() => undefined)
    throw drainError ?? error
  }

  if (drainError !== null) {
    throw drainError
  }

  if (written !== entry.size) {
    throw new ZipArchiveError(
      url,
      `${entry.name} inflated to ${written.toLocaleString()} bytes, not ${entry.size.toLocaleString()}.`,
    )
  }

  return output
}

// Where a stored entry's bytes start in the archive, from its local header,
// whose name and extra field may differ in length from the central
// directory's. With the entry's size that names the entry's bytes as one run
// of the archive, so a reader can range-read the entry in place.
export async function readZipEntryDataStart(
  url: string,
  entry: ZipEntry,
  options: ZipReadOptions = {},
): Promise<number> {
  const header = await readRange(
    url,
    entry.localHeaderOffset,
    entry.localHeaderOffset + LOCAL_HEADER_SIZE,
    options.fetcher ?? globalThis.fetch.bind(globalThis),
    options.signal,
  )
  const headerView = view(header)

  if (headerView.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
    throw new ZipArchiveError(url, `${entry.name} has no local header.`, {
      kind: 'damaged',
    })
  }

  return (
    entry.localHeaderOffset +
    LOCAL_HEADER_SIZE +
    headerView.getUint16(26, true) +
    headerView.getUint16(28, true)
  )
}

async function readRange(
  url: string,
  start: number,
  end: number,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const response = await fetchWithRetry(
    url,
    {
      cache: 'no-store',
      headers: { Range: `bytes=${start}-${end - 1}` },
      ...(signal === undefined ? {} : { signal }),
    },
    { fetcher },
  )

  try {
    return await readRangeReply(response, { url, start, end })
  } catch (error) {
    throw zipRangeError(url, error)
  }
}

// A reply that is not the range asked for is the archive's error, whatever
// the cause: a host without ranges, an error status, or a cut-short body.
function zipRangeError(url: string, error: unknown): unknown {
  return error instanceof RangeReplyError
    ? new ZipArchiveError(url, error.message, { cause: error })
    : error
}

function readUint64(data: DataView, offset: number): number {
  const value = data.getBigUint64(offset, true)

  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('A zip offset is too large.')
  }

  return Number(value)
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function concat(
  left: Uint8Array<ArrayBuffer>,
  right: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  if (left.length === 0) {
    return right
  }

  const joined = new Uint8Array(left.length + right.length)
  joined.set(left)
  joined.set(right, left.length)
  return joined
}

function zipName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? url)
  } catch {
    return url
  }
}
