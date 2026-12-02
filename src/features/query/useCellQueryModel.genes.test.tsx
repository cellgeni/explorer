import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { GeneValuesSource } from '../../data/geneValues'
import {
  useCellQueryHarness,
  type CellQueryHarnessProps,
} from '../../test/cellQueryHarness'
import type { CellQueryCondition } from './cellQuery'

const MIB = 1024 * 1024

// The matrix lists c3, c1 and c4, not c2; CD3E is 5 in c3 and 1 in c1, and
// CD8A 2 in c4. Every other listed cell stores nothing (0).
const STORED: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  CD3E: [
    [0, 5],
    [1, 1],
  ],
  CD8A: [[2, 2]],
}

function geneSource(bytes = MIB) {
  const geneValues = vi.fn(async (genes: readonly string[]) =>
    genes.map((gene) => {
      const stored = STORED[gene] ?? []
      return {
        gene,
        rows: Uint32Array.from(stored, ([row]) => row),
        values: Float32Array.from(stored, ([, value]) => value),
      }
    }),
  )
  const source: GeneValuesSource = {
    geneValuesRowIds: async () => ['c3', 'c1', 'c4'],
    estimateGeneValuesRead: async () => ({ kind: 'read', bytes }),
    geneValues,
  }
  return { source, geneValues }
}

function atLeast(gene: string, min: number): CellQueryCondition {
  return {
    kind: 'number',
    columnId: `gene:${gene}`,
    operator: 'at-least',
    min,
    max: Infinity,
  }
}

function harness(
  initial: readonly CellQueryCondition[],
  source: GeneValuesSource | null,
  overrides: CellQueryHarnessProps['overrides'] = {},
) {
  return renderHook((props: CellQueryHarnessProps) => useCellQueryHarness(props), {
    initialProps: {
      initial,
      overrides: {
        genes: ['CD3E'],
        geneNames: ['CD3E', 'CD8A'],
        openGeneSource: async () => source,
        ...overrides,
      },
    } as CellQueryHarnessProps,
  })
}

describe('Cell Query gene conditions', () => {
  it('lists the chosen genes and matches on their stored values', async () => {
    const { source } = geneSource()
    const { result } = harness([], source)
    expect(
      result.current.columnOptions
        .filter((column) => column.group === 'Genes')
        .map((column) => column.id),
    ).toEqual(['gene:CD3E'])

    act(() => {
      result.current.onAddCondition('gene:CD3E')
    })
    // At least 1 count (35-D4): c1 and c3.
    await waitFor(() => {
      expect(result.current.status).toBe('2 of 4 cells match')
    })
    expect(result.current.conditions[0]?.column?.range).toEqual({ min: 0, max: 5 })
    expect(
      Array.from({ length: result.current.table.rowCount }, (_, index) =>
        result.current.table.cellIdAt(index),
      ),
    ).toEqual(['c1', 'c3'])
  })

  it('gives cells the matrix does not list no value, and the others 0', async () => {
    const { source } = geneSource()
    const { result } = harness(
      [
        {
          kind: 'number',
          columnId: 'gene:CD3E',
          operator: 'at-most',
          min: -Infinity,
          max: 0,
        },
      ],
      source,
    )
    // c4 is 0; c2 is not in the matrix, so never matches.
    await waitFor(() => {
      expect(result.current.status).toBe('1 of 4 cells match')
    })
    expect(result.current.table.cellIdAt(0)).toBe('c4')
  })

  it('reads genes needed together in one read', async () => {
    const { source, geneValues } = geneSource()
    const { result } = harness([atLeast('CD3E', 1), atLeast('CD8A', 1)], source)
    await waitFor(() => {
      expect(result.current.status).toBe('0 of 4 cells match')
    })
    expect(geneValues).toHaveBeenCalledTimes(1)
    expect(geneValues.mock.calls[0]?.[0]).toEqual(['CD3E', 'CD8A'])
  })

  it('waits for Read over the prompt size, then reads that size without asking', async () => {
    const { source, geneValues } = geneSource(64 * MIB)
    const { result } = harness([atLeast('CD3E', 1)], source)
    await waitFor(() => {
      expect(result.current.status).toBe('Waiting for Read')
    })
    expect(geneValues).not.toHaveBeenCalled()
    expect(result.current.geneRead?.message).toBe(
      'Reading CD3E reads about 64 MiB of the matrix, uncompressed. Read to go ahead.',
    )
    expect(result.current.conditions[0]?.pending).toBe(
      'Waiting for Read: reading CD3E is large.',
    )

    act(() => {
      result.current.geneRead?.onRead()
    })
    await waitFor(() => {
      expect(result.current.status).toBe('2 of 4 cells match')
    })
    expect(result.current.geneRead).toBeNull()

    act(() => {
      result.current.onAddCondition('gene:CD8A')
    })
    await waitFor(() => {
      expect(result.current.status).toBe('0 of 4 cells match')
    })
    expect(geneValues).toHaveBeenCalledTimes(2)
  })

  it('refuses a read over the limit', async () => {
    const { source, geneValues } = geneSource(300 * MIB)
    const { result } = harness([atLeast('CD3E', 1)], source)
    await waitFor(() => {
      expect(result.current.conditions[0]?.status).toBe('error')
    })
    expect(result.current.conditions[0]?.message).toBe(
      'Reading CD3E would read about 300 MiB of the matrix, uncompressed: over the 256 MiB the window reads.',
    )
    expect(geneValues).not.toHaveBeenCalled()
  })

  it('says why a gene condition from a link is left out', async () => {
    const { source } = geneSource()
    const { result, rerender } = harness([atLeast('FOO', 1)], source)
    expect(result.current.conditions[0]?.message).toBe('The matrix has no gene FOO.')

    rerender({
      initial: [atLeast('FOO', 1)],
      overrides: { geneNames: null, openGeneSource: async () => source },
    })
    expect(result.current.conditions[0]?.message).toBe('Waiting for the gene list.')
  })

  it('says where genes are chosen while none is', () => {
    const { source } = geneSource()
    const { result } = harness([], source, { genes: [] })
    expect(result.current.geneNote).toBe(
      'Choose genes in Cells › Genes to filter on them',
    )
  })

  it('says when the dataset has no matrix to read by gene', async () => {
    const { result } = harness([atLeast('CD3E', 1)], null)
    await waitFor(() => {
      expect(result.current.conditions[0]?.message).toBe(
        'The dataset has no expression matrix to read by gene.',
      )
    })
  })
})
