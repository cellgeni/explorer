import {
  FETCH_ATTEMPTS,
  FETCH_IDLE_TIMEOUT_MS,
  isRetriedStatus,
  noteFetchActivity,
  noteFetchRetry,
} from '../data/fetchRetry'
import { isPrivateS3Address, signedS3UrlNow } from '../data/s3Access'
import {
  ZIP_LOCAL_HEADER_SIZE,
  zipEntryDataStart,
  zipFolderStoredFile,
} from '../data/zipFolder'
import type { RangeBlockCache, SyncRangeRead } from './rangeBlockCache'

// A remote HDF5 file in h5wasm's file system, read by range on demand, so
// h5wasm reads only the parts of a file a reader asks for. Emscripten's own
// `createLazyFile` is not used: it fetches the whole file when CORS hides
// `Accept-Ranges` (CELLxGENE's S3, GEO), aborts the wasm module on a failed
// request, and accepts a 200 reply to a range request as the range.

// The parts of Emscripten's FS this file uses. h5wasm exports FS untyped.
export interface RangeFileSystem {
  createFile(
    parent: string,
    name: string,
    properties: object,
    canRead: boolean,
    canWrite: boolean,
  ): EmscriptenFileNode
  unlink(path: string): void
  readonly ErrnoError: new (errno: number) => Error
}

interface EmscriptenFileNode {
  stream_ops: object
}

export interface MountedRangeFile {
  readonly path: string
  readonly cache: RangeBlockCache
  // The first read failure since the last call, which clears it. h5wasm does
  // not check HDF5's read status, so a dataset read over a failed range comes
  // back as uninitialised values (or a wasm trap, for strings); callers check
  // this after every h5wasm call. Unlink `path` to remove the file.
  takeError(): Error | null
}

// Emscripten's errno for EIO.
const EIO = 29

export function mountRangeFile(
  fs: RangeFileSystem,
  name: string,
  cache: RangeBlockCache,
): MountedRangeFile {
  const path = `/${name}`
  const node = fs.createFile('/', name, {}, true, false)
  let error: Error | null = null

  // MEMFS reads a file's size, for stat and seeks from the end, from here.
  Object.defineProperty(node, 'usedBytes', { get: () => cache.size })
  node.stream_ops = {
    ...node.stream_ops,
    read(
      _stream: unknown,
      buffer: Int8Array,
      offset: number,
      length: number,
      position: number,
    ): number {
      try {
        return cache.readInto(
          new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length),
          position,
        )
      } catch (cause) {
        error ??= cause instanceof Error ? cause : new Error(String(cause))
        // An ErrnoError reaches HDF5 as a failed read; anything else would
        // unwind through the wasm stack.
        throw new fs.ErrnoError(EIO)
      }
    },
  }

  return {
    path,
    cache,
    takeError() {
      const current = error
      error = null
      return current
    },
  }
}

export interface XhrRangeReadOptions {
  // The time an attempt may take besides the time for its bytes.
  readonly timeoutMs?: number
  readonly attempts?: number
  readonly createRequest?: () => XMLHttpRequest
  // The address to send each attempt to, for a private bucket's object: its
  // current presigned address (s3Access.ts). It throws once that has ended.
  // Such a read is not followed to another address: a synchronous request
  // follows a redirect before it can be seen, so one fails the read.
  readonly signedUrl?: () => string
}

// A synchronous request reports no progress, so its timeout covers the whole
// read: the app's 30 s with no bytes (fetchRetry.ts), plus the time the bytes
// take at 256 kB/s, 64 s for the largest read (16 MiB).
const RANGE_TIMEOUT_BYTES_PER_MS = 256

// A remote file's synchronous range reads: a private bucket's (s3Access.ts)
// at its current presigned address, which the handler renews before each
// request (h5FileCore.ts), any other at its own address. A file of a
// registered zip folder (zipFolder.ts) is read from its zip, its place found
// from its local header with the first read.
export function createRemoteRangeRead(
  url: string,
  label: string,
  options: XhrRangeReadOptions = {},
): SyncRangeRead {
  const zipped = zipFolderStoredFile(url)

  if (zipped !== undefined) {
    const readZip = createRemoteRangeRead(zipped.zipUrl, label, options)
    const { entry } = zipped
    let dataStart: number | undefined

    return (start, end) => {
      dataStart ??= zipEntryDataStart(
        entry,
        readZip(entry.localHeaderOffset, entry.localHeaderOffset + ZIP_LOCAL_HEADER_SIZE),
      )
      return readZip(dataStart + start, dataStart + Math.min(end, entry.size))
    }
  }

  if (!isPrivateS3Address(url)) {
    return createXhrRangeRead(url, label, options)
  }

  return createXhrRangeRead(url, label, {
    ...options,
    signedUrl: () => {
      const signed = signedS3UrlNow('GET', url)

      if (signed === undefined) {
        throw new Error(`${label}'s presigned address ended during the read.`)
      }

      return signed
    },
  })
}

// Synchronous range requests, allowed for binary responses only in workers.
// The rules are fetchWithRetry's: a dropped connection, a timeout, and 408,
// 429 and 5xx are tried again, three attempts in all; another HTTP error is
// not. A synchronous read cannot wait between attempts without holding a
// core, so they follow at once. Content-Range is often hidden by CORS, so a
// reply is checked by its status and length.
export function createXhrRangeRead(
  url: string,
  label: string,
  options: XhrRangeReadOptions = {},
): SyncRangeRead {
  const attempts = Math.max(1, options.attempts ?? FETCH_ATTEMPTS)
  const createRequest = options.createRequest ?? (() => new XMLHttpRequest())

  return (start, end) => {
    const range = `bytes ${start}-${end - 1}`
    let failure: unknown = null
    // The loading list names the host, as for the page's retries.
    const retrying = (attempt: number, reason: string) => {
      if (attempt < attempts - 1) {
        noteFetchRetry({ url, attempt: attempt + 2, attempts, reason, delayMs: 0 })
      }
    }

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const request = createRequest()
      const sentUrl = options.signedUrl?.() ?? url
      request.open('GET', sentUrl, false)
      request.responseType = 'arraybuffer'
      request.timeout =
        (options.timeoutMs ?? FETCH_IDLE_TIMEOUT_MS) +
        Math.ceil((end - start) / RANGE_TIMEOUT_BYTES_PER_MS)
      request.setRequestHeader('Range', `bytes=${start}-${end - 1}`)

      try {
        request.send()
      } catch (cause) {
        failure = cause
        retrying(attempt, cause instanceof Error ? cause.message : String(cause))
        continue
      }

      if (
        options.signedUrl !== undefined &&
        request.responseURL !== '' &&
        request.responseURL !== sentUrl
      ) {
        throw new Error(
          `${label} answered ${range} with a redirect, which signed reads do not follow: check the bucket's region and endpoint.`,
        )
      }

      if (request.status === 0) {
        failure = new Error(`${label} ${range} failed without an HTTP status.`)
        retrying(attempt, 'no HTTP status')
        continue
      }

      if (isRetriedStatus(request.status) && attempt < attempts - 1) {
        failure = new Error(`${label} returned HTTP ${request.status} for ${range}.`)
        retrying(attempt, `HTTP ${request.status}`)
        continue
      }

      // A synchronous request cannot be stopped once sent, so a host that
      // ignores Range is found out only after its whole file has been
      // downloaded. That is rare here: openUrlByRange's first request, a
      // range read answered with 206, has shown the host honours Range before
      // any of these are made.
      if (request.status === 200) {
        throw new Error(`${label} ignored a range request (HTTP 200 for ${range}).`)
      }

      if (request.status !== 206) {
        throw new Error(`${label} returned HTTP ${request.status} for ${range}.`)
      }

      const body = request.response as ArrayBuffer | null
      const byteLength = body?.byteLength ?? 0

      // The page's requests to this host wait behind this worker's; they
      // time out only once the host has gone quiet (fetchRetry.ts).
      noteFetchActivity(url)

      if (body === null || byteLength !== end - start) {
        throw new Error(
          `${label} returned ${byteLength} bytes for ${range} (${end - start} expected).`,
        )
      }

      // Content-Range is read where CORS lets the page see it: it must name
      // the bytes asked for. Where it is hidden, a body of the right length
      // from another offset cannot be told from the right one.
      const contentRange = request.getResponseHeader('Content-Range')

      if (contentRange !== null && !namesRange(contentRange, start, end)) {
        throw new Error(
          `${label} returned Content-Range ${contentRange.trim()} for ${range}.`,
        )
      }

      return new Uint8Array(body)
    }

    const reason = failure instanceof Error ? failure.message : String(failure)
    throw new Error(`${label} ${range} failed after ${attempts} attempts: ${reason}`)
  }
}

// Synchronous reads of a File picked from disk, allowed in workers only. Each
// read takes just its slice, so the file is never held whole. A file that has
// shrunk since it was picked gives a short read, which is an error rather than
// bytes that HDF5 would take for the file's.
export function createFileReaderSyncRead(file: File): SyncRangeRead {
  const reader = new FileReaderSync()

  return (start, end) => {
    const bytes = new Uint8Array(reader.readAsArrayBuffer(file.slice(start, end)))

    if (bytes.byteLength !== end - start) {
      throw new Error(
        `${file.name} returned ${bytes.byteLength} bytes for bytes ${start}-${end - 1} (${end - start} expected); it may have changed since it was picked.`,
      )
    }

    return bytes
  }
}

// Whether a Content-Range header (`bytes 0-1023/4096`) names the bytes `start`
// to `end` (exclusive).
function namesRange(header: string, start: number, end: number): boolean {
  const match = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i.exec(header.trim())

  return match !== null && Number(match[1]) === start && Number(match[2]) === end - 1
}

// The total size in a Content-Range header (`bytes 0-1023/4096`), or null
// when the header is missing, hidden by CORS, or gives no size.
export function contentRangeSize(header: string | null): number | null {
  const match = header === null ? null : /^bytes \d+-\d+\/(\d+)$/i.exec(header.trim())
  const size = match?.[1] === undefined ? Number.NaN : Number(match[1])

  return Number.isSafeInteger(size) ? size : null
}
