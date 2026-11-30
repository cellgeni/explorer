import type * as zarr from 'zarrita'
import { H5AD_MAX_FILE_BYTES } from '../datasets/h5adFormat'
import { isAbortError } from '../utils/abort'
import { zarrChunkCount } from '../zarr/zarrStores'
import type { IcechunkRepository } from '../zarr/icechunkStore'
import type { ConsolidatedZarrStore } from '../zarr/zarrStores'
import type { FolderListingKind } from '../zarr/zarrFolderLister'
import {
  ANNDATA_LAYER_PROBE_MAX,
  analyzeAnnDataSchema,
  type AnnDataDiagnosticRow,
  type AnnDataReaderRules,
  type AnnDataTree,
  type RequestUse,
} from './annDataDiagnostics'
import type { H5WorkerFactory, H5WorkerFile } from './h5WorkerFile'
import type { H5FileRangeStats, H5TreeGroup, H5TreeNode } from '../workers/h5FileMessages'

// The backends the schema checks read: where the tree of an .h5ad file, an
// AnnData Zarr store or an Icechunk repository comes from, and what reading it
// cost. Their heavy modules load only when a check runs.

export interface AnnDataSchemaOptions {
  readonly signal?: AbortSignal
  // The obsm key a dataset manifest names for the coordinates.
  readonly coordinateKey?: string | undefined
}

export interface H5adSchemaOptions extends AnnDataSchemaOptions {
  // The file's size from detection's HEAD.
  readonly byteLength?: number | undefined
  // Starts the H5 file worker; for tests.
  readonly h5WorkerFactory?: H5WorkerFactory | undefined
}

// The reader's rules, taken from it.
export async function annDataReaderRules(): Promise<AnnDataReaderRules> {
  const reader = await import('../datasets/h5adDataset')

  return {
    coordinateKeys: reader.H5AD_COORDINATE_KEYS,
    treePaths: reader.H5AD_TREE_PATHS,
    fileMaxBytes: H5AD_MAX_FILE_BYTES,
    rangeMinFileBytes: reader.H5AD_RANGE_MIN_FILE_BYTES,
    rangeMatrixMaxBytes: reader.H5AD_RANGE_MATRIX_MAX_BYTES,
    denseCellProfileMaxBytes: reader.DENSE_ZARR_CELL_PROFILE_MAX_BYTES,
    isEmbedding: (key, shape, cellCount) =>
      reader.isObsmEmbeddingDataset(key, { shape, value: undefined }, cellCount),
    dataTypeByteSize: reader.zarrDataTypeByteSize,
  }
}

// The obsm names a store walked without a folder listing is probed for, as the
// reader does (`readAnnDataZarrStore`).
export async function annDataObsmKeys(
  coordinateKey: string | undefined,
): Promise<readonly string[]> {
  const reader = await import('../datasets/h5adDataset')

  return Array.from(
    new Set([
      ...(coordinateKey === undefined ? [] : [coordinateKey]),
      ...reader.H5AD_COORDINATE_KEYS,
      ...reader.H5AD_EMBEDDING_DISPLAY_KEYS,
    ]),
  )
}

function schemaRow(
  status: 'warning' | 'fail',
  message: string,
  startedAt: number,
): AnnDataDiagnosticRow {
  return {
    id: 'anndata-schema',
    label: 'AnnData schema',
    // As the other checks: a failure is of a required check.
    required: status === 'fail',
    status,
    message,
    durationMs: Date.now() - startedAt,
  }
}

// ---------------------------------------------------------------------------
// An .h5ad file, by range

// Opens the file in an H5 file worker by range, as the viewer does for a file
// over 64 MiB, walking the groups it walks. A host that does not answer Range
// requests leaves the schema unchecked: reading it would download the file.
export async function h5adSchemaRows(
  url: string,
  options: H5adSchemaOptions,
): Promise<readonly AnnDataDiagnosticRow[]> {
  const startedAt = Date.now()
  const [
    { openH5WorkerFileFromUrl },
    { H5_RANGE_UNSUPPORTED_ERROR },
    { RANGE_FIRST_FETCH_BYTES },
    rules,
  ] = await Promise.all([
    import('./h5WorkerFile'),
    import('../workers/h5FileMessages'),
    import('../workers/rangeBlockCache'),
    annDataReaderRules(),
  ])
  let file: H5WorkerFile

  try {
    file = await openH5WorkerFileFromUrl(url, 'H5AD file', {
      tree: true,
      treePaths: rules.treePaths,
      rangeOnly: true,
      ...(options.byteLength === undefined ? {} : { byteLength: options.byteLength }),
      ...(options.h5WorkerFactory === undefined
        ? {}
        : { workerFactory: options.h5WorkerFactory }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }

    const message = error instanceof Error ? error.message : String(error)

    if (error instanceof Error && error.name === H5_RANGE_UNSUPPORTED_ERROR) {
      return [
        schemaRow(
          'warning',
          `Not checked: ${message} The schema is read by range, and reading it otherwise would download the whole file.`,
          startedAt,
        ),
      ]
    }

    // A file over the range threshold is read this way, so the failure is the
    // viewer's too; a smaller one is downloaded whole instead.
    const rangeRead =
      options.byteLength !== undefined && options.byteLength > rules.rangeMinFileBytes

    return [
      schemaRow(
        rangeRead ? 'fail' : 'warning',
        `The file could not be opened by range: ${message}`,
        startedAt,
      ),
    ]
  }

  const stopClosing = closeWhenAborted(file, options.signal)

  try {
    const open = file.range
    const main = file.tree

    if (main === null) {
      throw new Error('The H5 file worker returned no tree.')
    }

    // layers and raw are outside the open's walk, as in the viewer; they are
    // read for their own rows.
    let extra: H5TreeGroup | null = null
    let extraError: unknown

    try {
      extra = await file.readTree(['layers', 'raw/X', 'raw/var'])
    } catch (error) {
      if (isAbortError(error)) {
        throw error
      }

      extraError = error
    }

    const after = await file.rangeStats()
    const { groups, datasets } = countH5Nodes(main)
    const fileBytes = open?.size ?? options.byteLength ?? null

    return await analyzeAnnDataSchema({
      backend: { kind: 'h5ad', fileBytes },
      tree: h5AnnDataTree({
        main,
        extra,
        extraError,
        read: (path, slice) =>
          file.read(path, {
            ...(slice === undefined ? {} : { slice }),
            ...(options.signal === undefined ? {} : { signal: options.signal }),
          }),
      }),
      rules,
      coordinateKey: options.coordinateKey,
      walk: {
        kind: 'h5ad',
        groups,
        datasets,
        // The range stats leave out the first request, which reads the start of
        // the file and finds out that the host answers ranges.
        open:
          open === null
            ? null
            : {
                requests: open.requests + 1,
                bytes: open.fetchedBytes + Math.min(RANGE_FIRST_FETCH_BYTES, open.size),
              },
        extra: open === null || after === null ? null : rangeDifference(after, open),
      },
    })
  } finally {
    stopClosing()
    file.close()
  }
}

function rangeDifference(after: H5FileRangeStats, before: H5FileRangeStats): RequestUse {
  return {
    requests: after.requests - before.requests,
    bytes: after.fetchedBytes - before.fetchedBytes,
  }
}

// Ends the worker when `signal` aborts, which stops a read under way there.
function closeWhenAborted(
  file: H5WorkerFile,
  signal: AbortSignal | undefined,
): () => void {
  if (signal === undefined) {
    return () => undefined
  }

  const close = () => {
    file.close()
  }

  signal.addEventListener('abort', close, { once: true })

  return () => {
    signal.removeEventListener('abort', close)
  }
}

// ---------------------------------------------------------------------------
// An AnnData Zarr store

export interface ZarrSchemaInput extends AnnDataSchemaOptions {
  readonly store: ConsolidatedZarrStore
  readonly zarrFormat: 2 | 3
  readonly metadata: 'consolidated' | 'walked'
  readonly listing: FolderListingKind | 'zip directory' | null
  readonly url: string
  // The fetcher the store was opened with, and what it has counted.
  readonly fetcher: typeof fetch
  readonly use: { readonly requests: number; readonly bytes: number }
  // What the open itself cost.
  readonly open: RequestUse
}

export async function zarrSchemaRows(
  input: ZarrSchemaInput,
): Promise<readonly AnnDataDiagnosticRow[]> {
  const [zarrita, rules] = await Promise.all([import('zarrita'), annDataReaderRules()])
  const nodes: ZarrNodeEntry[] = input.store.contents().map((node) => ({
    path: node.path === '/' ? '' : node.path,
    kind: node.kind,
  }))
  const known = new Set(nodes.map((node) => node.path.replace(/^\/+/, '')))
  let extraNodes: readonly ZarrNodeEntry[] = []
  let extraMetadata = new Map<string, unknown>()
  let unlisted: string[] =
    input.listing === null && input.metadata === 'walked' ? ['obsm', 'uns/spatial'] : []
  let extra: RequestUse | null = null

  // A walk leaves layers and raw out, as the viewer does, so they are looked
  // for here, with a few requests.
  if (input.metadata === 'walked' && !known.has('raw') && !known.has('layers')) {
    const before = { requests: input.use.requests, bytes: input.use.bytes }
    const probed = await probeWalkedExtras(input)
    extraNodes = probed.nodes
    extraMetadata = probed.metadata
    unlisted = probed.layersListed ? unlisted : [...unlisted, 'layers']
    extra = {
      requests: input.use.requests - before.requests,
      bytes: input.use.bytes - before.bytes,
    }
  }

  const store: zarr.Readable = {
    async get(key, options) {
      return extraMetadata.has(key)
        ? new TextEncoder().encode(JSON.stringify(extraMetadata.get(key)))
        : input.store.get(key, options)
    },
    getRange: (key, range, options) => input.store.getRange(key, range, options),
  }

  return analyzeAnnDataSchema({
    backend: { kind: 'zarr', zarrFormat: input.zarrFormat },
    tree: zarrAnnDataTree({
      zarr: zarrita,
      store,
      zarrFormat: input.zarrFormat,
      nodes: [...nodes, ...extraNodes],
      unlisted,
      dataTypeByteSize: rules.dataTypeByteSize,
    }),
    rules,
    coordinateKey: input.coordinateKey,
    walk: {
      kind: 'zarr',
      metadata: input.metadata,
      listing: input.listing,
      nodes: nodes.length,
      open: input.open,
      extra,
    },
  })
}

// Reads the metadata of /raw (X and var, with var's index) and of each layer
// the host's folder listing names, up to a few: about four requests each.
async function probeWalkedExtras(input: ZarrSchemaInput): Promise<{
  readonly nodes: readonly ZarrNodeEntry[]
  readonly metadata: Map<string, unknown>
  readonly layersListed: boolean
}> {
  const [
    { readV2Node, readV3Node },
    { createZarrFetchStore },
    { createZarrFolderLister },
  ] = await Promise.all([
    import('../datasets/annDataZarrStore'),
    import('../zarr/zarrStores'),
    import('../zarr/zarrFolderLister'),
  ])
  const base = createZarrFetchStore(input.url, { fetcher: input.fetcher })
  const metadata = new Map<string, unknown>()
  const nodes: ZarrNodeEntry[] = []
  const read = async (path: string, kind?: 'array' | 'group') => {
    const node = { path, ...(kind === undefined ? {} : { kind }) }
    const found =
      input.zarrFormat === 3
        ? await readV3Node(base, node, metadata)
        : await readV2Node(base, node, metadata)

    if (found !== null) {
      nodes.push({ path, kind: found.kind })
    }

    return found
  }
  // A matrix: the node, and for a sparse group its three arrays.
  const readMatrix = async (path: string) => {
    const matrix = await read(path)

    if (matrix?.kind === 'group') {
      for (const name of ['data', 'indices', 'indptr']) {
        await read(`${path}/${name}`, 'array')
      }
    }
  }

  const raw = await read('raw')

  // An array named raw holds the encoding null that anndata writes for a table
  // with no raw.
  if (raw?.kind === 'group') {
    await readMatrix('raw/X')
    const rawVar = await read('raw/var')

    if (rawVar?.kind === 'group') {
      const key = typeof rawVar.attrs._index === 'string' ? rawVar.attrs._index : '_index'
      const index = await read(`raw/var/${key}`)

      if (index?.kind === 'group') {
        await read(`raw/var/${key}/values`, 'array')
      }
    }
  }

  const listed = await createZarrFolderLister(input.url, input.fetcher).list('layers')

  for (const name of listed?.folders.slice(0, ANNDATA_LAYER_PROBE_MAX) ?? []) {
    await readMatrix(`layers/${name}`)
  }

  return { nodes, metadata, layersListed: listed !== null }
}

// ---------------------------------------------------------------------------
// An Icechunk repository

export async function icechunkSchemaRows(
  repository: IcechunkRepository,
  options: AnnDataSchemaOptions,
): Promise<readonly AnnDataDiagnosticRow[]> {
  const [zarrita, rules] = await Promise.all([import('zarrita'), annDataReaderRules()])

  return analyzeAnnDataSchema({
    backend: { kind: 'icechunk' },
    tree: zarrAnnDataTree({
      zarr: zarrita,
      store: repository.store,
      zarrFormat: 3,
      nodes: repository.nodes,
      dataTypeByteSize: rules.dataTypeByteSize,
    }),
    rules,
    coordinateKey: options.coordinateKey,
    walk: { kind: 'icechunk', nodes: repository.nodes.length },
  })
}

// ---------------------------------------------------------------------------
// Trees

type AnyConstructor = new (...args: never[]) => object

const TYPED_ARRAY_DTYPES: readonly (readonly [AnyConstructor, string])[] = [
  [Float32Array, 'float32'],
  [Float64Array, 'float64'],
  [Int8Array, 'int8'],
  [Uint8Array, 'uint8'],
  [Int16Array, 'int16'],
  [Uint16Array, 'uint16'],
  [Int32Array, 'int32'],
  [Uint32Array, 'uint32'],
  [BigInt64Array, 'int64'],
  [BigUint64Array, 'uint64'],
]

// The element type h5wasm decoded a value into.
export function dtypeOfValues(value: unknown): string | null {
  return (
    TYPED_ARRAY_DTYPES.find(([constructor]) => value instanceof constructor)?.[1] ?? null
  )
}

function stringList(value: unknown): readonly string[] {
  if (
    typeof value === 'object' &&
    value !== null &&
    Symbol.iterator in value &&
    !ArrayBuffer.isView(value)
  ) {
    const names = Array.from(value as Iterable<unknown>)

    if (names.every((name) => typeof name === 'string')) {
      return names
    }
  }

  throw new Error('the names are not strings')
}

export type H5Slice = readonly (readonly [number, number])[]

// The tree of an .h5ad file read by range: the groups the open walked, and the
// ones a second read looked for (layers and raw).
export function h5AnnDataTree(options: {
  readonly main: H5TreeGroup
  // layers and raw; null when reading them failed with `extraError`.
  readonly extra: H5TreeGroup | null
  readonly extraError?: unknown
  readonly read: (path: string, slice?: H5Slice) => Promise<unknown>
}): AnnDataTree {
  const { main, extra, read } = options
  const roots = extra === null ? [main] : [main, extra]
  const inExtra = (path: string) => /^(layers|raw)(\/|$)/.test(path)
  const requireExtra = (path: string) => {
    if (extra === null && inExtra(path)) {
      throw options.extraError ?? new Error('layers and raw were not read')
    }
  }

  return {
    async node(path) {
      requireExtra(path)

      for (const root of roots) {
        const found = h5NodeAt(root, path)

        if (found !== undefined) {
          const attrs = Object.fromEntries(found.attrs)

          return found.kind === 'group'
            ? { kind: 'group', attrs, array: undefined }
            : {
                kind: 'array',
                attrs,
                array: {
                  shape: found.shape ?? [],
                  chunks: null,
                  dtype: null,
                  itemSize: found.itemSize,
                },
              }
        }
      }

      return undefined
    },
    children(path) {
      requireExtra(path)
      const names = new Set<string>()

      for (const root of roots) {
        const found = h5NodeAt(root, path)

        if (found?.kind === 'group') {
          for (const [name] of found.children) {
            names.add(name)
          }
        }
      }

      return Array.from(names)
    },
    listsAll: () => true,
    async probeDtype(path, shape) {
      return dtypeOfValues(
        await read(
          `/${path}`,
          shape.map((): readonly [number, number] => [0, 1]),
        ),
      )
    },
    async strings(path) {
      return stringList(await read(`/${path}`))
    },
  }
}

function h5NodeAt(root: H5TreeGroup, path: string): H5TreeNode | undefined {
  let current: H5TreeNode | undefined = root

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

export function countH5Nodes(root: H5TreeGroup): { groups: number; datasets: number } {
  const counts = { groups: 0, datasets: 0 }

  for (const [, child] of root.children) {
    if (child.kind === 'group') {
      const inner = countH5Nodes(child)
      counts.groups += 1 + inner.groups
      counts.datasets += inner.datasets
    } else {
      counts.datasets += 1
    }
  }

  return counts
}

export interface ZarrNodeEntry {
  readonly path: string
  readonly kind: 'array' | 'group'
}

// The tree of a Zarr store, or an Icechunk repository, from the groups and
// arrays it lists. Metadata is read through `store`, which answers from the
// metadata already held, so building the tree makes no request.
export function zarrAnnDataTree(options: {
  readonly zarr: typeof zarr
  readonly store: zarr.Readable
  readonly zarrFormat: 2 | 3
  readonly nodes: readonly ZarrNodeEntry[]
  // Paths whose children are only those looked for by name.
  readonly unlisted?: readonly string[]
  readonly dataTypeByteSize: (dataType: string) => number
}): AnnDataTree {
  const { zarr: zarrita, store, zarrFormat, dataTypeByteSize } = options
  const kinds = new Map<string, 'array' | 'group'>([['', 'group']])
  const children = new Map<string, string[]>()

  for (const entry of options.nodes) {
    const path = entry.path.replace(/^\/+|\/+$/g, '')

    if (path === '') {
      continue
    }

    kinds.set(path, entry.kind)
    const slash = path.lastIndexOf('/')
    const parent = slash < 0 ? '' : path.slice(0, slash)
    children.set(parent, [...(children.get(parent) ?? []), path.slice(slash + 1)])
  }

  // A name with trailing spaces is trimmed by URL resolution, so segments are
  // percent-encoded and decoded back, as the reader does.
  const locationOf = (path: string) =>
    path === ''
      ? zarrita.root(store)
      : zarrita.root(store).resolve(path.split('/').map(encodeURIComponent).join('/'))
  const openArray = (path: string) =>
    zarrFormat === 3
      ? zarrita.open.v3(locationOf(path), { kind: 'array' })
      : zarrita.open.v2(locationOf(path), { kind: 'array' })
  const openGroup = (path: string) =>
    zarrFormat === 3
      ? zarrita.open.v3(locationOf(path), { kind: 'group' })
      : zarrita.open.v2(locationOf(path), { kind: 'group' })

  return {
    async node(path) {
      const kind = kinds.get(path)

      if (kind === undefined) {
        return undefined
      }

      if (kind === 'group') {
        const group = await openGroup(path)
        return { kind, attrs: group.attrs, array: undefined }
      }

      const array = await openArray(path)

      return {
        kind,
        attrs: array.attrs,
        array: {
          shape: array.shape,
          chunks: array.chunks,
          dtype: array.dtype,
          itemSize: dataTypeByteSize(array.dtype),
        },
      }
    },
    children: (path) => children.get(path) ?? [],
    listsAll: (path) => !(options.unlisted ?? []).includes(path),
    async strings(path) {
      const chunk = await zarrita.get(await openArray(path))
      return stringList((chunk as { readonly data?: unknown }).data)
    },
    async chunkCounts(include) {
      const counts = new Map<string, number>()

      for (const [path, kind] of kinds) {
        if (kind !== 'array' || !include(path)) {
          continue
        }

        const metadata = await arrayMetadata(store, zarrFormat, path)

        if (metadata !== null) {
          counts.set(path, zarrChunkCount(metadata))
        }
      }

      return counts
    },
  }
}

// An array's metadata as the store holds it, for its chunk count.
async function arrayMetadata(
  store: zarr.Readable,
  zarrFormat: 2 | 3,
  path: string,
): Promise<Record<string, unknown> | null> {
  const bytes = await store.get(
    `/${path}/${zarrFormat === 3 ? 'zarr.json' : '.zarray'}` as zarr.AbsolutePath,
  )

  if (bytes === undefined) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

// `fetcher` counting its requests and the bytes of their bodies once read.
export function countingFetcher(
  fetcher: typeof fetch,
  use: { requests: number; bytes: number },
): typeof fetch {
  return (async (input, init) => {
    use.requests += 1
    const response = await fetcher(input, init)

    if (response.body === null) {
      return response
    }

    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          use.bytes += chunk.byteLength
          controller.enqueue(chunk)
        },
      }),
    )

    const counting = new Response(counted, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })

    // As the retrying fetch's own responses keep them.
    Object.defineProperties(counting, {
      url: { value: response.url },
      redirected: { value: response.redirected },
    })

    return counting
  }) as typeof fetch
}
