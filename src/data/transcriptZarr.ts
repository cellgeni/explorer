import { datasetFetch } from './datasetFetch'
import { uncachedZipFileStore } from '../zarr/cachedZipStore'
import type { ZipFileStore } from '@zarrita/storage'
import * as zarr from 'zarrita'
import { getRows } from '../zarr/zarrWholeArray'
import { micrometers } from './coords'
import type { BBox, DataPoint } from './coords'
import { notifyFallback, type FallbackNotifier } from './fallbackNotice'
import { releaseWithDatasets } from './datasetResources'
import { isGeneFeature } from './geneFeatures'
import {
  addTranscriptFeatureTally,
  topTranscriptFeatures,
  transcriptFeatureGroups,
  type TranscriptFeatureTally,
} from './transcriptFeatureTally'
import type {
  TranscriptAggregateBin,
  TranscriptAggregateResult,
  TranscriptGridLevelMetadata,
  TranscriptGroupSummary,
  TranscriptLodLevel,
  TranscriptPoint,
} from './transcriptOverlay'
import { throwIfAborted } from '../utils/abort'

const TRANSCRIPT_ZARR_EXACT_LEVEL = 0
const TRANSCRIPT_GRID_BASE_SIZE_MICROMETERS = 250
const TRANSCRIPT_DENSITY_DEFAULT_MAX_BINS = 1_500
const TRANSCRIPT_DENSITY_FEATURE_SUMMARY_LIMIT = 4
// The most density/gene data chunks one selected-gene density request reads
// (15.1-J). density/gene stores each gene's counts for the whole slide
// together, so the cost depends on the genes, not the view. On the demo a
// data and indices chunk pair is about 2.3 MB; reading 1 gene took 0.2 s
// (2.2 MB), 8 genes 0.5 s (11 MB) and 25 genes 1.9 s (56 MB), so 32 chunks,
// about 75 MB, is about 30 genes.
export const TRANSCRIPT_GENE_DENSITY_CHUNK_LIMIT = 32
// Selected-gene counts kept in memory, in (column, count) entries: about
// 32 MB.
const DENSITY_GENE_CACHE_ENTRY_LIMIT = 8_000_000
const UNKNOWN_GENE_INDEX = 65_535
const UNKNOWN_CODEWORD_INDEX = 65_535

type NumericArray =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array

type NumericArrayConstructor = new (length: number) => NumericArray

interface NumericMatrix {
  readonly data: NumericArray
  readonly shape: readonly number[]
  readonly stride: readonly number[]
}

export interface TranscriptZarrViewportOptions {
  readonly signal?: AbortSignal
  readonly pointLimit?: number
  readonly groupLimit?: number
  readonly minQv?: number
  readonly geneOnly?: boolean
  readonly featureNames?: readonly string[]
  // Keeps only the points in a shape within the box (a lasso), before the
  // point limit counts them.
  readonly contains?: (point: DataPoint) => boolean
  // The share of the view's tiles read, 0 to 1, after each tile (15.3-D).
  readonly onProgress?: (fraction: number) => void
}

export interface TranscriptZarrGenePanelOptions {
  readonly onFallback?: FallbackNotifier
  readonly signal?: AbortSignal
}

interface TranscriptZarrMetadata {
  readonly root: zarr.Group<ZipFileStore>
  readonly grids: zarr.Group<ZipFileStore>
  readonly gridSize: number
  readonly gridKeys: readonly string[]
  readonly gridKeySet: ReadonlySet<string>
  readonly gridLevels: readonly TranscriptGridLevelMetadata[]
  readonly densityGene: TranscriptDensityGeneMetadata | null
  readonly geneNames: readonly string[]
  // 1 where gene_names' entry is a gene, by gene_category's `is_gene`; null
  // where the file has no such column, which leaves every entry a gene.
  readonly geneIsGene: Uint8Array | null
  readonly codewordGeneNames: readonly string[]
  readonly fovNames: readonly string[]
  readonly numberRnas?: number
}

interface TranscriptDensityGeneMetadata {
  readonly data: ZarrArray
  readonly indices: ZarrArray
  readonly indptr: ZarrArray
  readonly rows: number
  readonly cols: number
  readonly gridSizeX: number
  readonly gridSizeY: number
  readonly originX: number
  readonly originY: number
  readonly geneNames: readonly string[]
  readonly geneCache: DensityGeneCache
  indptrDataPromise?: Promise<Uint32Array>
}

// One gene's counts over the whole slide: row r's columns and counts are
// cols and counts from rowStarts[r] to rowStarts[r + 1].
interface DensityGeneCounts {
  readonly rowStarts: Uint32Array
  readonly cols: NumericArray
  readonly counts: NumericArray
}

// The selected genes already read, by gene index, so later views of the
// same genes read nothing. The genes used least recently are dropped once
// the cache holds more than DENSITY_GENE_CACHE_ENTRY_LIMIT entries.
interface DensityGeneCache {
  readonly genes: Map<number, DensityGeneCounts>
  entryCount: number
  // The largest square on the slide, by gene set and square size.
  readonly scaleMaxes: Map<string, number>
}

interface TranscriptTileArrays {
  readonly location: NumericMatrix
  readonly geneIdentity: NumericMatrix
  readonly id: NumericMatrix
  readonly qualityScore: NumericMatrix
  readonly valid?: NumericMatrix
  readonly codewordIdentity?: NumericMatrix
  readonly rowCount: number
}

// One gene's entries in density/gene data and indices.
interface DensityGeneRange {
  readonly start: number
  readonly end: number
  readonly geneIndex: number
}

interface DensityGeneDataChunk {
  readonly start: number
  readonly data: NumericArray
  readonly indices: NumericArray
}

type DensityGeneDataChunkCache = Map<number, Promise<DensityGeneDataChunk>>

type DensityBinMap = Map<
  string,
  {
    binX: number
    binY: number
    count: number
    features: Map<string, TranscriptFeatureTally>
  }
>

type SelectedGeneDensity =
  | {
      readonly kind: 'bins'
      readonly bins: readonly TranscriptAggregateBin[]
      readonly visibleTranscriptCount: number
      readonly scaleMax: number
      readonly level: number
      readonly tileSizeMicrometers: number
    }
  | {
      readonly kind: 'over-budget'
      readonly chunkCount: number
      readonly level: number
      readonly tileSizeMicrometers: number
    }

interface TranscriptZarrAggregateOptions {
  readonly signal?: AbortSignal
  readonly mode?: 'density'
  readonly featureNames?: readonly string[]
  readonly maxBins?: number
}

type ZarrArray = Awaited<ReturnType<typeof openZarrArray>>

const transcriptZarrMetadataCache = new Map<string, Promise<TranscriptZarrMetadata>>()
releaseWithDatasets(transcriptZarrMetadataCache)

export async function loadTranscriptZarrViewport(
  url: string,
  bbox: BBox,
  options: TranscriptZarrViewportOptions = {},
): Promise<{
  readonly points: readonly TranscriptPoint[]
  readonly groups: readonly TranscriptGroupSummary[]
  readonly hitPointLimit: boolean
}> {
  const metadata = await cachedTranscriptZarrMetadata(url)
  throwIfAborted(options.signal)

  const pointLimit = Math.max(1, Math.floor(options.pointLimit ?? 100_000))
  const groupLimit = Math.max(1, Math.floor(options.groupLimit ?? 18))
  const minQv = options.minQv ?? 20
  const geneOnly = options.geneOnly ?? true
  const featureFilter = new Set(normalizeFeatureNames(options.featureNames ?? []))
  const tileKeys = transcriptZarrTileKeysForViewport(
    bbox,
    metadata.gridSize,
    metadata.gridKeySet,
  )
  const points: TranscriptPoint[] = []
  let hitPointLimit = false
  const exactLevel = transcriptZarrExactGridLevel(metadata.gridLevels)

  for (const [tileIndex, tileKey] of tileKeys.entries()) {
    throwIfAborted(options.signal)

    const arrays = await loadTranscriptTileArrays(metadata.root, tileKey, !geneOnly)
    options.onProgress?.((tileIndex + 1) / tileKeys.length)
    const tileTally = emptyQvTally(arrays.rowCount)

    for (let row = 0; row < arrays.rowCount; row += 1) {
      const valid = arrays.valid === undefined ? 1 : readMatrixValue(arrays.valid, row, 0)

      if (valid === 0) {
        continue
      }

      const qv = readMatrixValue(arrays.qualityScore, row, 0)
      const geneIndex = readMatrixValue(arrays.geneIdentity, row, 0)
      const named =
        Number.isInteger(geneIndex) &&
        geneIndex >= 0 &&
        geneIndex !== UNKNOWN_GENE_INDEX &&
        geneIndex < metadata.geneNames.length
      // gene_names also names control probes and deprecated codewords, which
      // gene_category tells apart where the file has it.
      const isGene =
        named && (metadata.geneIsGene === null || metadata.geneIsGene[geneIndex] === 1)
      addToQvTally(tileTally, qv, isGene)

      if (qv < minQv) {
        continue
      }

      const x = readMatrixValue(arrays.location, row, 0)
      const y = readMatrixValue(arrays.location, row, 1)

      if (x < bbox.minX || x > bbox.maxX || y < bbox.minY || y > bbox.maxY) {
        continue
      }

      if (geneOnly && !isGene) {
        continue
      }

      if (
        options.contains !== undefined &&
        !options.contains({ x: micrometers(x), y: micrometers(y) })
      ) {
        continue
      }

      const featureName = isGene
        ? metadata.geneNames[geneIndex]
        : (featureNameFromCodeword(metadata, arrays, row) ??
          (named ? metadata.geneNames[geneIndex] : undefined))

      if (featureName === undefined) {
        continue
      }

      if (featureFilter.size > 0 && !featureFilter.has(featureName)) {
        continue
      }

      const transcriptId = readMatrixValue(arrays.id, row, 0)
      const fovIndex = readMatrixValue(arrays.id, row, 1)
      const fovName =
        Number.isInteger(fovIndex) && fovIndex >= 0
          ? (metadata.fovNames[fovIndex] ?? null)
          : null
      const zLocation = readMatrixValue(arrays.location, row, 2)

      points.push({
        id: `${fovName ?? fovIndex}:${transcriptId}`,
        transcriptId: String(transcriptId),
        cellId: null,
        cellAssignment: 'unavailable',
        featureName,
        fovName,
        position: {
          x: micrometers(x),
          y: micrometers(y),
        },
        zLocation,
        qv,
        isGene,
      })

      if (points.length > pointLimit) {
        hitPointLimit = true
        break
      }
    }

    // A tile's rows can be stored by gene, so only a whole tile is tallied.
    if (hitPointLimit) {
      break
    }

    if (exactLevel !== null) {
      mergeQvTally(exactLevel, tileTally)
    }
  }

  const renderedPoints = points.slice(0, pointLimit)

  return {
    points: renderedPoints,
    groups: transcriptGroupsFromPoints(renderedPoints, groupLimit),
    hitPointLimit,
  }
}

export async function loadTranscriptZarrGenePanel(
  url: string,
  options: TranscriptZarrGenePanelOptions = {},
): Promise<readonly string[]> {
  const store = zipFileStoreAt(url, options.signal)
  const root = await zarr.open(store, { kind: 'group' })
  const rootNames = readOptionalStringArrayAttribute(root.attrs, 'gene_names')
  const rootGenes =
    rootNames.length === 0
      ? []
      : parseTranscriptZarrGenePanelAttrs(
          root.attrs,
          await loadGeneIsGene(root, rootNames),
        )

  if (rootGenes.length > 0) {
    return rootGenes
  }

  try {
    const densityGene = await zarr.open(root.resolve('density/gene'), {
      kind: 'group',
    })
    const densityGenes = parseTranscriptZarrGenePanelAttrs(densityGene.attrs)

    if (densityGenes.length > 0) {
      notifyFallback(options.onFallback, {
        source: 'Gene panel',
        message:
          'transcripts.zarr.zip root gene metadata was unavailable, so the app switched to density/gene metadata.',
        action:
          'Gene search can continue, but the gene list came from the transcript density metadata path.',
        coalesceKey: `gene-panel-transcript-zarr-density:${url}`,
      })
      return densityGenes
    }
  } catch {
    // Root attributes are the primary source; density/gene is only a fallback.
  }

  throw new Error('transcripts.zarr.zip does not expose gene_names metadata.')
}

// The genes among gene_names: those gene_category marks `is_gene` where the
// file has that column (`geneIsGene`), else those the names and any category
// attribute show are genes.
export function parseTranscriptZarrGenePanelAttrs(
  attrs: Record<string, unknown>,
  geneIsGene: Uint8Array | null = null,
): readonly string[] {
  const geneNames = readOptionalStringArrayAttribute(attrs, 'gene_names')

  if (geneNames.length === 0) {
    return []
  }

  const geneCategories = readOptionalGeneCategoryAttribute(attrs, geneNames.length)
  const genes = new Set<string>()

  for (let index = 0; index < geneNames.length; index += 1) {
    const name = geneNames[index]
    const category = geneCategories[index]
    const normalizedName = name?.trim() ?? ''
    const gene =
      geneIsGene === null
        ? isGeneFeature(normalizedName, category)
        : geneIsGene[index] === 1

    if (normalizedName.length > 0 && gene) {
      genes.add(normalizedName)
    }
  }

  return [...genes].sort((left, right) => left.localeCompare(right))
}

export async function loadTranscriptZarrAggregates(
  url: string,
  bbox: BBox,
  options: TranscriptZarrAggregateOptions = {},
): Promise<TranscriptAggregateResult> {
  const metadata = await cachedTranscriptZarrMetadata(url)
  throwIfAborted(options.signal)

  const maxBins = options.maxBins ?? TRANSCRIPT_DENSITY_DEFAULT_MAX_BINS
  const selectedFeatureNames = normalizeFeatureNames(options.featureNames ?? [])

  if (selectedFeatureNames.length > 0 && metadata.densityGene !== null) {
    const density = await transcriptZarrSelectedGeneDensity(metadata.densityGene, bbox, {
      maxBins,
      selectedFeatureNames,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })

    if (density.kind === 'over-budget') {
      return {
        bins: [],
        level: transcriptLodLevelFromBins([], density.level, density.tileSizeMicrometers),
        source: 'native-zarr',
        selectedFeatureNames,
        overBudget: {
          chunkCount: density.chunkCount,
          chunkLimit: TRANSCRIPT_GENE_DENSITY_CHUNK_LIMIT,
        },
      }
    }

    return {
      bins: density.bins,
      level: transcriptLodLevelFromBins(
        density.bins,
        density.level,
        density.tileSizeMicrometers,
      ),
      source: 'native-zarr',
      selectedFeatureNames,
      scaleMax: density.scaleMax,
      visibleTranscriptCount: density.visibleTranscriptCount,
    }
  }

  // All transcripts, also for selected genes when the output has no
  // density/gene: an empty selectedFeatureNames says so.
  const level = chooseTranscriptGridLevel(metadata.gridLevels, bbox, maxBins)
  const bins = transcriptZarrGridLevelBins(level, bbox)

  return {
    bins,
    level: {
      level: level.level,
      gridSizeMicrometers: level.tileSizeMicrometers,
      gridKeys: bins.map((bin) => `${bin.binX},${bin.binY}`),
      transcriptCounts: bins.map((bin) => bin.count),
    },
    source: 'native-zarr',
    selectedFeatureNames: [],
    scaleMax: maxNumericValue(level.transcriptCounts),
  }
}

export function transcriptZarrTileKeysForViewport(
  bbox: BBox,
  gridSize: number,
  availableKeys: ReadonlySet<string>,
): readonly string[] {
  if (!Number.isFinite(gridSize) || gridSize <= 0) {
    throw new Error('transcripts.zarr.zip has an invalid grid size.')
  }

  const minTileX = Math.floor(bbox.minX / gridSize)
  const maxTileX = Math.floor(bbox.maxX / gridSize)
  const minTileY = Math.floor(bbox.minY / gridSize)
  const maxTileY = Math.floor(bbox.maxY / gridSize)
  const keys: string[] = []

  for (let tileY = minTileY; tileY <= maxTileY; tileY += 1) {
    for (let tileX = minTileX; tileX <= maxTileX; tileX += 1) {
      const key = `${tileX},${tileY}`

      if (availableKeys.has(key)) {
        keys.push(key)
      }
    }
  }

  return keys
}

export function chooseTranscriptGridLevel(
  levels: readonly TranscriptGridLevelMetadata[],
  bbox: BBox,
  maxBins: number,
): TranscriptGridLevelMetadata {
  if (levels.length === 0) {
    throw new Error('transcripts.zarr.zip does not expose aggregate grid levels.')
  }

  const normalizedMaxBins = Math.max(1, Math.floor(maxBins))
  let fallback = levels[levels.length - 1]

  if (fallback === undefined) {
    throw new Error('transcripts.zarr.zip does not expose aggregate grid levels.')
  }

  for (const level of levels) {
    const visibleCount = countVisibleGridKeys(level, bbox)

    if (visibleCount > 0) {
      fallback = level
    }

    if (visibleCount > 0 && visibleCount <= normalizedMaxBins) {
      return level
    }
  }

  return fallback
}

export function transcriptZarrGridLevelBins(
  level: TranscriptGridLevelMetadata,
  bbox: BBox,
): readonly TranscriptAggregateBin[] {
  const bins: TranscriptAggregateBin[] = []

  for (let index = 0; index < level.gridKeys.length; index += 1) {
    const key = level.gridKeys[index]
    const tile = parseGridKey(key)

    if (tile === null || !gridTileIntersectsBbox(tile, level.tileSizeMicrometers, bbox)) {
      continue
    }

    const count = level.transcriptCounts[index] ?? 0

    if (count <= 0) {
      continue
    }

    bins.push({
      id: `native-zarr-grid:${level.level}:${tile.x}:${tile.y}`,
      source: 'native-zarr',
      level: level.level,
      binX: tile.x,
      binY: tile.y,
      position: {
        x: micrometers((tile.x + 0.5) * level.tileSizeMicrometers),
        y: micrometers((tile.y + 0.5) * level.tileSizeMicrometers),
      },
      radiusMicrometers: level.tileSizeMicrometers * 0.42,
      binSizeMicrometers: level.tileSizeMicrometers,
      count,
      ...(level.sampledShare === undefined ? {} : { sampledShare: level.sampledShare }),
    })
  }

  return bins
}

// The level-0 grid counts, for the visible transcript estimate, or null when
// the output has none.
export async function loadTranscriptZarrGridCounts(
  url: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<TranscriptGridLevelMetadata | null> {
  const metadata = await cachedTranscriptZarrMetadata(url)
  throwIfAborted(options.signal)

  return transcriptZarrExactGridLevel(metadata.gridLevels)
}

// Level 0 holds every transcript. Coarser levels hold a sample (on the demo,
// level 1 holds 76% and level 7 1%), so only level 0 counts what an exact read
// scans.
export function transcriptZarrExactGridLevel(
  levels: readonly TranscriptGridLevelMetadata[],
): TranscriptGridLevelMetadata | null {
  return levels.find((level) => level.level === TRANSCRIPT_ZARR_EXACT_LEVEL) ?? null
}

// The rows exact reads have scanned in whole tiles, by whole QV (the last
// bin holding 63 and above) and whether they call a gene, kept with the
// level-0 counts they share a store with. The estimate takes from them the
// share of a tile's transcripts that `Min QV` and `Gene-only calls` keep,
// with no read of its own.
interface TranscriptQvTally {
  rows: number
  readonly gene: Float64Array
  readonly other: Float64Array
}

const QV_TALLY_BINS = 64
// Fewer rows than this leave the estimate counting every transcript.
const QV_TALLY_MIN_ROWS = 10_000
const qvTallies = new WeakMap<TranscriptGridLevelMetadata, TranscriptQvTally>()

function emptyQvTally(rows: number): TranscriptQvTally {
  return {
    rows,
    gene: new Float64Array(QV_TALLY_BINS),
    other: new Float64Array(QV_TALLY_BINS),
  }
}

// A QV that is not a number passes any Min QV in the exact read, so it goes
// in the last bin, which every Min QV keeps.
function addToQvTally(tally: TranscriptQvTally, qv: number, isGene: boolean): void {
  const bin = Number.isNaN(qv)
    ? QV_TALLY_BINS - 1
    : Math.min(QV_TALLY_BINS - 1, Math.max(0, Math.floor(qv)))
  const bins = isGene ? tally.gene : tally.other
  bins[bin] = (bins[bin] ?? 0) + 1
}

function mergeQvTally(level: TranscriptGridLevelMetadata, tile: TranscriptQvTally): void {
  const tally = qvTallies.get(level) ?? emptyQvTally(0)
  tally.rows += tile.rows

  for (let bin = 0; bin < QV_TALLY_BINS; bin += 1) {
    tally.gene[bin] = (tally.gene[bin] ?? 0) + (tile.gene[bin] ?? 0)
    tally.other[bin] = (tally.other[bin] ?? 0) + (tile.other[bin] ?? 0)
  }

  qvTallies.set(level, tally)
}

// The share of a tile's transcripts an exact read keeps at these filters,
// from the tiles exact reads have scanned, or null before enough have been.
export function transcriptZarrPassShare(
  level: TranscriptGridLevelMetadata,
  filters: { readonly minQv: number; readonly geneOnly: boolean },
): number | null {
  const tally = qvTallies.get(level)

  if (tally === undefined || tally.rows < QV_TALLY_MIN_ROWS) {
    return null
  }

  const first = Math.min(QV_TALLY_BINS, Math.max(0, Math.ceil(filters.minQv)))
  let kept = 0

  for (let bin = first; bin < QV_TALLY_BINS; bin += 1) {
    kept += (tally.gene[bin] ?? 0) + (filters.geneOnly ? 0 : (tally.other[bin] ?? 0))
  }

  return kept / tally.rows
}

// Where transcripts lie within each level-0 tile, from weighted points, such
// as the cells' centroids weighted by their transcript counts. The points are
// read through `point`, in µm, and indexed by the tile they fall in.
export interface TranscriptTileWeights {
  readonly tileSizeMicrometers: number
  readonly point: TranscriptWeightPoints
  // Point indices, a tile's together.
  readonly order: Uint32Array
  readonly tiles: ReadonlyMap<
    string,
    { readonly start: number; readonly end: number; readonly total: number }
  >
}

export interface TranscriptWeightPoints {
  readonly length: number
  x(index: number): number
  y(index: number): number
  weight(index: number): number
}

// Points without a positive, finite weight or position are left out.
export function transcriptTileWeights(
  point: TranscriptWeightPoints,
  tileSizeMicrometers: number,
): TranscriptTileWeights {
  // Tiles by a number made of their column and row, as building a key string
  // for each point took most of the time.
  const tileNumbers = new Float64Array(point.length).fill(Number.NaN)
  const counts = new Map<number, { count: number; total: number }>()
  let kept = 0

  for (let index = 0; index < point.length; index += 1) {
    const weight = point.weight(index)
    const x = point.x(index)
    const y = point.y(index)

    if (
      !(weight > 0) ||
      !Number.isFinite(weight) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      continue
    }

    const column = Math.floor(x / tileSizeMicrometers)
    const row = Math.floor(y / tileSizeMicrometers)
    const tileNumber = column * TILE_NUMBER_ROWS + row
    tileNumbers[index] = tileNumber
    const tile = counts.get(tileNumber)

    if (tile === undefined) {
      counts.set(tileNumber, { count: 1, total: weight })
    } else {
      tile.count += 1
      tile.total += weight
    }

    kept += 1
  }

  const slots = new Map<number, { start: number; end: number; total: number }>()
  const tiles = new Map<string, { start: number; end: number; total: number }>()
  let start = 0

  for (const [tileNumber, { count, total }] of counts) {
    const slot = { start, end: start, total }
    const column = Math.round(tileNumber / TILE_NUMBER_ROWS)
    slots.set(tileNumber, slot)
    tiles.set(`${column},${tileNumber - column * TILE_NUMBER_ROWS}`, slot)
    start += count
  }

  const order = new Uint32Array(kept)

  for (let index = 0; index < point.length; index += 1) {
    const slot = slots.get(tileNumbers[index] ?? Number.NaN)

    if (slot !== undefined) {
      order[slot.end] = index
      slot.end += 1
    }
  }

  return { tileSizeMicrometers, point, order, tiles }
}

// Rows per column in a tile number, with room for negative rows: a slide is
// at most a few hundred tiles across.
const TILE_NUMBER_ROWS = 2 ** 20

// The share of a tile's weight inside the view, or null for a tile with no
// weighted points.
function tileWeightShareInView(
  weights: TranscriptTileWeights,
  key: string,
  bbox: BBox,
): number | null {
  const tile = weights.tiles.get(key)

  if (tile === undefined || tile.total <= 0) {
    return null
  }

  const { point, order } = weights
  let inside = 0

  for (let slot = tile.start; slot < tile.end; slot += 1) {
    const index = order[slot] ?? 0
    const x = point.x(index)
    const y = point.y(index)

    if (x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY) {
      inside += point.weight(index)
    }
  }

  return inside / tile.total
}

// The transcripts in a view from per-tile counts: each tile's count times the
// share of it inside the view, times `passShare`, the share the filters keep.
// A tile wholly in view counts whole. For a tile at the view's edge the share
// is that of its `weights` inside the view, which on the demo comes within
// 1.1% of the transcripts there (median, 113 × 71 µm views) where the share
// of its area came within 5.5%; a tile without weights, or with weights of
// another tile size, counts as if its transcripts were spread evenly. Tiles,
// weights and the view are all in µm (spatial_units is micron), as in the
// exact and density/gene reads.
export function estimateTranscriptZarrViewportCount(
  level: TranscriptGridLevelMetadata,
  bbox: BBox,
  passShare = 1,
  weights?: TranscriptTileWeights,
): number {
  const size = level.tileSizeMicrometers
  const tileWeights = weights?.tileSizeMicrometers === size ? weights : undefined
  let total = 0

  for (let index = 0; index < level.gridKeys.length; index += 1) {
    const tile = parseGridKey(level.gridKeys[index])
    const count = level.transcriptCounts[index] ?? 0

    if (tile === null || count <= 0) {
      continue
    }

    const width =
      Math.min(bbox.maxX, (tile.x + 1) * size) - Math.max(bbox.minX, tile.x * size)
    const height =
      Math.min(bbox.maxY, (tile.y + 1) * size) - Math.max(bbox.minY, tile.y * size)

    if (width > 0 && height > 0) {
      const areaShare = (width * height) / (size * size)
      const share =
        areaShare >= 1 || tileWeights === undefined
          ? areaShare
          : (tileWeightShareInView(tileWeights, `${tile.x},${tile.y}`, bbox) ?? areaShare)
      total += count * share
    }
  }

  return Math.round(total * passShare)
}

function countVisibleGridKeys(level: TranscriptGridLevelMetadata, bbox: BBox): number {
  let visibleCount = 0

  for (const key of level.gridKeys) {
    const tile = parseGridKey(key)

    if (tile !== null && gridTileIntersectsBbox(tile, level.tileSizeMicrometers, bbox)) {
      visibleCount += 1
    }
  }

  return visibleCount
}

function parseGridKey(
  key: string | undefined,
): { readonly x: number; readonly y: number } | null {
  if (key === undefined) {
    return null
  }

  const [xText, yText] = key.split(',', 2)
  const x = Number(xText)
  const y = Number(yText)

  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return null
  }

  return { x, y }
}

function gridTileIntersectsBbox(
  tile: { readonly x: number; readonly y: number },
  tileSizeMicrometers: number,
  bbox: BBox,
): boolean {
  const minX = tile.x * tileSizeMicrometers
  const minY = tile.y * tileSizeMicrometers
  const maxX = minX + tileSizeMicrometers
  const maxY = minY + tileSizeMicrometers

  return minX <= bbox.maxX && maxX >= bbox.minX && minY <= bbox.maxY && maxY >= bbox.minY
}

// Density for the selected genes from density/gene: a CSR matrix over 10 µm
// cells with one pointer per (gene, row), gene by gene, so
// indptr[gene * rows + row] starts that gene's row. Each gene is read whole
// once and kept. A request whose new genes span more than
// TRANSCRIPT_GENE_DENSITY_CHUNK_LIMIT data chunks reads nothing.
async function transcriptZarrSelectedGeneDensity(
  densityGene: TranscriptDensityGeneMetadata,
  bbox: BBox,
  options: {
    readonly maxBins: number
    readonly selectedFeatureNames: readonly string[]
    readonly signal?: AbortSignal
  },
): Promise<SelectedGeneDensity> {
  const densityLevel = transcriptDensityLevelForBbox(
    bbox,
    'density',
    options.maxBins,
    nativeDensityBaseBinSize(densityGene),
  )
  const genes = selectedGeneIndexes(densityGene.geneNames, options.selectedFeatureNames)
  const missing = genes.filter((gene) => !densityGene.geneCache.genes.has(gene.index))

  if (missing.length > 0) {
    const indptr = await readDensityGeneIndptr(densityGene)
    throwIfAborted(options.signal)
    const ranges = missing.map((gene) => ({
      geneIndex: gene.index,
      start: indptr[gene.index * densityGene.rows] ?? 0,
      end: indptr[(gene.index + 1) * densityGene.rows] ?? 0,
    }))
    const chunkCount = densityGeneChunkCount(
      ranges,
      densityGeneDataChunkSize(densityGene),
    )

    if (chunkCount > TRANSCRIPT_GENE_DENSITY_CHUNK_LIMIT) {
      return {
        kind: 'over-budget',
        chunkCount,
        level: densityLevel.level,
        tileSizeMicrometers: densityLevel.tileSizeMicrometers,
      }
    }

    const dataChunkCache: DensityGeneDataChunkCache = new Map()
    await prefetchDensityGeneDataChunks(
      densityGene,
      ranges,
      dataChunkCache,
      options.signal,
    )

    for (const range of ranges) {
      throwIfAborted(options.signal)
      storeDensityGene(
        densityGene.geneCache,
        range.geneIndex,
        await readDensityGeneCounts(densityGene, indptr, range, dataChunkCache),
      )
    }
  }

  markDensityGenesUsed(
    densityGene.geneCache,
    genes.map((gene) => gene.index),
  )

  // densityLevel fits maxBins even if every square in the box had
  // transcripts. Squares outside the tissue stay empty, so as with the grids
  // pyramid, use the finest level whose occupied squares fit.
  let level = densityLevel
  let density = selectedGeneDensityBins(densityGene, bbox, genes, level)

  while (level.level > 0) {
    const finerLevel = {
      level: level.level - 1,
      tileSizeMicrometers: level.tileSizeMicrometers / 2,
    }
    const finer = selectedGeneDensityBins(densityGene, bbox, genes, finerLevel)

    if (finer.bins.length > options.maxBins) {
      break
    }

    level = finerLevel
    density = finer
  }

  return {
    kind: 'bins',
    level: level.level,
    tileSizeMicrometers: level.tileSizeMicrometers,
    scaleMax: selectedGeneDensityScaleMax(densityGene, genes, level.tileSizeMicrometers),
    ...density,
  }
}

// The largest square on the whole slide at this size, so that, as with the
// grids pyramid, colours do not change while panning.
function selectedGeneDensityScaleMax(
  densityGene: TranscriptDensityGeneMetadata,
  genes: readonly { readonly index: number }[],
  tileSizeMicrometers: number,
): number {
  const scaleMaxes = densityGene.geneCache.scaleMaxes
  const key = `${tileSizeMicrometers}:${genes
    .map((gene) => gene.index)
    .sort((left, right) => left - right)
    .join(',')}`
  const cached = scaleMaxes.get(key)

  if (cached !== undefined) {
    return cached
  }

  const counts = new Map<number, number>()
  const binsPerRow = Math.ceil(
    (densityGene.originX + densityGene.cols * densityGene.gridSizeX) /
      tileSizeMicrometers,
  )
  let scaleMax = 1

  for (const gene of genes) {
    const geneCounts = densityGene.geneCache.genes.get(gene.index)

    if (geneCounts === undefined) {
      continue
    }

    for (let row = 0; row < densityGene.rows; row += 1) {
      const y = densityGene.originY + (row + 0.5) * densityGene.gridSizeY
      const binY = Math.floor(y / tileSizeMicrometers)
      const end = geneCounts.rowStarts[row + 1] ?? 0

      for (let index = geneCounts.rowStarts[row] ?? end; index < end; index += 1) {
        const x =
          densityGene.originX +
          ((geneCounts.cols[index] ?? 0) + 0.5) * densityGene.gridSizeX
        const key = binY * binsPerRow + Math.floor(x / tileSizeMicrometers)
        const count = (counts.get(key) ?? 0) + (geneCounts.counts[index] ?? 0)
        counts.set(key, count)
        scaleMax = Math.max(scaleMax, count)
      }
    }
  }

  if (scaleMaxes.size >= 64) {
    scaleMaxes.clear()
  }

  scaleMaxes.set(key, scaleMax)
  return scaleMax
}

export function transcriptDensityLevelForBbox(
  bbox: BBox,
  _mode: 'density',
  maxBins: number,
  baseBinSizeMicrometers = TRANSCRIPT_GRID_BASE_SIZE_MICROMETERS,
): { readonly level: number; readonly tileSizeMicrometers: number } {
  const normalizedMaxBins = Math.max(1, Math.floor(maxBins))
  const normalizedBaseBinSize = Math.max(1, baseBinSizeMicrometers)
  const maxLevel = 8

  for (let level = 0; level <= maxLevel; level += 1) {
    const tileSizeMicrometers = normalizedBaseBinSize * 2 ** level
    const xBins = Math.max(1, Math.ceil((bbox.maxX - bbox.minX) / tileSizeMicrometers))
    const yBins = Math.max(1, Math.ceil((bbox.maxY - bbox.minY) / tileSizeMicrometers))
    const visibleBins = xBins * yBins

    if (visibleBins <= normalizedMaxBins) {
      return { level, tileSizeMicrometers }
    }
  }

  return {
    level: maxLevel,
    tileSizeMicrometers: normalizedBaseBinSize * 2 ** maxLevel,
  }
}

function nativeDensityBaseBinSize(densityGene: TranscriptDensityGeneMetadata): number {
  return Math.max(densityGene.gridSizeX, densityGene.gridSizeY, 1)
}

function selectedGeneIndexes(
  geneNames: readonly string[],
  selectedFeatureNames: readonly string[],
): readonly { readonly index: number; readonly name: string }[] {
  const indexByUpperName = new Map<string, number>()

  for (let index = 0; index < geneNames.length; index += 1) {
    const geneName = geneNames[index]

    if (geneName !== undefined) {
      indexByUpperName.set(geneName.toUpperCase(), index)
    }
  }

  return selectedFeatureNames.flatMap((featureName) => {
    const index = indexByUpperName.get(featureName.toUpperCase())
    const name = index === undefined ? undefined : geneNames[index]

    return index === undefined || name === undefined ? [] : [{ index, name }]
  })
}

function densityRowRangeForBbox(
  densityGene: TranscriptDensityGeneMetadata,
  bbox: BBox,
): { readonly start: number; readonly end: number } | null {
  return boundedDensityRange(
    bbox.minY,
    bbox.maxY,
    densityGene.originY,
    densityGene.gridSizeY,
    densityGene.rows,
  )
}

function densityColRangeForBbox(
  densityGene: TranscriptDensityGeneMetadata,
  bbox: BBox,
): { readonly start: number; readonly end: number } | null {
  return boundedDensityRange(
    bbox.minX,
    bbox.maxX,
    densityGene.originX,
    densityGene.gridSizeX,
    densityGene.cols,
  )
}

function boundedDensityRange(
  minValue: number,
  maxValue: number,
  origin: number,
  gridSize: number,
  size: number,
): { readonly start: number; readonly end: number } | null {
  if (!Number.isFinite(gridSize) || gridSize <= 0 || size <= 0) {
    return null
  }

  const start = Math.max(0, Math.floor((minValue - origin) / gridSize))
  const end = Math.min(size - 1, Math.floor((maxValue - origin) / gridSize))

  return end < start ? null : { start, end }
}

async function readDensityGeneIndptr(
  densityGene: TranscriptDensityGeneMetadata,
): Promise<Uint32Array> {
  if (densityGene.indptrDataPromise !== undefined) {
    return densityGene.indptrDataPromise
  }

  const promise = readWholeZarrArray(densityGene.indptr).then((matrix) => {
    if (!(matrix.data instanceof Uint32Array)) {
      throw new Error('transcripts.zarr.zip density/gene indptr must be uint32.')
    }

    return matrix.data
  })
  densityGene.indptrDataPromise = promise
  // A failed read is read again by the next request.
  promise.catch(() => {
    if (densityGene.indptrDataPromise === promise) {
      delete densityGene.indptrDataPromise
    }
  })

  return promise
}

function densityGeneChunkCount(
  ranges: readonly DensityGeneRange[],
  chunkSize: number,
): number {
  const chunkIndexes = new Set<number>()

  for (const range of ranges) {
    for (const chunkIndex of densityGeneDataChunkIndexes(
      range.start,
      range.end,
      chunkSize,
    )) {
      chunkIndexes.add(chunkIndex)
    }
  }

  return chunkIndexes.size
}

function storeDensityGene(
  cache: DensityGeneCache,
  geneIndex: number,
  counts: DensityGeneCounts,
): void {
  cache.entryCount += counts.cols.length - (cache.genes.get(geneIndex)?.cols.length ?? 0)
  cache.genes.set(geneIndex, counts)
}

// Marks the genes in use as the most recent, then drops the least recent
// others while the cache is over its limit.
function markDensityGenesUsed(
  cache: DensityGeneCache,
  geneIndexes: readonly number[],
): void {
  for (const geneIndex of geneIndexes) {
    const counts = cache.genes.get(geneIndex)

    if (counts !== undefined) {
      cache.genes.delete(geneIndex)
      cache.genes.set(geneIndex, counts)
    }
  }

  const inUse = new Set(geneIndexes)

  for (const [geneIndex, counts] of cache.genes) {
    if (cache.entryCount <= DENSITY_GENE_CACHE_ENTRY_LIMIT || inUse.has(geneIndex)) {
      break
    }

    cache.entryCount -= counts.cols.length
    cache.genes.delete(geneIndex)
  }
}

function selectedGeneDensityBins(
  densityGene: TranscriptDensityGeneMetadata,
  bbox: BBox,
  genes: readonly { readonly index: number; readonly name: string }[],
  densityLevel: { readonly level: number; readonly tileSizeMicrometers: number },
): {
  readonly bins: readonly TranscriptAggregateBin[]
  readonly visibleTranscriptCount: number
} {
  // The whole squares the view touches: a square cut by the view's edge
  // counts every cell in it, so its count does not change as the view pans.
  // The cells in view give the count in view.
  const squareSize = densityLevel.tileSizeMicrometers
  const minBinX = Math.floor(bbox.minX / squareSize)
  const maxBinX = Math.floor(bbox.maxX / squareSize)
  const minBinY = Math.floor(bbox.minY / squareSize)
  const maxBinY = Math.floor(bbox.maxY / squareSize)
  const squares: BBox = {
    minX: micrometers(minBinX * squareSize),
    maxX: micrometers((maxBinX + 1) * squareSize),
    minY: micrometers(minBinY * squareSize),
    maxY: micrometers((maxBinY + 1) * squareSize),
  }
  const rowRange = densityRowRangeForBbox(densityGene, squares)
  const colRange = densityColRangeForBbox(densityGene, squares)
  const viewRows = densityRowRangeForBbox(densityGene, bbox)
  const viewCols = densityColRangeForBbox(densityGene, bbox)
  const binMap: DensityBinMap = new Map()
  let visibleTranscriptCount = 0

  if (rowRange === null || colRange === null) {
    return { bins: [], visibleTranscriptCount }
  }

  for (const gene of genes) {
    const counts = densityGene.geneCache.genes.get(gene.index)

    if (counts === undefined) {
      continue
    }

    for (let row = rowRange.start; row <= rowRange.end; row += 1) {
      const y = densityGene.originY + (row + 0.5) * densityGene.gridSizeY
      const binY = Math.floor(y / squareSize)
      const end = counts.rowStarts[row + 1] ?? 0

      if (binY < minBinY || binY > maxBinY) {
        continue
      }

      const rowInView = viewRows !== null && row >= viewRows.start && row <= viewRows.end

      for (let index = counts.rowStarts[row] ?? end; index < end; index += 1) {
        const col = counts.cols[index] ?? -1
        const count = counts.counts[index] ?? 0

        if (col < colRange.start || col > colRange.end || count <= 0) {
          continue
        }

        const x = densityGene.originX + (col + 0.5) * densityGene.gridSizeX
        const binX = Math.floor(x / squareSize)

        if (binX < minBinX || binX > maxBinX) {
          continue
        }

        const key = `${binX},${binY}`
        let bin = binMap.get(key)

        if (bin === undefined) {
          bin = { binX, binY, count: 0, features: new Map() }
          binMap.set(key, bin)
        }

        bin.count += count
        addTranscriptFeatureTally(bin.features, gene.name, count, x, y)

        if (
          rowInView &&
          viewCols !== null &&
          col >= viewCols.start &&
          col <= viewCols.end
        ) {
          visibleTranscriptCount += count
        }
      }
    }
  }

  return {
    bins: densityBinMapToAggregateBins(
      binMap,
      densityLevel.level,
      densityLevel.tileSizeMicrometers,
    ),
    visibleTranscriptCount,
  }
}

async function prefetchDensityGeneDataChunks(
  densityGene: TranscriptDensityGeneMetadata,
  ranges: readonly DensityGeneRange[],
  dataChunkCache: DensityGeneDataChunkCache,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (ranges.length === 0) {
    return
  }

  const chunkSize = densityGeneDataChunkSize(densityGene)
  const chunkIndexes = new Set<number>()

  for (const range of ranges) {
    for (const chunkIndex of densityGeneDataChunkIndexes(
      range.start,
      range.end,
      chunkSize,
    )) {
      chunkIndexes.add(chunkIndex)
    }
  }

  const sortedChunkIndexes = [...chunkIndexes].sort((left, right) => left - right)
  const workerCount = Math.min(6, sortedChunkIndexes.length)
  let nextIndex = 0

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < sortedChunkIndexes.length) {
        throwIfAborted(signal)
        const chunkIndex = sortedChunkIndexes[nextIndex]
        nextIndex += 1

        if (chunkIndex !== undefined) {
          await readDensityGeneDataChunk(densityGene, chunkIndex, dataChunkCache)
        }
      }
    }),
  )
}

// Copies one gene's entries out of the data chunks they span, with its row
// starts relative to the first entry.
async function readDensityGeneCounts(
  densityGene: TranscriptDensityGeneMetadata,
  indptr: Uint32Array,
  range: DensityGeneRange,
  dataChunkCache: DensityGeneDataChunkCache,
): Promise<DensityGeneCounts> {
  const first = range.geneIndex * densityGene.rows
  const rowStarts = indptr
    .slice(first, first + densityGene.rows + 1)
    .map((pointer) => pointer - range.start)
  const length = range.end - range.start
  const chunkSize = densityGeneDataChunkSize(densityGene)
  let cols: NumericArray | null = null
  let counts: NumericArray | null = null

  for (const chunkIndex of densityGeneDataChunkIndexes(
    range.start,
    range.end,
    chunkSize,
  )) {
    const chunk = await readDensityGeneDataChunk(densityGene, chunkIndex, dataChunkCache)
    const localStart = Math.max(range.start, chunk.start)
    const localEnd = Math.min(range.end, chunk.start + chunk.data.length)
    cols ??= new (chunk.indices.constructor as NumericArrayConstructor)(length)
    counts ??= new (chunk.data.constructor as NumericArrayConstructor)(length)
    cols.set(
      chunk.indices.subarray(localStart - chunk.start, localEnd - chunk.start),
      localStart - range.start,
    )
    counts.set(
      chunk.data.subarray(localStart - chunk.start, localEnd - chunk.start),
      localStart - range.start,
    )
  }

  return {
    rowStarts,
    cols: cols ?? new Uint32Array(0),
    counts: counts ?? new Uint32Array(0),
  }
}

async function readDensityGeneDataChunk(
  densityGene: TranscriptDensityGeneMetadata,
  chunkIndex: number,
  cache: DensityGeneDataChunkCache,
): Promise<DensityGeneDataChunk> {
  const cached = cache.get(chunkIndex)

  if (cached !== undefined) {
    return cached
  }

  const chunkSize = densityGeneDataChunkSize(densityGene)
  const start = chunkIndex * chunkSize
  const dataLength = densityGene.data.shape[0] ?? 0
  const stop = Math.min(dataLength, start + chunkSize)
  const promise = Promise.all([
    zarr.get(densityGene.data, [{ start, stop, step: 1 }]),
    zarr.get(densityGene.indices, [{ start, stop, step: 1 }]),
  ]).then(([dataChunk, indicesChunk]) => {
    const dataResult = dataChunk as { readonly data: unknown }
    const indicesResult = indicesChunk as { readonly data: unknown }

    return {
      start,
      data: expectNumericArray(dataResult.data, densityGene.data.path),
      indices: expectNumericArray(indicesResult.data, densityGene.indices.path),
    }
  })

  cache.set(chunkIndex, promise)
  return promise
}

function densityGeneDataChunkSize(densityGene: TranscriptDensityGeneMetadata): number {
  return Math.max(1, densityGene.data.chunks[0] ?? 2_000_000)
}

function densityGeneDataChunkIndexes(
  start: number,
  end: number,
  chunkSize: number,
): readonly number[] {
  if (end <= start) {
    return []
  }

  const firstChunk = Math.floor(start / chunkSize)
  const lastChunk = Math.floor((end - 1) / chunkSize)
  const indexes: number[] = []

  for (let chunkIndex = firstChunk; chunkIndex <= lastChunk; chunkIndex += 1) {
    indexes.push(chunkIndex)
  }

  return indexes
}

function maxNumericValue(values: readonly number[]): number {
  let maxValue = 0

  for (const value of values) {
    if (Number.isFinite(value)) {
      maxValue = Math.max(maxValue, value)
    }
  }

  return Math.max(1, maxValue)
}

function densityBinMapToAggregateBins(
  binMap: DensityBinMap,
  level: number,
  binSizeMicrometers: number,
): readonly TranscriptAggregateBin[] {
  return [...binMap.entries()]
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([, bin]) => {
      const featureGroups = transcriptFeatureGroups(bin.features)
      const topFeatures = topTranscriptFeatures(
        featureGroups,
        TRANSCRIPT_DENSITY_FEATURE_SUMMARY_LIMIT,
      )

      return {
        id: `native-zarr-density:${level}:${bin.binX}:${bin.binY}`,
        source: 'native-zarr',
        glyphType: 'density',
        level,
        binX: bin.binX,
        binY: bin.binY,
        position: {
          x: micrometers((bin.binX + 0.5) * binSizeMicrometers),
          y: micrometers((bin.binY + 0.5) * binSizeMicrometers),
        },
        radiusMicrometers: binSizeMicrometers * 0.42,
        binSizeMicrometers,
        count: bin.count,
        selectedGeneCount: bin.count,
        ...(topFeatures.length === 0 ? {} : { topFeatures, featureGroups }),
      }
    })
}

function transcriptLodLevelFromBins(
  bins: readonly TranscriptAggregateBin[],
  level: number,
  gridSizeMicrometers: number,
): TranscriptLodLevel {
  return {
    level,
    gridSizeMicrometers,
    gridKeys: bins.map((bin) => `${bin.binX},${bin.binY}`),
    transcriptCounts: bins.map((bin) => bin.count),
  }
}

export function transcriptGroupsFromPoints(
  points: readonly TranscriptPoint[],
  limit: number,
): readonly TranscriptGroupSummary[] {
  const groups = new Map<
    string,
    {
      readonly featureName: string
      readonly fovName: string | null
      count: number
      qvTotal: number
    }
  >()

  for (const point of points) {
    const key = `${point.featureName}\u0000${point.fovName ?? ''}`
    let group = groups.get(key)

    if (group === undefined) {
      group = {
        featureName: point.featureName,
        fovName: point.fovName,
        count: 0,
        qvTotal: 0,
      }
      groups.set(key, group)
    }

    group.count += 1
    group.qvTotal += point.qv
  }

  return [...groups.values()]
    .sort((left, right) => right.count - left.count)
    .slice(0, Math.max(0, Math.floor(limit)))
    .map((group) => ({
      featureName: group.featureName,
      fovName: group.fovName,
      count: group.count,
      meanQv: group.qvTotal / group.count,
    }))
}

function cachedTranscriptZarrMetadata(url: string): Promise<TranscriptZarrMetadata> {
  const cached = transcriptZarrMetadataCache.get(url)

  if (cached !== undefined) {
    return cached
  }

  const promise = loadTranscriptZarrMetadata(url).catch((error: unknown) => {
    if (transcriptZarrMetadataCache.get(url) === promise) {
      transcriptZarrMetadataCache.delete(url)
    }

    throw error
  })

  transcriptZarrMetadataCache.set(url, promise)
  return promise
}

async function loadTranscriptZarrMetadata(url: string): Promise<TranscriptZarrMetadata> {
  const store = zipFileStoreAt(url)
  const root = await zarr.open(store, { kind: 'group' })
  const grids = await zarr.open(root.resolve('grids'), { kind: 'group' })
  const gridKeysByLevel = readNestedStringArrayAttribute(grids.attrs, 'grid_keys')
  const gridKeys = gridKeysByLevel[TRANSCRIPT_ZARR_EXACT_LEVEL] ?? []
  const densityGene = await loadDensityGeneMetadata(root)
  const numberRnas = readOptionalPositiveNumber(root.attrs, 'number_rnas')
  const geneNames = readStringArrayAttribute(root.attrs, 'gene_names')
  const geneIsGene = await loadGeneIsGene(root, geneNames)

  if (gridKeys.length === 0) {
    throw new Error('transcripts.zarr.zip does not expose exact transcript grid keys.')
  }

  return {
    root,
    grids,
    gridSize: readGridSize(grids.attrs),
    gridKeys,
    gridKeySet: new Set(gridKeys),
    gridLevels: readGridLevels(grids.attrs),
    densityGene,
    geneNames,
    geneIsGene,
    codewordGeneNames: readStringArrayAttribute(root.attrs, 'codeword_gene_names'),
    fovNames: readStringArrayAttribute(root.attrs, 'fov_names'),
    ...(numberRnas === undefined ? {} : { numberRnas }),
  }
}

// Selected-gene density, when the file has a usable `density/gene`. A read
// that fails is thrown, so that the metadata is read again later rather
// than kept as "no density/gene" for the session.
async function loadDensityGeneMetadata(
  root: zarr.Group<ZipFileStore>,
): Promise<TranscriptDensityGeneMetadata | null> {
  let opened
  try {
    opened = await Promise.all([
      zarr.open(root.resolve('density/gene'), { kind: 'group' }),
      openZarrArray(root, 'density/gene/data'),
      openZarrArray(root, 'density/gene/indices'),
      openZarrArray(root, 'density/gene/indptr'),
    ])
  } catch (error) {
    if (isZarrNodeMissing(error)) return null
    throw error
  }

  const [densityGene, data, indices, indptr] = opened

  try {
    const gridSize = readGridSizePair(densityGene.attrs, 'grid_size')
    const origin = readOrigin(densityGene.attrs)

    return {
      data,
      indices,
      indptr,
      rows: readPositiveIntegerAttribute(densityGene.attrs, 'rows'),
      cols: readPositiveIntegerAttribute(densityGene.attrs, 'cols'),
      gridSizeX: gridSize.x,
      gridSizeY: gridSize.y,
      originX: origin.x,
      originY: origin.y,
      geneNames: readStringArrayAttribute(densityGene.attrs, 'gene_names'),
      geneCache: { genes: new Map(), entryCount: 0, scaleMaxes: new Map() },
    }
  } catch {
    // Attributes the reader cannot use: the all-transcripts squares instead.
    return null
  }
}

function readGridLevels(
  attrs: Record<string, unknown>,
): readonly TranscriptGridLevelMetadata[] {
  const gridKeysByLevel = readNestedStringArrayAttribute(attrs, 'grid_keys')
  const countsByLevel = readNestedNumberArrayAttribute(attrs, 'grid_number_objects')
  const baseGridSize = readGridSize(attrs)
  const levels: TranscriptGridLevelMetadata[] = []
  const levelZeroTotal = sumNumbers(countsByLevel[0] ?? [])

  for (let level = 0; level < gridKeysByLevel.length; level += 1) {
    const gridKeys = gridKeysByLevel[level] ?? []
    const transcriptCounts = countsByLevel[level] ?? []

    if (gridKeys.length === 0 || transcriptCounts.length === 0) {
      continue
    }

    const sampledShare =
      levelZeroTotal > 0 ? sumNumbers(transcriptCounts) / levelZeroTotal : 1

    levels.push({
      level,
      tileSizeMicrometers: baseGridSize * 2 ** level,
      gridKeys,
      transcriptCounts,
      ...(sampledShare < 1 ? { sampledShare } : {}),
    })
  }

  return levels
}

function sumNumbers(values: readonly number[]): number {
  let total = 0

  for (const value of values) {
    total += value
  }

  return total
}

async function loadTranscriptTileArrays(
  root: zarr.Group<ZipFileStore>,
  tileKey: string,
  includeCodewordIdentity: boolean,
): Promise<TranscriptTileArrays> {
  const tilePath = `grids/${TRANSCRIPT_ZARR_EXACT_LEVEL}/${tileKey}`
  const [
    locationArray,
    geneIdentityArray,
    idArray,
    qualityScoreArray,
    validArray,
    codewordIdentityArray,
  ] = await Promise.all([
    openZarrArray(root, `${tilePath}/location`),
    openZarrArray(root, `${tilePath}/gene_identity`),
    openZarrArray(root, `${tilePath}/id`),
    openZarrArray(root, `${tilePath}/quality_score`),
    openOptionalZarrArray(root, `${tilePath}/valid`),
    includeCodewordIdentity
      ? openOptionalZarrArray(root, `${tilePath}/codeword_identity`)
      : Promise.resolve(null),
  ])
  const [location, geneIdentity, id, qualityScore, valid, codewordIdentity] =
    await Promise.all([
      readWholeZarrArray(locationArray),
      readWholeZarrArray(geneIdentityArray),
      readWholeZarrArray(idArray),
      readWholeZarrArray(qualityScoreArray),
      validArray === null ? Promise.resolve(null) : readWholeZarrArray(validArray),
      codewordIdentityArray === null
        ? Promise.resolve(null)
        : readWholeZarrArray(codewordIdentityArray),
    ])

  return {
    location,
    geneIdentity,
    id,
    qualityScore,
    ...(valid === null
      ? {}
      : {
          valid,
        }),
    ...(codewordIdentity === null
      ? {}
      : {
          codewordIdentity,
        }),
    rowCount: expectRowCount(location.shape),
  }
}

async function openZarrArray(root: zarr.Group<ZipFileStore>, path: string) {
  return zarr.open(root.resolve(path), { kind: 'array' })
}

// Null for an array the file does not have; a read that fails is thrown.
async function openOptionalZarrArray(root: zarr.Group<ZipFileStore>, path: string) {
  try {
    return await openZarrArray(root, path)
  } catch (error) {
    if (isZarrNodeMissing(error)) return null
    throw error
  }
}

// A node the store does not have, or whose metadata is not Zarr's, as
// zarrita reports them (by name: its classes are not exported).
function isZarrNodeMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'NotFoundError' || error.name === 'InvalidMetadataError')
  )
}

// gene_category's `is_gene` column, found by its name in the array's
// `column_names`, as 1 or 0 per entry of gene_names. Null where the file has
// no gene_category, no such column, or one not a row per gene.
async function loadGeneIsGene(
  root: zarr.Group<ZipFileStore>,
  geneNames: readonly string[],
): Promise<Uint8Array | null> {
  const array = await openOptionalZarrArray(root, 'gene_category')
  if (array === null) return null

  const columnNames = (array.attrs as Record<string, unknown>).column_names
  const column = Array.isArray(columnNames) ? columnNames.indexOf('is_gene') : -1
  if (column < 0 || array.shape.length !== 2 || array.shape[0] !== geneNames.length) {
    return null
  }

  const { data } = await getRows(array, 0, geneNames.length, column)
  return zeroOrOne(data, geneNames.length)
}

// A column of booleans (zarrita's BoolArray) or numbers, as 1 or 0.
function zeroOrOne(data: unknown, length: number): Uint8Array | null {
  if (ArrayBuffer.isView(data) && !(data instanceof DataView)) {
    const values = data as unknown as ArrayLike<number | bigint>
    return values.length === length
      ? Uint8Array.from({ length }, (_value, index) => (values[index] ? 1 : 0))
      : null
  }

  const bytes = data as {
    readonly buffer?: unknown
    readonly byteOffset?: unknown
    readonly byteLength?: unknown
  } | null
  if (
    bytes === null ||
    !(bytes.buffer instanceof ArrayBuffer) ||
    typeof bytes.byteOffset !== 'number' ||
    bytes.byteLength !== length
  ) {
    return null
  }

  return Uint8Array.from(
    new Uint8Array(bytes.buffer, bytes.byteOffset, length),
    (value) => (value === 0 ? 0 : 1),
  )
}

// A tile's arrays, which the Xenium demo stores column-major, [rows, 1 to 3]
// in chunks of 100,000 rows: getRows copies each column's run where zarrita
// copied one value at a time, 93-103 ms for a tile's 542,004 locations.
async function readWholeZarrArray(array: Awaited<ReturnType<typeof openZarrArray>>) {
  const chunk =
    array.shape.length === 1
      ? await zarr.get(array, [null])
      : await getRows(array, 0, array.shape[0] ?? 0)

  return {
    data: expectNumericArray(chunk.data, array.path),
    shape: chunk.shape,
    stride: expectNumericStride(chunk.stride, array.path),
  }
}

function featureNameFromCodeword(
  metadata: TranscriptZarrMetadata,
  arrays: TranscriptTileArrays,
  row: number,
): string | undefined {
  if (arrays.codewordIdentity === undefined) {
    return undefined
  }

  const codewordIndex = readMatrixValue(arrays.codewordIdentity, row, 0)

  if (
    !Number.isInteger(codewordIndex) ||
    codewordIndex < 0 ||
    codewordIndex === UNKNOWN_CODEWORD_INDEX
  ) {
    return undefined
  }

  return metadata.codewordGeneNames[codewordIndex] ?? `Codeword ${codewordIndex}`
}

function readMatrixValue(matrix: NumericMatrix, row: number, column: number): number {
  const rowStride = matrix.stride[0] ?? 1
  const columnStride = matrix.stride[1] ?? 1

  return matrix.data[row * rowStride + column * columnStride] ?? 0
}

function expectRowCount(shape: readonly number[]): number {
  const rowCount = shape[0]

  if (rowCount === undefined || !Number.isInteger(rowCount) || rowCount < 0) {
    throw new Error('transcripts.zarr.zip grid tile has an invalid row count.')
  }

  return rowCount
}

function readGridSize(attrs: Record<string, unknown>): number {
  const gridSize = attrs.grid_size

  if (!Array.isArray(gridSize) || typeof gridSize[0] !== 'number' || gridSize[0] <= 0) {
    throw new Error('transcripts.zarr.zip grids are missing grid_size metadata.')
  }

  return gridSize[0]
}

function readGridSizePair(
  attrs: Record<string, unknown>,
  key: string,
): { readonly x: number; readonly y: number } {
  const value = attrs[key]

  if (
    !Array.isArray(value) ||
    typeof value[0] !== 'number' ||
    typeof value[1] !== 'number' ||
    value[0] <= 0 ||
    value[1] <= 0
  ) {
    throw new Error(`transcripts.zarr.zip is missing ${key} metadata.`)
  }

  return { x: value[0], y: value[1] }
}

function readOrigin(attrs: Record<string, unknown>): {
  readonly x: number
  readonly y: number
} {
  const value = attrs.origin

  if (
    value === null ||
    typeof value !== 'object' ||
    typeof (value as { x?: unknown }).x !== 'number' ||
    typeof (value as { y?: unknown }).y !== 'number'
  ) {
    throw new Error('transcripts.zarr.zip density/gene is missing origin metadata.')
  }

  return {
    x: (value as { x: number }).x,
    y: (value as { y: number }).y,
  }
}

function readPositiveIntegerAttribute(
  attrs: Record<string, unknown>,
  key: string,
): number {
  const value = attrs[key]

  if (!Number.isInteger(value) || (value as number) <= 0) {
    throw new Error(`transcripts.zarr.zip is missing ${key} metadata.`)
  }

  return value as number
}

function readOptionalPositiveNumber(
  attrs: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = attrs[key]

  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

function readStringArrayAttribute(
  attrs: Record<string, unknown>,
  key: string,
): readonly string[] {
  const value = attrs[key]

  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`transcripts.zarr.zip is missing ${key} metadata.`)
  }

  return value
}

function readOptionalStringArrayAttribute(
  attrs: Record<string, unknown>,
  key: string,
): readonly string[] {
  const value = attrs[key]

  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : []
}

function readOptionalGeneCategoryAttribute(
  attrs: Record<string, unknown>,
  geneCount: number,
): readonly (string | undefined)[] {
  const categoryKeys = [
    'gene_category',
    'gene_categories',
    'feature_type',
    'feature_types',
    'category',
    'categories',
  ] as const

  for (const key of categoryKeys) {
    const categories = readOptionalStringArrayAttribute(attrs, key)

    if (categories.length === geneCount) {
      return categories
    }
  }

  return []
}

function readNestedNumberArrayAttribute(
  attrs: Record<string, unknown>,
  key: string,
): readonly (readonly number[])[] {
  const value = attrs[key]

  if (
    !Array.isArray(value) ||
    value.some(
      (level) =>
        !Array.isArray(level) ||
        level.some((item) => typeof item !== 'number' || !Number.isFinite(item)),
    )
  ) {
    throw new Error(`transcripts.zarr.zip is missing ${key} metadata.`)
  }

  return value
}

function readNestedStringArrayAttribute(
  attrs: Record<string, unknown>,
  key: string,
): readonly (readonly string[])[] {
  const value = attrs[key]

  if (
    !Array.isArray(value) ||
    value.some(
      (level) => !Array.isArray(level) || level.some((item) => typeof item !== 'string'),
    )
  ) {
    throw new Error(`transcripts.zarr.zip is missing ${key} metadata.`)
  }

  return value
}

function normalizeFeatureNames(featureNames: readonly string[]): readonly string[] {
  const names = new Set<string>()

  for (const featureName of featureNames) {
    const normalized = featureName.trim()

    if (normalized.length > 0) {
      names.add(normalized)
    }
  }

  return [...names].sort((left, right) => left.localeCompare(right))
}

function expectNumericArray(value: unknown, label: string): NumericArray {
  if (!ArrayBuffer.isView(value) || value instanceof DataView) {
    throw new Error(`Expected ${label} to be a numeric typed array.`)
  }

  return value as NumericArray
}

function expectNumericStride(value: unknown, label: string): readonly number[] {
  if (
    !Array.isArray(value) ||
    value.some((item) => !Number.isInteger(item) || item < 0)
  ) {
    throw new Error(`Expected ${label} to provide numeric Zarr strides.`)
  }

  return value
}

// A zipped store read through the app's fetch (zarrita's fromUrl reads with
// the page's), so a private bucket's zip is read with its credentials. Not
// kept in the byte-range cache, as before.
function zipFileStoreAt(url: string, signal?: AbortSignal): ZipFileStore {
  const fetcher: typeof fetch =
    signal === undefined
      ? datasetFetch
      : (input, init) => datasetFetch(input, { ...init, signal })

  return uncachedZipFileStore(url, fetcher)
}
