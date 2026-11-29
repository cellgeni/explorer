import { act, renderHook } from '@testing-library/react'
import type { Position } from '@deck.gl/core'
import { describe, expect, it } from 'vitest'
import {
  cellBoundaryVertexCount,
  createCellBoundaryLayerGeometry,
  EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY,
} from '../rendering/cellBoundaryRenderer'
import type {
  CellBoundaryDatum,
  CellBoundaryLayerGeometry,
} from '../rendering/deckLayerTypes'
import {
  OUTLINE_DETAIL_MIN_VERTICES,
  outlineDetailTolerance,
  simplifiedOutlineRings,
  type OutlineRings,
  type OutlineRingsWithTriangles,
} from '../rendering/outlineDetail'
import type { OutlineDetailSession } from '../rendering/outlineDetailSession'
import { outlineGeometryForPixels, useOutlineDetail } from './useOutlineDetail'

// Outlines of 24 corners (25 vertices, closed) on a grid, 10 units apart.
function outlines(count: number): CellBoundaryLayerGeometry {
  const boundaries: CellBoundaryDatum[] = []

  for (let index = 0; index < count; index += 1) {
    const cx = (index % 200) * 10
    const cy = Math.floor(index / 200) * 10
    const polygon: Position[] = []
    for (let corner = 0; corner <= 24; corner += 1) {
      const angle = ((corner % 24) / 24) * Math.PI * 2
      polygon.push([cx + 4 * Math.cos(angle), cy + 4 * Math.sin(angle), 0])
    }
    boundaries.push({
      id: `cell-${index.toString()}`,
      polygon,
      fillColor: [0, 0, 0, 0],
      lineColor: [255, 255, 255, 255],
    })
  }

  return createCellBoundaryLayerGeometry(boundaries)
}

const LARGE_COUNT = Math.ceil(OUTLINE_DETAIL_MIN_VERTICES / 25)

interface Request {
  readonly rings: OutlineRings
  readonly tolerance: number
  readonly resolve: (rings: OutlineRingsWithTriangles) => void
  readonly reject: (error: Error) => void
}

// A session that answers when the test says so.
function heldSession() {
  const requests: Request[] = []
  const released: OutlineRings[] = []
  const session: OutlineDetailSession = {
    simplify: (rings, tolerance) =>
      new Promise((resolve, reject) => {
        requests.push({ rings, tolerance, resolve, reject })
      }),
    release: (rings) => {
      released.push(rings)
    },
    dispose: () => undefined,
  }

  return {
    requests,
    released,
    session: () => session,
    async answer(request: Request | undefined) {
      if (request === undefined) throw new Error('No request to answer.')
      await act(async () => {
        request.resolve(simplifiedOutlineRings(request.rings, request.tolerance))
        await Promise.resolve()
      })
    },
  }
}

describe('useOutlineDetail', () => {
  it('draws small sets as read, without the worker', () => {
    const held = heldSession()
    const small = outlines(10)
    const { result } = renderHook(() => useOutlineDetail(small, -1, true, held.session))

    expect(result.current).toBe(small)
    expect(held.requests).toHaveLength(0)
  })

  it('draws large sets as read with detail off', () => {
    const held = heldSession()
    const large = outlines(LARGE_COUNT)
    const { result } = renderHook(() => useOutlineDetail(large, -1, false, held.session))

    expect(result.current).toBe(large)
    expect(held.requests).toHaveLength(0)
  })

  it('draws a large set simplified for its zoom, keeping its outlines', async () => {
    const held = heldSession()
    const large = outlines(LARGE_COUNT)
    const { result } = renderHook(() => useOutlineDetail(large, -0.7, true, held.session))

    // Nothing was drawn before, so nothing is drawn until the worker answers.
    expect(result.current).toBe(EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY)
    expect(held.requests).toHaveLength(1)
    expect(held.requests[0]?.tolerance).toBe(outlineDetailTolerance(-1))

    await held.answer(held.requests[0])

    expect(result.current).not.toBe(large)
    expect(result.current.boundaries).toBe(large.boundaries)
    expect(result.current.boundaryCellIds).toBe(large.boundaryCellIds)
    expect(cellBoundaryVertexCount(result.current)).toBeLessThan(
      cellBoundaryVertexCount(large),
    )
  })

  it('keeps the outlines drawn before until a new set is simplified', async () => {
    const held = heldSession()
    const small = outlines(10)
    const large = outlines(LARGE_COUNT)
    const { result, rerender } = renderHook(
      ({ geometry }) => useOutlineDetail(geometry, -1, true, held.session),
      { initialProps: { geometry: small } },
    )

    rerender({ geometry: large })

    expect(result.current).toBe(small)

    await held.answer(held.requests[0])

    expect(result.current.boundaries).toBe(large.boundaries)
  })

  it('asks once per half level, for the level last wanted, and reuses levels', async () => {
    const held = heldSession()
    const large = outlines(LARGE_COUNT)
    const { result, rerender } = renderHook(
      ({ zoom }) => useOutlineDetail(large, zoom, true, held.session),
      { initialProps: { zoom: -1 } },
    )
    await held.answer(held.requests[0])
    const atMinusOne = result.current

    // The same level: nothing new.
    rerender({ zoom: -0.6 })
    expect(held.requests).toHaveLength(1)

    // Two levels while the first is in flight: only the last is asked next.
    rerender({ zoom: 0 })
    rerender({ zoom: 0.5 })
    expect(held.requests).toHaveLength(2)
    await held.answer(held.requests[1])
    // Level 0 shows until level 0.5 is ready.
    expect(result.current).not.toBe(atMinusOne)
    expect(held.requests).toHaveLength(3)
    expect(held.requests[2]?.tolerance).toBe(outlineDetailTolerance(0.5))
    await held.answer(held.requests[2])

    // Back to a level kept: drawn at once, asking nothing.
    rerender({ zoom: -1 })
    expect(result.current).toBe(atMinusOne)
    expect(held.requests).toHaveLength(3)
  })

  it('draws the set as read when the worker cannot simplify it', async () => {
    const held = heldSession()
    const large = outlines(LARGE_COUNT)
    const { result } = renderHook(() => useOutlineDetail(large, -1, true, held.session))

    await act(async () => {
      held.requests[0]?.reject(new Error('Outlines released.'))
      await Promise.resolve()
    })

    expect(result.current).toBe(large)
  })

  it('releases the set the worker holds when the outlines go or the view closes', async () => {
    const held = heldSession()
    const large = outlines(LARGE_COUNT)
    const { rerender, unmount } = renderHook(
      ({ geometry }) => useOutlineDetail(geometry, -1, true, held.session),
      { initialProps: { geometry: large } },
    )
    await held.answer(held.requests[0])

    rerender({ geometry: EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY })
    expect(held.released).toHaveLength(1)
    expect(held.released[0]?.positions).toBe(held.requests[0]?.rings.positions)

    // A new set is sent, and released with the view.
    const other = outlines(LARGE_COUNT)
    rerender({ geometry: other })
    await held.answer(held.requests[1])
    unmount()
    expect(held.released).toHaveLength(2)
    expect(held.released[1]?.positions).toBe(held.requests[1]?.rings.positions)
  })
})

describe('outlineGeometryForPixels', () => {
  it('simplifies a screenshot for its own pixels, or keeps outlines drawn as read', () => {
    const large = outlines(LARGE_COUNT)
    const drawn = outlineGeometryForPixels(
      large,
      EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY,
      -1,
      1,
    )
    const sharper = outlineGeometryForPixels(
      large,
      EMPTY_CELL_BOUNDARY_LAYER_GEOMETRY,
      -1,
      4,
    )

    expect(outlineGeometryForPixels(large, large, -1, 4)).toBe(large)
    expect(drawn.boundaryCellIds).toBe(large.boundaryCellIds)
    expect(cellBoundaryVertexCount(drawn)).toBeLessThan(cellBoundaryVertexCount(sharper))
    expect(cellBoundaryVertexCount(sharper)).toBeLessThanOrEqual(
      cellBoundaryVertexCount(large),
    )
  })
})
