import {
  VisiumHdDatasetReaderController,
  type VisiumHdBarcodeMappingsReader,
  type VisiumHdFeatureGenePanelReader,
  type VisiumHdFeatureMatrixReader,
  type VisiumHdFeatureSliceMetadataReader,
  type VisiumHdFeatureSliceReader,
  type VisiumHdFilteredMatrixBarcodeReader,
  type VisiumHdScalefactorsReader,
  type VisiumHdSegmentationReader,
  type VisiumHdTissuePositionsReader,
} from './visiumHdDatasetReaders'
import type { CellFeatureMatrixReadOptions, GexResult } from '../data/gex'
import type { FallbackNotifier } from '../data/fallbackNotice'
import type {
  ReadVisiumHdFilteredMatrixBarcodesOptions,
  VisiumHdSquareBarcodeColumns,
} from './visiumHdBarcodes'
import type {
  VisiumHdSegmentedOutputPaths,
  VisiumHdSegmentationKind,
} from './visiumHdSegmentationModel'
import type { VisiumHdSegmentationIndexReader } from './visiumHdSegmentationIndexWorker'
import type {
  VisiumHdBarcodeMapping,
  VisiumHdBarcodeMappingCellAssignment,
} from './visiumHdBarcodeMappings'
import type { Compressors } from 'hyparquet'
import type { BBox } from '../data/coords'
import type { PersistentByteRangeCache } from '../data/persistentByteRangeCache'
import type { LoadStepReporter } from '../data/loadProgress'
import type {
  DatasetMeta,
  ElementBatch,
  GeneExpressionBatch,
  GeneExpressionQueryOptions,
  ImageSource,
  SpatialDataset,
  SpatialElement,
  SpatialElementId,
} from './spatialDataset'
import type {
  ReadVisiumHdFeatureGenePanelOptions,
  VisiumHdBinnedOverview,
  VisiumHdParquetObjectReader,
} from './visiumHdOverview'

import type { Annotation, AnnotationGroupOption } from '../data/annotation'

export type {
  CreateVisiumHdBinnedOverviewOptions,
  ReadVisiumHdBinnedOverviewOptions,
  ReadVisiumHdFeatureGenePanelOptions,
  ReadVisiumHdScalefactorsOptions,
  ReadVisiumHdTissuePositionsOptions,
  VisiumHdBinnedOverview,
  VisiumHdParquetObjectReader,
  VisiumHdParquetReadObjectsOptions,
  VisiumHdScalefactors,
  VisiumHdTissuePositions,
} from './visiumHdOverview'

export type VisiumHdBinSizeMicrometers = 2 | 8 | 16

export interface VisiumHdBinDescriptor {
  readonly binSizeMicrometers: VisiumHdBinSizeMicrometers
  readonly outputPath: string
  readonly tissuePositionsPath: string
  readonly scalefactorsPath: string
  readonly filteredMatrixH5Path: string
  // tissuePositionsPath's size and validator from detection's HEAD.
  readonly tissuePositionsHead?: VisiumHdFileHead
}

// A file's size and ETag or Last-Modified from a HEAD already sent, so that a
// reader need not send another.
export interface VisiumHdFileHead {
  readonly byteLength: number
  readonly validator?: string
}

export interface VisiumHdDatasetOptions {
  readonly baseUrl: string
  readonly bins: readonly VisiumHdBinDescriptor[]
  readonly defaultBinSizeMicrometers?: VisiumHdBinSizeMicrometers
  readonly fetcher?: typeof fetch
  readonly tissuePositionsReader?: VisiumHdTissuePositionsReader
  readonly scalefactorsReader?: VisiumHdScalefactorsReader
  readonly featureGenePanelReader?: VisiumHdFeatureGenePanelReader
  readonly filteredMatrixBarcodeReader?: VisiumHdFilteredMatrixBarcodeReader
  readonly barcodeMappingsReader?: VisiumHdBarcodeMappingsReader
  readonly barcodeMappingsForCellReader?: VisiumHdBarcodeMappingsForCellReader
  readonly segmentedOutputs?: VisiumHdSegmentedOutputPaths
  // Nucleus instance-mask TIFF windows.
  readonly segmentationReader?: VisiumHdSegmentationReader
  // Whole cell and nucleus GeoJSON files.
  readonly segmentationIndexReader?: VisiumHdSegmentationIndexReader
  readonly featureMatrixReader?: VisiumHdFeatureMatrixReader
  readonly featureSliceH5Path?: string
  readonly featureSliceReader?: VisiumHdFeatureSliceReader
  readonly featureSliceMetadataReader?: VisiumHdFeatureSliceMetadataReader
  readonly maxTwoMicrometerFilteredBarcodes?: number
  readonly maxInteractiveSegmentationGeojsonBytes?: number
  readonly readObjects?: VisiumHdParquetObjectReader
  readonly loadCompressors?: () => Promise<Compressors>
  readonly byteRangeCache?: PersistentByteRangeCache | null
  // The bins being read, for the loading list and the activity log.
  readonly onProgress?: LoadStepReporter
}

export interface VisiumHdGeneExpressionQueryOptions extends GeneExpressionQueryOptions {
  readonly binSizeMicrometers?: VisiumHdBinSizeMicrometers
}

// A set id from annotationGroups names its tier; without one, the
// clusterings of `binSizeMicrometers` (by default the first tier shown).
export interface VisiumHdAnnotationQueryOptions {
  readonly groupId?: string
  readonly binSizeMicrometers?: VisiumHdBinSizeMicrometers
  readonly signal?: AbortSignal
}

export interface VisiumHdBarcodeMappingQueryOptions {
  readonly maxRows?: number
  readonly signal?: AbortSignal
}

export interface VisiumHdBarcodeMappingCellQueryOptions {
  readonly signal?: AbortSignal
}

export interface VisiumHdImageOptions {
  // Told when the high-res tissue image is missing and the low-res one is
  // shown instead.
  readonly onFallback?: FallbackNotifier
}

export type VisiumHdBarcodeMappingsForCellReader = (
  baseUrl: string,
  cellId: SpatialElementId,
  options: VisiumHdBarcodeMappingCellQueryOptions,
) => Promise<readonly VisiumHdBarcodeMapping[]>

export class VisiumHdDataset implements SpatialDataset<SpatialElementId> {
  readonly baseUrl: string
  readonly bins: readonly VisiumHdBinDescriptor[]
  readonly maxTwoMicrometerFilteredBarcodes: number | undefined
  private readonly readers: VisiumHdDatasetReaderController

  constructor(options: VisiumHdDatasetOptions) {
    this.readers = new VisiumHdDatasetReaderController(options)
    this.baseUrl = this.readers.baseUrl
    this.bins = this.readers.bins
    this.maxTwoMicrometerFilteredBarcodes = this.readers.maxTwoMicrometerFilteredBarcodes
  }

  // Drops what the dataset read (O19). Its matrix and Feature Slice workers
  // are kept per file and end once no dataset that reads them is held
  // (datasetResources.ts). A later read opens what it needs again.
  dispose(): void {
    this.readers.dispose()
  }

  meta(binSizeMicrometers?: VisiumHdBinSizeMicrometers): Promise<DatasetMeta> {
    return this.readers.meta(binSizeMicrometers)
  }

  elements(bbox: BBox): Promise<ElementBatch<SpatialElementId>> {
    return this.readers.elements(bbox)
  }

  matrix(
    ids: readonly SpatialElementId[] = [],
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
    options: CellFeatureMatrixReadOptions = {},
  ): Promise<GexResult<SpatialElementId>> {
    return this.readers.matrix(ids, binSizeMicrometers, options)
  }

  genePanel(
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
    options: ReadVisiumHdFeatureGenePanelOptions = {},
  ): Promise<readonly string[]> {
    return this.readers.genePanel(binSizeMicrometers, options)
  }

  annotationGroups(
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
    options: VisiumHdAnnotationQueryOptions = {},
  ): Promise<readonly AnnotationGroupOption[]> {
    return this.readers.annotationGroups(binSizeMicrometers, options)
  }

  annotations(
    options: VisiumHdAnnotationQueryOptions = {},
  ): Promise<readonly Annotation<SpatialElementId>[]> {
    return this.readers.annotations(options)
  }

  filteredMatrixBarcodes(
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
    options: ReadVisiumHdFilteredMatrixBarcodesOptions = {},
  ): Promise<VisiumHdSquareBarcodeColumns> {
    return this.readers.filteredMatrixBarcodes(binSizeMicrometers, options)
  }

  barcodeMappingsForCell(
    cellId: SpatialElementId,
    options: VisiumHdBarcodeMappingCellQueryOptions = {},
  ): Promise<readonly VisiumHdBarcodeMapping[]> {
    return this.readers.barcodeMappingsForCell(cellId, options)
  }

  barcodeMappingAssignments(
    binSizeMicrometers: VisiumHdBinSizeMicrometers,
    binIds: readonly SpatialElementId[],
    options: VisiumHdBarcodeMappingQueryOptions,
  ): Promise<readonly VisiumHdBarcodeMappingCellAssignment[]> {
    return this.readers.barcodeMappingAssignments(binSizeMicrometers, binIds, options)
  }

  segmentationElements(
    kind: VisiumHdSegmentationKind,
    bbox: BBox,
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
  ): Promise<readonly SpatialElement[]> {
    return this.readers.segmentationElements(kind, bbox, binSizeMicrometers)
  }

  image(
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
    options: VisiumHdImageOptions = {},
  ): Promise<ImageSource | null> {
    return this.readers.image(binSizeMicrometers, options)
  }

  transcripts(): Promise<GexResult<SpatialElementId>> {
    return Promise.reject(
      new Error('Visium HD output does not provide Xenium-style transcript records.'),
    )
  }

  geneExpression(
    bbox: BBox,
    genes: readonly string[],
    options: VisiumHdGeneExpressionQueryOptions = {},
  ): Promise<GeneExpressionBatch> {
    return this.readers.geneExpression(bbox, genes, options)
  }

  readBinnedOverview(
    binSizeMicrometers?: VisiumHdBinSizeMicrometers,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<VisiumHdBinnedOverview> {
    return this.readers.readBinnedOverview(binSizeMicrometers, options)
  }
}
