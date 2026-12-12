import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { summarizeCellTranscriptZDistribution } from '../../data/cellTranscripts'
import {
  cellDetailLoading,
  cellDetailReady,
  type CellBoundaryElementsLoader,
} from '../cells/cellDetailModel'
import { micrometers, type BBox } from '../../data/coords'
import type { CellId } from '../../data/cellid'
import type { RoiGeneStats } from '../../data/roiGeneStats'
import type { RoiSelection } from '../../data/roiSelection'
import type { DatasetCell } from '../../datasets/spatialDataset'
import { ROI_GENE_STATS_PREVIEW_CELL_LIMIT } from '../roi/roiModel'
import type { PanelCellPick, PanelToolLoaders } from './panelTools'
import {
  PANEL_LENS_DELAY_MS,
  usePanelCell,
  usePanelCellTranscripts,
  usePanelLens,
  usePanelSelection,
  type PanelCellState,
} from './usePanelTools'

const URL = 'https://example.test/s2.h5ad'
const point = (x: number, y: number) => ({ x: micrometers(x), y: micrometers(y) })
const bbox = (minX: number, minY: number, maxX: number, maxY: number): BBox => ({
  minX: micrometers(minX),
  minY: micrometers(minY),
  maxX: micrometers(maxX),
  maxY: micrometers(maxY),
})
const cell = (id: string, x: number, y: number): DatasetCell => ({
  id: id as CellId,
  position: point(x, y),
})
const stats = (gene: string, cellCount: number): RoiGeneStats => ({
  genes: [
    {
      gene,
      count: 5,
      detectedCells: 1,
      percentCells: 50,
      meanPerCell: 2.5,
      percentTotal: 100,
    },
  ],
  cellCount,
  sampledCellCount: cellCount,
  totalCount: 5,
  hitCellLimit: false,
})

function loaders(overrides: Partial<PanelToolLoaders> = {}) {
  return {
    platform: vi.fn(() => Promise.resolve('h5ad' as const)),
    unitLabel: vi.fn(() => Promise.resolve('µm')),
    loadRoiCells: vi.fn<PanelToolLoaders['loadRoiCells']>(() => Promise.resolve([])),
    loadRoiGeneStats: vi.fn<PanelToolLoaders['loadRoiGeneStats']>((_url, cells) =>
      Promise.resolve(stats('CD3E', cells.length)),
    ),
    loadCell: vi.fn<PanelToolLoaders['loadCell']>(() => Promise.resolve(null)),
    ...overrides,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a panel’s selection', () => {
  const BOX: RoiSelection = { kind: 'box', bbox: bbox(0, 0, 100, 100) }

  it('reads the cells inside, a first look at their genes, the reference outside, then the rest', async () => {
    const inside = Array.from({ length: ROI_GENE_STATS_PREVIEW_CELL_LIMIT + 8 }, (_, i) =>
      cell(`in${i.toString()}`, 50, 50),
    )
    const reference = [cell('in0', 50, 50), cell('out', 500, 500)]
    const reads = loaders({ loadRoiCells: vi.fn(() => Promise.resolve(inside)) })

    const { result } = renderHook(() =>
      usePanelSelection({ url: URL, loaders: reads, selection: BOX, reference }),
    )
    expect(result.current.cells.status).toBe('loading')

    await waitFor(() => {
      expect(reads.loadRoiGeneStats).toHaveBeenCalledTimes(3)
    })
    const calls = vi.mocked(reads.loadRoiGeneStats).mock.calls
    expect(calls[0]?.[2]).toMatchObject({
      cellLimit: ROI_GENE_STATS_PREVIEW_CELL_LIMIT,
      sampleStrategy: 'head',
    })
    // Only the reference cells outside the selection.
    expect(calls[1]?.[1]).toEqual([cell('out', 500, 500)])
    expect(calls[2]?.[1]).toBe(inside)

    await waitFor(() => {
      expect(result.current.genes).toMatchObject({
        status: 'ready',
        stats: { sampledCellCount: inside.length },
      })
    })
    expect(result.current.cells).toMatchObject({ status: 'ready', hitCellLimit: false })
    expect(result.current.reference.status).toBe('ready')
  })

  it('reads no genes for a selection with no cells inside', async () => {
    const reads = loaders()
    const { result } = renderHook(() =>
      usePanelSelection({ url: URL, loaders: reads, selection: BOX, reference: [] }),
    )

    await waitFor(() => {
      expect(result.current.genes.status).toBe('ready')
    })
    expect(reads.loadRoiGeneStats).not.toHaveBeenCalled()
  })

  it('says why its cells could not be read', async () => {
    const reads = loaders({
      loadRoiCells: vi.fn(() => Promise.reject(new Error('Range refused'))),
    })
    const { result } = renderHook(() =>
      usePanelSelection({ url: URL, loaders: reads, selection: BOX, reference: [] }),
    )

    await waitFor(() => {
      expect(result.current.cells.status).toBe('error')
    })
  })

  it('stops reading a selection replaced by another', async () => {
    let signal: AbortSignal | undefined
    const reads = loaders({
      loadRoiCells: vi.fn((_url, _selection, options) => {
        signal = options?.signal
        return new Promise<never>(() => {})
      }),
    })
    const { rerender } = renderHook(
      ({ selection }) =>
        usePanelSelection({ url: URL, loaders: reads, selection, reference: [] }),
      { initialProps: { selection: BOX as RoiSelection | null } },
    )

    rerender({ selection: null })
    expect(signal?.aborted).toBe(true)
  })
})

describe('a panel’s Magic Lens', () => {
  const QUERY = {
    selection: bbox(-10, -10, 10, 10),
    filter: { center: point(0, 0), radiusMicrometers: 10 },
  }

  it('is idle without a lens', () => {
    const { result } = renderHook(() =>
      usePanelLens({ url: URL, loaders: loaders(), query: null, genes: [] }),
    )
    expect(result.current.status).toBe('idle')
  })

  it('reads the cells in its circle once the cursor rests', async () => {
    vi.useFakeTimers()
    const reads = loaders({
      // One inside the circle, one in the box's corner.
      loadRoiCells: vi.fn(() => Promise.resolve([cell('a', 1, 1), cell('b', 9, 9)])),
    })
    const { result } = renderHook(() =>
      usePanelLens({ url: URL, loaders: reads, query: QUERY, genes: ['CD3E'] }),
    )

    expect(result.current.status).toBe('loading')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PANEL_LENS_DELAY_MS - 1)
    })
    expect(reads.loadRoiCells).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })

    expect(result.current).toMatchObject({
      status: 'ready',
      summary: { cellCount: 1, selectedGeneTranscriptCount: 5 },
    })
    expect(vi.mocked(reads.loadRoiGeneStats).mock.calls[0]?.[1]).toEqual([
      cell('a', 1, 1),
    ])
  })

  it('summarises a selection at once, every cell in it, for its card', async () => {
    vi.useFakeTimers()
    const reads = loaders({
      loadRoiCells: vi.fn(() => Promise.resolve([cell('a', 1, 1), cell('b', 9, 9)])),
    })
    const { result } = renderHook(() =>
      usePanelLens({
        url: URL,
        loaders: reads,
        query: { selection: QUERY.selection, filter: null },
        genes: ['CD3E'],
        scope: 'roi',
      }),
    )

    expect(result.current).toMatchObject({ status: 'loading', scope: 'roi' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(result.current).toMatchObject({
      status: 'ready',
      scope: 'roi',
      summary: { cellCount: 2 },
    })
    expect(vi.mocked(reads.loadRoiCells).mock.calls[0]?.[1]).toEqual(QUERY.selection)
  })

  it('says why it could not read', async () => {
    vi.useFakeTimers()
    const reads = loaders({
      loadRoiCells: vi.fn(() => Promise.reject(new Error('No cells'))),
    })
    const { result } = renderHook(() =>
      usePanelLens({ url: URL, loaders: reads, query: QUERY, genes: [] }),
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PANEL_LENS_DELAY_MS)
    })
    expect(result.current.status).toBe('error')
  })
})

describe('a panel’s clicked cell', () => {
  const PICK: PanelCellPick = { index: 3, id: 'c', position: point(4, 5) }

  it('shows where the panel drew it until its row and genes are read', async () => {
    const reads = loaders({
      loadCell: vi.fn(() =>
        Promise.resolve({
          id: 'c',
          position: [4, -5] as [number, number],
          radiusPixels: 0,
          fillColor: [0, 0, 0, 0] as [number, number, number, number],
          cellArea: 42,
        }),
      ),
    })
    const { result } = renderHook(() =>
      usePanelCell({ url: URL, loaders: reads, pick: PICK }),
    )

    expect(result.current.cell).toMatchObject({ id: 'c', position: [4, -5] })
    expect(result.current.detail.status).toBe('loading')

    await waitFor(() => {
      expect(result.current.detail.status).toBe('ready')
    })
    expect(result.current.cell?.cellArea).toBe(42)
    expect(reads.loadRoiGeneStats).toHaveBeenCalledWith(
      URL,
      [{ id: 'c', position: point(4, 5) }],
      expect.objectContaining({ cellLimit: 1, sampleStrategy: 'head' }),
    )
  })

  it('gives its outline’s shape, read around it as the main view reads one', async () => {
    // A 4 µm square around the cell at (4, 5), and a neighbour's.
    const square = (id: string, x: number, y: number) => ({
      id,
      geometry: {
        kind: 'polygon' as const,
        rings: [
          [
            point(x - 2, y - 2),
            point(x + 2, y - 2),
            point(x + 2, y + 2),
            point(x - 2, y + 2),
          ],
        ],
      },
    })
    const loadBoundaryElements = vi.fn<CellBoundaryElementsLoader>(() =>
      Promise.resolve({ elements: [square('b', 20, 20), square('c', 4, 5)] }),
    )
    const { result } = renderHook(() =>
      usePanelCell({ url: URL, loaders: loaders(), pick: PICK, loadBoundaryElements }),
    )

    await waitFor(() => {
      expect(result.current.detail.status).toBe('ready')
    })
    const detail = result.current.detail
    if (detail.status !== 'ready') throw new Error('Expected the cell’s details.')
    expect(detail.boundary?.id).toBe('c')
    expect(detail.shape).toMatchObject({
      boundaryAreaMicrometersSquared: 16,
      perimeterMicrometers: 16,
    })
    // Read in a box around where the cell was drawn.
    const read = loadBoundaryElements.mock.calls[0]?.[1]
    expect(read !== undefined && read.minX < 4 && read.maxX > 4).toBe(true)
    expect(read !== undefined && read.minY < 5 && read.maxY > 5).toBe(true)
  })

  it('leaves the shape to its row where its outline cannot be read', async () => {
    const { result } = renderHook(() =>
      usePanelCell({
        url: URL,
        loaders: loaders(),
        pick: PICK,
        loadBoundaryElements: vi.fn(() => Promise.reject(new Error('No outlines'))),
      }),
    )

    await waitFor(() => {
      expect(result.current.detail.status).toBe('ready')
    })
    const detail = result.current.detail
    expect(
      detail.status === 'ready' ? detail.shape.perimeterMicrometers : 0,
    ).toBeUndefined()
  })

  it('says why its genes could not be read', async () => {
    const reads = loaders({
      loadRoiGeneStats: vi.fn(() => Promise.reject(new Error('No matrix'))),
    })
    const { result } = renderHook(() =>
      usePanelCell({ url: URL, loaders: reads, pick: PICK }),
    )

    await waitFor(() => {
      expect(result.current.detail.status).toBe('error')
    })
  })
})

describe('a panel’s clicked cell’s transcripts by depth', () => {
  const RING = [point(2, 3), point(6, 3), point(6, 7), point(2, 7)]
  const CELL = {
    id: 'aaaadhgj-1',
    position: [4, -5] as [number, number],
    radiusPixels: 0,
    fillColor: [0, 0, 0, 0] as [number, number, number, number],
  }
  const ready = (outlined: boolean): PanelCellState => ({
    cell: CELL,
    detail: cellDetailReady({
      url: URL,
      cellId: 'aaaadhgj-1',
      expression: { genes: [], totalCount: 0 } as never,
      shape: {},
      boundary: outlined
        ? { id: 'aaaadhgj-1', geometry: { kind: 'polygon', rings: [RING] } }
        : null,
    }),
  })
  const distribution = summarizeCellTranscriptZDistribution([
    { zLocation: 1 },
    { zLocation: 2 },
  ])

  it('reads them inside the cell’s outline at the main view’s Min QV, once its details are', async () => {
    const loadCellTranscriptDistribution = vi.fn(() => Promise.resolve(distribution))
    const reads = { ...loaders(), loadCellTranscriptDistribution }
    const { result, rerender } = renderHook<
      ReturnType<typeof usePanelCellTranscripts>,
      { cell: PanelCellState }
    >(
      ({ cell }) =>
        usePanelCellTranscripts({
          url: URL,
          loaders: reads,
          visible: true,
          cell,
          genes: ['CD3E'],
        }),
      {
        initialProps: {
          cell: { cell: CELL, detail: cellDetailLoading(URL, 'aaaadhgj-1') },
        },
      },
    )

    expect(result.current.status).toBe('loading')
    expect(loadCellTranscriptDistribution).not.toHaveBeenCalled()

    rerender({ cell: ready(true) })
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    expect(result.current).toMatchObject({ distribution: { zCount: 2 } })
    expect(loadCellTranscriptDistribution).toHaveBeenCalledWith(
      URL,
      'aaaadhgj-1',
      ['CD3E'],
      expect.objectContaining({ minQv: 20, binCount: 16, boundaryPolygon: RING }),
    )
  })

  it('says why without an outline, and stays idle where the platform has none', () => {
    const loadCellTranscriptDistribution = vi.fn(() => Promise.resolve(distribution))
    const reads = { ...loaders(), loadCellTranscriptDistribution }
    const without = renderHook(() =>
      usePanelCellTranscripts({
        url: URL,
        loaders: reads,
        visible: true,
        cell: ready(false),
        genes: [],
      }),
    )
    expect(without.result.current.status).toBe('error')
    expect(JSON.stringify(without.result.current)).toContain(
      'Selected cell boundary is unavailable',
    )

    const hidden = renderHook(() =>
      usePanelCellTranscripts({
        url: URL,
        loaders: reads,
        visible: false,
        cell: ready(true),
        genes: [],
      }),
    )
    expect(hidden.result.current.status).toBe('idle')
    expect(loadCellTranscriptDistribution).not.toHaveBeenCalled()
  })
})
