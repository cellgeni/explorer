import type { Color } from '@deck.gl/core'
import { useMemo } from 'react'
import type { MorphologyCanvasChannel } from '../../components/MorphologyCanvas'
import { micrometers, type BBox } from '../../data/coords'
import type { MorphologyImage, MorphologyImageChannel } from '../../data/morphologyImage'
import type { GeneExpressionBatch, SpatialElement } from '../../datasets/spatialDataset'
import type {
  AnnotationColorStyle,
  CellMetadataColorStyle,
  ObservationColorMode,
} from '../../rendering/cellStyling'
import {
  styleOverviewCellsByDistinctColors,
  styleOverviewCellsByObservation,
} from '../../rendering/cellStyling'
import {
  boundaryElementsToLayerData,
  geneExpressionElementsToLayerData,
  geneExpressionScoreSpread,
  styleGeneExpressionElementsByScale,
  transcriptAggregateBinsToLayerData,
  transcriptPointsToLayerData,
  type GeneExpressionColorScale,
  type GeneExpressionScoreMode,
  type OverviewCellDatum,
  type TranscriptAggregateLayerDataOptions,
  type TranscriptDensityColorScale,
  type TranscriptPointColorMode,
} from '../../rendering/deckLayers'
import {
  EMPTY_GRID_CELL_COLUMNS,
  gridCellColumnsBbox,
  type GridCellColumns,
} from '../../rendering/gridCellColumns'
import { annotationPaletteColor } from '../../rendering/annotationPalette'
import { overviewCellsToBbox } from '../cells/cellDetailModel'
import {
  geneExpressionBatchScaleKey,
  geneExpressionScaleKeyFor,
  rememberedGeneExpressionScale,
  type GeneExpressionScaleDomain,
} from '../genes/geneControlsModel'
import {
  estimateVisibleTranscripts,
  transcriptAggregateBinsForRendering,
  transcriptAggregateScaleMaxForRendering,
  transcriptDensityScaleValueLabels,
  transcriptPointsForRendering,
  type TranscriptCapabilityState,
  type TranscriptLayerState,
} from '../transcripts/transcriptLayerModel'
import {
  drawsProvisionalWindow,
  normalizeChannelContrast,
  type MorphologyChannelSetting,
} from '../morphology/morphologyChannels'
import { readTimestamp } from './appRuntimeModel'
import type { AnnotationState } from '../annotations/annotationModel'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import {
  AUTO_GENE_SCALE_RANGE,
  EMPTY_GENE_SCORE_SPREAD,
  geneScaleBounds,
  geneScalePercentile,
  type GeneScaleRange,
} from '../genes/geneScaleRange'

const EMPTY_ANNOTATION_STYLE_COLORS: readonly AnnotationColorStyle[] = []
const EMPTY_MORPHOLOGY_CHANNEL_OPACITIES: ReadonlyMap<string, number> = new Map()
const NO_CHANNEL_IDS: readonly string[] = []
const EMPTY_SPATIAL_ELEMENTS: readonly SpatialElement[] = []

interface ViewerLayerAnnotationOptions {
  // The shown classes of the shown sets.
  readonly annotationState: AnnotationState<StructuredLoadError>
  readonly annotationColors: Readonly<Record<string, string>>
  // A set is shown, even if all its classes are unchecked: cells stay in
  // annotation colours and fade instead of going back to the default.
  readonly annotationSetShown: boolean
}

interface ViewerLayerCellOptions {
  readonly cellMetadataTrack: CellMetadataColorStyle | null
  readonly observationColorMode: ObservationColorMode
  readonly overviewCells: readonly OverviewCellDatum[]
  // Each overview cell's Distinct colour, once found (useDistinctCellColors).
  readonly distinctColorIndices?: Uint8Array | null
  readonly gridCells?: GridCellColumns
  readonly currentViewportBbox: BBox | null
}

interface ViewerLayerGeneExpressionOptions {
  readonly geneExpressionScaleDatasetUrl: string
  readonly geneExpressionScoreMode: GeneExpressionScoreMode
  readonly selectedGenes: readonly string[]
  readonly geneExpressionBatch: GeneExpressionBatch | null
  readonly geneExpressionScaleDomain: GeneExpressionScaleDomain
  readonly geneExpressionColorScale: GeneExpressionColorScale
  // The Gene scale's range; Auto when left out.
  readonly geneExpressionScaleRange?: GeneScaleRange
}

interface ViewerLayerTranscriptOptions {
  // Its transcripts.zarr.zip grid counts, when read, give the visible
  // transcript estimate.
  readonly transcriptCapabilityState: TranscriptCapabilityState<StructuredLoadError>
  // The filters exact points use, which the estimate counts by.
  readonly transcriptMinQv: number
  readonly transcriptGeneOnly: boolean
  readonly transcriptLayerState: TranscriptLayerState<StructuredLoadError>
  readonly transcriptPointColorMode: TranscriptPointColorMode
  readonly transcriptDensityColorScale: TranscriptDensityColorScale
  // The transcript gene legend (15.4-C): each gene's colour, and genes whose
  // points are hidden; with Point color on Gene set, each gene's set, which
  // gene markers merge. All must be stable between renders.
  readonly transcriptGeneColor?: (featureName: string) => Color
  readonly hiddenTranscriptGenes?: ReadonlySet<string>
  readonly transcriptGeneGroup?: TranscriptAggregateLayerDataOptions['featureGroup']
}

interface ViewerLayerMorphologyOptions {
  readonly morphologyImage: MorphologyImage | null
  readonly morphologyChannels: readonly MorphologyImageChannel[]
  readonly morphologyChannelSettings: readonly MorphologyChannelSetting[]
  readonly morphologyChannelOpacities?: ReadonlyMap<string, number>
  // The channels being auto-contrasted, and whether they are drawn in their
  // loaded tiles' window meanwhile (a link's or manifest's
  // provisionalContrast).
  readonly autoContrastChannelIds?: readonly string[]
  readonly provisionalContrast?: boolean
}

interface ViewerLayerBoundaryOptions {
  readonly boundaryElements: readonly SpatialElement[]
  readonly nucleusBoundaryElements?: readonly SpatialElement[]
  // Outline colour of cells the data gives none (an image's imported
  // segmentation); the default grey otherwise.
  readonly boundaryLineColor?: Color | undefined
}

interface UseViewerLayerDataOptions {
  readonly annotations: ViewerLayerAnnotationOptions
  readonly cells: ViewerLayerCellOptions
  readonly geneExpression: ViewerLayerGeneExpressionOptions
  readonly transcripts: ViewerLayerTranscriptOptions
  readonly morphology: ViewerLayerMorphologyOptions
  readonly boundaries: ViewerLayerBoundaryOptions
}

export function useViewerLayerData({
  annotations,
  boundaries,
  cells,
  geneExpression,
  morphology,
  transcripts,
}: UseViewerLayerDataOptions) {
  const { annotationColors, annotationState, annotationSetShown } = annotations
  const {
    cellMetadataTrack,
    currentViewportBbox,
    distinctColorIndices = null,
    gridCells = EMPTY_GRID_CELL_COLUMNS,
    observationColorMode,
    overviewCells,
  } = cells
  const {
    geneExpressionBatch,
    geneExpressionColorScale,
    geneExpressionScaleDatasetUrl,
    geneExpressionScaleDomain,
    geneExpressionScaleRange = AUTO_GENE_SCALE_RANGE,
    geneExpressionScoreMode,
    selectedGenes,
  } = geneExpression
  const {
    hiddenTranscriptGenes,
    transcriptCapabilityState,
    transcriptDensityColorScale,
    transcriptGeneColor,
    transcriptGeneGroup,
    transcriptGeneOnly,
    transcriptLayerState,
    transcriptMinQv,
    transcriptPointColorMode,
  } = transcripts
  const {
    autoContrastChannelIds = NO_CHANNEL_IDS,
    morphologyChannelOpacities = EMPTY_MORPHOLOGY_CHANNEL_OPACITIES,
    morphologyChannelSettings,
    morphologyChannels,
    morphologyImage,
    provisionalContrast = false,
  } = morphology
  // Without the option the canvas channels do not change as auto-contrast
  // starts and ends.
  const provisionalChannelIds = provisionalContrast
    ? autoContrastChannelIds
    : NO_CHANNEL_IDS
  const {
    boundaryElements,
    boundaryLineColor,
    nucleusBoundaryElements = EMPTY_SPATIAL_ELEMENTS,
  } = boundaries
  const annotationStyleColors = useMemo(
    () =>
      annotationState.status === 'ready'
        ? annotationState.annotations.map((annotation, annotationIndex) => ({
            id: annotation.id,
            label: annotation.label,
            cellIds: annotation.cellIds,
            color:
              annotationColors[annotation.id] ?? annotationPaletteColor(annotationIndex),
          }))
        : [],
    [annotationColors, annotationState],
  )
  const activeAnnotationStyleColors =
    observationColorMode === 'annotations'
      ? annotationStyleColors
      : EMPTY_ANNOTATION_STYLE_COLORS
  const activeCellMetadataTrack =
    observationColorMode === 'metadata' ? cellMetadataTrack : null
  // Until the Distinct colours are found, the cells keep theirs.
  const activeDistinctColorIndices =
    observationColorMode === 'distinct' &&
    distinctColorIndices?.length === overviewCells.length
      ? distinctColorIndices
      : null
  // Distinct colours are on the cells, and fill their outlines as classes do.
  const viewerObservationColorMode: ObservationColorMode =
    observationColorMode === 'annotations' &&
    (activeAnnotationStyleColors.length > 0 ||
      (annotationSetShown && annotationState.status === 'ready'))
      ? 'annotations'
      : observationColorMode === 'metadata' && activeCellMetadataTrack !== null
        ? 'metadata'
        : activeDistinctColorIndices !== null
          ? 'distinct'
          : 'transcript-count'
  const styledOverviewCells = useMemo(() => {
    if (observationColorMode === 'cell-area') {
      return styleOverviewCellsByObservation(overviewCells, 'cell-area')
    }

    return activeDistinctColorIndices === null
      ? overviewCells
      : styleOverviewCellsByDistinctColors(overviewCells, activeDistinctColorIndices)
  }, [activeDistinctColorIndices, observationColorMode, overviewCells])
  const overviewExtent = useMemo(
    () => spatialLayerDataToBbox(overviewCells, gridCells),
    [gridCells, overviewCells],
  )
  const geneExpressionScaleKey = useMemo(
    () =>
      geneExpressionScaleKeyFor(
        geneExpressionScaleDatasetUrl,
        geneExpressionScoreMode,
        selectedGenes,
      ),
    [geneExpressionScaleDatasetUrl, geneExpressionScoreMode, selectedGenes],
  )
  const geneScaleTopPercentile = geneScalePercentile(geneExpressionScaleRange)
  const currentGeneExpressionScoreSpread = useMemo(
    () =>
      geneExpressionBatch === null
        ? EMPTY_GENE_SCORE_SPREAD
        : geneExpressionScoreSpread(
            geneExpressionBatch.elements,
            geneExpressionBatch.genes,
            geneExpressionScoreMode,
            geneScaleTopPercentile,
            geneExpressionBatch.cellCount,
          ),
    [geneExpressionBatch, geneExpressionScoreMode, geneScaleTopPercentile],
  )
  const storedGeneExpressionScaleDomain = rememberedGeneExpressionScale(
    geneExpressionScaleDomain,
    geneExpressionBatch === null
      ? geneExpressionScaleKey
      : geneExpressionBatchScaleKey(geneExpressionScaleKey, geneExpressionBatch),
    geneScaleTopPercentile,
  )
  // Auto keeps the highest top seen for these genes, so the scale does not
  // shrink as the view moves.
  const geneExpressionAutoScaleMax = Math.max(
    storedGeneExpressionScaleDomain.top,
    currentGeneExpressionScoreSpread.top,
  )
  const geneExpressionHighestScore = Math.max(
    storedGeneExpressionScaleDomain.highest,
    currentGeneExpressionScoreSpread.highest,
  )
  const { min: geneExpressionScaleMin, max: geneExpressionScaleMax } = geneScaleBounds(
    geneExpressionScaleRange,
    geneExpressionAutoScaleMax,
  )
  const geneExpressionLayerData = useMemo(() => {
    if (geneExpressionBatch === null) {
      return { elements: [], durationMs: 0 }
    }

    const startedAt = readTimestamp()
    const elements = geneExpressionElementsToLayerData(
      geneExpressionBatch.elements,
      geneExpressionBatch.genes,
      geneExpressionColorScale,
      geneExpressionScoreMode,
      {
        scaleMin: geneExpressionScaleMin,
        scaleMax: geneExpressionScaleMax,
        ...(geneExpressionBatch.cellCount === undefined
          ? {}
          : { cellCount: geneExpressionBatch.cellCount }),
      },
    )

    return { elements, durationMs: Math.max(0, readTimestamp() - startedAt) }
  }, [
    geneExpressionBatch,
    geneExpressionColorScale,
    geneExpressionScaleMax,
    geneExpressionScaleMin,
    geneExpressionScoreMode,
  ])
  const geneExpressionElements = geneExpressionLayerData.elements
  const geneExpressionLayerDataDurationMs = geneExpressionLayerData.durationMs
  const styledGeneExpressionLayerData = useMemo(() => {
    const startedAt = readTimestamp()
    const elements = styleGeneExpressionElementsByScale(
      geneExpressionElements,
      geneExpressionColorScale,
      {
        scaleMin: geneExpressionScaleMin,
        scaleMax: geneExpressionScaleMax,
      },
    )

    return { elements, durationMs: Math.max(0, readTimestamp() - startedAt) }
  }, [
    geneExpressionElements,
    geneExpressionColorScale,
    geneExpressionScaleMax,
    geneExpressionScaleMin,
  ])
  const styledGeneExpressionElements = styledGeneExpressionLayerData.elements
  const geneExpressionRestyleDurationMs = styledGeneExpressionLayerData.durationMs
  const transcriptLayerPoints = useMemo(
    () =>
      transcriptPointsToLayerData(
        transcriptPointsForRendering(transcriptLayerState),
        transcriptPointColorMode,
        {
          ...(transcriptGeneColor === undefined
            ? {}
            : { featureColor: transcriptGeneColor }),
          ...(hiddenTranscriptGenes === undefined
            ? {}
            : { hiddenFeatures: hiddenTranscriptGenes }),
        },
      ),
    [
      hiddenTranscriptGenes,
      transcriptGeneColor,
      transcriptLayerState,
      transcriptPointColorMode,
    ],
  )
  const transcriptDensityScaleMax =
    transcriptAggregateScaleMaxForRendering(transcriptLayerState)
  const transcriptDensityScaleLabels = transcriptDensityScaleValueLabels(
    transcriptDensityScaleMax,
  )
  const transcriptLayerAggregateBins = useMemo(() => {
    return transcriptAggregateBinsToLayerData(
      transcriptAggregateBinsForRendering(transcriptLayerState),
      transcriptDensityColorScale,
      {
        ...(transcriptDensityScaleMax === undefined
          ? {}
          : { scaleMax: transcriptDensityScaleMax }),
        ...(transcriptGeneColor === undefined
          ? {}
          : { featureColor: transcriptGeneColor }),
        ...(hiddenTranscriptGenes === undefined
          ? {}
          : { hiddenFeatures: hiddenTranscriptGenes }),
        ...(transcriptGeneGroup === undefined
          ? {}
          : { featureGroup: transcriptGeneGroup }),
      },
    )
  }, [
    hiddenTranscriptGenes,
    transcriptDensityColorScale,
    transcriptDensityScaleMax,
    transcriptGeneColor,
    transcriptGeneGroup,
    transcriptLayerState,
  ])
  const visibleTranscriptEstimate = useMemo(
    () =>
      currentViewportBbox === null
        ? 0
        : estimateVisibleTranscripts(
            transcriptCapabilityState,
            overviewCells,
            currentViewportBbox,
            { minQv: transcriptMinQv, geneOnly: transcriptGeneOnly },
          ),
    [
      currentViewportBbox,
      overviewCells,
      transcriptCapabilityState,
      transcriptGeneOnly,
      transcriptMinQv,
    ],
  )
  const morphologyCanvasChannels = useMemo<readonly MorphologyCanvasChannel[]>(
    () =>
      morphologyChannels.map((channel) => {
        const setting = morphologyChannelSettings.find(
          (candidate) => candidate.id === channel.info.id,
        )
        const contrast = normalizeChannelContrast({
          min: setting?.contrastMin ?? channel.info.contrast.min,
          max: setting?.contrastMax ?? channel.info.contrast.max,
        })

        const provisionalWindow = drawsProvisionalWindow(
          channel,
          setting,
          provisionalChannelIds.includes(channel.info.id),
        )

        return {
          id: channel.info.id,
          loader: channel.loader,
          enabled: setting?.enabled ?? false,
          color: setting?.color ?? channel.info.color,
          contrast,
          ...(provisionalWindow ? { provisionalWindow } : {}),
          opacity: morphologyChannelOpacities.get(channel.info.id) ?? 1,
          ...(channel.info.alphaFromIntensity === undefined
            ? {}
            : { alphaFromIntensity: channel.info.alphaFromIntensity }),
        }
      }),
    [
      morphologyChannelOpacities,
      morphologyChannelSettings,
      morphologyChannels,
      provisionalChannelIds,
    ],
  )
  const morphologyMicrometersPerPixel = morphologyImage?.loader.units?.micrometersPerPixel
  const boundaryLayerData = useMemo(
    () =>
      boundaryElementsToLayerData(
        boundaryElements,
        boundaryLineColor === undefined ? {} : { lineColor: boundaryLineColor },
      ),
    [boundaryElements, boundaryLineColor],
  )
  const nucleusBoundaryLayerData = useMemo(
    () =>
      boundaryElementsToLayerData(nucleusBoundaryElements, {
        fillColor: [63, 118, 190, 38],
        lineColor: [128, 188, 255, 170],
      }),
    [nucleusBoundaryElements],
  )

  return {
    activeAnnotationStyleColors,
    activeCellMetadataTrack,
    annotationStyleColors,
    boundaryLayerData,
    nucleusBoundaryLayerData,
    geneExpressionLayerDataDurationMs,
    geneExpressionRestyleDurationMs,
    geneExpressionAutoScaleMax,
    geneExpressionHighestScore,
    geneExpressionScaleKey,
    geneExpressionScaleMax,
    geneExpressionScaleMin,
    morphologyCanvasChannels,
    morphologyMicrometersPerPixel,
    overviewExtent,
    styledGeneExpressionElements,
    styledOverviewCells,
    transcriptDensityScaleLabels,
    transcriptDensityScaleMax,
    transcriptLayerAggregateBins,
    transcriptLayerPoints,
    viewerObservationColorMode,
    visibleTranscriptEstimate,
  }
}

function spatialLayerDataToBbox(
  cells: readonly OverviewCellDatum[],
  gridCells: GridCellColumns,
): BBox | null {
  const cellBbox = overviewCellsToBbox(cells)
  const gridCellBbox = gridCellColumnsBbox(gridCells)

  if (gridCellBbox === null || cellBbox === null) {
    return gridCellBbox ?? cellBbox
  }

  return {
    minX: micrometers(Math.min(cellBbox.minX, gridCellBbox.minX)),
    maxX: micrometers(Math.max(cellBbox.maxX, gridCellBbox.maxX)),
    minY: micrometers(Math.min(cellBbox.minY, gridCellBbox.minY)),
    maxY: micrometers(Math.max(cellBbox.maxY, gridCellBbox.maxY)),
  }
}
