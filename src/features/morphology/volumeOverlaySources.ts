import type {
  AnnotationColorStyle,
  CellMetadataColorStyle,
  ObservationColorMode,
} from '../../rendering/cellStyling'
import type {
  OverviewCellDatum,
  TranscriptPointDatum,
} from '../../rendering/deckLayerTypes'
import type { PythonOverlay } from '../../rendering/pythonOverlay'
import type { VolumeTranscriptStatus } from '../../rendering/volumeOverlay'
import type { ViewerTranscriptHoverDetail } from '../../components/viewerCoreTypes'
import type {
  TranscriptLayerState,
  TranscriptLoadErrorSummary,
} from '../transcripts/transcriptLayerModel'

// What the main view already holds, which the 3D view draws its cells and
// transcripts from: the same cells with the same colouring, and the
// transcripts the 2D view has read for its region. App gathers it from the
// state it gives ViewerCore, so the two views cannot disagree, and the 3D
// view reads nothing of its own.
export interface VolumeOverlaySources {
  // The cells' checkbox in the Layers tab.
  readonly cellsVisible: boolean
  readonly cells: readonly OverviewCellDatum[]
  // How the main view colours them.
  readonly observationColorMode: ObservationColorMode
  readonly annotationStyleColors: readonly AnnotationColorStyle[]
  readonly cellMetadataTrack: CellMetadataColorStyle | null
  readonly expressionElements: readonly OverviewCellDatum[]
  readonly geneExpressionActive: boolean
  readonly pythonOverlay: PythonOverlay
  // Cells › Appearance: Fill opacity and Cell point size.
  readonly cellFillOpacity: number
  readonly cellPointScale: number
  readonly trueSizePoints: boolean
  // The most cells the main view draws; null draws every cell, undefined is
  // the default limit.
  readonly cellRenderLimit: number | null | undefined
  // "Xenium", "SpatialData", ... as the cell tooltip names the source.
  readonly sourceLabel: string

  // The Transcripts section's switch.
  readonly transcriptsVisible: boolean
  // The exact points of the 2D view's region, coloured by gene or quality,
  // without the hidden genes; read with the Min QV and the exact point limit.
  readonly transcriptPoints: readonly TranscriptPointDatum[]
  readonly transcriptLayerState: TranscriptLayerState<TranscriptLoadErrorSummary>
  readonly transcriptMinQv: number
  readonly transcriptOpacity: number
  readonly transcriptPointSize: number

  // Settings › Hover tooltips, and the dataset's length unit.
  readonly hoverTooltips: boolean
  readonly unitLabel: string
  readonly onCellClick: (cell: OverviewCellDatum) => void
  readonly onTranscriptHover: (detail: ViewerTranscriptHoverDetail | null) => void
  readonly onTranscriptClick: (detail: ViewerTranscriptHoverDetail) => void
}

// Where the 2D view's transcript layer stands, which the 3D view's note says;
// null when it has nothing to say yet.
export function volumeTranscriptStatus(
  layer: TranscriptLayerState<TranscriptLoadErrorSummary>,
): VolumeTranscriptStatus | null {
  switch (layer.status) {
    case 'idle':
      return null
    case 'loading':
      return { kind: 'loading' }
    case 'ready':
      return { kind: 'points', hitLimit: layer.hitPointLimit }
    case 'aggregate':
      return { kind: 'density' }
    case 'waiting':
    case 'unavailable':
      return { kind: 'message', message: layer.message }
    case 'error':
      return { kind: 'message', message: layer.error.message }
  }
}
