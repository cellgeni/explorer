import { useMemo } from 'react'
import { lazyIdLookup } from '../data/lazyIdLookup'
import {
  createCellPointStyler,
  expressionCellPointColors,
  packCellPointColors,
} from '../rendering/cellPointStyle'
import {
  createObservationColorizer,
  type AnnotationColorStyle,
  type CellMetadataColorStyle,
  type ObservationColorMode,
} from '../rendering/cellStyling'
import { createGeneExpressionElementStyleIndex } from '../rendering/deckLayers'
import type { OverviewCellDatum } from '../rendering/deckLayerTypes'
import {
  composePythonOverlay,
  overlayCellPointColors,
  type PythonOverlay,
} from '../rendering/pythonOverlay'

const EMPTY_GENE_EXPRESSION_STYLE_INDEX = createGeneExpressionElementStyleIndex([])

export interface CellPointColorOptions {
  readonly cells: readonly OverviewCellDatum[]
  readonly observationColorMode: ObservationColorMode
  readonly annotationStyleColors: readonly AnnotationColorStyle[]
  readonly cellMetadataTrack: CellMetadataColorStyle | null
  readonly expressionElements: readonly OverviewCellDatum[]
  readonly geneExpressionActive: boolean
  readonly pythonOverlay: PythonOverlay
}

// How a view colours its cells: by class, metadata or gene expression, with
// the Python console's layers over them. The main view and the 3D view's
// cells both read it, so a cell has the same colour in both.
export function useCellPointColors({
  cells,
  observationColorMode,
  annotationStyleColors,
  cellMetadataTrack,
  expressionElements,
  geneExpressionActive,
  pythonOverlay,
}: CellPointColorOptions) {
  const observationColorizer = useMemo(
    () =>
      observationColorMode === 'transcript-count'
        ? null
        : createObservationColorizer(cells, observationColorMode, {
            annotations: annotationStyleColors,
            metadataTrack: cellMetadataTrack,
          }),
    [annotationStyleColors, cellMetadataTrack, cells, observationColorMode],
  )
  const geneExpressionPointStyleIndex = useMemo(
    () => createGeneExpressionElementStyleIndex(expressionElements),
    [expressionElements],
  )
  const cellPointStyler = useMemo(
    () =>
      createCellPointStyler({
        observationColor: observationColorizer,
        expressionIndex: geneExpressionPointStyleIndex,
        styleUnmatchedCells: geneExpressionActive,
      }),
    [geneExpressionActive, geneExpressionPointStyleIndex, observationColorizer],
  )
  // The colours without expression, which an expression batch writes its
  // cells over (O3).
  const observationCellPointColors = useMemo(
    () =>
      packCellPointColors(
        cells,
        createCellPointStyler({
          observationColor: observationColorizer,
          expressionIndex: EMPTY_GENE_EXPRESSION_STYLE_INDEX,
          styleUnmatchedCells: false,
        }),
      ),
    [cells, observationColorizer],
  )
  // Built on first use (a hover, a click, outlines or expression), not on
  // load (O5).
  const cellIndexById = useMemo(
    () =>
      lazyIdLookup(
        cells,
        (cell) => cell.id,
        (_, index) => index,
      ),
    [cells],
  )
  const modeCellPointColors = useMemo(
    () =>
      expressionCellPointColors({
        cells,
        styler: cellPointStyler,
        expressionIndex: geneExpressionPointStyleIndex,
        styleUnmatchedCells: geneExpressionActive,
        observationColors: observationCellPointColors,
        cellIndexById,
      }),
    [
      cellIndexById,
      cellPointStyler,
      cells,
      geneExpressionActive,
      geneExpressionPointStyleIndex,
      observationCellPointColors,
    ],
  )
  // The Python console's layers over the colour mode (plan 29-D7).
  const pythonLayers = useMemo(
    () => composePythonOverlay(pythonOverlay, cells.length),
    [cells.length, pythonOverlay],
  )
  const cellPointColors = useMemo(
    () => overlayCellPointColors(modeCellPointColors, pythonLayers),
    [modeCellPointColors, pythonLayers],
  )

  return {
    cellIndexById,
    cellPointColors,
    cellPointStyler,
    geneExpressionPointStyleIndex,
    pythonLayers,
  }
}
