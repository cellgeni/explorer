import { connectS3Access } from './s3Access'
import { connectZipFolders } from './zipFolder'
import { workerFailureError } from '../workers/workerStartError'
import { transferablesOf } from '../workers/h5FileTransfer'
import { errorFromWorker } from '../workers/workerError'
import { unpackGexResult } from '../workers/h5MatrixCellsPayload'
import type { SharedLoad } from '../utils/sharedLoad'
import type { GexResult } from './gexTypes'
import type { H5StructureWalk, H5ValuePreview } from './h5StructureTypes'
import type { VisiumFeatureSliceMetadata } from './visiumFeatureSliceH5'
import type {
  H5FileCsrPaths,
  H5FileFeatureSliceTarget,
  H5FileRangeStats,
  H5FileSlice,
  H5FileSource,
  H5FileWindow,
  H5FileWorkerRequest,
  H5FileWorkerResponse,
  H5TreeGroup,
  H5TreeNode,
} from '../workers/h5FileMessages'
import type { H5FileHandler, H5FileHandlerOptions } from '../workers/h5FileCore'
import { abortError } from '../utils/abort'
import {
  LiveInstances,
  registerMemoryReporter,
  sumReportedBytes,
} from './memoryTelemetry'

// An HDF5 file opened with h5wasm in its own worker, so copying it into
// h5wasm's file system and decoding its datasets stay off the main thread.
// Each file has a worker; terminating it frees the file and h5wasm's heap,
// which cannot shrink.

export interface H5WorkerLike {
  onmessage: ((event: MessageEvent<H5FileWorkerResponse>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(message: H5FileWorkerRequest, transfer: Transferable[]): void
  terminate(): void
}

export type H5WorkerFactory = () => H5WorkerLike

export interface OpenH5WorkerFileOptions {
  // Return the file's groups, datasets and attributes as `tree`.
  readonly tree?: boolean
  // Walk only these paths and the groups above them (see `H5FileOpenRequest`).
  readonly treePaths?: readonly string[]
  readonly signal?: AbortSignal
  readonly workerFactory?: H5WorkerFactory
}

export interface OpenH5WorkerFileFromUrlOptions extends OpenH5WorkerFileOptions {
  // Fail with an error named `H5_RANGE_UNSUPPORTED_ERROR`, rather than read the
  // file whole, when the server does not answer range requests.
  readonly rangeOnly?: boolean
  // The file's size from a HEAD already sent, for a host that hides
  // Content-Range from scripts, so the worker need not send another.
  readonly byteLength?: number
  // The file is these bytes of the URL, such as a stored entry of a zip. It is
  // read by range only, whatever `rangeOnly` says.
  readonly window?: H5FileWindow
}

export interface H5WorkerFileReadOptions {
  // A hyperslab of a numeric dataset rather than its whole value.
  readonly slice?: H5FileSlice
  readonly signal?: AbortSignal
}

export interface H5WorkerFile {
  readonly tree: H5TreeGroup | null
  // The file's size and the range reads that opened it; null unless it is
  // read by range.
  readonly range: H5FileRangeStats | null
  // A dataset's whole value: a typed array, strings, or a scalar; or a slice.
  read(path: string, options?: H5WorkerFileReadOptions): Promise<unknown>
  // The range reads made so far; null unless the file is read by range.
  rangeStats(): Promise<H5FileRangeStats | null>
  // Rows of a 10x feature-barcode matrix (`/matrix`) by barcode.
  matrixCells<ElementId extends string>(
    elementIds: readonly ElementId[],
    signal?: AbortSignal,
  ): Promise<GexResult<ElementId>>
  // Selected genes of a Visium HD feature_slice.h5 for bins of one size.
  featureSlice<ElementId extends string>(
    targets: readonly (H5FileFeatureSliceTarget & { readonly id: ElementId })[],
    genes: readonly string[],
    binSizeMicrometers: number,
    signal?: AbortSignal,
  ): Promise<GexResult<ElementId>>
  // A Visium HD feature_slice.h5's metadata, without its feature names.
  featureSliceMetadata(signal?: AbortSignal): Promise<VisiumFeatureSliceMetadata>
  // Keeps a CSR matrix's arrays in the worker (see `H5FileCsrKeepRequest`).
  keepCsr(paths: H5FileCsrPaths, signal?: AbortSignal): Promise<void>
  // Each row's values of `cols` added up, from a kept matrix. `rows` is
  // transferred.
  csrRowSums(
    data: string,
    rows: Int32Array,
    cols: readonly number[],
    matrixCols: number,
    signal?: AbortSignal,
  ): Promise<Float64Array>
  // Each of `cols`' stored values other than 0, by row, from a kept matrix.
  csrGeneValues(
    data: string,
    cols: readonly number[],
    matrixCols: number,
    signal?: AbortSignal,
  ): Promise<readonly { readonly rows: Uint32Array; readonly values: Float32Array }[]>
  // The root's tree with just these paths below it, each whole, for groups
  // the open's tree left out.
  readTree(paths: readonly string[], signal?: AbortSignal): Promise<H5TreeGroup>
  // Every group, dataset and link, with attributes, for Browse File.
  structure(options: H5WorkerFileStructureOptions): Promise<H5StructureWalk>
  // The first values of a dataset.
  preview(path: string, signal?: AbortSignal): Promise<H5ValuePreview>
  close(): void
}

type H5FileWorkerSuccess = Exclude<
  Extract<H5FileWorkerResponse, { readonly ok: true }>,
  { readonly op: 'progress' }
>

export interface H5WorkerFileStructureOptions {
  // Names the root node.
  readonly rootName: string
  readonly maxNodes?: number
  // The objects read so far, as the walk goes.
  readonly onProgress?: (count: number) => void
  readonly signal?: AbortSignal
}

// The node at a slash-separated path below `group`, or undefined.
export function h5TreeNodeAt(group: H5TreeGroup, path: string): H5TreeNode | undefined {
  let current: H5TreeNode | undefined = group

  for (const part of path.split('/')) {
    if (part.length === 0) {
      continue
    }

    current =
      current?.kind === 'group'
        ? current.children.find(([name]) => name === part)?.[1]
        : undefined
  }

  return current
}

// Closes `file` and removes it from a cache of files kept open per URL, so the
// next read opens the file in a new worker. A read that fails partway, such as
// a range request, can leave h5wasm's module in a bad state.
export function dropSharedH5WorkerFile(
  cache: Map<string, SharedLoad<H5WorkerFile>>,
  url: string,
  file: H5WorkerFile,
): void {
  const entry = cache.get(url)

  if (entry !== undefined) {
    void entry.promise.then((cached) => {
      if (cached === file && cache.get(url) === entry) {
        cache.delete(url)
      }
    })
  }

  file.close()
}

// Terminates a worker whose file is no longer referenced, for readers such as
// an H5AD dataset that have no close step.
const workerRegistry =
  typeof FinalizationRegistry === 'undefined'
    ? null
    : new FinalizationRegistry<H5WorkerConnection>((connection) => {
        connection.terminate()
      })

// `bytes` is transferred to the worker, so it is unusable afterwards.
export function openH5WorkerFile(
  bytes: Uint8Array,
  options: OpenH5WorkerFileOptions = {},
): Promise<H5WorkerFile> {
  return openH5WorkerFileFromSource({ kind: 'bytes', bytes }, options)
}

// The worker reads the file itself, by range when the server allows it, so
// h5wasm fetches only what is read. An abort during the open terminates the
// worker, which cancels the download. `label` names the file in an HTTP error.
export function openH5WorkerFileFromUrl(
  url: string,
  label: string,
  options: OpenH5WorkerFileFromUrlOptions = {},
): Promise<H5WorkerFile> {
  return openH5WorkerFileFromSource(
    {
      kind: 'url',
      url,
      label,
      ...(options.rangeOnly === true ? { rangeOnly: true } : {}),
      ...(options.byteLength === undefined ? {} : { byteLength: options.byteLength }),
      ...(options.window === undefined ? {} : { window: options.window }),
    },
    options,
  )
}

// The worker reads a file picked from disk itself, in parts, so only what is
// read leaves the disk and nothing is uploaded.
export function openH5WorkerFileFromLocalFile(
  file: File,
  options: OpenH5WorkerFileOptions = {},
): Promise<H5WorkerFile> {
  return openH5WorkerFileFromSource({ kind: 'file', file, label: file.name }, options)
}

async function openH5WorkerFileFromSource(
  source: H5FileSource,
  options: OpenH5WorkerFileOptions,
): Promise<H5WorkerFile> {
  const connection = new H5WorkerConnection(
    (options.workerFactory ?? createDefaultH5Worker)(),
  )

  try {
    const response = await connection.request(
      (id) => ({
        id,
        op: 'open',
        source,
        tree: options.tree === true,
        ...(options.treePaths === undefined ? {} : { treePaths: options.treePaths }),
      }),
      source.kind === 'bytes' ? transferablesOf(source.bytes) : [],
      options.signal,
    )

    if (response.op !== 'open') {
      throw new Error('The H5 file worker answered an open with another reply.')
    }

    return createH5WorkerFile(connection, response.tree, response.range)
  } catch (error) {
    connection.terminate()
    throw error
  }
}

function createH5WorkerFile(
  connection: H5WorkerConnection,
  tree: H5TreeGroup | null,
  range: H5FileRangeStats | null,
): H5WorkerFile {
  const file: H5WorkerFile = {
    tree,
    range,
    async read(path, options = {}) {
      const response = await connection.request(
        (id) => ({
          id,
          op: 'read',
          path,
          ...(options.slice === undefined ? {} : { slice: options.slice }),
        }),
        [],
        options.signal,
      )
      return response.op === 'read' ? response.value : undefined
    },
    async rangeStats() {
      const response = await connection.request((id) => ({ id, op: 'stats' }), [])
      return response.op === 'stats' ? response.range : null
    },
    async matrixCells(elementIds, signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'matrix-cells', elementIds: [...elementIds] }),
        [],
        signal,
      )

      if (response.op !== 'matrix-cells') {
        throw new Error('The H5 file worker answered a matrix read with another reply.')
      }

      return unpackGexResult(response.cells)
    },
    async featureSlice(targets, genes, binSizeMicrometers, signal) {
      const response = await connection.request(
        (id) => ({
          id,
          op: 'feature-slice',
          targets: targets.map((target) => ({
            id: target.id,
            row: target.row,
            col: target.col,
          })),
          genes: [...genes],
          binSizeMicrometers,
        }),
        [],
        signal,
      )

      if (response.op !== 'feature-slice') {
        throw new Error(
          'The H5 file worker answered a Feature Slice read with another reply.',
        )
      }

      return unpackGexResult(response.cells)
    },
    async featureSliceMetadata(signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'feature-slice-metadata' }),
        [],
        signal,
      )

      if (response.op !== 'feature-slice-metadata') {
        throw new Error(
          'The H5 file worker answered a Feature Slice metadata read with another reply.',
        )
      }

      return response.metadata
    },
    async keepCsr(paths, signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'csr-keep', paths }),
        [],
        signal,
      )

      if (response.op !== 'csr-keep') {
        throw new Error('The H5 file worker answered a CSR keep with another reply.')
      }
    },
    async csrRowSums(data, rows, cols, matrixCols, signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'csr-row-sums', data, rows, cols: [...cols], matrixCols }),
        [rows.buffer],
        signal,
      )

      if (response.op !== 'csr-row-sums') {
        throw new Error('The H5 file worker answered a CSR row sum with another reply.')
      }

      return response.sums
    },
    async csrGeneValues(data, cols, matrixCols, signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'csr-gene-values', data, cols: [...cols], matrixCols }),
        [],
        signal,
      )

      if (response.op !== 'csr-gene-values') {
        throw new Error(
          'The H5 file worker answered a CSR gene value read with another reply.',
        )
      }

      return response.columns
    },
    async readTree(paths, signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'tree', paths: [...paths] }),
        [],
        signal,
      )

      if (response.op !== 'tree') {
        throw new Error('The H5 file worker answered a tree read with another reply.')
      }

      return response.tree
    },
    async structure({ rootName, maxNodes, onProgress, signal }) {
      const response = await connection.request(
        (id) => ({
          id,
          op: 'structure',
          rootName,
          ...(maxNodes === undefined ? {} : { maxNodes }),
        }),
        [],
        signal,
        onProgress,
      )

      if (response.op !== 'structure') {
        throw new Error(
          'The H5 file worker answered a structure read with another reply.',
        )
      }

      return response.structure
    },
    async preview(path, signal) {
      const response = await connection.request(
        (id) => ({ id, op: 'preview', path }),
        [],
        signal,
      )

      if (response.op !== 'preview') {
        throw new Error('The H5 file worker answered a preview with another reply.')
      }

      return response.preview
    },
    close() {
      workerRegistry?.unregister(file)
      connection.terminate()
    },
  }

  workerRegistry?.register(file, connection, file)
  return file
}

// Every open file's worker, for the memory table (O20). A worker asked while
// it reads answers after the read.
const liveConnections = new LiveInstances<H5WorkerConnection>()
registerMemoryReporter('H5 files', () => {
  const connections = [...liveConnections]

  return {
    entries: connections.length,
    workers: connections.length,
    bytes:
      connections.length === 0
        ? 0
        : sumReportedBytes(connections.map((connection) => connection.memoryBytes())),
  }
})

interface QueuedRequest {
  readonly message: (id: number) => H5FileWorkerRequest
  readonly transfer: Transferable[]
  readonly onProgress: ((count: number) => void) | undefined
  readonly resolve: (response: H5FileWorkerSuccess) => void
  readonly reject: (error: Error) => void
}

// Holds no reference to the file object, so the registry above can collect it.
// Requests go to the worker one at a time. Its reads block, by range on a
// remote file, so a request still waiting here can be cancelled, and a viewer
// that moves on does not leave the reads it no longer wants ahead of its next.
class H5WorkerConnection {
  private readonly worker: H5WorkerLike
  private readonly waiting: QueuedRequest[] = []
  // `request` is null once its caller has stopped waiting for the reply.
  private sent: { readonly id: number; request: QueuedRequest | null } | null = null
  private nextRequestId = 1
  private failure: Error | null = null
  // One memory question at a time, however often the table asks.
  private memoryRequest: Promise<number | null> | null = null

  constructor(worker: H5WorkerLike) {
    this.worker = worker
    liveConnections.add(this)
    worker.onmessage = (event) => {
      const response = event.data
      const sent = this.sent

      if (sent === null || sent.id !== response.id) {
        return
      }

      if (response.ok && response.op === 'progress') {
        sent.request?.onProgress?.(response.count)
        return
      }

      this.sent = null

      if (response.ok) {
        sent.request?.resolve(response)
      } else {
        sent.request?.reject(errorFromWorker(response, 'H5FileWorkerError'))
      }

      this.sendNext()
    }
    worker.onerror = (event) => {
      this.fail(workerFailureError(event.message, 'The H5 file worker failed.'))
    }
  }

  request(
    message: (id: number) => H5FileWorkerRequest,
    transfer: Transferable[],
    signal?: AbortSignal,
    onProgress?: (count: number) => void,
  ): Promise<H5FileWorkerSuccess> {
    if (this.failure !== null) {
      return Promise.reject(this.failure)
    }

    if (signal?.aborted === true) {
      return Promise.reject(abortError(signal))
    }

    return new Promise<H5FileWorkerSuccess>((resolve, reject) => {
      const handleAbort = () => {
        const index = this.waiting.indexOf(request)

        if (index >= 0) {
          this.waiting.splice(index, 1)
        } else if (this.sent?.request === request) {
          // The worker finishes it; the next request waits for that.
          this.sent.request = null
        } else {
          return
        }

        request.reject(abortError(signal as AbortSignal))
      }
      const cleanup = () => {
        signal?.removeEventListener('abort', handleAbort)
      }
      const request: QueuedRequest = {
        message,
        transfer,
        onProgress,
        resolve: (response) => {
          cleanup()
          resolve(response)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
      }

      signal?.addEventListener('abort', handleAbort, { once: true })
      this.waiting.push(request)
      this.sendNext()
    })
  }

  terminate(): void {
    this.fail(new Error('The H5 file was closed.'))
    this.worker.terminate()
  }

  // What the worker holds for its file (`H5FileStatsResponse`), or null if
  // it has failed.
  memoryBytes(): Promise<number | null> {
    this.memoryRequest ??= this.request((id) => ({ id, op: 'stats' }), [])
      .then(
        (response) => (response.op === 'stats' ? response.memoryBytes : null),
        () => null,
      )
      .finally(() => {
        this.memoryRequest = null
      })

    return this.memoryRequest
  }

  private sendNext(): void {
    if (this.sent !== null || this.failure !== null) {
      return
    }

    const request = this.waiting.shift()

    if (request === undefined) {
      return
    }

    const id = this.nextRequestId
    this.nextRequestId += 1
    this.sent = { id, request }

    try {
      this.worker.postMessage(request.message(id), request.transfer)
    } catch (cause) {
      this.sent = null
      request.reject(cause instanceof Error ? cause : new Error(String(cause)))
      this.sendNext()
    }
  }

  private fail(error: Error): void {
    this.failure ??= error
    liveConnections.delete(this)
    const sent = this.sent?.request ?? null
    this.sent = null
    sent?.reject(error)

    for (const request of this.waiting.splice(0)) {
      request.reject(error)
    }
  }
}

function createDefaultH5Worker(): H5WorkerLike {
  if (typeof Worker === 'undefined') {
    return createInProcessH5Worker()
  }

  const worker = new Worker(new URL('../workers/h5File.worker.ts', import.meta.url), {
    type: 'module',
  })
  // Private buckets' routes and signing port go first (s3Access.ts), and
  // the zip folders whose files it may read (zipFolder.ts).
  const closeS3Access = connectS3Access(worker)
  const closeZipFolders = connectZipFolders(worker)
  const terminate = worker.terminate.bind(worker)
  worker.terminate = () => {
    closeS3Access?.()
    closeZipFolders()
    terminate()
  }

  return worker
}

// Runs the worker's handler on this thread, for environments without Worker.
// Tests pass `createRangeRead` to read a URL by range as the worker does.
export function createInProcessH5Worker(
  handlerOptions: H5FileHandlerOptions = {},
): H5WorkerLike {
  let handler: Promise<H5FileHandler> | null = null
  let terminated = false
  const worker: H5WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      handler ??= import('../workers/h5FileCore').then(({ createH5FileHandler }) =>
        createH5FileHandler((response) => {
          if (!terminated) {
            worker.onmessage?.({ data: response } as MessageEvent<H5FileWorkerResponse>)
          }
        }, handlerOptions),
      )
      void handler.then((current) => (terminated ? undefined : current.handle(message)))
    },
    terminate() {
      terminated = true
      void handler?.then((current) => {
        current.close()
      })
    },
  }

  return worker
}
