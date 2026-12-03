import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { micrometers } from '../../data/coords'
import { decodeShapesLink } from './geometricAnnotationLink'
import {
  geometricAnnotationFromRoiSelection,
  type GeometricAnnotationFeature,
} from './geometricAnnotationModel'
import { useShapesLink } from './useShapesLink'

function box(id: string, size = 10): GeometricAnnotationFeature {
  return geometricAnnotationFromRoiSelection({
    id,
    label: id,
    color: '#1f77b4',
    selection: {
      kind: 'box',
      bbox: {
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(size),
        maxY: micrometers(size),
      },
    },
  })
}

// Too many vertices to compress under the link's limit.
function crowded(): GeometricAnnotationFeature {
  let state = 1
  const next = () => (state = (state * 1_103_515_245 + 12_345) % 2_147_483_648)

  return {
    ...box('crowded'),
    geometry: {
      type: 'Polygon',
      coordinates: [
        Array.from({ length: 4_000 }, () => ({
          x: micrometers((next() % 1_000_000) / 10),
          y: micrometers((next() % 1_000_000) / 10),
        })),
      ],
    },
  }
}

describe('useShapesLink', () => {
  it('has no value for no shapes', () => {
    const { result } = renderHook(() => useShapesLink([]))

    expect(result.current).toEqual({ value: undefined, notice: null, pending: false })
  })

  it('compresses the shapes as they change, leaving a value out until its own is made', async () => {
    const one = [box('a')]
    const two = [box('a'), box('b', 20)]
    const { result, rerender } = renderHook(
      ({ shapes }: { readonly shapes: readonly GeometricAnnotationFeature[] }) =>
        useShapesLink(shapes),
      { initialProps: { shapes: one } },
    )

    // Not held over from other shapes, and said to be on its way.
    expect(result.current).toEqual({ value: undefined, notice: null, pending: true })
    await waitFor(() => {
      expect(result.current.value).toBeDefined()
    })
    expect(result.current.pending).toBe(false)
    const first = result.current.value ?? ''
    expect((await decodeShapesLink(first)).shapes).toHaveLength(1)

    rerender({ shapes: two })
    expect(result.current.value).toBeUndefined()
    expect(result.current.pending).toBe(true)
    await waitFor(() => {
      expect(result.current.value).not.toBe(first)
      expect(result.current.value).toBeDefined()
    })
    expect(result.current.pending).toBe(false)
    expect((await decodeShapesLink(result.current.value ?? '')).shapes).toHaveLength(2)

    // None left: no value at once, and not the last shapes'.
    rerender({ shapes: [] })
    expect(result.current).toEqual({ value: undefined, notice: null, pending: false })
  })

  it('leaves shapes out that are too large for the link, and says how many', async () => {
    const shapes = [crowded(), box('b')]
    const { result } = renderHook(() => useShapesLink(shapes))

    await waitFor(() => {
      expect(result.current.notice).toBe(
        '2 shapes are too large for the link; export them as GeoJSON.',
      )
    })
    expect(result.current.value).toBeUndefined()
    expect(result.current.pending).toBe(false)
  })
})
