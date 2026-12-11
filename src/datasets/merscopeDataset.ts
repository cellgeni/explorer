// Vizgen MERSCOPE region output. `cell_by_gene.csv` and `cell_metadata.csv`
// are read into an in-memory AnnData table (counts in `/X`, cell centres in
// `obsm/spatial`, metadata in `obs`), so cells, genes, annotations, metadata
// tracks, ROI, and expression use the AnnData read paths. This class adds the
// cell boundaries, from `cell_boundaries.parquet` or a vpt
// `<method>_micron_space.parquet`, the overview's transcript counts, and the
// transcripts, from `detected_transcripts.csv` read whole on first use.
// Coordinates are stage micrometres as written. The image comes from the
// `.vzg` zip, one stain and z plane at a time: each is a deflated pyramid of
// up to a few hundred MB, read whole.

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
import type { FallbackNotifier } from '../data/fallbackNotice'
import {
  noGeneValuesLayerMessage,
  type GeneValuesRead,
  type GeneValuesReadEstimate,
} from '../data/geneValues'
import type { ImagePyramidOpener } from '../data/imagePyramid'
import type { RoiSelectionInput } from '../data/roiSelection'
import type {
  TranscriptAggregateResult,
  TranscriptCapabilities,
  TranscriptViewportResult,
} from '../data/transcriptOverlay'
import { readZipDirectory, readZipEntry, type ZipDirectory } from '../data/zipArchive'
import { readZipEntryInWorker, type ZipEntryReader } from '../data/zipEntryWorker'
import { openTiff } from '../tiff/loader'
import { sharedLoadSlot } from '../utils/sharedLoad'
import type { AnnDataMemoryTable } from './annDataMemory'
import { AnnDataH5adDataset, type H5adLoadProgressReporter } from './h5adDataset'
import {
  MERSCOPE_BOUNDARY_ID_COLUMN,
  MERSCOPE_BOUNDARY_PLANE_COLUMN,
  MERSCOPE_TOTAL_COUNTS_COLUMN,
  MERSCOPE_TRANSCRIPT_COUNT_COLUMN,
  MERSCOPE_VZG_IMAGE_MANIFEST,
  MERSCOPE_VZG_TRANSFORM,
  merscopeMiddlePlane,
  merscopeVzgPyramidEntry,
  parseMerscopeImageManifest,
  parseMerscopeTransform,
  type MerscopeImagePlacement,
  type MerscopeTable,
} from './merscopeFormat'
import { fileName, type MerscopeTableReader } from './merscopeTableReader'
import { readMerscopeTableInWorker } from './merscopeTableWorker'
import type { MerscopeTranscriptsReader } from './merscopeTranscripts'
import { readMerscopeTranscriptsInWorker } from './merscopeTranscriptsWorker'
import type {
  DatasetMeta,
  ElementBatch,
  GeneExpressionBatch,
  GeneExpressionElement,
  ImageSource,
  SpatialDataset,
  SpatialElement,
  SpatialElementId,
  DatasetCell,
} from './spatialDataset'
import type {
  SpatialDataTranscriptAggregateOptions,
  SpatialDataTranscriptViewportOptions,
} from './spatialDataDataset'
import type { SpatialDataPoints } from './spatialDataPoints'
import {
  DEFAULT_TRANSCRIPT_GROUP_LIMIT,
  DEFAULT_TRANSCRIPT_MAX_BINS,
  DEFAULT_TRANSCRIPT_POINT_LIMIT,
  spatialDataPointsDensity,
  spatialDataPointsGridCounts,
  spatialDataPointsViewport,
} from './spatialDataPointsQuery'
import type { SpatialDataShapes, SpatialDataShapesReader } from './spatialDataShapes'
import { shapePolygonGeometry } from './shapeElementGeometry'
import { readSpatialDataShapesInWorker } from './spatialDataShapesWorker'
import { IDENTITY_AFFINE } from './spatialDataTransforms'
import type {
  Annotation,
  AnnotationGroupOption,
  LoadDatasetAnnotationsOptions,
} from '../data/annotation'

export interface MerscopeFileUrls {
  readonly cellByGene: string
  readonly cellMetadata: string
  readonly cellBoundaries?: string
  readonly detectedTranscripts?: string
  readonly vzg?: string
}

// A stain at one z plane.
export interface MerscopeImageChoice {
  readonly stain: string
  readonly z: number
}

// The images the `.vzg` holds, with each pyramid's size in the zip.
export interface MerscopeImageOptions {
  readonly fileName: string
  readonly stains: readonly {
    readonly stain: string
    readonly planes: readonly { readonly z: number; readonly byteLength: number }[]
  }[]
  // DAPI at the middle plane, else the first stain's middle plane.
  readonly defaultChoice: MerscopeImageChoice
  readonly placement: MerscopeImagePlacement
}

export interface MerscopeImageReadOptions {
  readonly signal?: AbortSignal
  // Compressed bytes received and the pyramid's size in the zip.
  readonly onProgress?: (received: number, total: number) => void
  readonly onFallback?: FallbackNotifier
}

export interface MerscopeDatasetOptions {
  readonly baseUrl: string
  readonly files: MerscopeFileUrls
  // The boundary file's size, when detection learned it.
  readonly cellBoundariesByteLength?: number
  // The transcripts file's size, when detection learned it.
  readonly detectedTranscriptsByteLength?: number
  readonly fetcher?: typeof fetch
  readonly onProgress?: H5adLoadProgressReporter
  // Replaced in tests.
  readonly readTable?: MerscopeTableReader
  readonly readShapes?: SpatialDataShapesReader
  readonly readTranscripts?: MerscopeTranscriptsReader
  readonly readZipEntry?: ZipEntryReader
  readonly openImage?: ImagePyramidOpener
}

// What the load found, for the debug log and notices.
export interface MerscopeSummary {
  readonly cellCount: number
  readonly geneCount: number
  readonly blankColumnCount: number
  readonly countsOnlyCells: number
  readonly metadataOnlyCells: number
  readonly emptyColumns: readonly string[]
  readonly cellBoundaries: {
    readonly fileName: string
    readonly byteLength?: number
  } | null
  readonly transcripts: {
    readonly fileName: string
    readonly byteLength?: number
  } | null
}

interface MerscopeOverview {
  readonly points: readonly CellOverviewPoint[]
  readonly rowById: ReadonlyMap<string, number>
  readonly transcriptCounts: ArrayLike<number> | null
}

// Cell outlines for the boundary layer; elements are built only for the cells
// a viewport request returns.
interface BoundaryIndex {
  readonly shapes: SpatialDataShapes
  // Kept shapes: table cells' outlines.
  readonly shapeIndexes: Uint32Array
  // minX, minY, maxX, maxY per kept shape, in µm.
  readonly bounds: Float64Array
}

interface TranscriptLayer {
  readonly label: string
  readonly points: SpatialDataPoints
  readonly gridCounts: TranscriptCapabilities['nativeZarrGridCounts']
}

const MERSCOPE_UNITS = {
  dataUnit: 'micrometer',
  imageUnit: 'pixel',
  micrometersPerPixel: micrometers(1),
  origin: 'top-left',
  imageYAxis: 'down',
} as const

export class MerscopeDataset implements SpatialDataset<SpatialElementId> {
  readonly baseUrl: string
  private readonly files: MerscopeFileUrls
  private readonly cellBoundariesByteLength: number | undefined
  private readonly detectedTranscriptsByteLength: number | undefined
  private readonly fetcher: typeof fetch | undefined
  private readonly onProgress: H5adLoadProgressReporter | undefined
  private readonly readShapes: SpatialDataShapesReader
  private readonly readTranscripts: MerscopeTranscriptsReader
  private readonly readEntry: ZipEntryReader
  private readonly openImage: ImagePyramidOpener
  private readonly table: AnnDataH5adDataset
  private vzgPromise: Promise<{
    readonly directory: ZipDirectory
    readonly options: MerscopeImageOptions
  } | null> | null = null
  // The last pyramid read, so reloading the dataset for the same image does
  // not download it again. One is kept: each is up to a few hundred MB.
  private lastPyramid: {
    readonly entry: string
    readonly bytes: Promise<Uint8Array<ArrayBuffer>>
  } | null = null
  // Filled when the table is read.
  private loaded: MerscopeTable | null = null
  // Shared by every caller, and cancelled only once they all have.
  private readonly overviewLoad = sharedLoadSlot((signal) => this.readOverview(signal))
  private boundaryIndexPromise: Promise<BoundaryIndex> | null = null
  private readonly transcriptsLoad = sharedLoadSlot((signal) =>
    this.readTranscriptLayer(signal),
  )
  // Elements of the last viewport request by kept shape, reused by the next
  // so cells still in view keep the same objects.
  private boundaryElements: {
    readonly index: BoundaryIndex
    readonly byShape: ReadonlyMap<number, SpatialElement>
  } | null = null

  constructor(options: MerscopeDatasetOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.files = options.files
    this.cellBoundariesByteLength = options.cellBoundariesByteLength
    this.detectedTranscriptsByteLength = options.detectedTranscriptsByteLength
    this.fetcher = options.fetcher
    this.onProgress = options.onProgress
    this.readShapes = options.readShapes ?? readSpatialDataShapesInWorker
    this.readTranscripts = options.readTranscripts ?? readMerscopeTranscriptsInWorker
    this.readEntry = options.readZipEntry ?? readZipEntryInWorker
    this.openImage = options.openImage ?? openTiff
    const readTable = options.readTable ?? readMerscopeTableInWorker

    this.table = new AnnDataH5adDataset({
      url: this.baseUrl,
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      memorySource: {
        label: 'MERSCOPE output',
        load: async (onProgress, signal) => {
          const table = await readTable({
            files: {
              cellByGene: options.files.cellByGene,
              cellMetadata: options.files.cellMetadata,
            },
            ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
            ...(onProgress === undefined ? {} : { onProgress }),
            ...(signal === undefined ? {} : { signal }),
          })
          this.loaded = table
          return merscopeAnnDataTable(table)
        },
      },
    })
  }

  // Drops what the dataset read, its cell table's arrays included (O19). A
  // later read opens what it needs again.
  dispose(): void {
    this.table.dispose()
    this.vzgPromise = null
    this.lastPyramid = null
    this.loaded = null
    this.overviewLoad.clear()
    this.boundaryIndexPromise = null
    this.boundaryElements = null
    this.transcriptsLoad.clear()
  }

  async meta(): Promise<DatasetMeta> {
    const tableMeta = await this.table.meta()
    const boundaries = this.files.cellBoundaries

    return {
      platform: 'merscope',
      units: MERSCOPE_UNITS,
      extent: tableMeta.extent,
      capabilities: { cellBoundaries: boundaries !== undefined },
      ...(boundaries === undefined
        ? {}
        : {
            segmentations: [
              {
                id: 'cell',
                kind: 'cell' as const,
                label: 'Cell boundaries',
                sourceKind: 'parquet' as const,
                path: fileName(boundaries),
              },
            ],
          }),
    }
  }

  // Reads the tables, then reports what they hold.
  async summary(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<MerscopeSummary> {
    const [cellIds, genes] = await Promise.all([
      this.table.cellIds(options),
      this.table.genePanel(options),
    ])
    const loaded = this.loaded
    const boundaries = this.files.cellBoundaries
    const transcripts = this.files.detectedTranscripts

    return {
      cellCount: cellIds.length,
      geneCount: genes.length,
      blankColumnCount: loaded?.blankColumnCount ?? 0,
      countsOnlyCells: loaded?.countsOnlyCells ?? 0,
      metadataOnlyCells: loaded?.metadataOnlyCells ?? 0,
      emptyColumns: loaded?.emptyColumns ?? [],
      cellBoundaries:
        boundaries === undefined
          ? null
          : {
              fileName: fileName(boundaries),
              ...(this.cellBoundariesByteLength === undefined
                ? {}
                : { byteLength: this.cellBoundariesByteLength }),
            },
      transcripts:
        transcripts === undefined
          ? null
          : {
              fileName: fileName(transcripts),
              ...(this.detectedTranscriptsByteLength === undefined
                ? {}
                : { byteLength: this.detectedTranscriptsByteLength }),
            },
    }
  }

  // The file the run's transcripts are read from, without reading it; null
  // for a run without detected_transcripts.csv.
  transcriptSourceName(): Promise<string | null> {
    const url = this.files.detectedTranscripts

    return Promise.resolve(url === undefined ? null : fileName(url))
  }

  // Transcripts come from detected_transcripts.csv, read whole on the first
  // call; a run without the file has none.
  async transcriptCapabilities(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<TranscriptCapabilities> {
    const layer = await this.transcriptsLoad.wait(options.signal)

    if (layer === null) {
      return {
        rawParquet: false,
        nativeZarr: false,
        rawParquetError: 'The run has no detected_transcripts.csv.',
      }
    }

    // Exact points and density squares both come from the file read whole.
    return {
      rawParquet: true,
      nativeZarr: true,
      ...(layer.gridCounts === undefined
        ? {}
        : { nativeZarrGridCounts: layer.gridCounts }),
      pointsElement: layer.label,
    }
  }

  async transcriptViewport(
    bbox: BBox,
    options: SpatialDataTranscriptViewportOptions,
  ): Promise<TranscriptViewportResult> {
    const layer = await this.transcriptsLoad.wait(options.signal)

    return layer === null
      ? { points: [], groups: [], hitPointLimit: false }
      : spatialDataPointsViewport(layer.points, bbox, {
          featureNames: options.featureNames,
          pointLimit: options.pointLimit ?? DEFAULT_TRANSCRIPT_POINT_LIMIT,
          groupLimit: options.groupLimit ?? DEFAULT_TRANSCRIPT_GROUP_LIMIT,
          ...(options.contains === undefined ? {} : { contains: options.contains }),
        })
  }

  async transcriptAggregates(
    bbox: BBox,
    options: SpatialDataTranscriptAggregateOptions,
  ): Promise<TranscriptAggregateResult> {
    const layer = await this.transcriptsLoad.wait(options.signal)

    if (layer === null) {
      throw new Error('The run has no detected_transcripts.csv to show as transcripts.')
    }

    return spatialDataPointsDensity(layer.points, bbox, {
      featureNames: options.featureNames,
      maxBins: options.maxBins ?? DEFAULT_TRANSCRIPT_MAX_BINS,
      sourceFile: layer.label,
    })
  }

  private async readTranscriptLayer(
    signal: AbortSignal,
  ): Promise<TranscriptLayer | null> {
    const url = this.files.detectedTranscripts

    if (url === undefined) {
      return null
    }

    const label = fileName(url)
    const points = await this.readTranscripts({
      url,
      ...(this.detectedTranscriptsByteLength === undefined
        ? {}
        : { byteLength: this.detectedTranscriptsByteLength }),
      ...(this.fetcher === undefined ? {} : { fetcher: this.fetcher }),
      signal,
    })

    return { label, points, gridCounts: spatialDataPointsGridCounts(points) }
  }

  // Cell outlines in the box. The boundary file is read whole on the first
  // request.
  async elements(bbox: BBox): Promise<ElementBatch<SpatialElementId>> {
    if (this.files.cellBoundaries === undefined) {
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
        withTranscriptCount(element, overview, element.id),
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

  // Genes only: Blank columns are summed into the `blank_count` track.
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
      : { kind: 'unavailable', reason: merscopeNoLayer(options.layer) }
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
      : genes.map((gene) => ({ gene, error: merscopeNoLayer(layer) }))
  }

  // ROI cells, with the transcript counts the ROI summary averages.
  async cells(
    selection: RoiSelectionInput,
    options: { readonly limit?: number } = {},
  ): Promise<readonly DatasetCell[]> {
    const [cells, overview] = await Promise.all([
      this.table.cells(selection, options),
      this.overviewIndex(),
    ])

    return cells.map((cell) => withTranscriptCount(cell, overview, cell.id))
  }

  // The default image (see imageOptions). The lifecycle asks for a stain and
  // plane with imageSource instead, so it can show the download's progress.
  async image(): Promise<ImageSource | null> {
    const options = await this.imageOptions()
    return options === null ? null : this.imageSource(options.defaultChoice)
  }

  // The stains and planes the `.vzg` holds, or null without one. Reads the
  // zip's directory, image manifest, and transform.
  async imageOptions(): Promise<MerscopeImageOptions | null> {
    return (await this.vzg())?.options ?? null
  }

  // One stain at one plane: its pyramid is read whole from the zip and
  // placed at the mosaic's stage position.
  async imageSource(
    choice: MerscopeImageChoice,
    options: MerscopeImageReadOptions = {},
  ): Promise<ImageSource> {
    const vzg = await this.vzg()
    const url = this.files.vzg

    if (vzg === null || url === undefined) {
      throw new Error('This MERSCOPE dataset has no .vzg image file.')
    }

    const entryName = merscopeVzgPyramidEntry(choice.stain, choice.z)
    const entry = vzg.directory.entries.get(entryName)

    if (entry === undefined) {
      throw new Error(`${fileName(url)} has no ${entryName}.`)
    }

    if (this.lastPyramid?.entry !== entryName) {
      const bytes = this.readEntry(url, entry, {
        ...(this.fetcher === undefined ? {} : { fetcher: this.fetcher }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      })
      this.lastPyramid = { entry: entryName, bytes }
      bytes.catch(() => {
        if (this.lastPyramid?.bytes === bytes) {
          this.lastPyramid = null
        }
      })
    }

    const bytes = await this.lastPyramid.bytes
    const { placement } = vzg.options
    const imageUrl = `${url}/${entryName}`
    const openOptions = {
      bytes,
      origin: { x: placement.originX, y: placement.originY },
      micrometersPerPixel: placement.micronsPerPixel,
      channelName: choice.stain,
    }
    const loader = await this.openImage(
      imageUrl,
      options.signal,
      options.onFallback,
      openOptions,
    )

    return {
      kind: 'pyramid',
      loader,
      openChannelLoader: (channelUrl, signal, onFallback) =>
        this.openImage(channelUrl, signal, onFallback, openOptions),
    }
  }

  private vzg(): Promise<{
    readonly directory: ZipDirectory
    readonly options: MerscopeImageOptions
  } | null> {
    if (this.vzgPromise === null) {
      this.vzgPromise = this.readVzg().catch((error: unknown) => {
        this.vzgPromise = null
        throw error
      })
    }

    return this.vzgPromise
  }

  private async readVzg(): Promise<{
    readonly directory: ZipDirectory
    readonly options: MerscopeImageOptions
  } | null> {
    const url = this.files.vzg

    if (url === undefined) {
      return null
    }

    const fetchOptions = this.fetcher === undefined ? {} : { fetcher: this.fetcher }
    const directory = await readZipDirectory(url, fetchOptions)
    const manifestEntry = directory.entries.get(MERSCOPE_VZG_IMAGE_MANIFEST)

    if (manifestEntry === undefined) {
      throw new Error(`${fileName(url)} has no ${MERSCOPE_VZG_IMAGE_MANIFEST}.`)
    }

    const transformEntry = directory.entries.get(MERSCOPE_VZG_TRANSFORM)
    const [manifestBytes, transformBytes] = await Promise.all([
      readZipEntry(url, manifestEntry, fetchOptions),
      transformEntry === undefined
        ? Promise.resolve(null)
        : readZipEntry(url, transformEntry, fetchOptions),
    ])
    const manifest = parseMerscopeImageManifest(
      JSON.parse(new TextDecoder().decode(manifestBytes)),
    )
    // The transform is exact; the manifest's bounding box is rounded.
    const placement =
      transformBytes === null
        ? manifest.placement
        : parseMerscopeTransform(new TextDecoder().decode(transformBytes))
    const stains = manifest.stains.flatMap(({ stain, planes }) => {
      const present = planes.flatMap((z) => {
        const entry = directory.entries.get(merscopeVzgPyramidEntry(stain, z))
        return entry === undefined ? [] : [{ z, byteLength: entry.compressedSize }]
      })

      return present.length === 0 ? [] : [{ stain, planes: present }]
    })
    const first = stains.find((option) => option.stain === 'DAPI') ?? stains[0]
    const z = merscopeMiddlePlane(first?.planes.map((plane) => plane.z) ?? [])

    if (first === undefined || z === undefined) {
      throw new Error(`${fileName(url)} holds no image pyramids.`)
    }

    this.onProgress?.(
      `MERSCOPE ${fileName(url)}: ${stains.length.toLocaleString()} stains, ${placement.micronsPerPixel} µm per pixel`,
    )

    return {
      directory,
      options: {
        fileName: fileName(url),
        stains,
        defaultChoice: { stain: first.stain, z },
        placement,
      },
    }
  }

  private overviewIndex(signal?: AbortSignal): Promise<MerscopeOverview> {
    return this.overviewLoad.wait(signal)
  }

  // Each cell's transcript count is the metadata's `transcript_count`, or the
  // sum of its gene counts when the metadata has none (the 2022 release).
  private async readOverview(signal: AbortSignal): Promise<MerscopeOverview> {
    const [tablePoints, cellIds, transcriptCount, totalCounts] = await Promise.all([
      this.table.overview({ signal }),
      this.table.cellIds({ signal }),
      this.table.numericObsColumn(MERSCOPE_TRANSCRIPT_COUNT_COLUMN, { signal }),
      this.table.numericObsColumn(MERSCOPE_TOTAL_COUNTS_COLUMN, { signal }),
    ])
    const transcriptCounts = transcriptCount ?? totalCounts
    const rowById = new Map<string, number>()

    cellIds.forEach((id, row) => {
      rowById.set(id, row)
    })

    const points = tablePoints.map((point) => {
      const row = point.cellId === undefined ? undefined : rowById.get(point.cellId)
      const count = row === undefined ? undefined : transcriptCounts?.[row]

      return count === undefined || !Number.isFinite(count)
        ? point
        : { ...point, transcriptCount: count }
    })

    return { points, rowById, transcriptCounts }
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

  // One outline per table cell, from the middle z plane. Outlines of cells
  // the table does not hold are left out.
  private async readBoundaryIndex(): Promise<BoundaryIndex> {
    const url = this.files.cellBoundaries

    if (url === undefined) {
      throw new Error('This MERSCOPE dataset has no cell boundary file.')
    }

    this.onProgress?.(`MERSCOPE ${fileName(url)} loading`)
    const [shapes, overview] = await Promise.all([
      this.readShapes({
        url,
        affine: IDENTITY_AFFINE,
        idColumn: MERSCOPE_BOUNDARY_ID_COLUMN,
        planeColumn: MERSCOPE_BOUNDARY_PLANE_COLUMN,
        wholeFile: true,
        ...(this.fetcher === undefined ? {} : { fetcher: this.fetcher }),
      }),
      this.overviewIndex(),
    ])
    const shapeIndexes: number[] = []
    const seen = new Set<string>()

    shapes.ids.forEach((id, index) => {
      if (overview.rowById.has(id) && !seen.has(id)) {
        seen.add(id)
        shapeIndexes.push(index)
      }
    })

    if (shapeIndexes.length === 0 && shapes.ids.length > 0) {
      throw new Error(
        `None of the ${shapes.ids.length.toLocaleString()} outlines in ${fileName(
          url,
        )} belong to cells in the cell tables; the files may come from different segmentations.`,
      )
    }

    const bounds = new Float64Array(shapeIndexes.length * 4)

    shapeIndexes.forEach((shapeIndex, kept) => {
      bounds.set(shapes.bounds.subarray(shapeIndex * 4, shapeIndex * 4 + 4), kept * 4)
    })
    this.onProgress?.(
      `MERSCOPE cell boundaries ready: ${shapeIndexes.length.toLocaleString()} cells${
        shapes.plane === undefined ? '' : ` at z plane ${shapes.plane}`
      }${
        shapeIndexes.length < overview.rowById.size
          ? `; ${(overview.rowById.size - shapeIndexes.length).toLocaleString()} cells have no outline`
          : ''
      }`,
    )

    return { shapes, shapeIndexes: Uint32Array.from(shapeIndexes), bounds }
  }
}

// The AnnData layout of a MERSCOPE table: obs per cell, `/X` per gene, and
// the cell centres in `obsm/spatial`, in µm.
export function merscopeAnnDataTable(table: MerscopeTable): AnnDataMemoryTable {
  return {
    obsNames: table.ids,
    obs: table.obs,
    varNames: table.genes,
    X: { kind: 'csr', data: table.data, indices: table.indices, indptr: table.indptr },
    obsm: { spatial: { values: table.spatial, columns: 2 } },
  }
}

function withTranscriptCount<T extends { readonly transcriptCount?: number }>(
  value: T,
  overview: MerscopeOverview,
  id: string,
): T {
  const row = overview.rowById.get(id)
  const count = row === undefined ? undefined : overview.transcriptCounts?.[row]

  return count === undefined || !Number.isFinite(count)
    ? value
    : { ...value, transcriptCount: count }
}

function boundaryElement(index: BoundaryIndex, kept: number): SpatialElement {
  const shapeIndex = index.shapeIndexes[kept] ?? 0

  return {
    id: index.shapes.ids[shapeIndex] ?? String(shapeIndex),
    geometry: shapePolygonGeometry(index.shapes, shapeIndex),
  }
}

function merscopeNoLayer(layer: string): string {
  return noGeneValuesLayerMessage('MERSCOPE', 'cell_by_gene.csv', layer)
}
