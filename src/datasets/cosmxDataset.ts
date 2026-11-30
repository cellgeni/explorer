// NanoString / Bruker CosMx flat files. The count matrix and cell metadata are
// read into an in-memory AnnData table (counts in `/X`, cell centres in
// `obsm/spatial`, metadata in `obs`), so cells, genes, annotations, metadata
// tracks, ROI, and expression use the AnnData read paths. This class adds the
// cell outlines from the polygons file, the overview's transcript counts and
// cell areas, and the pixel size. Coordinates are global pixels times the
// pixel size, y negated. Transcripts and images are not read.

import { micrometers, type BBox } from '../data/coords'
import type {
  AnalysisEmbedding,
  AnalysisEmbeddingKind,
  AnalysisEmbeddingOption,
} from '../data/analysisEmbeddings'
import type {
  ContinuousCellMetadataTrack,
  ContinuousCellMetadataValue,
} from '../data/customAnnotations'
import type { CellFeatureMatrixReadOptions, GexResult } from '../data/gex'
import type { CellOverviewPoint } from '../data/hyparquetCells'
import {
  noGeneValuesLayerMessage,
  type GeneValuesRead,
  type GeneValuesReadEstimate,
} from '../data/geneValues'
import type { RoiSelectionInput } from '../data/roiSelection'
import { sharedLoadSlot } from '../utils/sharedLoad'
import type { AnnDataMemoryTable } from './annDataMemory'
import { AnnDataH5adDataset, type H5adLoadProgressReporter } from './h5adDataset'
import type { CosmxPixelSize, CosmxTable } from './cosmxFormat'
import { fileName } from './cosmxTableReader'
import { cosmxReadersInWorker, type CosmxReaders } from './cosmxTableWorker'
import type {
  DatasetMeta,
  ElementBatch,
  GeneExpressionBatch,
  GeneExpressionElement,
  SpatialDataset,
  SpatialElement,
  SpatialElementId,
  DatasetCell,
} from './spatialDataset'
import type { SpatialDataShapes } from './spatialDataShapes'
import { shapePolygonGeometry } from './shapeElementGeometry'
import type {
  Annotation,
  AnnotationGroupOption,
  LoadDatasetAnnotationsOptions,
} from '../data/annotation'

export interface CosmxFileUrls {
  readonly exprMat: string
  readonly metadata: string
  readonly polygons?: string
  readonly fovPositions?: string
}

export interface CosmxDatasetOptions {
  readonly baseUrl: string
  readonly files: CosmxFileUrls
  // The polygons file's size, when detection learned it.
  readonly polygonsByteLength?: number
  // A manifest's pixel size.
  readonly micronsPerPixel?: number
  readonly fetcher?: typeof fetch
  readonly onProgress?: H5adLoadProgressReporter
  // Replaced in tests.
  readonly readers?: CosmxReaders
}

// What the load found, for the debug log and notices.
export interface CosmxSummary {
  readonly cellCount: number
  readonly geneCount: number
  readonly fovCount: number
  readonly negativeProbeColumns: number
  readonly systemControlColumns: number
  readonly countsOnlyCells: number
  readonly metadataOnlyCells: number
  readonly emptyColumns: readonly string[]
  readonly pixelSize: CosmxPixelSize
  readonly polygons: {
    readonly fileName: string
    readonly byteLength?: number
  } | null
}

interface CosmxOverview {
  readonly points: readonly CellOverviewPoint[]
  readonly rowById: ReadonlyMap<string, number>
  readonly table: CosmxTable
}

// Cell outlines for the boundary layer; elements are built only for the cells
// a viewport request returns.
interface BoundaryIndex {
  readonly shapes: SpatialDataShapes
  // Kept shapes: table cells' outlines, and each one's cell name.
  readonly shapeIndexes: Uint32Array
  readonly ids: readonly string[]
  // minX, minY, maxX, maxY per kept shape, in µm.
  readonly bounds: Float64Array
}

export class CosmxDataset implements SpatialDataset<SpatialElementId> {
  readonly baseUrl: string
  private readonly files: CosmxFileUrls
  private readonly polygonsByteLength: number | undefined
  private readonly fetcher: typeof fetch | undefined
  private readonly onProgress: H5adLoadProgressReporter | undefined
  private readonly readers: CosmxReaders
  private readonly table: AnnDataH5adDataset
  // Filled when the table is read.
  private loaded: CosmxTable | null = null
  // Shared by every caller, and cancelled only once they all have.
  private readonly overviewLoad = sharedLoadSlot((signal) => this.readOverview(signal))
  private boundaryIndexPromise: Promise<BoundaryIndex> | null = null
  // Elements of the last viewport request by kept shape, reused by the next
  // so cells still in view keep the same objects.
  private boundaryElements: {
    readonly index: BoundaryIndex
    readonly byShape: ReadonlyMap<number, SpatialElement>
  } | null = null

  constructor(options: CosmxDatasetOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.files = options.files
    this.polygonsByteLength = options.polygonsByteLength
    this.fetcher = options.fetcher
    this.onProgress = options.onProgress
    this.readers = options.readers ?? cosmxReadersInWorker
    const { micronsPerPixel } = options

    this.table = new AnnDataH5adDataset({
      url: this.baseUrl,
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      memorySource: {
        label: 'CosMx flat files',
        load: async (onProgress, signal) => {
          const table = await this.readers.table({
            files: {
              exprMat: options.files.exprMat,
              metadata: options.files.metadata,
              ...(options.files.fovPositions === undefined
                ? {}
                : { fovPositions: options.files.fovPositions }),
            },
            ...(micronsPerPixel === undefined ? {} : { micronsPerPixel }),
            ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
            ...(onProgress === undefined ? {} : { onProgress }),
            ...(signal === undefined ? {} : { signal }),
          })
          this.loaded = table
          return cosmxAnnDataTable(table)
        },
      },
    })
  }

  // Drops what the dataset read, its cell table's arrays included (O19). A
  // later read opens what it needs again.
  dispose(): void {
    this.table.dispose()
    this.loaded = null
    this.overviewLoad.clear()
    this.boundaryIndexPromise = null
    this.boundaryElements = null
  }

  async meta(): Promise<DatasetMeta> {
    const tableMeta = await this.table.meta()
    const polygons = this.files.polygons
    const pixelSize = this.loaded?.pixelSize.micronsPerPixel ?? 1

    return {
      platform: 'cosmx',
      units: {
        dataUnit: 'micrometer',
        imageUnit: 'pixel',
        // Readouts in pixels show CosMx pixels.
        micrometersPerPixel: micrometers(pixelSize),
        origin: 'top-left',
        imageYAxis: 'down',
      },
      extent: tableMeta.extent,
      capabilities: { cellBoundaries: polygons !== undefined },
      ...(polygons === undefined
        ? {}
        : {
            segmentations: [
              {
                id: 'cell',
                kind: 'cell' as const,
                label: 'Cell boundaries',
                sourceKind: 'csv' as const,
                path: fileName(polygons),
              },
            ],
          }),
    }
  }

  // Reads the tables, then reports what they hold.
  async summary(options: { readonly signal?: AbortSignal } = {}): Promise<CosmxSummary> {
    const { table } = await this.overviewIndex(options.signal)
    const polygons = this.files.polygons

    return {
      cellCount: table.ids.length,
      geneCount: table.genes.length,
      fovCount: table.fovCount,
      negativeProbeColumns: table.negativeProbeColumns,
      systemControlColumns: table.systemControlColumns,
      countsOnlyCells: table.countsOnlyCells,
      metadataOnlyCells: table.metadataOnlyCells,
      emptyColumns: table.emptyColumns,
      pixelSize: table.pixelSize,
      polygons:
        polygons === undefined
          ? null
          : {
              fileName: fileName(polygons),
              ...(this.polygonsByteLength === undefined
                ? {}
                : { byteLength: this.polygonsByteLength }),
            },
    }
  }

  // Cell outlines in the box. The polygons file is read whole on the first
  // request.
  async elements(bbox: BBox): Promise<ElementBatch<SpatialElementId>> {
    if (this.files.polygons === undefined) {
      return { elements: [] }
    }

    const index = await this.boundaryIndex()
    const { bounds } = index
    const previous =
      this.boundaryElements?.index === index ? this.boundaryElements.byShape : new Map()
    const byShape = new Map<number, SpatialElement>()

    for (let kept = 0; kept < index.shapeIndexes.length; kept += 1) {
      const offset = kept * 4

      if (
        (bounds[offset] ?? 0) > bbox.maxX ||
        (bounds[offset + 1] ?? 0) > bbox.maxY ||
        (bounds[offset + 2] ?? 0) < bbox.minX ||
        (bounds[offset + 3] ?? 0) < bbox.minY
      ) {
        continue
      }

      byShape.set(kept, previous.get(kept) ?? boundaryElement(index, kept))
    }

    this.boundaryElements = { index, byShape }
    return { elements: Array.from(byShape.values()) }
  }

  async overview(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly CellOverviewPoint[]> {
    return (await this.overviewIndex(options.signal)).points
  }

  async matrix(ids: readonly SpatialElementId[]): Promise<GexResult<SpatialElementId>> {
    return this.table.matrix(ids)
  }

  async geneExpression(
    bbox: BBox,
    genes: readonly string[],
    options: CellFeatureMatrixReadOptions & {
      readonly limit?: number
      readonly sampleStride?: number
    } = {},
  ): Promise<GeneExpressionBatch> {
    const [batch, overview] = await Promise.all([
      this.table.geneExpression(bbox, genes, options),
      this.overviewIndex(),
    ])

    return {
      ...batch,
      elements: batch.elements.map((element): GeneExpressionElement =>
        withCellCounts(element, overview, element.id),
      ),
    }
  }

  async annotationGroups(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly AnnotationGroupOption[]> {
    return this.table.annotationGroups(options)
  }

  async annotations(
    options: LoadDatasetAnnotationsOptions = {},
  ): Promise<readonly Annotation<SpatialElementId>[]> {
    return this.table.annotations(options)
  }

  async metadataTracks(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly ContinuousCellMetadataTrack[]> {
    return this.table.metadataTracks(options)
  }

  async metadataTrackValues(
    trackId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly ContinuousCellMetadataValue[]> {
    return this.table.metadataTrackValues(trackId, options)
  }

  async embeddings(
    options: {
      readonly kind?: AnalysisEmbeddingKind
      readonly signal?: AbortSignal
    } = {},
  ): Promise<readonly AnalysisEmbedding[]> {
    return this.table.embeddings(options)
  }

  async embeddingOptions(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly AnalysisEmbeddingOption[]> {
    return this.table.embeddingOptions(options)
  }

  // Targets only: control columns are summed into their count tracks.
  async genePanel(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    return this.table.genePanel(options)
  }

  async geneAliases(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ReadonlyMap<string, string>> {
    return this.table.geneAliases(options)
  }

  async cellIds(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    return this.table.cellIds(options)
  }

  // The Plots panel reads the table, which is held in memory (plan 22-A).
  async geneValuesRowIds(): Promise<readonly string[]> {
    return this.table.geneValuesRowIds()
  }

  async estimateGeneValuesRead(
    genes: readonly string[],
    options: { readonly layer?: string | undefined } = {},
  ): Promise<GeneValuesReadEstimate> {
    return options.layer === undefined
      ? this.table.estimateGeneValuesRead(genes)
      : { kind: 'unavailable', reason: cosmxNoLayer(options.layer) }
  }

  async geneValues(
    genes: readonly string[],
    options: {
      readonly signal?: AbortSignal | undefined
      readonly layer?: string | undefined
    } = {},
  ): Promise<readonly GeneValuesRead[]> {
    const { layer, signal } = options

    return layer === undefined
      ? this.table.geneValues(genes, signal === undefined ? {} : { signal })
      : genes.map((gene) => ({ gene, error: cosmxNoLayer(layer) }))
  }

  // ROI cells, with the transcript counts and areas the ROI summary averages.
  async cells(
    selection: RoiSelectionInput,
    options: { readonly limit?: number } = {},
  ): Promise<readonly DatasetCell[]> {
    const [cells, overview] = await Promise.all([
      this.table.cells(selection, options),
      this.overviewIndex(),
    ])

    return cells.map((cell) => withCellCounts(cell, overview, cell.id))
  }

  async image(): Promise<null> {
    return null
  }

  private overviewIndex(signal?: AbortSignal): Promise<CosmxOverview> {
    return this.overviewLoad.wait(signal)
  }

  private async readOverview(signal: AbortSignal): Promise<CosmxOverview> {
    const [tablePoints, cellIds] = await Promise.all([
      this.table.overview({ signal }),
      this.table.cellIds({ signal }),
    ])
    const table = this.loaded

    if (table === null) {
      throw new Error('The CosMx table was released while its overview was read.')
    }

    const rowById = new Map<string, number>()

    cellIds.forEach((id, row) => {
      rowById.set(id, row)
    })

    const points = tablePoints.map((point) => {
      const row = point.cellId === undefined ? undefined : rowById.get(point.cellId)
      return row === undefined ? point : withRowCounts(point, table, row)
    })

    return { points, rowById, table }
  }

  private boundaryIndex(): Promise<BoundaryIndex> {
    if (this.boundaryIndexPromise === null) {
      this.boundaryIndexPromise = this.readBoundaryIndex().catch((error: unknown) => {
        this.boundaryIndexPromise = null
        throw error
      })
    }

    return this.boundaryIndexPromise
  }

  // One outline per table cell. Outlines of cells the table does not hold
  // are left out.
  private async readBoundaryIndex(): Promise<BoundaryIndex> {
    const url = this.files.polygons

    if (url === undefined) {
      throw new Error('This CosMx dataset has no polygons file.')
    }

    // The table gives the pixel size the outlines are scaled by.
    const overview = await this.overviewIndex()
    const { table } = overview
    this.onProgress?.(`CosMx ${fileName(url)} loading`)
    const shapes = await this.readers.polygons({
      url,
      micronsPerPixel: table.pixelSize.micronsPerPixel,
      ...(this.fetcher === undefined ? {} : { fetcher: this.fetcher }),
      ...(this.onProgress === undefined ? {} : { onProgress: this.onProgress }),
    })
    const rowByKey = new Map<number, number>()

    table.keys.forEach((key, row) => {
      rowByKey.set(key, row)
    })

    const shapeIndexes: number[] = []
    const ids: string[] = []
    const seen = new Set<number>()

    shapes.ids.forEach((id, index) => {
      const key = Number(id)
      const row = rowByKey.get(key)

      if (row !== undefined && !seen.has(key)) {
        seen.add(key)
        shapeIndexes.push(index)
        ids.push(table.ids[row] ?? id)
      }
    })

    if (shapeIndexes.length === 0 && shapes.ids.length > 0) {
      throw new Error(
        `None of the ${shapes.ids.length.toLocaleString()} outlines in ${fileName(
          url,
        )} belong to cells in the cell tables; the files may come from different runs.`,
      )
    }

    const bounds = new Float64Array(shapeIndexes.length * 4)

    shapeIndexes.forEach((shapeIndex, kept) => {
      bounds.set(shapes.bounds.subarray(shapeIndex * 4, shapeIndex * 4 + 4), kept * 4)
    })
    this.onProgress?.(
      `CosMx cell boundaries ready: ${shapeIndexes.length.toLocaleString()} cells${
        shapeIndexes.length < table.ids.length
          ? `; ${(table.ids.length - shapeIndexes.length).toLocaleString()} cells have no outline`
          : ''
      }`,
    )

    return { shapes, shapeIndexes: Uint32Array.from(shapeIndexes), ids, bounds }
  }
}

// The AnnData layout of a CosMx table: obs per cell, `/X` per target, and the
// cell centres in `obsm/spatial`.
export function cosmxAnnDataTable(table: CosmxTable): AnnDataMemoryTable {
  return {
    obsNames: table.ids,
    obs: table.obs,
    varNames: table.genes,
    X: { kind: 'csr', data: table.data, indices: table.indices, indptr: table.indptr },
    obsm: { spatial: { values: table.spatial, columns: 2 } },
  }
}

function withRowCounts<
  T extends { readonly transcriptCount?: number; readonly cellArea?: number },
>(value: T, table: CosmxTable, row: number): T {
  const count = table.transcriptCounts?.[row]
  const area = table.cellAreas?.[row]
  const hasCount = count !== undefined && Number.isFinite(count)
  const hasArea = area !== undefined && Number.isFinite(area)

  return !hasCount && !hasArea
    ? value
    : {
        ...value,
        ...(hasCount ? { transcriptCount: count } : {}),
        ...(hasArea ? { cellArea: area } : {}),
      }
}

function withCellCounts<
  T extends { readonly transcriptCount?: number; readonly cellArea?: number },
>(value: T, overview: CosmxOverview, id: string): T {
  const row = overview.rowById.get(id)
  return row === undefined ? value : withRowCounts(value, overview.table, row)
}

function boundaryElement(index: BoundaryIndex, kept: number): SpatialElement {
  const shapeIndex = index.shapeIndexes[kept] ?? 0

  return {
    id: index.ids[kept] ?? String(shapeIndex),
    geometry: shapePolygonGeometry(index.shapes, shapeIndex),
  }
}

function cosmxNoLayer(layer: string): string {
  return noGeneValuesLayerMessage('CosMx', 'the exprMat file', layer)
}
