import { describe, expect, it } from 'vitest'
import type { TranscriptScanState } from '../../data/transcriptScan'
import {
  formatDuration,
  regionScanButtonTitle,
  regionScanStarted,
  regionScanText,
} from './regionScanModel'

function state(overrides: Partial<TranscriptScanState> = {}): TranscriptScanState {
  return {
    version: 1,
    running: false,
    phase: 'positions',
    complete: false,
    bytesDone: 0,
    bytesTotal: 5_060_000_000,
    tileCount: 2,
    keptCount: 0,
    overLimit: false,
    rowLimit: 1_000_000,
    elapsedMs: 0,
    error: null,
    ...overrides,
  }
}

describe('region scan text', () => {
  it('says nothing before the scan, and names its cost on the button', () => {
    expect(regionScanStarted(state())).toBe(false)
    expect(regionScanText(state())).toBeNull()
    expect(regionScanButtonTitle(state())).toMatch(/5.06 GB from 2 tiles/)
  })

  it('says how far each phase is, and what is not read yet', () => {
    expect(
      regionScanText(
        state({
          running: true,
          bytesDone: 1_518_000_000,
          keptCount: 120_550,
          elapsedMs: 293_000,
        }),
      ),
    ).toBe(
      'Reading all genes, positions: 30% of 5.06 GB, 4 min 53 s. 120,550 placed so far; until their QV and cells are read they are shown at every QV and as unassigned.',
    )
    expect(
      regionScanText(state({ running: true, phase: 'cells', bytesDone: 4_000_000_000 })),
    ).toBe('Reading all genes, cells: 79% of 5.06 GB, 0 s.')
  })

  it('says where it stopped, why, and when it is done', () => {
    expect(regionScanText(state({ bytesDone: 2_000_000_000, phase: 'quality' }))).toBe(
      'Reading all genes stopped at 39% of 5.06 GB; the view shows what was read. Until their QV is read, transcripts are shown at every QV.',
    )
    expect(regionScanText(state({ keptCount: 1_000_001, overLimit: true }))).toMatch(
      /more than 1,000,000 transcripts/,
    )
    expect(regionScanText(state({ bytesDone: 8_000_000, error: 'HTTP 403' }))).toBe(
      'Reading all genes failed at under 1% of 5.06 GB: HTTP 403',
    )
    expect(
      regionScanText(
        state({
          complete: true,
          phase: null,
          bytesDone: 5_060_000_000,
          elapsedMs: 840_000,
        }),
      ),
    ).toBe('Every gene read: 5.06 GB from 2 tiles in 14 min.')
  })

  it('formats durations', () => {
    expect(formatDuration(4_400)).toBe('4 s')
    expect(formatDuration(95_000)).toBe('1 min 35 s')
  })
})
