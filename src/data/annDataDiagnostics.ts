import { isAbortError } from '../utils/abort'

// Schema diagnostics for AnnData: what the viewer finds in an .h5ad file, an
// AnnData Zarr store or an Icechunk repository, and what it would do with it.
// Each check is a row of its own in the Diagnostics panel. They read only what
// the reader walks (its rules come from it, as `AnnDataReaderRules`) and never
// an array whole beyond a small, capped index, and a check that was not made
// says so.

export type AnnDataDiagnosticStatus = 'pass' | 'warning' | 'fail'

export interface AnnDataDiagnosticRow {
  readonly id: string
  readonly label: string
  // A failure of a required row stops the viewer from opening the table.
  readonly required: boolean
  readonly status: AnnDataDiagnosticStatus
  readonly message: string
  readonly durationMs: number
}

// A group or array of the table, whatever backend holds it.
export interface AnnDataNode {
  readonly kind: 'group' | 'array'
  readonly attrs: Readonly<Record<string, unknown>>
  // Arrays only.
  readonly array: AnnDataArray | undefined
}

export interface AnnDataArray {
  readonly shape: readonly number[]
  // The chunk shape; null when the backend does not report it (an HDF5 tree).
  readonly chunks: readonly number[] | null
  // 'float32' as zarrita names it; null for an HDF5 dataset not read.
  readonly dtype: string | null
  // Decoded bytes per element; null when unknown.
  readonly itemSize: number | null
}

export interface AnnDataTree {
  // The node at a slash-separated path below the root ('' is the root).
  node(path: string): Promise<AnnDataNode | undefined>
  // A group's child names, in the backend's order.
  children(path: string): readonly string[]
  // False where the children are only those the reader looked for by name,
  // because the host has no folder listing.
  listsAll(path: string): boolean
  // The element type of an array, found by reading its first value, for a
  // backend whose tree does not give it.
  probeDtype?(path: string, shape: readonly number[]): Promise<string | null>
  // A one-dimensional string array, read whole.
  strings(path: string): Promise<readonly string[]>
  // The chunks of each array `include` accepts, for the requests an open makes.
  chunkCounts?(include: (path: string) => boolean): Promise<ReadonlyMap<string, number>>
}

// What the reader does, taken from it rather than repeated here.
export interface AnnDataReaderRules {
  readonly coordinateKeys: readonly string[]
  readonly treePaths: readonly string[]
  readonly fileMaxBytes: number
  readonly rangeMinFileBytes: number
  readonly rangeMatrixMaxBytes: number
  readonly denseCellProfileMaxBytes: number
  // Whether the reader offers `/obsm/<key>` as an embedding.
  isEmbedding(key: string, shape: readonly number[], cellCount: number): boolean
  dataTypeByteSize(dataType: string): number
}

export type AnnDataBackend =
  | { readonly kind: 'h5ad'; readonly fileBytes: number | null }
  | { readonly kind: 'zarr'; readonly zarrFormat: 2 | 3 }
  | { readonly kind: 'icechunk' }

export interface RequestUse {
  readonly requests: number
  readonly bytes: number
}

// How the open went, for the walk row. Its requests are those it made, the
// first included.
export type AnnDataWalk =
  | {
      readonly kind: 'h5ad'
      readonly groups: number
      readonly datasets: number
      // The range reads of the open; null when the first request held the
      // whole file.
      readonly open: RequestUse | null
      // The reads that looked for layers and raw.
      readonly extra: RequestUse | null
    }
  | {
      readonly kind: 'zarr'
      readonly metadata: 'consolidated' | 'walked'
      // How a walked store's obsm and uns/spatial children were named.
      readonly listing: string | null
      readonly nodes: number
      readonly open: RequestUse
      readonly extra: RequestUse | null
    }
  | { readonly kind: 'icechunk'; readonly nodes: number }

export interface AnnDataSchemaInput {
  readonly backend: AnnDataBackend
  readonly tree: AnnDataTree
  readonly rules: AnnDataReaderRules
  // The obsm key a dataset manifest names for the coordinates.
  readonly coordinateKey?: string | undefined
  readonly walk: AnnDataWalk
}

// The whole loads of the files measured (Phase 7: the 14 and 48 MB gallery
// files and the 226 and 333 MB Visium hearts, `/X` and the obs columns read as
// well as the walk) took 14 to 23 requests and 8.4 to 26.7 MB. A walk alone
// of twice the requests, or of the largest load's bytes rounded up, is slow
// for another reason: many objects, or headers spread through the file.
export const H5AD_WALK_WARN_REQUESTS = 50
export const H5AD_WALK_WARN_BYTES = 32 * 1024 * 1024
// The hindlimb store (110 groups and arrays, no consolidated metadata) was
// walked in 1.2 to 1.8 s, about 230 metadata requests. Twice that, counting
// the chunk reads of the open, is where a host with high latency makes the
// open take many seconds.
export const ANNDATA_OPEN_WARN_REQUESTS = 500
// An index of this many names is about 0.4 MB, a request or a few; the names
// of a larger one are left to the viewer's own read.
export const ANNDATA_INDEX_CHECK_MAX_ROWS = 20_000
// Layers looked for in a store walked without consolidated metadata, at about
// four requests each.
export const ANNDATA_LAYER_PROBE_MAX = 8
// Layers named in a row's message.
const LAYERS_LISTED = 10

const VISIUM_LIBRARY_COLUMNS = ['library_id', 'library', 'sample']
const VISIUM_IMAGE_KINDS = ['hires', 'lowres'] as const

interface Facts {
  readonly x: Settled<MatrixDescription>
  readonly obs: Settled<DataframeDescription>
  readonly var: Settled<DataframeDescription>
}

export async function analyzeAnnDataSchema(
  input: AnnDataSchemaInput,
): Promise<readonly AnnDataDiagnosticRow[]> {
  const { tree } = input
  const facts: Facts = {
    x: await settle(() => describeMatrix(tree, 'X')),
    obs: await settle(() => describeDataframe(tree, 'obs')),
    var: await settle(() => describeDataframe(tree, 'var')),
  }
  const rows: AnnDataDiagnosticRow[] = []
  let pickedKey: string | null = null

  rows.push(
    await checkRow('anndata-schema', 'AnnData schema', false, () => checkSchema(input)),
    await checkRow('anndata-matrix', 'AnnData expression matrix', true, () =>
      checkMatrix(input, facts),
    ),
    await checkRow('anndata-dimensions', 'AnnData obs and var counts', true, () =>
      Promise.resolve(checkDimensions(facts)),
    ),
    await checkRow('anndata-index', 'AnnData obs and var names', false, () =>
      checkIndexes(tree, facts),
    ),
    await checkRow('anndata-raw', 'AnnData raw matrix', false, () =>
      checkRaw(input, facts),
    ),
    await checkRow('anndata-layers', 'AnnData layers', false, () =>
      checkLayers(input, facts),
    ),
    await checkRow(
      'anndata-coordinates',
      'AnnData spatial coordinates',
      true,
      async () => {
        const result = await checkCoordinates(input, facts)
        pickedKey = result.key
        return result
      },
    ),
  )

  const visium = await checkRow('anndata-visium', 'AnnData Visium layout', false, () =>
    checkVisium(input, pickedKey),
  )

  if (visium !== null) {
    rows.push(visium)
  }

  rows.push(
    await checkRow('anndata-walk', 'AnnData open walk size', false, () =>
      checkWalk(input, pickedKey === null ? null : `obsm/${pickedKey}`),
    ),
  )

  return rows
}

interface Verdict {
  readonly status: AnnDataDiagnosticStatus
  readonly message: string
}

// A check that could not run is reported as not checked, and as a warning:
// the viewer will read what it could not. An abort stops the whole run.
// Without a verdict (null) the row is left out.
async function checkRow(
  id: string,
  label: string,
  required: boolean,
  run: () => Promise<Verdict>,
): Promise<AnnDataDiagnosticRow>
async function checkRow(
  id: string,
  label: string,
  required: boolean,
  run: () => Promise<Verdict | null>,
): Promise<AnnDataDiagnosticRow | null>
async function checkRow(
  id: string,
  label: string,
  required: boolean,
  run: () => Promise<Verdict | null>,
): Promise<AnnDataDiagnosticRow | null> {
  const startedAt = Date.now()

  try {
    const verdict = await run()

    return verdict === null
      ? null
      : { id, label, required, ...verdict, durationMs: Date.now() - startedAt }
  } catch (cause) {
    if (isAbortError(cause)) {
      throw cause
    }

    return {
      id,
      label,
      required: false,
      status: 'warning',
      message: `Not checked: ${errorText(cause)}`,
      durationMs: Date.now() - startedAt,
    }
  }
}

// ---------------------------------------------------------------------------
// Schema

async function checkSchema(input: AnnDataSchemaInput): Promise<Verdict> {
  const root = await input.tree.node('')
  const { backend } = input
  const where =
    backend.kind === 'h5ad'
      ? 'H5AD file'
      : backend.kind === 'zarr'
        ? `Zarr v${backend.zarrFormat} store`
        : 'Icechunk repository (Zarr v3)'
  const encoding = stringValue(root?.attrs['encoding-type'])
  const version = stringValue(root?.attrs['encoding-version'])

  if (encoding === undefined) {
    return {
      status: 'pass',
      message: `${where} with no root encoding-type, as anndata before 0.8 wrote it; the viewer reads the same groups (/X, /obs, /var, /obsm).`,
    }
  }

  if (encoding !== 'anndata') {
    return {
      status: 'warning',
      message: `${where} whose root encoding-type is "${encoding}", not "anndata"; the viewer reads it as AnnData anyway.`,
    }
  }

  return {
    status: 'pass',
    message: `${where}, root encoding-type anndata${
      version === undefined ? '' : `, encoding-version ${version}`
    }.`,
  }
}

// ---------------------------------------------------------------------------
// Matrices

type MatrixFormat = 'dense' | 'csr' | 'csc'

interface MatrixInfo {
  readonly path: string
  readonly format: MatrixFormat
  readonly encodingType: string | undefined
  readonly shape: readonly [number, number]
  readonly dtype: string | null
  readonly itemSize: number | null
  // Dense arrays: the chunk shape, when the backend gives it.
  readonly chunks: readonly [number, number] | null
  // Sparse matrices: the values stored.
  readonly storedValues: number | null
  // The decoded bytes the viewer holds to read it whole: a dense array, or a
  // sparse one's values and indices (not its pointers); null when an item
  // size is unknown.
  readonly decodedBytes: number | null
  readonly notes: readonly string[]
}

type MatrixDescription = { readonly info: MatrixInfo } | { readonly problem: string }

// A matrix as the reader's `readMatrix` takes it: a 2-D dataset, or a group of
// `data`, `indices` and `indptr` with a `shape` attribute, read as CSC when its
// encoding-type says so and as CSR otherwise.
async function describeMatrix(
  tree: AnnDataTree,
  path: string,
): Promise<MatrixDescription> {
  const shown = `/${path}`
  const node = await tree.node(path)

  if (node === undefined) {
    return { problem: `${shown} is missing.` }
  }

  const encodingType = stringValue(node.attrs['encoding-type'])

  if (node.kind === 'array') {
    const array = node.array
    const shape = array?.shape ?? []
    const [rows, cols] = shape

    if (
      array === undefined ||
      shape.length !== 2 ||
      rows === undefined ||
      cols === undefined
    ) {
      return { problem: `${shown} is a ${shape.length}-dimensional array, not a matrix.` }
    }

    const [chunkRows, chunkCols] = array.chunks ?? []

    return {
      info: {
        path: shown,
        format: 'dense',
        encodingType,
        shape: [rows, cols],
        dtype: array.dtype,
        itemSize: array.itemSize,
        chunks:
          chunkRows === undefined || chunkCols === undefined
            ? null
            : [chunkRows, chunkCols],
        storedValues: null,
        decodedBytes: array.itemSize === null ? null : rows * cols * array.itemSize,
        notes: [],
      },
    }
  }

  const shape = numberList(node.attrs.shape)

  if (shape === null || shape.length !== 2) {
    return {
      problem:
        node.attrs.h5sparse_format === undefined
          ? `${shown} is a group with no shape attribute, which the viewer needs to read a sparse matrix.`
          : `${shown} is a sparse group in the legacy h5sparse layout (h5sparse_format ${String(
              node.attrs.h5sparse_format,
            )}); it has no shape attribute, which the viewer needs.`,
    }
  }

  const [rows = 0, cols = 0] = shape
  const parts: Record<string, AnnDataArray> = {}

  for (const name of ['data', 'indices', 'indptr']) {
    const part = await tree.node(`${path}/${name}`)

    if (part?.kind !== 'array' || part.array === undefined) {
      return { problem: `${shown}/${name} is missing, so the matrix cannot be read.` }
    }

    parts[name] = part.array
  }

  const { data, indices, indptr } = parts
  const format: MatrixFormat = encodingType === 'csc_matrix' ? 'csc' : 'csr'
  const pointers = indptr?.shape[0]
  const expected = (format === 'csc' ? cols : rows) + 1

  if (pointers !== undefined && pointers !== expected) {
    return {
      problem: `${shown}/indptr has ${pointers.toLocaleString()} entries, but a ${format.toUpperCase()} matrix of ${rows.toLocaleString()} rows and ${cols.toLocaleString()} columns needs ${expected.toLocaleString()}.`,
    }
  }

  const storedValues = data?.shape[0] ?? null
  const indexCount = indices?.shape[0] ?? null
  const notes: string[] = []

  if (encodingType === undefined) {
    notes.push('no encoding-type, so read as CSR')
  } else if (encodingType !== 'csr_matrix' && encodingType !== 'csc_matrix') {
    notes.push(`encoding-type "${encodingType}" is read as CSR`)
  }

  return {
    info: {
      path: shown,
      format,
      encodingType,
      shape: [rows, cols],
      dtype: data?.dtype ?? null,
      itemSize: data?.itemSize ?? null,
      chunks: null,
      storedValues,
      decodedBytes:
        storedValues === null ||
        indexCount === null ||
        data?.itemSize == null ||
        indices?.itemSize == null
          ? null
          : storedValues * data.itemSize + indexCount * indices.itemSize,
      notes,
    },
  }
}

function matrixFormatLabel(info: MatrixInfo): string {
  return info.format === 'dense'
    ? 'dense'
    : `${info.format === 'csr' ? 'CSR' : 'CSC'} sparse`
}

// `/X is CSR sparse (csr_matrix), 6 × 4, float32`.
function matrixSummary(info: MatrixInfo, dtype: string | null): string {
  const encoding = info.encodingType === undefined ? '' : ` (${info.encodingType})`
  const values = dtype ?? (info.itemSize === null ? null : `${info.itemSize}-byte values`)

  return `${info.path} is ${matrixFormatLabel(info)}${encoding}, ${shapeLabel(info.shape)}${
    values === null ? '' : `, ${values}`
  }`
}

async function checkMatrix(input: AnnDataSchemaInput, facts: Facts): Promise<Verdict> {
  const description = unwrap(facts.x)

  if ('problem' in description) {
    return { status: 'fail', message: description.problem }
  }

  const { info } = description
  const { backend, rules, tree } = input
  let dtype = info.dtype
  let unreadable: string | null = null

  try {
    dtype = await matrixDtype(tree, rules, info)
  } catch (cause) {
    if (isAbortError(cause)) {
      throw cause
    }

    unreadable = errorText(cause)
  }

  const verdict = matrixVerdict(backend, rules, info, dtype)

  return unreadable === null
    ? verdict
    : {
        status: 'warning',
        message: `${verdict.message} Its first values could not be read: ${unreadable}.`,
      }
}

function matrixVerdict(
  backend: AnnDataBackend,
  rules: AnnDataReaderRules,
  info: MatrixInfo,
  dtype: string | null,
): Verdict {
  const reading = matrixReading(backend, rules, info)
  const summary = matrixSummary(info, dtype)
  const sparse =
    info.storedValues === null
      ? ''
      : `, ${info.storedValues.toLocaleString()} stored values (${percent(
          info.storedValues,
          info.shape[0] * info.shape[1],
        )} of the matrix)`
  const notes = info.notes.length === 0 ? '' : ` (${info.notes.join('; ')})`
  const size =
    info.decodedBytes === null ? '' : ` (${formatBytes(info.decodedBytes)} decoded)`
  const how =
    reading === 'sliced'
      ? ` It is read in slices per request${size}.`
      : reading === 'downloaded'
        ? ` The file is downloaded whole, being no more than ${formatBytes(rules.rangeMinFileBytes)}.`
        : ` It is read whole at load${size}.`

  // The reader refuses an all-gene read (a selected cell's profile, ROI gene
  // statistics) of a dense Zarr /X whose chunks put one cell in too many bytes.
  if (info.format === 'dense' && backend.kind !== 'h5ad' && info.chunks !== null) {
    const profile = denseProfile(info, info.chunks)
    const chunkShape = `${countLabel(info.chunks[0], 'cell')} × ${countLabel(info.chunks[1], 'gene')}`

    if (profile.bytes > rules.denseCellProfileMaxBytes) {
      return {
        status: 'warning',
        message: `${summary}${notes}, in chunks of ${chunkShape}${
          profile.chunkedByGene ? ' (chunked by gene)' : ''
        }. One cell's profile would read ${countLabel(profile.chunks, 'chunk')} holding ${formatBytes(
          profile.bytes,
        )} of values, over the ${formatBytes(
          rules.denseCellProfileMaxBytes,
        )} limit, so the viewer refuses selected-cell profiles and ROI gene statistics for it. Colouring by a gene reads only that gene's chunks. To allow the profiles, rewrite /X in chunks of a few cells by every gene, such as adata.write_zarr(path, chunks=(1000, adata.n_vars)).`,
      }
    }

    return {
      status: 'pass',
      message: `${summary}${notes}, in chunks of ${chunkShape}; one cell's profile reads ${countLabel(
        profile.chunks,
        'chunk',
      )} (${formatBytes(profile.bytes)}), within the ${formatBytes(
        rules.denseCellProfileMaxBytes,
      )} limit.${how}`,
    }
  }

  // The reader cannot give every gene of a cell from a CSC matrix it reads in
  // slices; one read whole, into memory, can.
  if (info.format === 'csc' && reading === 'sliced') {
    return {
      status: 'warning',
      message: `${summary}${sparse}${notes}.${how} Gene colouring and Plots read one column per gene, but selected-cell profiles and ROI gene statistics need every gene of a cell, which a CSC matrix read in slices cannot give. Write /X as CSR or dense for them.`,
    }
  }

  return { status: 'pass', message: `${summary}${sparse}${notes}.${how}` }
}

// The element type of a matrix: from its metadata, else by reading its first
// value (an HDF5 tree has none). That reads a chunk, whose size the tree does
// not give; a dense matrix the viewer slices per request (over the matrix
// limit) may be in one chunk of any size, so its type is not read.
async function matrixDtype(
  tree: AnnDataTree,
  rules: AnnDataReaderRules,
  info: MatrixInfo,
): Promise<string | null> {
  if (info.dtype !== null || tree.probeDtype === undefined) {
    return info.dtype
  }

  const [rows, cols] = info.shape
  const path = info.path.slice(1)

  if (
    rows === 0 ||
    cols === 0 ||
    info.storedValues === 0 ||
    (info.format === 'dense' &&
      info.decodedBytes !== null &&
      info.decodedBytes > rules.rangeMatrixMaxBytes)
  ) {
    return null
  }

  return info.format === 'dense'
    ? tree.probeDtype(path, [rows, cols])
    : tree.probeDtype(`${path}/data`, [info.storedValues ?? 1])
}

// How the reader holds the matrix: a file up to the range threshold is
// downloaded whole; a larger one is read by range, and /X is read whole at load
// unless the file is over the size limit and /X decodes to more than the matrix
// limit (`readH5adByRange`). A Zarr or Icechunk /X is always sliced.
function matrixReading(
  backend: AnnDataBackend,
  rules: AnnDataReaderRules,
  info: MatrixInfo,
): 'whole' | 'downloaded' | 'sliced' {
  if (backend.kind !== 'h5ad') {
    return 'sliced'
  }

  const { fileBytes } = backend

  if (fileBytes !== null && fileBytes <= rules.rangeMinFileBytes) {
    return 'downloaded'
  }

  return fileBytes !== null &&
    fileBytes > rules.fileMaxBytes &&
    info.decodedBytes !== null &&
    info.decodedBytes > rules.rangeMatrixMaxBytes
    ? 'sliced'
    : 'whole'
}

// The chunks that hold one cell of a dense matrix and their decoded bytes, as
// `throwIfDenseCellProfileOverBudget` counts them.
function denseProfile(
  info: MatrixInfo,
  chunks: readonly [number, number],
): { readonly chunks: number; readonly bytes: number; readonly chunkedByGene: boolean } {
  const [rows, cols] = info.shape
  const chunkRows = Math.max(1, chunks[0])
  const chunkCols = Math.max(1, chunks[1])
  const count = Math.ceil(cols / chunkCols)

  return {
    chunks: count,
    // An unknown element size counts as 8 bytes, as in the reader.
    bytes: count * chunkRows * chunkCols * (info.itemSize ?? 8),
    chunkedByGene: count > Math.ceil(rows / chunkRows),
  }
}

// ---------------------------------------------------------------------------
// obs and var

interface DataframeInfo {
  readonly indexKey: string
  // The array holding the names: the index itself, or the `values` of a
  // nullable string array.
  readonly namesPath: string
  readonly rows: number
  readonly columns: number
}

type DataframeDescription =
  { readonly info: DataframeInfo } | { readonly problem: string }

// A dataframe's index as the reader finds it (`readDataframeIndexColumn`): the
// `_index` attribute's key, then common names; a dataset or a nullable string
// array.
async function describeDataframe(
  tree: AnnDataTree,
  name: 'obs' | 'var',
): Promise<DataframeDescription> {
  const group = await tree.node(name)

  if (group?.kind !== 'group') {
    return {
      problem: `/${name} is missing, so the table has no ${name === 'obs' ? 'observations' : 'variables'}.`,
    }
  }

  const children = tree.children(name)
  const candidates = [
    stringValue(group.attrs._index),
    '_index',
    'index',
    `${name}_names`,
    name === 'obs' ? 'cell_id' : 'gene_ids',
  ].filter((key): key is string => key !== undefined)

  for (const key of candidates) {
    if (!children.includes(key)) {
      continue
    }

    const entity = await tree.node(`${name}/${key}`)
    const namesPath =
      entity?.kind === 'array'
        ? `${name}/${key}`
        : entity !== undefined && isNullableArray(entity)
          ? `${name}/${key}/values`
          : null
    const names = namesPath === null ? undefined : await tree.node(namesPath)

    if (namesPath !== null && names?.array !== undefined) {
      const order = group.attrs['column-order']

      return {
        info: {
          indexKey: key,
          namesPath,
          rows: names.array.shape[0] ?? 0,
          columns: Array.isArray(order)
            ? order.length
            : children.filter((child) => child !== key && !child.startsWith('__')).length,
        },
      }
    }
  }

  return { problem: `/${name} dataframe does not expose a readable index column.` }
}

function isNullableArray(node: AnnDataNode): boolean {
  const encoding = stringValue(node.attrs['encoding-type'])
  return (
    encoding === 'nullable-string-array' ||
    encoding === 'nullable-integer' ||
    encoding === 'nullable-boolean'
  )
}

function checkDimensions(facts: Facts): Verdict {
  const obs = unwrap(facts.obs)
  const vars = unwrap(facts.var)
  const x = unwrap(facts.x)

  if ('problem' in obs) {
    return { status: 'fail', message: obs.problem }
  }

  if ('problem' in vars) {
    return { status: 'fail', message: vars.problem }
  }

  const counts = `/obs has ${countLabel(obs.info.rows, 'row')} and ${countLabel(
    obs.info.columns,
    'column',
  )} (index ${obs.info.indexKey}); /var has ${countLabel(vars.info.rows, 'row')} and ${countLabel(
    vars.info.columns,
    'column',
  )} (index ${vars.info.indexKey})`

  if ('problem' in x) {
    return { status: 'pass', message: `${counts}; not compared with /X (see its row).` }
  }

  const [rows, cols] = x.info.shape

  if (rows !== obs.info.rows || cols !== vars.info.rows) {
    return {
      status: 'fail',
      message: `/X is ${shapeLabel(x.info.shape)} but /obs has ${countLabel(
        obs.info.rows,
        'row',
      )} and /var has ${countLabel(vars.info.rows, 'row')}; the viewer refuses a matrix whose shape is not observations × variables.`,
    }
  }

  return {
    status: 'pass',
    message: `${counts}; both match /X (${shapeLabel(x.info.shape)}).`,
  }
}

// Names the viewer renames (`uniqueNames`): an empty one becomes `obs-<row>`
// (`var-<row>`), and later repeats take a suffix, so the IDs it shows are not
// the file's. Only an index of a few names is read.
async function checkIndexes(tree: AnnDataTree, facts: Facts): Promise<Verdict> {
  const results: string[] = []
  let renamed = false

  for (const [name, settled] of [
    ['obs', facts.obs],
    ['var', facts.var],
  ] as const) {
    const description = unwrap(settled)

    if ('problem' in description) {
      results.push(`${name}: not checked (${description.problem.replace(/\.$/, '')})`)
      continue
    }

    const { rows, namesPath } = description.info

    if (rows > ANNDATA_INDEX_CHECK_MAX_ROWS) {
      results.push(
        `${name}: not checked, as ${countLabel(rows, 'name')} is over the ${ANNDATA_INDEX_CHECK_MAX_ROWS.toLocaleString()} read here`,
      )
      continue
    }

    let names: readonly string[]

    try {
      names = await tree.strings(namesPath)
    } catch (cause) {
      if (isAbortError(cause)) {
        throw cause
      }

      results.push(`${name}: not checked (${errorText(cause)})`)
      continue
    }

    const found = indexProblems(names, name)

    if (found.repeated === 0 && found.empty === 0) {
      results.push(`${name}: ${countLabel(names.length, 'name')}, all unique`)
      continue
    }

    renamed = true
    const parts = [
      found.repeated === 0
        ? null
        : `${found.repeated.toLocaleString()} repeat an earlier name`,
      found.empty === 0 ? null : `${found.empty.toLocaleString()} are empty`,
    ].filter((part) => part !== null)
    results.push(
      `${name}: of ${countLabel(names.length, 'name')}, ${parts.join(' and ')}`,
    )
  }

  return {
    status: renamed ? 'warning' : 'pass',
    message: `${results.join('; ')}.${
      renamed
        ? " The viewer adds -2, -3 and so on to repeated names and calls an empty one obs-<row> (var-<row> for genes), so the IDs it shows differ from the file's."
        : ''
    }`,
  }
}

// Repeated and empty names, counted as the reader's `uniqueNames` renames
// them: after trimming, with an empty name replaced by its row's fallback.
export function indexProblems(
  names: readonly string[],
  fallbackPrefix: string,
): { readonly repeated: number; readonly empty: number } {
  const bases = names.map((name, row) =>
    name.trim() === '' ? `${fallbackPrefix}-${row}` : name.trim(),
  )

  return {
    repeated: bases.length - new Set(bases).size,
    empty: names.filter((name) => name.trim() === '').length,
  }
}

// ---------------------------------------------------------------------------
// raw and layers

async function checkRaw(input: AnnDataSchemaInput, facts: Facts): Promise<Verdict> {
  const { tree } = input

  if ((await tree.node('raw/X')) === undefined) {
    return { status: 'pass', message: 'No /raw/X.' }
  }

  const raw = await describeMatrix(tree, 'raw/X')

  if ('problem' in raw) {
    return { status: 'warning', message: raw.problem }
  }

  const obs = unwrap(facts.obs)
  const vars = unwrap(facts.var)
  const { info } = raw
  const [rows, cols] = info.shape
  const rawVarRows = await rawVarCount(tree)
  const problems: string[] = []

  if (!('problem' in obs) && rows !== obs.info.rows) {
    problems.push(
      `it has ${countLabel(rows, 'row')} but the table has ${countLabel(obs.info.rows, 'observation')}, so the viewer cannot read it`,
    )
  }

  // raw keeps the genes from before filtering, so its own var names them.
  if (rawVarRows !== null && rawVarRows !== cols) {
    problems.push(
      `/raw/var has ${countLabel(rawVarRows, 'row')} but /raw/X has ${countLabel(cols, 'column')}`,
    )
  }

  if (rawVarRows === null && !('problem' in vars) && cols !== vars.info.rows) {
    problems.push(
      `there is no readable /raw/var to name its ${countLabel(cols, 'column')}, and the table's ${vars.info.rows.toLocaleString()} gene names do not fit`,
    )
  }

  const against =
    !('problem' in vars) && cols !== vars.info.rows
      ? `, against ${vars.info.rows.toLocaleString()} in /var`
      : ''
  const dtype = await matrixDtype(tree, input.rules, info).catch((cause: unknown) => {
    if (isAbortError(cause)) {
      throw cause
    }

    return null
  })
  const summary = `${matrixSummary(info, dtype)}. Its var count is ${cols.toLocaleString()}${against}`

  return problems.length === 0
    ? { status: 'pass', message: `${summary}.` }
    : { status: 'warning', message: `${summary}: ${problems.join('; ')}.` }
}

// The rows of /raw/var's index, or null when there is none to find.
async function rawVarCount(tree: AnnDataTree): Promise<number | null> {
  const group = await tree.node('raw/var')

  if (group?.kind !== 'group') {
    return null
  }

  const children = tree.children('raw/var')
  const key = [
    stringValue(group.attrs._index),
    '_index',
    'index',
    'var_names',
    'gene_ids',
  ]
    .filter((candidate): candidate is string => candidate !== undefined)
    .find((candidate) => children.includes(candidate))

  if (key === undefined) {
    return null
  }

  const entity = await tree.node(`raw/var/${key}`)

  if (entity?.kind === 'array') {
    return entity.array?.shape[0] ?? null
  }

  return (await tree.node(`raw/var/${key}/values`))?.array?.shape[0] ?? null
}

// The matrices under /layers, as the reader lists them (`h5adLayerNames`): 2-D
// datasets and CSR or CSC groups; other entries are left out.
async function checkLayers(input: AnnDataSchemaInput, facts: Facts): Promise<Verdict> {
  const { tree } = input
  const names: string[] = []
  let skipped = 0

  for (const name of tree.children('layers')) {
    const node = await tree.node(`layers/${name}`)

    if (node !== undefined && isMatrixNode(node)) {
      names.push(name)
    } else {
      skipped += 1
    }
  }

  if (names.length === 0) {
    const others =
      skipped === 0
        ? ''
        : ` (${countLabel(skipped, 'entry', 'entries')} under /layers, none a matrix)`

    return {
      status: 'pass',
      message: tree.listsAll('layers')
        ? `No layers${others}.`
        : 'Not checked: a store without consolidated metadata names its layers only in a folder listing, and this host has none.',
    }
  }

  const obs = unwrap(facts.obs)
  const vars = unwrap(facts.var)
  const described: string[] = []
  const problems: string[] = []

  for (const name of names.slice(0, LAYERS_LISTED)) {
    const layer = await describeMatrix(tree, `layers/${name}`)

    if ('problem' in layer) {
      problems.push(layer.problem.replace(/\.$/, ''))
      described.push(name)
      continue
    }

    const { info } = layer
    described.push(
      `${name} (${matrixFormatLabel(info)}, ${shapeLabel(info.shape)}${
        info.dtype === null ? '' : `, ${info.dtype}`
      })`,
    )

    if (
      !('problem' in obs) &&
      !('problem' in vars) &&
      (info.shape[0] !== obs.info.rows || info.shape[1] !== vars.info.rows)
    ) {
      problems.push(
        `layer "${name}" is ${shapeLabel(info.shape)}, not ${obs.info.rows.toLocaleString()} × ${vars.info.rows.toLocaleString()}, so the viewer cannot read it`,
      )
    }
  }

  const more =
    names.length > LAYERS_LISTED
      ? `, and ${(names.length - LAYERS_LISTED).toLocaleString()} more`
      : ''
  const summary = `${countLabel(names.length, 'layer')}: ${described.join(', ')}${more}`

  return problems.length === 0
    ? { status: 'pass', message: `${summary}.` }
    : { status: 'warning', message: `${summary}. ${problems.join('; ')}.` }
}

function isMatrixNode(node: AnnDataNode): boolean {
  if (node.kind === 'array') {
    return node.array?.shape.length === 2
  }

  const encoding = stringValue(node.attrs['encoding-type'])
  return encoding === 'csr_matrix' || encoding === 'csc_matrix'
}

// ---------------------------------------------------------------------------
// Coordinates and Visium

interface CoordinateVerdict extends Verdict {
  // The obsm key the cells are placed by; null when there is none.
  readonly key: string | null
}

// Which obsm matrices the reader offers, and which it places the cells by
// (`readOverviewCoordinateEmbedding`): a manifest's key, else the first of the
// reader's coordinate keys the table has.
async function checkCoordinates(
  input: AnnDataSchemaInput,
  facts: Facts,
): Promise<CoordinateVerdict> {
  const { tree, rules, coordinateKey } = input
  const obs = unwrap(facts.obs)

  if ('problem' in obs) {
    return { status: 'fail', key: null, message: `Cannot place cells: ${obs.problem}` }
  }

  const cells = obs.info.rows
  const entries: { key: string; shape: readonly number[]; dtype: string | null }[] = []

  for (const key of tree.children('obsm')) {
    const node = await tree.node(`obsm/${key}`)

    if (node?.kind === 'array' && node.array !== undefined) {
      entries.push({ key, shape: node.array.shape, dtype: node.array.dtype })
    }
  }

  type Entry = (typeof entries)[number]
  const describe = (entry: Entry) =>
    `${entry.key} (${shapeLabel(entry.shape)}${entry.dtype === null ? '' : `, ${entry.dtype}`})`
  const listed = (list: readonly Entry[], none: string) =>
    list.length === 0 ? none : list.map(describe).join(', ')
  const named = tree.listsAll('obsm')
    ? ''
    : ` The host has no folder listing, so only the obsm names the viewer looks for (${rules.coordinateKeys.join(', ')}) were found.`
  const embeddings = entries.filter((entry) =>
    rules.isEmbedding(entry.key, entry.shape, cells),
  )
  // Named like an embedding, but not offered for its shape.
  const skipped = entries.filter(
    (entry) =>
      !embeddings.includes(entry) && rules.isEmbedding(entry.key, [cells, 2], cells),
  )
  const skippedText =
    skipped.length === 0
      ? ''
      : ` Skipped for their shape (an embedding needs ${countLabel(cells, 'row')} and at least 2 columns): ${listed(skipped, '')}.`
  const depth = (entry: Entry) =>
    (entry.shape[1] ?? 0) >= 3
      ? ' Its third column is read as depth (z) unless it is constant.'
      : ''

  if (coordinateKey !== undefined) {
    const entry = entries.find((candidate) => candidate.key === coordinateKey)

    if (entry === undefined) {
      return {
        status: 'fail',
        key: null,
        message: `The dataset manifest names /obsm/${coordinateKey} as the coordinates, but there is no matrix there. obsm holds ${listed(entries, 'no matrices')}.${named}`,
      }
    }

    if (
      entry.shape.length !== 2 ||
      entry.shape[0] !== cells ||
      (entry.shape[1] ?? 0) < 2
    ) {
      return {
        status: 'fail',
        key: null,
        message: `The dataset manifest names /obsm/${coordinateKey} as the coordinates, but it is ${shapeLabel(entry.shape)}; it needs ${countLabel(cells, 'row')} (one per observation) and at least 2 columns.`,
      }
    }

    return {
      status: 'pass',
      key: entry.key,
      message: `Cells are placed by /obsm/${describe(entry)}, the key the dataset manifest names.${depth(entry)} Other obsm matrices: ${listed(
        entries.filter((other) => other !== entry),
        'none',
      )}.${named}`,
    }
  }

  const picked = rules.coordinateKeys
    .map((key) => embeddings.find((entry) => entry.key === key))
    .find((entry) => entry !== undefined)

  if (picked === undefined) {
    return {
      status: 'fail',
      key: null,
      message: `The viewer needs a 2D coordinate matrix with ${countLabel(cells, 'row')} at one of ${rules.coordinateKeys
        .map((key) => `/obsm/${key}`)
        .join(
          ', ',
        )}. obsm holds ${listed(entries, 'no matrices')}.${skippedText}${named}`,
    }
  }

  const spatial = isSpatialKey(picked.key)
  const others = embeddings.filter((entry) => entry !== picked)

  return {
    status: 'pass',
    key: picked.key,
    message: `${
      spatial
        ? `Cells are placed by /obsm/${describe(picked)}.${depth(picked)}`
        : `There is no obsm spatial or X_spatial, so cells are placed by /obsm/${describe(picked)}, an embedding rather than tissue coordinates.`
    } Other embeddings: ${listed(others, 'none')}.${skippedText}${named}`,
  }
}

// The keys of the reader's Visium and depth rules.
function isSpatialKey(key: string): boolean {
  return key === 'spatial' || key === 'X_spatial'
}

// Visium-style tables: libraries under uns/spatial as `readVisiumSource` takes
// them (a group with scalefactors or images), and whether their images can be
// placed. Left out when the table has no uns/spatial.
async function checkVisium(
  input: AnnDataSchemaInput,
  coordinateKey: string | null,
): Promise<Verdict | null> {
  const { tree } = input
  const spatial = await tree.node('uns/spatial')

  if (spatial?.kind !== 'group') {
    return null
  }

  const libraries: string[] = []
  const warnings: string[] = []

  for (const id of tree.children('uns/spatial')) {
    const library = await tree.node(`uns/spatial/${id}`)

    if (library?.kind !== 'group') {
      continue
    }

    const hasScalefactors =
      (await tree.node(`uns/spatial/${id}/scalefactors`))?.kind === 'group'
    const hasImages = (await tree.node(`uns/spatial/${id}/images`))?.kind === 'group'

    if (!hasScalefactors && !hasImages) {
      continue
    }

    const scalefactors = hasScalefactors
      ? tree.children(`uns/spatial/${id}/scalefactors`)
      : []
    const images: string[] = []

    for (const kind of VISIUM_IMAGE_KINDS) {
      const image = await tree.node(`uns/spatial/${id}/images/${kind}`)
      const dimensions = image?.array?.shape.length ?? 0

      if (dimensions === 2 || dimensions === 3) {
        images.push(`${kind} (${shapeLabel(image?.array?.shape ?? [])})`)

        if (!scalefactors.includes(`tissue_${kind}_scalef`)) {
          warnings.push(
            `${id}: the ${kind} image has no tissue_${kind}_scalef, so it is not drawn`,
          )
        }
      }
    }

    libraries.push(
      `${id}: ${images.length === 0 ? 'no tissue image' : `images ${images.join(', ')}`}; scale factors ${
        scalefactors.length === 0 ? 'none' : scalefactors.join(', ')
      }`,
    )
  }

  if (libraries.length === 0) {
    return {
      status: 'pass',
      message: tree.listsAll('uns/spatial')
        ? 'uns/spatial has no library with scalefactors or images, so the table is not placed as Visium.'
        : 'Not checked: the libraries under uns/spatial are named only by a folder listing, and this host has none.',
    }
  }

  if (coordinateKey !== null && !isSpatialKey(coordinateKey)) {
    warnings.push(
      `the viewer reads uns/spatial only for coordinates in obsm spatial or X_spatial, and this table's come from ${coordinateKey}`,
    )
  }

  const obsColumns = tree.children('obs')

  if (
    libraries.length > 1 &&
    !VISIUM_LIBRARY_COLUMNS.some((c) => obsColumns.includes(c))
  ) {
    warnings.push(
      `${libraries.length} libraries but no obs column named ${VISIUM_LIBRARY_COLUMNS.join(', ')}; the viewer then looks for a categorical column that holds only library ids`,
    )
  }

  const present = ['in_tissue', 'array_row', 'array_col'].filter((column) =>
    obsColumns.includes(column),
  )
  const lattice = obsColumns.includes('array_row') && obsColumns.includes('array_col')
  // The order of `resolveVisiumUnits`; the scale factors' values are not read.
  const scale = `microns_per_pixel when a library has it, ${
    lattice ? 'else fitted to the array_row and array_col lattice, ' : ''
  }else from the spacing of the spots, else spot_diameter_fullres`
  const summary = `${countLabel(libraries.length, 'library', 'libraries')}. ${libraries.join('. ')}. ${
    present.length === 0
      ? 'obs has none of in_tissue, array_row, array_col'
      : `obs has ${present.join(', ')}`
  }. Spot scale: ${scale}.`

  return warnings.length === 0
    ? { status: 'pass', message: summary }
    : { status: 'warning', message: `${summary} ${warnings.join('; ')}.` }
}

// ---------------------------------------------------------------------------
// Walk

async function checkWalk(
  input: AnnDataSchemaInput,
  picked: string | null,
): Promise<Verdict> {
  const { walk, backend, rules, tree } = input

  if (walk.kind === 'h5ad') {
    return h5adWalkVerdict(walk, backend, rules)
  }

  const reads = await openReads(tree, picked)
  const estimate =
    reads === null
      ? ''
      : ` Opening then reads about ${countLabel(reads.arrays, 'array')} (${countLabel(
          reads.chunks,
          'chunk',
        )}) of obs, var, ${picked === null ? 'the coordinates' : `/${picked}`}, /X/indptr and the Visium scale factors${
          walk.kind === 'icechunk' ? ', each array through a chunk manifest' : ''
        }.`

  if (walk.kind === 'icechunk') {
    const requests = reads === null ? 0 : reads.arrays + reads.chunks
    const over = requests > ANNDATA_OPEN_WARN_REQUESTS

    return {
      status: over ? 'warning' : 'pass',
      message: `The repository's snapshot lists ${walk.nodes.toLocaleString()} groups and arrays, so the walk makes no metadata requests.${estimate}${
        over
          ? ` That is about ${requests.toLocaleString()} requests, over ${ANNDATA_OPEN_WARN_REQUESTS}: each is a round trip to the host.`
          : ''
      }`,
    }
  }

  const requests = walk.open.requests + (reads?.chunks ?? 0)
  const over = requests > ANNDATA_OPEN_WARN_REQUESTS
  const extra =
    walk.extra === null || walk.extra.requests === 0
      ? ''
      : ` Looking for layers and raw took ${countLabel(walk.extra.requests, 'more request')}.`
  const opened =
    walk.metadata === 'consolidated'
      ? `Opened from consolidated metadata: ${walk.nodes.toLocaleString()} groups and arrays in ${countLabel(
          walk.open.requests,
          'request',
        )} (${formatBytes(walk.open.bytes)}), with no request for the nodes themselves.`
      : `No consolidated metadata, so the store was walked: ${walk.nodes.toLocaleString()} groups and arrays in ${countLabel(
          walk.open.requests,
          'request',
        )} (${formatBytes(walk.open.bytes)})${
          walk.listing === null
            ? `, with no folder listing, so only the obsm names the viewer looks for (${rules.coordinateKeys.join(', ')}) were tried`
            : `, with obsm and uns/spatial named by the ${walk.listing}`
        }.`

  return {
    status: over ? 'warning' : 'pass',
    message: `${opened}${estimate}${extra}${
      over
        ? ` That is about ${requests.toLocaleString()} requests, over ${ANNDATA_OPEN_WARN_REQUESTS} (the 110-node hindlimb store took about 230 and opened in 1.2 to 1.8 s), each a round trip to the host.${
            walk.metadata === 'walked'
              ? ' Consolidated metadata would replace the metadata requests with one.'
              : ''
          }`
        : ''
    }`,
  }
}

function h5adWalkVerdict(
  walk: Extract<AnnDataWalk, { readonly kind: 'h5ad' }>,
  backend: AnnDataBackend,
  rules: AnnDataReaderRules,
): Verdict {
  const fileBytes = backend.kind === 'h5ad' ? backend.fileBytes : null
  const nodes = `${countLabel(walk.groups, 'group')} and ${countLabel(walk.datasets, 'dataset')} (${rules.treePaths.join(', ')})`

  if (walk.open === null) {
    return {
      status: 'pass',
      message: `Walked ${nodes}, with the whole file${
        fileBytes === null ? '' : ` (${formatBytes(fileBytes)})`
      } read in the first request.`,
    }
  }

  const { requests, bytes } = walk.open
  const extra =
    walk.extra === null || walk.extra.requests === 0
      ? ''
      : ` Looking for layers and raw took ${countLabel(walk.extra.requests, 'more request')} (${formatBytes(walk.extra.bytes)}).`
  const whole =
    fileBytes !== null && fileBytes <= rules.rangeMinFileBytes
      ? ` The viewer downloads a file of up to ${formatBytes(rules.rangeMinFileBytes)} whole, so this is what reading it by range would take.`
      : ''
  const over = requests > H5AD_WALK_WARN_REQUESTS || bytes > H5AD_WALK_WARN_BYTES

  return {
    status: over ? 'warning' : 'pass',
    message: `Walked ${nodes} in ${countLabel(requests, 'range request')} (${formatBytes(bytes)})${
      fileBytes === null ? '' : ` of a ${formatBytes(fileBytes)} file`
    }.${extra}${whole}${
      over
        ? ` That is over the ${H5AD_WALK_WARN_REQUESTS} requests or ${formatBytes(H5AD_WALK_WARN_BYTES)} a walk takes in the files measured (14 to 23 requests): each object header read is a request, so a file with many groups, or headers spread through it, is slow to open.`
        : ''
    }`,
  }
}

const SCALE_FACTORS_AND_METADATA = /^uns\/spatial\/[^/]+\/(scalefactors|metadata)\//

// The arrays the reader reads at load (obs and var columns, the coordinates it
// picked, /X's pointers and the Visium scale factors) and the chunks they hold:
// an upper bound, since not every var column is read.
async function openReads(
  tree: AnnDataTree,
  picked: string | null,
): Promise<{ readonly arrays: number; readonly chunks: number } | null> {
  if (tree.chunkCounts === undefined) {
    return null
  }

  const counts = await tree.chunkCounts(
    (path) =>
      path.startsWith('obs/') ||
      path.startsWith('var/') ||
      path === picked ||
      path === 'X/indptr' ||
      SCALE_FACTORS_AND_METADATA.test(path),
  )
  let chunks = 0

  for (const count of counts.values()) {
    chunks += count
  }

  return { arrays: counts.size, chunks }
}

// ---------------------------------------------------------------------------
// Helpers

type Settled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown }

async function settle<T>(run: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (isAbortError(error)) {
      throw error
    }

    return { ok: false, error }
  }
}

function unwrap<T>(settled: Settled<T>): T {
  if (!settled.ok) {
    throw settled.error
  }

  return settled.value
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

// A list of numbers from an attribute: an array, or a typed array (h5wasm
// returns a `shape` as a BigInt64Array).
function numberList(value: unknown): readonly number[] | null {
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'number' || typeof item === 'bigint')
      ? value.map(Number)
      : null
  }

  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return Array.from(value as unknown as ArrayLike<number | bigint>, Number)
  }

  return null
}

function shapeLabel(shape: readonly number[]): string {
  return shape.map((size) => size.toLocaleString()).join(' × ')
}

function countLabel(count: number, noun: string, plural = `${noun}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? noun : plural}`
}

function percent(part: number, whole: number): string {
  if (whole === 0) {
    return '0 %'
  }

  const share = (part / whole) * 100
  return `${share > 0 && share < 0.1 ? '<0.1' : share.toFixed(1)} %`
}

function formatBytes(bytes: number): string {
  const trimmed = (value: number) => value.toFixed(1).replace(/\.0$/, '')

  if (bytes >= 1024 ** 3) return `${trimmed(bytes / 1024 ** 3)} GiB`
  if (bytes >= 1024 ** 2) return `${trimmed(bytes / 1024 ** 2)} MiB`
  if (bytes >= 1024) return `${trimmed(bytes / 1024)} KiB`

  return `${bytes.toLocaleString()} B`
}
