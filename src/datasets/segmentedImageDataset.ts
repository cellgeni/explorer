// An image whose imported segmentation is its cells (plan 34): each outline
// is a cell, and every fluorescence channel is measured under every cell at
// one pyramid level. The cells and their means are an AnnData table held in
// memory (X the means, obsm `spatial` the centroids, obs the classes), so
// cells, channels as genes, classes, ROI and the Plots and Cell Query panels
// use the AnnData read paths, as for MERSCOPE. The image is the image-only
// dataset's; the outlines are the segmentation's, named by the cells' IDs.

import type { BBox } from '../data/coords'
import type {
  AnalysisEmbedding,
  AnalysisEmbeddingKind,
  AnalysisEmbeddingOption,
} from '../data/analysisEmbeddings'
import type {
  Annotation,
  AnnotationGroupOption,
  LoadDatasetAnnotationsOptions,
} from '../data/annotation'
import {
  cellImageLevels,
  createCellImageTileMeasurer,
  defaultCellImageLevel,
  defaultOutlineLevel,
  planCellOutlineMeasurement,
  runCellImageMeasurement,
  CELL_IMAGE_REQUEST_SLOTS,
  type CellImageTileMeasurer,
  type CellTilePlan,
} from '../data/cellImageMeasurer'
import type {
  ContinuousCellMetadataTrack,
  ContinuousCellMetadataValue,
} from '../data/customAnnotations'
import {
  cellMeasurementKey,
  defaultCellMeasurementCache,
  fileVersion,
  pickedFileVersion,
  type CellMeasurementCache,
} from '../data/cellMeasurementCache'
import type { FallbackNotice } from '../data/fallbackNotice'
import type { CellFeatureMatrixReadOptions, GexResult } from '../data/gex'
import type { CellOverviewPoint } from '../data/hyparquetCells'
import type { GeneValuesRead, GeneValuesReadEstimate } from '../data/geneValues'
import type { ImagePyramidLoader, ImagePyramidOpener } from '../data/imagePyramid'
import { micrometersPerPixelY } from '../data/coords'
import {
  morphologyImageFromPyramidLoader,
  type MorphologyImageChannel,
} from '../data/morphologyImage'
import type { RoiSelectionInput } from '../data/roiSelection'
import { TileRequestSlots } from '../tiff/tileRequestScheduler'
import type { AnnDataMemoryColumn, AnnDataMemoryTable } from './annDataMemory'
import { AnnDataH5adDataset, type H5adLoadProgressReporter } from './h5adDataset'
import { ImageOnlyDataset } from './imageOnlyDataset'
import {
  openImportedSegmentation,
  type ImportedSegmentation,
  type SegmentationPlacement,
} from './importedSegmentation'
import { readLabelMaskCells } from './labelMaskCells'
import { segmentationCells, type SegmentationCells } from './segmentationCells'
import { openSegmentationMask, type SegmentationMask } from './segmentationMask'
import {
  isLabelSegmentationFormat,
  segmentationDisplayName,
  type SegmentationFormat,
} from './segmentationSource'
import type {
  DatasetCell,
  DatasetMeta,
  ElementBatch,
  ElementReadOptions,
  GeneExpressionBatch,
  ImageSource,
  SpatialDataset,
  SpatialElementId,
} from './spatialDataset'
import type { VectorSegmentationReader } from './vectorSegmentationWorker'
import {
  isMeasurableChannel,
  median,
  type CellMeasurementProgress,
  type SegmentedImageSummary,
  type SegmentedImageView,
} from './segmentedImageModel'

export type {
  CellMeasurementProgress,
  SegmentedImageSummary,
  SegmentedImageView,
} from './segmentedImageModel'

export interface SegmentedImageDatasetOptions {
  readonly imageUrl: string
  readonly zchunkStoreUrl?: string
  // A PNG or JPEG whose address does not say so (ImageOnlyDataset).
  readonly raster?: boolean
  readonly view: SegmentedImageView
  readonly onProgress?: H5adLoadProgressReporter
  readonly openImage?: ImagePyramidOpener
  readonly readVector?: VectorSegmentationReader
  readonly createMeasurer?: () => CellImageTileMeasurer
  readonly now?: () => number
  // Where measured channels are kept between visits (34-D11); the browser's
  // IndexedDB store by default, null for none.
  readonly cache?: CellMeasurementCache | null
  readonly fileVersion?: typeof fileVersion
  // Opens a label mask's chunks; for tests.
  readonly openMask?: typeof openSegmentationMask
}

// What the table needs of the cells, from outlines or a mask.
type TableCells = Pick<SegmentationCells, 'ids' | 'centroids' | 'areas' | 'classColumns'>

interface Measured {
  readonly cells: TableCells
  // The outlines, for a polygon segmentation.
  readonly outlines: SegmentationCells | null
  readonly summary: SegmentedImageSummary
  readonly areaById: ReadonlyMap<string, number>
}

// The cells found, and the plan of each image level grid's measurement.
interface FoundCells {
  readonly cells: TableCells
  readonly outlines: SegmentationCells | null
  readonly name: string
  readonly level: number
  readonly outside: number
  readonly renamed: number
  plan(loader: ImagePyramidLoader, signal: AbortSignal): Promise<CellTilePlan>
}

export class SegmentedImageDataset implements SpatialDataset<SpatialElementId> {
  readonly imageUrl: string
  readonly view: SegmentedImageView
  private readonly imageDataset: ImageOnlyDataset
  private readonly table: AnnDataH5adDataset
  private readonly options: SegmentedImageDatasetOptions
  private measured: Measured | null = null
  // Whoever follows the measurement: the load waiting on it, which may not
  // be the one that started it.
  private readonly progressListeners = new Set<
    (progress: CellMeasurementProgress) => void
  >()
  private lastProgress: CellMeasurementProgress | null = null
  private mask: Promise<SegmentationMask> | null = null

  constructor(options: SegmentedImageDatasetOptions) {
    this.imageUrl = options.imageUrl
    this.view = options.view
    this.options = options
    this.imageDataset = new ImageOnlyDataset({
      imageUrl: options.imageUrl,
      ...(options.zchunkStoreUrl === undefined
        ? {}
        : { zchunkStoreUrl: options.zchunkStoreUrl }),
      ...(options.openImage === undefined ? {} : { openImage: options.openImage }),
      ...(options.raster === true ? { raster: true } : {}),
    })
    const { segmentation } = options.view
    this.table = new AnnDataH5adDataset({
      url: options.imageUrl,
      ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      memorySource: {
        label: 'Segmentation cells',
        load: async (_onProgress, signal) => this.measure(signal ?? neverAborted()),
      },
      // The outlines are the segmentation's, already read and in
      // micrometres, each named by its cell (34-D7). A mask's are traced
      // from it, its labels the cells' IDs, stretched over the image.
      image: {
        ...(isLabelSegmentationFormat(segmentation.format)
          ? { url: options.imageUrl }
          : {}),
        coordinates: 'micrometers',
        labelsUrl: segmentation.url,
        labelsFormat: segmentation.format,
        labelsCoordinates: 'micrometers',
      },
      openImage: async () => this.imageLoader(),
      openLabels: async () => (await this.openedMask()).outlines,
      readLabelPolygons: async () => {
        const { outlines } = await this.measuredCells()
        if (outlines === null) throw new Error('The segmentation has no polygons.')
        return { ...outlines.shapes, ids: outlines.shapeIds }
      },
    })
  }

  // Tells `listener` how far the measurement has got, now and as it goes;
  // returns the function that stops telling it.
  followMeasurement(listener: (progress: CellMeasurementProgress) => void): () => void {
    this.progressListeners.add(listener)
    if (this.lastProgress !== null) listener(this.lastProgress)
    return () => {
      this.progressListeners.delete(listener)
    }
  }

  dispose(): void {
    this.table.dispose()
    this.measured = null
  }

  async meta(): Promise<DatasetMeta> {
    const imageMeta = await this.imageDataset.meta()

    return {
      ...imageMeta,
      platform: 'image-cells',
      capabilities: { cellBoundaries: true },
      segmentations: [
        {
          id: 'cell',
          kind: 'cell' as const,
          label: 'Cell boundaries',
          sourceKind: segmentationSourceKind(this.view.segmentation.format),
          path: segmentationDisplayName(this.view.segmentation),
        },
      ],
    }
  }

  // What was measured, once the table is read.
  async summary(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<SegmentedImageSummary> {
    await this.table.cellIds(options)
    return (await this.measuredCells()).summary
  }

  async image(): Promise<ImageSource | null> {
    return this.imageDataset.image()
  }

  imageNotices(): readonly FallbackNotice[] {
    return this.imageDataset.imageNotices()
  }

  async elements(
    bbox: BBox,
    options: ElementReadOptions = {},
  ): Promise<ElementBatch<SpatialElementId>> {
    return this.table.elements(bbox, options)
  }

  async overview(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly CellOverviewPoint[]> {
    const points = await this.table.overview(options)
    const { areaById } = await this.measuredCells()

    return points.map((point) => {
      const area = point.cellId === undefined ? undefined : areaById.get(point.cellId)
      return area === undefined ? point : { ...point, cellArea: area }
    })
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
    return this.table.geneExpression(bbox, genes, options)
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

  // The measured channels, in the image's order.
  async genePanel(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    return this.table.genePanel(options)
  }

  async cellIds(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    return this.table.cellIds(options)
  }

  async geneValuesRowIds(): Promise<readonly string[]> {
    return this.table.geneValuesRowIds()
  }

  async estimateGeneValuesRead(
    genes: readonly string[],
    options: { readonly layer?: string | undefined } = {},
  ): Promise<GeneValuesReadEstimate> {
    return options.layer === undefined
      ? this.table.estimateGeneValuesRead(genes)
      : { kind: 'unavailable', reason: 'The measured cells have no layers.' }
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
      : genes.map((gene) => ({ gene, error: 'The measured cells have no layers.' }))
  }

  // ROI cells, with their areas for the export.
  async cells(
    selection: RoiSelectionInput,
    options: { readonly limit?: number } = {},
  ): Promise<readonly DatasetCell[]> {
    const [cells, { areaById }] = await Promise.all([
      this.table.cells(selection, options),
      this.measuredCells(),
    ])

    return cells.map((cell) => {
      const area = areaById.get(cell.id)
      return area === undefined ? cell : { ...cell, cellArea: area }
    })
  }

  // The table's load measures; the outlines and areas it made are kept here.
  private async measuredCells(): Promise<Measured> {
    await this.table.cellIds()

    if (this.measured === null) {
      throw new Error('The segmentation’s cells were not measured.')
    }

    return this.measured
  }

  // Finds the cells, measures every channel under them and builds the
  // table (34-D3, D6, D12).
  private async measure(signal: AbortSignal): Promise<AnnDataMemoryTable> {
    const now = this.options.now ?? (() => performance.now())
    const startedAt = now()
    const report = (progress: CellMeasurementProgress) => {
      this.lastProgress = progress
      for (const listener of this.progressListeners) listener(progress)
    }
    report({ stage: 'outlines', channelsDone: 0, channelCount: 0, fraction: 0 })

    const imageSource = await this.imageDataset.image()

    if (imageSource?.kind !== 'pyramid') {
      throw new Error('Only a tiled image’s cells can be measured.')
    }

    const loader = imageSource.loader
    signal.throwIfAborted()
    const image = await morphologyImageFromPyramidLoader(this.imageUrl, loader, {
      signal,
      ...(imageSource.openChannelLoader === undefined
        ? {}
        : { openImage: imageSource.openChannelLoader }),
    })
    const channels = image.channelLoaders.filter(isMeasurableChannel)
    const firstLoader = channels[0]?.loader ?? loader
    const found = isLabelSegmentationFormat(this.view.segmentation.format)
      ? await this.maskCells(loader, firstLoader, signal, report)
      : await this.outlineCells(loader, firstLoader, signal)
    const values = await this.measureChannels(channels, found, signal, report)
    const { cells, level } = found

    const summary: SegmentedImageSummary = {
      segmentationName: found.name,
      cellCount: cells.ids.length,
      outside: found.outside,
      renamed: found.renamed,
      level,
      micrometersPerPixel:
        cellImageLevels(firstLoader)[level]?.micrometersPerPixel ??
        firstLoader.units.micrometersPerPixel,
      channels: values.names,
      skippedChannels: image.channelLoaders.length - channels.length,
      channelsKept: values.kept,
      bytes: values.bytes,
      milliseconds: now() - startedAt,
    }
    this.measured = {
      cells,
      outlines: found.outlines,
      summary,
      areaById: new Map(cells.ids.map((id, index) => [id, cells.areas[index] ?? 0])),
    }
    this.options.onProgress?.(segmentedImageLogLine(summary))

    return segmentationCellTable(cells, values.names, values.matrix)
  }

  // A polygon segmentation's outlines as cells (34-D2).
  private async outlineCells(
    loader: ImagePyramidLoader,
    firstLoader: ImagePyramidLoader,
    signal: AbortSignal,
  ): Promise<FoundCells> {
    const segmentation = await this.openedSegmentation(loader, signal)
    const shapes = segmentation.polygons

    if (shapes === undefined) {
      throw new Error('The segmentation has no polygons.')
    }

    const cells = segmentationCells(shapes, {
      width: loader.imageWidth * loader.units.micrometersPerPixel,
      height: loader.imageHeight * micrometersPerPixelY(loader.units),
      ...(segmentation.classes === undefined ? {} : { classes: segmentation.classes }),
    })

    if (cells.ids.length === 0) {
      throw new Error(
        `None of the ${shapes.ids.length.toLocaleString()} outlines in ${segmentation.name} lies on the image: check the segmentation’s coordinates.`,
      )
    }

    const level = clampLevel(
      firstLoader,
      this.view.level ?? defaultOutlineLevel(firstLoader, median(cells.areas)),
    )

    return {
      cells,
      outlines: cells,
      name: segmentation.name,
      level,
      outside: cells.outside,
      renamed: cells.renamed,
      plan: async (channelLoader) =>
        planCellOutlineMeasurement(channelLoader, cells.outlines, level),
    }
  }

  // A label mask's labels as cells, from one pass over the mask at the
  // level measured (34-D12).
  private async maskCells(
    loader: ImagePyramidLoader,
    firstLoader: ImagePyramidLoader,
    signal: AbortSignal,
    report: (progress: CellMeasurementProgress) => void,
  ): Promise<FoundCells> {
    const mask = await this.openedMask(signal)
    let level = this.view.level

    if (level === undefined) {
      const area = await (
        await this.openedSegmentation(loader, signal)
      ).typicalCellArea?.(signal)
      level =
        area === null || area === undefined
          ? defaultCellImageLevel(firstLoader)
          : defaultOutlineLevel(firstLoader, area)
    }

    const measuredLevel = clampLevel(firstLoader, level)
    const name = segmentationDisplayName(this.view.segmentation)
    // Each image level grid's cells, read from the mask once.
    const read = new Map<string, ReturnType<typeof readLabelMaskCells>>()
    const cellsOn = (channelLoader: ImagePyramidLoader) => {
      const key = levelKey(channelLoader, measuredLevel)
      let cells = read.get(key)

      if (cells === undefined) {
        cells = readLabelMaskCells(mask, channelLoader, measuredLevel, {
          signal,
          onProgress: (done, total) => {
            report({
              stage: 'mask',
              channelsDone: 0,
              channelCount: 0,
              fraction: total === 0 ? 1 : done / total,
            })
          },
        })
        read.set(key, cells)
      }

      return cells
    }
    const first = await cellsOn(firstLoader)

    if (first.ids.length === 0) {
      throw new Error(`${name} has no labels on the image at this level.`)
    }

    return {
      cells: {
        ids: first.ids,
        centroids: first.centroids,
        areas: first.areas,
        classColumns: [],
      },
      outlines: null,
      name,
      level: measuredLevel,
      outside: 0,
      renamed: 0,
      plan: async (channelLoader) => {
        const cells = await cellsOn(channelLoader)
        if (cells.ids.length !== first.ids.length) {
          throw new Error('The image’s channels do not share one pixel grid.')
        }
        return cells.plan
      },
    }
  }

  // The segmentation the image view opened, or this view's own.
  private async openedSegmentation(
    loader: ImagePyramidLoader,
    signal: AbortSignal,
  ): Promise<ImportedSegmentation> {
    return this.view.opened?.source === this.view.segmentation
      ? this.view.opened
      : openImportedSegmentation(this.view.segmentation, segmentationPlacement(loader), {
          signal,
          ...(this.options.readVector === undefined
            ? {}
            : { readVector: this.options.readVector }),
        })
  }

  // Opened once; a failed open is tried again by the next caller.
  private openedMask(signal?: AbortSignal): Promise<SegmentationMask> {
    if (this.mask === null) {
      const open = this.options.openMask ?? openSegmentationMask
      const opening = open(this.view.segmentation, signal === undefined ? {} : { signal })
      this.mask = opening
      opening.catch(() => {
        if (this.mask === opening) this.mask = null
      })
    }

    return this.mask
  }

  private async imageLoader(): Promise<ImagePyramidLoader> {
    const source = await this.imageDataset.image()
    if (source?.kind !== 'pyramid') throw new Error('The image is not tiled.')
    return source.loader
  }

  private async measureChannels(
    channels: readonly MorphologyImageChannel[],
    found: FoundCells,
    signal: AbortSignal,
    report: (progress: CellMeasurementProgress) => void,
  ): Promise<{
    readonly names: readonly string[]
    readonly matrix: Float32Array
    readonly bytes: number
    readonly kept: number
  }> {
    const { level } = found
    const cellCount = found.cells.ids.length
    const names = uniqueNames(channels.map((channel) => channel.info.name))
    const matrix = new Float32Array(cellCount * channels.length)
    const measurer = (this.options.createMeasurer ?? createCellImageTileMeasurer)()
    const slots = new TileRequestSlots(CELL_IMAGE_REQUEST_SLOTS)
    const cache =
      this.options.cache === undefined
        ? defaultCellMeasurementCache()
        : this.options.cache
    const versions =
      cache === null || channels.length === 0 ? null : await this.fileVersions(signal)
    let plan: { key: string; plan: CellTilePlan } | undefined
    let bytes = 0
    let kept = 0

    try {
      for (const [index, channel] of channels.entries()) {
        signal.throwIfAborted()
        const cacheKey =
          versions === null
            ? null
            : cellMeasurementKey({
                ...versions,
                cellCount,
                level,
                channelId: channel.info.id,
              })
        const saved =
          cache === null || cacheKey === null ? null : await cache.read(cacheKey)

        if (saved !== null && saved.length === cellCount) {
          for (let cell = 0; cell < cellCount; cell += 1) {
            matrix[cell * channels.length + index] = saved[cell] ?? Number.NaN
          }
          kept += 1
          continue
        }

        const key = levelKey(channel.loader, level)

        if (plan === undefined || plan.key !== key) {
          plan = { key, plan: await found.plan(channel.loader, signal) }
        }

        const tileCount = Math.max(1, plan.plan.tiles.length)
        const name = names[index] ?? channel.info.name
        report({
          stage: 'measuring',
          channel: name,
          channelsDone: index,
          channelCount: channels.length,
          fraction: index / channels.length,
        })
        const result = await runCellImageMeasurement(channel.loader, plan.plan, {
          threshold: Infinity,
          measureTile: measurer.measure,
          measureChunk: measurer.measureChunk,
          signal,
          slots,
          onProgress: (tilesDone) => {
            report({
              stage: 'measuring',
              channel: name,
              channelsDone: index,
              channelCount: channels.length,
              fraction: (index + tilesDone / tileCount) / channels.length,
            })
          },
        })
        bytes += result.bytes
        const means = Float32Array.from(result.mean)

        for (let cell = 0; cell < cellCount; cell += 1) {
          matrix[cell * channels.length + index] = means[cell] ?? Number.NaN
        }

        if (cache !== null && cacheKey !== null) await cache.write(cacheKey, means)
      }
    } finally {
      measurer.close()
    }

    report({
      stage: 'measuring',
      channelsDone: channels.length,
      channelCount: channels.length,
      fraction: 1,
    })
    return { names, matrix, bytes, kept }
  }

  // The image's and the segmentation's versions and URLs, which name kept
  // measurements; null when either cannot be told (34-D11).
  private async fileVersions(signal: AbortSignal): Promise<{
    readonly imageUrl: string
    readonly imageVersion: string
    readonly segmentationUrl: string
    readonly segmentationVersion: string
  } | null> {
    const versionOf = this.options.fileVersion ?? fileVersion
    const { segmentation } = this.view
    const [imageVersion, segmentationVersion] = await Promise.all([
      imageFileVersion(this.imageUrl, (url) => versionOf(url, { signal })),
      segmentation.folder !== undefined
        ? null
        : segmentation.file !== undefined
          ? pickedFileVersion(segmentation.file)
          : segmentation.format === 'label-zarr'
            ? imageFileVersion(segmentation.url, (url) => versionOf(url, { signal }))
            : versionOf(segmentation.url, { signal }),
    ])

    return imageVersion === null || segmentationVersion === null
      ? null
      : {
          imageUrl: this.imageUrl,
          imageVersion,
          segmentationUrl:
            segmentation.file === undefined
              ? segmentation.url
              : `file:${segmentation.url}`,
          segmentationVersion,
        }
  }
}

// The AnnData table of the cells and their means (34-D6).
export function segmentationCellTable(
  cells: TableCells,
  channels: readonly string[],
  matrix: Float32Array,
): AnnDataMemoryTable {
  // Each cell's area in µm², named apart from a class column called `area`.
  const areaName = cells.classColumns.some((column) => column.name === 'area')
    ? 'cell_area'
    : 'area'
  const obs: AnnDataMemoryColumn[] = [
    { name: areaName, kind: 'numeric', values: cells.areas },
    ...cells.classColumns.map((column): AnnDataMemoryColumn => ({
      name: column.name,
      kind: 'categorical',
      codes: column.codes,
      categories: column.categories,
    })),
  ]
  const uns: Record<string, readonly string[]> = {}

  for (const column of cells.classColumns) {
    if (column.colors !== undefined) uns[`${column.name}_colors`] = column.colors
  }

  return {
    obsNames: cells.ids,
    obs,
    varNames: channels,
    X: { kind: 'dense', values: matrix },
    obsm: { spatial: { values: cells.centroids, columns: 2 } },
    uns,
  }
}

export function segmentedImageLogLine(summary: SegmentedImageSummary): string {
  const seconds = (summary.milliseconds / 1000).toFixed(1)
  const megabytes = (summary.bytes / 1024 ** 2).toFixed(0)
  const left =
    summary.outside === 0
      ? ''
      : `; ${summary.outside.toLocaleString()} outlines off the image left out`
  const kept =
    summary.channelsKept === 0
      ? ''
      : `; ${summary.channelsKept.toLocaleString()} channels kept from an earlier visit`

  return `Cells measured: ${summary.cellCount.toLocaleString()} cells from ${summary.segmentationName}, ${summary.channels.length.toLocaleString()} channels at level ${summary.level} (${summary.micrometersPerPixel.toPrecision(3)} µm/px), ${megabytes} MB in ${seconds} s${kept}${left}`
}

// The image the segmentation is placed on (plan 25).
export function segmentationPlacement(loader: ImagePyramidLoader): SegmentationPlacement {
  return {
    micrometersPerPixel: loader.units.micrometersPerPixel,
    ...(loader.units.yMicrometersPerPixel === undefined
      ? {}
      : { yMicrometersPerPixel: loader.units.yMicrometersPerPixel }),
    imageWidth: loader.imageWidth,
    imageHeight: loader.imageHeight,
  }
}

// Channel names, a repeated one given its place (`DAPI (2)`).
function uniqueNames(names: readonly string[]): readonly string[] {
  const used = new Set<string>()

  return names.map((name) => {
    let unique = name

    for (let copy = 2; used.has(unique); copy += 1) {
      unique = `${name} (${copy})`
    }

    used.add(unique)
    return unique
  })
}

// An image file's version, or a Zarr folder's from its metadata.
async function imageFileVersion(
  url: string,
  versionOf: (url: string) => Promise<string | null>,
): Promise<string | null> {
  const direct = await versionOf(url)
  if (direct !== null) return direct

  const folder = url.replace(/[?#].*$/, '').replace(/\/+$/, '')
  for (const name of ['.zattrs', 'zarr.json']) {
    const version = await versionOf(`${folder}/${name}`)
    if (version !== null) return version
  }

  return null
}

function segmentationSourceKind(
  format: SegmentationFormat,
): 'geojson' | 'tiff' | 'zarr' | 'npy' | 'parquet' {
  if (format === 'label-tiff') return 'tiff'
  if (format === 'label-zarr') return 'zarr'
  if (format === 'label-npy') return 'npy'
  return format === 'geojson' ? 'geojson' : 'parquet'
}

function clampLevel(loader: ImagePyramidLoader, level: number): number {
  return Math.max(0, Math.min(loader.numLevels - 1, level))
}

// Loaders with the same level grid share one plan.
function levelKey(loader: ImagePyramidLoader, level: number): string {
  const size = loader.tileSourceSize(level, 0, 0)
  const bounds = loader.tileBounds(level, 0, 0)
  const chunks = loader.readChunk === undefined ? undefined : loader.chunkGrid?.(level)

  return JSON.stringify([
    loader.tileWidth,
    loader.tileHeight,
    size,
    bounds,
    loader.tilesForLevel(level).length,
    chunks ?? null,
    loader.placement ?? null,
  ])
}

function neverAborted(): AbortSignal {
  return new AbortController().signal
}
