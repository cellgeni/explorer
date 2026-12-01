import { describe, expect, it } from 'vitest'
import { plotGeneStatsFor } from '../../test/plotFixtures'
import { orderPlotGenes } from './plotGeneOrder'
import type { PlotGene, PlotInput } from './plotModel'

// Rows 0–1 are the selection, 2–3 class A, 4–5 class B, 6–7 class C; class
// D is empty.
const ROW_IDS = Array.from({ length: 8 }, (_, row) => `cell-${row}`)
const GROUPS = {
  selection: ROW_IDS.slice(0, 2),
  classes: [ROW_IDS.slice(2, 4), ROW_IDS.slice(4, 6), ROW_IDS.slice(6, 8), []],
}
const groups: PlotInput['groups'] = [
  { id: 'selection', label: 'ROI 1', color: '#f0c84b', kind: 'selection' },
  { id: 'a', label: 'A', color: '#1f77b4', kind: 'class' },
  { id: 'b', label: 'B', color: '#ff7f0e', kind: 'class' },
  { id: 'c', label: 'C', color: '#2ca02c', kind: 'class' },
  { id: 'd', label: 'D', color: '#d62728', kind: 'class' },
]

function gene(name: string, entries: readonly (readonly [number, number])[]): PlotGene {
  return { gene: name, stats: plotGeneStatsFor(name, ROW_IDS, GROUPS, entries) }
}

const names = (genes: readonly PlotGene[]) => genes.map(({ gene }) => gene)

describe('orderPlotGenes (plan 22-D-O1 to 22-D-O3)', () => {
  it('keeps the chips’ order as listed', () => {
    const genes = [gene('Cg', [[6, 3]]), gene('Ag', [[2, 3]])]

    expect(orderPlotGenes('listed', groups, genes, 'stored')).toBe(genes)
  })

  it('puts each gene under the group with its highest mean, in the chips’ order there', () => {
    const genes = [
      gene('Cg', [[6, 3]]),
      gene('Ag1', [
        [2, 3],
        [4, 1],
      ]),
      gene('Bg', [[4, 2]]),
      gene('Ag2', [[3, 1]]),
    ]

    expect(names(orderPlotGenes('diagonal', groups, genes, 'stored'))).toEqual([
      'Ag1',
      'Ag2',
      'Bg',
      'Cg',
    ])
  })

  it('takes no gene’s peak from the selection, and the first group on a tie', () => {
    const genes = [
      // Highest in the selection, then in C.
      gene('Cg', [
        [0, 9],
        [1, 9],
        [6, 2],
      ]),
      // As high in A as in B.
      gene('ABg', [
        [2, 2],
        [4, 2],
      ]),
    ]

    expect(names(orderPlotGenes('diagonal', groups, genes, 'stored'))).toEqual([
      'ABg',
      'Cg',
    ])
  })

  it('puts genes without numbers, or with the same mean everywhere, last in the chips’ order', () => {
    const genes = [
      { gene: 'Unread', stats: null },
      gene('Nowhere', []),
      gene('Cg', [[6, 3]]),
      // Only the selection expresses it: every class's mean is 0.
      gene('SelectionOnly', [[0, 5]]),
    ]

    expect(names(orderPlotGenes('diagonal', groups, genes, 'stored'))).toEqual([
      'Cg',
      'Unread',
      'Nowhere',
      'SelectionOnly',
    ])
  })

  it('finds the peak on the plot’s scale', () => {
    // A: 100 and 0, a stored mean of 50 but a log1p mean of 2.31; B: 20 and
    // 20, a stored mean of 20 and a log1p mean of 3.04.
    const genes = [
      gene('Bg', [[4, 1]]),
      gene('Skewed', [
        [2, 100],
        [4, 20],
        [5, 20],
      ]),
    ]

    expect(names(orderPlotGenes('diagonal', groups, genes, 'stored'))).toEqual([
      'Skewed',
      'Bg',
    ])
    expect(names(orderPlotGenes('diagonal', groups, genes, 'log1p'))).toEqual([
      'Bg',
      'Skewed',
    ])
  })
})
