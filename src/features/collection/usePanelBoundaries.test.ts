import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LinkedViewState } from '../../components/linkedView'
import { micrometers, type BBox } from '../../data/coords'
import type { ElementBatch, SpatialElement } from '../../datasets/spatialDataset'
import {
  cellsInBox,
  panelBoundaryCandidate,
  panelSectionBbox,
  panelViewBbox,
  type PanelBoundaryLoaders,
} from './panelBoundaries'
import { usePanelBoundaries } from './usePanelBoundaries'

const URL = 'https://example.test/s2.zarr'
// Three cells near the origin, the last below a 50 µm tall view, and one far
// away.
const POSITIONS = new Float32Array([0, 0, 10, 20, 30, 40, 5000, 5000])
// 2 px per µm on a 200 × 100 px panel: x -50 to 50, y -25 to 25 (deck y is
// the data's negated).
const VIEW: LinkedViewState = { target: [0, 0], zoom: 1 }
const SIZE = { width: 200, height: 100 }
const ELEMENT: SpatialElement = {
  id: 'cell-0',
  geometry: {
    kind: 'polygon',
    rings: [
      [
        { x: micrometers(-1), y: micrometers(-1) },
        { x: micrometers(1), y: micrometers(-1) },
        { x: micrometers(1), y: micrometers(1) },
      ],
    ],
  },
}

function loaders(
  options: {
    readonly has?: boolean
    readonly batches?: readonly ElementBatch[]
  } = {},
) {
  const batches = [...(options.batches ?? [{ elements: [ELEMENT] }])]
  const release = vi.fn()
  const value = {
    hasCellBoundaries: vi.fn(() => Promise.resolve(options.has ?? true)),
    loadBoundaryElements: vi.fn(() =>
      Promise.resolve(
        batches.length > 1 ? (batches.shift() as ElementBatch) : batches[0]!,
      ),
    ),
    retainDataset: vi.fn(() => release),
  } satisfies PanelBoundaryLoaders

  return { loaders: value, release }
}

function bbox(minX: number, maxX: number, minY: number, maxY: number): BBox {
  return {
    minX: micrometers(minX),
    maxX: micrometers(maxX),
    minY: micrometers(minY),
    maxY: micrometers(maxY),
  }
}

describe('panel view boxes', () => {
  it('finds the part of the section a panel shows, with y back the data’s way', () => {
    expect(panelViewBbox({ target: [10, -20], zoom: 1 }, SIZE)).toEqual(
      bbox(-40, 60, -5, 45),
    )
    expect(cellsInBox(POSITIONS, panelViewBbox(VIEW, SIZE))).toBe(2)
  })

  it('finds the part of a placed section a panel shows in the section’s own coordinates', () => {
    expect(panelSectionBbox(VIEW, SIZE, null)).toEqual(panelViewBbox(VIEW, SIZE))
    // Twice the size and a shift of (100, 0): the view's x -50 to 50 and y
    // -25 to 25 are the section's x -75 to -25 and y -12.5 to 12.5.
    const doubled = { a: 2, b: 0, c: 100, d: 0, e: 2, f: 0 }
    expect(panelSectionBbox(VIEW, SIZE, doubled)).toEqual(bbox(-75, -25, -12.5, 12.5))
    // A quarter of a turn (x' = -y, y' = x): the view's 100 µm wide and 50
    // tall are 50 wide and 100 tall of the section.
    const turned = { a: 0, b: -1, c: 0, d: 1, e: 0, f: 0 }
    expect(panelSectionBbox(VIEW, SIZE, turned)).toEqual(bbox(-25, 25, -50, 50))

    // The boundary rules take the section's box and zoom, and count its
    // cells there: (0, 0) and (10, 20), not (30, 40).
    const candidate = panelBoundaryCandidate(VIEW, SIZE, POSITIONS, turned)
    expect(candidate.bbox).toEqual(bbox(-25, 25, -50, 50))
    expect(candidate.visibleCellCount).toBe(2)
    expect(panelBoundaryCandidate(VIEW, SIZE, POSITIONS, doubled).viewState.zoom).toBe(2)
  })
})

describe('usePanelBoundaries', () => {
  it('reads the outlines for the view and a margin once the view rests', async () => {
    const { loaders: panelLoaders, release } = loaders()
    const { result, rerender } = renderHook(
      ({ enabled }) =>
        usePanelBoundaries({
          url: URL,
          enabled,
          loaders: panelLoaders,
          positions: POSITIONS,
          view: VIEW,
          size: SIZE,
          cellLimit: 50_000,
        }),
      { initialProps: { enabled: true } },
    )

    expect(result.current.status).toBe('checking')
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    expect(result.current.elements).toEqual([ELEMENT])
    expect(result.current.visibleCellCount).toBe(2)
    expect(panelLoaders.retainDataset).toHaveBeenCalledWith(URL)
    // The view, 100 × 50 µm, and a quarter of it on each side.
    expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(1)
    expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledWith(
      URL,
      bbox(-75, 75, -37.5, 37.5),
      expect.objectContaining({ cellLimit: 50_000 }),
    )

    rerender({ enabled: false })
    expect(result.current.status).toBe('idle')
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('reads nothing while more cells than the limit are in view', async () => {
    const { loaders: panelLoaders } = loaders()
    const { result } = renderHook(() =>
      usePanelBoundaries({
        url: URL,
        enabled: true,
        loaders: panelLoaders,
        positions: POSITIONS,
        // Zoomed out: 400 × 200 µm, with three cells.
        view: { target: [0, 0], zoom: -1 },
        size: SIZE,
        cellLimit: 2,
      }),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('zoom')
    })
    expect(result.current.visibleCellCount).toBe(3)
    expect(panelLoaders.loadBoundaryElements).not.toHaveBeenCalled()
  })

  // A panel just under the limit lost every outline as soon as a pan brought
  // a few more cells into it (2026-11-29).
  describe('near the limit', () => {
    // Zoomed out past cell scale, so the limit of 4 applies: 400 × 200 µm,
    // with three cells at the origin's view and a fourth 250 µm to its right.
    const NEAR_LIMIT = new Float32Array([0, 0, 10, 20, 30, 40, 250, 0, 5000, 5000])
    const NEAR: LinkedViewState = { target: [0, 0], zoom: -1 }
    // The same zoom, x -100 to 300: four cells, at the limit.
    const PANNED: LinkedViewState = { target: [100, 0], zoom: -1 }

    function render(panelLoaders: PanelBoundaryLoaders) {
      return renderHook(
        ({ view, plane }: { view: LinkedViewState; plane: { z: number } }) =>
          usePanelBoundaries({
            url: URL,
            enabled: true,
            loaders: panelLoaders,
            positions: NEAR_LIMIT,
            view,
            size: SIZE,
            cellLimit: 4,
            plane,
          }),
        { initialProps: { view: NEAR, plane: { z: 15 } } },
      )
    }

    it('keeps the outlines on a pan over the limit, and clears them zoomed out', async () => {
      const { loaders: panelLoaders } = loaders()
      const { result, rerender } = render(panelLoaders)

      await waitFor(() => {
        expect(result.current.status).toBe('ready')
      })
      expect(result.current.visibleCellCount).toBe(3)

      rerender({ view: PANNED, plane: { z: 15 } })
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(result.current.status).toBe('ready')
      expect(result.current.elements).toEqual([ELEMENT])
      expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(1)

      // Back under the limit, outside the area read, they are read again.
      rerender({ view: { target: [400, 0], zoom: -1 }, plane: { z: 15 } })
      await waitFor(() => {
        expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(2)
      })
      await waitFor(() => {
        expect(result.current.status).toBe('ready')
      })

      // Zooming out over the limit still clears them: x -300 to 500.
      rerender({ view: { target: [100, 0], zoom: -2 }, plane: { z: 15 } })
      await waitFor(() => {
        expect(result.current.status).toBe('zoom')
      })
      expect(result.current.elements).toEqual([])
      expect(result.current.visibleCellCount).toBe(4)
      expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(2)
    })

    it('keeps a read in flight on a pan over the limit, and clears at another plane', async () => {
      let resolveBatch: (batch: ElementBatch) => void = () => undefined
      const { loaders: panelLoaders } = loaders()
      panelLoaders.loadBoundaryElements.mockImplementation(
        () =>
          new Promise<ElementBatch>((resolve) => {
            resolveBatch = resolve
          }),
      )
      const { result, rerender } = render(panelLoaders)

      await waitFor(() => {
        expect(result.current.status).toBe('loading')
      })
      const call = panelLoaders.loadBoundaryElements.mock.lastCall as
        unknown[] | undefined
      const signal = (call?.[2] as { signal: AbortSignal }).signal

      rerender({ view: PANNED, plane: { z: 15 } })
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(signal.aborted).toBe(false)
      expect(result.current.status).toBe('loading')

      resolveBatch({ elements: [ELEMENT] })
      await waitFor(() => {
        expect(result.current.status).toBe('ready')
      })
      expect(result.current.elements).toEqual([ELEMENT])

      // Outlines read at another plane are not this one's.
      rerender({ view: PANNED, plane: { z: 16 } })
      await waitFor(() => {
        expect(result.current.status).toBe('zoom')
      })
      expect(result.current.elements).toEqual([])
      expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(1)
    })
  })

  it('reads the view alone when its margin holds too many outlines', async () => {
    const { loaders: panelLoaders } = loaders({
      batches: [{ elements: [], overLimit: {} }, { elements: [ELEMENT] }],
    })
    const { result } = renderHook(() =>
      usePanelBoundaries({
        url: URL,
        enabled: true,
        loaders: panelLoaders,
        positions: POSITIONS,
        view: { target: [0, 0], zoom: -1 },
        size: SIZE,
        cellLimit: 4,
      }),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(2)
    expect(panelLoaders.loadBoundaryElements).toHaveBeenLastCalledWith(
      URL,
      bbox(-200, 200, -100, 100),
      expect.anything(),
    )
  })

  it('says when the dataset has no outlines, without reading any', async () => {
    const { loaders: panelLoaders } = loaders({ has: false })
    const { result } = renderHook(() =>
      usePanelBoundaries({
        url: URL,
        enabled: true,
        loaders: panelLoaders,
        positions: POSITIONS,
        view: VIEW,
        size: SIZE,
        cellLimit: 50_000,
      }),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('none')
    })
    expect(panelLoaders.loadBoundaryElements).not.toHaveBeenCalled()
  })

  it('reads the outlines at the plane its image shows, and again when it changes', async () => {
    const { loaders: panelLoaders } = loaders()
    const { result, rerender } = renderHook(
      ({ plane }: { plane: { z: number } | undefined }) =>
        usePanelBoundaries({
          url: URL,
          enabled: true,
          loaders: panelLoaders,
          positions: POSITIONS,
          view: VIEW,
          size: SIZE,
          cellLimit: 50_000,
          plane,
        }),
      { initialProps: { plane: { z: 15 } as { z: number } | undefined } },
    )

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(1)
    expect(panelLoaders.loadBoundaryElements).toHaveBeenLastCalledWith(
      URL,
      bbox(-75, 75, -37.5, 37.5),
      expect.objectContaining({ plane: { z: 15 } }),
    )

    // The same plane made again reads nothing more.
    rerender({ plane: { z: 15 } })
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(1)

    // Another plane reads the view again, though the area read covers it.
    rerender({ plane: { z: 16 } })
    await waitFor(() => {
      expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(2)
    })
    expect(panelLoaders.loadBoundaryElements).toHaveBeenLastCalledWith(
      URL,
      bbox(-75, 75, -37.5, 37.5),
      expect.objectContaining({ plane: { z: 16 } }),
    )

    // An image without planes, or none shown, asks for none.
    rerender({ plane: undefined })
    await waitFor(() => {
      expect(panelLoaders.loadBoundaryElements).toHaveBeenCalledTimes(3)
    })
    expect(
      (panelLoaders.loadBoundaryElements.mock.lastCall as unknown[] | undefined)?.[2],
    ).not.toHaveProperty('plane')
  })
})
