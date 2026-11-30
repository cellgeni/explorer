import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ImagePyramidPlane } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { PanelPlane } from './linkedSectionsModel'
import { panelImagePlane, usePanelPlane } from './usePanelPlane'

// An image of 5 planes and 3 time points at (2, 0), whose planes open on
// request.
function stackImage(
  zPlane = 2,
  timePoint = 0,
  openPlane = vi.fn((plane: ImagePyramidPlane): Promise<MorphologyImage> =>
    Promise.resolve(stackImage(plane.z ?? zPlane, plane.t ?? timePoint)),
  ),
): MorphologyImage {
  return {
    url: `https://example.test/stack.ome.tif#z=${zPlane.toString()}`,
    zStack: { sizeZ: 5, zPlane },
    timeSeries: { sizeT: 3, timePoint },
    openPlane,
  } as unknown as MorphologyImage
}

describe('panelImagePlane', () => {
  const image = stackImage()

  it('is null for the image’s own plane, or one it has no axis for', () => {
    expect(panelImagePlane(image, null)).toBeNull()
    expect(panelImagePlane(image, { z: 2, t: 0 })).toBeNull()
    expect(panelImagePlane(image, { p: 3 })).toBeNull()
  })

  it('keeps each axis within the image', () => {
    expect(panelImagePlane(image, { z: 9 })).toEqual({ z: 4 })
    expect(panelImagePlane(image, { z: -1, t: 2 })).toEqual({ z: 0, t: 2 })
  })
})

describe('usePanelPlane', () => {
  it('opens the plane asked for, showing the image until it opens', async () => {
    const image = stackImage()
    const { result, rerender } = renderHook(
      ({ plane }: { readonly plane: PanelPlane | null }) => usePanelPlane(image, plane),
      { initialProps: { plane: null as PanelPlane | null } },
    )

    expect(result.current).toEqual({ image, requested: null, error: null })

    rerender({ plane: { z: 4 } })
    expect(result.current.image).toBe(image)
    expect(result.current.requested).toEqual({ z: 4 })

    await waitFor(() => {
      expect(result.current.requested).toBeNull()
    })
    expect(result.current.image?.zStack?.zPlane).toBe(4)
    expect(image.openPlane).toHaveBeenCalledWith({ z: 4 }, expect.any(AbortSignal))

    // Back at the image's own plane, the image it read.
    rerender({ plane: { z: 2 } })
    expect(result.current.image).toBe(image)
  })

  it('keeps the plane shown and says why when another cannot open', async () => {
    const openPlane = vi.fn(() => Promise.reject(new Error('No such plane')))
    const image = stackImage(2, 0, openPlane)
    const { result } = renderHook(() => usePanelPlane(image, { t: 1 }))

    await waitFor(() => {
      expect(result.current.error).toBe('No such plane')
    })
    expect(result.current.image).toBe(image)
    expect(result.current.requested).toBeNull()
  })

  it('aborts a plane still opening when another is asked for', async () => {
    const signals: AbortSignal[] = []
    const openPlane = vi.fn((plane: ImagePyramidPlane, signal?: AbortSignal) => {
      if (signal !== undefined) signals.push(signal)
      return plane.z === 1
        ? new Promise<MorphologyImage>(() => {})
        : Promise.resolve(stackImage(plane.z ?? 2))
    })
    const image = stackImage(2, 0, openPlane)
    const { result, rerender } = renderHook(
      ({ plane }: { readonly plane: PanelPlane }) => usePanelPlane(image, plane),
      { initialProps: { plane: { z: 1 } as PanelPlane } },
    )

    act(() => {
      rerender({ plane: { z: 3 } })
    })
    await waitFor(() => {
      expect(result.current.image?.zStack?.zPlane).toBe(3)
    })
    expect(signals[0]?.aborted).toBe(true)
  })
})
