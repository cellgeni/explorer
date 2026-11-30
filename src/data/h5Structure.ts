import { H5AD_MAX_FILE_BYTES } from '../datasets/h5adFormat'
import { abortError } from '../utils/abort'
import {
  H5_RANGE_UNSUPPORTED_ERROR,
  type H5FileRangeStats,
} from '../workers/h5FileMessages'
import type { H5StructureWalk, H5ValuePreview } from './h5StructureTypes'
import {
  openH5WorkerFile,
  openH5WorkerFileFromLocalFile,
  openH5WorkerFileFromUrl,
  type H5WorkerFactory,
  type H5WorkerFile,
} from './h5WorkerFile'
import {
  readZipDirectory,
  readZipEntryDataStart,
  ZIP_METHOD_STORED,
  ZipArchiveError,
} from './zipArchive'
import { readZipEntryInWorker } from './zipEntryWorker'

// Browse File for an HDF5 file (H5, H5AD, Loom): its groups, datasets and
// attributes, walked in an H5 file worker that reads the file by range, and
// the first values of a dataset on request. The worker stays open for those
// until `close`. The file is at an address, an entry of a zip, or a File
// picked from disk.

// A file at an address, or in the zip at `url`.
export interface H5UrlFileRef {
  readonly url: string
  // The entry's name in the zip, as the zip's directory lists it: from the top
  // of the zip, so a zipped store's root folder is part of it.
  readonly zipPath?: string
}

// A file picked from disk, which the worker reads in place.
export interface H5LocalFileRef {
  readonly file: File
}

export type H5FileRef = H5UrlFileRef | H5LocalFileRef

export interface H5Structure extends H5StructureWalk {
  readonly ref: H5FileRef
  // The file's size and the range reads the walk took.
  readonly range: H5FileRangeStats | null
  readValues(path: string, signal: AbortSignal): Promise<H5ValuePreview>
  close(): void
}

export interface ReadH5StructureOptions {
  readonly signal?: AbortSignal
  readonly onProgress?: (count: number) => void
  readonly maxNodes?: number
  // Reads a zip's directory and a stored entry's local header here; the
  // worker reads the file itself.
  readonly fetcher?: typeof fetch
  // The most a compressed zip entry may inflate to; H5_ZIPPED_ENTRY_MAX_BYTES
  // when not given.
  readonly maxInflatedBytes?: number
  // Opens the file; tests pass bytes instead of a URL.
  readonly open?: (
    ref: H5FileRef,
    signal: AbortSignal | undefined,
  ) => Promise<H5WorkerFile>
  // The worker that reads the file; tests pass one that can read by range.
  readonly workerFactory?: H5WorkerFactory
}

// A compressed zip entry is inflated whole before h5wasm sees a byte of it, so
// it is held to what a whole-file HDF5 read is held to anywhere else (a host
// that ignores Range, an H5AD). A deflated HDF5 file seldom shrinks, its
// chunks being compressed already, so the download is about this size too.
export const H5_ZIPPED_ENTRY_MAX_BYTES = H5AD_MAX_FILE_BYTES

export class H5FileNotFoundError extends Error {
  readonly url: string

  // `status` is null for a file the zip does not hold.
  constructor(address: string, status: number | null) {
    super(
      status === null
        ? `No file was found at ${address}.`
        : `${address} could not be read (HTTP ${status}).`,
    )
    this.name = 'H5FileNotFoundError'
    this.url = address
  }
}

export class NotH5FileError extends Error {
  readonly url: string

  constructor(address: string) {
    super(`${address} is not an HDF5 file h5wasm can open.`)
    this.name = 'NotH5FileError'
    this.url = address
  }
}

export class H5RangeRequiredError extends Error {
  readonly url: string

  constructor(url: string, detail: string) {
    super(`${detail} Browsing would mean downloading all of ${url}.`)
    this.name = 'H5RangeRequiredError'
    this.url = url
  }
}

// HDF5 files by name: plain HDF5, AnnData, Loom, HDF-EOS5.
export function isH5FileName(name: string): boolean {
  return /\.(?:h5|hdf5|h5ad|loom|he5)$/i.test(name)
}

export function h5FileName(url: string): string {
  try {
    const { pathname } = new URL(url)
    return decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1)) || url
  } catch {
    return url
  }
}

// The file's own name, which names the root of its tree.
export function h5FileRefName(ref: H5FileRef): string {
  if ('file' in ref) return ref.file.name
  return ref.zipPath === undefined
    ? h5FileName(ref.url)
    : (ref.zipPath.split('/').pop() ?? ref.zipPath)
}

// The address shown for a file: its own, its path in the zip, or its name.
export function h5FileAddress(ref: H5FileRef): string {
  if ('file' in ref) return ref.file.name
  return ref.zipPath === undefined ? ref.url : `${ref.zipPath} in ${ref.url}`
}

export async function readH5Structure(
  source: string | H5FileRef,
  options: ReadH5StructureOptions = {},
): Promise<H5Structure> {
  const { signal } = options
  const ref: H5FileRef = typeof source === 'string' ? { url: source } : source
  const name = h5FileRefName(ref)
  const open =
    options.open ?? ((target, openSignal) => openRef(target, openSignal, options))
  let file: H5WorkerFile

  try {
    file = await open(ref, signal)
  } catch (error) {
    throw openError(ref, error)
  }

  // The walk runs to its end in the worker; closing the worker stops it.
  const stop = () => {
    file.close()
  }
  signal?.addEventListener('abort', stop, { once: true })

  try {
    const walk = await file.structure({
      rootName: name,
      ...(options.maxNodes === undefined ? {} : { maxNodes: options.maxNodes }),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      ...(signal === undefined ? {} : { signal }),
    })
    const range = await file.rangeStats()

    if (signal?.aborted === true) {
      throw abortError(signal)
    }

    return {
      ...walk,
      ref,
      range,
      readValues: (path, readSignal) => file.preview(path, readSignal),
      close: () => {
        file.close()
      },
    }
  } catch (error) {
    file.close()
    throw error
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

async function openRef(
  ref: H5FileRef,
  signal: AbortSignal | undefined,
  options: ReadH5StructureOptions,
): Promise<H5WorkerFile> {
  const workerOptions = {
    ...(signal === undefined ? {} : { signal }),
    ...(options.workerFactory === undefined
      ? {}
      : { workerFactory: options.workerFactory }),
  }

  if ('file' in ref) {
    return openH5WorkerFileFromLocalFile(ref.file, workerOptions)
  }

  if (ref.zipPath !== undefined) {
    return openZippedFile(ref.url, ref.zipPath, workerOptions, options)
  }

  // A server that ignores Range would send the whole file, which may be many
  // gigabytes, so the open fails instead.
  return openH5WorkerFileFromUrl(ref.url, h5FileName(ref.url), {
    rangeOnly: true,
    ...workerOptions,
  })
}

// An entry stored in the zip is one run of the archive's bytes, so the worker
// reads it in place by range. A deflated one can only be inflated from its
// start, so it is read whole, if it is within the limit.
async function openZippedFile(
  url: string,
  zipPath: string,
  workerOptions: {
    readonly signal?: AbortSignal
    readonly workerFactory?: H5WorkerFactory
  },
  options: ReadH5StructureOptions,
): Promise<H5WorkerFile> {
  const readOptions = {
    ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
    ...(workerOptions.signal === undefined ? {} : { signal: workerOptions.signal }),
  }
  const directory = await readZipDirectory(url, readOptions)
  const entry = directory.entries.get(zipPath)

  if (entry === undefined) {
    throw new H5FileNotFoundError(h5FileAddress({ url, zipPath }), null)
  }

  const name = h5FileRefName({ url, zipPath })

  if (entry.method === ZIP_METHOD_STORED) {
    return openH5WorkerFileFromUrl(url, name, {
      rangeOnly: true,
      window: {
        offset: await readZipEntryDataStart(url, entry, readOptions),
        byteLength: entry.size,
      },
      ...workerOptions,
    })
  }

  const maxBytes = options.maxInflatedBytes ?? H5_ZIPPED_ENTRY_MAX_BYTES

  if (entry.size > maxBytes) {
    throw new ZipArchiveError(url, zippedEntryTooLarge(zipPath, entry.size, maxBytes), {
      kind: 'too-large',
    })
  }

  const bytes = await readZipEntryInWorker(url, entry, { maxBytes, ...readOptions })
  return openH5WorkerFile(bytes, workerOptions)
}

// Why a compressed entry is not browsed, with what to do about it.
export function zippedEntryTooLarge(
  zipPath: string,
  size: number,
  maxBytes: number,
): string {
  return `${zipPath} is compressed in the zip, so browsing it means downloading and inflating all of it, and at ${mebibytes(size)} uncompressed it is over the ${mebibytes(maxBytes)} limit for that. Zip the folder without compression (zip -0 -r), or host the file unzipped, to browse it in parts.`
}

function mebibytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024)).toLocaleString()} MiB`
}

function openError(ref: H5FileRef, error: unknown): unknown {
  if (!(error instanceof Error) || error.name === 'AbortError') {
    return error
  }

  const address = h5FileAddress(ref)

  // A file in a zip is read by range from the archive, which is what would be
  // downloaded whole.
  if (error.name === H5_RANGE_UNSUPPORTED_ERROR && !('file' in ref)) {
    return new H5RangeRequiredError(ref.url, error.message)
  }

  const status = Number(/returned HTTP (\d+)/.exec(error.message)?.[1])

  // As Browse Store and the Parquet view: only these say the file is not
  // there. A 401, 429 or 5xx keeps its status, which the load error model
  // names (access denied, request refused, host server error).
  if (status === 403 || status === 404 || status === 410) {
    return new H5FileNotFoundError(address, status)
  }

  if (status >= 400) {
    return new Error(`${address} could not be read (HTTP ${status}).`, { cause: error })
  }

  if (/not a readable HDF5 file/.test(error.message)) {
    return new NotH5FileError(address)
  }

  return error
}
