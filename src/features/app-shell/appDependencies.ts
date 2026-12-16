import {
  loadDatasetAnnotationGroups,
  loadDatasetAnnotations,
} from '../../data/datasetAnnotations'
import type { ImagePyramidPlane } from '../../data/imagePyramid'
import type { LoadStepReporter } from '../../data/loadProgress'
import { loadDatasetBoundaryElements } from '../../data/datasetBoundaries'
import {
  loadDatasetAnalysisEmbeddings,
  type LoadDatasetAnalysisEmbeddingsOptions,
} from '../../data/analysisEmbeddings'
import { csvTablesInWorker } from '../../data/csvTablesWorker'
import { loadDatasetGeneExpression } from '../../data/geneExpression'
import { loadDatasetOverview } from '../../data/datasetOverview'
import {
  warmDatasetForRoi,
  type WarmDatasetForRoiOptions,
  type WarmDatasetForRoiResult,
} from '../../data/datasetWarmup'
import { loadGenePanel } from '../../data/genePanel'
import {
  loadCustomMorphologyLayer,
  loadMorphologyImage,
} from '../../data/morphologyImage'
import {
  loadDatasetCellRow,
  loadDatasetRoiCells,
  type RoiCells,
} from '../../data/roiCells'
import {
  loadDatasetRoiGeneStats,
  type RoiGeneStats,
  type RoiGeneStatsH5Fallback,
} from '../../data/roiGeneStats'
import {
  loadDatasetRegionTranscripts,
  loadDatasetRoiTranscripts,
  type LoadRegionTranscriptsOptions,
} from '../../data/roiTranscripts'
import { loadDatasetCellTranscriptDistribution } from '../../data/datasetCellTranscripts'
import type { CellTranscriptZDistribution } from '../../data/cellTranscripts'
import {
  loadDatasetTranscriptCapabilities,
  loadDatasetTranscriptAggregates,
  loadDatasetTranscriptViewport,
} from '../../data/datasetTranscripts'
import type {
  TranscriptCapabilities,
  TranscriptAggregateResult,
  TranscriptGroupSummary,
  TranscriptPoint,
  TranscriptRegionResult,
  TranscriptRowsOverBudget,
} from '../../data/transcriptOverlay'
import { runDatasetDiagnostics } from '../../data/datasetDiagnostics'
import { readParquetRows } from '../../data/parquetRows'
import { readParquetStructure } from '../../data/parquetStructure'
import { readZarrStructure } from '../../zarr/zarrStructure'
import { retainDataset } from '../../datasets/datasetCache'
import {
  cachedSpatialDataset,
  detectSpatialDataset,
  type AnySpatialDataset,
  type CachedSpatialDatasetOptions,
  type DetectSpatialDatasetOptions,
  type SpatialDatasetDetection,
} from '../../datasets/datasetFactory'
import type { BBox, DataPoint } from '../../data/coords'
import type { CellId } from '../../data/cellid'
import type { FallbackNotifier } from '../../data/fallbackNotice'
import type { GeneExpressionStageTimingHandler } from '../../data/geneExpressionTiming'
import type { ChannelAutoContrast } from '../../data/morphologyContrast'
import {
  cellposeUnsupportedReason,
  createCellposeSegmenter,
  type CellposeSegmenterFactory,
} from '../../segmentation/cellposeSegmenter'
import {
  createStardistSegmenter,
  type StardistSegmenterFactory,
} from '../../segmentation/stardistSegmenter'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import type { MorphologyImage, MorphologyImageChannel } from '../../data/morphologyImage'
import type { AnalysisEmbedding } from '../../data/analysisEmbeddings'
import type {
  CellOutlineRequest,
  ElementBatch,
  GeneExpressionBatch,
  SpatialElement,
  DatasetCell,
  DatasetTranscript,
} from '../../datasets/spatialDataset'
import type { VisiumHdBinSizeMicrometers } from '../../datasets/visiumHdDataset'
import type { XeniumOverviewCells } from '../../datasets/xeniumDatasetReaders'
import type { RoiSelectionInput } from '../../data/roiSelection'
import { fetchExamplesIndex, type Example } from '../start/examplesIndex'
import { loadDatasetCollection } from '../../datasets/annDataSectionCollection'
import type { CollectionLoader } from '../collection/useDatasetCollection'
import type {
  Annotation,
  AnnotationGroupOption,
  LoadDatasetAnnotationsOptions,
} from '../../data/annotation'

// The start screen's example gallery (plan 15.3-A).
export type ExamplesIndexLoader = (
  url: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<readonly Example[]>

export type DatasetOverviewLoader = (
  baseUrl: string,
  options?: {
    readonly limit?: number | null
    readonly includeCellIds?: boolean
    readonly onFallback?: FallbackNotifier
    readonly onProgress?: LoadStepReporter
    readonly signal?: AbortSignal
  },
) => Promise<readonly CellOverviewPoint[]>

export type MorphologyImageLoader = (
  baseUrl: string,
  options?: {
    // Image paths to try instead of the ones listed in experiment.xenium.
    readonly candidates?: readonly string[]
    readonly onFallback?: FallbackNotifier
    readonly signal?: AbortSignal
  },
) => Promise<MorphologyImage>

export type CustomMorphologyLayerLoader = (
  imageUrl: string,
  options?: {
    readonly onFallback?: FallbackNotifier
    readonly signal?: AbortSignal
    // The z plane and time point to open the image at; its own by default.
    readonly zPlane?: number
    readonly timePoint?: number
  },
) => Promise<MorphologyImage>

export type BoundaryElementsLoader = (
  baseUrl: string,
  bbox: BBox,
  options?: {
    readonly signal?: AbortSignal
    // The boundary limit, for a source that only learns how many outlines a
    // box holds by reading them (an image's label mask).
    readonly cellLimit?: number
    // The dataset image's plane, for label outlines that follow it (plan 28).
    readonly plane?: ImagePyramidPlane
  },
) => Promise<ElementBatch>

// The outlines of given cells, keyed by cell ID; cells left out have none
// (plan 23-H).
export type CellOutlinesLoader = (
  baseUrl: string,
  cells: readonly CellOutlineRequest[],
  options?: { readonly signal?: AbortSignal },
) => Promise<ReadonlyMap<string, SpatialElement>>

export type GenePanelLoader = (
  baseUrl: string,
  options?: { readonly onFallback?: FallbackNotifier; readonly signal?: AbortSignal },
) => Promise<readonly string[]>

export type AnnotationLoader = (
  baseUrl: string,
  options?: LoadDatasetAnnotationsOptions,
) => Promise<readonly Annotation[]>

export type AnnotationGroupLoader = (
  baseUrl: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<readonly AnnotationGroupOption[]>

export type AnalysisEmbeddingsLoader = (
  baseUrl: string,
  options?: LoadDatasetAnalysisEmbeddingsOptions,
) => Promise<readonly AnalysisEmbedding[]>

// `overviewCells`, the open Xenium dataset's overview, gives the cells without
// reading cells.parquet again.
export type RoiCellsLoader = (
  baseUrl: string,
  selection: RoiSelectionInput,
  options?: {
    readonly signal?: AbortSignal
    readonly limit?: number
    readonly overviewCells?: XeniumOverviewCells
  },
) => Promise<RoiCells>

// One cell's row with every column its dataset has, by its ID within a box
// (Xenium's cells.parquet); null when it is not there.
export type CellRowLoader = (
  baseUrl: string,
  cellId: string,
  bbox: BBox,
  options?: { readonly signal?: AbortSignal },
) => Promise<DatasetCell | null>

export type RoiGeneStatsLoader = (
  baseUrl: string,
  cells: readonly DatasetCell[],
  options?: {
    readonly signal?: AbortSignal
    readonly cellLimit?: number
    readonly geneLimit?: number
    readonly sampleStrategy?: 'stratified' | 'head'
    readonly h5Fallback?: RoiGeneStatsH5Fallback
    readonly onFallback?: FallbackNotifier
  },
) => Promise<RoiGeneStats>

export type RoiTranscriptsLoader = (
  baseUrl: string,
  selection: RoiSelectionInput,
  options?: {
    readonly signal?: AbortSignal
    readonly limit?: number
    readonly minQv?: number
  },
) => Promise<readonly DatasetTranscript[]>

// The transcripts in a selection with their cells and z, for its 3D view
// (plan 36).
export type RegionTranscriptsLoader = (
  baseUrl: string,
  selection: RoiSelectionInput,
  options?: LoadRegionTranscriptsOptions,
) => Promise<TranscriptRegionResult>

export type CellTranscriptDistributionLoader = (
  baseUrl: string,
  cellId: CellId,
  options?: {
    readonly signal?: AbortSignal
    readonly limit?: number
    readonly minQv?: number
    readonly binCount?: number
    readonly bbox?: BBox
    readonly boundaryPolygon?: readonly DataPoint[]
  },
) => Promise<CellTranscriptZDistribution>

export type TranscriptCapabilitiesLoader = (
  baseUrl: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<TranscriptCapabilities>

export type TranscriptAggregateLoader = (
  baseUrl: string,
  bbox: BBox,
  options?: {
    readonly signal?: AbortSignal
    readonly mode?: 'density'
    readonly featureNames?: readonly string[]
    readonly maxBins?: number
    readonly minQv?: number
  },
) => Promise<TranscriptAggregateResult>

export type TranscriptViewportLoader = (
  baseUrl: string,
  bbox: BBox,
  options?: {
    readonly signal?: AbortSignal
    readonly pointLimit?: number
    readonly groupLimit?: number
    readonly minQv?: number
    readonly geneOnly?: boolean
    readonly featureNames?: readonly string[]
    readonly onFallback?: FallbackNotifier
    // How far the read has got, 0 to 1, where the reader knows.
    readonly onProgress?: (fraction: number) => void
  },
) => Promise<{
  readonly points: readonly TranscriptPoint[]
  readonly groups: readonly TranscriptGroupSummary[]
  readonly hitPointLimit: boolean
  readonly rowOverBudget?: TranscriptRowsOverBudget
}>

export type GeneExpressionLoader = (
  baseUrl: string,
  bbox: BBox,
  genes: readonly string[],
  options?: {
    readonly limit?: number
    readonly sampleStride?: number
    readonly signal?: AbortSignal
    readonly onStageTiming?: GeneExpressionStageTimingHandler
    readonly visiumHdBinSizeMicrometers?: VisiumHdBinSizeMicrometers
    // The AnnData matrix to read, by path (`/raw/X`); /X without one.
    readonly matrix?: string
    // The open Xenium dataset's overview, which gives the cells in the box.
    readonly overviewCells?: XeniumOverviewCells
  },
) => Promise<GeneExpressionBatch>

export type AutoChannelContrastLoader = (
  channel: MorphologyImageChannel,
  options?: { readonly signal?: AbortSignal },
) => Promise<ChannelAutoContrast>

export type DatasetWarmupLoader = (
  baseUrl: string,
  options?: Pick<WarmDatasetForRoiOptions, 'signal' | 'onCellFeatureMatrixCapability'>,
) => Promise<WarmDatasetForRoiResult | void>

export type DatasetDiagnosticsRunner = typeof runDatasetDiagnostics
export type StoreStructureReader = typeof readZarrStructure
export type ParquetStructureReader = typeof readParquetStructure
export type ParquetRowsReader = typeof readParquetRows
export type SpatialDatasetDetector = (
  baseUrl: string,
  options?: DetectSpatialDatasetOptions,
) => Promise<SpatialDatasetDetection>
export type SpatialDatasetLoader = (
  baseUrl: string,
  options?: CachedSpatialDatasetOptions,
) => Promise<AnySpatialDataset>

// Keeps the datasets opened for a URL from being disposed until the returned
// release is called (datasetCache.ts).
export type DatasetRetainer = (baseUrl: string) => () => void

export interface AppDependencies {
  readonly dataset: {
    readonly loadDatasetOverview: DatasetOverviewLoader
    readonly loadGenePanel: GenePanelLoader
    readonly detectSpatialDataset: SpatialDatasetDetector
    readonly getSpatialDataset: SpatialDatasetLoader
    readonly retainDataset: DatasetRetainer
    readonly warmDatasetForRoi: DatasetWarmupLoader
    readonly loadExamplesIndex: ExamplesIndexLoader
    readonly loadCollection: CollectionLoader
  }
  readonly morphology: {
    readonly loadMorphologyImage: MorphologyImageLoader
    readonly loadCustomMorphologyLayer: CustomMorphologyLayerLoader
    readonly computeAutoChannelContrast: AutoChannelContrastLoader
    // Cellpose-SAM for Segment Region (plan 45), and why this browser cannot
    // run it; StarDist (plan 46).
    readonly createCellposeSegmenter: CellposeSegmenterFactory
    readonly cellposeUnsupportedReason: () => string | null
    readonly createStardistSegmenter: StardistSegmenterFactory
  }
  readonly spatialElements: {
    readonly loadBoundaryElements: BoundaryElementsLoader
  }
  readonly annotations: {
    readonly loadAnnotations: AnnotationLoader
    readonly loadAnnotationGroups: AnnotationGroupLoader
  }
  readonly analysis: {
    readonly loadAnalysisEmbeddings: AnalysisEmbeddingsLoader
  }
  readonly roi: {
    readonly loadRoiCells: RoiCellsLoader
    readonly loadRoiGeneStats: RoiGeneStatsLoader
    readonly loadRoiTranscripts: RoiTranscriptsLoader
    readonly loadRegionTranscripts: RegionTranscriptsLoader
    readonly loadCellRow: CellRowLoader
  }
  readonly transcripts: {
    readonly loadCellTranscriptDistribution: CellTranscriptDistributionLoader
    readonly loadTranscriptCapabilities: TranscriptCapabilitiesLoader
    readonly loadTranscriptAggregates: TranscriptAggregateLoader
    readonly loadTranscriptViewport: TranscriptViewportLoader
  }
  readonly genes: {
    readonly loadGeneExpression: GeneExpressionLoader
  }
  readonly diagnostics: {
    readonly runDatasetDiagnostics: DatasetDiagnosticsRunner
    readonly readStoreStructure: StoreStructureReader
    readonly readParquetStructure: ParquetStructureReader
    readonly readParquetRows: ParquetRowsReader
  }
}

export type AppDependencyOverrides = {
  readonly [Group in keyof AppDependencies]?: Partial<AppDependencies[Group]>
}

export type AppDependencySlotOverrides = Partial<{
  readonly loadDatasetOverview: DatasetOverviewLoader
  readonly loadMorphologyImage: MorphologyImageLoader
  readonly loadCustomMorphologyLayer: CustomMorphologyLayerLoader
  readonly createCellposeSegmenter: CellposeSegmenterFactory
  readonly cellposeUnsupportedReason: () => string | null
  readonly createStardistSegmenter: StardistSegmenterFactory
  readonly loadBoundaryElements: BoundaryElementsLoader
  readonly loadGenePanel: GenePanelLoader
  readonly loadAnnotations: AnnotationLoader
  readonly loadAnnotationGroups: AnnotationGroupLoader
  readonly loadAnalysisEmbeddings: AnalysisEmbeddingsLoader
  readonly loadRoiCells: RoiCellsLoader
  readonly loadRoiGeneStats: RoiGeneStatsLoader
  readonly loadRoiTranscripts: RoiTranscriptsLoader
  readonly loadRegionTranscripts: RegionTranscriptsLoader
  readonly loadCellRow: CellRowLoader
  readonly loadCellTranscriptDistribution: CellTranscriptDistributionLoader
  readonly loadTranscriptCapabilities: TranscriptCapabilitiesLoader
  readonly loadTranscriptAggregates: TranscriptAggregateLoader
  readonly loadTranscriptViewport: TranscriptViewportLoader
  readonly loadGeneExpression: GeneExpressionLoader
  readonly warmDatasetForRoi: DatasetWarmupLoader
  readonly runDatasetDiagnostics: DatasetDiagnosticsRunner
  readonly readStoreStructure: StoreStructureReader
  readonly readParquetStructure: ParquetStructureReader
  readonly readParquetRows: ParquetRowsReader
  readonly detectSpatialDataset: SpatialDatasetDetector
  readonly getSpatialDataset: SpatialDatasetLoader
  readonly retainDataset: DatasetRetainer
  readonly computeAutoChannelContrast: AutoChannelContrastLoader
  readonly loadExamplesIndex: ExamplesIndexLoader
  readonly loadCollection: CollectionLoader
}>

export interface AppProps {
  readonly dependencies?: AppDependencyOverrides
}

export const defaultAppDependencies = {
  dataset: {
    loadDatasetOverview,
    loadGenePanel,
    detectSpatialDataset,
    getSpatialDataset: cachedSpatialDataset,
    retainDataset,
    warmDatasetForRoi,
    loadExamplesIndex: fetchExamplesIndex,
    loadCollection: loadDatasetCollection,
  },
  morphology: {
    loadMorphologyImage,
    loadCustomMorphologyLayer,
    computeAutoChannelContrast: defaultComputeAutoChannelContrast,
    createCellposeSegmenter,
    cellposeUnsupportedReason: () => cellposeUnsupportedReason(),
    createStardistSegmenter: () => createStardistSegmenter(),
  },
  spatialElements: {
    loadBoundaryElements: loadDatasetBoundaryElements,
  },
  annotations: {
    loadAnnotations: loadDatasetAnnotations,
    loadAnnotationGroups: loadDatasetAnnotationGroups,
  },
  analysis: {
    // A projection is parsed in a worker (O18).
    loadAnalysisEmbeddings: (baseUrl, options) =>
      loadDatasetAnalysisEmbeddings(baseUrl, {
        parseColumns: csvTablesInWorker.embeddingColumns,
        ...options,
      }),
  },
  roi: {
    loadRoiCells: loadDatasetRoiCells,
    loadRoiGeneStats: loadDatasetRoiGeneStats,
    loadRoiTranscripts: loadDatasetRoiTranscripts,
    loadRegionTranscripts: loadDatasetRegionTranscripts,
    loadCellRow: loadDatasetCellRow,
  },
  transcripts: {
    loadCellTranscriptDistribution: loadDatasetCellTranscriptDistribution,
    loadTranscriptCapabilities: loadDatasetTranscriptCapabilities,
    loadTranscriptAggregates: loadDatasetTranscriptAggregates,
    loadTranscriptViewport: loadDatasetTranscriptViewport,
  },
  genes: {
    loadGeneExpression: loadDatasetGeneExpression,
  },
  diagnostics: {
    runDatasetDiagnostics,
    readStoreStructure: readZarrStructure,
    readParquetStructure,
    readParquetRows,
  },
} satisfies AppDependencies

export function resolveAppDependencies(
  overrides: AppDependencyOverrides = {},
): AppDependencies {
  return {
    dataset: {
      ...defaultAppDependencies.dataset,
      ...overrides.dataset,
    },
    morphology: {
      ...defaultAppDependencies.morphology,
      ...overrides.morphology,
    },
    spatialElements: {
      ...defaultAppDependencies.spatialElements,
      ...overrides.spatialElements,
    },
    annotations: {
      ...defaultAppDependencies.annotations,
      ...overrides.annotations,
    },
    analysis: {
      ...defaultAppDependencies.analysis,
      ...overrides.analysis,
    },
    roi: {
      ...defaultAppDependencies.roi,
      ...overrides.roi,
    },
    transcripts: {
      ...defaultAppDependencies.transcripts,
      ...overrides.transcripts,
    },
    genes: {
      ...defaultAppDependencies.genes,
      ...overrides.genes,
    },
    diagnostics: {
      ...defaultAppDependencies.diagnostics,
      ...overrides.diagnostics,
    },
  }
}

async function defaultComputeAutoChannelContrast(
  channel: MorphologyImageChannel,
  options?: { readonly signal?: AbortSignal },
): Promise<ChannelAutoContrast> {
  const morphologyContrast = await import('../../data/morphologyContrast')

  return morphologyContrast.computeChannelAutoContrast(channel.loader, options)
}
