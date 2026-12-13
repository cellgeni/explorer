import { micrometers, type BBox, type DataPoint } from './coords'
import { expressionMatrixFromLink, expressionMatrixToLink } from './expressionMatrix'
import type { RoiSelection } from './roiSelection'
import { accessUrl, hasRememberedAccess, shareableUrl } from '../utils/urlCredentials'
import {
  isS3Address,
  parseS3Style,
  readableAddress,
  readsSameWith,
  s3SourceOf,
  type S3Settings,
} from '../utils/s3Address'

// Version 2 (15.1-L) leaves default values out, so a missing field means its
// default; version 1 wrote every field. The parser reads both.
const HASH_VERSION = '2'

// A panel beside the main view (`compareLink=`): `1` linked to it, `0` with
// a view of its own, each followed by x, y and zoom when set: a linked
// panel's offset from the main view, an unlinked one's view (else fitted).
export interface ShareablePanelLink {
  readonly linked: boolean
  readonly values?: readonly [number, number, number]
}

export type ShareablePanelImage = 'cells' | 'only' | null

// The plane a panel's image shows: its z plane, time point and position,
// each left out for the image's own.
export interface ShareablePanelPlane {
  readonly z?: number
  readonly t?: number
  readonly p?: number
}

export interface ShareableViewState {
  readonly target: readonly [number, number, number]
  readonly zoom: number
}

export interface ShareableState {
  // The link's xv; links without one are version 1.
  readonly linkVersion?: number
  // How the link's S3 addresses (`s3://bucket/key`) are read: `s3Endpoint=`
  // an S3-compatible endpoint in place of Amazon S3, `s3Region=` its region
  // (us-east-1 when left out) and `s3Style=` `virtual` (the bucket in the
  // host) or `path`. Written as the addresses were opened with them; the
  // other addresses are not affected.
  readonly s3Endpoint?: string
  readonly s3Region?: string
  readonly s3Style?: string
  // The dataset collection the dataset was opened from: `collection=`.
  readonly collectionUrl?: string
  // How the collection bar shows its datasets when not in a row:
  // `collectionView=grid` (expanded) or `names` (previews off).
  readonly collectionView?: string
  // How the bar orders the datasets within each group when not as the
  // collection lists them: `collectionOrder=expression`.
  readonly collectionOrder?: string
  // Whether the previews of images take the main view's contrast windows
  // rather than each its own: `collectionContrast=main`.
  readonly collectionContrast?: string
  // The width of each preview in its grid, in CSS px:
  // `collectionPreviewSize=`.
  readonly collectionPreviewSize?: number
  // Sections of the collection shown beside the dataset, one `compare=`
  // each.
  readonly compareUrls?: readonly string[]
  // How each of them follows the main view, in their order: one
  // `compareLink=` each, null where it is not understood. Absent, each opens
  // as it does by default.
  readonly compareLinks?: readonly (ShareablePanelLink | null)[]
  // What each of them shows of its image, in their order (`compareImage=`):
  // `1` the image under its cells, `only` the image alone, empty neither.
  readonly compareImages?: readonly ShareablePanelImage[]
  // Each one's shown channels (`compareChannels=`), as `channels=` gives the
  // main view's: `-` for none, empty (null) for the image's defaults.
  readonly compareChannels?: readonly (readonly string[] | null)[]
  // Whether each draws its cell boundaries (`compareBoundaries=`), its
  // nucleus boundaries (`compareNuclei=`) and the selected genes'
  // transcripts (`compareTranscripts=`): `1` for yes, empty for no.
  readonly compareBoundaries?: readonly boolean[]
  readonly compareNuclei?: readonly boolean[]
  readonly compareTranscripts?: readonly boolean[]
  // The plane each one's image shows (`comparePlane=`): `z,t,p`, zero-based,
  // a part empty for the image's own, and empty (null) for all three.
  readonly comparePlanes?: readonly (ShareablePanelPlane | null)[]
  // The annotation set each one's cells are coloured by (`compareGroups=`),
  // as `groups=` names the main view's; empty (null) to colour them as the
  // main view does.
  readonly compareAnnotationSets?: readonly (string | null)[]
  // Each one's tool (`compareTool=`), as `tool=` names the main view's;
  // empty (null) for Pan.
  readonly compareTools?: readonly (string | null)[]
  // The selection in each one's card (`compareRoi=`), as `roi=` writes the
  // main view's but in the section's own coordinates; empty (null) for none.
  readonly compareRois?: readonly (RoiSelection | null)[]
  // `3d` when the collection's serial sections are stacked in 3D:
  // `sectionView=`.
  readonly sectionView?: string
  // The stack's camera (`sectionCamera=`: target x, y, z, zoom, rotation
  // about x, orbit), Depth (`sectionDepth=`, × the true spacing) and the
  // depths of the shallowest and deepest section shown (`sectionRange=`).
  readonly sectionCamera?: string
  readonly sectionDepth?: string
  readonly sectionRange?: string
  readonly datasetUrl?: string
  // The reader chosen for the dataset in place of detection, such as `h5ad`:
  // `reader=`, written only with `dataset=`.
  readonly datasetReader?: string
  readonly annotationUrl?: string
  // Annotation sets loaded from the dataset itself, such as graphclust.
  readonly annotationGroupIds?: readonly string[]
  // Empty (`customImageUrl=` alone) when the user removed the custom image
  // layers the dataset's manifest opens.
  readonly customImageUrls?: readonly string[]
  readonly customImageOpacities?: readonly number[]
  // Each custom image layer's zero-based z plane, in their order
  // (`customImageZ=`): null, written empty, for a layer at the plane its
  // image opens on or without a z-stack.
  readonly customImageZPlanes?: readonly (number | null)[]
  // Each custom image layer's zero-based time point, as `customImageZ=` is
  // (`customImageT=`, plan 28).
  readonly customImageTimePoints?: readonly (number | null)[]
  // A segmentation imported onto an image (plan 25): `segmentation=` its URL,
  // `segmentationFormat=` when the name does not tell it, and
  // `segmentationUnits=micrometers` for polygons in micrometres.
  readonly segmentationUrl?: string
  readonly segmentationFormat?: string
  readonly segmentationUnits?: string
  // `cells=` the pyramid level the segmentation's outlines were measured at,
  // as the image's cells (plan 34-D9).
  readonly segmentationCellsLevel?: number
  readonly selectedGenes?: readonly string[]
  // The AnnData expression matrix the gene numbers are read from, by path
  // (`/raw/X`, `/layers/counts`), when not /X: `matrix=raw` or
  // `matrix=layers/counts`.
  readonly expressionMatrix?: string
  // The gene picker's saved gene sets: `geneSets=`, in the form
  // `formatGeneSetsLink` writes.
  readonly geneSets?: string
  // Point color › Gene set's edited set colours (plan 5.1, D1):
  // `geneSetColors=`, in the form `formatGeneSetColorsLink` writes.
  readonly geneSetColors?: string
  readonly viewState?: ShareableViewState
  readonly roiSelection?: RoiSelection
  // An old link's control tab, which the shell maps onto panels, card and
  // tool (plan 15.2-H).
  readonly activeTab?: string
  // Open layer sections, the info drawer and the Embedding panel: `panel=`.
  readonly panels?: readonly string[]
  // A card to restore, such as `cell:<id>`: `card=`.
  readonly card?: string
  // The active tool when it is not Pan: `tool=`.
  readonly tool?: string
  // The Plots panel's plot when it is not the dot plot: `plot=` (plan
  // 22-D8).
  readonly plot?: string
  // The neighbourhood matrix's Radius, Shuffles and Value changed from their
  // defaults, while it is the plot: `nbhd=` (plan 33,
  // `neighbourhoodSettingsLink`).
  readonly neighbourhood?: string
  // The Plots panel's Group by, a set's ID, once one is chosen: `groupBy=`
  // (plan 33). Every plot groups by it.
  readonly plotGroupBy?: string
  // The Cell Query window's conditions: `query=` (plan 23-D9), in the form
  // `formatCellQueryLink` writes.
  readonly query?: string
  // Hidden layers (image, cells, annotations): `hidden=`.
  readonly hiddenLayers?: readonly string[]
  // Hidden annotation classes, such as `analysis:leiden:3`: `hiddenClasses=`,
  // comma-separated, with `%` and `,` in an ID written as `%25` and `%2C`.
  readonly hiddenAnnotationIds?: readonly string[]
  // For a set with more classes hidden than shown, the shown ones instead:
  // `shownClasses=`, written as `hiddenClasses=` is. The set's other classes
  // are hidden.
  readonly shownAnnotationIds?: readonly string[]
  // Hidden annotation sets, such as `analysis:leiden` (the set's eye):
  // `hiddenSets=`, written as `hiddenClasses=` is.
  readonly hiddenAnnotationSetIds?: readonly string[]
  // Annotation class colours changed from those the classes open with, by
  // class ID: `classColors=` as `id:rrggbb` entries, written as
  // `hiddenClasses=` is. Values are `#rrggbb`, in lower case.
  readonly annotationColors?: Readonly<Record<string, string>>
  // The GeoJSON shapes, drawn or imported: `shapes=`, kept as the compressed
  // value geometricAnnotationLink.ts writes and reads (reading it is async,
  // so the link is parsed without it). Written last, so a link cut short by
  // a chat app loses only the shapes.
  readonly shapes?: string
  readonly geneExpressionColorScale?: string
  // The Gene scale's range when set: `geneRange=min,max`, an end empty for
  // Auto.
  readonly geneExpressionScaleRange?: string
  readonly geneExpressionScoreMode?: string
  readonly geneExpressionDetailMode?: string
  readonly observationColorMode?: string
  readonly cellMetadataTrackId?: string
  readonly coordinateUnit?: string
  readonly measurementUnit?: string
  readonly shouldLoadMorphology?: boolean
  readonly boundaryCellLimit?: number
  // False draws every vertex of large outline sets: `simplifyOutlines=0`.
  readonly simplifyOutlines?: boolean
  readonly imageOpacity?: number
  readonly cellFillOpacity?: number
  // Multiplier on the size cells are drawn at when shown as points.
  readonly cellPointScale?: number
  readonly showCellBoundaries?: boolean
  readonly showNucleusBoundaries?: boolean
  readonly showHoverTooltips?: boolean
  // Settings › Show minimap, Show axes, Show legend, Show navigation buttons
  // and Show scale bar.
  readonly showMinimap?: boolean
  readonly showAxes?: boolean
  readonly showLegend?: boolean
  readonly showNavigation?: boolean
  readonly showScaleBar?: boolean
  readonly cellBoundaryOpacity?: number
  readonly morphologyEnabledChannelIds?: readonly string[]
  // Image channel colours changed from those the channels open with, by
  // channel ID: `channelColors=` as `id:rrggbb` entries.
  readonly morphologyChannelColors?: Readonly<
    Record<string, readonly [number, number, number]>
  >
  // Named groups of image channels (plan 44): `channelSets=`, in the form
  // `formatChannelSetsLink` writes. Empty when the user removed the sets the
  // dataset opens with.
  readonly channelSets?: string
  // Segment Region's settings (plan 45, M2): `segment=`, in the form
  // `formatSegmentSettings` writes. Empty when the user set back the
  // settings the dataset opens with.
  readonly segment?: string
  // Zero-based z plane of a z-stack dataset image.
  readonly morphologyZPlane?: number
  // Zero-based time point of a time series dataset image (plan 28): `t=`.
  readonly morphologyTimePoint?: number
  // Zero-based stage position of a dataset image taken at several (plan
  // 31): `p=`.
  readonly morphologyPosition?: number
  // `3d` when an OME-Zarr z-stack is shown in the 3D view: `imageView=`.
  readonly imageView?: string
  // That view's camera (`imageCamera=`: target x, y, z, zoom, rotation about
  // x, orbit), while it is shown and moved from its fitted view (plan 9).
  readonly imageCamera?: string
  // The 3D view reads every so many planes of the stack (`Planes`):
  // `planeStride=`, 1 (every plane) by default.
  readonly imagePlaneStride?: number
  // That view's `Rendering`, `mip` (Max intensity, the default) or
  // `translucent`: `imageRendering=`.
  readonly imageRendering?: string
  // `3d` when cells placed in 3D (a third spatial coordinate) are shown in
  // the 3D view: `cellView=`.
  readonly cellView?: string
  // `3d` when the selection's transcripts are shown in 3D (plan 36):
  // `roiView=`.
  readonly roiView?: string
  // That view's camera once moved (`roiCamera=`, as sectionCamera=) and its
  // settings changed from how it opens (`roi3d=`, `regionViewLink`; plan 36).
  readonly roiCamera?: string
  readonly roi3d?: string
  // Image channels are drawn in a window from their loaded tiles while they
  // are auto-contrasted: `provisionalContrast=1`.
  readonly provisionalContrast?: boolean
  readonly transcriptOverlay?: boolean
  readonly transcriptDetailMode?: string
  readonly transcriptMinQv?: number
  readonly transcriptGeneOnly?: boolean
  readonly transcriptFeatureFilterMode?: string
  readonly transcriptDensityColorScale?: string
  readonly transcriptPointColorMode?: string
  readonly transcriptExactPointLimit?: number
  readonly transcriptOpacity?: number
  readonly transcriptPointSize?: number
  readonly magicLensScope?: string
  readonly magicLensActive?: boolean
  readonly magicLensRadiusMicrometers?: number
  readonly spatialDataTable?: string
  readonly spatialDataCoordinateSystem?: string
  readonly spatialDataImage?: string
  readonly spatialDataMicrometersPerUnit?: number
  readonly spatialDataCellShapes?: string
  // Standard Visium: tissue image (`hires`, `lowres`, or `none`), library,
  // and whether spots off the tissue are shown.
  readonly visiumImage?: string
  readonly visiumLibrary?: string
  readonly visiumOffTissue?: boolean
  // MERSCOPE: the .vzg stain and z plane shown, as `<stain>_z<plane>`, or
  // `none`.
  readonly merscopeImage?: string
  // Atera: `3d` when the 3D DAPI stack is shown instead of the 2D image.
  readonly ateraImage?: string
}

type MutableShareableState = {
  -readonly [Key in keyof ShareableState]?: ShareableState[Key]
}

export function parseShareableState(hash: string): ShareableState {
  const rawHash = hash.startsWith('#') ? hash.slice(1) : hash

  if (rawHash.trim() === '') {
    return {}
  }

  const params = new URLSearchParams(rawHash)
  const state: MutableShareableState = {}
  const linkVersion = parsePositiveInteger(params.get('xv'))
  const s3Endpoint = readString(params, 's3Endpoint')?.trim()
  const s3Region = readString(params, 's3Region')?.trim()
  const s3Style = readString(params, 's3Style')?.trim()
  // The link's S3 addresses are read with its settings.
  const s3: S3Settings = readS3Settings(params)
  const withAccess = (value: string) => addressToRead(value, s3)
  const collectionUrl = readAddress(params, 'collection', s3)
  const collectionView = readString(params, 'collectionView')
  const collectionOrder = readString(params, 'collectionOrder')
  const collectionContrast = readString(params, 'collectionContrast')
  const collectionPreviewSize = parsePositiveInteger(params.get('collectionPreviewSize'))
  const compareUrls = readStrings(params, 'compare')?.map(withAccess)
  const compareLinks = params.getAll('compareLink').map(parsePanelLink)
  const compareImages = params.getAll('compareImage').map(parsePanelImage)
  const compareChannels = params.getAll('compareChannels').map(parsePanelChannels)
  const compareBoundaries = params
    .getAll('compareBoundaries')
    .map((value) => value.trim() === '1')
  const compareNuclei = params
    .getAll('compareNuclei')
    .map((value) => value.trim() === '1')
  const compareTranscripts = params
    .getAll('compareTranscripts')
    .map((value) => value.trim() === '1')
  const comparePlanes = params.getAll('comparePlane').map(parsePanelPlane)
  const compareAnnotationSets = params
    .getAll('compareGroups')
    .map((value) => (value.trim() === '' ? null : value.trim()))
  const compareTools = params
    .getAll('compareTool')
    .map((value) => (value.trim() === '' ? null : value.trim()))
  const compareRois = params
    .getAll('compareRoi')
    .map((value) => parseRoiSelection(value) ?? null)
  const sectionView = readString(params, 'sectionView')
  const sectionCamera = readString(params, 'sectionCamera')
  const sectionDepth = readString(params, 'sectionDepth')
  const sectionRange = readString(params, 'sectionRange')
  const datasetUrl = readAddress(params, 'dataset', s3)
  const datasetReader = readString(params, 'reader')
  const annotationUrl = readAddress(params, 'annotationUrl', s3)
  const annotationGroupIds = readEscapedCsv(params, 'groups')
  const customImageUrls = params.has('customImageUrl')
    ? (readStrings(params, 'customImageUrl')?.map(withAccess) ?? [])
    : undefined
  const customImageOpacities = readUnitNumbers(params, 'customImageOpacity')
  const customImageZPlanes = readOptionalIndices(params, 'customImageZ')
  const customImageTimePoints = readOptionalIndices(params, 'customImageT')
  const segmentationUrl = readAddress(params, 'segmentation', s3)
  const segmentationFormat = readString(params, 'segmentationFormat')
  const segmentationUnits = readString(params, 'segmentationUnits')
  // An empty value is no level, not level 0.
  const cellsValue = params.get('cells')?.trim() ?? ''
  const segmentationCellsLevel =
    cellsValue === '' ? undefined : parseNonNegativeInteger(cellsValue)
  // An empty genes= clears a dataset manifest's genes.
  const selectedGenes = readCsvAllowEmpty(params, 'genes')?.map(unescapeCsvEntry)
  const geneSets = readString(params, 'geneSets')
  const geneSetColors = readString(params, 'geneSetColors')
  // Not trimmed, as a layer's name is written as it is.
  const expressionMatrix = expressionMatrixFromLink(params.get('matrix') ?? '')
  const viewState = parseViewState(params.get('view'))
  const roiSelection = parseRoiSelection(params.get('roi'))
  const activeTab = readString(params, 'tab')
  const panels = readCsvAllowEmpty(params, 'panel')?.map(unescapeCsvEntry)
  const card = readString(params, 'card')
  const tool = readString(params, 'tool')
  const plot = readString(params, 'plot')
  const neighbourhood = readString(params, 'nbhd')
  const plotGroupBy = readString(params, 'groupBy')
  const query = readString(params, 'query')
  const hiddenLayers = readEscapedCsv(params, 'hidden')
  const hiddenAnnotationIds = readEscapedCsv(params, 'hiddenClasses')
  const shownAnnotationIds = readEscapedCsv(params, 'shownClasses')
  const hiddenAnnotationSetIds = readEscapedCsv(params, 'hiddenSets')
  const annotationColors = parseClassColors(params.get('classColors'))
  const geneExpressionColorScale = readString(params, 'scale')
  const geneExpressionScaleRange = readString(params, 'geneRange')
  const geneExpressionScoreMode = readString(params, 'score')
  const geneExpressionDetailMode = readString(params, 'detail')
  const observationColorMode = readString(params, 'cellColor')
  const cellMetadataTrackId = readString(params, 'cellTrack')
  const coordinateUnit = readString(params, 'coord')
  const measurementUnit = readString(params, 'measureUnit')
  const shouldLoadMorphology = parseBoolean(params.get('morphology'))
  const boundaryCellLimit = parsePositiveInteger(params.get('boundaryLimit'))
  const simplifyOutlines = parseBoolean(params.get('simplifyOutlines'))
  const imageOpacity = parseUnitNumber(params.get('imgOpacity'))
  const cellFillOpacity = parseUnitNumber(params.get('cellFill'))
  const cellPointScale = parsePositiveNumber(params.get('cellSize'))
  const showCellBoundaries = parseBoolean(params.get('cellBounds'))
  const showNucleusBoundaries = parseBoolean(params.get('nucleusBounds'))
  const showHoverTooltips = parseBoolean(params.get('hoverTips'))
  const showMinimap = parseBoolean(params.get('minimap'))
  const showAxes = parseBoolean(params.get('axes'))
  const showLegend = parseBoolean(params.get('legend'))
  const showNavigation = parseBoolean(params.get('navButtons'))
  const showScaleBar = parseBoolean(params.get('scaleBar'))
  const cellBoundaryOpacity = parseUnitNumber(params.get('cellBoundary'))
  const morphologyEnabledChannelIds = readCsvAllowEmpty(params, 'channels')?.map(
    unescapeCsvEntry,
  )
  const morphologyChannelColors = parseChannelColors(params.get('channelColors'))
  // An empty channelSets= drops a dataset manifest's sets.
  const channelSets = params.get('channelSets') ?? undefined
  const segment = params.get('segment') ?? undefined
  const morphologyZPlane = parseNonNegativeInteger(params.get('z'))
  const morphologyTimePoint = parseNonNegativeInteger(params.get('t'))
  const morphologyPosition = parseNonNegativeInteger(params.get('p'))
  const imageView = readString(params, 'imageView')
  const imageCamera = readString(params, 'imageCamera')
  const imagePlaneStride = parsePositiveInteger(params.get('planeStride'))
  const imageRendering = readString(params, 'imageRendering')
  const cellView = readString(params, 'cellView')
  const roiView = readString(params, 'roiView')
  const roiCamera = readString(params, 'roiCamera')
  const roi3d = readString(params, 'roi3d')
  const provisionalContrast = parseBoolean(params.get('provisionalContrast'))
  const transcriptOverlay = parseBoolean(params.get('tx'))
  const transcriptDetailMode = readString(params, 'txDetail')
  const transcriptMinQv = parseNonNegativeInteger(params.get('txQv'))
  const transcriptGeneOnly = parseBoolean(params.get('txGene'))
  const transcriptFeatureFilterMode = readString(params, 'txFilter')
  const transcriptDensityColorScale = readString(params, 'txDensity')
  const transcriptPointColorMode = readString(params, 'txColor')
  const transcriptExactPointLimit = parsePositiveInteger(params.get('txBudget'))
  const transcriptOpacity = parseUnitNumber(params.get('txOpacity'))
  const transcriptPointSize = parsePositiveInteger(params.get('txSize'))
  const magicLensScope = readString(params, 'lensScope')
  const magicLensActive = parseBoolean(params.get('lens'))
  const magicLensRadiusMicrometers = parsePositiveInteger(params.get('lensRadius'))
  const spatialDataTable = readString(params, 'sdTable')
  const spatialDataCoordinateSystem = readString(params, 'sdCs')
  const spatialDataImage = readString(params, 'sdImage')
  const spatialDataMicrometersPerUnit = parsePositiveNumber(params.get('sdUm'))
  const spatialDataCellShapes = readString(params, 'sdShapes')
  const visiumImage = readString(params, 'vimg')
  const merscopeImage = readString(params, 'mimg')
  const ateraImage = readString(params, 'aimg')
  const visiumLibrary = readString(params, 'vlib')
  const visiumOffTissue = parseBoolean(params.get('voff'))
  const shapes = readString(params, 'shapes')

  if (linkVersion !== undefined) {
    state.linkVersion = linkVersion
  }

  if (s3Endpoint !== undefined) {
    state.s3Endpoint = s3Endpoint
  }

  if (s3Region !== undefined) {
    state.s3Region = s3Region
  }

  if (s3Style !== undefined) {
    state.s3Style = s3Style
  }

  if (collectionUrl !== undefined) {
    state.collectionUrl = collectionUrl
  }

  if (collectionView !== undefined) {
    state.collectionView = collectionView
  }

  if (collectionOrder !== undefined) {
    state.collectionOrder = collectionOrder
  }

  if (collectionContrast !== undefined) {
    state.collectionContrast = collectionContrast
  }

  if (collectionPreviewSize !== undefined) {
    state.collectionPreviewSize = collectionPreviewSize
  }

  if (compareUrls !== undefined) {
    state.compareUrls = compareUrls
  }

  if (compareLinks.length > 0) {
    state.compareLinks = compareLinks
  }

  if (compareImages.length > 0) {
    state.compareImages = compareImages
  }

  if (compareChannels.length > 0) {
    state.compareChannels = compareChannels
  }

  if (compareBoundaries.some(Boolean)) {
    state.compareBoundaries = compareBoundaries
  }

  if (compareNuclei.some(Boolean)) {
    state.compareNuclei = compareNuclei
  }

  if (compareTranscripts.some(Boolean)) {
    state.compareTranscripts = compareTranscripts
  }

  if (comparePlanes.some((plane) => plane !== null)) {
    state.comparePlanes = comparePlanes
  }

  if (compareAnnotationSets.some((set) => set !== null)) {
    state.compareAnnotationSets = compareAnnotationSets
  }

  if (compareTools.some((tool) => tool !== null)) {
    state.compareTools = compareTools
  }

  if (compareRois.some((selection) => selection !== null)) {
    state.compareRois = compareRois
  }

  if (sectionView !== undefined) {
    state.sectionView = sectionView
  }

  if (sectionCamera !== undefined) {
    state.sectionCamera = sectionCamera
  }

  if (sectionDepth !== undefined) {
    state.sectionDepth = sectionDepth
  }

  if (sectionRange !== undefined) {
    state.sectionRange = sectionRange
  }

  if (datasetUrl !== undefined) {
    state.datasetUrl = datasetUrl
  }

  if (datasetReader !== undefined) {
    state.datasetReader = datasetReader
  }

  if (annotationGroupIds !== undefined) {
    state.annotationGroupIds = annotationGroupIds
  }

  if (annotationUrl !== undefined) {
    state.annotationUrl = annotationUrl
  }

  if (customImageUrls !== undefined) {
    state.customImageUrls = customImageUrls
  }

  if (customImageOpacities !== undefined) {
    state.customImageOpacities = customImageOpacities
  }

  if (customImageZPlanes !== undefined) {
    state.customImageZPlanes = customImageZPlanes
  }

  if (customImageTimePoints !== undefined) {
    state.customImageTimePoints = customImageTimePoints
  }

  if (segmentationUrl !== undefined) {
    state.segmentationUrl = segmentationUrl

    if (segmentationFormat !== undefined) {
      state.segmentationFormat = segmentationFormat
    }

    if (segmentationUnits !== undefined) {
      state.segmentationUnits = segmentationUnits
    }

    if (segmentationCellsLevel !== undefined) {
      state.segmentationCellsLevel = segmentationCellsLevel
    }
  }

  if (selectedGenes !== undefined) {
    state.selectedGenes = selectedGenes
  }
  if (geneSets !== undefined) {
    state.geneSets = geneSets
  }
  if (geneSetColors !== undefined) {
    state.geneSetColors = geneSetColors
  }
  if (expressionMatrix !== undefined) {
    state.expressionMatrix = expressionMatrix
  }

  if (viewState !== undefined) {
    state.viewState = viewState
  }

  if (roiSelection !== undefined) {
    state.roiSelection = roiSelection
  }

  if (activeTab !== undefined) {
    state.activeTab = activeTab
  }

  if (panels !== undefined) {
    state.panels = panels
  }

  if (card !== undefined) {
    state.card = card
  }

  if (tool !== undefined) {
    state.tool = tool
  }

  if (plot !== undefined) {
    state.plot = plot
  }

  if (neighbourhood !== undefined) {
    state.neighbourhood = neighbourhood
  }

  if (plotGroupBy !== undefined) {
    state.plotGroupBy = plotGroupBy
  }

  if (query !== undefined) {
    state.query = query
  }

  if (hiddenLayers !== undefined) {
    state.hiddenLayers = hiddenLayers
  }

  if (hiddenAnnotationIds !== undefined) {
    state.hiddenAnnotationIds = hiddenAnnotationIds
  }

  if (shownAnnotationIds !== undefined) {
    state.shownAnnotationIds = shownAnnotationIds
  }

  if (hiddenAnnotationSetIds !== undefined) {
    state.hiddenAnnotationSetIds = hiddenAnnotationSetIds
  }

  if (annotationColors !== undefined) {
    state.annotationColors = annotationColors
  }

  if (geneExpressionColorScale !== undefined) {
    state.geneExpressionColorScale = geneExpressionColorScale
  }

  if (geneExpressionScaleRange !== undefined) {
    state.geneExpressionScaleRange = geneExpressionScaleRange
  }

  if (geneExpressionScoreMode !== undefined) {
    state.geneExpressionScoreMode = geneExpressionScoreMode
  }

  if (geneExpressionDetailMode !== undefined) {
    state.geneExpressionDetailMode = geneExpressionDetailMode
  }

  if (observationColorMode !== undefined) {
    state.observationColorMode = observationColorMode
  }

  if (cellMetadataTrackId !== undefined) {
    state.cellMetadataTrackId = cellMetadataTrackId
  }

  if (coordinateUnit !== undefined) {
    state.coordinateUnit = coordinateUnit
  }

  if (measurementUnit !== undefined) {
    state.measurementUnit = measurementUnit
  }

  if (shouldLoadMorphology !== undefined) {
    state.shouldLoadMorphology = shouldLoadMorphology
  }

  if (boundaryCellLimit !== undefined) {
    state.boundaryCellLimit = boundaryCellLimit
  }

  if (simplifyOutlines !== undefined) {
    state.simplifyOutlines = simplifyOutlines
  }

  if (imageOpacity !== undefined) {
    state.imageOpacity = imageOpacity
  }

  if (cellFillOpacity !== undefined) {
    state.cellFillOpacity = cellFillOpacity
  }

  if (cellPointScale !== undefined) {
    state.cellPointScale = cellPointScale
  }

  if (showCellBoundaries !== undefined) {
    state.showCellBoundaries = showCellBoundaries
  }

  if (showNucleusBoundaries !== undefined) {
    state.showNucleusBoundaries = showNucleusBoundaries
  }

  if (showHoverTooltips !== undefined) {
    state.showHoverTooltips = showHoverTooltips
  }

  if (showMinimap !== undefined) {
    state.showMinimap = showMinimap
  }

  if (showAxes !== undefined) {
    state.showAxes = showAxes
  }

  if (showLegend !== undefined) {
    state.showLegend = showLegend
  }

  if (showNavigation !== undefined) {
    state.showNavigation = showNavigation
  }

  if (showScaleBar !== undefined) {
    state.showScaleBar = showScaleBar
  }

  if (cellBoundaryOpacity !== undefined) {
    state.cellBoundaryOpacity = cellBoundaryOpacity
  }

  if (morphologyEnabledChannelIds !== undefined) {
    state.morphologyEnabledChannelIds = morphologyEnabledChannelIds
  }

  if (morphologyChannelColors !== undefined) {
    state.morphologyChannelColors = morphologyChannelColors
  }

  if (channelSets !== undefined) {
    state.channelSets = channelSets.trim()
  }

  if (segment !== undefined) {
    state.segment = segment.trim()
  }

  if (morphologyZPlane !== undefined) {
    state.morphologyZPlane = morphologyZPlane
  }

  if (morphologyTimePoint !== undefined) {
    state.morphologyTimePoint = morphologyTimePoint
  }

  if (morphologyPosition !== undefined) {
    state.morphologyPosition = morphologyPosition
  }

  if (imageView !== undefined) {
    state.imageView = imageView
  }

  if (imageCamera !== undefined) {
    state.imageCamera = imageCamera
  }

  if (imagePlaneStride !== undefined) {
    state.imagePlaneStride = imagePlaneStride
  }

  if (imageRendering !== undefined) {
    state.imageRendering = imageRendering
  }

  if (cellView !== undefined) {
    state.cellView = cellView
  }

  if (roiView !== undefined) {
    state.roiView = roiView
  }

  if (roiCamera !== undefined) {
    state.roiCamera = roiCamera
  }

  if (roi3d !== undefined) {
    state.roi3d = roi3d
  }

  if (provisionalContrast !== undefined) {
    state.provisionalContrast = provisionalContrast
  }

  if (transcriptOverlay !== undefined) {
    state.transcriptOverlay = transcriptOverlay
  }

  if (transcriptDetailMode !== undefined) {
    state.transcriptDetailMode = transcriptDetailMode
  }

  if (transcriptMinQv !== undefined) {
    state.transcriptMinQv = transcriptMinQv
  }

  if (transcriptGeneOnly !== undefined) {
    state.transcriptGeneOnly = transcriptGeneOnly
  }

  if (transcriptFeatureFilterMode !== undefined) {
    state.transcriptFeatureFilterMode = transcriptFeatureFilterMode
  }

  if (transcriptDensityColorScale !== undefined) {
    state.transcriptDensityColorScale = transcriptDensityColorScale
  }

  if (transcriptPointColorMode !== undefined) {
    state.transcriptPointColorMode = transcriptPointColorMode
  }

  if (transcriptExactPointLimit !== undefined) {
    state.transcriptExactPointLimit = transcriptExactPointLimit
  }

  if (transcriptOpacity !== undefined) {
    state.transcriptOpacity = transcriptOpacity
  }

  if (transcriptPointSize !== undefined) {
    state.transcriptPointSize = transcriptPointSize
  }

  if (magicLensScope !== undefined) {
    state.magicLensScope = magicLensScope
  }

  if (magicLensActive !== undefined) {
    state.magicLensActive = magicLensActive
  }

  if (magicLensRadiusMicrometers !== undefined) {
    state.magicLensRadiusMicrometers = magicLensRadiusMicrometers
  }

  if (spatialDataTable !== undefined) {
    state.spatialDataTable = spatialDataTable
  }

  if (spatialDataCoordinateSystem !== undefined) {
    state.spatialDataCoordinateSystem = spatialDataCoordinateSystem
  }

  if (spatialDataImage !== undefined) {
    state.spatialDataImage = spatialDataImage
  }

  if (spatialDataMicrometersPerUnit !== undefined) {
    state.spatialDataMicrometersPerUnit = spatialDataMicrometersPerUnit
  }

  if (spatialDataCellShapes !== undefined) {
    state.spatialDataCellShapes = spatialDataCellShapes
  }

  if (visiumImage !== undefined) {
    state.visiumImage = visiumImage
  }

  if (merscopeImage !== undefined) {
    state.merscopeImage = merscopeImage
  }

  if (ateraImage !== undefined) {
    state.ateraImage = ateraImage
  }

  if (visiumLibrary !== undefined) {
    state.visiumLibrary = visiumLibrary
  }

  if (visiumOffTissue !== undefined) {
    state.visiumOffTissue = visiumOffTissue
  }

  if (shapes !== undefined) {
    state.shapes = shapes
  }

  return state
}

export function formatShareableState(state: ShareableState): string {
  const params = new URLSearchParams()
  const s3 = linkS3Settings(state)
  const linkAddress = (value: string | undefined) => addressInLink(value, s3)

  params.set('xv', HASH_VERSION)

  // Before the addresses, so a link cut short keeps how they are read.
  if (s3 !== undefined) {
    setOptionalString(params, 's3Endpoint', s3.endpoint)
    setOptionalString(params, 's3Region', s3.region)
    setOptionalString(params, 's3Style', s3.style)
  }

  if (state.collectionUrl !== undefined && state.collectionUrl.trim() !== '') {
    params.set('collection', linkAddress(state.collectionUrl) ?? '')
  }

  setOptionalString(params, 'collectionView', state.collectionView)
  setOptionalString(params, 'collectionOrder', state.collectionOrder)
  setOptionalString(params, 'collectionContrast', state.collectionContrast)

  if (
    state.collectionPreviewSize !== undefined &&
    Number.isFinite(state.collectionPreviewSize)
  ) {
    params.set(
      'collectionPreviewSize',
      Math.max(1, Math.floor(state.collectionPreviewSize)).toString(),
    )
  }

  if (state.compareUrls !== undefined) {
    for (const compareUrl of state.compareUrls) {
      setOptionalString(params, 'compare', linkAddress(compareUrl), 'append')
    }
  }

  if (state.compareLinks !== undefined) {
    for (const compareLink of state.compareLinks) {
      params.append(
        'compareLink',
        compareLink === null ? '' : formatPanelLink(compareLink),
      )
    }
  }

  if (state.compareImages !== undefined) {
    for (const compareImage of state.compareImages) {
      params.append(
        'compareImage',
        compareImage === 'cells' ? '1' : compareImage === 'only' ? 'only' : '',
      )
    }
  }

  if (state.compareChannels !== undefined) {
    for (const channels of state.compareChannels) {
      params.append(
        'compareChannels',
        channels === null
          ? ''
          : channels.length === 0
            ? '-'
            : channels.map(escapeCsvEntry).join(','),
      )
    }
  }

  for (const [key, flags] of [
    ['compareBoundaries', state.compareBoundaries],
    ['compareNuclei', state.compareNuclei],
    ['compareTranscripts', state.compareTranscripts],
  ] as const) {
    if (flags?.some(Boolean) !== true) continue

    for (const flag of flags) {
      params.append(key, flag ? '1' : '')
    }
  }

  if (state.comparePlanes?.some((plane) => plane !== null) === true) {
    for (const plane of state.comparePlanes) {
      params.append('comparePlane', plane === null ? '' : formatPanelPlane(plane))
    }
  }

  if (state.compareAnnotationSets?.some((set) => set !== null) === true) {
    for (const set of state.compareAnnotationSets) {
      params.append('compareGroups', set ?? '')
    }
  }

  if (state.compareTools?.some((tool) => tool !== null) === true) {
    for (const tool of state.compareTools) {
      params.append('compareTool', tool ?? '')
    }
  }

  if (state.compareRois?.some((selection) => selection !== null) === true) {
    for (const selection of state.compareRois) {
      params.append('compareRoi', selection === null ? '' : formatRoiSelection(selection))
    }
  }

  setOptionalString(params, 'sectionView', state.sectionView)
  setOptionalString(params, 'sectionCamera', state.sectionCamera)
  setOptionalString(params, 'sectionDepth', state.sectionDepth)
  setOptionalString(params, 'sectionRange', state.sectionRange)

  if (state.datasetUrl !== undefined && state.datasetUrl.trim() !== '') {
    params.set('dataset', linkAddress(state.datasetUrl) ?? '')
    setOptionalString(params, 'reader', state.datasetReader)
  }

  setOptionalString(params, 'annotationUrl', linkAddress(state.annotationUrl))

  if (state.annotationGroupIds !== undefined && state.annotationGroupIds.length > 0) {
    params.set('groups', state.annotationGroupIds.map(escapeCsvEntry).join(','))
  }

  if (state.customImageUrls !== undefined) {
    for (const customImageUrl of state.customImageUrls) {
      setOptionalString(params, 'customImageUrl', linkAddress(customImageUrl), 'append')
    }

    if (state.customImageUrls.length === 0) {
      params.append('customImageUrl', '')
    }
  }

  if (state.customImageOpacities !== undefined) {
    for (const customImageOpacity of state.customImageOpacities) {
      if (Number.isFinite(customImageOpacity)) {
        params.append('customImageOpacity', roundForHash(customImageOpacity).toString())
      }
    }
  }

  appendLayerIndices(params, 'customImageZ', state.customImageZPlanes)
  appendLayerIndices(params, 'customImageT', state.customImageTimePoints)

  if (state.segmentationUrl !== undefined && state.segmentationUrl.trim() !== '') {
    params.set('segmentation', linkAddress(state.segmentationUrl) ?? '')
    setOptionalString(params, 'segmentationFormat', state.segmentationFormat)
    setOptionalString(params, 'segmentationUnits', state.segmentationUnits)

    if (state.segmentationCellsLevel !== undefined) {
      params.set('cells', state.segmentationCellsLevel.toString())
    }
  }

  // Written even when empty, which a link does only to clear a manifest's
  // genes (withoutShareableDefaults leaves out the usual empty list).
  if (state.selectedGenes !== undefined) {
    params.set('genes', state.selectedGenes.map(escapeCsvEntry).join(','))
  }

  setOptionalString(params, 'geneSets', state.geneSets)
  setOptionalString(params, 'geneSetColors', state.geneSetColors)

  const matrixLink =
    state.expressionMatrix === undefined
      ? undefined
      : expressionMatrixToLink(state.expressionMatrix)

  if (matrixLink !== undefined) {
    params.set('matrix', matrixLink)
  }

  if (state.viewState !== undefined) {
    params.set('view', formatViewState(state.viewState))
  }

  if (state.roiSelection !== undefined) {
    params.set('roi', formatRoiSelection(state.roiSelection))
  }

  setOptionalString(params, 'tab', state.activeTab)

  if (state.panels !== undefined) {
    params.set('panel', state.panels.map(escapeCsvEntry).join(','))
  }

  setOptionalString(params, 'card', state.card)
  setOptionalString(params, 'tool', state.tool)
  setOptionalString(params, 'plot', state.plot)
  setOptionalString(params, 'nbhd', state.neighbourhood)
  setOptionalString(params, 'groupBy', state.plotGroupBy)
  setOptionalString(params, 'query', state.query)

  if (state.hiddenLayers !== undefined && state.hiddenLayers.length > 0) {
    params.set('hidden', state.hiddenLayers.map(escapeCsvEntry).join(','))
  }

  setEscapedCsv(params, 'hiddenClasses', state.hiddenAnnotationIds)
  setEscapedCsv(params, 'shownClasses', state.shownAnnotationIds)
  setEscapedCsv(params, 'hiddenSets', state.hiddenAnnotationSetIds)

  // Only well-formed colours, so what is written reads back.
  const classColors = Object.entries(state.annotationColors ?? {}).flatMap(
    ([id, color]) =>
      id.trim() !== '' && /^#[\da-f]{6}$/i.test(color)
        ? [`${id}:${color.slice(1).toLowerCase()}`]
        : [],
  )

  setEscapedCsv(params, 'classColors', classColors)
  setOptionalString(params, 'scale', state.geneExpressionColorScale)
  setOptionalString(params, 'geneRange', state.geneExpressionScaleRange)
  setOptionalString(params, 'score', state.geneExpressionScoreMode)
  setOptionalString(params, 'detail', state.geneExpressionDetailMode)
  setOptionalString(params, 'cellColor', state.observationColorMode)
  setOptionalString(params, 'cellTrack', state.cellMetadataTrackId)
  setOptionalString(params, 'coord', state.coordinateUnit)
  setOptionalString(params, 'measureUnit', state.measurementUnit)

  if (state.shouldLoadMorphology !== undefined) {
    params.set('morphology', state.shouldLoadMorphology ? '1' : '0')
  }

  if (state.boundaryCellLimit !== undefined && Number.isFinite(state.boundaryCellLimit)) {
    params.set(
      'boundaryLimit',
      Math.max(1, Math.floor(state.boundaryCellLimit)).toString(),
    )
  }

  if (state.simplifyOutlines !== undefined) {
    params.set('simplifyOutlines', state.simplifyOutlines ? '1' : '0')
  }

  if (state.imageOpacity !== undefined && Number.isFinite(state.imageOpacity)) {
    params.set('imgOpacity', roundForHash(state.imageOpacity).toString())
  }

  if (state.cellFillOpacity !== undefined && Number.isFinite(state.cellFillOpacity)) {
    params.set('cellFill', roundForHash(state.cellFillOpacity).toString())
  }

  if (state.cellPointScale !== undefined && Number.isFinite(state.cellPointScale)) {
    params.set('cellSize', roundForHash(state.cellPointScale).toString())
  }

  if (state.showCellBoundaries !== undefined) {
    params.set('cellBounds', state.showCellBoundaries ? '1' : '0')
  }

  if (state.showNucleusBoundaries !== undefined) {
    params.set('nucleusBounds', state.showNucleusBoundaries ? '1' : '0')
  }

  if (state.showHoverTooltips !== undefined) {
    params.set('hoverTips', state.showHoverTooltips ? '1' : '0')
  }

  if (state.showMinimap !== undefined) {
    params.set('minimap', state.showMinimap ? '1' : '0')
  }

  if (state.showAxes !== undefined) {
    params.set('axes', state.showAxes ? '1' : '0')
  }

  if (state.showLegend !== undefined) {
    params.set('legend', state.showLegend ? '1' : '0')
  }

  if (state.showNavigation !== undefined) {
    params.set('navButtons', state.showNavigation ? '1' : '0')
  }

  if (state.showScaleBar !== undefined) {
    params.set('scaleBar', state.showScaleBar ? '1' : '0')
  }

  if (
    state.cellBoundaryOpacity !== undefined &&
    Number.isFinite(state.cellBoundaryOpacity)
  ) {
    params.set('cellBoundary', roundForHash(state.cellBoundaryOpacity).toString())
  }

  if (state.morphologyEnabledChannelIds !== undefined) {
    params.set(
      'channels',
      state.morphologyEnabledChannelIds.map(escapeCsvEntry).join(','),
    )
  }

  const channelColors = Object.entries(state.morphologyChannelColors ?? {})

  if (channelColors.length > 0) {
    params.set(
      'channelColors',
      channelColors
        .map(([id, color]) => escapeCsvEntry(`${id}:${formatHexColor(color)}`))
        .join(','),
    )
  }

  // Written even when empty, which a link does only to drop a manifest's
  // sets (withoutShareableDefaults leaves out the usual empty value).
  if (state.channelSets !== undefined) {
    params.set('channelSets', state.channelSets)
  }

  if (state.segment !== undefined) {
    params.set('segment', state.segment)
  }

  if (state.morphologyZPlane !== undefined && Number.isFinite(state.morphologyZPlane)) {
    params.set('z', Math.max(0, Math.floor(state.morphologyZPlane)).toString())
  }

  if (
    state.morphologyTimePoint !== undefined &&
    Number.isFinite(state.morphologyTimePoint)
  ) {
    params.set('t', Math.max(0, Math.floor(state.morphologyTimePoint)).toString())
  }

  if (
    state.morphologyPosition !== undefined &&
    Number.isFinite(state.morphologyPosition)
  ) {
    params.set('p', Math.max(0, Math.floor(state.morphologyPosition)).toString())
  }

  setOptionalString(params, 'imageView', state.imageView)
  setOptionalString(params, 'imageCamera', state.imageCamera)

  if (
    state.imagePlaneStride !== undefined &&
    Number.isSafeInteger(state.imagePlaneStride) &&
    state.imagePlaneStride > 0
  ) {
    params.set('planeStride', state.imagePlaneStride.toString())
  }
  setOptionalString(params, 'imageRendering', state.imageRendering)
  setOptionalString(params, 'cellView', state.cellView)
  setOptionalString(params, 'roiView', state.roiView)
  setOptionalString(params, 'roiCamera', state.roiCamera)
  setOptionalString(params, 'roi3d', state.roi3d)

  if (state.provisionalContrast !== undefined) {
    params.set('provisionalContrast', state.provisionalContrast ? '1' : '0')
  }

  if (state.transcriptOverlay !== undefined) {
    params.set('tx', state.transcriptOverlay ? '1' : '0')
  }

  setOptionalString(params, 'txDetail', state.transcriptDetailMode)

  if (state.transcriptMinQv !== undefined && Number.isFinite(state.transcriptMinQv)) {
    params.set('txQv', Math.max(0, Math.floor(state.transcriptMinQv)).toString())
  }

  if (state.transcriptGeneOnly !== undefined) {
    params.set('txGene', state.transcriptGeneOnly ? '1' : '0')
  }

  setOptionalString(params, 'txFilter', state.transcriptFeatureFilterMode)
  setOptionalString(params, 'txDensity', state.transcriptDensityColorScale)
  setOptionalString(params, 'txColor', state.transcriptPointColorMode)

  if (
    state.transcriptExactPointLimit !== undefined &&
    Number.isFinite(state.transcriptExactPointLimit)
  ) {
    params.set(
      'txBudget',
      Math.max(1, Math.floor(state.transcriptExactPointLimit)).toString(),
    )
  }

  if (state.transcriptOpacity !== undefined && Number.isFinite(state.transcriptOpacity)) {
    params.set('txOpacity', roundForHash(state.transcriptOpacity).toString())
  }

  if (
    state.transcriptPointSize !== undefined &&
    Number.isFinite(state.transcriptPointSize)
  ) {
    params.set('txSize', Math.max(1, Math.floor(state.transcriptPointSize)).toString())
  }

  setOptionalString(params, 'lensScope', state.magicLensScope)

  if (state.magicLensActive !== undefined) {
    params.set('lens', state.magicLensActive ? '1' : '0')
  }

  if (
    state.magicLensRadiusMicrometers !== undefined &&
    Number.isFinite(state.magicLensRadiusMicrometers)
  ) {
    params.set(
      'lensRadius',
      Math.max(1, Math.floor(state.magicLensRadiusMicrometers)).toString(),
    )
  }

  setOptionalString(params, 'sdTable', state.spatialDataTable)
  setOptionalString(params, 'sdCs', state.spatialDataCoordinateSystem)
  setOptionalString(params, 'sdImage', state.spatialDataImage)

  if (
    state.spatialDataMicrometersPerUnit !== undefined &&
    Number.isFinite(state.spatialDataMicrometersPerUnit) &&
    state.spatialDataMicrometersPerUnit > 0
  ) {
    params.set(
      'sdUm',
      Number(state.spatialDataMicrometersPerUnit.toPrecision(6)).toString(),
    )
  }

  setOptionalString(params, 'sdShapes', state.spatialDataCellShapes)

  setOptionalString(params, 'vimg', state.visiumImage)
  setOptionalString(params, 'mimg', state.merscopeImage)
  setOptionalString(params, 'aimg', state.ateraImage)
  setOptionalString(params, 'vlib', state.visiumLibrary)

  if (state.visiumOffTissue !== undefined) {
    params.set('voff', state.visiumOffTissue ? '1' : '0')
  }

  setOptionalString(params, 'shapes', state.shapes)

  const text = params.toString()
  return text === '' ? '' : `#${text}`
}

export function viewStateToShareable(viewState: {
  readonly target: readonly [number, number, number]
  readonly zoom: number
}): ShareableViewState {
  return {
    target: [
      roundForHash(viewState.target[0] ?? 0),
      roundForHash(viewState.target[1] ?? 0),
      roundForHash(viewState.target[2] ?? 0),
    ],
    zoom: roundForHash(viewState.zoom),
  }
}

export function shareableViewStateKey(viewState: ShareableViewState | undefined): string {
  if (viewState === undefined) {
    return ''
  }

  return `${viewState.target.join(':')}:${viewState.zoom}`
}

// The parameters that hold addresses. A link holds them without credentials
// (formatShareableState), and this tab reads them with the signed address it
// opened them with (accessUrl), so a reload keeps reading (S1).
const LINK_ADDRESS_PARAMETERS: ReadonlySet<string> = new Set([
  'collection',
  'compare',
  'dataset',
  'annotationUrl',
  'customImageUrl',
  'segmentation',
])

function readAddress(
  params: URLSearchParams,
  name: string,
  s3: S3Settings,
): string | undefined {
  const value = readString(params, name)
  return value === undefined ? undefined : addressToRead(value, s3)
}

// The address to read for one in a link: an S3 address as the HTTPS address
// it is read from with the link's settings, or the signed address this tab
// opened it with (accessUrl). An S3 address that cannot be read stays as
// written, for the load to say why.
function addressToRead(value: string, s3: S3Settings): string {
  const trimmed = value.trim()

  if (isS3Address(trimmed)) {
    return readableAddress(trimmed, s3)
  }

  const restored = accessUrl(trimmed)
  return restored === trimmed ? value : restored
}

// The S3 settings a link gives, for the address field.
export function s3SettingsFromLink(state: ShareableState): S3Settings {
  const style = parseS3Style(state.s3Style)

  return {
    ...(state.s3Endpoint === undefined ? {} : { endpoint: state.s3Endpoint }),
    ...(state.s3Region === undefined ? {} : { region: state.s3Region }),
    ...(style === undefined ? {} : { style }),
  }
}

function readS3Settings(params: URLSearchParams): S3Settings {
  const endpoint = readString(params, 's3Endpoint')?.trim()
  const region = readString(params, 's3Region')?.trim()
  const style = parseS3Style(readString(params, 's3Style'))

  return {
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(region === undefined ? {} : { region }),
    ...(style === undefined ? {} : { style }),
  }
}

// The settings a link writes for its S3 addresses: those the first of them,
// the collection's or else the dataset's, was opened with. An address opened
// with other settings is written as the HTTPS address it is read from.
function linkS3Settings(state: ShareableState): S3Settings | undefined {
  const addresses = [
    state.collectionUrl,
    state.datasetUrl,
    ...(state.compareUrls ?? []),
    ...(state.customImageUrls ?? []),
    state.annotationUrl,
    state.segmentationUrl,
  ]

  for (const address of addresses) {
    const source = address === undefined ? undefined : s3SourceOf(address.trim())
    if (source !== undefined) return source.settings
  }

  return undefined
}

// The address a link shows: the S3 address an address was built from, when
// the link's settings read it there, else the address without credentials,
// which this tab remembers (shareableUrl).
function addressInLink(
  value: string | undefined,
  s3: S3Settings | undefined,
): string | undefined {
  if (value === undefined || value.trim() === '') return value

  const trimmed = value.trim()
  const source = s3 === undefined ? undefined : s3SourceOf(trimmed)

  return source !== undefined && s3 !== undefined && readsSameWith(source, s3)
    ? source.address
    : shareableUrl(trimmed)
}

// A link's hash or query string with its addresses as formatShareableState
// writes them, for a link copied before the view has written its own.
export function withShareableAddresses(raw: string): string {
  const prefix = raw.startsWith('#') || raw.startsWith('?') ? raw[0] : ''
  const params = new URLSearchParams(prefix === '' ? raw : raw.slice(1))
  const s3 = readS3Settings(params)
  const next = new URLSearchParams()
  let changed = false

  for (const [key, value] of params) {
    const written = LINK_ADDRESS_PARAMETERS.has(key)
      ? (addressInLink(value, s3) ?? value)
      : value
    changed ||= written !== value
    next.append(key, written)
  }

  return changed ? `${prefix}${next.toString()}` : raw
}

// Whether a link (its hash or query string) leaves out credentials that this
// tab reads one of its addresses with, so it opens nothing for others
// without their own access.
export function linkLeavesOutAccess(raw: string): boolean {
  const params = new URLSearchParams(
    raw.startsWith('#') || raw.startsWith('?') ? raw.slice(1) : raw,
  )

  for (const [key, value] of params) {
    if (LINK_ADDRESS_PARAMETERS.has(key) && hasRememberedAccess(value.trim())) return true
  }

  return false
}

function readString(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name)
  return value === null || value.trim() === '' ? undefined : value
}

function readStrings(
  params: URLSearchParams,
  name: string,
): readonly string[] | undefined {
  const values = params
    .getAll(name)
    .map((value) => value.trim())
    .filter((value) => value.length > 0)

  return values.length === 0 ? undefined : values
}

function readUnitNumbers(
  params: URLSearchParams,
  name: string,
): readonly number[] | undefined {
  const values = params
    .getAll(name)
    .map((value) => parseUnitNumber(value))
    .filter((value): value is number => value !== undefined)

  return values.length === 0 ? undefined : values
}

// A custom image layer index per layer, such as its z plane: empty for a
// layer at its image's default, and none after the last that is not.
function appendLayerIndices(
  params: URLSearchParams,
  key: string,
  values: readonly (number | null)[] | undefined,
): void {
  if (values === undefined) {
    return
  }

  const indices = values.map((value) =>
    value !== null && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null,
  )

  while (indices.at(-1) === null) {
    indices.pop()
  }

  for (const index of indices) {
    params.append(key, index === null ? '' : index.toString())
  }
}

// One entry for each time `name` repeats: a non-negative integer, or null
// where it is empty or not one, so entries keep their layer's position.
function readOptionalIndices(
  params: URLSearchParams,
  name: string,
): readonly (number | null)[] | undefined {
  const values = params
    .getAll(name)
    .map((value) => (value.trim() === '' ? null : parseNonNegativeInteger(value)))
    .map((value) => value ?? null)

  return values.some((value) => value !== null) ? values : undefined
}

function readCsv(params: URLSearchParams, name: string): readonly string[] | undefined {
  const value = params.get(name)

  if (value === null || value.trim() === '') {
    return undefined
  }

  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)

  return entries.length === 0 ? undefined : entries
}

// A comma-separated list whose entries may hold commas, written as `%2C`
// (and `%` as `%25`).
function readEscapedCsv(
  params: URLSearchParams,
  name: string,
): readonly string[] | undefined {
  return readCsv(params, name)?.map(unescapeCsvEntry)
}

function setEscapedCsv(
  params: URLSearchParams,
  name: string,
  entries: readonly string[] | undefined,
): void {
  const kept = (entries ?? []).filter((entry) => entry.trim() !== '')

  if (kept.length > 0) {
    params.set(name, kept.map(escapeCsvEntry).join(','))
  }
}

// A part of a structured value such as `query=` or `geneSets=`: `%`, `;`,
// `|` and `,` inside it are written as `%25`, `%3B`, `%7C` and `%2C`.
export function escapeLinkPart(value: string): string {
  return value
    .replaceAll('%', '%25')
    .replaceAll(';', '%3B')
    .replaceAll('|', '%7C')
    .replaceAll(',', '%2C')
}

export function unescapeLinkPart(value: string): string {
  return value.replace(/%(25|3B|7C|2C)/gi, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16)),
  )
}

function escapeCsvEntry(entry: string): string {
  return entry.replaceAll('%', '%25').replaceAll(',', '%2C')
}

// Any other `%` is kept as written, so a hand-written link cannot fail here.
function unescapeCsvEntry(entry: string): string {
  return entry.replace(/%(25|2C)/gi, (_match, code: string) =>
    code === '25' ? '%' : ',',
  )
}

function readCsvAllowEmpty(
  params: URLSearchParams,
  name: string,
): readonly string[] | undefined {
  const value = params.get(name)

  if (value === null) {
    return undefined
  }

  if (value.trim() === '') {
    return []
  }

  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function setOptionalString(
  params: URLSearchParams,
  name: string,
  value: string | undefined,
  mode: 'set' | 'append' = 'set',
): void {
  if (value !== undefined && value.trim() !== '') {
    if (mode === 'append') {
      params.append(name, value.trim())
      return
    }

    params.set(name, value.trim())
  }
}

function parsePanelLink(value: string): ShareablePanelLink | null {
  const [flag, ...rest] = value.split(',')

  if (flag !== '0' && flag !== '1') return null

  const linked = flag === '1'
  if (rest.length === 0) return { linked }

  const numbers = parseNumberList(rest.join(','), 3)

  return numbers === null
    ? null
    : { linked, values: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0] }
}

function parsePanelImage(value: string): ShareablePanelImage {
  const trimmed = value.trim()

  return trimmed === '1' ? 'cells' : trimmed === 'only' ? 'only' : null
}

// `Channel:0:ff00ff,Channel:3:d73f7c`: each entry's colour follows its last
// `:`, so the channel ID may hold colons. Malformed entries are skipped.
function parseChannelColors(
  value: string | null,
): Readonly<Record<string, readonly [number, number, number]>> | undefined {
  const colors: Record<string, readonly [number, number, number]> = {}

  for (const [id, hex] of readIdColorEntries(value)) {
    colors[id] = [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ]
  }

  return Object.keys(colors).length === 0 ? undefined : colors
}

// `analysis:leiden:3:ff7f0e`: the same entries by annotation class ID, which
// holds colons too, as `#rrggbb`.
function parseClassColors(
  value: string | null,
): Readonly<Record<string, string>> | undefined {
  const colors: Record<string, string> = {}

  for (const [id, hex] of readIdColorEntries(value)) {
    colors[id] = `#${hex.toLowerCase()}`
  }

  return Object.keys(colors).length === 0 ? undefined : colors
}

// The `id:rrggbb` entries of a comma-separated value as each ID and its six
// hex digits. An entry with no ID or no such colour is skipped.
function readIdColorEntries(
  value: string | null,
): readonly (readonly [id: string, hex: string])[] {
  if (value === null) return []

  const entries: (readonly [string, string])[] = []

  for (const entry of value.split(',')) {
    const unescaped = unescapeCsvEntry(entry.trim())
    const separator = unescaped.lastIndexOf(':')
    const hex = /^[\da-f]{6}$/i.exec(unescaped.slice(separator + 1))?.[0]

    if (separator > 0 && hex !== undefined) {
      entries.push([unescaped.slice(0, separator), hex])
    }
  }

  return entries
}

function formatHexColor(color: readonly [number, number, number]): string {
  return color
    .map((component) =>
      Math.max(0, Math.min(255, Math.round(component)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
}

function parsePanelChannels(value: string): readonly string[] | null {
  const trimmed = value.trim()

  if (trimmed === '') return null
  if (trimmed === '-') return []

  return trimmed
    .split(',')
    .map((entry) => unescapeCsvEntry(entry.trim()))
    .filter((entry) => entry.length > 0)
}

// `z,t,p`, a part empty for the image's own; null when none is given.
function parsePanelPlane(value: string): ShareablePanelPlane | null {
  const [z, t, p] = value.split(',').map((part) => {
    const trimmed = part.trim()
    return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined
  })
  const plane = {
    ...(z === undefined ? {} : { z }),
    ...(t === undefined ? {} : { t }),
    ...(p === undefined ? {} : { p }),
  }

  return Object.keys(plane).length === 0 ? null : plane
}

function formatPanelPlane(plane: ShareablePanelPlane): string {
  const part = (value: number | undefined) =>
    value === undefined ? '' : value.toString()

  return `${part(plane.z)},${part(plane.t)},${part(plane.p)}`
}

function formatPanelLink(link: ShareablePanelLink): string {
  return [link.linked ? '1' : '0', ...(link.values ?? []).map(formatHashNumber)].join(',')
}

function parseViewState(value: string | null): ShareableViewState | undefined {
  const numbers = parseNumberList(value, 4)

  if (numbers === null) {
    return undefined
  }

  return {
    target: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0],
    zoom: numbers[3] ?? 0,
  }
}

function formatViewState(viewState: ShareableViewState): string {
  return [viewState.target[0], viewState.target[1], viewState.target[2], viewState.zoom]
    .map(formatHashNumber)
    .join(',')
}

function parseRoiSelection(value: string | null): RoiSelection | undefined {
  if (value === null || value.trim() === '') {
    return undefined
  }

  const [kind, encoded] = value.split(':', 2)

  if (kind === 'box') {
    const numbers = parseNumberList(encoded ?? '', 4)

    if (numbers === null) {
      return undefined
    }

    return { kind: 'box', bbox: bboxFromNumbers(numbers) }
  }

  if (kind === 'lasso') {
    const points = (encoded ?? '')
      .split(';')
      .map((point) => parseNumberList(point, 2))
      .filter((point): point is readonly [number, number] => point !== null)
      .map((point) => dataPoint(point[0], point[1]))

    if (points.length < 3) {
      return undefined
    }

    return { kind: 'lasso', bbox: bboxFromPoints(points), points }
  }

  return undefined
}

function formatRoiSelection(selection: RoiSelection): string {
  if (selection.kind === 'box') {
    return `box:${[
      selection.bbox.minX,
      selection.bbox.minY,
      selection.bbox.maxX,
      selection.bbox.maxY,
    ]
      .map(formatHashNumber)
      .join(',')}`
  }

  return `lasso:${selection.points
    .map((point) => [point.x, point.y].map(formatHashNumber).join(','))
    .join(';')}`
}

function parseNumberList(
  value: string | null,
  expectedLength: number,
): readonly number[] | null {
  if (value === null) {
    return null
  }

  const numbers = value.split(',').map((part) => Number(part))

  if (
    numbers.length !== expectedLength ||
    numbers.some((number) => !Number.isFinite(number))
  ) {
    return null
  }

  return numbers
}

function bboxFromNumbers(numbers: readonly number[]): BBox {
  return {
    minX: micrometers(Math.min(numbers[0] ?? 0, numbers[2] ?? 0)),
    minY: micrometers(Math.min(numbers[1] ?? 0, numbers[3] ?? 0)),
    maxX: micrometers(Math.max(numbers[0] ?? 0, numbers[2] ?? 0)),
    maxY: micrometers(Math.max(numbers[1] ?? 0, numbers[3] ?? 0)),
  }
}

function bboxFromPoints(points: readonly DataPoint[]): BBox {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const point of points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }

  return {
    minX: micrometers(minX),
    minY: micrometers(minY),
    maxX: micrometers(maxX),
    maxY: micrometers(maxY),
  }
}

function dataPoint(x: number, y: number): DataPoint {
  return {
    x: micrometers(x),
    y: micrometers(y),
  }
}

function parseBoolean(value: string | null): boolean | undefined {
  if (value === '1' || value === 'true') {
    return true
  }

  if (value === '0' || value === 'false') {
    return false
  }

  return undefined
}

function parsePositiveInteger(value: string | null): number | undefined {
  if (value === null) {
    return undefined
  }

  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

function parseNonNegativeInteger(value: string | null): number | undefined {
  if (value === null) {
    return undefined
  }

  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function parsePositiveNumber(value: string | null): number | undefined {
  if (value === null) {
    return undefined
  }

  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function parseUnitNumber(value: string | null): number | undefined {
  if (value === null) {
    return undefined
  }

  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : undefined
}

function roundForHash(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(3)) : 0
}

function formatHashNumber(value: number): string {
  return roundForHash(value).toString()
}
