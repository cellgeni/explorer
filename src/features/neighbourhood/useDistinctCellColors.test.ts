import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import type { DistinctColoring } from './distinctColors'
import type { ColourCellsApart } from './distinctColorsWorker'
import {
  distinctColorsCopy,
  useDistinctCellColors,
  type DistinctCellColorsInput,
  type DistinctColorsState,
} from './useDistinctCellColors'

function cellsAt(...xs: number[]): readonly OverviewCellDatum[] {
  return xs.map((x, row) => ({
    id: `cell-${row.toString()}`,
    position: [x, 2 * x, 0],
    radiusPixels: 1,
    fillColor: [0, 0, 0],
  }))
}

const COLORING: DistinctColoring = {
  indices: Uint8Array.from([4, 7]),
  radius: 13.78,
  crowded: 0,
  overPairLimit: false,
}

function renderColours(
  initial: Partial<DistinctCellColorsInput> & Pick<DistinctCellColorsInput, 'cells'>,
) {
  const appendDebugEvent = vi.fn()
  const hook = renderHook(
    (props: DistinctCellColorsInput) => useDistinctCellColors(props),
    {
      initialProps: { enabled: true, unitLabel: 'µm', appendDebugEvent, ...initial },
    },
  )
  return { ...hook, appendDebugEvent }
}

describe('useDistinctCellColors (plan 43)', () => {
  it('colours the cells by their places while Distinct is chosen', async () => {
    const colour = vi.fn<ColourCellsApart>(() => Promise.resolve(COLORING))
    const cells = cellsAt(1, 3)
    const { result, appendDebugEvent } = renderColours({
      cells,
      colourCellsApart: colour,
    })

    expect(result.current).toEqual({ status: 'colouring' })
    await waitFor(() => {
      expect(result.current).toEqual({ status: 'ready', coloring: COLORING })
    })
    const [positions] = colour.mock.calls[0] ?? []
    expect(Array.from(positions?.xs ?? [])).toEqual([1, 3])
    expect(Array.from(positions?.ys ?? [])).toEqual([2, 6])
    expect(appendDebugEvent).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Distinct colours: 2 cells; neighbours within 13\.8 µm differ \(/,
      ),
    )
  })

  it('keeps the colours for another visit, and colours new cells again', async () => {
    const colour = vi.fn<ColourCellsApart>(() => Promise.resolve(COLORING))
    const cells = cellsAt(1, 3)
    const { result, rerender, appendDebugEvent } = renderColours({
      cells,
      colourCellsApart: colour,
    })
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    const props = { cells, unitLabel: 'µm', appendDebugEvent, colourCellsApart: colour }
    rerender({ ...props, enabled: false })
    expect(result.current).toEqual({ status: 'idle' })
    rerender({ ...props, enabled: true })
    expect(result.current.status).toBe('ready')
    expect(colour).toHaveBeenCalledTimes(1)

    rerender({ ...props, cells: cellsAt(5, 6), enabled: true })
    expect(result.current).toEqual({ status: 'colouring' })
    await waitFor(() => {
      expect(colour).toHaveBeenCalledTimes(2)
    })
  })

  it('stops a run when another mode is chosen', () => {
    let signal: AbortSignal | undefined
    const colour = vi.fn<ColourCellsApart>((_positions, runSignal) => {
      signal = runSignal
      return new Promise(() => undefined)
    })
    const cells = cellsAt(1, 3)
    const { rerender, appendDebugEvent } = renderColours({
      cells,
      colourCellsApart: colour,
    })
    expect(signal?.aborted).toBe(false)

    rerender({
      cells,
      enabled: false,
      unitLabel: 'µm',
      appendDebugEvent,
      colourCellsApart: colour,
    })
    expect(signal?.aborted).toBe(true)
  })

  it('says why colouring failed, without trying the same cells again', async () => {
    const colour = vi.fn<ColourCellsApart>(() =>
      Promise.reject(new Error('Out of memory')),
    )
    const { result, appendDebugEvent } = renderColours({
      cells: cellsAt(1, 3),
      colourCellsApart: colour,
    })
    await waitFor(() => {
      expect(result.current).toEqual({ status: 'error', message: 'Out of memory' })
    })
    expect(appendDebugEvent).toHaveBeenCalledWith(
      'Distinct colours failed: Out of memory',
    )
    await act(() => Promise.resolve())
    expect(colour).toHaveBeenCalledTimes(1)
  })

  it('stays idle without cells', () => {
    const colour = vi.fn<ColourCellsApart>()
    const { result } = renderColours({ cells: [], colourCellsApart: colour })
    expect(result.current).toEqual({ status: 'idle' })
    expect(colour).not.toHaveBeenCalled()
  })
})

describe('distinctColorsCopy', () => {
  const ready = (coloring: Partial<DistinctColoring>): DistinctColorsState => ({
    status: 'ready',
    coloring: { ...COLORING, ...coloring },
  })

  it('says how near cells are that have different colours', () => {
    expect(distinctColorsCopy({ status: 'idle' }, 'µm')).toBe('')
    expect(distinctColorsCopy({ status: 'colouring' }, 'µm')).toBe(
      'Finding each cell’s neighbours…',
    )
    expect(distinctColorsCopy(ready({}), 'µm')).toBe(
      'Cells within 13.8 µm of each other have different colours.',
    )
    expect(distinctColorsCopy(ready({ radius: 412.4, crowded: 1_234 }), 'units')).toBe(
      'Cells within 412 units of each other have different colours. Where every colour is that near, 1,234 cells take the one farthest away.',
    )
  })

  it('says when the colours promise nothing', () => {
    expect(distinctColorsCopy(ready({ radius: Number.NaN }), 'µm')).toBe(
      'Too few cells apart to tell neighbours.',
    )
    expect(distinctColorsCopy(ready({ overPairLimit: true }), 'µm')).toBe(
      'Too many cells within 13.8 µm of each other to compare: neighbours may share colours.',
    )
    expect(distinctColorsCopy({ status: 'error', message: 'Out of memory' }, 'µm')).toBe(
      'Distinct colours failed: Out of memory',
    )
  })
})
