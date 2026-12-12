// The platform steps of a dataset load (startDatasetLoad in
// useDatasetLifecycle.ts): what each platform reads once detection has named
// it, and how its cells, image and controls reach the page. startDatasetLoad
// works out what every platform shares, such as the state a link restores,
// the channel defaults and when the load replaces the dataset on screen, and
// passes it in a PlatformDatasetLoad.
import {
  ALL_ANNOTATION_GROUP_ID,
  NO_ANNOTATION_GROUP_ID,
} from '../../data/datasetAnnotations'
import type { LoadStepReporter } from '../../data/loadProgress'
import {
  datasetFileUrl,
  datasetImageFor,
  xeniumMorphologyAbsent,
} from '../../data/datasetFiles'
import {
  morphologyImageFromPyramidLoader,
  type MorphologyImage,
} from '../../data/morphologyImage'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import { type ShareableState } from '../../data/shareableState'
import { imageDatasetChannelIds } from '../dataset/datasetManifestModel'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import { telemetryEvent } from '../../data/telemetry'
import type { FallbackNotifier } from '../../data/fallbackNotice'
import type { DatasetMeta, ImageSource } from '../../datasets/spatialDataset'
import type { SpatialDataSummary } from '../../datasets/spatialDataDataset'
import type { AnalysisEmbeddingOption } from '../../data/analysisEmbeddings'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import { overviewCellsToLayerData } from '../../rendering/deckLayers'
import { analysisEmbeddingOptionsReady } from '../analysis/analysisEmbeddingModel'
import {
  annotationGroupLoadFailed,
  annotationGroupLoadReady,
  annotationGroupLoadStarted,
  defaultAnnotationGroupId,
} from '../annotations/annotationModel'
import type { ExpressionMatrixGenes } from '../genes/geneControlsModel'
import {
  genePanelLoadFailed,
  genePanelLoadReady,
  genePanelLoadStarted,
  genePanelMatricesListed,
  genePanelWithMatrix,
} from '../genes/geneControlsModel'
import {
  channelsToAutoContrastOnLoad,
  createMorphologyChannelSettings,
  type MorphologyChannelColors,
  type MorphologyChannelDefaults,
  type MorphologyChannelSetting,
} from '../morphology/morphologyChannels'
import { formatElapsed, isAbortError, shortDatasetLabel } from './appRuntimeModel'
import {
  IDLE_MORPHOLOGY_LOAD_STATE,
  datasetLoadReady,
  morphologyLoadFailed,
  morphologyLoadReady,
  morphologyLoadStarted,
} from '../dataset/datasetLoadModel'
import { visiumHdControlStateFromOverview } from '../dataset/visiumHdModel'
import {
  spatialDataControlReady,
  spatialDataViewLogLine,
} from '../dataset/spatialDataModel'
import {
  visiumControlReady,
  visiumImageForLoad,
  visiumUnitsNeedNotice,
  visiumViewFromShareable,
  type VisiumSource,
} from '../dataset/visiumModel'
import {
  setImageCellsView,
  setSpatialDataSelection,
  setVisiumView,
  spatialDataSelectionFor,
} from '../../datasets/datasetFactory'
import type {
  AnnDataVisiumSummary,
  GeneReadNote,
  GeneSearchColumns,
} from '../../datasets/h5adDataset'
import type { SpatialDataSelection } from '../../datasets/spatialDataDataset'
import { formatVisiumUnits, type VisiumImageKind } from '../../datasets/visiumFormat'
import { MERSCOPE_BOUNDARIES_AUTOLOAD_MAX_BYTES } from '../../datasets/merscopeFormat'
import { urlFileName } from '../../data/urlFileName'
import { COSMX_BOUNDARIES_AUTOLOAD_MAX_BYTES } from '../../datasets/cosmxFiles'
import type { CosmxSummary } from '../../datasets/cosmxDataset'
import type {
  MerscopeImageChoice,
  MerscopeImageOptions,
  MerscopeImageReadOptions,
  MerscopeSummary,
} from '../../datasets/merscopeDataset'
import {
  formatMerscopeImageSize,
  merscopeImageByteLength,
  merscopeImageControlReady,
  merscopeImageForLoad,
} from '../dataset/merscopeImageModel'
import { ateraImageControlReady, parseAteraImageChoice } from '../dataset/ateraImageModel'
import { createStructuredLoadError, readErrorMessage } from '../errors/loadErrorModel'
import {
  flatMorphologyImageFromSource,
  isVisiumHdOverviewDataset,
} from './useVisiumHdBinWorkflow'
import { visiumHdOverviewToGridCellColumns } from './visiumHdGridLayerData'
import type { AnnotationGroupOption } from '../../data/annotation'
import { imageCellsProgress } from '../segmentation/imageCellsState'
import type {
  CellMeasurementProgress,
  SegmentedImageSummary,
} from '../../datasets/segmentedImageModel'

import type {
  DatasetViewChange,
  UseDatasetLifecycleCallbacks,
  UseDatasetLifecycleLoaders,
  UseDatasetLifecycleRefs,
  UseDatasetLifecycleSetters,
} from './useDatasetLifecycle'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'

// A load's reads of the dataset it opens stop when the load is cancelled,
// unless another part of the viewer waits on them too.
export interface LoadReadOptions {
  readonly signal?: AbortSignal
}

export interface H5adLifecycleDataset {
  overview(options?: LoadReadOptions): Promise<readonly CellOverviewPoint[]>
  genePanel(options?: LoadReadOptions): Promise<readonly string[]>
  geneAliases?(options?: LoadReadOptions): Promise<ReadonlyMap<string, string>>
  geneSearchColumns?(options?: LoadReadOptions): Promise<GeneSearchColumns>
  // The expression matrices a table's gene numbers can be read from, as
  // paths (AnnData tables), and one matrix's genes.
  expressionMatrices?(options?: LoadReadOptions): Promise<readonly string[]>
  expressionGenes?(
    matrix: string,
    options?: LoadReadOptions,
  ): Promise<ExpressionMatrixGenes>
  annotationGroups(options?: LoadReadOptions): Promise<readonly AnnotationGroupOption[]>
  embeddingOptions(options?: LoadReadOptions): Promise<readonly AnalysisEmbeddingOption[]>
  metadataTracks(
    options?: LoadReadOptions,
  ): Promise<readonly ContinuousCellMetadataTrack[]>
  // Why colouring by a gene is slow, from the matrix's layout.
  geneReadNote?(options?: LoadReadOptions): Promise<GeneReadNote | null>
}

interface SpatialDataSummaryDataset {
  summary(options?: LoadReadOptions): Promise<SpatialDataSummary>
}

interface MerscopeSummaryDataset {
  summary(options?: LoadReadOptions): Promise<MerscopeSummary>
}

interface CosmxSummaryDataset {
  summary(options?: LoadReadOptions): Promise<CosmxSummary>
}

interface MerscopeImageDataset {
  imageOptions(): Promise<MerscopeImageOptions | null>
  imageSource(
    choice: MerscopeImageChoice,
    options?: MerscopeImageReadOptions,
  ): Promise<ImageSource>
}

export interface VisiumLifecycleDataset extends H5adLifecycleDataset {
  meta(): Promise<DatasetMeta>
  visiumSummary(options?: LoadReadOptions): Promise<AnnDataVisiumSummary | null>
  tissueImage(kind: VisiumImageKind): Promise<ImageSource | null>
}

interface AteraMorphologyDataset {
  morphologyUrl(): Promise<string | null>
  morphology3dUrl(): Promise<string | null>
}

// What a dataset load hands its platform's step: the address, the state a
// link or manifest restores, and this load's own steps, such as replacing the
// dataset on screen (`commit`) and running an update once it has.
export interface PlatformDatasetLoad {
  readonly requestedUrl: string
  readonly signal: AbortSignal
  readonly loadStartedAt: number
  readonly loadImage: boolean
  readonly viewChange: DatasetViewChange | undefined
  readonly shouldRestoreSharedState: boolean
  readonly restoreState: ShareableState
  readonly spatialDataSelection: SpatialDataSelection | undefined
  readonly restoredPlane: RestoredImagePlane
  readonly channelDefaults: MorphologyChannelDefaults | undefined
  readonly channelDisplay: MorphologyChannelDisplay
  readonly channelOptions: MorphologyChannelDisplay & {
    readonly channelSelection?: readonly string[]
  }
  readonly attachedImage: ReturnType<typeof datasetImageFor>
  readonly attachedImageSource: 'dataset manifest' | 'collection'
  readonly isCurrentDatasetLoad: () => boolean
  readonly whenCommitted: (update: () => void) => void
  readonly showViewWhenCommitted: (show: () => void) => void
  readonly notifyFallbackWhenCommitted: FallbackNotifier
  readonly notifyAttachedImageUnused: (reason: string) => void
  readonly reportDatasetStep: LoadStepReporter
  // Shows a step in the loading list while this load is current.
  readonly showStep: (step: string) => void
  // Warms the dataset for selections once it is on screen (Xenium).
  readonly startDatasetWarmup: (requestedUrl: string, requestId: number) => void
  readonly commit: () => void
  readonly committedRequestId: () => number
  readonly logUnmatchedChannelDefaults: (
    image: MorphologyImage,
    defaults: MorphologyChannelDefaults | undefined,
  ) => void
  readonly loadMorphologyInBackground: (
    load: () => Promise<MorphologyImage | null>,
    options?: MorphologyInBackgroundOptions,
  ) => void
  readonly loadPyramidImageInBackground: (
    dataset: PyramidImageDataset,
    options?: { readonly provisional?: boolean },
  ) => void
}

export interface PlatformDatasetLoadDependencies {
  readonly callbacks: UseDatasetLifecycleCallbacks
  readonly loaders: UseDatasetLifecycleLoaders
  readonly refs: UseDatasetLifecycleRefs
  readonly setters: UseDatasetLifecycleSetters
}

// The image plane a link restores.
export interface RestoredImagePlane {
  readonly zPlane?: number
  readonly timePoint?: number
  readonly position?: NonNullable<ShareableState['morphologyPosition']>
}

// The channel colours and windows the manifest, collection and link set.
export interface MorphologyChannelDisplay {
  readonly channelDefaults?: MorphologyChannelDefaults
  readonly channelColors?: MorphologyChannelColors
}

// A dataset whose pyramid image loads in the background; `provisionalImage`
// is a SpatialData store's image at one micrometre per unit.
export interface PyramidImageDataset {
  image(options?: LoadReadOptions): Promise<ImageSource | null>
  provisionalImage?(options?: LoadReadOptions): Promise<ImageSource | null>
}

export interface MorphologyInBackgroundOptions {
  readonly channelSelection?: readonly string[]
  // Start with up to MAX_DEFAULT_ENABLED_CHANNELS channels on rather
  // than only the first.
  readonly enableFirstChannelsByDefault?: boolean
  readonly skipNativeRgbAutoContrast?: boolean
  readonly channelDefaults?: MorphologyChannelDefaults
  readonly channelColors?: MorphologyChannelColors
  // The image shown until the placed one loads, which reports any
  // error instead.
  readonly provisional?: boolean
}

type DetectionOf<Platform extends SpatialDatasetDetection['platform']> = Extract<
  SpatialDatasetDetection,
  { readonly platform: Platform }
>

// The AnnData overview step that H5AD, Visium, SpatialData, Atera, MERSCOPE,
// CosMx and image-cell loads share.
function annDataOverviewLoader(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
) {
  const {
    requestedUrl,
    signal,
    loadStartedAt,
    shouldRestoreSharedState,
    restoreState,
    isCurrentDatasetLoad,
    notifyFallbackWhenCommitted,
    commit,
  } = load
  const { appendDebugEvent, recordTelemetry } = dependencies.callbacks
  const { initialShareableStateRef } = dependencies.refs
  const {
    setAnalysisEmbeddingState,
    setAnnotationGroupState,
    setCellMetadataTracks,
    setGenePanelState,
    setLoadState,
    setOverviewCells,
    setSelectedAnnotationGroupId,
    setSelectedEmbeddingKind,
  } = dependencies.setters

  const loadAnnDataOverview = async (
    dataset: unknown,
    label:
      'H5AD' | 'Visium' | 'SpatialData' | 'Atera' | 'MERSCOPE' | 'CosMx' | 'Image cells',
  ): Promise<boolean> => {
    if (!isH5adLifecycleDataset(dataset)) {
      throw new Error(`Detected ${label} dataset does not expose AnnData readers.`)
    }

    const annDataset: H5adLifecycleDataset = dataset
    // The layers and raw are looked for beside the load, which does not
    // wait for them (listing can take requests of its own); only a link
    // that names a matrix does, below. Without any, /X alone is read.
    const matricesRead =
      annDataset.expressionMatrices?.({ signal }).then(
        (listed): readonly string[] | null => listed,
        (error: unknown) => {
          if (!isAbortError(error)) {
            appendDebugEvent(
              `Expression matrices not listed: ${error instanceof Error ? error.message : String(error)}`,
            )
          }

          return null
        },
      ) ?? null
    const [
      cells,
      genes,
      geneAliases,
      geneSearchColumns,
      annotationGroups,
      embeddingOptions,
      metadataTracks,
      geneReadNote,
    ] = await Promise.all([
      annDataset.overview({ signal }),
      annDataset.genePanel({ signal }),
      annDataset.geneAliases?.({ signal }),
      annDataset.geneSearchColumns?.({ signal }),
      annDataset.annotationGroups({ signal }),
      annDataset.embeddingOptions({ signal }),
      annDataset.metadataTracks({ signal }),
      // A note that cannot be made does not stop the load.
      annDataset.geneReadNote?.({ signal }).catch(() => null) ?? null,
    ])
    // The matrix a link names is opened now, so the genes listed, and
    // the first colours, are its own.
    const wantedMatrix = shouldRestoreSharedState
      ? restoreState.expressionMatrix
      : undefined
    const matrices =
      wantedMatrix === undefined || wantedMatrix === DEFAULT_EXPRESSION_MATRIX
        ? null
        : await matricesRead
    const chosen = await readChosenExpressionMatrix(
      annDataset,
      wantedMatrix,
      matrices,
      signal,
    )

    if (!isCurrentDatasetLoad()) {
      return false
    }

    const coalescePrefix = label.toLowerCase()
    const elementNoun = label === 'Visium' ? 'spots' : 'cells'
    commit()
    setOverviewCells(overviewCellsToLayerData(cells))
    const tablePanel = genePanelLoadReady(
      requestedUrl,
      genes,
      geneAliases,
      geneSearchColumns,
      matrices ?? undefined,
    )
    // Listed later, the choice is added to the panel as it is by then.
    if (matrices === null) {
      void matricesRead?.then((listed) => {
        if (listed !== null && isCurrentDatasetLoad()) {
          setGenePanelState((current) =>
            genePanelMatricesListed(current, requestedUrl, listed),
          )
        }
      })
    }
    setGenePanelState(
      chosen === null || 'unavailable' in chosen
        ? tablePanel
        : genePanelWithMatrix(tablePanel, chosen.matrix, chosen.read),
    )
    if (chosen !== null && 'matrix' in chosen) {
      appendDebugEvent(`Expression matrix ${chosen.matrix} chosen by the link`)
    } else if (chosen !== null) {
      notifyFallbackWhenCommitted({
        source: 'Gene expression',
        message: `The matrix chosen was ${wantedMatrix ?? 'another'}, but ${chosen.unavailable}, so /X is used.`,
        action: 'Pick another matrix under Gene selection.',
        coalesceKey: `expression-matrix:${requestedUrl}`,
      })
    }
    setAnnotationGroupState(annotationGroupLoadReady(requestedUrl, annotationGroups))
    // Atera picks graphclust, or the first set, as Xenium does
    // (15.1-I); other AnnData datasets start with None.
    setSelectedAnnotationGroupId(
      label === 'Atera'
        ? (defaultAnnotationGroupId(annotationGroups) ?? NO_ANNOTATION_GROUP_ID)
        : NO_ANNOTATION_GROUP_ID,
    )
    setCellMetadataTracks(metadataTracks)
    if (embeddingOptions.length > 0) {
      setAnalysisEmbeddingState(
        analysisEmbeddingOptionsReady(requestedUrl, embeddingOptions),
      )
      setSelectedEmbeddingKind(embeddingOptions[0]?.kind ?? 'umap')
    }
    initialShareableStateRef.current = null
    setLoadState(datasetLoadReady(requestedUrl, cells.length))
    appendDebugEvent(
      `${label} ready: ${cells.length.toLocaleString()} ${elementNoun}, ${genes.length.toLocaleString()} genes in ${formatElapsed(
        loadStartedAt,
      )}`,
    )
    appendDebugEvent(
      `${label} annotation sets ready: ${annotationGroups.length.toLocaleString()} groups`,
      { coalesceKey: `${coalescePrefix}-annotation-groups` },
    )
    appendDebugEvent(
      `${label} embeddings ready: ${embeddingOptions.length.toLocaleString()} obsm views`,
      { coalesceKey: `${coalescePrefix}-embedding-options` },
    )
    appendDebugEvent(
      `${label} metadata tracks ready: ${metadataTracks.length.toLocaleString()} numeric obs columns`,
      { coalesceKey: `${coalescePrefix}-metadata-tracks` },
    )
    // In the data access notes until the next load, and in the Log.
    if (geneReadNote !== null) {
      notifyFallbackWhenCommitted({
        source: 'Gene expression',
        ...geneReadNote,
        coalesceKey: `gene-read:${requestedUrl}`,
      })
    }
    recordTelemetry(
      telemetryEvent('dataset.load', 'success', {
        startedAt: loadStartedAt,
        detail: `${cells.length.toLocaleString()} ${label} ${elementNoun}`,
      }),
    )
    return true
  }
  return loadAnnDataOverview
}

function visiumOverviewLoader(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
) {
  const {
    requestedUrl,
    loadImage,
    restoreState,
    isCurrentDatasetLoad,
    whenCommitted,
    notifyFallbackWhenCommitted,
    loadPyramidImageInBackground,
  } = load
  const { appendDebugEvent } = dependencies.callbacks
  const { setFlatMorphologyImage, setMorphologyState, setVisiumControlState } =
    dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)

  // Standard Visium spots from an AnnData table, with the tissue image
  // loaded in the background once the spots are drawn.
  const loadVisiumOverview = async (
    dataset: VisiumLifecycleDataset,
    source: VisiumSource,
    summary: AnnDataVisiumSummary,
  ): Promise<void> => {
    const image = loadImage
      ? visiumImageForLoad(summary.images, restoreState.visiumImage)
      : null
    appendDebugEvent(
      `Visium library ${summary.libraryId}: ${summary.spotCount.toLocaleString()} spots${
        summary.offTissueSpotCount > 0
          ? ` (${summary.offTissueSpotCount.toLocaleString()} off tissue ${
              summary.showOffTissue ? 'included' : 'hidden'
            })`
          : ''
      }; ${formatVisiumUnits(summary.units)}${
        summary.libraryIds.length > 1
          ? `; ${(summary.libraryIds.length - 1).toLocaleString()} other libraries not shown`
          : ''
      }`,
    )

    if (visiumUnitsNeedNotice(summary.units)) {
      notifyFallbackWhenCommitted({
        source: 'Dataset overview',
        message: `Visium micrometres per pixel is ${formatVisiumUnits(summary.units)}.`,
        action:
          'Distances and the scale bar are approximate. Include array_row and array_col in obs, or microns_per_pixel in the scale factors.',
        coalesceKey: `visium-units:${requestedUrl}`,
      })
    }

    whenCommitted(() => {
      setVisiumControlState(visiumControlReady(source, summary, image))
    })

    if (!(await loadAnnDataOverview(dataset, 'Visium'))) {
      return
    }

    if (image === null) {
      setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
      return
    }

    setMorphologyState(morphologyLoadStarted(requestedUrl))

    // The full-resolution image is a pyramid image, opened as other
    // datasets' images are; the others are flat pictures.
    if (image === 'fullres') {
      loadPyramidImageInBackground({
        image: () => dataset.tissueImage('fullres'),
      })
      return
    }

    void Promise.all([dataset.tissueImage(image), dataset.meta()])
      .then(([imageSource, meta]) => {
        if (!isCurrentDatasetLoad()) {
          return
        }

        const flatImage = flatMorphologyImageFromSource(imageSource, meta)

        if (flatImage === null) {
          setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
          return
        }

        setFlatMorphologyImage(flatImage)
        setMorphologyState(morphologyLoadReady(flatImage.url))
        appendDebugEvent(`Visium ${image} tissue image ready`)
      })
      .catch((error: unknown) => {
        if (isAbortError(error) || !isCurrentDatasetLoad()) {
          return
        }

        setMorphologyState(
          morphologyLoadFailed(
            requestedUrl,
            createStructuredLoadError('Morphology image', error),
          ),
        )
        appendDebugEvent('Visium tissue image failed')
      })
  }
  return loadVisiumOverview
}

export async function loadH5adDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'h5ad'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadImage,
    restoreState,
    attachedImage,
    attachedImageSource,
    isCurrentDatasetLoad,
    whenCommitted,
    showViewWhenCommitted,
    notifyAttachedImageUnused,
    reportDatasetStep,
    loadPyramidImageInBackground,
  } = load
  const { appendDebugEvent } = dependencies.callbacks
  const { getSpatialDataset } = dependencies.loaders
  const {
    setDatasetPlatform,
    setGenePanelState,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
  } = dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)
  const loadVisiumOverview = visiumOverviewLoader(load, dependencies)

  whenCommitted(() => {
    setDatasetPlatform('h5ad')
    setShowCellBoundaries(
      attachedImage?.labels === undefined
        ? false
        : (restoreState.showCellBoundaries ?? true),
    )
    setShowNucleusBoundaries(false)
    if (attachedImage?.url === undefined || !loadImage) {
      setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    }
    setGenePanelState(genePanelLoadStarted(requestedUrl))
  })
  const visiumView = visiumViewFromShareable(restoreState)
  showViewWhenCommitted(() => {
    setVisiumView(requestedUrl, visiumView)
  })
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    visiumView,
    signal,
  })
  // An .h5ad with `uns/spatial` is standard Visium; the file has to be
  // read to know.
  const visium = isVisiumLifecycleDataset(dataset)
    ? await dataset.visiumSummary({ signal })
    : null

  if (!isCurrentDatasetLoad()) {
    return
  }

  if (visium !== null && isVisiumLifecycleDataset(dataset)) {
    notifyAttachedImageUnused('it is a Visium table, shown over its own image')
    whenCommitted(() => {
      setDatasetPlatform('visium')
      setShowCellBoundaries(restoreState.showCellBoundaries ?? false)
    })
    await loadVisiumOverview(dataset, 'h5ad', visium)
    return
  }

  if (
    !(await loadAnnDataOverview(dataset, 'H5AD')) ||
    attachedImage === undefined ||
    !loadImage
  ) {
    return
  }

  // Labels alone have no image to load.
  if (attachedImage.url === undefined) {
    if (attachedImage.labels !== undefined) {
      appendDebugEvent(
        `Cell boundaries from the ${attachedImageSource}: ${shortDatasetLabel(attachedImage.labels.url)}, without an image`,
      )
    }

    return
  }

  appendDebugEvent(
    `Image from the ${attachedImageSource}: ${shortDatasetLabel(attachedImage.url)}${
      attachedImage.coordinates === 'image-pixels'
        ? ', cell coordinates in its pixels'
        : ''
    }${
      attachedImage.labels === undefined
        ? ''
        : `; cell boundaries from ${shortDatasetLabel(attachedImage.labels.url)}`
    }`,
  )
  loadPyramidImageInBackground(dataset)
}

export async function loadVisiumDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'visium'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    restoreState,
    isCurrentDatasetLoad,
    whenCommitted,
    showViewWhenCommitted,
    reportDatasetStep,
  } = load
  const { getSpatialDataset } = dependencies.loaders
  const {
    setDatasetPlatform,
    setGenePanelState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
  } = dependencies.setters
  const loadVisiumOverview = visiumOverviewLoader(load, dependencies)

  whenCommitted(() => {
    setDatasetPlatform('visium')
    setShowCellBoundaries(restoreState.showCellBoundaries ?? false)
    setShowNucleusBoundaries(false)
    setGenePanelState(genePanelLoadStarted(requestedUrl))
  })
  const visiumView = visiumViewFromShareable(restoreState)
  showViewWhenCommitted(() => {
    setVisiumView(requestedUrl, visiumView)
  })
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    visiumView,
    signal,
  })

  if (!isVisiumLifecycleDataset(dataset)) {
    throw new Error('Detected Visium dataset does not expose spots.')
  }

  const visium = await dataset.visiumSummary({ signal })

  if (!isCurrentDatasetLoad()) {
    return
  }

  if (visium === null) {
    throw new Error('Visium output has no spot layout.')
  }

  await loadVisiumOverview(dataset, 'space-ranger', visium)
}

export async function loadSpatialDataDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'spatialdata'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadImage,
    restoreState,
    spatialDataSelection,
    isCurrentDatasetLoad,
    whenCommitted,
    showViewWhenCommitted,
    notifyFallbackWhenCommitted,
    reportDatasetStep,
    loadPyramidImageInBackground,
  } = load
  const { appendDebugEvent } = dependencies.callbacks
  const { getSpatialDataset } = dependencies.loaders
  const {
    setDatasetPlatform,
    setGenePanelState,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    setSpatialDataControlState,
  } = dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)

  whenCommitted(() => {
    setDatasetPlatform('spatialdata')
    setShowCellBoundaries(restoreState.showCellBoundaries ?? true)
    setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
    setGenePanelState(genePanelLoadStarted(requestedUrl))
  })
  if (spatialDataSelection !== undefined) {
    showViewWhenCommitted(() => {
      setSpatialDataSelection(requestedUrl, spatialDataSelection)
    })
  }
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    ...(spatialDataSelection === undefined ? {} : { spatialDataSelection }),
    signal,
  })

  if (!isCurrentDatasetLoad()) {
    return
  }

  // The image needs only the store's metadata and units, not the
  // shapes that place the table's rows, so it opens alongside them.
  // Units estimated from those shapes come with the rows, so until
  // then the image is shown at one micrometre per unit.
  if (loadImage) {
    loadPyramidImageInBackground(dataset, { provisional: true })
    loadPyramidImageInBackground(dataset)
  }

  if (isSpatialDataSummaryDataset(dataset)) {
    const summary = await dataset.summary({ signal })

    // The summary can read the table; another load may have
    // replaced this one meanwhile.
    if (!isCurrentDatasetLoad()) {
      return
    }

    const selection = spatialDataSelectionFor(detection.baseUrl, spatialDataSelection)
    whenCommitted(() => {
      setSpatialDataControlState(spatialDataControlReady(summary, selection))
    })
    appendDebugEvent(spatialDataViewLogLine(summary))

    // A link, manifest or collection can name a coordinate system the
    // store lacks, and a section would then be shown out of its
    // registration.
    if (
      selection.coordinateSystem !== undefined &&
      selection.coordinateSystem !== summary.coordinateSystem
    ) {
      notifyFallbackWhenCommitted({
        source: 'SpatialData view',
        message: `The store has no coordinate system ${selection.coordinateSystem}, so it opened in ${summary.coordinateSystem}.`,
        action: `Name one of its coordinate systems (${summary.coordinateSystems.join(', ')}), or choose one in View options.`,
        coalesceKey: `spatialdata-coordinate-system:${requestedUrl}`,
      })
    }
  }

  if (!(await loadAnnDataOverview(dataset, 'SpatialData'))) {
    return
  }

  if (!loadImage) {
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
  }
}

export async function loadAteraDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'atera'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadImage,
    restoreState,
    restoredPlane,
    channelOptions,
    isCurrentDatasetLoad,
    whenCommitted,
    notifyFallbackWhenCommitted,
    reportDatasetStep,
    loadMorphologyInBackground,
  } = load
  const { getSpatialDataset, loadMorphologyImage } = dependencies.loaders
  const {
    setDatasetPlatform,
    setGenePanelState,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    setAteraImageState,
  } = dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)

  whenCommitted(() => {
    setDatasetPlatform('atera')
    setShowCellBoundaries(restoreState.showCellBoundaries ?? true)
    setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
    setGenePanelState(genePanelLoadStarted(requestedUrl))
  })
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    signal,
  })

  if (!(await loadAnnDataOverview(dataset, 'Atera'))) {
    return
  }

  if (!isAteraMorphologyDataset(dataset)) {
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    return
  }

  // The 2D image unless the link asks for the 3D DAPI stack (or there
  // is no 2D image). The choice is offered when there are both.
  const [morphologyUrl, morphology3dUrl] = await Promise.all([
    dataset.morphologyUrl(),
    dataset.morphology3dUrl(),
  ])

  if (!isCurrentDatasetLoad()) {
    return
  }

  const imageChoice =
    morphology3dUrl !== null &&
    (morphologyUrl === null || parseAteraImageChoice(restoreState.ateraImage) === '3d')
      ? '3d'
      : '2d'
  const imageUrl = imageChoice === '3d' ? morphology3dUrl : morphologyUrl

  if (morphologyUrl !== null && morphology3dUrl !== null) {
    whenCommitted(() => {
      setAteraImageState(ateraImageControlReady(imageChoice))
    })
  }

  if (!loadImage) {
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    return
  }

  // morphology_2d is a multi-file OME-TIFF like Xenium's
  // morphology_focus, so it opens through the same loader; the 3D
  // stack is one OME-TIFF with an IFD per plane, which gets the
  // `Z plane` control.
  loadMorphologyInBackground(
    async () =>
      imageUrl === null
        ? null
        : loadMorphologyImage(requestedUrl, {
            candidates: [imageUrl],
            signal,
            onFallback: notifyFallbackWhenCommitted,
            ...restoredPlane,
            // A manifest's sidecar covers the 2D channel files only.
            ...(imageChoice === '3d' ? { zchunkStoreUrl: null } : {}),
          }),
    channelOptions,
  )
}

export async function loadMerscopeDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'merscope'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadImage,
    restoreState,
    channelDisplay,
    isCurrentDatasetLoad,
    whenCommitted,
    notifyFallbackWhenCommitted,
    reportDatasetStep,
    loadMorphologyInBackground,
  } = load
  const { appendDebugEvent } = dependencies.callbacks
  const { getSpatialDataset } = dependencies.loaders
  const {
    setDatasetPlatform,
    setGenePanelState,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    setMerscopeImageState,
    setMerscopeTranscripts,
  } = dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)

  const { cellBoundaries, cellBoundariesByteLength, detectedTranscripts } =
    detection.files
  // Boundaries are read whole, so a large file waits until they are
  // turned on. A size the host did not send counts as small.
  const boundariesTooLarge =
    cellBoundariesByteLength !== undefined &&
    cellBoundariesByteLength > MERSCOPE_BOUNDARIES_AUTOLOAD_MAX_BYTES
  whenCommitted(() => {
    setDatasetPlatform('merscope')
    // Its Transcripts section reads the file when first opened.
    setMerscopeTranscripts(
      detectedTranscripts === undefined
        ? null
        : urlFileName(datasetFileUrl(detection.baseUrl, detectedTranscripts)),
    )
    setShowCellBoundaries(
      restoreState.showCellBoundaries ??
        (cellBoundaries !== undefined && !boundariesTooLarge),
    )
    setShowNucleusBoundaries(false)
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    setGenePanelState(genePanelLoadStarted(requestedUrl))
  })
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    signal,
  })

  if (!(await loadAnnDataOverview(dataset, 'MERSCOPE'))) {
    return
  }

  if (!isMerscopeSummaryDataset(dataset)) {
    return
  }

  const summary = await dataset.summary({ signal })

  if (!isCurrentDatasetLoad()) {
    return
  }

  appendDebugEvent(
    `MERSCOPE table: ${summary.cellCount.toLocaleString()} cells, ${summary.geneCount.toLocaleString()} genes${
      summary.blankColumnCount > 0
        ? `; ${summary.blankColumnCount.toLocaleString()} Blank columns summed into blank_count`
        : ''
    }${
      summary.emptyColumns.length > 0
        ? `; empty columns left out: ${summary.emptyColumns.join(', ')}`
        : ''
    }; boundaries ${
      summary.cellBoundaries === null
        ? 'not found'
        : `${summary.cellBoundaries.fileName}${
            summary.cellBoundaries.byteLength === undefined
              ? ''
              : ` (${formatMegabytes(summary.cellBoundaries.byteLength)})`
          }`
    }`,
  )

  const unmatched = summary.countsOnlyCells + summary.metadataOnlyCells

  if (unmatched > 0) {
    notifyFallbackWhenCommitted({
      source: 'Dataset overview',
      message: `${unmatched.toLocaleString()} MERSCOPE cells are in only one of the two cell tables and are not shown.`,
      detail: `${summary.countsOnlyCells.toLocaleString()} only in the cell-by-gene counts, ${summary.metadataOnlyCells.toLocaleString()} only in the cell metadata.`,
      coalesceKey: `merscope-unmatched:${requestedUrl}`,
    })
  }

  if (
    boundariesTooLarge &&
    summary.cellBoundaries !== null &&
    restoreState.showCellBoundaries === undefined
  ) {
    notifyFallbackWhenCommitted({
      source: 'Cell boundaries',
      message: `${summary.cellBoundaries.fileName} is ${formatMegabytes(
        cellBoundariesByteLength,
      )} and is read whole, so cell boundaries start off.`,
      action: 'Turn on Cell boundaries to download it.',
      coalesceKey: `merscope-boundaries-size:${requestedUrl}`,
    })
  }

  if (!isMerscopeImageDataset(dataset)) {
    return
  }

  const imageOptions = await dataset.imageOptions().catch((error: unknown) => {
    if (isAbortError(error)) {
      throw error
    }

    notifyFallbackWhenCommitted({
      source: 'Morphology image',
      message: `The MERSCOPE .vzg image file could not be read: ${readErrorMessage(error)}`,
      action: 'Cells and boundaries are shown without an image.',
      coalesceKey: `merscope-vzg:${requestedUrl}`,
    })
    return null
  })

  if (!isCurrentDatasetLoad() || imageOptions === null) {
    return
  }

  // One stain and plane at a time, each read whole from the .vzg. A
  // large default waits to be chosen in the Image section.
  const { choice, deferred } = loadImage
    ? merscopeImageForLoad(imageOptions, restoreState.merscopeImage)
    : { choice: null, deferred: false }
  whenCommitted(() => {
    setMerscopeImageState(merscopeImageControlReady(imageOptions, choice))
  })

  if (deferred) {
    const { stain, z } = imageOptions.defaultChoice
    notifyFallbackWhenCommitted({
      source: 'Morphology image',
      message: `The ${stain} z${z} image is ${formatMerscopeImageSize(
        merscopeImageByteLength(imageOptions, imageOptions.defaultChoice) ?? 0,
      )} in ${imageOptions.fileName} and is read whole, so it is not loaded yet.`,
      action: 'Choose a stain in the Image section to load it.',
      coalesceKey: `merscope-image-size:${requestedUrl}`,
    })
  }

  if (choice === null) {
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    return
  }

  const label = `${choice.stain} z${choice.z}`
  const total = merscopeImageByteLength(imageOptions, choice) ?? 0
  setMorphologyState(morphologyLoadStarted(requestedUrl))
  appendDebugEvent(
    `MERSCOPE ${label} image loading from ${imageOptions.fileName} (${formatMerscopeImageSize(total)})`,
  )
  loadMorphologyInBackground(async () => {
    const imageSource = await dataset.imageSource(choice, {
      signal,
      onFallback: notifyFallbackWhenCommitted,
      onProgress: (received, size) => {
        appendDebugEvent(
          `MERSCOPE ${label} image: ${formatMerscopeImageSize(received)} of ${formatMerscopeImageSize(size)}`,
          { coalesceKey: `merscope-image-progress:${requestedUrl}` },
        )
      },
    })

    if (imageSource.kind !== 'pyramid') {
      return null
    }

    return morphologyImageFromPyramidLoader(imageSource.loader.url, imageSource.loader, {
      onFallback: notifyFallbackWhenCommitted,
      signal,
      ...(imageSource.openChannelLoader === undefined
        ? {}
        : { openImage: imageSource.openChannelLoader }),
    })
  }, channelDisplay)
}

export async function loadCosmxDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'cosmx'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    restoreState,
    isCurrentDatasetLoad,
    whenCommitted,
    notifyFallbackWhenCommitted,
    reportDatasetStep,
  } = load
  const { appendDebugEvent } = dependencies.callbacks
  const { getSpatialDataset } = dependencies.loaders
  const {
    setDatasetPlatform,
    setGenePanelState,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
  } = dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)

  const { polygons, polygonsByteLength } = detection.files
  // Outlines are read whole, so a large polygons file waits until
  // they are turned on. A size the host did not send counts as small.
  const polygonsTooLarge =
    polygonsByteLength !== undefined &&
    polygonsByteLength > COSMX_BOUNDARIES_AUTOLOAD_MAX_BYTES
  whenCommitted(() => {
    setDatasetPlatform('cosmx')
    setShowCellBoundaries(
      restoreState.showCellBoundaries ?? (polygons !== undefined && !polygonsTooLarge),
    )
    setShowNucleusBoundaries(false)
    setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    setGenePanelState(genePanelLoadStarted(requestedUrl))
  })
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    signal,
  })

  if (!(await loadAnnDataOverview(dataset, 'CosMx'))) {
    return
  }

  if (!isCosmxSummaryDataset(dataset)) {
    return
  }

  const summary = await dataset.summary({ signal })

  if (!isCurrentDatasetLoad()) {
    return
  }

  const controls = summary.negativeProbeColumns + summary.systemControlColumns
  appendDebugEvent(
    `CosMx table: ${summary.cellCount.toLocaleString()} cells, ${summary.geneCount.toLocaleString()} targets in ${summary.fovCount.toLocaleString()} FOVs${
      controls > 0 ? `; ${controls.toLocaleString()} control columns summed per cell` : ''
    }${
      summary.emptyColumns.length > 0
        ? `; empty columns left out: ${summary.emptyColumns.join(', ')}`
        : ''
    }; ${
      summary.pixelSize.source === 'unknown'
        ? 'pixel size unknown'
        : `${summary.pixelSize.micronsPerPixel.toPrecision(5)} µm per pixel (${summary.pixelSize.source === 'manifest' ? 'manifest' : 'FOV positions'})`
    }; polygons ${
      summary.polygons === null
        ? 'not found'
        : `${summary.polygons.fileName}${
            summary.polygons.byteLength === undefined
              ? ''
              : ` (${formatMegabytes(summary.polygons.byteLength)})`
          }`
    }`,
  )

  if (summary.pixelSize.source === 'unknown') {
    notifyFallbackWhenCommitted({
      source: 'Dataset overview',
      message:
        'These CosMx files do not record a pixel size, so positions and distances are in pixels, shown as µm.',
      action:
        'Open the run through a manifest with "options.micronsPerPixel" set to the instrument\'s pixel size (in its ReadMe) to show micrometres.',
      coalesceKey: `cosmx-pixel-size:${requestedUrl}`,
    })
  }

  const unmatched = summary.countsOnlyCells + summary.metadataOnlyCells

  if (unmatched > 0) {
    notifyFallbackWhenCommitted({
      source: 'Dataset overview',
      message: `${unmatched.toLocaleString()} CosMx cells are in only one of the count matrix and the cell metadata and are not shown.`,
      detail: `${summary.countsOnlyCells.toLocaleString()} only in the count matrix, ${summary.metadataOnlyCells.toLocaleString()} only in the cell metadata.`,
      coalesceKey: `cosmx-unmatched:${requestedUrl}`,
    })
  }

  if (
    polygonsTooLarge &&
    summary.polygons !== null &&
    restoreState.showCellBoundaries === undefined
  ) {
    notifyFallbackWhenCommitted({
      source: 'Cell boundaries',
      message: `${summary.polygons.fileName} is ${formatMegabytes(
        polygonsByteLength,
      )} and is read whole, so cell boundaries start off.`,
      action: 'Turn on Cell boundaries to download it.',
      coalesceKey: `cosmx-boundaries-size:${requestedUrl}`,
    })
  }
}

export async function loadImageDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'image'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadStartedAt,
    loadImage,
    viewChange,
    restoreState,
    restoredPlane,
    channelDefaults,
    channelDisplay,
    isCurrentDatasetLoad,
    whenCommitted,
    showViewWhenCommitted,
    notifyFallbackWhenCommitted,
    reportDatasetStep,
    commit,
    committedRequestId,
    logUnmatchedChannelDefaults,
    loadPyramidImageInBackground,
  } = load
  const { appendDebugEvent, queueAutoContrast, recordTelemetry } = dependencies.callbacks
  const { getSpatialDataset } = dependencies.loaders
  const { initialShareableStateRef } = dependencies.refs
  const {
    setDatasetPlatform,
    setGenePanelState,
    setLoadState,
    setMorphologyChannelSettings,
    setMorphologyImage,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    setImageCellsState,
  } = dependencies.setters
  const loadAnnDataOverview = annDataOverviewLoader(load, dependencies)

  const imageCellsView =
    detection.platform === 'image' ? (viewChange?.imageCellsView ?? undefined) : undefined

  if (detection.platform === 'image') {
    // Reads by the image's URL go to this view once it is on screen.
    showViewWhenCommitted(() => {
      setImageCellsView(requestedUrl, imageCellsView)
    })
  }

  if (detection.platform === 'image' && imageCellsView !== undefined) {
    whenCommitted(() => {
      setDatasetPlatform('image-cells')
      // The outlines were what the image showed; they stay on as cells.
      setShowCellBoundaries(true)
      setShowNucleusBoundaries(false)
      setGenePanelState(genePanelLoadStarted(requestedUrl))
    })
    const dataset = await getSpatialDataset(detection.baseUrl, {
      onH5adLoadProgress: reportDatasetStep,
      detection,
      imageCellsView,
      signal,
    })

    if (!isCurrentDatasetLoad()) {
      return
    }

    // The section and the loading list follow the measurement while the
    // image view stays on screen (34-D8).
    const unfollow = isSegmentedImageLifecycleDataset(dataset)
      ? dataset.followMeasurement((progress) => {
          if (isCurrentDatasetLoad()) {
            setImageCellsState?.((state) =>
              imageCellsProgress(state, requestedUrl, progress),
            )
          }
        })
      : () => undefined

    try {
      if (loadImage) {
        loadPyramidImageInBackground(dataset)
      }

      if (!(await loadAnnDataOverview(dataset, 'Image cells'))) {
        return
      }

      if (isSegmentedImageLifecycleDataset(dataset)) {
        const summary = await dataset.summary({ signal })

        if (isCurrentDatasetLoad()) {
          setImageCellsState?.({
            status: 'ready',
            url: requestedUrl,
            view: imageCellsView,
            summary,
          })
        }
      }
    } finally {
      unfollow()
    }

    if (!loadImage) {
      setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
    }

    return
  }

  if (detection.platform === 'image') {
    whenCommitted(() => {
      setDatasetPlatform('image')
      setShowCellBoundaries(false)
      setShowNucleusBoundaries(false)
      setMorphologyState(morphologyLoadStarted(detection.imageUrl))
    })
    const dataset = await getSpatialDataset(detection.baseUrl, {
      detection,
      signal,
      onH5adLoadProgress: reportDatasetStep,
    })
    const [meta, imageSource] = await Promise.all([dataset.meta(), dataset.image()])

    if (!isCurrentDatasetLoad()) {
      return
    }

    for (const notice of dataset.imageNotices?.() ?? []) {
      notifyFallbackWhenCommitted(notice)
    }

    if (imageSource?.kind !== 'pyramid') {
      throw new Error('Image-only sources must expose a tiled TIFF pyramid.')
    }

    const image = await morphologyImageFromPyramidLoader(
      detection.imageUrl,
      imageSource.loader,
      {
        onFallback: notifyFallbackWhenCommitted,
        signal,
        ...(imageSource.openChannelLoader === undefined
          ? {}
          : { openImage: imageSource.openChannelLoader }),
        ...restoredPlane,
      },
    )

    if (!isCurrentDatasetLoad()) {
      return
    }

    const enabledChannelIds = imageDatasetChannelIds(
      image.channelLoaders,
      restoreState.morphologyEnabledChannelIds,
    )
    const channelSettings = createMorphologyChannelSettings(image, {
      ...(enabledChannelIds === undefined ? {} : { enabledChannelIds }),
      ...channelDisplay,
    })

    commit()
    logUnmatchedChannelDefaults(image, channelDefaults)
    setMorphologyImage(image)
    setMorphologyChannelSettings((current) =>
      mergeMorphologyChannelSettings({
        baseChannelIds: image.channelLoaders.map((channel) => channel.info.id),
        currentSettings: current,
        nextBaseSettings: channelSettings,
      }),
    )
    queueAutoContrast(
      channelsToAutoContrastOnLoad(image.channelLoaders, channelSettings),
      { requestId: committedRequestId(), signal },
    )
    setMorphologyState(morphologyLoadReady(detection.imageUrl))
    initialShareableStateRef.current = null
    setLoadState(datasetLoadReady(requestedUrl, 0))
    appendDebugEvent(
      `Image ready: ${Math.round(
        meta.extent.maxX - meta.extent.minX,
      ).toLocaleString()} x ${Math.round(
        meta.extent.maxY - meta.extent.minY,
      ).toLocaleString()} µm in ${formatElapsed(loadStartedAt)}`,
    )
    recordTelemetry(
      telemetryEvent('dataset.load', 'success', {
        startedAt: loadStartedAt,
        detail: 'image-only source',
      }),
    )
    return
  }
}

export async function loadVisiumHdDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
  detection: DetectionOf<'visium-hd'>,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadStartedAt,
    loadImage,
    restoreState,
    isCurrentDatasetLoad,
    whenCommitted,
    notifyFallbackWhenCommitted,
    reportDatasetStep,
    commit,
  } = load
  const { appendDebugEvent, recordTelemetry } = dependencies.callbacks
  const { getSpatialDataset } = dependencies.loaders
  const { initialShareableStateRef } = dependencies.refs
  const {
    setDatasetPlatform,
    setGenePanelState,
    setLoadState,
    setFlatMorphologyImage,
    setMorphologyState,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
    setSpatialGridCells,
    setVisiumHdControlState,
  } = dependencies.setters

  whenCommitted(() => {
    setDatasetPlatform('visium-hd')
    setShowCellBoundaries(restoreState.showCellBoundaries ?? false)
    setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
  })
  const dataset = await getSpatialDataset(detection.baseUrl, {
    onH5adLoadProgress: reportDatasetStep,
    detection,
    signal,
  })

  if (!isVisiumHdOverviewDataset(dataset)) {
    throw new Error('Detected Visium HD dataset does not expose binned outputs.')
  }

  if (dataset.genePanel !== undefined) {
    whenCommitted(() => {
      setGenePanelState(genePanelLoadStarted(requestedUrl))
    })
    void dataset
      .genePanel(undefined, { signal })
      .then((genes) => {
        if (!isCurrentDatasetLoad()) {
          return
        }

        whenCommitted(() => {
          setGenePanelState(genePanelLoadReady(requestedUrl, genes))
        })
        appendDebugEvent(
          `Visium HD gene panel ready: ${genes.length.toLocaleString()} genes`,
        )
      })
      .catch((error) => {
        if (isAbortError(error)) {
          return
        }

        if (!isCurrentDatasetLoad()) {
          return
        }

        whenCommitted(() => {
          setGenePanelState(
            genePanelLoadFailed(
              requestedUrl,
              createStructuredLoadError('Gene panel', error),
            ),
          )
        })
        appendDebugEvent('Visium HD gene panel failed')
      })
  }

  const [overview, meta] = await Promise.all([
    dataset.readBinnedOverview(undefined, { signal }),
    dataset.meta(),
  ])

  if (!isCurrentDatasetLoad()) {
    return
  }

  commit()
  setSpatialGridCells(visiumHdOverviewToGridCellColumns(overview))
  setVisiumHdControlState(
    visiumHdControlStateFromOverview(
      requestedUrl,
      detection.bins.map((bin) => bin.binSizeMicrometers),
      overview,
    ),
  )
  initialShareableStateRef.current = null
  setLoadState(datasetLoadReady(requestedUrl, overview.gridCells.ids.length))
  appendDebugEvent(
    `Visium HD ready: ${overview.gridCells.ids.length.toLocaleString()} ${overview.binSizeMicrometers} µm bins in ${formatElapsed(
      loadStartedAt,
    )}`,
  )
  recordTelemetry(
    telemetryEvent('dataset.load', 'success', {
      startedAt: loadStartedAt,
      detail: `${overview.gridCells.ids.length.toLocaleString()} Visium HD bins`,
    }),
  )

  if (loadImage) {
    void dataset
      .image(undefined, { onFallback: notifyFallbackWhenCommitted })
      .then((imageSource) => {
        if (!isCurrentDatasetLoad()) {
          return
        }

        const flatImage = flatMorphologyImageFromSource(imageSource, meta)

        if (flatImage === null) {
          setMorphologyState(IDLE_MORPHOLOGY_LOAD_STATE)
          return
        }

        setFlatMorphologyImage(flatImage)
        setMorphologyState(morphologyLoadReady(flatImage.url))
        appendDebugEvent('Visium HD tissue image ready')
      })
      .catch((error) => {
        if (isAbortError(error)) {
          return
        }

        if (!isCurrentDatasetLoad()) {
          return
        }

        setMorphologyState(
          morphologyLoadFailed(
            requestedUrl,
            createStructuredLoadError('Morphology image', error),
          ),
        )
        appendDebugEvent('Visium HD tissue image failed')
      })
  }
}

export async function loadXeniumDataset(
  load: PlatformDatasetLoad,
  dependencies: PlatformDatasetLoadDependencies,
): Promise<void> {
  const {
    requestedUrl,
    signal,
    loadStartedAt,
    loadImage,
    restoreState,
    restoredPlane,
    channelOptions,
    isCurrentDatasetLoad,
    whenCommitted,
    notifyFallbackWhenCommitted,
    commit,
    committedRequestId,
    loadMorphologyInBackground,
    showStep,
    startDatasetWarmup,
  } = load
  const { appendDebugEvent, recordTelemetry } = dependencies.callbacks
  const {
    loadAnnotationGroups,
    loadDatasetOverview,
    loadGenePanel,
    loadMorphologyImage,
  } = dependencies.loaders
  const { initialShareableStateRef } = dependencies.refs
  const {
    setAnnotationGroupState,
    setDatasetPlatform,
    setGenePanelState,
    setLoadState,
    setOverviewCells,
    setSelectedAnnotationGroupId,
    setShowCellBoundaries,
    setShowNucleusBoundaries,
  } = dependencies.setters

  whenCommitted(() => {
    setDatasetPlatform('xenium')
    setShowCellBoundaries(restoreState.showCellBoundaries ?? true)
    setShowNucleusBoundaries(restoreState.showNucleusBoundaries ?? false)
    setAnnotationGroupState(annotationGroupLoadStarted(requestedUrl))
    setGenePanelState(genePanelLoadStarted(requestedUrl))
    startDatasetWarmup(requestedUrl, committedRequestId())
  })

  void loadGenePanel(requestedUrl, {
    signal,
    onFallback: notifyFallbackWhenCommitted,
  })
    .then((genes) => {
      if (!isCurrentDatasetLoad()) {
        return
      }

      whenCommitted(() => {
        setGenePanelState(genePanelLoadReady(requestedUrl, genes))
      })
      appendDebugEvent(`Gene panel ready: ${genes.length.toLocaleString()} genes`)
    })
    .catch((error) => {
      if (isAbortError(error)) {
        return
      }

      if (!isCurrentDatasetLoad()) {
        return
      }

      whenCommitted(() => {
        setGenePanelState(
          genePanelLoadFailed(
            requestedUrl,
            createStructuredLoadError('Gene panel', error),
          ),
        )
      })
      appendDebugEvent('Gene panel failed')
    })

  void loadAnnotationGroups(requestedUrl, { signal })
    .then((groups) => {
      if (!isCurrentDatasetLoad()) {
        return
      }

      whenCommitted(() => {
        setAnnotationGroupState(annotationGroupLoadReady(requestedUrl, groups))
        setSelectedAnnotationGroupId(
          defaultAnnotationGroupId(groups) ?? ALL_ANNOTATION_GROUP_ID,
        )
      })
      appendDebugEvent(`Annotation sets ready: ${groups.length.toLocaleString()} groups`)
    })
    .catch((error) => {
      if (isAbortError(error)) {
        return
      }

      if (!isCurrentDatasetLoad()) {
        return
      }

      whenCommitted(() => {
        setAnnotationGroupState(
          annotationGroupLoadFailed(
            requestedUrl,
            createStructuredLoadError('Annotations', error),
          ),
        )
      })
      appendDebugEvent('Annotation sets failed')
    })

  const cells = await loadDatasetOverview(requestedUrl, {
    includeCellIds: true,
    limit: null,
    signal,
    onFallback: notifyFallbackWhenCommitted,
    onProgress: (...step) => {
      appendDebugEvent(...step)
      showStep(step[0])
    },
  })

  if (!isCurrentDatasetLoad()) {
    return
  }

  commit()
  setOverviewCells(overviewCellsToLayerData(cells))
  initialShareableStateRef.current = null
  setLoadState(datasetLoadReady(requestedUrl, cells.length))
  appendDebugEvent(
    `Dataset ready: ${cells.length.toLocaleString()} cells in ${formatElapsed(
      loadStartedAt,
    )}`,
  )
  recordTelemetry(
    telemetryEvent('dataset.load', 'success', {
      startedAt: loadStartedAt,
      detail: `${cells.length.toLocaleString()} cells`,
    }),
  )

  if (!loadImage) {
    return
  }

  // A run whose manifest declares it has no image shows none.
  loadMorphologyInBackground(
    async () =>
      xeniumMorphologyAbsent(requestedUrl)
        ? null
        : loadMorphologyImage(requestedUrl, {
            signal,
            onFallback: notifyFallbackWhenCommitted,
            ...restoredPlane,
          }),
    channelOptions,
  )
}

export function mergeMorphologyChannelSettings(options: {
  readonly baseChannelIds: readonly string[]
  readonly currentSettings: readonly MorphologyChannelSetting[]
  readonly nextBaseSettings: readonly MorphologyChannelSetting[]
}): readonly MorphologyChannelSetting[] {
  const baseChannelIds = new Set(options.baseChannelIds)
  const preservedSettings = options.currentSettings.filter(
    (setting) => !baseChannelIds.has(setting.id),
  )

  return [...options.nextBaseSettings, ...preservedSettings]
}

// The matrix a link reads, with its genes, or why it cannot be: this table has
// no such matrix, or reading it failed. Null for /X, which is read at load.
type ChosenExpressionMatrix =
  | { readonly matrix: string; readonly read: ExpressionMatrixGenes }
  | { readonly unavailable: string }

async function readChosenExpressionMatrix(
  dataset: H5adLifecycleDataset,
  wanted: string | undefined,
  matrices: readonly string[] | null,
  signal: AbortSignal,
): Promise<ChosenExpressionMatrix | null> {
  if (wanted === undefined || wanted === DEFAULT_EXPRESSION_MATRIX) {
    return null
  }

  if (
    matrices === null ||
    !matrices.includes(wanted) ||
    dataset.expressionGenes === undefined
  ) {
    return { unavailable: `this table has no ${wanted}` }
  }

  try {
    return { matrix: wanted, read: await dataset.expressionGenes(wanted, { signal }) }
  } catch (error) {
    if (isAbortError(error)) throw error

    return {
      unavailable: `${wanted} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

interface SegmentedImageLifecycleDataset {
  followMeasurement(listener: (progress: CellMeasurementProgress) => void): () => void
  summary(options?: LoadReadOptions): Promise<SegmentedImageSummary>
}

function isSegmentedImageLifecycleDataset(
  dataset: unknown,
): dataset is SegmentedImageLifecycleDataset {
  return hasFunction(dataset, 'followMeasurement') && hasFunction(dataset, 'summary')
}

function isH5adLifecycleDataset(dataset: unknown): dataset is H5adLifecycleDataset {
  return (
    hasFunction(dataset, 'overview') &&
    hasFunction(dataset, 'genePanel') &&
    hasFunction(dataset, 'annotationGroups') &&
    hasFunction(dataset, 'embeddingOptions') &&
    hasFunction(dataset, 'metadataTracks')
  )
}

export function isNativeRgbMorphologyImage(image: MorphologyImage): boolean {
  return (
    image.channelLoaders.length === 3 &&
    image.channelLoaders.every((channel) => channel.info.alphaFromIntensity === false)
  )
}

function isAteraMorphologyDataset(dataset: unknown): dataset is AteraMorphologyDataset {
  return hasFunction(dataset, 'morphologyUrl')
}

export function isVisiumLifecycleDataset(
  dataset: unknown,
): dataset is VisiumLifecycleDataset {
  return (
    isH5adLifecycleDataset(dataset) &&
    hasFunction(dataset, 'meta') &&
    hasFunction(dataset, 'visiumSummary') &&
    hasFunction(dataset, 'tissueImage')
  )
}

function isSpatialDataSummaryDataset(
  dataset: unknown,
): dataset is SpatialDataSummaryDataset {
  return hasFunction(dataset, 'summary')
}

function isMerscopeSummaryDataset(dataset: unknown): dataset is MerscopeSummaryDataset {
  return hasFunction(dataset, 'summary')
}

function isCosmxSummaryDataset(dataset: unknown): dataset is CosmxSummaryDataset {
  return hasFunction(dataset, 'summary')
}

function isMerscopeImageDataset(dataset: unknown): dataset is MerscopeImageDataset {
  return hasFunction(dataset, 'imageOptions') && hasFunction(dataset, 'imageSource')
}

function formatMegabytes(byteLength: number): string {
  return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`
}

function hasFunction<T extends string>(
  value: unknown,
  key: T,
): value is Record<T, (...args: never[]) => unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    key in value &&
    typeof (value as Record<T, unknown>)[key] === 'function'
  )
}
