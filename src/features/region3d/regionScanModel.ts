import type { TranscriptScanPhase, TranscriptScanState } from '../../data/transcriptScan'
import { formatBytes } from '../store-structure/storeStructureModel'

// What the 3D view says of a scan of every gene in the selection (Atera's
// Read All Genes): its cost before it starts, how far it is, and why it
// stopped.

const PHASE_NAMES: Readonly<Record<TranscriptScanPhase, string>> = {
  positions: 'positions',
  quality: 'quality scores',
  cells: 'cells',
  nuclei: 'nucleus overlaps',
}

// Begun: something was read, or is being read.
export function regionScanStarted(state: TranscriptScanState): boolean {
  return state.running || state.bytesDone > 0 || state.keptCount > 0
}

export function regionScanCost(state: TranscriptScanState): string {
  return `${formatBytes(state.bytesTotal)} from ${plural(state.tileCount, 'tile', 'tiles')}`
}

export function regionScanButtonTitle(state: TranscriptScanState): string {
  return regionScanStarted(state)
    ? `Read the rest of every gene's transcripts in the selection: ${formatBytes(Math.max(0, state.bytesTotal - state.bytesDone))} left of ${regionScanCost(state)}`
    : `Read every gene's transcripts in the selection: the whole of each 2,000 µm tile it touches, ${regionScanCost(state)}, keeping those inside it. The selection's most abundant genes are read first`
}

export function regionScanProgress(state: TranscriptScanState): string {
  return `${formatPercent(state.bytesDone, state.bytesTotal)} of ${formatBytes(state.bytesTotal)}`
}

// The status line, or null before the scan starts.
export function regionScanText(state: TranscriptScanState): string | null {
  if (!regionScanStarted(state)) return null

  if (state.overLimit) {
    return `Stopped reading all genes: the selection holds more than ${state.rowLimit.toLocaleString()} transcripts. Draw a smaller selection.`
  }

  if (state.error !== null) {
    return `Reading all genes failed at ${regionScanProgress(state)}: ${state.error}`
  }

  if (state.complete) {
    return `Every gene read: ${formatBytes(state.bytesTotal)} from ${plural(state.tileCount, 'tile', 'tiles')} in ${formatDuration(state.elapsedMs)}.`
  }

  const pending =
    state.phase === 'positions'
      ? ` ${state.keptCount.toLocaleString()} placed so far; until their QV and cells are read they are shown at every QV and as unassigned.`
      : state.phase === 'quality'
        ? ' Until their QV is read, transcripts are shown at every QV.'
        : ''

  if (state.running) {
    return `Reading all genes, ${PHASE_NAMES[state.phase ?? 'positions']}: ${regionScanProgress(state)}, ${formatDuration(state.elapsedMs)}.${pending}`
  }

  return `Reading all genes stopped at ${regionScanProgress(state)}; the view shows what was read.${pending}`
}

function formatPercent(done: number, total: number): string {
  if (total <= 0) return '100%'
  const percent = (done / total) * 100
  return percent > 0 && percent < 1
    ? 'under 1%'
    : `${Math.floor(percent).toLocaleString()}%`
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds.toLocaleString()} s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0
    ? `${minutes.toLocaleString()} min`
    : `${minutes.toLocaleString()} min ${rest.toLocaleString()} s`
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}
