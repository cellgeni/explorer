import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation } from '../../data/annotation'
import type { GeneValuesSource } from '../../data/geneValues'
import { usePlotsModel, type PlotsModelInput } from './usePlotsModel'

// Five cells: CD3E counts 0, 3, 5, 1, 0 and CD8A 0, 2, 0, 4, 1; class T
// holds a and b, class B c.
const ROW_IDS = ['a', 'b', 'c', 'd', 'e']
const STORED: Readonly<Record<string, readonly number[]>> = {
  CD3E: [0, 3, 5, 1, 0],
  CD8A: [0, 2, 0, 4, 1],
  MS4A1: [0, 0, 7, 0, 0],
}
const annotations: readonly Annotation<string>[] = [
  { id: 'analysis:type:t', label: 'type: T', cellIds: ['a', 'b'] },
  { id: 'analysis:type:b', label: 'type: B', cellIds: ['c'] },
]

function geneSource() {
  const geneValues = vi.fn(async (genes: readonly string[]) =>
    genes.map((gene) => {
      const dense = STORED[gene] ?? []
      const rows = dense.flatMap((value, row) => (value === 0 ? [] : [row]))
      return {
        gene,
        rows: Uint32Array.from(rows),
        values: Float32Array.from(rows, (row) => dense[row] ?? 0),
      }
    }),
  )
  const source: GeneValuesSource = {
    geneValuesRowIds: async () => ROW_IDS,
    estimateGeneValuesRead: async () => ({ kind: 'read', bytes: 0 }),
    geneValues,
  }
  return { source, geneValues }
}

function input(
  source: GeneValuesSource,
  overrides: Partial<PlotsModelInput> = {},
): PlotsModelInput {
  return {
    open: true,
    plotKind: 'scatter',
    onPlotKindChange: vi.fn(),
    available: true,
    datasetUrl: 'https://example.test/pbmc.h5ad',
    datasetReady: true,
    platformLabel: 'H5AD',
    getSpatialDataset: (async () =>
      source) as unknown as PlotsModelInput['getSpatialDataset'],
    annotations,
    visibleClasses: annotations.map((annotation) => ({
      id: annotation.id,
      color: '#ff0000',
    })),
    selection: null,
    savedSelections: [],
    loadSelectionCells: vi.fn(),
    datasetSets: [],
    loadSetAnnotations: vi.fn(),
    selectedGenes: ['CD3E', 'CD8A', 'MS4A1'],
    colorScale: 'viridis',
    elementNoun: 'cells',
    appendDebugEvent: vi.fn(),
    ...overrides,
  }
}

describe('gene against gene in Plots (plan 35)', () => {
  // jsdom draws nothing: the plot goes without its image, quietly.
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  })

  it('plots the first two selected genes, reading only them', async () => {
    const { source, geneValues } = geneSource()
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: input(source),
    })
    await waitFor(() => {
      expect(result.current.plot?.kind).toBe('scatter')
    })

    expect(geneValues).toHaveBeenCalledTimes(1)
    expect(geneValues.mock.calls[0]?.[0]).toEqual(['CD3E', 'CD8A'])
    expect(result.current.status).toBe('CD8A against CD3E by type')
    const model =
      result.current.plot?.kind === 'scatter' ? result.current.plot.model : null
    expect(model?.cells).toBe(5)
    expect(model?.groups.map((group) => [group.label, group.cells])).toEqual([
      ['T', 2],
      ['B', 1],
      ['No class', 2],
    ])
    expect(result.current.scatter?.gateSummary).toBeNull()
  })

  it('counts a gate, saves its cells as a class and adds it to Cell Query', async () => {
    const { source } = geneSource()
    const onSaveClass = vi.fn()
    const onQueryConditions = vi.fn()
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: input(source, { onSaveClass, onQueryConditions }),
    })
    await waitFor(() => {
      expect(result.current.plot?.kind).toBe('scatter')
    })

    act(() => {
      result.current.scatter?.onGateChange({
        xMin: 1,
        xMax: Infinity,
        yMin: 1,
        yMax: Infinity,
      })
    })
    // b (3, 2) and d (1, 4).
    await waitFor(() => {
      expect(result.current.scatter?.gateSummary).toBe('2 of 5 cells in the gate (40%).')
    })
    expect(result.current.scatter?.gatePlaceholder).toBe('Gate 1')

    act(() => {
      result.current.scatter?.onSaveGate()
    })
    await waitFor(() => {
      expect(onSaveClass).toHaveBeenCalledWith('Gate 1', ['b', 'd'])
    })
    // The gate line, a live region, says what the save did while the gate
    // stays (a11y-ui review ISS-057).
    await waitFor(() => {
      expect(result.current.scatter?.gateSummary).toBe(
        '2 of 5 cells in the gate (40%). Saved Gate 1: 2 cells; cells are coloured by annotations.',
      )
    })

    act(() => {
      result.current.scatter?.onQueryGate?.()
    })
    expect(onQueryConditions).toHaveBeenCalledWith(
      [
        {
          kind: 'number',
          columnId: 'gene:CD3E',
          operator: 'at-least',
          min: 1,
          max: Infinity,
        },
        {
          kind: 'number',
          columnId: 'gene:CD8A',
          operator: 'at-least',
          min: 1,
          max: Infinity,
        },
      ],
      ['gene:CD3E', 'gene:CD8A'],
    )

    // A new gate drops the message of the one saved.
    act(() => {
      result.current.scatter?.onGateChange({
        xMin: 2,
        xMax: Infinity,
        yMin: 1,
        yMax: Infinity,
      })
    })
    await waitFor(() => {
      expect(result.current.scatter?.gateSummary).toMatch(
        /^\d+ of 5 cells in the gate \(\d+%\)\.$/,
      )
    })
  })

  it('reads a gene chosen for an axis, and drops the gate of the last genes', async () => {
    const { source, geneValues } = geneSource()
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: input(source),
    })
    await waitFor(() => {
      expect(result.current.plot?.kind).toBe('scatter')
    })
    act(() => {
      result.current.scatter?.onGateChange({
        xMin: 1,
        xMax: Infinity,
        yMin: -Infinity,
        yMax: Infinity,
      })
    })

    act(() => {
      result.current.scatter?.onYGeneChange('MS4A1')
    })
    await waitFor(() => {
      expect(result.current.status).toBe('MS4A1 against CD3E by type')
    })
    expect(geneValues.mock.calls.at(-1)?.[0]).toEqual(['MS4A1'])
    expect(result.current.scatter?.gate).toBeNull()
  })

  it('asks for a second gene, and plots every cell grey without a class set', async () => {
    const { source } = geneSource()
    const { result, rerender } = renderHook(
      (props: PlotsModelInput) => usePlotsModel(props),
      { initialProps: input(source, { selectedGenes: ['CD3E'] }) },
    )
    expect(result.current.message).toBe(
      'Select a second gene in Cells › Genes to plot one against the other.',
    )

    rerender(input(source, { annotations: [], visibleClasses: [] }))
    await waitFor(() => {
      expect(result.current.plot?.kind).toBe('scatter')
    })
    const model =
      result.current.plot?.kind === 'scatter' ? result.current.plot.model : null
    expect(model?.groups.map((group) => [group.label, group.cells])).toEqual([
      ['No class', 5],
    ])
    expect(result.current.status).toBe('CD8A against CD3E')
  })
})
