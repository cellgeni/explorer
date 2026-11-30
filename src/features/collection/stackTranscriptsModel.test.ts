import { describe, expect, it } from 'vitest'
import { micrometers } from '../../data/coords'
import type { TranscriptPoint } from '../../data/transcriptOverlay'
import {
  STACK_TRANSCRIPT_CELL_BUDGET,
  stackTranscriptBudgets,
  stackTranscriptShare,
  stackTranscripts,
} from './stackTranscriptsModel'

function point(gene: string, x: number, y: number): TranscriptPoint {
  return {
    id: `${gene}:${x}:${y}`,
    cellId: null,
    featureName: gene,
    fovName: null,
    position: { x: micrometers(x), y: micrometers(y) },
    qv: 30,
  }
}

describe('stack transcript budgets', () => {
  it('take the exact point limit for the points drawn and the transcripts read through', () => {
    expect(stackTranscriptBudgets(100_000)).toEqual({
      points: 100_000,
      scanned: 100_000,
      cells: STACK_TRANSCRIPT_CELL_BUDGET,
    })
    expect(stackTranscriptBudgets(250_000).points).toBe(250_000)
  })

  it('are shared by the sections shown', () => {
    expect(stackTranscriptShare(1, stackTranscriptBudgets(100_000))).toEqual({
      points: 100_000,
      scanned: 100_000,
      cells: 5_000,
    })
    expect(stackTranscriptShare(7, stackTranscriptBudgets(100_000))).toEqual({
      points: 14_285,
      scanned: 14_285,
      cells: 714,
    })
  })

  it('give a section something however many are shown', () => {
    expect(stackTranscriptShare(0, stackTranscriptBudgets(10)).points).toBe(10)
    expect(stackTranscriptShare(100, stackTranscriptBudgets(10)).points).toBe(1)
  })
})

describe('stackTranscripts', () => {
  it('places each transcript at (x, −y), as the cells are, and colours it by its gene', () => {
    const transcripts = stackTranscripts(
      [point('SNAP25', 10, 20), point('AQP4', 30, 40), point('SNAP25', 50, 60)],
      false,
      (gene) => (gene === 'SNAP25' ? [255, 0, 0, 235] : [0, 0, 255, 200]),
    )

    expect([...transcripts.positions]).toEqual([10, -20, 30, -40, 50, -60])
    expect([...transcripts.colors]).toEqual([
      255, 0, 0, 235, 0, 0, 255, 200, 255, 0, 0, 235,
    ])
    expect(transcripts.count).toBe(3)
    expect(transcripts.capped).toBe(false)
  })

  it('lists the genes with points, most first', () => {
    const transcripts = stackTranscripts(
      [point('B', 0, 0), point('A', 1, 1), point('B', 2, 2), point('C', 3, 3)],
      true,
      () => [1, 2, 3, 255],
    )

    expect(transcripts.genes.map(({ name, count }) => [name, count])).toEqual([
      ['B', 2],
      ['A', 1],
      ['C', 1],
    ])
    expect(transcripts.genes[0]?.color).toEqual([1, 2, 3])
    expect(transcripts.capped).toBe(true)
  })

  it('makes nothing of no transcripts', () => {
    const transcripts = stackTranscripts([], false)

    expect(transcripts.count).toBe(0)
    expect(transcripts.positions).toHaveLength(0)
    expect(transcripts.genes).toEqual([])
  })
})
