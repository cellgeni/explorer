import type { PickingInfo } from '@deck.gl/core'
import type { OverviewCellDatum, TranscriptPointDatum } from '../rendering/deckLayerTypes'
import type { VolumeOverlayLayerInput } from '../rendering/volumeOverlayLayers'
import {
  VOLUME_CELLS_LAYER_ID,
  VOLUME_TRANSCRIPTS_LAYER_ID,
} from '../rendering/volumeOverlayLayers'
import type { ViewerTranscriptHoverDetail } from './viewerCoreTypes'

// What the 3D view draws with the volume, and how a cell or transcript in it
// is hovered and clicked: as in the 2D view, whose tooltips they use and
// whose card a click opens.
export interface VolumeOverlay {
  readonly layers: VolumeOverlayLayerInput
  // What the view says about the points drawn, one line each.
  readonly notes: readonly string[]
  readonly interaction: VolumeOverlayInteraction
}

export interface VolumeOverlayInteraction {
  // Settings › Hover tooltips. A transcript hover still reaches the
  // Transcripts section without them, as in the 2D view.
  readonly hoverTooltips: boolean
  // "Xenium", "SpatialData", ... as the 2D view's cell tooltip names it.
  readonly sourceLabel: string
  readonly unitLabel: string
  // A cell by its index in the cells the overlay was made from.
  readonly cellAt: (index: number) => OverviewCellDatum | undefined
  // The cell as its hover shows it: with its colour and expression.
  readonly styledCell: (cell: OverviewCellDatum) => OverviewCellDatum
  readonly annotationLabels: (cellId: string) => readonly string[] | undefined
  readonly onCellClick: ((cell: OverviewCellDatum) => void) | undefined
  readonly onTranscriptHover:
    ((detail: ViewerTranscriptHoverDetail | null) => void) | undefined
  readonly onTranscriptClick: ((detail: ViewerTranscriptHoverDetail) => void) | undefined
}

export type VolumePick =
  | { readonly kind: 'cell'; readonly cell: OverviewCellDatum }
  | { readonly kind: 'transcript'; readonly transcript: TranscriptPointDatum }

// The cell or transcript under the pointer, from a deck.gl pick.
export function volumePick(info: PickingInfo, overlay: VolumeOverlay): VolumePick | null {
  const layerId = info.layer?.id

  if (info.index < 0) {
    return null
  }

  if (layerId === VOLUME_CELLS_LAYER_ID) {
    const index = overlay.layers.cells?.cellIndex[info.index]
    const cell = index === undefined ? undefined : overlay.interaction.cellAt(index)

    return cell === undefined ? null : { kind: 'cell', cell }
  }

  if (layerId === VOLUME_TRANSCRIPTS_LAYER_ID) {
    const transcript = overlay.layers.transcripts?.points[info.index]

    return transcript === undefined ? null : { kind: 'transcript', transcript }
  }

  return null
}
