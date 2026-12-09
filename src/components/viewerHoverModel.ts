import type { TranscriptAggregateDatum } from '../rendering/deckLayers'
import type {
  ViewerCellBoundaryHoverDetail,
  ViewerGridCellHoverDetail,
  ViewerOverviewCellHoverDetail,
  ViewerTranscriptHoverDetail,
} from './viewerCoreTypes'

export interface ViewerHoverCards {
  readonly transcript: ViewerTranscriptHoverDetail | null
  readonly cell: ViewerOverviewCellHoverDetail | null
  readonly gridCell: ViewerGridCellHoverDetail | null
  readonly boundary: ViewerCellBoundaryHoverDetail | null
}

// The items the canvas's hover cards describe, as one key: Escape hides the
// cards until the pointer reaches another item, or leaves and comes back
// (a11y-ui review ISS-081). Null when no card is shown.
export function hoverCardsKey(cards: ViewerHoverCards): string | null {
  const parts: string[] = []
  const transcriptId = cards.transcript?.transcript?.id ?? cards.transcript?.aggregate?.id
  if (transcriptId !== undefined) parts.push(`transcript:${transcriptId}`)
  if (cards.cell !== null) parts.push(`cell:${cards.cell.cell.id}`)
  if (cards.gridCell !== null) {
    parts.push(`bin:${cards.gridCell.cell.gridId}:${cards.gridCell.cell.id}`)
  }
  if (cards.boundary !== null) {
    const kind = cards.boundary.nucleus === undefined ? 'boundary' : 'nucleus'
    parts.push(`${kind}:${cards.boundary.boundary.id}`)
  }

  return parts.length === 0 ? null : parts.join('|')
}

// What a density square counts: "SNAP25 transcripts" for one selected gene,
// "Selected-gene transcripts" for several, otherwise all transcripts.
export function transcriptAggregateTitle(aggregate: TranscriptAggregateDatum): string {
  if (aggregate.featureName !== undefined) {
    return aggregate.featureName
  }

  if (aggregate.selectedGeneCount === undefined) {
    return aggregate.source === 'cell-summary'
      ? 'Transcripts in cells'
      : 'All transcripts'
  }

  const features = aggregate.topFeatures ?? []

  return features.length === 1 && features[0] !== undefined
    ? `${features[0].featureName} transcripts`
    : 'Selected-gene transcripts'
}

// The square's count, labelled: a coarse Xenium grid level counts a sample of
// the transcripts, so its count is marked as sampled, with the share of the
// slide's transcripts the level keeps. The card names the level.
export function transcriptAggregateCountRows(
  aggregate: TranscriptAggregateDatum,
): readonly { readonly label: string; readonly value: string }[] {
  const count = aggregate.count.toLocaleString()

  if (aggregate.sampledShare === undefined) {
    return [{ label: 'Count', value: count }]
  }

  return [
    { label: 'Sampled count', value: count },
    { label: 'Sample', value: `${formatShare(aggregate.sampledShare)} of transcripts` },
  ]
}

function formatShare(share: number): string {
  const percent = share * 100

  return percent >= 10
    ? `${Math.round(percent).toLocaleString()}%`
    : `${Number(percent.toPrecision(2)).toLocaleString()}%`
}
