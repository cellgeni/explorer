import type { TranscriptPoint } from './transcriptOverlay'

// A read of every transcript in a selection from a store that keeps them by
// gene (Atera): the whole of each tile the selection touches is streamed and
// only the selection's rows are kept. Positions come first, then quality
// scores, cells and nucleus overlap, so a scan stopped part-way still shows
// what it read. See src/datasets/ateraTranscriptScan.ts.

export type TranscriptScanPhase = 'positions' | 'quality' | 'cells' | 'nuclei'

export interface TranscriptScanState {
  // Counts every change, so a view can tell when to draw again.
  readonly version: number
  readonly running: boolean
  // The phase being read, or the next to read; null once every phase is read.
  readonly phase: TranscriptScanPhase | null
  readonly complete: boolean
  // Bytes of the runs read or found not needed, and of all of them.
  readonly bytesDone: number
  readonly bytesTotal: number
  readonly tileCount: number
  // Rows kept: those of the selection, of every QV and gene.
  readonly keptCount: number
  // The scan stopped at `rowLimit` rows; it cannot go on.
  readonly overLimit: boolean
  readonly rowLimit: number
  readonly elapsedMs: number
  readonly error: string | null
}

export interface TranscriptScanPointOptions {
  // Rows whose QV is read and lower are left out; rows whose QV is not read
  // yet are kept, with a QV of NaN.
  readonly minQv: number
  readonly geneOnly: boolean
  // Only these genes, or every gene but these.
  readonly includeGenes?: ReadonlySet<string> | undefined
  readonly excludeGenes?: ReadonlySet<string> | undefined
}

export interface TranscriptScan {
  readonly bytesTotal: number
  readonly tileCount: number
  state(): TranscriptScanState
  points(options: TranscriptScanPointOptions): readonly TranscriptPoint[]
  // Reads what is not read yet. Aborting keeps what was read; `onChange` is
  // called as rows and phases arrive.
  run(signal: AbortSignal, onChange: () => void): Promise<void>
}
