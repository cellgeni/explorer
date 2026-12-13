import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Annotation } from '../../data/annotation'
import type { ContinuousCellMetadataTrack } from '../../data/customAnnotations'
import type { RoiSelection } from '../../data/roiSelection'
import type { DatasetCell } from '../../datasets/spatialDataset'
import {
  CELL_QUERY_TEST_CELLS,
  testCellIds as ids,
  useCellQueryHarness,
  type CellQueryHarnessProps,
} from '../../test/cellQueryHarness'
import { SELECTIONS_SET_ID } from '../plots/plotsPanelModel'
import type { SavedSelection } from '../roi/selectionListModel'

type Harness = { current: ReturnType<typeof useCellQueryHarness> }

function order(result: Harness): string[] {
  return Array.from({ length: result.current.table.rowCount }, (_, index) =>
    result.current.table.cellIdAt(index),
  )
}

const TRANSCRIPTS = {
  kind: 'number',
  columnId: 'cell:transcripts',
  operator: 'between',
  min: 5,
  max: 40,
} as const

describe('Cell Query columns', () => {
  it('goes back to cell order when the sorted condition is removed', async () => {
    const { result } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      { initialProps: { initial: [TRANSCRIPTS] } as CellQueryHarnessProps },
    )
    await waitFor(() => {
      expect(result.current.status).toBe('4 of 4 cells match')
    })
    act(() => {
      result.current.table.onSort('cell:transcripts')
    })
    await waitFor(() => {
      expect(order(result)).toEqual(['c4', 'c1', 'c2', 'c3'])
    })

    act(() => {
      result.current.onRemoveCondition(0)
    })
    await waitFor(() => {
      expect(order(result)).toEqual(['c1', 'c2', 'c3', 'c4'])
    })
    expect(result.current.table.columns.map((column) => column.sort)).toEqual([null])
  })

  it('keeps the sort on a condition whose column changes', async () => {
    // Areas 30, 12, 50 and 8.
    const cells = CELL_QUERY_TEST_CELLS.map((cell, index) => ({
      ...cell,
      cellArea: [30, 12, 50, 8][index],
    }))
    const { result } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      {
        initialProps: {
          initial: [TRANSCRIPTS],
          overrides: { cells },
        } as CellQueryHarnessProps,
      },
    )
    await waitFor(() => {
      expect(result.current.status).toBe('4 of 4 cells match')
    })
    act(() => {
      result.current.table.onSort('cell:transcripts')
    })
    await waitFor(() => {
      expect(order(result)).toEqual(['c4', 'c1', 'c2', 'c3'])
    })

    // The condition moves to another column, as an image condition does when
    // its threshold, level or radius changes: the sort moves with it.
    act(() => {
      result.current.onConditionChange(0, {
        ...TRANSCRIPTS,
        columnId: 'cell:area',
        min: 0,
        max: 100,
      })
    })
    await waitFor(() => {
      expect(order(result)).toEqual(['c4', 'c2', 'c1', 'c3'])
    })
    expect(result.current.table.columns.map((column) => column.sort)).toEqual([
      null,
      'ascending',
    ])
  })

  it('shows a renamed selection by its new name', async () => {
    const selection = { kind: 'box' } as unknown as RoiSelection
    const saved = (name: string): readonly SavedSelection[] => [
      { id: 'roi:1', name, color: '#f0c84b', visible: true, selection },
    ]
    const loadSelectionCells = vi.fn(
      async () => [{ id: 'c1' }, { id: 'c2' }] as unknown as readonly DatasetCell[],
    )
    const column = `set:${SELECTIONS_SET_ID}`
    const { result, rerender } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      {
        initialProps: {
          initial: [
            {
              kind: 'category',
              columnId: column,
              operator: 'in',
              classIds: ['selection:roi:1'],
            },
          ],
          overrides: { savedSelections: saved('Tumour'), loadSelectionCells },
        } as CellQueryHarnessProps,
      },
    )
    await waitFor(() => {
      expect(result.current.status).toBe('2 of 4 cells match')
    })

    rerender({ overrides: { savedSelections: saved('Tumour core'), loadSelectionCells } })

    await waitFor(async () => {
      expect(await result.current.table.readValues(0, 1)).toEqual([
        { [column]: 'Tumour core' },
      ])
    })
    expect(loadSelectionCells).toHaveBeenCalledOnce()
  })

  it("counts a class's cells on the map, as Clusters does", async () => {
    // Class A lists two cells on the map and three that are not (off-tissue
    // Visium spots, say).
    const annotations: readonly Annotation<string>[] = [
      {
        id: 'analysis:cluster:a',
        label: 'cluster: A',
        cellIds: ids('c1', 'c2', 'x1', 'x2', 'x3'),
      },
      { id: 'analysis:cluster:b', label: 'cluster: B', cellIds: ids('c3', 'c4') },
    ]
    const { result } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      {
        initialProps: {
          initial: [
            {
              kind: 'category',
              columnId: 'set:analysis:cluster',
              operator: 'in',
              classIds: ['analysis:cluster:a'],
            },
          ],
          overrides: { annotations },
        } as CellQueryHarnessProps,
      },
    )
    await waitFor(() => {
      expect(result.current.status).toBe('2 of 4 cells match')
    })

    expect(result.current.conditions[0]?.classes.map((option) => option.count)).toEqual([
      2, 2,
    ])
  })
})

describe('Cell Query distances (plan 33-D3, D4)', () => {
  // c1 and c2 are T cells 3 apart; c3 is 5 from c1; c4 is far away.
  const cells = CELL_QUERY_TEST_CELLS.map((cell, index) => ({
    ...cell,
    position: [
      [0, 0, 0],
      [3, 0, 0],
      [0, 5, 0],
      [100, 0, 0],
    ][index] as [number, number, number],
  }))
  const annotations: readonly Annotation<string>[] = [
    { id: 'analysis:leiden:t', label: 'leiden: T cells', cellIds: ids('c1', 'c2') },
    { id: 'analysis:leiden:b', label: 'leiden: B cells', cellIds: ids('c3', 'c4') },
  ]

  it('finds the cells within a distance of a class, and colours by it', async () => {
    const onSaveTrack = vi.fn()
    const { result } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      {
        initialProps: {
          overrides: { cells, annotations, neighbourhoodUnit: 'µm', onSaveTrack },
        } as CellQueryHarnessProps,
      },
    )
    const option = result.current.columnOptions.find(
      (column) => column.group === 'Neighbourhood',
    )
    expect(option?.label).toBe('Distance to a leiden class')
    act(() => {
      result.current.onAddCondition(option?.id ?? '')
    })
    await waitFor(() => {
      expect(result.current.conditions[0]?.classes.map((item) => item.label)).toEqual([
        'T cells',
        'B cells',
      ])
    })
    // Left out until a class is chosen.
    expect(result.current.conditions[0]?.complete).toBe(false)

    act(() => {
      result.current.conditions[0]?.neighbourhood?.onClassesChange(['analysis:leiden:t'])
    })
    // Within 20 of another T cell: c1 and c2 (3 apart) and c3 (5 from c1).
    await waitFor(() => {
      expect(result.current.status).toBe('3 of 4 cells match')
    })
    expect(result.current.conditions[0]?.column).toMatchObject({
      label: 'Distance to T cells (leiden)',
      unit: 'µm',
      range: { min: 3, max: 97 },
    })
    expect(result.current.table.columns.at(-1)?.label).toBe(
      'Distance to T cells (leiden)',
    )

    await waitFor(() => {
      expect(result.current.conditions[0]?.neighbourhood?.onColourCells).not.toBeNull()
    })
    act(() => {
      result.current.conditions[0]?.neighbourhood?.onColourCells?.()
    })
    await waitFor(() => {
      expect(onSaveTrack).toHaveBeenCalledTimes(1)
    })
    const track = onSaveTrack.mock.calls[0]?.[0] as
      ContinuousCellMetadataTrack | undefined
    expect(track).toMatchObject({
      id: 'neighbourhood:distance-to-t-cells-leiden',
      label: 'Distance to T cells (leiden), µm',
      cellCount: 4,
      min: 3,
      max: 97,
    })
    // Held by row of the cells (33-D4), and listed when read.
    expect(Array.from(track?.rows?.values ?? [])).toEqual([3, 3, 5, 97])
    expect(track?.values).toEqual([
      { cellId: 'c1', value: 3 },
      { cellId: 'c2', value: 3 },
      { cellId: 'c3', value: 5 },
      { cellId: 'c4', value: 97 },
    ])
  })

  it('measures between edges where the cells have areas (33-D13)', async () => {
    // Discs 2 across: c1 and c2's edges are 1 apart, c3's 3 from c1's.
    const withAreas = cells.map((cell) => ({ ...cell, cellArea: Math.PI }))
    const { result } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      {
        initialProps: {
          overrides: { cells: withAreas, annotations, neighbourhoodUnit: 'µm' },
        } as CellQueryHarnessProps,
      },
    )
    const option = result.current.columnOptions.find(
      (column) => column.group === 'Neighbourhood',
    )
    act(() => {
      result.current.onAddCondition(option?.id ?? '')
    })
    await waitFor(() => {
      expect(result.current.conditions[0]?.neighbourhood).toMatchObject({
        measure: 'centres',
        edgesAvailable: true,
      })
    })
    act(() => {
      result.current.conditions[0]?.neighbourhood?.onClassesChange(['analysis:leiden:t'])
    })
    act(() => {
      result.current.conditions[0]?.neighbourhood?.onMeasureChange('edges')
    })
    await waitFor(() => {
      expect(result.current.conditions[0]?.column).toMatchObject({
        id: 'nearEdges:analysis%3Aleiden:analysis%3Aleiden%3At',
        label: 'Edge distance to T cells (leiden)',
        range: { min: 1, max: 95 },
      })
    })
    expect(result.current.conditions[0]?.neighbourhood?.measure).toBe('edges')
  })

  it('lists no distances for cells placed by an embedding', () => {
    const { result } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      { initialProps: { overrides: { cells, annotations } } as CellQueryHarnessProps },
    )
    expect(
      result.current.columnOptions.some((column) => column.group === 'Neighbourhood'),
    ).toBe(false)
  })
})

// a11y-ui review ISS-144: the matches ring on the map while the window is
// open, unless Show on map is off or every cell matches.
describe('Cell Query matches on the map', () => {
  const classA = [
    {
      kind: 'category',
      columnId: 'set:analysis:cluster',
      operator: 'in',
      classIds: ['analysis:cluster:a'],
    },
  ] as const
  const annotations: readonly Annotation<string>[] = [
    { id: 'analysis:cluster:a', label: 'cluster: A', cellIds: ids('c1', 'c2') },
    { id: 'analysis:cluster:b', label: 'cluster: B', cellIds: ids('c3', 'c4') },
  ]

  it('gives the rows of the matching cells to ring, while open and on', async () => {
    const { result, rerender } = renderHook(
      (props: CellQueryHarnessProps) => useCellQueryHarness(props),
      {
        initialProps: {
          initial: classA,
          overrides: { annotations },
        } as CellQueryHarnessProps,
      },
    )
    await waitFor(() => {
      expect(result.current.status).toBe('2 of 4 cells match')
    })
    expect(Array.from(result.current.mapRows ?? [])).toEqual([0, 1])

    act(() => {
      result.current.onShowOnMapChange(false)
    })
    expect(result.current.mapRows).toBeNull()
    act(() => {
      result.current.onShowOnMapChange(true)
    })
    expect(result.current.mapRows).not.toBeNull()

    rerender({
      initial: classA,
      overrides: { annotations, open: false },
    } as CellQueryHarnessProps)
    expect(result.current.mapRows).toBeNull()
  })
})
