import type { LayersList } from '@deck.gl/core'
import { OrthographicView, VERSION as deckVersion } from '@deck.gl/core'
import {
  CELL_BOUNDARY_FILL_LAYER_ID,
  createCellBoundaryLayerGeometry,
  createCellBoundaryLayers,
  createNucleusBoundaryLayers,
  createSegmentationPreviewLayers,
  EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY,
  EMPTY_CELL_BOUNDARY_LAYER_STYLE,
} from './cellBoundaryRenderer'
import {
  cellsWithoutVisibleBoundaryIds,
  createCellPointLayer,
  createGeneExpressionScatterLayer,
  geneExpressionRadiusMaxPixels,
  hasGeneExpressionStyle,
  overviewCellRadiusMaxPixels,
  UNCAPPED_RADIUS_PIXELS,
} from './cellPointRenderer'
import { cellPointLayerColors, type CellPointLayerColors } from './cellPointStyle'
import { createPythonHighlightLayers } from './pythonHighlightLayer'
import { GENE_EXPRESSION_OVERLAY_MIN_FILL_OPACITY } from './deckLayerColors'
import type {
  CellBoundaryDatum,
  OverviewCellDatum,
  OverviewLayerOptions,
} from './deckLayerTypes'
import { createGridCellLayer } from './gridCellRenderer'
import {
  createTranscriptDensityLayer,
  createTranscriptPointLayer,
} from './transcriptRenderer'
import { createGeometricAnnotationLayers } from './geometricAnnotationRenderer'
import {
  DEFAULT_CELL_BOUNDARY_OPACITY,
  DEFAULT_CELL_FILL_OPACITY,
  normalizeLayerOpacity,
} from './layerOpacity'

export type {
  BoundaryElementsToLayerDataOptions,
  CellBoundaryDatum,
  CellBoundaryLayerGeometry,
  CellBoundaryLayerStyle,
  GeneExpressionElementStyleIndex,
  GeneExpressionElementStyleOptions,
  GeneExpressionColorScale,
  GeneExpressionColorScaleOption,
  GeneExpressionLayerDataOptions,
  GeneExpressionScoreMode,
  GeneExpressionScoreModeOption,
  GeometricAnnotationDatum,
  GridCellDatum,
  OverviewCellDatum,
  OverviewLayerOptions,
  OverviewViewState,
  TranscriptAggregateDatum,
  TranscriptAggregateLayerDataOptions,
  TranscriptDensityColorScale,
  TranscriptDensityColorScaleOption,
  TranscriptPointColorMode,
  TranscriptPointColorModeOption,
  TranscriptPointDatum,
} from './deckLayerTypes'
export {
  NUCLEUS_BOUNDARY_LAYER_ID,
  NUCLEUS_BOUNDARY_PATH_LAYER_ID,
  SEGMENTATION_PREVIEW_LAYER_ID,
  SEGMENTATION_PREVIEW_PATH_LAYER_ID,
  boundaryElementsToLayerData,
  createCellBoundaryLayerGeometry,
  createCellBoundaryLayerStyle,
  styleCellBoundariesByCells,
  styleCellBoundariesByGeneExpression,
  styleCellBoundaryByGeneExpression,
} from './cellBoundaryRenderer'
export { overviewCellsToLayerData } from './cellPointRenderer'
export {
  DEFAULT_GENE_EXPRESSION_COLOR_SCALE,
  DEFAULT_GENE_EXPRESSION_SCORE_MODE,
  DEFAULT_TRANSCRIPT_DENSITY_COLOR_SCALE,
  DEFAULT_TRANSCRIPT_POINT_COLOR_MODE,
  GENE_EXPRESSION_COLOR_SCALE_OPTIONS,
  GENE_EXPRESSION_SCORE_MODE_OPTIONS,
  geneExpressionScaleGradient,
  isGeneExpressionColorScale,
  isGeneExpressionScoreMode,
  isTranscriptDensityColorScale,
  isTranscriptPointColorMode,
  TRANSCRIPT_DENSITY_COLOR_SCALE_OPTIONS,
  TRANSCRIPT_POINT_COLOR_MODE_OPTIONS,
  transcriptDensityScaleGradient,
} from './deckLayerColors'
export {
  createGeneExpressionElementStyleIndex,
  expressingElementsByScore,
  geneExpressionElementsToLayerData,
  geneExpressionScoreSpread,
  gridCellOverlapsBbox,
  nonFiniteScoreCount,
  styleCellsByGeneExpression,
  styleGeneExpressionElementsByScale,
  styleGridCellByGeneExpression,
  unscoredGridCell,
} from './geneExpressionRenderer'
export {
  transcriptAggregateBinsToLayerData,
  transcriptPointsToLayerData,
} from './transcriptRenderer'
export { geometricAnnotationsToLayerData } from './geometricAnnotationRenderer'

export const spatialOverviewView = new OrthographicView({
  id: 'spatial-overview',
  flipY: false,
})

export const bundledDeckVersion = deckVersion

// Layers are rebuilt on every view change, so derived arrays are cached by
// their inputs to keep layer data identical between frames.
const cellsWithoutBoundariesCache = new WeakMap<
  readonly OverviewCellDatum[],
  { readonly ids: ReadonlySet<string>; readonly cells: readonly OverviewCellDatum[] }
>()
const cellPointLayerColorsCache = new WeakMap<
  Uint8Array,
  {
    readonly fillOpacity: number
    readonly lineOpacity: number
    readonly colors: CellPointLayerColors
  }
>()

function cellsWithoutBoundaries(
  cells: readonly OverviewCellDatum[],
  boundaryCellIds: ReadonlySet<string>,
): readonly OverviewCellDatum[] {
  if (boundaryCellIds.size === 0) {
    return cells
  }

  const cached = cellsWithoutBoundariesCache.get(cells)

  if (cached?.ids === boundaryCellIds) {
    return cached.cells
  }

  const filtered = cellsWithoutVisibleBoundaryIds(cells, boundaryCellIds)
  cellsWithoutBoundariesCache.set(cells, { ids: boundaryCellIds, cells: filtered })
  return filtered
}

function cachedCellPointLayerColors(
  colors: Uint8Array,
  fillOpacity: number,
  lineOpacity: number,
): CellPointLayerColors {
  const cached = cellPointLayerColorsCache.get(colors)

  if (cached?.fillOpacity === fillOpacity && cached.lineOpacity === lineOpacity) {
    return cached.colors
  }

  // An expression batch's colours are written over their base's layer colours,
  // kept here too (O3).
  const layerColors = cellPointLayerColors(colors, fillOpacity, lineOpacity, (base) =>
    cachedCellPointLayerColors(base, fillOpacity, lineOpacity),
  )
  cellPointLayerColorsCache.set(colors, { fillOpacity, lineOpacity, colors: layerColors })
  return layerColors
}

export function createOverviewLayers(
  cells: readonly OverviewCellDatum[],
  boundaries: readonly CellBoundaryDatum[] = [],
  options: OverviewLayerOptions = {},
): LayersList {
  const cellFillOpacity = normalizeLayerOpacity(
    options.cellFillOpacity ?? DEFAULT_CELL_FILL_OPACITY,
  )
  const cellBoundaryOpacity = normalizeLayerOpacity(
    options.cellBoundaryOpacity ?? DEFAULT_CELL_BOUNDARY_OPACITY,
  )
  const cellBoundaryFillEnabled = options.cellBoundaryFillEnabled ?? false
  const geneExpressionOverlayElements = options.geneExpressionOverlayElements ?? []
  const boundaryFillLayerEnabled =
    cellBoundaryFillEnabled ||
    options.geneExpressionActive === true ||
    geneExpressionOverlayElements.length > 0
  // Outlines fill when their cells are coloured or gene expression colours
  // them, not for expression overlay points alone.
  const boundaryFillDrawn =
    cellBoundaryFillEnabled || options.geneExpressionActive === true
  const cellBoundaryGeometry =
    options.cellBoundaryGeometry ??
    (boundaries.length > 0
      ? createCellBoundaryLayerGeometry(boundaries)
      : EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY)
  const cellBoundaryStyle = options.cellBoundaryStyle ?? EMPTY_CELL_BOUNDARY_LAYER_STYLE
  const transcriptDensityBins = options.transcriptAggregateBins ?? []
  const geometricAnnotations = options.geometricAnnotations ?? []
  const gridCells = options.gridCells ?? null
  const gridCellOpacity =
    options.gridCellOpacity === undefined
      ? undefined
      : normalizeLayerOpacity(options.gridCellOpacity)
  const nucleusBoundaryGeometry =
    options.nucleusBoundaryGeometry ??
    ((options.nucleusBoundaries?.length ?? 0) > 0
      ? createCellBoundaryLayerGeometry(options.nucleusBoundaries ?? [])
      : EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY)
  const transcriptPoints = options.transcriptPoints ?? []
  const visibleGeneExpressionOverlayCells = cellsWithoutBoundaries(
    geneExpressionOverlayElements,
    cellBoundaryGeometry.boundaryCellIds,
  )
  const cellPointPacking = options.cellPointPacking
  // Packed points hide outlined cells on the GPU instead.
  const pointCells =
    cellPointPacking === undefined
      ? cellsWithoutBoundaries(cells, cellBoundaryGeometry.boundaryCellIds)
      : cells
  const geneExpressionActive =
    options.geneExpressionActive ??
    (visibleGeneExpressionOverlayCells.length > 0 ||
      pointCells.some(hasGeneExpressionStyle))
  const pointSizeFullViewScale = options.pointSizeFullViewScale ?? 1
  const cellPointScale = options.cellPointScale ?? 1
  const effectiveBoundaryFillEnabled = boundaryFillLayerEnabled || geneExpressionActive
  const cellPointFillOpacity = geneExpressionActive
    ? Math.max(cellFillOpacity, GENE_EXPRESSION_OVERLAY_MIN_FILL_OPACITY)
    : cellFillOpacity
  const cellPointFilled = effectiveBoundaryFillEnabled || cellBoundaryOpacity <= 0
  const cellsVisible = options.cellsVisible ?? true
  const layers: LayersList = []
  const gridCellLayer = createGridCellLayer(cellsVisible ? gridCells : null, {
    fillOpacity: gridCellOpacity ?? cellFillOpacity,
    lineOpacity: gridCellOpacity ?? cellBoundaryOpacity,
    geneExpressionActive,
  })

  // Hidden cells leave out their layers, so they cannot be hovered or picked
  // (15.2-C).
  if (cellsVisible) {
    const boundaryLayers = createCellBoundaryLayers({
      geometry: cellBoundaryGeometry,
      style: cellBoundaryStyle,
      fillEnabled: boundaryFillDrawn,
      cellFillOpacity,
      cellBoundaryOpacity,
      pickable: options.cellBoundaryPickable === true,
      drawn: options.cellBoundaryOutlinesDrawn !== false,
      casing: true,
    })
    // Visium HD's bins go over the cells' fills and under their outlines,
    // nuclei and hit areas, so a cell is hovered and clicked where it is
    // drawn and a bin elsewhere (plan 17).
    layers.push(...boundaryLayers.filter(isCellBoundaryFillLayer))
    if (gridCellLayer !== null) {
      layers.push(gridCellLayer)
    }
    layers.push(...boundaryLayers.filter((layer) => !isCellBoundaryFillLayer(layer)))
    layers.push(
      ...createNucleusBoundaryLayers(
        nucleusBoundaryGeometry,
        options.nucleusBoundaryOpacity,
      ),
    )
    layers.push(
      createCellPointLayer(pointCells, {
        cellFillOpacity: cellPointFillOpacity,
        cellBoundaryOpacity,
        filled: cellPointFilled,
        pickable: options.cellPointPickable ?? true,
        radiusScale: cellPointScale,
        radiusMaxPixels:
          options.trueSizePoints === true
            ? UNCAPPED_RADIUS_PIXELS
            : overviewCellRadiusMaxPixels(
                options.pointSizeZoomDelta,
                pointSizeFullViewScale,
                options.pointSizeCellCount,
              ),
        ...(cellPointPacking === undefined
          ? {}
          : {
              packed: {
                geometry: cellPointPacking.geometry,
                colors: cachedCellPointLayerColors(
                  cellPointPacking.colors,
                  cellPointFillOpacity,
                  cellBoundaryOpacity,
                ),
                filterValues: cellPointPacking.filterValues,
                sampleFraction: cellPointPacking.sampleFraction,
              },
            }),
      }),
    )
  }

  const geneExpressionLayer = createGeneExpressionScatterLayer(
    cellsVisible ? visibleGeneExpressionOverlayCells : [],
    {
      cellFillOpacity: Math.max(
        cellFillOpacity,
        GENE_EXPRESSION_OVERLAY_MIN_FILL_OPACITY,
      ),
      cellBoundaryOpacity,
      filled: true,
      radiusScale: cellPointScale,
      radiusMaxPixels:
        options.trueSizePoints === true
          ? UNCAPPED_RADIUS_PIXELS
          : geneExpressionRadiusMaxPixels(
              options.pointSizeZoomDelta,
              pointSizeFullViewScale,
              options.pointSizeCellCount,
            ),
    },
  )

  if (geneExpressionLayer !== null) {
    layers.push(geneExpressionLayer)
  }

  if (cellsVisible && options.pythonHighlights !== undefined) {
    layers.push(...createPythonHighlightLayers(options.pythonHighlights, cellPointScale))
  }

  const transcriptDensityLayer = createTranscriptDensityLayer(
    transcriptDensityBins,
    options.transcriptOpacity,
  )

  if (transcriptDensityLayer !== null) {
    layers.push(transcriptDensityLayer)
  }

  // A segmentation preview's outlines, over an imported segmentation's
  // (plan 45, D12); shown and hidden by the preview itself.
  if (options.segmentationPreviewGeometry !== undefined) {
    layers.push(
      ...createSegmentationPreviewLayers(
        options.segmentationPreviewGeometry,
        options.segmentationPreviewOpacity,
      ),
    )
  }

  layers.push(...createGeometricAnnotationLayers(geometricAnnotations))

  const transcriptPointLayer = createTranscriptPointLayer(transcriptPoints, {
    ...(options.transcriptOpacity === undefined
      ? {}
      : { opacity: options.transcriptOpacity }),
    ...(options.transcriptPointSize === undefined
      ? {}
      : { pointSize: options.transcriptPointSize }),
  })

  if (transcriptPointLayer !== null) {
    layers.push(transcriptPointLayer)
  }

  return layers
}

function isCellBoundaryFillLayer(layer: LayersList[number]): boolean {
  return (
    typeof layer === 'object' &&
    layer !== null &&
    'id' in layer &&
    layer.id === CELL_BOUNDARY_FILL_LAYER_ID
  )
}
