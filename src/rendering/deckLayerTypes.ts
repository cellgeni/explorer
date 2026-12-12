import type { PythonHighlightRings } from './pythonHighlightLayer'
import type { OutlineGroups } from './outlineDetail'
import type { CellPointGeometry } from './cellPointStyle'
import type { GridCellPacking } from './gridCellRenderer'
import type { BinaryAttribute, Color, Position } from '@deck.gl/core'
import type { BBox } from '../data/coords'
import type { CellMetadata } from '../data/cellMetadata'
import type {
  TranscriptAggregateFeatureSummary,
  TranscriptCellAssignment,
} from '../data/transcriptOverlay'

export interface OverviewCellDatum {
  readonly id: string
  readonly position: Position
  // The cell's depth when cells are placed in 3D (CellOverviewPoint.z). The
  // 2D view draws every cell at z 0.
  readonly z?: number
  readonly radiusPixels: number
  readonly radiusMicrometers?: number
  readonly fillColor: Color
  readonly cellCount?: number
  readonly transcriptCount?: number
  readonly cellArea?: number
  readonly binSizeMicrometers?: number
  readonly nucleusCount?: number
  readonly segmentationMethod?: string
  readonly metadata?: CellMetadata
  readonly readMetadata?: () => CellMetadata
  readonly expressionCount?: number
  readonly expressionGenes?: readonly string[]
}

export interface OverviewViewState {
  readonly target: [number, number, number]
  readonly zoom: number
  readonly minZoom: number
  readonly maxZoom: number
}

export interface CellBoundaryDatum {
  readonly id: string
  // The cell a nucleus outline belongs to (segmentation metadata cellId).
  readonly cellId?: string
  readonly annotationLabel?: string
  // The outline's ring; for one with holes or several parts, the first
  // part's outer ring (the largest part's).
  readonly polygon: readonly Position[]
  // Only for an outline with holes or several parts: every part as its
  // rings, the outer ring first and then its holes, the largest part first.
  readonly parts?: readonly (readonly (readonly Position[])[])[]
  readonly fillColor: Color
  readonly lineColor: Color
  readonly expressionCount?: number
  readonly expressionGenes?: readonly string[]
}

export interface GridCellDatum {
  readonly id: string
  readonly gridId: string
  readonly row: number
  readonly col: number
  readonly binSizeMicrometers?: number
  readonly inTissue?: boolean
  readonly fullresRow?: number
  readonly fullresCol?: number
  readonly bbox?: BBox
  readonly renderLodSourceBinSizeMicrometers?: number
  readonly polygon: readonly Position[]
  readonly fillColor: Color
  readonly lineColor: Color
  readonly expressionCount?: number
  readonly expressionGenes?: readonly string[]
}

export interface BoundaryElementsToLayerDataOptions {
  readonly fillColor?: Color
  readonly lineColor?: Color
}

export interface CellBoundaryPathGeometryData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly attributes: {
    readonly getPath: BinaryAttribute
  }
}

export interface CellBoundaryFillGeometryData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly attributes: {
    readonly getPolygon: BinaryAttribute
  }
}

// The outlines packed once: the paths, the fills and the hit areas draw the
// same rings, whatever colours them.
//
// The paths are one per ring and the fills one per outline, which are the same
// unless an outline has holes or several parts: its rings are then drawn as
// paths of their own and filled as one polygon.
export interface CellBoundaryLayerGeometry {
  readonly pathLayerData: CellBoundaryPathGeometryData
  readonly fillLayerData: CellBoundaryFillGeometryData
  // The outlines drawn: those with a ring of three or more vertices.
  readonly boundaries: readonly CellBoundaryDatum[]
  readonly boundaryCellIds: ReadonlySet<string>
  // Which rings make up each outline; left out when each is one ring.
  readonly groups?: OutlineGroups
}

export interface CellBoundaryLayerStyle {
  readonly fillColorByCellId: ReadonlyMap<string, Color>
  readonly lineColorByCellId: ReadonlyMap<string, Color>
}

export interface CellBoundaryPathLayerData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly geometryKey: CellBoundaryPathGeometryData
  readonly attributes: Record<string, BinaryAttribute>
}

export interface CellBoundaryFillLayerData {
  readonly length: number
  readonly startIndices: Uint32Array
  readonly geometryKey: CellBoundaryFillGeometryData
  readonly attributes: Record<string, BinaryAttribute>
}

export interface TranscriptPointDatum {
  readonly id: string
  readonly transcriptId?: string
  readonly position: Position
  readonly featureName: string
  readonly fovName: string | null
  readonly cellId: string | null
  readonly cellAssignment?: TranscriptCellAssignment
  readonly qv: number
  readonly zLocation?: number
  readonly overlapsNucleus?: boolean
  readonly isGene?: boolean
  readonly nucleusDistance?: number
  readonly fillColor: Color
}

export interface TranscriptAggregateDatum {
  readonly id: string
  readonly position: Position
  readonly source?: 'cell-summary' | 'native-zarr'
  // `gene` is one gene's transcripts in a square, drawn as a circle.
  readonly glyphType?: 'density' | 'gene'
  readonly level: number
  readonly binX: number
  readonly binY: number
  readonly count: number
  // As TranscriptAggregateBin's.
  readonly sampledShare?: number
  readonly radiusMicrometers: number
  readonly binSizeMicrometers?: number
  readonly binTotalCount?: number
  readonly selectedGeneCount?: number
  readonly omittedFeatureCount?: number
  readonly omittedTranscriptCount?: number
  readonly topFeatures?: readonly TranscriptAggregateFeatureSummary[]
  readonly featureName?: string
  readonly fovName?: string
  readonly fillColor: Color
}

export interface GeometricAnnotationDatum {
  readonly id: string
  readonly annotationId: string
  readonly label: string
  readonly polygon: readonly (readonly Position[])[]
  readonly fillColor: Color
  readonly lineColor: Color
}

export interface OverviewLayerOptions {
  // False leaves out the cell, boundary, gene expression and grid layers, so
  // hidden cells cannot be hovered or picked (15.2-C). Defaults to true.
  readonly cellsVisible?: boolean
  // The Python console's highlights, ringed above the cells (plan 29-D10).
  readonly pythonHighlights?: readonly PythonHighlightRings[]
  readonly cellFillOpacity?: number
  readonly cellBoundaryOpacity?: number
  readonly cellBoundaryFillEnabled?: boolean
  // False leaves out the outlines' lines and fills but keeps them hoverable
  // and clickable, as when the cells' labels are drawn as a raster instead.
  // Defaults to true.
  readonly cellBoundaryOutlinesDrawn?: boolean
  readonly cellPointPickable?: boolean
  readonly cellBoundaryPickable?: boolean
  readonly pointSizeZoomDelta?: number
  readonly pointSizeFullViewScale?: number
  // How many cell points the full view draws: a crowded dataset draws them
  // smaller (overviewCellRadiusMaxPixels).
  readonly pointSizeCellCount?: number
  // No screen-pixel cap on point radii, so points with a physical size keep
  // it at every zoom.
  readonly trueSizePoints?: boolean
  // Multiplier on cell point radii and their screen-pixel limits.
  readonly cellPointScale?: number
  readonly nucleusBoundaries?: readonly CellBoundaryDatum[]
  // The nuclei's rings as drawn (simplified when zoomed out); built from
  // nucleusBoundaries when left out.
  readonly nucleusBoundaryGeometry?: CellBoundaryLayerGeometry
  readonly nucleusBoundaryOpacity?: number
  // A segmentation preview's outlines (plan 45, D12), each in its own colour.
  readonly segmentationPreviewGeometry?: CellBoundaryLayerGeometry
  readonly segmentationPreviewOpacity?: number
  // The bins drawn, packed (gridCellRenderer.ts).
  readonly gridCells?: GridCellPacking | null
  readonly gridCellOpacity?: number
  // The outlines' rings as drawn (simplified when zoomed out); built from
  // the boundaries when left out.
  readonly cellBoundaryGeometry?: CellBoundaryLayerGeometry
  readonly cellBoundaryStyle?: CellBoundaryLayerStyle
  readonly geneExpressionActive?: boolean
  readonly geneExpressionOverlayElements?: readonly OverviewCellDatum[]
  readonly transcriptAggregateBins?: readonly TranscriptAggregateDatum[]
  readonly transcriptPoints?: readonly TranscriptPointDatum[]
  readonly geometricAnnotations?: readonly GeometricAnnotationDatum[]
  readonly transcriptOpacity?: number
  readonly transcriptPointSize?: number
  // Packed colours and GPU sampling for the cell point layer. When set, the
  // cells are drawn in full and filtered on the GPU.
  readonly cellPointPacking?: CellPointPacking
}

export interface CellPointPacking {
  readonly geometry: CellPointGeometry
  // RGBA per cell before layer opacity.
  readonly colors: Uint8Array
  // Rank and outlined flag per cell (see cellPointFilterValues).
  readonly filterValues: Float32Array
  // Cells ranked at or below this fraction are drawn.
  readonly sampleFraction: number
}

export type GeneExpressionColorScale =
  'gold' | 'magma' | 'viridis' | 'plasma' | 'cividis' | 'teal' | 'rose'
export type GeneExpressionScoreMode = 'sum' | 'mean' | 'z-score'
export type TranscriptDensityRampScale =
  'thermal' | 'magma' | 'viridis' | 'cividis' | 'teal'
// `gene` draws a marker per selected gene in each square, in the gene's
// colour; squares counting all transcripts keep the default ramp.
export type TranscriptDensityColorScale = TranscriptDensityRampScale | 'gene'
// `gene-set` colours each gene by the saved gene set listing it, like 10x
// Explorer's gene groups.
export type TranscriptPointColorMode = 'feature' | 'gene-set' | 'quality'

export interface GeneExpressionColorScaleOption {
  readonly id: GeneExpressionColorScale
  readonly label: string
}

export interface TranscriptDensityColorScaleOption {
  readonly id: TranscriptDensityColorScale
  readonly label: string
}

export interface TranscriptPointColorModeOption {
  readonly id: TranscriptPointColorMode
  readonly label: string
}

export interface GeneExpressionScoreModeOption {
  readonly id: GeneExpressionScoreMode
  readonly label: string
}

export interface GeneExpressionLayerDataOptions {
  // The scores at the bottom (default 0) and top (default the highest) of
  // the scale.
  readonly scaleMin?: number
  readonly scaleMax?: number
  // The cells the batch was read for (GeneExpressionBatch.cellCount), which
  // z-scores compare against.
  readonly cellCount?: number
}

export interface GeneExpressionElementStyleOptions {
  readonly binMicrometers?: number
  readonly styleUnmatchedCells?: boolean
}

export interface GeneExpressionElementStyleIndex {
  readonly expressionByElementId: ReadonlyMap<string, OverviewCellDatum>
  readonly expressionByBinKey?: ReadonlyMap<string, OverviewCellDatum>
  readonly binMicrometers?: number
}

export interface TranscriptAggregateLayerDataOptions {
  readonly scaleMax?: number
  // Gene markers only: the gene's colour, as for points (15.4-C), and the
  // genes not drawn.
  readonly featureColor?: (featureName: string) => Color
  readonly hiddenFeatures?: ReadonlySet<string>
  // Gene markers only: merges the genes of one group (a gene set) in a
  // square into one marker, named by the group's label.
  readonly featureGroup?: (featureName: string) => {
    readonly id: string
    readonly label: string
  }
}

export type ColorStop = readonly [number, number, number, number]

export interface GeneExpressionBinStyle {
  count: number
  maxAlpha: number
  sumRed: number
  sumGreen: number
  sumBlue: number
  sumExpressionCount: number
  hasExpressionCount: boolean
  expressionGenes: readonly string[] | undefined
}
