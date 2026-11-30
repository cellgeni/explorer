import { describe, expect, it } from 'vitest'
import { panelTranscriptNote, panelTranscriptShare } from './panelTranscripts'
import type { StackTranscriptState } from './useStackTranscripts'

const STATE: StackTranscriptState = {
  status: 'ready',
  transcripts: null,
  reason: null,
  cellsInView: 0,
  transcriptsInView: null,
}

describe('panel transcripts', () => {
  it('shares the exact point limit among the panels drawing them', () => {
    expect(panelTranscriptShare(1, 100_000)).toEqual({
      points: 100_000,
      scanned: 100_000,
      cells: 5_000,
    })
    expect(panelTranscriptShare(3, 90_000)).toEqual({
      points: 30_000,
      scanned: 30_000,
      cells: 1_666,
    })
  })

  it('says why a panel draws none, or not all', () => {
    const share = panelTranscriptShare(2, 100_000)
    const note = (state: Partial<StackTranscriptState>, genes = ['Gad1']) =>
      panelTranscriptNote({ ...STATE, ...state }, genes, share)

    expect(note({}, [])).toBe('Select genes to show their transcripts')
    expect(note({})).toBeNull()
    expect(
      note({ status: 'unavailable', reason: 'Visium datasets have no transcripts.' }),
    ).toBe('No transcripts: Visium datasets have no transcripts')
    expect(note({ status: 'zoom', transcriptsInView: 80_000 })).toBe(
      'Zoom in for transcripts: more than 50,000 in view',
    )
    expect(note({ status: 'zoom' })).toBe(
      'Zoom in for transcripts: more than 2,500 cells in view',
    )
    expect(
      note({
        transcripts: {
          positions: new Float32Array(),
          colors: new Uint8Array(),
          count: 0,
          genes: [],
          capped: true,
        },
      }),
    ).toBe('Transcripts stop at 50,000 points; zoom in for the rest')
    expect(note({ status: 'error' })).toBe('The transcripts could not be read')
  })
})
