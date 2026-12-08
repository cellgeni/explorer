import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlotScatterResult } from './plotScatter'
import { useScatterPicture } from './useScatterPicture'

// One bin filled in a 2 x 2 grid.
function result(x = 'CD3E'): PlotScatterResult {
  return {
    x,
    y: 'CD8A',
    scale: 'stored',
    columns: 2,
    rows: 2,
    xRange: { low: 0, high: 1 },
    yRange: { low: 0, high: 1 },
    counts: Uint32Array.from([1, 0, 0, 0]),
    colours: Uint8Array.from([255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    maxCount: 1,
    cells: 1,
    nonFinite: 0,
    groups: [{ cells: 1, sumX: 0, sumY: 0 }],
  }
}

describe('gene against gene picture', () => {
  let urls = 0

  beforeEach(() => {
    urls = 0
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,AA==',
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      setTimeout(() => {
        callback(new Blob(['png'], { type: 'image/png' }))
      }, 0)
    })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      urls += 1
      return `blob:picture-${urls.toString()}`
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('gives the panel a blob: URL, as the build refuses data: images, and the files a data: URL', async () => {
    const scatter = result()
    const { result: picture } = renderHook(() => useScatterPicture(scatter))

    await waitFor(() => {
      expect(picture.current).not.toBeNull()
    })
    expect(picture.current?.screenImage).toMatch(/^blob:/)
    expect(picture.current?.image).toMatch(/^data:image\/png;base64,/)
  })

  it('revokes the blob: URL when the answer changes or the panel closes, and never shows a revoked one', async () => {
    const props: { scatter: PlotScatterResult | null } = { scatter: result('CD3E') }
    const {
      result: picture,
      rerender,
      unmount,
    } = renderHook(
      ({ scatter }: { scatter: PlotScatterResult | null }) => useScatterPicture(scatter),
      { initialProps: props },
    )
    await waitFor(() => {
      expect(picture.current?.screenImage).toBe('blob:picture-1')
    })

    rerender({ scatter: result('MS4A1') })
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture-1')
    expect(picture.current).toBeNull()
    await waitFor(() => {
      expect(picture.current?.screenImage).toBe('blob:picture-2')
    })

    rerender({ scatter: null })
    expect(picture.current).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture-2')
    unmount()
  })

  it('draws nothing where no canvas can', () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
    const scatter = result()
    const { result: picture } = renderHook(() => useScatterPicture(scatter))

    expect(picture.current).toBeNull()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})
