import {
  stackTranscriptBudgets,
  stackTranscriptShare,
  type StackTranscriptShare,
} from './stackTranscriptsModel'
import type { StackTranscriptState } from './useStackTranscripts'

// A panel's transcripts: the selected genes' exact points in its view, read
// as the 3D stack reads a section's (useStackTranscripts), for Xenium and
// Atera. The panels drawing them share the exact point limit, as the stack's
// sections do.

// What each of `count` panels drawing transcripts may read.
export function panelTranscriptShare(
  count: number,
  exactPointLimit?: number,
): StackTranscriptShare {
  return stackTranscriptShare(count, stackTranscriptBudgets(exactPointLimit))
}

// Why a panel asked for transcripts draws none, or not all: no genes, none
// to read, too many in view, a read that stopped at its share, or a failure.
export function panelTranscriptNote(
  state: StackTranscriptState,
  genes: readonly string[],
  share: StackTranscriptShare,
): string | null {
  if (genes.length === 0) return 'Select genes to show their transcripts'

  switch (state.status) {
    case 'unavailable':
      return `No transcripts: ${(state.reason ?? 'none to read').replace(/\.$/, '')}`
    case 'zoom':
      return state.transcriptsInView === null
        ? `Zoom in for transcripts: more than ${share.cells.toLocaleString()} cells in view`
        : `Zoom in for transcripts: more than ${share.scanned.toLocaleString()} in view`
    case 'error':
      return 'The transcripts could not be read'
    case 'ready':
      return state.transcripts?.capped === true
        ? `Transcripts stop at ${share.points.toLocaleString()} points; zoom in for the rest`
        : null
    default:
      return null
  }
}
