// Atera transcripts, read per selected gene. binned_transcripts.zarr.zip gives
// each gene's 5 µm counts (density and the viewport estimate);
// transcripts.zarr.zip gives exact points from each gene's rows in the
// visible tiles. See docs/modalities/atera.md.

import { ZipFileStore } from '@zarrita/storage'
import * as zarr from 'zarrita'
import { intToCellId } from '../data/cellid'
import { micrometers, type BBox, type DataPoint } from '../data/coords'
import type {
  TranscriptAggregateBin,
  TranscriptAggregateResult,
  TranscriptCapabilities,
  TranscriptPoint,
  TranscriptViewportResult,
} from '../data/transcriptOverlay'
import {
  addTranscriptFeatureTally,
  topTranscriptFeatures,
  transcriptFeatureGroups,
} from '../data/transcriptFeatureTally'
import { transcriptGroupsFromPoints } from '../data/transcriptZarr'
import { mapWithConcurrency } from '../utils/mapWithConcurrency'
import {
  aggregateAteraBinnedTiles,
  ateraDensityBinSize,
  ateraGeneIndexes,
  ateraTranscriptGridTilesForBbox,
  halfFloatToNumber,
  isAteraUnassignedCell,
  parseAteraTranscriptGrid,
  type AteraBinnedTile,
  type AteraDensityBin,
  type AteraTranscriptGrid,
  type AteraTranscriptGridTile,
} from './ateraFormat'
import { throwIfAborted } from '../utils/abort'
import type { RoiSelection } from '../data/roiSelection'
import {
  defaultTranscriptScanCache,
  type TranscriptScanCache,
  type TranscriptScanKey,
} from '../data/transcriptScanCache'
import type { ZipEntryPlace } from '../zarr/cachedZipStore'
import type { AteraScanArray } from '../workers/ateraScanMessages'
import {
  AteraTranscriptScan,
  type AteraScanPoolLike,
  type AteraScanTileInput,
} from './ateraTranscriptScan'

export interface AteraTranscriptFile {
  readonly url: string
  readonly label: string
}

export interface AteraTranscriptsOptions {
  readonly binned: () => Promise<AteraTranscriptFile>
  readonly transcripts: () => Promise<AteraTranscriptFile>
  readonly openZipStore: (url: string) => Promise<{
    readonly store: zarr.AsyncReadable
    // Where each file is in the zip, and the zip's version, for the
    // transcript scan.
    readonly entryPlace?: ((name: string) => ZipEntryPlace | undefined) | undefined
    readonly version?: (() => Promise<string>) | undefined
  }>
  // ATERA_QV_DENSITY_ROW_LIMIT by default.
  readonly qvDensityRowLimit?: number
  // Where scans are kept between visits; defaultTranscriptScanCache() when
  // left out, none when null.
  readonly scanCache?: TranscriptScanCache | null
  // The scan's decode workers; AteraScanPool when left out.
  readonly createScanPool?: () => AteraScanPoolLike
}

export interface AteraTranscriptAggregateOptions {
  readonly featureNames: readonly string[]
  readonly maxBins?: number
  // Squares count transcripts at this QV or above; QV 20 by default, the
  // binned store's threshold.
  readonly minQv?: number
  readonly signal?: AbortSignal
}

export interface AteraTranscriptViewportOptions {
  readonly featureNames: readonly string[]
  readonly pointLimit?: number
  readonly groupLimit?: number
  readonly minQv?: number
  // Keeps only points it accepts, before the point limit: an ROI lasso or a
  // cell outline inside `bbox`.
  readonly contains?: (point: DataPoint) => boolean
  readonly signal?: AbortSignal
}

type Store = zarr.AsyncReadable
type ZarrArray = zarr.Array<zarr.DataType, Store>
type ZarrChunk = zarr.Chunk<zarr.DataType>

interface BinnedStore {
  readonly store: Store
  readonly label: string
  readonly geneNames: readonly string[]
  readonly grid: AteraTranscriptGrid
}

interface BinnedGene {
  readonly name: string
  readonly root: zarr.Location<Store> | null
  readonly rows: number
  readonly cols: number
  readonly tileKeys: ReadonlySet<string>
  readonly tiles: Map<string, Promise<AteraBinnedTile>>
}

interface TranscriptStore {
  readonly root: zarr.Location<Store>
  // The zip's own store, whose .zarray files keep their float16 dtypes.
  readonly store: Store
  readonly url: string
  readonly entryPlace: ((name: string) => ZipEntryPlace | undefined) | undefined
  readonly version: (() => Promise<string>) | undefined
  readonly label: string
  readonly geneNames: readonly string[]
  readonly grid: AteraTranscriptGrid
  // Arrays whose float16 dtype is read as raw uint16 bits.
  readonly halfFloatArrays: ReadonlySet<string>
}

interface GeneRange {
  readonly tile: AteraTranscriptGridTile
  readonly gene: { readonly index: number; readonly name: string }
  readonly start: number
  readonly end: number
}

const DEFAULT_MAX_BINS = 1_500
const DEFAULT_POINT_LIMIT = 100_000
const DEFAULT_GROUP_LIMIT = 18
const DEFAULT_MIN_QV = 20
// binned_transcripts.zarr.zip counts QV ≥ 20 transcripts in 5 µm bins.
const BINNED_MIN_QV = 20
const BINNED_BIN_SIZE = 5
// Rows of transcripts.zarr.zip one QV density view may bin: about 28 MB of
// location and quality_score.
export const ATERA_QV_DENSITY_ROW_LIMIT = 2_000_000
const BINNED_GENE_CACHE_LIMIT = 32
// Selections whose scans, and the rows they kept, are kept.
const SCAN_CACHE_LIMIT = 3
const SCAN_CACHE_NAMESPACE = 'atera-scan'
const SCAN_ARRAYS = ['location', 'quality_score', 'cell_id', 'overlaps_nucleus'] as const
// A scan needs these; the others only add detail.
const REQUIRED_SCAN_ARRAYS: ReadonlySet<string> = new Set(['location', 'quality_score'])
const LOCATION_CACHE_LIMIT = 48
const READ_CONCURRENCY = 6
const DENSITY_FEATURE_SUMMARY_LIMIT = 4

export class AteraTranscripts {
  private readonly options: AteraTranscriptsOptions
  private binnedPromise: Promise<BinnedStore> | null = null
  private transcriptsPromise: Promise<TranscriptStore> | null = null
  private readonly binnedGenes = new Map<number, Promise<BinnedGene>>()
  private readonly tileArrays = new Map<string, Promise<ZarrArray>>()
  private readonly geneOffsets = new Map<string, Promise<ZarrChunk>>()
  private readonly locations = new Map<string, Promise<ZarrChunk>>()
  private readonly qualities = new Map<string, Promise<Float32Array>>()
  private readonly scans = new Map<string, Promise<AteraTranscriptScan>>()

  constructor(options: AteraTranscriptsOptions) {
    this.options = options
  }

  // Density and the exact-path estimate need the binned store; exact points
  // need transcripts.zarr.zip. Opening both here also reads their zip
  // directories ahead of the first request.
  async capabilities(): Promise<TranscriptCapabilities> {
    const [binned, transcripts] = await Promise.allSettled([
      this.binned(),
      this.transcripts(),
    ])

    return {
      rawParquet: false,
      nativeZarr: binned.status === 'fulfilled',
      geneRanges: transcripts.status === 'fulfilled',
      ...(binned.status === 'rejected'
        ? { nativeZarrError: errorMessage(binned.reason) }
        : {}),
      ...(transcripts.status === 'rejected'
        ? { geneRangesError: errorMessage(transcripts.reason) }
        : {}),
    }
  }

  // Density squares summing the selected genes, coarsened from 5 µm until the
  // box spans at most `maxBins` squares, and the selected-gene count in the
  // box. The binned store counts QV ≥ 20 transcripts; another `minQv` bins
  // the genes' rows from transcripts.zarr.zip instead, unless that is more
  // than ATERA_QV_DENSITY_ROW_LIMIT rows or the file cannot be opened, when
  // the QV ≥ 20 squares say so.
  async aggregates(
    bbox: BBox,
    options: AteraTranscriptAggregateOptions,
  ): Promise<TranscriptAggregateResult> {
    const minQv = options.minQv ?? BINNED_MIN_QV

    if (minQv === BINNED_MIN_QV) {
      return this.binnedAggregates(bbox, options)
    }

    // capabilities() reports such a run as density only, and the binned
    // squares still show (EXP-217). A failed open is not kept, so a later
    // view tries the file again.
    const unreadable = await this.transcripts().then(
      () => undefined,
      (error: unknown) => errorMessage(error),
    )
    throwIfAborted(options.signal)

    if (unreadable !== undefined) {
      return {
        ...(await this.binnedAggregates(bbox, options)),
        qvUnavailable: { minQv, reason: unreadable },
      }
    }

    const qvResult = await this.qvAggregates(bbox, options, minQv)

    if ('bins' in qvResult) {
      return qvResult
    }

    return {
      ...(await this.binnedAggregates(bbox, options)),
      qvOverBudget: {
        minQv,
        rowCount: qvResult.rowCount,
        rowLimit: this.qvDensityRowLimit(),
      },
    }
  }

  private async binnedAggregates(
    bbox: BBox,
    options: AteraTranscriptAggregateOptions,
  ): Promise<TranscriptAggregateResult> {
    const binned = await this.binned()
    throwIfAborted(options.signal)
    const genes = ateraGeneIndexes(binned.geneNames, options.featureNames)
    const openedGenes = await Promise.all(
      genes.map((gene) => this.binnedGene(binned, gene)),
    )
    throwIfAborted(options.signal)
    const nativeBinSize =
      binned.grid.tileSize / Math.max(1, openedGenes.find(hasTiles)?.cols ?? 1)
    const { level, binSize } = ateraDensityBinSize(
      bbox,
      nativeBinSize,
      options.maxBins ?? DEFAULT_MAX_BINS,
    )
    const tiles = ateraTranscriptGridTilesForBbox(binned.grid, coveredBox(bbox, binSize))
    const geneTiles = await Promise.all(
      openedGenes.map(async (gene) => ({
        name: gene.name,
        tiles: await Promise.all(
          tiles
            .filter((tile) => gene.tileKeys.has(tile.key))
            .map((tile) => this.binnedTile(gene, tile)),
        ),
      })),
    )
    throwIfAborted(options.signal)
    const { bins, visibleCount } = aggregateAteraBinnedTiles({
      genes: geneTiles,
      grid: binned.grid,
      bbox,
      binSize,
    })

    return densityResult(bins, {
      level,
      binSize,
      genes,
      visibleCount,
      sourceFile: binned.label,
      minQv: BINNED_MIN_QV,
    })
  }

  // The selected genes' rows in the tiles under the squares, binned by
  // location after the QV filter; only the row count when there are more
  // rows than one view may bin.
  private async qvAggregates(
    bbox: BBox,
    options: AteraTranscriptAggregateOptions,
    minQv: number,
  ): Promise<TranscriptAggregateResult | { readonly rowCount: number }> {
    const transcripts = await this.transcripts()
    throwIfAborted(options.signal)
    const genes = ateraGeneIndexes(transcripts.geneNames, options.featureNames)
    const { level, binSize } = ateraDensityBinSize(
      bbox,
      BINNED_BIN_SIZE,
      options.maxBins ?? DEFAULT_MAX_BINS,
    )
    const ranges = await this.geneRanges(transcripts, coveredBox(bbox, binSize), genes)
    throwIfAborted(options.signal)
    const rowCount = ranges.reduce((total, range) => total + range.end - range.start, 0)

    if (rowCount > this.qvDensityRowLimit()) {
      return { rowCount }
    }

    const minBinX = Math.floor(bbox.minX / binSize)
    const maxBinX = Math.floor(bbox.maxX / binSize)
    const minBinY = Math.floor(bbox.minY / binSize)
    const maxBinY = Math.floor(bbox.maxY / binSize)
    const bins = new Map<string, AteraDensityBin>()
    let visibleCount = 0

    await mapWithConcurrency(ranges, READ_CONCURRENCY, async (range) => {
      throwIfAborted(options.signal)
      const [location, qualities] = await Promise.all([
        this.geneLocations(transcripts, range),
        this.geneQualities(transcripts, range),
      ])

      for (let row = 0; row < range.end - range.start; row += 1) {
        if ((qualities[row] ?? 0) < minQv) {
          continue
        }

        const x = matrixValue(location, row, 0)
        const y = matrixValue(location, row, 1)
        const binX = Math.floor(x / binSize)
        const binY = Math.floor(y / binSize)

        if (binX < minBinX || binX > maxBinX || binY < minBinY || binY > maxBinY) {
          continue
        }

        if (x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY) {
          visibleCount += 1
        }

        const key = `${binX},${binY}`
        let bin = bins.get(key)

        if (bin === undefined) {
          bin = { binX, binY, count: 0, features: new Map() }
          bins.set(key, bin)
        }

        bin.count += 1
        addTranscriptFeatureTally(bin.features, range.gene.name, 1, x, y)
      }
    })
    throwIfAborted(options.signal)

    return densityResult(bins, {
      level,
      binSize,
      genes,
      visibleCount,
      sourceFile: transcripts.label,
      minQv,
    })
  }

  // Exact points for the selected genes. Rows within a gene are not sorted
  // spatially, so each gene's whole row range in each visible tile is read,
  // then filtered by box (and `contains`) and QV. Cell ids and nucleus overlap are read only
  // for the rows that remain. Over the point limit, the first `pointLimit`
  // points are returned, as the Xenium reader does.
  async viewport(
    bbox: BBox,
    options: AteraTranscriptViewportOptions,
  ): Promise<TranscriptViewportResult> {
    const transcripts = await this.transcripts()
    throwIfAborted(options.signal)
    const pointLimit = Math.max(1, Math.floor(options.pointLimit ?? DEFAULT_POINT_LIMIT))
    const minQv = options.minQv ?? DEFAULT_MIN_QV
    const genes = ateraGeneIndexes(transcripts.geneNames, options.featureNames)
    const ranges = await this.geneRanges(transcripts, bbox, genes)
    throwIfAborted(options.signal)

    const inBox = await mapWithConcurrency(ranges, READ_CONCURRENCY, async (range) => {
      throwIfAborted(options.signal)
      const location = await this.geneLocations(transcripts, range)
      const rows: number[] = []

      for (let row = 0; row < range.end - range.start; row += 1) {
        const x = matrixValue(location, row, 0)
        const y = matrixValue(location, row, 1)

        if (
          x >= bbox.minX &&
          x <= bbox.maxX &&
          y >= bbox.minY &&
          y <= bbox.maxY &&
          (options.contains === undefined ||
            options.contains({ x: micrometers(x), y: micrometers(y) }))
        ) {
          rows.push(row)
        }
      }

      return { range, location, rows }
    })
    throwIfAborted(options.signal)
    const qualified = await mapWithConcurrency(
      inBox.filter((entry) => entry.rows.length > 0),
      READ_CONCURRENCY,
      async (entry) => {
        throwIfAborted(options.signal)
        const span = rowSpan(entry.range, entry.rows)
        const qualities = await this.readColumn(
          transcripts,
          entry.range.tile,
          'quality_score',
          span,
        )
        const rows: number[] = []
        const qvs: number[] = []

        for (const row of entry.rows) {
          const qv = qualities[entry.range.start + row - span.start] ?? 0

          if (qv >= minQv) {
            rows.push(row)
            qvs.push(qv)
          }
        }

        return { ...entry, rows, qvs }
      },
    )
    throwIfAborted(options.signal)
    const pointCount = qualified.reduce((total, entry) => total + entry.rows.length, 0)
    const kept = keepFirstRows(qualified, pointLimit)

    const pointBatches = await mapWithConcurrency(
      kept,
      READ_CONCURRENCY,
      async ({ range, location, rows, qvs }) => {
        throwIfAborted(options.signal)
        const span = rowSpan(range, rows)
        const [cellIds, overlapsNucleus] = await Promise.all([
          this.readOptionalChunk(transcripts, range.tile, 'cell_id', span),
          this.readOptionalChunk(transcripts, range.tile, 'overlaps_nucleus', span),
        ])

        return rows.map((row, index): TranscriptPoint => {
          const spanRow = range.start + row - span.start
          const cellId =
            cellIds === null
              ? null
              : ateraCellId(
                  matrixValue(cellIds, spanRow, 0),
                  matrixValue(cellIds, spanRow, 1),
                )
          const overlaps =
            overlapsNucleus === null
              ? undefined
              : matrixValue(overlapsNucleus, spanRow, 0)

          return {
            id: `${range.tile.key}:${range.start + row}`,
            cellId,
            cellAssignment:
              cellIds === null ? 'unavailable' : cellId === null ? 'unassigned' : 'known',
            featureName: range.gene.name,
            fovName: null,
            position: {
              x: micrometers(matrixValue(location, row, 0)),
              y: micrometers(matrixValue(location, row, 1)),
            },
            zLocation: matrixValue(location, row, 2),
            qv: qvs[index] ?? 0,
            ...(overlaps === undefined ? {} : { overlapsNucleus: overlaps !== 0 }),
            isGene: true,
          }
        })
      },
    )
    throwIfAborted(options.signal)
    const points = pointBatches.flat()

    return {
      points,
      groups: transcriptGroupsFromPoints(
        points,
        options.groupLimit ?? DEFAULT_GROUP_LIMIT,
      ),
      hitPointLimit: pointCount > pointLimit,
    }
  }

  // Every gene's transcripts in a selection, read by streaming the tiles it
  // touches (ateraTranscriptScan.ts). The same selection gets the same scan,
  // so a scan stopped part-way goes on where it stopped and one done is not
  // read again; and since 2026-12-11 the same across visits, from what each
  // run kept when it stopped (transcriptScanCache.ts). `isGene` tells genes
  // from control probes and codewords.
  scan(
    selection: RoiSelection,
    isGene: (name: string) => boolean,
  ): Promise<AteraTranscriptScan> {
    const key = JSON.stringify(selection)
    const cached = this.scans.get(key)

    if (cached !== undefined) {
      this.scans.delete(key)
      this.scans.set(key, cached)
      return cached
    }

    const promise = this.planScan(selection, isGene).catch((error: unknown) => {
      this.scans.delete(key)
      throw error
    })
    this.scans.set(key, promise)

    while (this.scans.size > SCAN_CACHE_LIMIT) {
      const [oldest] = this.scans
      if (oldest === undefined) break
      this.scans.delete(oldest[0])
      void oldest[1].then(
        (scan) => {
          scan.dispose()
        },
        () => undefined,
      )
    }

    return promise
  }

  private async planScan(
    selection: RoiSelection,
    isGene: (name: string) => boolean,
  ): Promise<AteraTranscriptScan> {
    const transcripts = await this.transcripts()
    const { entryPlace } = transcripts

    if (entryPlace === undefined) {
      throw new Error(
        `${transcripts.label} cannot be scanned: its zip directory is not readable.`,
      )
    }

    const tiles = await Promise.all(
      ateraTranscriptGridTilesForBbox(transcripts.grid, selection.bbox).map(
        async (tile): Promise<AteraScanTileInput> => {
          const [offsets, ...arrays] = await Promise.all([
            this.tileGeneOffsets(transcripts, tile),
            ...SCAN_ARRAYS.map((name) => this.scanArray(transcripts, tile, name)),
          ])

          return {
            key: tile.key,
            rowCount: arrays[0]?.array.rowCount ?? 0,
            // [start, end) per gene, whatever the chunk's order.
            geneOffsets: Uint32Array.from(
              { length: (offsets.shape[0] ?? 0) * 2 },
              (_value, index) => matrixValue(offsets, index >> 1, index & 1),
            ),
            arrays: Object.fromEntries(
              arrays.flatMap((entry) =>
                entry === null ? [] : [[entry.array.name, entry.array]],
              ),
            ),
            dimensionSeparators: Object.fromEntries(
              arrays.flatMap((entry) =>
                entry === null ? [] : [[entry.array.name, entry.separator]],
              ),
            ),
          }
        },
      ),
    )

    const cacheKey = await this.scanCacheKey(transcripts, selection)
    const scan = new AteraTranscriptScan({
      url: transcripts.url,
      label: transcripts.label,
      selection,
      tiles,
      entryPlace,
      geneNames: transcripts.geneNames,
      isGene,
      ...(this.options.createScanPool === undefined
        ? {}
        : { createPool: this.options.createScanPool }),
      ...(cacheKey === null
        ? {}
        : {
            onStopped: (stopped: AteraTranscriptScan) => {
              const bytes = stopped.snapshot()
              // A full or blocked store keeps nothing; the scan stands.
              if (bytes !== null) void cacheKey.cache.write(cacheKey.key, bytes)
            },
          }),
    })
    const kept = await cacheKey?.cache.read(cacheKey.key).catch(() => null)
    if (kept !== undefined && kept !== null) scan.restore(kept)
    return scan
  }

  // Where the selection's scan is kept between visits: under the zip's
  // address and version. Null where there is no store, or no version to
  // tell a file overwritten in place from the one scanned.
  private async scanCacheKey(
    transcripts: TranscriptStore,
    selection: RoiSelection,
  ): Promise<{
    readonly cache: TranscriptScanCache
    readonly key: TranscriptScanKey
  } | null> {
    const cache =
      this.options.scanCache === undefined
        ? defaultTranscriptScanCache()
        : this.options.scanCache
    if (cache === null || transcripts.version === undefined) return null

    const version = await transcripts.version().catch(() => '')
    if (version === '') return null

    return {
      cache,
      key: {
        namespace: SCAN_CACHE_NAMESPACE,
        url: transcripts.url,
        version,
        selection: JSON.stringify(selection),
      },
    }
  }

  // A tile array's .zarray, from the zip itself: the store the readers use
  // rewrites float16 dtypes.
  private async scanArray(
    transcripts: TranscriptStore,
    tile: AteraTranscriptGridTile,
    name: (typeof SCAN_ARRAYS)[number],
  ): Promise<{ readonly array: AteraScanArray; readonly separator: string } | null> {
    const path = `grid/${tile.key}/${name}/.zarray`
    const bytes = await transcripts.store.get(`/${path}`)

    if (bytes === undefined) {
      if (REQUIRED_SCAN_ARRAYS.has(name)) {
        throw new Error(`${transcripts.label} has no ${path}.`)
      }
      return null
    }

    return parseScanArray(
      name,
      JSON.parse(new TextDecoder().decode(bytes)) as unknown,
      `${transcripts.label} ${path}`,
    )
  }

  private binned(): Promise<BinnedStore> {
    if (this.binnedPromise === null) {
      this.binnedPromise = this.readBinned().catch((error: unknown) => {
        this.binnedPromise = null
        throw error
      })
    }

    return this.binnedPromise
  }

  private async readBinned(): Promise<BinnedStore> {
    const { url, label } = await this.options.binned()
    const { store } = await this.options.openZipStore(url)
    const group = await zarr.open.v2(zarr.root(store), { kind: 'group' })

    return {
      store,
      label,
      geneNames: stringArrayAttr(group.attrs.gene_names, `${label} gene_names`),
      grid: parseAteraTranscriptGrid(group.attrs, label),
    }
  }

  private binnedGene(
    binned: BinnedStore,
    gene: { readonly index: number; readonly name: string },
  ): Promise<BinnedGene> {
    const cached = this.binnedGenes.get(gene.index)

    if (cached !== undefined) {
      this.binnedGenes.delete(gene.index)
      this.binnedGenes.set(gene.index, cached)
      return cached
    }

    const promise = this.readBinnedGene(binned, gene).catch((error: unknown) => {
      this.binnedGenes.delete(gene.index)
      throw error
    })
    this.binnedGenes.set(gene.index, promise)
    evictOldest(this.binnedGenes, BINNED_GENE_CACHE_LIMIT)
    return promise
  }

  // Each gene is a zip stored inside the binned zip (`gene/<index>.zip`, about
  // 50–150 KB), read in one request and opened in memory. Genes without
  // transcripts have no entry.
  private async readBinnedGene(
    binned: BinnedStore,
    gene: { readonly index: number; readonly name: string },
  ): Promise<BinnedGene> {
    const bytes = await binned.store.get(`/gene/${gene.index}.zip`)

    if (bytes === undefined) {
      return {
        name: gene.name,
        root: null,
        rows: 0,
        cols: 0,
        tileKeys: new Set(),
        tiles: new Map(),
      }
    }

    const root = zarr.root(new ZipFileStore(new MemoryReader(bytes)))
    const grid = await zarr.open.v2(root.resolve('grid'), { kind: 'group' })
    const label = `${binned.label} gene/${gene.index}.zip`
    const rows = positiveInteger(grid.attrs.rows, `${label} rows`)
    const cols = positiveInteger(grid.attrs.cols, `${label} cols`)
    const tileKeys = parseAteraTranscriptGrid(
      { grid_size: binned.grid.tileSize, grid_keys: grid.attrs.grid_keys },
      label,
    ).tiles.map((tile) => tile.key)

    return {
      name: gene.name,
      root,
      rows,
      cols,
      tileKeys: new Set(tileKeys),
      tiles: new Map(),
    }
  }

  private binnedTile(
    gene: BinnedGene,
    tile: AteraTranscriptGridTile,
  ): Promise<AteraBinnedTile> {
    const cached = gene.tiles.get(tile.key)

    if (cached !== undefined) {
      return cached
    }

    const promise = this.readBinnedTile(gene, tile).catch((error: unknown) => {
      gene.tiles.delete(tile.key)
      throw error
    })
    gene.tiles.set(tile.key, promise)
    return promise
  }

  private async readBinnedTile(
    gene: BinnedGene,
    tile: AteraTranscriptGridTile,
  ): Promise<AteraBinnedTile> {
    const { root } = gene

    if (root === null) {
      throw new Error(`No binned transcripts for ${gene.name}.`)
    }

    const read = async (name: string) =>
      numericData(
        await zarr.get(
          await zarr.open.v2(root.resolve(`grid/${tile.key}/${name}`), { kind: 'array' }),
          [null],
        ),
      )
    const [indptr, indices, data] = await Promise.all([
      read('indptr'),
      read('indices'),
      read('data'),
    ])

    return {
      x: tile.x,
      y: tile.y,
      rows: gene.rows,
      cols: gene.cols,
      indptr,
      indices,
      data,
    }
  }

  private transcripts(): Promise<TranscriptStore> {
    if (this.transcriptsPromise === null) {
      this.transcriptsPromise = this.readTranscripts().catch((error: unknown) => {
        this.transcriptsPromise = null
        throw error
      })
    }

    return this.transcriptsPromise
  }

  private async readTranscripts(): Promise<TranscriptStore> {
    const { url, label } = await this.options.transcripts()
    const { store, entryPlace, version } = await this.options.openZipStore(url)
    const halfFloatArrays = new Set<string>()
    const root = zarr.root(float16AsUint16(store, halfFloatArrays))
    const [group, grid] = await Promise.all([
      zarr.open.v2(root, { kind: 'group' }),
      zarr.open.v2(root.resolve('grid'), { kind: 'group' }),
    ])

    return {
      root,
      store,
      url,
      entryPlace,
      version,
      label,
      geneNames: stringArrayAttr(group.attrs.gene_names, `${label} gene_names`),
      grid: parseAteraTranscriptGrid(grid.attrs, `${label} grid`),
      halfFloatArrays,
    }
  }

  private tileArray(
    transcripts: TranscriptStore,
    tile: AteraTranscriptGridTile,
    name: string,
  ): Promise<ZarrArray> {
    const key = `${tile.key}/${name}`
    const cached = this.tileArrays.get(key)

    if (cached !== undefined) {
      return cached
    }

    const promise = zarr.open
      .v2(transcripts.root.resolve(`grid/${tile.key}/${name}`), { kind: 'array' })
      .catch((error: unknown) => {
        this.tileArrays.delete(key)
        throw error
      })
    this.tileArrays.set(key, promise)
    return promise
  }

  private qvDensityRowLimit(): number {
    return this.options.qvDensityRowLimit ?? ATERA_QV_DENSITY_ROW_LIMIT
  }

  // Each gene's non-empty [start, end) rows in each tile the box touches.
  private async geneRanges(
    transcripts: TranscriptStore,
    bbox: BBox,
    genes: readonly GeneRange['gene'][],
  ): Promise<GeneRange[]> {
    const tiles = ateraTranscriptGridTilesForBbox(transcripts.grid, bbox)
    const offsets = await Promise.all(
      tiles.map((tile) => this.tileGeneOffsets(transcripts, tile)),
    )
    const ranges: GeneRange[] = []

    tiles.forEach((tile, tileIndex) => {
      const offset = offsets[tileIndex]

      for (const gene of genes) {
        const start = offset === undefined ? 0 : matrixValue(offset, gene.index, 0)
        const end = offset === undefined ? 0 : matrixValue(offset, gene.index, 1)

        if (end > start) {
          ranges.push({ tile, gene, start, end })
        }
      }
    })

    return ranges
  }

  // `gene_offset` [genes, 2]: each gene's [start, end) rows in the tile.
  private tileGeneOffsets(
    transcripts: TranscriptStore,
    tile: AteraTranscriptGridTile,
  ): Promise<ZarrChunk> {
    const cached = this.geneOffsets.get(tile.key)

    if (cached !== undefined) {
      return cached
    }

    const promise = this.tileArray(transcripts, tile, 'gene_offset')
      .then((array) => zarr.get(array, [null, null]))
      .catch((error: unknown) => {
        this.geneOffsets.delete(tile.key)
        throw error
      })
    this.geneOffsets.set(tile.key, promise)
    return promise
  }

  private geneLocations(
    transcripts: TranscriptStore,
    range: GeneRange,
  ): Promise<ZarrChunk> {
    const key = `${range.tile.key}/${range.gene.index}`
    const cached = this.locations.get(key)

    if (cached !== undefined) {
      this.locations.delete(key)
      this.locations.set(key, cached)
      return cached
    }

    const promise = this.tileArray(transcripts, range.tile, 'location')
      .then((array) => zarr.get(array, [zarr.slice(range.start, range.end), null]))
      .catch((error: unknown) => {
        this.locations.delete(key)
        throw error
      })
    this.locations.set(key, promise)
    evictOldest(this.locations, LOCATION_CACHE_LIMIT)
    return promise
  }

  // A gene range's `quality_score`, decoded once, for QV density.
  private geneQualities(
    transcripts: TranscriptStore,
    range: GeneRange,
  ): Promise<Float32Array> {
    const key = `${range.tile.key}/${range.gene.index}`
    const cached = this.qualities.get(key)

    if (cached !== undefined) {
      this.qualities.delete(key)
      this.qualities.set(key, cached)
      return cached
    }

    const promise = this.tileArray(transcripts, range.tile, 'quality_score')
      .then(async (array) => {
        const chunk = await zarr.get(array, [zarr.slice(range.start, range.end), 0])
        const values = numericData(chunk)
        const halfFloat = transcripts.halfFloatArrays.has(array.path)

        return Float32Array.from({ length: values.length }, (_value, index) => {
          const value = values[index] ?? 0
          return halfFloat ? halfFloatToNumber(value) : value
        })
      })
      .catch((error: unknown) => {
        this.qualities.delete(key)
        throw error
      })
    this.qualities.set(key, promise)
    evictOldest(this.qualities, LOCATION_CACHE_LIMIT)
    return promise
  }

  private async readColumn(
    transcripts: TranscriptStore,
    tile: AteraTranscriptGridTile,
    name: string,
    span: { readonly start: number; readonly end: number },
  ): Promise<readonly number[]> {
    const array = await this.tileArray(transcripts, tile, name)
    const chunk = await zarr.get(array, [zarr.slice(span.start, span.end), 0])
    const values = Array.from(numericData(chunk))

    return transcripts.halfFloatArrays.has(array.path)
      ? values.map(halfFloatToNumber)
      : values
  }

  // Cell ids and nucleus overlap enrich hover details; a store without them
  // still shows points.
  private async readOptionalChunk(
    transcripts: TranscriptStore,
    tile: AteraTranscriptGridTile,
    name: string,
    span: { readonly start: number; readonly end: number },
  ): Promise<ZarrChunk | null> {
    try {
      const array = await this.tileArray(transcripts, tile, name)
      return await zarr.get(array, [zarr.slice(span.start, span.end), null])
    } catch (error) {
      if (zarr.isZarritaError(error, 'NotFoundError')) {
        return null
      }

      throw error
    }
  }
}

// The first `limit` rows across entries, in entry order, dropping empty ones.
function keepFirstRows<Entry extends { readonly rows: number[]; readonly qvs: number[] }>(
  entries: readonly Entry[],
  limit: number,
): Entry[] {
  const kept: Entry[] = []
  let remaining = limit

  for (const entry of entries) {
    if (remaining <= 0) {
      break
    }

    if (entry.rows.length === 0) {
      continue
    }

    const count = Math.min(entry.rows.length, remaining)
    kept.push(
      count === entry.rows.length
        ? entry
        : { ...entry, rows: entry.rows.slice(0, count), qvs: entry.qvs.slice(0, count) },
    )
    remaining -= count
  }

  return kept
}

// Whole `binSize` squares covering the box, aligned to the origin.
function coveredBox(bbox: BBox, binSize: number): BBox {
  return {
    minX: micrometers(Math.floor(bbox.minX / binSize) * binSize),
    minY: micrometers(Math.floor(bbox.minY / binSize) * binSize),
    maxX: micrometers((Math.floor(bbox.maxX / binSize) + 1) * binSize),
    maxY: micrometers((Math.floor(bbox.maxY / binSize) + 1) * binSize),
  }
}

function densityResult(
  bins: ReadonlyMap<string, AteraDensityBin>,
  options: {
    readonly level: number
    readonly binSize: number
    readonly genes: readonly { readonly name: string }[]
    readonly visibleCount: number
    readonly sourceFile: string
    readonly minQv: number
  },
): TranscriptAggregateResult {
  const { level, binSize } = options
  const aggregateBins = [...bins.values()]
    .sort((left, right) => left.binY - right.binY || left.binX - right.binX)
    .map((bin) => densityBinToAggregateBin(bin, level, binSize))

  return {
    bins: aggregateBins,
    level: {
      level,
      gridSizeMicrometers: binSize,
      gridKeys: aggregateBins.map((bin) => `${bin.binX},${bin.binY}`),
      transcriptCounts: aggregateBins.map((bin) => bin.count),
    },
    source: 'native-zarr',
    selectedFeatureNames: options.genes.map((gene) => gene.name),
    scaleMax: Math.max(1, ...aggregateBins.map((bin) => bin.count)),
    visibleTranscriptCount: options.visibleCount,
    sourceFile: options.sourceFile,
    minQv: options.minQv,
  }
}

function densityBinToAggregateBin(
  bin: AteraDensityBin,
  level: number,
  binSize: number,
): TranscriptAggregateBin {
  const featureGroups = transcriptFeatureGroups(bin.features)
  const topFeatures = topTranscriptFeatures(featureGroups, DENSITY_FEATURE_SUMMARY_LIMIT)

  return {
    id: `atera-binned:${level}:${bin.binX}:${bin.binY}`,
    source: 'native-zarr',
    glyphType: 'density',
    level,
    binX: bin.binX,
    binY: bin.binY,
    position: {
      x: micrometers((bin.binX + 0.5) * binSize),
      y: micrometers((bin.binY + 0.5) * binSize),
    },
    radiusMicrometers: binSize * 0.42,
    binSizeMicrometers: binSize,
    count: bin.count,
    selectedGeneCount: bin.count,
    topFeatures,
    featureGroups,
  }
}

function ateraCellId(prefix: number, suffix: number): TranscriptPoint['cellId'] {
  return isAteraUnassignedCell(prefix, suffix) ? null : intToCellId(prefix, suffix)
}

function rowSpan(
  range: GeneRange,
  rows: readonly number[],
): { readonly start: number; readonly end: number } {
  return {
    start: range.start + (rows[0] ?? 0),
    end: range.start + (rows[rows.length - 1] ?? 0) + 1,
  }
}

// Element (row, column) of a 1D or 2D chunk, honouring C or F order.
function matrixValue(chunk: ZarrChunk, row: number, column: number): number {
  const [rowStride = 1, columnStride = 0] = chunk.stride
  return Number(
    (chunk.data as ArrayLike<number>)[row * rowStride + column * columnStride],
  )
}

function numericData(chunk: { readonly data: unknown }): ArrayLike<number> {
  const { data } = chunk

  if (data instanceof BigInt64Array || data instanceof BigUint64Array) {
    return Array.from(data, (value) => Number(value))
  }

  if (ArrayBuffer.isView(data) || Array.isArray(data)) {
    return data as ArrayLike<number>
  }

  throw new Error('Expected a numeric Zarr array.')
}

function hasTiles(gene: BinnedGene): boolean {
  return gene.root !== null
}

// The transcript store's float16 arrays (`quality_score`) are opened as
// uint16 and their bits decoded with halfFloatToNumber, since zarrita needs
// Float16Array for float16 and not every browser has it.
function float16AsUint16(store: Store, halfFloatArrays: Set<string>): Store {
  return {
    async get(key, options) {
      const bytes = await store.get(key, options)

      if (bytes === undefined || !key.endsWith('/.zarray')) {
        return bytes
      }

      const metadata: unknown = JSON.parse(new TextDecoder().decode(bytes))

      if (!isRecord(metadata) || metadata.dtype !== '<f2') {
        return bytes
      }

      halfFloatArrays.add(key.slice(0, -'/.zarray'.length))
      return new TextEncoder().encode(JSON.stringify({ ...metadata, dtype: '<u2' }))
    },
  }
}

class MemoryReader {
  constructor(private readonly bytes: Uint8Array) {}

  async getLength(): Promise<number> {
    return this.bytes.byteLength
  }

  async read(offset: number, size: number): Promise<Uint8Array<ArrayBuffer>> {
    return this.bytes.slice(offset, offset + size)
  }
}

function stringArrayAttr(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} is missing.`)
  }

  return value.map((item) => String(item))
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value
  }

  throw new Error(`${label} must be a positive integer.`)
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function evictOldest<Key, Value>(cache: Map<Key, Value>, limit: number): void {
  while (cache.size > limit) {
    const oldest = cache.keys().next()

    if (oldest.done === true) {
      return
    }

    cache.delete(oldest.value)
  }
}

// A .zarray the scan can read: rows chunked, every column in each chunk, no
// filters.
function parseScanArray(
  name: string,
  value: unknown,
  label: string,
): { readonly array: AteraScanArray; readonly separator: string } {
  const meta = isRecord(value) ? value : {}
  const shape = Array.isArray(meta.shape) ? meta.shape : []
  const chunks = Array.isArray(meta.chunks) ? meta.chunks : []
  const rowCount = shape[0]
  const columns = shape[1] ?? 1
  const chunkRows = chunks[0]
  const compressor = meta.compressor

  if (
    typeof rowCount !== 'number' ||
    typeof columns !== 'number' ||
    typeof chunkRows !== 'number' ||
    chunkRows <= 0 ||
    (chunks[1] ?? columns) !== columns ||
    typeof meta.dtype !== 'string' ||
    (meta.filters !== undefined && meta.filters !== null) ||
    (compressor !== null && !(isRecord(compressor) && typeof compressor.id === 'string'))
  ) {
    throw new Error(`${label} is not laid out as the transcript scan reads it.`)
  }

  return {
    array: {
      name,
      rowCount,
      columns,
      chunkRows,
      dtype: meta.dtype,
      order: meta.order === 'F' ? 'F' : 'C',
      compressor: compressor as AteraScanArray['compressor'],
    },
    separator: meta.dimension_separator === '/' ? '/' : '.',
  }
}
