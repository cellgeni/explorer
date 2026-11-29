import {
  datasetFileAbsent,
  datasetFileUrl,
  datasetManifestFor,
  xeniumManifestFileFor,
} from './datasetFiles'
import { notifyFallback, type FallbackNotifier } from './fallbackNotice'
import { isListedAsMissing } from './folderListing'
import { likelyMissingFileError, noteReadableResponse } from './hostResponses'
import { throwIfAborted } from '../utils/abort'

export type AnalysisEmbeddingKind = string
export type AnalysisEmbeddingElementLabel = 'cells' | 'bins' | 'spots'
export type AnalysisEmbeddingVisiumHdBinSize = 2 | 8 | 16

export interface AnalysisEmbeddingPoint {
  readonly id: string
  readonly x: number
  readonly y: number
}

export interface AnalysisEmbedding {
  readonly kind: AnalysisEmbeddingKind
  readonly label: string
  readonly sourcePath: string
  readonly points: readonly AnalysisEmbeddingPoint[]
}

export type AnalysisEmbeddingOption = Pick<
  AnalysisEmbedding,
  'kind' | 'label' | 'sourcePath'
>

export interface LoadDatasetAnalysisEmbeddingsOptions {
  readonly kind?: AnalysisEmbeddingKind
  readonly signal?: AbortSignal
  readonly fetcher?: typeof fetch
  readonly visiumHdBinSizeMicrometers?: AnalysisEmbeddingVisiumHdBinSize
  readonly onFallback?: FallbackNotifier
  // Parses a projection's text, as csvTablesWorker.ts does in a worker (O18);
  // by default on this thread.
  readonly parseColumns?: AnalysisEmbeddingColumnsParser
}

// A projection's rows that have an ID and finite coordinates, as columns,
// and the header columns it lacks, by name. Columns, not one object per row,
// so a worker can send a million rows back cheaply.
export interface AnalysisEmbeddingColumns {
  readonly ids: readonly string[]
  readonly x: Float64Array
  readonly y: Float64Array
  readonly missingColumns: readonly string[]
}

export type AnalysisEmbeddingColumnsParser = (
  csv: string,
  kind: AnalysisEmbeddingKind,
  signal?: AbortSignal,
) => Promise<AnalysisEmbeddingColumns>

export interface ParseAnalysisEmbeddingCsvOptions {
  readonly onFallback?: FallbackNotifier
  readonly sourcePath?: string
}

export interface EmbeddingCandidate {
  readonly kind: AnalysisEmbeddingKind
  readonly label: string
  readonly path: string
}

// A candidate the dataset manifest names, so a missing file is the manifest's
// mistake, not a path the output layout did not use.
interface SearchedEmbeddingCandidate extends EmbeddingCandidate {
  readonly fromManifest?: boolean
}

export const EMBEDDING_CANDIDATES: readonly EmbeddingCandidate[] = [
  {
    kind: 'umap',
    label: 'UMAP',
    path: 'analysis/umap/gene_expression_2_components/projection.csv',
  },
  {
    kind: 'umap',
    label: 'UMAP',
    path: 'analysis/umap/2_components/projection.csv',
  },
  {
    kind: 'umap',
    label: 'UMAP',
    path: 'analysis/umap/projection.csv',
  },
  {
    kind: 'tsne',
    label: 't-SNE',
    path: 'analysis/tsne/gene_expression_2_components/projection.csv',
  },
  {
    kind: 'tsne',
    label: 't-SNE',
    path: 'analysis/tsne/2_components/projection.csv',
  },
  {
    kind: 'tsne',
    label: 't-SNE',
    path: 'analysis/tsne/projection.csv',
  },
]

export async function loadDatasetAnalysisEmbeddings(
  baseUrl: string,
  options: LoadDatasetAnalysisEmbeddingsOptions = {},
): Promise<readonly AnalysisEmbedding[]> {
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis)
  const candidates = analysisEmbeddingCandidates(
    baseUrl,
    options.visiumHdBinSizeMicrometers,
  )
  const embeddings: AnalysisEmbedding[] = []
  const loadedKinds = new Set<AnalysisEmbeddingKind>()
  const skippedPathsByKind = new Map<AnalysisEmbeddingKind, string[]>()

  for (const candidate of candidates) {
    if (loadedKinds.has(candidate.kind)) {
      continue
    }

    const csv = await fetchEmbeddingCsv(
      datasetFileUrl(baseUrl, candidate.path),
      fetcher,
      options.signal,
    )

    const columns =
      csv === null
        ? null
        : await (options.parseColumns ?? parseAnalysisEmbeddingColumnsHere)(
            csv,
            candidate.kind,
            options.signal,
          )
    throwIfAborted(options.signal)

    if (columns !== null) {
      notifyMissingEmbeddingColumns(columns.missingColumns, candidate.kind, {
        sourcePath: candidate.path,
        ...(options.onFallback === undefined ? {} : { onFallback: options.onFallback }),
      })
    }

    const points = columns === null ? [] : analysisEmbeddingPointsFromColumns(columns)

    if (points.length === 0) {
      appendSkippedEmbeddingPath(skippedPathsByKind, candidate)
      if (candidate.fromManifest === true) {
        notifyManifestEmbeddingUnusable(
          options.onFallback,
          baseUrl,
          candidate,
          csv === null,
        )
      }
      continue
    }

    notifyEmbeddingPathFallback(
      options.onFallback,
      baseUrl,
      candidate,
      skippedPathsByKind.get(candidate.kind) ?? [],
    )
    embeddings.push({
      kind: candidate.kind,
      label: candidate.label,
      sourcePath: candidate.path,
      points,
    })
    loadedKinds.add(candidate.kind)
  }

  return embeddings
}

export function analysisEmbeddingLabel(kind: AnalysisEmbeddingKind): string {
  const normalized = kind.trim().replace(/^X[_-]/i, '')
  const compact = normalizeHeader(normalized)

  if (compact === 'umap') {
    return 'UMAP'
  }

  if (compact === 'tsne') {
    return 't-SNE'
  }

  if (compact === 'pca') {
    return 'PCA'
  }

  if (compact === 'spatial') {
    return 'Spatial'
  }

  const words = normalized
    .split(/[_\-\s]+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0)

  if (words.length === 0) {
    return kind
  }

  return words.map(titleCaseEmbeddingWord).join(' ')
}

export function parseAnalysisEmbeddingCsv(
  csv: string,
  kind: AnalysisEmbeddingKind,
  options: ParseAnalysisEmbeddingCsvOptions = {},
): readonly AnalysisEmbeddingPoint[] {
  const columns = parseAnalysisEmbeddingColumns(csv, kind)
  notifyMissingEmbeddingColumns(columns.missingColumns, kind, options)
  return analysisEmbeddingPointsFromColumns(columns)
}

export function parseAnalysisEmbeddingColumns(
  csv: string,
  kind: AnalysisEmbeddingKind,
): AnalysisEmbeddingColumns {
  const rows = parseCsvRows(csv).filter((row) =>
    row.some((value) => value.trim().length > 0),
  )

  if (rows.length < 2) {
    return {
      ids: [],
      x: new Float64Array(0),
      y: new Float64Array(0),
      missingColumns: [],
    }
  }

  const header = rows[0] ?? []
  const idColumnIndex = findCellIdColumn(header)
  const xColumnIndex = findEmbeddingAxisColumn(header, kind, '1')
  const yColumnIndex = findEmbeddingAxisColumn(header, kind, '2')
  const idIndex = idColumnIndex ?? 0
  const xIndex = xColumnIndex ?? fallbackAxisIndex(1)
  const yIndex = yColumnIndex ?? fallbackAxisIndex(2)
  const ids: string[] = []
  const x = new Float64Array(rows.length - 1)
  const y = new Float64Array(rows.length - 1)

  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index] ?? []
    const id = row[idIndex]?.trim()
    const rowX = coordinate(row[xIndex])
    const rowY = coordinate(row[yIndex])

    if (
      id === undefined ||
      id.length === 0 ||
      !Number.isFinite(rowX) ||
      !Number.isFinite(rowY)
    ) {
      continue
    }

    x[ids.length] = rowX
    y[ids.length] = rowY
    ids.push(id)
  }

  return {
    ids,
    x: x.slice(0, ids.length),
    y: y.slice(0, ids.length),
    missingColumns: [
      ...(idColumnIndex === undefined ? ['cell id'] : []),
      ...(xColumnIndex === undefined ? [`${kind.toUpperCase()} x`] : []),
      ...(yColumnIndex === undefined ? [`${kind.toUpperCase()} y`] : []),
    ],
  }
}

export function analysisEmbeddingPointsFromColumns(
  columns: AnalysisEmbeddingColumns,
): readonly AnalysisEmbeddingPoint[] {
  const points = new Array<AnalysisEmbeddingPoint>(columns.ids.length)

  for (let index = 0; index < points.length; index += 1) {
    points[index] = {
      id: columns.ids[index] as string,
      x: columns.x[index] as number,
      y: columns.y[index] as number,
    }
  }

  return points
}

const parseAnalysisEmbeddingColumnsHere: AnalysisEmbeddingColumnsParser = async (
  csv,
  kind,
) => parseAnalysisEmbeddingColumns(csv, kind)

function notifyMissingEmbeddingColumns(
  missingColumns: readonly string[],
  kind: AnalysisEmbeddingKind,
  options: ParseAnalysisEmbeddingCsvOptions,
): void {
  if (missingColumns.length === 0) {
    return
  }

  notifyFallback(options.onFallback, {
    source: 'Analysis embeddings',
    message: `Projection CSV is missing recognized ${missingColumns.join(
      ', ',
    )} header${missingColumns.length === 1 ? '' : 's'}; using positional CSV columns instead.`,
    action:
      'The embedding can still load, but verify the projection if the CSV column order is custom.',
    ...(options.sourcePath === undefined ? {} : { detail: options.sourcePath }),
    coalesceKey: `analysis-embedding-columns:${kind}:${options.sourcePath ?? 'inline'}`,
  })
}

// A coordinate field as a number; NaN for an empty field, which pandas writes
// for a missing value and Number() would read as 0.
function coordinate(field: string | undefined): number {
  const text = field?.trim() ?? ''
  return text.length === 0 ? Number.NaN : Number(text)
}

function analysisEmbeddingCandidates(
  baseUrl: string,
  visiumHdBinSizeMicrometers: AnalysisEmbeddingVisiumHdBinSize | undefined,
): readonly SearchedEmbeddingCandidate[] {
  if (visiumHdBinSizeMicrometers === undefined) {
    return xeniumEmbeddingCandidates(baseUrl)
  }

  const manifest = datasetManifestFor(baseUrl)
  const manifestBin =
    manifest?.platform === 'visium-hd'
      ? manifest.bins?.find((bin) => bin.size === visiumHdBinSizeMicrometers)
      : undefined
  const binDirectory =
    manifestBin?.path ??
    `binned_outputs/square_${String(visiumHdBinSizeMicrometers).padStart(3, '0')}um`

  return visiumHdEmbeddingCandidates(binDirectory)
}

// A Visium HD tier's projections: the standard paths under the tier's folder,
// then under the output root. Diagnostics check the same list.
export function visiumHdEmbeddingCandidates(
  binDirectory: string,
): readonly EmbeddingCandidate[] {
  return [
    ...EMBEDDING_CANDIDATES.map((candidate) => ({
      ...candidate,
      path: `${binDirectory}/${candidate.path}`,
    })),
    ...EMBEDDING_CANDIDATES,
  ]
}

// A projection named in the dataset manifest replaces the searched paths for
// that kind, and one it declares absent drops them.
function xeniumEmbeddingCandidates(
  baseUrl: string,
): readonly SearchedEmbeddingCandidate[] {
  return searchedXeniumEmbeddingCandidates(baseUrl).filter(
    (candidate) =>
      (candidate.kind !== 'umap' && candidate.kind !== 'tsne') ||
      !datasetFileAbsent(baseUrl, candidate.kind),
  )
}

function searchedXeniumEmbeddingCandidates(
  baseUrl: string,
): readonly SearchedEmbeddingCandidate[] {
  const overrides = (['umap', 'tsne'] as const).flatMap((kind) => {
    const file = xeniumManifestFileFor(baseUrl, kind)
    return file === undefined
      ? []
      : [
          {
            kind,
            label: analysisEmbeddingLabel(kind),
            path: file.path,
            fromManifest: true,
          },
        ]
  })

  if (overrides.length === 0) {
    return EMBEDDING_CANDIDATES
  }

  return [
    ...overrides,
    ...EMBEDDING_CANDIDATES.filter(
      (candidate) => !overrides.some((override) => override.kind === candidate.kind),
    ),
  ]
}

function appendSkippedEmbeddingPath(
  skippedPathsByKind: Map<AnalysisEmbeddingKind, string[]>,
  candidate: EmbeddingCandidate,
): void {
  skippedPathsByKind.set(candidate.kind, [
    ...(skippedPathsByKind.get(candidate.kind) ?? []),
    candidate.path,
  ])
}

function notifyManifestEmbeddingUnusable(
  onFallback: FallbackNotifier | undefined,
  baseUrl: string,
  candidate: EmbeddingCandidate,
  missing: boolean,
): void {
  notifyFallback(onFallback, {
    source: 'Analysis embeddings',
    message: `The ${candidate.label} projection the dataset manifest names ${
      missing ? 'was not found' : 'has no rows with a cell ID and two coordinates'
    }.`,
    action: 'Check its path and columns in the dataset manifest.',
    detail: candidate.path,
    coalesceKey: `analysis-embedding-manifest:${baseUrl}:${candidate.kind}`,
  })
}

function notifyEmbeddingPathFallback(
  onFallback: FallbackNotifier | undefined,
  baseUrl: string,
  candidate: EmbeddingCandidate,
  skippedPaths: readonly string[],
): void {
  if (skippedPaths.length === 0) {
    return
  }

  notifyFallback(onFallback, {
    source: 'Analysis embeddings',
    message: `${candidate.label} projection loaded from a secondary CSV path after earlier known paths were unavailable.`,
    action:
      'The embedding can still load, but the projection source may differ from the preferred Xenium output layout.',
    detail: `Using ${candidate.path}; skipped ${skippedPaths.join(', ')}`,
    coalesceKey: `analysis-embedding-path:${baseUrl}:${candidate.kind}`,
  })
}

// A projection's text, or null when the file is missing: a 404, a 403 from a
// bucket that denies listing, a path the folder index leaves out, or a failed
// request on a host that hides its error responses (the BioImage Archive's).
// Any other failure fails the load, so the panel offers to try again rather
// than saying there is no projection.
async function fetchEmbeddingCsv(
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  if (isListedAsMissing(url)) {
    return null
  }

  let response: Response
  try {
    response = await fetcher(url, signal === undefined ? undefined : { signal })
  } catch (error) {
    if (likelyMissingFileError('Projection CSV', url, error) !== undefined) {
      return null
    }
    throw error
  }

  noteReadableResponse(url, response.status)

  if (response.status === 404 || response.status === 403) {
    return null
  }

  if (!response.ok) {
    throw new Error(`Projection CSV ${url} could not be read: HTTP ${response.status}.`)
  }

  return response.text()
}

function findCellIdColumn(header: readonly string[]): number | undefined {
  const index = header.findIndex((value) => {
    const normalized = normalizeHeader(value)

    return (
      normalized === 'barcode' ||
      normalized === 'cellid' ||
      normalized === 'cellbarcode' ||
      normalized === 'id'
    )
  })

  return index < 0 ? undefined : index
}

function findEmbeddingAxisColumn(
  header: readonly string[],
  kind: AnalysisEmbeddingKind,
  axis: '1' | '2',
): number | undefined {
  const kindPrefix = normalizeHeader(kind.replace(/^X[_-]/i, ''))
  const index = header.findIndex((value) => {
    const normalized = normalizeHeader(value)

    return (
      normalized === `${kindPrefix}${axis}` ||
      normalized === `${kindPrefix}${axis === '1' ? 'x' : 'y'}` ||
      normalized === `${axis === '1' ? 'x' : 'y'}${kindPrefix}`
    )
  })

  return index < 0 ? undefined : index
}

function fallbackAxisIndex(index: number): number {
  return index
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function titleCaseEmbeddingWord(word: string): string {
  const compact = normalizeHeader(word)

  if (compact === 'umap') {
    return 'UMAP'
  }

  if (compact === 'tsne') {
    return 't-SNE'
  }

  if (compact === 'pca') {
    return 'PCA'
  }

  return `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`
}

function parseCsvRows(csv: string): readonly (readonly string[])[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index]

    if (character === '"') {
      if (inQuotes && csv[index + 1] === '"') {
        field += '"'
        index += 1
      } else {
        inQuotes = !inQuotes
      }
      continue
    }

    if (character === ',' && !inQuotes) {
      row.push(field)
      field = ''
      continue
    }

    if ((character === '\n' || character === '\r') && !inQuotes) {
      if (character === '\r' && csv[index + 1] === '\n') {
        index += 1
      }

      row.push(field)
      rows.push(row)
      row = []
      field = ''
      continue
    }

    field += character ?? ''
  }

  row.push(field)
  rows.push(row)

  return rows
}
