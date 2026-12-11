import { datasetFetch } from '../data/datasetFetch'
import {
  S3AccessError,
  isPrivateS3Address,
  presignS3Url,
  signedS3UrlNow,
} from '../data/s3Access'
import {
  featureBarcodeMatrixH5Reader,
  type H5FileLike,
} from '../data/featureBarcodeMatrixH5'
import {
  createVisiumFeatureSliceCache,
  gexFromVisiumFeatureSliceLoadedH5,
  readVisiumFeatureSliceMetadata,
  type H5FileLike as FeatureSliceH5FileLike,
  type VisiumFeatureSliceCache,
} from '../data/visiumFeatureSliceH5'
import { transferablesOf } from './h5FileTransfer'
import { previewH5Dataset, walkH5Structure } from './h5StructureCore'
import { gexPayloadTransferables, packGexResult } from './h5MatrixCellsPayload'
import {
  contentRangeSize,
  mountRangeFile,
  type MountedRangeFile,
  type RangeFileSystem,
} from './h5RangeFile'
import {
  RANGE_FIRST_FETCH_BYTES,
  RangeBlockCache,
  type SyncRangeRead,
} from './rangeBlockCache'
import {
  H5_RANGE_UNSUPPORTED_ERROR,
  type H5FileRangeStats,
  type H5FileSlice,
  type H5FileSource,
  type H5FileWorkerRequest,
  type H5FileWorkerResponse,
  type H5TreeAttrs,
  type H5TreeGroup,
  type H5TreeNode,
} from './h5FileMessages'
import { fetchWithRetry } from '../data/fetchRetry'
import { fetchHead } from '../data/hostResponses'
import { H5AD_MAX_FILE_BYTES } from '../datasets/h5adFormat'
import { CsrRowSums, sumCsrRows, type CsrArrays } from '../data/csrRowSums'
import { geneValuesFromCsr } from '../data/geneValues'
import { isNumericTypedArray, type NumericTypedArray } from '../data/numericArray'
import { workerErrorFields } from './workerError'
import { prepareH5FilterPlugins, type H5FilterPluginLoader } from './h5FilterPlugins'

// The H5 file worker's handler. It also runs on the main thread where there is
// no Worker (Vitest's jsdom), through `createInProcessH5FileWorker`.

type H5wasm = typeof import('h5wasm').default
type H5wasmFile = InstanceType<H5wasm['File']>
type H5wasmGroup = InstanceType<H5wasm['Group']>
type H5wasmDataset = InstanceType<H5wasm['Dataset']>

export type H5FileResponder = (
  response: H5FileWorkerResponse,
  transfer: Transferable[],
) => void

export interface H5FileHandler {
  handle(request: H5FileWorkerRequest): Promise<void>
  close(): void
}

export interface H5FileHandlerOptions {
  // Synchronous range reads, which only a worker can make. Without them a URL
  // source is fetched whole.
  readonly createRangeRead?: (url: string, label: string) => SyncRangeRead
  // Synchronous reads of a File picked from disk. Without them a local file is
  // read whole, within H5_WHOLE_FILE_MAX_BYTES.
  readonly createFileRead?: (file: File) => SyncRangeRead
  readonly maxKeptMatrixBarcodes?: number
  // How an HDF5 plugin filter's plugin is fetched; tests read it from disk.
  readonly loadFilterPlugin?: H5FilterPluginLoader
}

// A matrix reader indexes every barcode in a Map: about 283 MB for the 3.4
// million of a Visium HD 2 µm matrix. One with more barcodes than this is built
// again for each request, as the per-request workers before did, rather than
// kept for the session; the Xenium demo's 1.4 million are kept.
const MAX_KEPT_MATRIX_BARCODES = 2_000_000

// h5wasm reads a remote file synchronously, so it cannot wait for a private
// bucket's presigned address (s3Access.ts) part way through a request. The
// address is renewed before each request unless it has this long left, and a
// request that fails with its address all but ended runs once more.
const SIGNED_READ_MARGIN_MS = 5 * 60_000
const SIGNED_READ_ENDING_MS = 30_000

// The most a file may be when it is downloaded whole into the worker: because
// its host ignores Range requests or hides its size, or because there is no
// synchronous range read here. The H5AD whole-file limit
// (src/datasets/h5adFormat.ts), so that a file refused from a plain download
// is refused here too. It bounds a download of unknown size, whatever the file
// is: the Xenium matrix, feature_slice.h5, an H5AD, or a file opened with
// Browse File.
export const H5_WHOLE_FILE_MAX_BYTES = H5AD_MAX_FILE_BYTES

// Thrown when a file that cannot be read by range would have to be downloaded
// whole, and is over H5_WHOLE_FILE_MAX_BYTES. `label` is the file's own name
// for the reader (`cell_feature_matrix.h5`, `H5AD file`, the address Browse
// File was given), and `why` the host's part in it.
export class H5WholeFileTooLargeError extends Error {
  constructor(label: string, why: string, byteLength: number | undefined) {
    super(
      `${label} cannot be read in parts: ${why}. It would have to be downloaded whole, and ${
        byteLength === undefined
          ? 'it is larger than'
          : `at ${formatMebibytes(byteLength)} it is over`
      } the ${formatMebibytes(H5_WHOLE_FILE_MAX_BYTES)} limit for that. Host it where range requests are answered and its size is readable.`,
    )
    this.name = 'H5WholeFileTooLargeError'
  }
}

interface OpenH5File {
  readonly h5wasm: H5wasm
  readonly fs: H5wasmFs
  readonly file: H5wasmFile
  readonly fileName: string
  // Set when the file is read by range. Its read errors are checked after
  // every h5wasm call, which returns uninitialised values for a failed read.
  readonly range: MountedRangeFile | null
}

interface H5wasmFs extends RangeFileSystem {
  writeFile(path: string, data: Uint8Array, options?: { readonly canOwn?: boolean }): void
}

type UrlSource = Extract<H5FileSource, { readonly kind: 'url' }>
type LocalFileSource = Extract<H5FileSource, { readonly kind: 'file' }>

type MatrixReader = ReturnType<typeof featureBarcodeMatrixH5Reader>

// Unique within a thread; the in-process handler shares h5wasm's file system
// with any other main-thread user.
let nextFileNumber = 1

export function createH5FileHandler(
  respond: H5FileResponder,
  options: H5FileHandlerOptions = {},
): H5FileHandler {
  let open: OpenH5File | null = null
  // The open file's address, when it is a private bucket's.
  let privateUrl: string | null = null
  let matrixReader: MatrixReader | null = null
  let featureSlice: VisiumFeatureSliceCache | null = null
  // CSR matrices kept whole (`csr-keep`), by data path, and their arrays by
  // path for reads.
  const keptCsr = new Map<string, CsrArrays & { readonly rows: number }>()
  const keptArrays = new Map<string, NumericTypedArray>()
  // Requests run one at a time, in order, so a read sent right after `open`
  // waits for the file.
  let queue: Promise<void> = Promise.resolve()

  const expectOpen = (): OpenH5File => {
    if (open === null) {
      throw new Error('The H5 file is not open.')
    }

    return open
  }

  const expectKeptCsr = (data: string) => {
    const matrix = keptCsr.get(data)

    if (matrix === undefined) {
      throw new Error(`The H5 file worker keeps no CSR matrix with data ${data}.`)
    }

    return matrix
  }

  // The plugins a dataset's filters need, before its values are read: h5wasm
  // reads a chunk it has no plugin for as zeros.
  const prepareFilters = async (
    current: OpenH5File,
    path: string,
    dataset: InstanceType<H5wasm['Dataset']>,
  ): Promise<void> => {
    let filterIds: number[]

    try {
      filterIds = dataset.filters.map((filter) => filter.id)
    } catch {
      return
    }

    await prepareH5FilterPlugins(
      await current.h5wasm.ready,
      path,
      filterIds,
      options.loadFilterPlugin,
    )
  }

  const processRequest = async (
    request: H5FileWorkerRequest,
    replay = true,
  ): Promise<void> => {
    const signedUrl =
      request.op === 'open'
        ? request.source.kind === 'url' && isPrivateS3Address(request.source.url)
          ? request.source.url
          : null
        : privateUrl

    try {
      if (signedUrl !== null) {
        await presignS3Url('GET', signedUrl, { atLeastMs: SIGNED_READ_MARGIN_MS })
      }

      switch (request.op) {
        case 'open': {
          if (open !== null) {
            throw new Error('The H5 file worker already holds a file.')
          }

          const opened = await openSource(request.source, options)
          let tree: H5TreeGroup | null

          try {
            tree = request.tree
              ? h5TreeGroup(opened.h5wasm, opened.file, h5TreeScope(request.treePaths))
              : null
            throwRangeError(opened)
          } catch (error) {
            closeH5File(opened)
            throw opened.range?.takeError() ?? error
          }

          open = opened
          privateUrl = signedUrl
          respond(
            { id: request.id, ok: true, op: 'open', tree, range: rangeStats(opened) },
            [],
          )
          return
        }
        case 'read': {
          const current = expectOpen()
          const kept = keptArrays.get(request.path)

          if (kept !== undefined && isVectorSlice(request.slice)) {
            const [start, end] = request.slice?.[0] ?? [0, kept.length]
            const value = kept.slice(start, end)
            respond({ id: request.id, ok: true, op: 'read', value }, [value.buffer])
            return
          }

          const entity = current.file.get(request.path)

          if (!(entity instanceof current.h5wasm.Dataset)) {
            throw new Error(`H5 path ${request.path} is not a dataset.`)
          }

          await prepareFilters(current, request.path, entity)
          const value =
            request.slice === undefined
              ? entity.value
              : entity.slice(h5wasmRanges(request.slice))
          throwRangeError(current)
          respond({ id: request.id, ok: true, op: 'read', value }, transferablesOf(value))
          return
        }
        case 'csr-keep': {
          const current = expectOpen()
          const { paths } = request

          if (!keptCsr.has(paths.data)) {
            const datasets = [paths.data, paths.indices, paths.indptr].map((path) => {
              const entity = current.file.get(path)

              if (!(entity instanceof current.h5wasm.Dataset)) {
                throw new Error(`H5 path ${path} is not a dataset.`)
              }

              return [path, entity] as const
            })

            for (const [path, entity] of datasets) {
              await prepareFilters(current, path, entity)
            }

            const arrays = datasets.map(([path, entity]) => {
              const value: unknown = entity.value
              throwRangeError(current)

              if (!isNumericTypedArray(value)) {
                throw new Error(`H5 dataset ${path} does not hold numbers.`)
              }

              return value
            })
            const [data, indices, indptr] = arrays as [
              NumericTypedArray,
              NumericTypedArray,
              NumericTypedArray,
            ]

            keptCsr.set(paths.data, { data, indices, indptr, rows: indptr.length - 1 })
            keptArrays.set(paths.data, data)
            keptArrays.set(paths.indices, indices)
            keptArrays.set(paths.indptr, indptr)
          }

          respond({ id: request.id, ok: true, op: 'csr-keep' }, [])
          return
        }
        case 'csr-row-sums': {
          const matrix = expectKeptCsr(request.data)
          const sums = CsrRowSums.of(request.cols, request.matrixCols)

          if (sums === null) {
            throw new Error('A CSR row sum asked for a column outside the matrix.')
          }

          const counts = sumCsrRows(matrix, request.rows, sums)
          respond({ id: request.id, ok: true, op: 'csr-row-sums', sums: counts }, [
            counts.buffer,
          ])
          return
        }
        case 'csr-gene-values': {
          const matrix = expectKeptCsr(request.data)
          const columns = await geneValuesFromCsr(
            { ...matrix, cols: request.matrixCols },
            request.cols,
          )
          respond(
            { id: request.id, ok: true, op: 'csr-gene-values', columns },
            columns.flatMap((column) => [column.rows.buffer, column.values.buffer]),
          )
          return
        }
        case 'tree': {
          const current = expectOpen()
          const tree = h5TreeGroup(
            current.h5wasm,
            current.file,
            h5TreeScope(request.paths),
          )
          throwRangeError(current)
          respond({ id: request.id, ok: true, op: 'tree', tree }, [])
          return
        }
        case 'structure': {
          const current = expectOpen()
          const structure = walkH5Structure(
            current.h5wasm,
            current.file,
            request.rootName,
            {
              ...(request.maxNodes === undefined ? {} : { maxNodes: request.maxNodes }),
              onProgress: (count) => {
                respond({ id: request.id, ok: true, op: 'progress', count }, [])
              },
              check: () => {
                throwRangeError(current)
              },
            },
          )
          respond({ id: request.id, ok: true, op: 'structure', structure }, [])
          return
        }
        case 'preview': {
          const current = expectOpen()
          const entity = current.file.get(request.path)
          throwRangeError(current)

          if (!(entity instanceof current.h5wasm.Dataset)) {
            throw new Error(`H5 path ${request.path} is not a dataset.`)
          }

          await prepareFilters(current, request.path, entity)
          const preview = previewH5Dataset(await current.h5wasm.ready, entity, () => {
            throwRangeError(current)
          })
          respond({ id: request.id, ok: true, op: 'preview', preview }, [])
          return
        }
        case 'stats': {
          const current = expectOpen()
          let keptBytes = 0

          for (const array of keptArrays.values()) keptBytes += array.byteLength

          respond(
            {
              id: request.id,
              ok: true,
              op: 'stats',
              range: rangeStats(current),
              memoryBytes:
                (await current.h5wasm.ready).HEAPU8.buffer.byteLength +
                (current.range?.cache.heldBytes ?? 0) +
                keptBytes,
            },
            [],
          )
          return
        }
        case 'matrix-cells': {
          const current = expectOpen()
          // Kept only once its reads are known to be good.
          const reader =
            matrixReader ??
            featureBarcodeMatrixH5Reader(current.file as unknown as H5FileLike)
          throwRangeError(current)
          matrixReader =
            reader.barcodeCount <=
            (options.maxKeptMatrixBarcodes ?? MAX_KEPT_MATRIX_BARCODES)
              ? reader
              : null
          const cells = packGexResult(reader(request.elementIds))
          throwRangeError(current)
          respond(
            { id: request.id, ok: true, op: 'matrix-cells', cells },
            gexPayloadTransferables(cells),
          )
          return
        }
        case 'feature-slice': {
          const current = expectOpen()
          // Its metadata and gene index, kept once known to be good.
          const slice =
            featureSlice ??
            createVisiumFeatureSliceCache(
              current.file as unknown as FeatureSliceH5FileLike,
            )
          throwRangeError(current)
          featureSlice = slice
          const cells = packGexResult(
            gexFromVisiumFeatureSliceLoadedH5(slice, request.targets, request.genes, {
              binSizeMicrometers: request.binSizeMicrometers,
            }),
          )
          throwRangeError(current)
          respond(
            { id: request.id, ok: true, op: 'feature-slice', cells },
            gexPayloadTransferables(cells),
          )
          return
        }
        case 'feature-slice-metadata': {
          const current = expectOpen()
          const metadata =
            featureSlice?.metadata ??
            readVisiumFeatureSliceMetadata(
              current.file as unknown as FeatureSliceH5FileLike,
            )
          throwRangeError(current)
          respond(
            { id: request.id, ok: true, op: 'feature-slice-metadata', metadata },
            [],
          )
          return
        }
      }
    } catch (thrown) {
      // A failed range read explains whatever h5wasm threw after it.
      const cause = open?.range?.takeError() ?? thrown

      if (
        replay &&
        signedUrl !== null &&
        !(cause instanceof S3AccessError) &&
        signedS3UrlNow('GET', signedUrl, SIGNED_READ_ENDING_MS) === undefined
      ) {
        await processRequest(request, false)
        return
      }

      respond(
        {
          id: request.id,
          ok: false,
          ...workerErrorFields(cause),
        },
        [],
      )
    }
  }

  return {
    handle(request) {
      const run = queue.then(() => processRequest(request))
      queue = run
      return run
    },
    close() {
      const current = open
      open = null
      privateUrl = null
      matrixReader = null
      featureSlice = null
      keptCsr.clear()
      keptArrays.clear()

      if (current !== null) {
        closeH5File(current)
      }
    },
  }
}

// A read of a whole 1-D dataset, or of one range of it.
function isVectorSlice(slice: H5FileSlice | undefined): boolean {
  return slice === undefined || (slice.length === 1 && slice[0] !== null)
}

function rangeStats(open: OpenH5File): H5FileRangeStats | null {
  return open.range === null
    ? null
    : { size: open.range.cache.size, ...open.range.cache.stats() }
}

// h5wasm takes `[]` for a whole dimension.
function h5wasmRanges(slice: H5FileSlice): ([] | [number, number])[] {
  return slice.map((range) => (range === null ? [] : [range[0], range[1]]))
}

function throwRangeError(open: OpenH5File): void {
  const error = open.range?.takeError()

  if (error) {
    throw error
  }
}

function closeH5File(open: OpenH5File): void {
  try {
    open.file.close()
  } catch {
    // Closing is best effort; the file system entry is removed below.
  }

  try {
    open.fs.unlink(open.fileName)
  } catch {
    // The entry is gone already.
  }
}

async function openSource(
  source: H5FileSource,
  options: H5FileHandlerOptions,
): Promise<OpenH5File> {
  if (source.kind === 'bytes') {
    return openH5File(source.bytes)
  }

  if (source.kind === 'file') {
    return openLocalFile(source, options)
  }

  if (options.createRangeRead === undefined) {
    if (source.rangeOnly === true || source.window !== undefined) {
      throw rangeUnsupportedError(`${source.label} cannot be read by range here.`)
    }

    return openH5File(
      await fetchWholeFile(source, 'range requests are not available for this read'),
    )
  }

  return openUrlByRange(source, options.createRangeRead)
}

function rangeUnsupportedError(message: string): Error {
  const error = new Error(message)
  error.name = H5_RANGE_UNSUPPORTED_ERROR
  return error
}

// Downloads the file whole, up to H5_WHOLE_FILE_MAX_BYTES. `why` says why it
// cannot be read by range, for the error that refuses a larger one.
async function fetchWholeFile(source: UrlSource, why: string): Promise<Uint8Array> {
  const response = await fetchWithRetry(source.url)

  if (!response.ok) {
    throw new Error(`${source.label} returned HTTP ${response.status}.`)
  }

  return readWholeBody(source, response, why)
}

// The body of a reply that is the whole file, read through a count so that a
// file over the limit stops being downloaded when it passes it, or at once
// when its Content-Length (which may count a compressed body, and so is only
// ever a lower bound) says it will.
async function readWholeBody(
  source: UrlSource,
  response: Response,
  why: string,
): Promise<Uint8Array> {
  const header = response.headers.get('content-length')
  const declared = header === null ? Number.NaN : Number(header)
  // Cancels through the reader once the body is locked to one.
  const tooLarge = async (
    byteLength: number | undefined,
    reader?: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<never> => {
    await (reader ?? response.body)?.cancel().catch(() => undefined)
    throw new H5WholeFileTooLargeError(source.label, why, byteLength)
  }

  if (Number.isFinite(declared) && declared > H5_WHOLE_FILE_MAX_BYTES) {
    return tooLarge(declared)
  }

  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer())

    return bytes.byteLength > H5_WHOLE_FILE_MAX_BYTES ? tooLarge(bytes.byteLength) : bytes
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0

  for (;;) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    received += value.byteLength

    if (received > H5_WHOLE_FILE_MAX_BYTES) {
      return tooLarge(Number.isFinite(declared) ? declared : undefined, reader)
    }

    chunks.push(value)
  }

  const bytes = new Uint8Array(received)
  let offset = 0

  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  return bytes
}

function formatMebibytes(byteLength: number): string {
  return `${Math.round(byteLength / (1024 * 1024)).toLocaleString()} MiB`
}

// The first request reads the start of the file, where HDF5 keeps its
// superblock and root group, and tells whether the server answers ranges.
async function openUrlByRange(
  source: UrlSource,
  createRangeRead: (url: string, label: string) => SyncRangeRead,
): Promise<OpenH5File> {
  const { window } = source
  const offset = window?.offset ?? 0
  // A window is a stored entry of a zip, which may be shorter than the first
  // read.
  const firstBytes =
    window === undefined
      ? RANGE_FIRST_FETCH_BYTES
      : Math.min(RANGE_FIRST_FETCH_BYTES, window.byteLength)

  // An empty entry is no HDF5 file; opening it says so.
  if (firstBytes === 0) {
    return openH5File(new Uint8Array(0))
  }

  const response = await fetchWithRetry(source.url, {
    headers: { Range: `bytes=${offset}-${offset + firstBytes - 1}` },
  })

  if (!response.ok) {
    throw new Error(`${source.label} returned HTTP ${response.status}.`)
  }

  // A server that ignores Range sends the whole file, which for a window is
  // the whole archive.
  if (response.status !== 206) {
    if (source.rangeOnly === true || window !== undefined) {
      await response.body?.cancel().catch(() => undefined)
      throw rangeUnsupportedError(
        `${source.label} ignored a range request (HTTP ${response.status}).`,
      )
    }

    return openH5File(
      await readWholeBody(
        source,
        response,
        `the host did not answer range requests (HTTP ${response.status})`,
      ),
    )
  }

  const head = new Uint8Array(await response.arrayBuffer())
  // Content-Range gives a window's archive, not the entry in it.
  const size =
    window?.byteLength ??
    contentRangeSize(response.headers.get('content-range')) ??
    source.byteLength ??
    (await headContentLength(source.url))

  // HDF5 needs the file's size, so a file of unknown size is read whole.
  if (size === null) {
    if (source.rangeOnly === true) {
      throw rangeUnsupportedError(`${source.label} did not give its size.`)
    }

    return openH5File(await fetchWholeFile(source, 'the host did not give its size'))
  }

  if (head.byteLength >= size) {
    return openH5File(head.subarray(0, size))
  }

  if (head.byteLength !== RANGE_FIRST_FETCH_BYTES) {
    throw new Error(
      `${source.label} returned ${head.byteLength} bytes for its first ${RANGE_FIRST_FETCH_BYTES}.`,
    )
  }

  const read = createRangeRead(source.url, source.label)

  return openRangeFile(
    size,
    offset === 0 ? read : (start, end) => read(offset + start, offset + end),
    head,
  )
}

// Mounts a file that `read` serves by range, `head` being its first bytes.
async function openRangeFile(
  size: number,
  read: SyncRangeRead,
  head: Uint8Array,
): Promise<OpenH5File> {
  const cache = new RangeBlockCache(size, read, { head })
  const { h5wasm, fs } = await loadH5wasm()
  const fileName = nextFileName()
  const range = mountRangeFile(fs, fileName.slice(1), cache)

  return openFileSystemEntry(h5wasm, fs, fileName, range)
}

// A file from disk is read in parts the way a URL is, so a multi-gigabyte
// matrix is not copied into h5wasm's memory to browse its structure.
async function openLocalFile(
  source: LocalFileSource,
  options: H5FileHandlerOptions,
): Promise<OpenH5File> {
  const { file, label } = source

  if (options.createFileRead === undefined) {
    // No synchronous reads here (the main thread, where there is no Worker).
    if (file.size > H5_WHOLE_FILE_MAX_BYTES) {
      throw new Error(
        `${label} is ${formatMebibytes(file.size)}, over the ${formatMebibytes(H5_WHOLE_FILE_MAX_BYTES)} limit for a local file read whole, which is how it must be read here.`,
      )
    }

    return openH5File(new Uint8Array(await file.arrayBuffer()))
  }

  const read = options.createFileRead(file)
  const head = read(0, Math.min(RANGE_FIRST_FETCH_BYTES, file.size))

  if (head.byteLength >= file.size) {
    return openH5File(head)
  }

  return openRangeFile(file.size, read, head)
}

// Content-Length is readable under CORS where Content-Range often is not. A
// host that refuses HEAD to scripts is asked for the first byte instead
// (fetchHead).
async function headContentLength(url: string): Promise<number | null> {
  try {
    const response = await fetchHead(datasetFetch, url)
    const size = Number(response.headers.get('content-length') ?? Number.NaN)

    return response.ok && Number.isSafeInteger(size) && size > 0 ? size : null
  } catch {
    return null
  }
}

async function loadH5wasm(): Promise<{ readonly h5wasm: H5wasm; readonly fs: H5wasmFs }> {
  const h5wasm = (await import('h5wasm')).default
  const { FS } = await h5wasm.ready
  return { h5wasm, fs: FS as unknown as H5wasmFs }
}

function nextFileName(): string {
  const fileName = `/h5-file-${nextFileNumber}.h5`
  nextFileNumber += 1
  return fileName
}

async function openH5File(bytes: Uint8Array): Promise<OpenH5File> {
  const { h5wasm, fs } = await loadH5wasm()
  const fileName = nextFileName()

  // MEMFS keeps `bytes` rather than copying them; they were transferred here
  // or are not used again.
  fs.writeFile(fileName, bytes, { canOwn: true })
  return openFileSystemEntry(h5wasm, fs, fileName, null)
}

function openFileSystemEntry(
  h5wasm: H5wasm,
  fs: H5wasmFs,
  fileName: string,
  range: MountedRangeFile | null,
): OpenH5File {
  try {
    const file = new h5wasm.File(fileName, 'r')
    const rangeError = range?.takeError()

    if (rangeError) {
      throw rangeError
    }

    // h5wasm returns a file with a negative ID, rather than throwing, when
    // HDF5 cannot open the bytes.
    if (file.file_id < 0n) {
      throw new Error('The file is not a readable HDF5 file.')
    }

    return { h5wasm, fs, file, fileName, range }
  } catch (cause) {
    const error = range?.takeError() ?? cause
    try {
      fs.unlink(fileName)
    } catch {
      // The open error is more useful than a cleanup failure.
    }

    throw error
  }
}

// The children a walk visits below a group: by name (or `*` and a suffix),
// each with its own scope. Null visits every child, and theirs.
type H5TreeScope = ReadonlyMap<string, H5TreeScope> | null

type H5TreeScopeBuilder = Map<string, H5TreeScopeBuilder | null>

function h5TreeScope(paths: readonly string[] | undefined): H5TreeScope {
  if (paths === undefined) {
    return null
  }

  const root: H5TreeScopeBuilder = new Map()

  for (const path of paths) {
    const parts = path.split('/').filter((part) => part.length > 0)
    let scope = root

    for (const [index, part] of parts.entries()) {
      const child = scope.get(part)

      if (index === parts.length - 1) {
        scope.set(part, null)
        break
      }

      // A path below one walked whole adds nothing.
      if (child === null) {
        break
      }

      const next: H5TreeScopeBuilder = child ?? new Map()
      scope.set(part, next)
      scope = next
    }
  }

  return root
}

function h5TreeGroup(
  h5wasm: H5wasm,
  group: H5wasmGroup,
  scope: H5TreeScope = null,
): H5TreeGroup {
  const children: (readonly [string, H5TreeNode])[] = []

  for (const name of group.keys()) {
    const childScope = scope === null ? null : h5TreeScopeChild(scope, name)

    if (childScope === undefined) {
      continue
    }

    const child = h5TreeNode(h5wasm, group.get(name), childScope)

    if (child !== null) {
      children.push([name, child])
    }
  }

  return { kind: 'group', attrs: h5TreeAttrs(group), children }
}

// A child's scope, or undefined for a child the walk leaves out. A part of a
// tree path may be `*` and a suffix, for each child whose name ends with it,
// such as `uns/*_colors`.
function h5TreeScopeChild(
  scope: ReadonlyMap<string, H5TreeScope>,
  name: string,
): H5TreeScope | undefined {
  if (scope.has(name)) {
    return scope.get(name) ?? null
  }

  for (const [part, childScope] of scope) {
    if (part.startsWith('*') && name.endsWith(part.slice(1))) {
      return childScope
    }
  }

  return undefined
}

// Links, committed datatypes and references are left out, as the readers only
// walk groups and datasets.
function h5TreeNode(
  h5wasm: H5wasm,
  entity: unknown,
  scope: H5TreeScope,
): H5TreeNode | null {
  if (entity instanceof h5wasm.Group) {
    return h5TreeGroup(h5wasm, entity, scope)
  }

  if (entity instanceof h5wasm.Dataset) {
    const metadata = datasetMetadata(entity)
    return {
      kind: 'dataset',
      attrs: h5TreeAttrs(entity),
      shape: metadata?.shape ?? null,
      itemSize: metadata?.size ?? null,
    }
  }

  return null
}

function datasetMetadata(
  dataset: H5wasmDataset,
): { readonly shape: readonly number[] | null; readonly size: number } | null {
  try {
    return dataset.metadata
  } catch {
    return null
  }
}

// An attribute h5wasm cannot read (an unsupported dtype) is left out, as the
// main-thread reader only met it when it asked for that attribute.
function h5TreeAttrs(entity: H5wasmGroup | H5wasmDataset): H5TreeAttrs {
  const attrs: (readonly [string, unknown])[] = []
  let records: Record<string, { readonly value: unknown }>

  try {
    records = entity.attrs
  } catch {
    return attrs
  }

  for (const [name, attribute] of Object.entries(records)) {
    try {
      attrs.push([name, attribute.value])
    } catch {
      // Skipped; see above.
    }
  }

  return attrs
}
