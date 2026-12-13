import { useCallback, useEffect, useRef } from 'react'
import type { RoiSelection } from '../../data/roiSelection'
import {
  formatShareableState,
  parseShareableState,
  type ShareablePanelImage,
  type ShareablePanelPlane,
  type ShareablePanelLink,
  type ShareableState,
  type ShareableViewState,
  withShareableAddresses,
} from '../../data/shareableState'
import { readShareableStateFromLocation } from './appShellModel'
import { withoutShareableDefaults } from './shareableDefaults'

interface ShareableDatasetHashOptions {
  readonly annotationUrl: string
  readonly annotationGroupIds?: readonly string[] | undefined
  // Class colours changed from those the classes open with (classColors=).
  readonly annotationColors?: Readonly<Record<string, string>> | undefined
  // Hidden annotation classes (hiddenClasses=).
  readonly hiddenAnnotationIds?: readonly string[] | undefined
  // A set's shown classes when most of it is hidden (shownClasses=).
  readonly shownAnnotationIds?: readonly string[] | undefined
  // Hidden annotation sets (hiddenSets=).
  readonly hiddenAnnotationSetIds?: readonly string[] | undefined
  // The GeoJSON shapes, compressed (shapes=; geometricAnnotationLink.ts).
  readonly shapes?: string | undefined
  readonly customImageOpacities: readonly number[] | undefined
  readonly customImageUrls: readonly string[]
  // Each layer's z plane, null at its default (customImageZ=).
  readonly customImageZPlanes?: readonly (number | null)[] | undefined
  // Each layer's time point, null at its default (customImageT=).
  readonly customImageTimePoints?: readonly (number | null)[] | undefined
  // An image's imported segmentation, when it was opened from a URL.
  readonly segmentation?:
    | {
        readonly url: string
        readonly format?: string | undefined
        readonly units?: string | undefined
        // The level its outlines were measured at as cells (plan 34-D9).
        readonly cellsLevel?: number | undefined
      }
    | undefined
  // The open dataset collection (collection=), if any.
  readonly collectionUrl?: string | undefined
  // How its bar shows the datasets, when not in a row (collectionView=).
  readonly collectionView?: string | undefined
  // How it orders the datasets within each group, when not as the collection
  // lists them (collectionOrder=).
  readonly collectionOrder?: string | undefined
  // Whether the previews of images take the main view's windows
  // (collectionContrast=).
  readonly collectionContrast?: string | undefined
  // The width of each preview in its grid, when not the default
  // (collectionPreviewSize=).
  readonly collectionPreviewSize?: number | undefined
  // Its sections shown beside the dataset (compare=).
  readonly compareUrls?: readonly string[] | undefined
  // How each follows the main view (compareLink=), when not by default.
  readonly compareLinks?: readonly (ShareablePanelLink | null)[] | undefined
  // What each shows of its image, and its channels (compareImage=,
  // compareChannels=).
  readonly compareImages?: readonly ShareablePanelImage[] | undefined
  readonly compareChannels?: readonly (readonly string[] | null)[] | undefined
  // Whether each draws its cell boundaries (compareBoundaries=), nucleus
  // boundaries (compareNuclei=) and transcripts (compareTranscripts=), and
  // the plane its image shows (comparePlane=), the annotation set its
  // cells are coloured by (compareGroups=), its tool (compareTool=) and the
  // selection in its card (compareRoi=).
  readonly compareBoundaries?: readonly boolean[] | undefined
  readonly compareNuclei?: readonly boolean[] | undefined
  readonly compareTranscripts?: readonly boolean[] | undefined
  readonly comparePlanes?: readonly (ShareablePanelPlane | null)[] | undefined
  readonly compareAnnotationSets?: readonly (string | null)[] | undefined
  readonly compareTools?: readonly (string | null)[] | undefined
  readonly compareRois?: readonly (RoiSelection | null)[] | undefined
  // `3d` while its serial sections are stacked in 3D (sectionView=), and
  // the stack's camera, Depth and sections shown (sectionCamera=,
  // sectionDepth=, sectionRange=).
  readonly sectionView?: string | undefined
  readonly sectionCamera?: string | undefined
  readonly sectionDepth?: string | undefined
  readonly sectionRange?: string | undefined
  readonly datasetUrl: string
  // The reader chosen for it in place of detection (reader=).
  readonly datasetReader?: string | undefined
  // The loaded dataset's manifest defaults (15.1-L).
  readonly datasetDefaults?: ShareableState | undefined
  readonly spatialDataSelection?: {
    readonly spatialDataTable?: string
    readonly spatialDataCoordinateSystem?: string
    readonly spatialDataImage?: string
    readonly spatialDataMicrometersPerUnit?: number
    readonly spatialDataCellShapes?: string
  }
  readonly visiumSelection?: {
    readonly visiumImage?: string
    readonly visiumLibrary?: string
    readonly visiumOffTissue?: boolean
  }
  readonly merscopeSelection?: {
    readonly merscopeImage?: string
  }
  readonly ateraSelection?: {
    readonly ateraImage?: string
  }
}

interface ShareableViewHashOptions {
  readonly activeRoiSelection: RoiSelection | null
  readonly shareableViewState: ShareableViewState | undefined
  readonly panels: readonly string[] | undefined
  readonly card: string | undefined
  readonly tool: string
  readonly hiddenLayers: readonly string[]
  // The Plots panel's plot (plot=).
  readonly plot: string
  // The neighbourhood matrix's settings (nbhd=), while it is the plot.
  readonly neighbourhood?: string | undefined
  // The Plots panel's Group by (groupBy=), once a set is chosen.
  readonly plotGroupBy?: string | undefined
  // The Cell Query window's conditions (query=), if any.
  readonly query?: string | undefined
}

interface ShareableLayerHashOptions {
  readonly boundaryCellLimit: number
  // The device's own Boundary limit (its performance budget). The link leaves
  // the limit out at this value, so each reader keeps their device's.
  readonly deviceBoundaryCellLimit: number
  // Written only when off, its default being on.
  readonly simplifyOutlines: boolean
  readonly coordinateUnit: string
  readonly imageOpacity: number
  readonly cellFillOpacity: number
  readonly cellPointScale: number
  readonly showCellBoundaries: boolean
  readonly showNucleusBoundaries: boolean
  readonly showHoverTooltips: boolean
  readonly showMinimap: boolean
  readonly showAxes: boolean
  readonly showLegend: boolean
  readonly showNavigation: boolean
  readonly showScaleBar: boolean
  readonly cellBoundaryOpacity: number
  readonly morphologyEnabledChannelIds: readonly string[] | undefined
  readonly morphologyChannelColors: ShareableState['morphologyChannelColors']
  // The channel sets (channelSets=), empty for none.
  readonly channelSets?: string | undefined
  // Segment Region's settings (segment=), empty for its defaults.
  readonly segment?: string | undefined
  readonly morphologyZPlane: number | undefined
  readonly morphologyTimePoint: number | undefined
  readonly morphologyPosition: number | undefined
  readonly imageView: string | undefined
  // The image's 3D view's camera (imageCamera=), while it is shown.
  readonly imageCamera?: string | undefined
  // `Planes` in the image's 3D view (planeStride=), while it can be shown in 3D.
  readonly imagePlaneStride?: number | undefined
  // `Rendering` in the image's 3D view (imageRendering=), while it can be shown
  // in 3D.
  readonly imageRendering?: string | undefined
  readonly cellView: string | undefined
  readonly roiView: string | undefined
  // The selection's 3D view's camera and settings (roiCamera=, roi3d=).
  readonly roiCamera?: string | undefined
  readonly roi3d?: string | undefined
  readonly provisionalContrast: boolean
  readonly measurementUnit: string
  readonly observationColorMode: string
  readonly cellMetadataTrackId: string | null
  readonly shouldLoadMorphology: boolean
}

interface ShareableGeneHashOptions {
  readonly geneExpressionColorScale: string
  readonly geneExpressionScaleRange: string | undefined
  readonly geneExpressionDetailMode: string
  readonly geneExpressionScoreMode: string
  // The saved gene sets (geneSets=), if any.
  readonly geneSets?: string | undefined
  // Their colours changed from the defaults (geneSetColors=), if any.
  readonly geneSetColors?: string | undefined
  // The AnnData matrix the gene numbers are read from, by path, when not /X
  // (matrix=).
  readonly expressionMatrix?: string | undefined
  readonly selectedGenes: readonly string[]
}

interface ShareableTranscriptHashOptions {
  readonly showTranscriptOverlay: boolean
  readonly transcriptDensityColorScale: string
  readonly transcriptDetailMode: string
  readonly transcriptExactPointLimit: number
  readonly transcriptFeatureFilterMode: string
  readonly transcriptGeneOnly: boolean
  readonly transcriptMinQv: number
  readonly transcriptOpacity: number
  readonly transcriptPointColorMode: string
  readonly transcriptPointSize: number
}

interface ShareableMagicLensHashOptions {
  readonly magicLensRadiusMicrometers: number
  readonly magicLensScope: string
}

interface UseShareableUrlHashOptions {
  readonly dataset: ShareableDatasetHashOptions
  readonly view: ShareableViewHashOptions
  readonly layers: ShareableLayerHashOptions
  readonly genes: ShareableGeneHashOptions
  readonly transcripts: ShareableTranscriptHashOptions
  readonly magicLens: ShareableMagicLensHashOptions
  // Back or Forward reached an entry for another dataset, or the address
  // took a link this page did not write (one pasted for the open dataset).
  // Reloading opens that link, with its view and settings.
  readonly onHistoryDatasetChange?: () => void
  // True while the dataset the address names is opening. The load applies the
  // link's card, ROI, channels and z plane later, so until then the address
  // keeps the link, and so does Copy Link.
  readonly linkOpening?: boolean
  // A collection opened in place of what is on screen. The address becomes
  // its link as the collection is set, as a new history entry, or in place of
  // the entry that named it as a dataset (`replacesDatasetUrl`: a dataset
  // address that turned out to be a collection). Meanwhile `linkOpening`
  // holds the rest of the state back, since the old view's would not be the
  // collection's.
  readonly collectionOpened?: {
    readonly url: string
    readonly replacesDatasetUrl: string | null
  } | null
}

function reloadPage(): void {
  window.location.reload()
}

// The dataset the address names: the hash's, or else the query string's.
function linkedDatasetUrl(): string {
  return readShareableStateFromLocation().datasetUrl?.trim() ?? ''
}

// Whether writing `datasetUrl` opens another dataset than the address names,
// which adds a history entry. A collection link names no dataset: the
// dataset the collection opens is that link's, as a dataset= link's is.
function opensAnotherDataset(datasetUrl: string): boolean {
  const linked = readShareableStateFromLocation()
  const linkedDataset = linked.datasetUrl?.trim() ?? ''

  return (
    datasetUrl !== '' &&
    datasetUrl !== linkedDataset &&
    !(linkedDataset === '' && linked.collectionUrl !== undefined)
  )
}

// The query string without the link's values: once the hash is written it is
// the whole link (readShareableStateFromLocation), so a copy in the query
// string could only show values the view no longer has, such as a closed
// collection or compare panel. A key is the link's when it alone parses to
// some state; others, such as debug=, stay.
function searchWithoutLinkState(search: string): string {
  const kept = new URLSearchParams()
  let dropped = false

  for (const [key, value] of new URLSearchParams(search)) {
    const entry = new URLSearchParams([[key, value]]).toString()

    if (Object.keys(parseShareableState(entry)).length === 0) {
      kept.append(key, value)
    } else {
      dropped = true
    }
  }

  if (!dropped) return search

  const rest = kept.toString()
  return rest === '' ? '' : `?${rest}`
}

// Writes the view to the address (15.1-L). Opening another dataset adds a
// history entry, so Back returns to the previous dataset or to the start
// screen (15.3-C); every other change, and the dataset a collection link opens,
// replaces the current entry. The write
// waits 160 ms for changes to settle; the returned function gives the link
// for the current state at once, for Copy Link.
export function useShareableUrlHash({
  dataset,
  genes,
  layers,
  magicLens,
  transcripts,
  view,
  onHistoryDatasetChange = reloadPage,
  linkOpening = false,
  collectionOpened = null,
}: UseShareableUrlHashOptions): () => string {
  const {
    annotationColors,
    annotationGroupIds,
    annotationUrl,
    collectionOrder,
    collectionContrast,
    collectionPreviewSize,
    collectionUrl,
    collectionView,
    customImageOpacities,
    customImageUrls,
    customImageZPlanes,
    customImageTimePoints,
    datasetDefaults,
    datasetReader,
    datasetUrl,
    hiddenAnnotationIds,
    hiddenAnnotationSetIds,
    sectionView,
    sectionCamera,
    sectionDepth,
    sectionRange,
    shapes,
    shownAnnotationIds,
  } = dataset
  const segmentationUrl = dataset.segmentation?.url
  const segmentationFormat = dataset.segmentation?.format
  const segmentationUnits = dataset.segmentation?.units
  const segmentationCellsLevel = dataset.segmentation?.cellsLevel
  // As a string, so a new array with the same URLs writes nothing.
  const compareKey = dataset.compareUrls?.join('\n') ?? ''
  const compareLinksKey =
    dataset.compareLinks === undefined ? '' : JSON.stringify(dataset.compareLinks)
  const compareImagesKey =
    dataset.compareImages === undefined ? '' : JSON.stringify(dataset.compareImages)
  const compareChannelsKey =
    dataset.compareChannels === undefined ? '' : JSON.stringify(dataset.compareChannels)
  const compareBoundariesKey =
    dataset.compareBoundaries === undefined
      ? ''
      : JSON.stringify(dataset.compareBoundaries)
  const comparePanelExtrasKey = JSON.stringify({
    nuclei: dataset.compareNuclei,
    transcripts: dataset.compareTranscripts,
    planes: dataset.comparePlanes,
    annotationSets: dataset.compareAnnotationSets,
    tools: dataset.compareTools,
    rois: dataset.compareRois,
  })
  const spatialDataTable = dataset.spatialDataSelection?.spatialDataTable
  const spatialDataCoordinateSystem =
    dataset.spatialDataSelection?.spatialDataCoordinateSystem
  const spatialDataImage = dataset.spatialDataSelection?.spatialDataImage
  const spatialDataMicrometersPerUnit =
    dataset.spatialDataSelection?.spatialDataMicrometersPerUnit
  const spatialDataCellShapes = dataset.spatialDataSelection?.spatialDataCellShapes
  const visiumImage = dataset.visiumSelection?.visiumImage
  const visiumLibrary = dataset.visiumSelection?.visiumLibrary
  const visiumOffTissue = dataset.visiumSelection?.visiumOffTissue
  const merscopeImage = dataset.merscopeSelection?.merscopeImage
  const ateraImage = dataset.ateraSelection?.ateraImage
  const {
    activeRoiSelection,
    card,
    hiddenLayers,
    panels,
    plot,
    neighbourhood,
    plotGroupBy,
    query,
    shareableViewState,
    tool,
  } = view
  const {
    boundaryCellLimit,
    deviceBoundaryCellLimit,
    simplifyOutlines,
    cellMetadataTrackId,
    cellBoundaryOpacity,
    cellFillOpacity,
    cellPointScale,
    coordinateUnit,
    imageOpacity,
    measurementUnit,
    morphologyEnabledChannelIds,
    morphologyChannelColors,
    channelSets,
    segment,
    morphologyZPlane,
    morphologyTimePoint,
    morphologyPosition,
    imageView,
    imageCamera,
    imagePlaneStride,
    imageRendering,
    cellView,
    roiView,
    roiCamera,
    roi3d,
    provisionalContrast,
    observationColorMode,
    shouldLoadMorphology,
    showCellBoundaries,
    showNucleusBoundaries,
    showHoverTooltips,
    showMinimap,
    showAxes,
    showLegend,
    showNavigation,
    showScaleBar,
  } = layers
  const {
    geneExpressionColorScale,
    geneExpressionScaleRange,
    geneExpressionDetailMode,
    geneExpressionScoreMode,
    geneSets,
    geneSetColors,
    expressionMatrix,
    selectedGenes,
  } = genes
  const {
    showTranscriptOverlay,
    transcriptDensityColorScale,
    transcriptDetailMode,
    transcriptExactPointLimit,
    transcriptFeatureFilterMode,
    transcriptGeneOnly,
    transcriptMinQv,
    transcriptOpacity,
    transcriptPointColorMode,
    transcriptPointSize,
  } = transcripts
  const { magicLensRadiusMicrometers, magicLensScope } = magicLens
  const datasetUrlRef = useRef(datasetUrl)
  // Set once Back or Forward is reloading the page, so no write lands on the
  // entry it moved to.
  const leavingRef = useRef(false)
  // The hash for the current state, ahead of the address.
  const hashRef = useRef<string | null>(null)
  // The hash this page left in the address: the link it loaded from, then
  // each write. Any other hash came from outside.
  const addressHashRef = useRef(typeof window === 'undefined' ? '' : window.location.hash)

  useEffect(() => {
    datasetUrlRef.current = datasetUrl
  }, [datasetUrl])

  useEffect(() => {
    if (collectionOpened === null || leavingRef.current) return

    const url = `${window.location.pathname}${searchWithoutLinkState(window.location.search)}${formatShareableState({ collectionUrl: collectionOpened.url })}`

    // Opened again before anything else was written, as by a double click.
    if (
      url ===
      `${window.location.pathname}${window.location.search}${window.location.hash}`
    ) {
      return
    }

    // The link that named the collection as a dataset is replaced, so Back
    // does not return to an address that only leads here again; the entry of
    // a dataset open before stays for Back.
    if (
      collectionOpened.replacesDatasetUrl !== null &&
      linkedDatasetUrl() === collectionOpened.replacesDatasetUrl.trim()
    ) {
      window.history.replaceState(null, '', url)
    } else {
      window.history.pushState(null, '', url)
    }
    addressHashRef.current = window.location.hash
  }, [collectionOpened])

  useEffect(() => {
    // Back, Forward, or a link typed or pasted into the address bar.
    function handleAddressChange() {
      if (leavingRef.current) return
      // An in-page anchor, such as #viewer-heading, names no state: put back
      // the address it replaced rather than reload.
      if (
        window.location.hash !== '' &&
        Object.keys(parseShareableState(window.location.hash)).length === 0
      ) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}${addressHashRef.current}`,
        )
        return
      }
      if (
        linkedDatasetUrl() === datasetUrlRef.current.trim() &&
        window.location.hash === addressHashRef.current
      ) {
        return
      }
      leavingRef.current = true
      onHistoryDatasetChange()
    }

    window.addEventListener('popstate', handleAddressChange)
    window.addEventListener('hashchange', handleAddressChange)
    return () => {
      window.removeEventListener('popstate', handleAddressChange)
      window.removeEventListener('hashchange', handleAddressChange)
    }
  }, [onHistoryDatasetChange])

  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }

    const hash = formatShareableState(
      withoutShareableDefaults(
        {
          ...(collectionUrl === undefined ? {} : { collectionUrl }),
          ...(collectionView === undefined ? {} : { collectionView }),
          ...(collectionOrder === undefined ? {} : { collectionOrder }),
          ...(collectionContrast === undefined ? {} : { collectionContrast }),
          ...(collectionPreviewSize === undefined ? {} : { collectionPreviewSize }),
          ...(compareKey === '' ? {} : { compareUrls: compareKey.split('\n') }),
          ...(compareLinksKey === ''
            ? {}
            : {
                compareLinks: JSON.parse(
                  compareLinksKey,
                ) as readonly (ShareablePanelLink | null)[],
              }),
          ...(compareImagesKey === ''
            ? {}
            : {
                compareImages: JSON.parse(
                  compareImagesKey,
                ) as readonly ShareablePanelImage[],
              }),
          ...(compareChannelsKey === ''
            ? {}
            : {
                compareChannels: JSON.parse(compareChannelsKey) as readonly (
                  readonly string[] | null
                )[],
              }),
          ...(compareBoundariesKey === ''
            ? {}
            : {
                compareBoundaries: JSON.parse(compareBoundariesKey) as readonly boolean[],
              }),
          ...comparePanelExtras(comparePanelExtrasKey),
          ...(sectionView === undefined ? {} : { sectionView }),
          ...(sectionCamera === undefined ? {} : { sectionCamera }),
          ...(sectionDepth === undefined ? {} : { sectionDepth }),
          ...(sectionRange === undefined ? {} : { sectionRange }),
          datasetUrl,
          ...(datasetReader === undefined ? {} : { datasetReader }),
          annotationUrl,
          ...(annotationGroupIds === undefined ? {} : { annotationGroupIds }),
          customImageUrls,
          ...(customImageOpacities === undefined ? {} : { customImageOpacities }),
          ...(customImageZPlanes === undefined ? {} : { customImageZPlanes }),
          ...(customImageTimePoints === undefined ? {} : { customImageTimePoints }),
          ...(segmentationUrl === undefined
            ? {}
            : {
                segmentationUrl,
                ...(segmentationFormat === undefined ? {} : { segmentationFormat }),
                ...(segmentationUnits === undefined ? {} : { segmentationUnits }),
                ...(segmentationCellsLevel === undefined
                  ? {}
                  : { segmentationCellsLevel }),
              }),
          selectedGenes,
          ...(expressionMatrix === undefined ? {} : { expressionMatrix }),
          ...(geneSets === undefined ? {} : { geneSets }),
          ...(geneSetColors === undefined ? {} : { geneSetColors }),
          ...(shareableViewState === undefined ? {} : { viewState: shareableViewState }),
          ...(activeRoiSelection === null ? {} : { roiSelection: activeRoiSelection }),
          ...(panels === undefined ? {} : { panels }),
          ...(card === undefined ? {} : { card }),
          tool,
          plot,
          ...(neighbourhood === undefined ? {} : { neighbourhood }),
          ...(plotGroupBy === undefined ? {} : { plotGroupBy }),
          ...(query === undefined ? {} : { query }),
          hiddenLayers,
          ...(annotationColors === undefined ? {} : { annotationColors }),
          ...(hiddenAnnotationIds === undefined ? {} : { hiddenAnnotationIds }),
          ...(shownAnnotationIds === undefined ? {} : { shownAnnotationIds }),
          ...(hiddenAnnotationSetIds === undefined ? {} : { hiddenAnnotationSetIds }),
          geneExpressionColorScale,
          ...(geneExpressionScaleRange === undefined ? {} : { geneExpressionScaleRange }),
          geneExpressionScoreMode,
          geneExpressionDetailMode,
          observationColorMode,
          ...(cellMetadataTrackId === null ? {} : { cellMetadataTrackId }),
          coordinateUnit,
          measurementUnit,
          shouldLoadMorphology,
          ...(boundaryCellLimit === deviceBoundaryCellLimit ? {} : { boundaryCellLimit }),
          ...(simplifyOutlines ? {} : { simplifyOutlines }),
          imageOpacity,
          cellFillOpacity,
          cellPointScale,
          showCellBoundaries,
          showNucleusBoundaries,
          showHoverTooltips,
          showMinimap,
          showAxes,
          showLegend,
          showNavigation,
          showScaleBar,
          cellBoundaryOpacity,
          ...(morphologyEnabledChannelIds === undefined
            ? {}
            : { morphologyEnabledChannelIds }),
          ...(morphologyChannelColors === undefined ? {} : { morphologyChannelColors }),
          ...(channelSets === undefined ? {} : { channelSets }),
          ...(segment === undefined ? {} : { segment }),
          ...(morphologyZPlane === undefined ? {} : { morphologyZPlane }),
          ...(morphologyTimePoint === undefined ? {} : { morphologyTimePoint }),
          ...(morphologyPosition === undefined ? {} : { morphologyPosition }),
          ...(imageView === undefined ? {} : { imageView }),
          ...(imageCamera === undefined ? {} : { imageCamera }),
          ...(imagePlaneStride === undefined ? {} : { imagePlaneStride }),
          ...(imageRendering === undefined ? {} : { imageRendering }),
          ...(cellView === undefined ? {} : { cellView }),
          ...(roiView === undefined ? {} : { roiView }),
          ...(roiCamera === undefined ? {} : { roiCamera }),
          ...(roi3d === undefined ? {} : { roi3d }),
          provisionalContrast,
          transcriptOverlay: showTranscriptOverlay,
          transcriptDetailMode,
          transcriptDensityColorScale,
          transcriptPointColorMode,
          transcriptExactPointLimit,
          transcriptMinQv,
          transcriptGeneOnly,
          transcriptFeatureFilterMode,
          transcriptOpacity,
          transcriptPointSize,
          magicLensScope,
          magicLensRadiusMicrometers,
          ...(spatialDataTable === undefined ? {} : { spatialDataTable }),
          ...(spatialDataCoordinateSystem === undefined
            ? {}
            : { spatialDataCoordinateSystem }),
          ...(spatialDataImage === undefined ? {} : { spatialDataImage }),
          ...(spatialDataMicrometersPerUnit === undefined
            ? {}
            : { spatialDataMicrometersPerUnit }),
          ...(spatialDataCellShapes === undefined ? {} : { spatialDataCellShapes }),
          ...(visiumImage === undefined ? {} : { visiumImage }),
          ...(visiumLibrary === undefined ? {} : { visiumLibrary }),
          ...(visiumOffTissue === undefined ? {} : { visiumOffTissue }),
          ...(merscopeImage === undefined ? {} : { merscopeImage }),
          ...(ateraImage === undefined ? {} : { ateraImage }),
          ...(shapes === undefined ? {} : { shapes }),
        },
        datasetDefaults,
      ),
    )
    // Until the link's dataset opens, the address and Copy Link keep the link.
    hashRef.current = linkOpening ? null : hash

    if (linkOpening) return

    const timeout = window.setTimeout(() => {
      if (leavingRef.current) return

      if (window.location.hash !== hash) {
        const url = `${window.location.pathname}${searchWithoutLinkState(window.location.search)}${hash}`

        if (opensAnotherDataset(datasetUrl.trim())) {
          window.history.pushState(null, '', url)
        } else {
          window.history.replaceState(null, '', url)
        }
      }
      addressHashRef.current = window.location.hash
    }, 160)

    return () => {
      window.clearTimeout(timeout)
    }
  }, [
    activeRoiSelection,
    annotationColors,
    annotationGroupIds,
    card,
    hiddenAnnotationIds,
    hiddenAnnotationSetIds,
    hiddenLayers,
    panels,
    shownAnnotationIds,
    plot,
    neighbourhood,
    plotGroupBy,
    query,
    tool,
    annotationUrl,
    collectionUrl,
    collectionView,
    collectionOrder,
    collectionContrast,
    collectionPreviewSize,
    compareKey,
    compareLinksKey,
    compareImagesKey,
    compareChannelsKey,
    compareBoundariesKey,
    comparePanelExtrasKey,
    sectionView,
    sectionCamera,
    sectionDepth,
    sectionRange,
    boundaryCellLimit,
    deviceBoundaryCellLimit,
    simplifyOutlines,
    cellMetadataTrackId,
    coordinateUnit,
    customImageOpacities,
    customImageUrls,
    customImageZPlanes,
    customImageTimePoints,
    datasetDefaults,
    datasetReader,
    datasetUrl,
    segmentationFormat,
    segmentationUnits,
    segmentationCellsLevel,
    segmentationUrl,
    geneExpressionColorScale,
    geneExpressionDetailMode,
    geneExpressionScaleRange,
    geneExpressionScoreMode,
    geneSets,
    geneSetColors,
    expressionMatrix,
    imageOpacity,
    cellFillOpacity,
    cellPointScale,
    showCellBoundaries,
    showNucleusBoundaries,
    showHoverTooltips,
    showMinimap,
    showAxes,
    showLegend,
    showNavigation,
    showScaleBar,
    cellBoundaryOpacity,
    morphologyEnabledChannelIds,
    morphologyChannelColors,
    channelSets,
    segment,
    morphologyZPlane,
    morphologyTimePoint,
    morphologyPosition,
    imageView,
    imageCamera,
    imagePlaneStride,
    imageRendering,
    cellView,
    roiView,
    roiCamera,
    roi3d,
    provisionalContrast,
    linkOpening,
    magicLensRadiusMicrometers,
    magicLensScope,
    measurementUnit,
    observationColorMode,
    selectedGenes,
    shareableViewState,
    shouldLoadMorphology,
    showTranscriptOverlay,
    spatialDataTable,
    spatialDataCoordinateSystem,
    spatialDataImage,
    spatialDataMicrometersPerUnit,
    spatialDataCellShapes,
    visiumImage,
    visiumLibrary,
    visiumOffTissue,
    merscopeImage,
    ateraImage,
    shapes,
    transcriptDensityColorScale,
    transcriptDetailMode,
    transcriptExactPointLimit,
    transcriptFeatureFilterMode,
    transcriptGeneOnly,
    transcriptMinQv,
    transcriptOpacity,
    transcriptPointColorMode,
    transcriptPointSize,
  ])

  return useCallback(() => {
    const { origin, pathname, search, hash } = window.location
    // The opening link's addresses leave out their credentials too (S1).
    return hashRef.current === null
      ? `${origin}${pathname}${withShareableAddresses(search)}${withShareableAddresses(hash)}`
      : `${origin}${pathname}${searchWithoutLinkState(search)}${hashRef.current}`
  }, [])
}

// The panels' nucleus boundaries, transcripts, planes, annotation sets,
// tools and selections, from the key that keeps them while they stay the
// same.
function comparePanelExtras(
  key: string,
): Pick<
  ShareableState,
  | 'compareNuclei'
  | 'compareTranscripts'
  | 'comparePlanes'
  | 'compareAnnotationSets'
  | 'compareTools'
  | 'compareRois'
> {
  const extras = JSON.parse(key) as {
    readonly nuclei?: readonly boolean[]
    readonly transcripts?: readonly boolean[]
    readonly planes?: readonly (ShareablePanelPlane | null)[]
    readonly annotationSets?: readonly (string | null)[]
    readonly tools?: readonly (string | null)[]
    readonly rois?: readonly (RoiSelection | null)[]
  }

  return {
    ...(extras.nuclei === undefined ? {} : { compareNuclei: extras.nuclei }),
    ...(extras.transcripts === undefined
      ? {}
      : { compareTranscripts: extras.transcripts }),
    ...(extras.planes === undefined ? {} : { comparePlanes: extras.planes }),
    ...(extras.annotationSets === undefined
      ? {}
      : { compareAnnotationSets: extras.annotationSets }),
    ...(extras.tools === undefined ? {} : { compareTools: extras.tools }),
    ...(extras.rois === undefined ? {} : { compareRois: extras.rois }),
  }
}
