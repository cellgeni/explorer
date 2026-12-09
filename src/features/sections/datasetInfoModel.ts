import { useSyncExternalStore } from 'react'
import type { Dispatch, FormEventHandler, SetStateAction } from 'react'
import { scaffoldDeckLayerCount } from '../../components/viewerCoreModel'
import type { PerformanceBudget } from '../../data/performanceBudget'
import type { AnnDataVisiumView } from '../../datasets/h5adDataset'
import { DATASET_READER_NAMES, type DatasetReader } from '../../datasets/datasetReader'
import { isS3Address, type S3Settings } from '../../utils/s3Address'
import {
  grantS3Access,
  revokeS3Access,
  s3AccessGrants,
  subscribeS3Access,
  type S3AccessDestination,
  type S3AccessGrant,
  type S3Credentials,
} from '../../data/s3Access'
import type { SpatialDataSelection } from '../../datasets/spatialDataDataset'
import type { DatasetCollection } from '../../datasets/datasetCollection'
import type { VisiumImageKind } from '../../datasets/visiumFormat'
import type { VisiumHdBinSizeMicrometers } from '../../datasets/visiumHdDataset'
import {
  MAX_BOUNDARY_VIEWPORT_CELL_LIMIT,
  normalizeBoundaryCellLimit,
} from '../../rendering/boundaryViewport'
import { bundledDeckVersion } from '../../rendering/deckLayers'
import {
  subscribeZarrCodecWorkerFailure,
  zarrCodecWorkerFailure,
  zarrCodecWorkerNotice,
  type ZarrCodecWorkerFailure,
} from '../../zarr/zarrCodecWorkerStatus'
import type {
  AppendDebugEvent,
  DebugLogEntry,
  FallbackNoticeEntry,
} from '../app-shell/appRuntimeModel'
import type {
  CellFeatureMatrixCapabilityState,
  DatasetDiagnosticsState,
} from '../dataset/datasetLoadModel'
import type { DatasetManifestAbout } from '../dataset/datasetManifestModel'
import type { SpatialDataControlState } from '../dataset/spatialDataModel'
import type { VisiumHdControlState } from '../dataset/visiumHdModel'
import type { VisiumControlState } from '../dataset/visiumModel'
import type { MerscopeImageControlState } from '../dataset/merscopeImageModel'
import type { AteraImageChoice, AteraImageControlState } from '../dataset/ateraImageModel'
import type { MerscopeImageChoice } from '../../datasets/merscopeDataset'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import { PLATFORM_NAMES, type AppPlatformKind } from '../app-shell/platformAdapter'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import { micrometersPerPixelY, type UnitsDescriptor } from '../../data/coords'
import { linkLeavesOutAccess } from '../../data/shareableState'
import type { SlideImagesSource } from './slideImagesModel'
import { useZarrStoreAtAddress } from '../store-structure/useZarrStoreAtAddress'
import { datasetFileUrl } from '../../data/datasetFiles'
import { RUN_METRICS_FILE, loadRunMetrics, type RunMetrics } from '../../data/runMetrics'
import { shareLinkContents } from './shareLinkContents'

// The dataset itself: opening one, sharing it, what it is, its view options
// and diagnostics (plan 15.2-A): the info drawer, the dataset
// menu, Share and Settings.
export interface DatasetInfoModel {
  // What is open, for the info drawer's Dataset section (15.2-F). Empty
  // before a dataset is ready.
  readonly facts: readonly DatasetFact[]
  // The dataset image, when it stores slide images beside it (SVS).
  readonly slideImages: SlideImagesSource | null
  readonly open: OpenDatasetModel
  readonly share: ShareLinkModel
  readonly about: DatasetManifestAbout | null
  // The open collection's name, description and source, shown beside the
  // open section's (a11y-ui review ISS-074).
  readonly collectionAbout: DatasetManifestAbout | null
  // The run's QC metrics file, for a run folder that writes one.
  readonly runMetrics: RunMetricsSource | null
  readonly viewOptions: DatasetViewOptionsModel
  readonly diagnostics: DatasetDiagnosticsModel
}

// A collection's name, description and source, as a dataset's About shows
// them; null when it has none.
export function collectionAboutFor(
  collection: Pick<DatasetCollection, 'name' | 'description' | 'source'> | null,
): DatasetManifestAbout | null {
  if (collection === null) return null
  const { name, description, source } = collection
  if (name === undefined && description === undefined && source === undefined) return null
  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(source === undefined ? {} : { source }),
  }
}

export interface DatasetFact {
  readonly label: string
  readonly value: string
}

export interface DatasetFactsInput {
  readonly platform: AppPlatformKind
  readonly url: string
  // 'cells', 'spots' or 'bins'.
  readonly elementNoun: string
  readonly elementCount: number
  readonly geneCount: number | null
  // The dataset image's channels; custom image layers are not the dataset's.
  readonly channelCount: number
  readonly zPlaneCount: number
  // Time points of the dataset image; 1 unless it is a time series. Optional
  // for callers that never have one.
  readonly timePointCount?: number
  // Stage positions of the dataset image (plan 31), the same way.
  readonly positionCount?: number
  // What the positions are, in the plural: a BigDataViewer dataset's tiles or
  // views (plan 38). Stage positions by default.
  readonly positionPlural?: string
  // The dataset image is still being read (it reads after the cells).
  readonly imageLoading: boolean
  // A single RGB tissue image (Visium) rather than channels.
  readonly hasFlatImage: boolean
  // The image's full-resolution pixels and extent; null without an image or
  // when its size is not known (a hosted Visium PNG).
  readonly imageSize: DatasetImageSize | null
  readonly micrometersPerPixel: number | undefined
}

export interface DatasetImageSize {
  readonly width: number
  readonly height: number
  // Absent when the image's units are not known.
  readonly widthMicrometers?: number
  readonly heightMicrometers?: number
}

// A pyramid's level 0, or a flat tissue image (a Visium hires or lowres PNG)
// scaled back to the full-resolution pixels its scale factor is from.
export function datasetImageSize(
  loader: ImagePyramidLoader | null,
  flatImage: {
    readonly size?: readonly [number, number]
    readonly scaleFactor: number
    readonly micrometersPerPixel: number
  } | null,
): DatasetImageSize | null {
  if (loader !== null) {
    // Loaders read before their units are known (and test doubles) have none.
    const units = loader.units as UnitsDescriptor | undefined

    if (!Number.isFinite(loader.imageWidth) || !Number.isFinite(loader.imageHeight)) {
      return null
    }

    return {
      width: loader.imageWidth,
      height: loader.imageHeight,
      ...(units === undefined
        ? {}
        : {
            widthMicrometers: loader.imageWidth * units.micrometersPerPixel,
            heightMicrometers: loader.imageHeight * micrometersPerPixelY(units),
          }),
    }
  }

  if (flatImage?.size === undefined || !(flatImage.scaleFactor > 0)) {
    return null
  }

  const width = Math.round(flatImage.size[0] / flatImage.scaleFactor)
  const height = Math.round(flatImage.size[1] / flatImage.scaleFactor)
  return {
    width,
    height,
    widthMicrometers: width * flatImage.micrometersPerPixel,
    heightMicrometers: height * flatImage.micrometersPerPixel,
  }
}

function lengthText(micrometers: number, unit: 'µm' | 'mm'): string {
  return (unit === 'mm' ? micrometers / 1000 : micrometers).toLocaleString(undefined, {
    maximumSignificantDigits: 3,
  })
}

// "40,960 × 31,232 px · 8.7 × 6.64 mm", the extent only when the image is
// calibrated (it has a pixel size).
function imageSizeFact(size: DatasetImageSize, calibrated: boolean): string {
  const pixels = `${size.width.toLocaleString()} × ${size.height.toLocaleString()} px`

  const { widthMicrometers, heightMicrometers } = size

  if (!calibrated || widthMicrometers === undefined || heightMicrometers === undefined) {
    return pixels
  }

  const unit = Math.max(widthMicrometers, heightMicrometers) >= 1000 ? 'mm' : 'µm'
  return `${pixels} · ${lengthText(widthMicrometers, unit)} × ${lengthText(
    heightMicrometers,
    unit,
  )} ${unit}`
}

function imageFact(input: DatasetFactsInput): string {
  if (input.channelCount === 0) {
    if (input.hasFlatImage) return 'Tissue image'
    return input.imageLoading ? 'Loading…' : 'None'
  }

  const channels = `${input.channelCount.toLocaleString()} ${
    input.channelCount === 1 ? 'channel' : 'channels'
  }`
  const timePointCount = input.timePointCount ?? 1
  const positionCount = input.positionCount ?? 1

  return [
    channels,
    input.zPlaneCount > 1 ? `${input.zPlaneCount.toLocaleString()} z planes` : null,
    timePointCount > 1 ? `${timePointCount.toLocaleString()} time points` : null,
    positionCount > 1
      ? `${positionCount.toLocaleString()} ${input.positionPlural ?? 'stage positions'}`
      : null,
  ]
    .filter((part) => part !== null)
    .join(' · ')
}

// Platform, counts, image, its size, pixel size and address, exact where the top bar's
// summary chip rounds.
export function datasetFacts(input: DatasetFactsInput): readonly DatasetFact[] {
  const facts: DatasetFact[] = [
    { label: 'Platform', value: PLATFORM_NAMES[input.platform] },
  ]

  if (input.platform !== 'image') {
    facts.push({
      label: input.elementNoun.charAt(0).toUpperCase() + input.elementNoun.slice(1),
      value: input.elementCount.toLocaleString(),
    })
  }

  if (input.geneCount !== null) {
    facts.push({
      label: input.platform === 'image-cells' ? 'Channels measured' : 'Genes',
      value: input.geneCount.toLocaleString(),
    })
  }

  facts.push({ label: 'Image', value: imageFact(input) })

  if (input.imageSize !== null) {
    facts.push({
      label: 'Image size',
      value: imageSizeFact(input.imageSize, input.micrometersPerPixel !== undefined),
    })
  }

  if (input.micrometersPerPixel !== undefined) {
    facts.push({
      label: 'Pixel size',
      value: `${input.micrometersPerPixel.toLocaleString(undefined, {
        maximumSignificantDigits: 4,
      })} µm/px`,
    })
  }

  facts.push({ label: 'Address', value: input.url })
  return facts
}

export interface OpenDatasetModel {
  readonly datasetUrl: string
  readonly onDatasetUrlChange: (url: string) => void
  // The reader menu at the end of the address field: the reader Load Dataset
  // opens the address with, or null to detect it.
  readonly datasetReader: DatasetReader | null
  readonly onDatasetReaderChange: (reader: DatasetReader | null) => void
  // How an S3 address (`s3://bucket/key`) in the field is read: the endpoint,
  // region and addressing style beside it (src/utils/s3Address.ts).
  readonly s3Settings: S3Settings
  readonly onS3SettingsChange: (settings: S3Settings) => void
  // Credentials for private buckets, held by this tab only (s3Access.ts).
  readonly s3Access: S3AccessModel
  readonly shouldLoadMorphology: boolean
  readonly onShouldLoadMorphologyChange: (enabled: boolean) => void
  // "Tissue image" on Visium and Visium HD, "Morphology image" elsewhere.
  readonly morphologyLabel: string
  readonly boundaryCellLimit: number
  readonly maxBoundaryCellLimit: number
  readonly boundaryLimitDisabled: boolean
  readonly onBoundaryCellLimitChange: (limit: number) => void
  // Large outline sets drawn simplified when zoomed out (outlineDetail.ts).
  readonly simplifyOutlines: boolean
  readonly onSimplifyOutlinesChange: (enabled: boolean) => void
  readonly isLoading: boolean
  readonly onSubmit: FormEventHandler<HTMLFormElement>
  // Opens the structure drawer on a Zarr store's, a Parquet file's or an HDF5
  // file's address.
  readonly onBrowseStructure: (url: string) => void
  // The host says the address is a Zarr store that its name does not show,
  // such as a SpatialData `.sdata` folder, so Browse Store is offered.
  readonly zarrStoreAtAddress: boolean
  // Opens it on the folder an address names or is in, as its host lists it.
  readonly onBrowseFolder: (address: string) => void
  // Opens it on an HDF5 file picked from disk, which is read in place.
  readonly onBrowseLocalFile: (file: File) => void
}

export interface S3AccessModel {
  // The buckets this tab has credentials for.
  readonly grants: readonly S3AccessGrant[]
  // Binds credentials to one bucket, in place of any for it; throws with a
  // message for the form when they cannot be used.
  readonly onGrant: (destination: S3AccessDestination, credentials: S3Credentials) => void
  readonly onRevoke: (grant: S3AccessGrant) => void
}

// `copied-without-access` when the link leaves out credentials this tab
// reads one of its addresses with (S1): it opens nothing for others without
// their own access.
export type CopyLinkResult = 'copied' | 'copied-without-access' | 'failed'

export interface ShareLinkModel {
  // A dataset is loaded, so the link opens it.
  readonly canCopyLink: boolean
  // Resolves `failed` when the clipboard refused.
  readonly onCopyLink: () => Promise<CopyLinkResult>
  // What the link leaves out of the GeoJSON shapes, such as that they are too
  // large for it; null when it keeps them all.
  readonly shapesNotice: string | null
  // The parts of the view the link for the current state holds, such as
  // "view" and "genes" (shareLinkContents).
  readonly contents: () => readonly string[]
  // An image is open, whose contrast windows no link holds.
  readonly leavesOutContrast: boolean
}

// Platform view choices. Visium HD bin size is in the Bins
// section and the Visium tissue image and off-tissue spots to the Image and
// Spots sections; the Visium library and SpatialData choices stay here.
export interface DatasetViewOptionsModel {
  readonly visiumHd: {
    readonly state: VisiumHdControlState
    readonly onBinSizeChange: (binSize: VisiumHdBinSizeMicrometers) => void
  }
  readonly visium: {
    readonly state: VisiumControlState
    readonly disabled: boolean
    readonly onImageChange: (image: VisiumImageKind | null) => void
    readonly onViewChange: (view: AnnDataVisiumView) => void
  }
  readonly spatialData: {
    readonly state: SpatialDataControlState
    readonly disabled: boolean
    readonly onSelectionChange: (selection: SpatialDataSelection) => void
  }
  readonly merscope: {
    readonly state: MerscopeImageControlState
    readonly disabled: boolean
    readonly onImageChange: (choice: MerscopeImageChoice | null) => void
  }
  readonly atera: {
    readonly state: AteraImageControlState
    readonly disabled: boolean
    readonly onImageChange: (choice: AteraImageChoice) => void
  }
}

export interface DatasetDiagnosticsModel {
  readonly state: DatasetDiagnosticsState<StructuredLoadError>
  // Diagnose needs an address.
  readonly canRun: boolean
  readonly onRun: () => void
  readonly onDownload: () => void
  readonly matrixState: CellFeatureMatrixCapabilityState
  readonly fallbackNotices: readonly FallbackNoticeEntry[]
  readonly errors: readonly StructuredLoadError[]
  readonly log: readonly DebugLogEntry[]
  readonly onClearLog: () => void
  // The deck.gl layer and budget lines, only with ?debug=1.
  readonly layerStack: LayerStackInfo | null
}

export interface LayerStackInfo {
  readonly deckLayerCount: number
  readonly deckVersion: string
  readonly performanceBudget: PerformanceBudget
}

export interface DatasetInfoModelInput {
  readonly activeErrors: readonly StructuredLoadError[]
  readonly appendDebugEvent: AppendDebugEvent
  readonly boundaryCellLimit: number
  readonly cellFeatureMatrixCapabilityState: CellFeatureMatrixCapabilityState
  readonly datasetAbout: DatasetManifestAbout | null
  readonly collectionAbout?: DatasetManifestAbout | null
  // The loaded dataset, once it is ready.
  readonly datasetFactsInput: DatasetFactsInput | null
  // The dataset's image, once it is open.
  readonly datasetImageLoader: ImagePyramidLoader | null
  readonly datasetUrl: string
  readonly datasetReader: DatasetReader | null
  readonly debugLog: readonly DebugLogEntry[]
  readonly debugMode: boolean
  readonly diagnosticsState: DatasetDiagnosticsState<StructuredLoadError>
  readonly fallbackNotices: readonly FallbackNoticeEntry[]
  readonly handleBrowseStructure: (url: string) => void
  readonly handleBrowseFolder: (address: string, s3?: S3Settings) => void
  readonly handleBrowseLocalFile: (file: File) => void
  readonly handleDatasetSubmit: FormEventHandler<HTMLFormElement>
  readonly handleDownloadDiagnostics: () => void
  readonly handleRunDatasetDiagnostics: () => Promise<void>
  readonly handleSpatialDataSelectionChange: (selection: SpatialDataSelection) => void
  readonly handleVisiumHdBinSizeChange: (
    binSize: VisiumHdBinSizeMicrometers,
  ) => Promise<void>
  readonly handleVisiumImageChange: (image: VisiumImageKind | null) => void
  readonly handleVisiumViewChange: (view: AnnDataVisiumView) => void
  readonly isDatasetLoaded: boolean
  readonly isLoading: boolean
  readonly isVisiumHdDataset: boolean
  readonly performanceBudget: PerformanceBudget
  readonly setBoundaryCellLimit: Dispatch<SetStateAction<number>>
  readonly setSimplifyOutlines: Dispatch<SetStateAction<boolean>>
  readonly setDatasetUrl: (url: string) => void
  readonly setDatasetReader: (reader: DatasetReader | null) => void
  readonly s3Settings: S3Settings
  readonly setS3Settings: (settings: S3Settings) => void
  readonly setDebugLog: Dispatch<SetStateAction<readonly DebugLogEntry[]>>
  readonly setShouldLoadMorphology: Dispatch<SetStateAction<boolean>>
  // The link for the current state, which the address shows up to 160 ms
  // later (useShareableUrlHash).
  readonly shareUrl: () => string
  // What that link leaves out of the GeoJSON shapes (ShareLinkModel).
  readonly shapesLinkNotice: string | null
  // An image is open (ShareLinkModel.leavesOutContrast).
  readonly imageOpen: boolean
  readonly shouldLoadMorphology: boolean
  readonly simplifyOutlines: boolean
  readonly spatialDataControlState: SpatialDataControlState
  readonly visiumControlState: VisiumControlState
  readonly visiumHdControlState: VisiumHdControlState
  readonly merscopeImageState: MerscopeImageControlState
  readonly handleMerscopeImageChange: (choice: MerscopeImageChoice | null) => void
  readonly ateraImageState: AteraImageControlState
  readonly handleAteraImageChange: (choice: AteraImageChoice) => void
}

export function useDatasetInfoModel({
  activeErrors,
  appendDebugEvent,
  boundaryCellLimit,
  cellFeatureMatrixCapabilityState,
  datasetAbout,
  collectionAbout = null,
  datasetFactsInput,
  datasetImageLoader,
  datasetUrl,
  datasetReader,
  debugLog,
  debugMode,
  diagnosticsState,
  fallbackNotices,
  handleBrowseStructure,
  handleBrowseFolder,
  handleBrowseLocalFile,
  handleDatasetSubmit,
  handleDownloadDiagnostics,
  handleRunDatasetDiagnostics,
  handleSpatialDataSelectionChange,
  handleVisiumHdBinSizeChange,
  handleVisiumImageChange,
  handleVisiumViewChange,
  isDatasetLoaded,
  isLoading,
  isVisiumHdDataset,
  performanceBudget,
  setBoundaryCellLimit,
  setSimplifyOutlines,
  setDatasetUrl,
  setDatasetReader,
  s3Settings,
  setS3Settings,
  setDebugLog,
  setShouldLoadMorphology,
  shareUrl,
  shapesLinkNotice,
  imageOpen,
  shouldLoadMorphology,
  simplifyOutlines,
  spatialDataControlState,
  visiumControlState,
  visiumHdControlState,
  merscopeImageState,
  handleMerscopeImageChange,
  ateraImageState,
  handleAteraImageChange,
}: DatasetInfoModelInput): DatasetInfoModel {
  const zarrWorkerFailure = useSyncExternalStore(
    subscribeZarrCodecWorkerFailure,
    zarrCodecWorkerFailure,
  )
  const s3Grants = useSyncExternalStore(subscribeS3Access, s3AccessGrants)
  const zarrStoreAtAddress = useZarrStoreAtAddress(datasetUrl)

  return {
    facts: datasetFactsInput === null ? [] : datasetFacts(datasetFactsInput),
    slideImages: slideImagesSource(datasetImageLoader),
    open: {
      datasetUrl,
      onDatasetUrlChange: setDatasetUrl,
      datasetReader,
      onDatasetReaderChange: (reader) => {
        setDatasetReader(reader)
        appendDebugEvent(
          reader === null
            ? 'Reader: detect automatically'
            : `Reader: ${DATASET_READER_NAMES[reader]}`,
        )
      },
      s3Settings,
      onS3SettingsChange: setS3Settings,
      s3Access: {
        grants: s3Grants,
        onGrant: (destination, credentials) => {
          const grant = grantS3Access(destination, credentials)
          appendDebugEvent(`Credentials applied for ${grant.label}`)
        },
        onRevoke: (grant) => {
          revokeS3Access(grant.generation)
          appendDebugEvent(`Credentials disconnected for ${grant.label}`)
        },
      },
      shouldLoadMorphology,
      onShouldLoadMorphologyChange: (checked) => {
        setShouldLoadMorphology(checked)
        appendDebugEvent(
          checked ? 'Morphology image enabled' : 'Morphology image disabled',
        )
      },
      morphologyLabel:
        isVisiumHdDataset || visiumControlState.status !== 'idle'
          ? 'Tissue image'
          : 'Morphology image',
      boundaryCellLimit,
      maxBoundaryCellLimit: MAX_BOUNDARY_VIEWPORT_CELL_LIMIT,
      boundaryLimitDisabled: isVisiumHdDataset,
      onBoundaryCellLimitChange: (value) => {
        const nextLimit = normalizeBoundaryCellLimit(value)
        setBoundaryCellLimit(nextLimit)
        appendDebugEvent(`Boundary limit: ${nextLimit.toLocaleString()}`, {
          coalesceKey: 'boundary-limit',
        })
      },
      simplifyOutlines,
      onSimplifyOutlinesChange: (enabled) => {
        setSimplifyOutlines(enabled)
        appendDebugEvent(enabled ? 'Simplify outlines on' : 'Simplify outlines off', {
          coalesceKey: 'simplify-outlines',
        })
      },
      isLoading,
      onSubmit: handleDatasetSubmit,
      onBrowseStructure: handleBrowseStructure,
      zarrStoreAtAddress,
      // An S3 address lists with the endpoint settings beside the field.
      onBrowseFolder: (address) => {
        handleBrowseFolder(address, isS3Address(address) ? s3Settings : undefined)
      },
      onBrowseLocalFile: handleBrowseLocalFile,
    },
    share: {
      canCopyLink: isDatasetLoaded,
      onCopyLink: async () => {
        try {
          const link = shareUrl()
          // An address may be in the query (`?collection=`) as well as the hash.
          const { search, hash } = new URL(link)
          const withoutAccess = linkLeavesOutAccess(search) || linkLeavesOutAccess(hash)
          await navigator.clipboard.writeText(link)
          appendDebugEvent(
            withoutAccess ? 'Link copied without access credentials' : 'Link copied',
          )
          return withoutAccess ? 'copied-without-access' : 'copied'
        } catch {
          return 'failed'
        }
      },
      shapesNotice: shapesLinkNotice,
      contents: () => shareLinkContents(shareUrl()),
      leavesOutContrast: imageOpen,
    },
    about: datasetAbout,
    collectionAbout,
    runMetrics: runMetricsSource(datasetFactsInput, visiumControlState),
    viewOptions: {
      visiumHd: {
        state: visiumHdControlState,
        onBinSizeChange: (binSize) => {
          void handleVisiumHdBinSizeChange(binSize)
        },
      },
      visium: {
        state: visiumControlState,
        disabled: isLoading || visiumControlState.status === 'loading',
        onImageChange: handleVisiumImageChange,
        onViewChange: handleVisiumViewChange,
      },
      spatialData: {
        state: spatialDataControlState,
        disabled: isLoading || spatialDataControlState.status === 'loading',
        onSelectionChange: handleSpatialDataSelectionChange,
      },
      merscope: {
        state: merscopeImageState,
        disabled: isLoading || merscopeImageState.status === 'loading',
        onImageChange: handleMerscopeImageChange,
      },
      atera: {
        state: ateraImageState,
        disabled: isLoading || ateraImageState.status === 'loading',
        onImageChange: handleAteraImageChange,
      },
    },
    diagnostics: {
      state: diagnosticsState,
      canRun: datasetUrl.trim() !== '',
      onRun: () => {
        void handleRunDatasetDiagnostics()
      },
      onDownload: handleDownloadDiagnostics,
      matrixState: cellFeatureMatrixCapabilityState,
      fallbackNotices: withZarrCodecWorkerNotice(fallbackNotices, zarrWorkerFailure),
      errors: activeErrors,
      log: debugLog,
      onClearLog: () => {
        setDebugLog([])
      },
      layerStack: debugMode
        ? {
            deckLayerCount: scaffoldDeckLayerCount,
            deckVersion: bundledDeckVersion,
            performanceBudget,
          }
        : null,
    },
  }
}

// The Zarr decode workers stay failed until the page is reloaded, so their
// notice is not kept with the dataset's, which each load clears. It takes ID
// 0; the dataset's notices are numbered from 1.
export function withZarrCodecWorkerNotice(
  notices: readonly FallbackNoticeEntry[],
  failure: ZarrCodecWorkerFailure | null,
): readonly FallbackNoticeEntry[] {
  return failure === null
    ? notices
    : [
        { id: 0, timestamp: failure.timestamp, ...zarrCodecWorkerNotice(failure) },
        ...notices,
      ]
}

export interface RunMetricsSource {
  readonly url: string
  readonly load: (signal: AbortSignal) => Promise<RunMetrics | null>
}

// Xenium and Visium HD datasets are run folders; a Visium dataset is one when
// it was opened from Space Ranger's outputs rather than an AnnData file.
export function runMetricsSource(
  input: Pick<DatasetFactsInput, 'platform' | 'url'> | null,
  visium: VisiumControlState,
): RunMetricsSource | null {
  const runFolder =
    input?.platform === 'xenium' ||
    input?.platform === 'visium-hd' ||
    (input?.platform === 'visium' &&
      visium.status !== 'idle' &&
      visium.source === 'space-ranger')

  if (input === null || !runFolder) {
    return null
  }

  const url = datasetFileUrl(input.url, RUN_METRICS_FILE)
  return { url, load: (signal) => loadRunMetrics(url, { signal }) }
}

function slideImagesSource(loader: ImagePyramidLoader | null): SlideImagesSource | null {
  return loader?.associatedImages === undefined
    ? null
    : (loader as ImagePyramidLoader & SlideImagesSource)
}
