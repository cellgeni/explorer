import { afterEach, describe, expect, it, vi } from 'vitest'
import { releaseTileRaster, type TileRaster } from '../data/tileRaster'
import { tileRasterImage } from './tileRasterImage'

// jsdom has no 2D canvas: each canvas made gets a context that keeps the
// pixels put into it.
function mockCanvases(): Uint8ClampedArray[] {
  const put: Uint8ClampedArray[] = []

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        createImageData: (width: number, height: number) => ({
          width,
          height,
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData: (imageData: { readonly data: Uint8ClampedArray }) => {
          put.push(imageData.data)
        },
      }) as unknown as CanvasRenderingContext2D,
  )

  return put
}

function samples(values: readonly number[]): TileRaster {
  return {
    kind: 'samples',
    samples: new Uint16Array(values),
    width: values.length,
    height: 1,
    lo: 0,
    hi: 1,
  }
}

describe('tileRasterImage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('draws an RGB tile as decoded, and leaves out an empty one', () => {
    const bitmap = {} as ImageBitmap
    const style = { color: [255, 0, 0] as const, alphaFromIntensity: true }

    expect(tileRasterImage({ kind: 'bitmap', bitmap, width: 1, height: 1 }, style)).toBe(
      bitmap,
    )
    expect(tileRasterImage({ kind: 'empty', width: 1, height: 1 }, style)).toBeNull()
  })

  it('leaves out a tile of samples drawn without a window', () => {
    mockCanvases()

    expect(
      tileRasterImage(samples([1, 2]), { color: [255, 0, 0], alphaFromIntensity: true }),
    ).toBeNull()
  })

  it('windows and colours a tile of samples as the decode workers did', () => {
    const put = mockCanvases()

    const image = tileRasterImage(samples([100, 300, 500]), {
      window: { lo: 100, hi: 500 },
      color: [255, 128, 0],
      alphaFromIntensity: true,
    })

    expect(image).toBeInstanceOf(HTMLCanvasElement)
    expect([...(put[0] ?? [])]).toEqual([0, 0, 0, 0, 128, 64, 0, 128, 255, 128, 0, 255])
  })

  it('keeps the windowed image for its style, and makes another for a new one', () => {
    const put = mockCanvases()
    const raster = samples([100, 300, 500])
    const red = { color: [255, 0, 0] as const, alphaFromIntensity: false }
    const first = tileRasterImage(raster, { ...red, window: { lo: 0, hi: 500 } })

    expect(tileRasterImage(raster, { ...red, window: { lo: 0, hi: 500 } })).toBe(first)
    expect(put).toHaveLength(1)

    const second = tileRasterImage(raster, { ...red, window: { lo: 100, hi: 300 } })

    expect(second).not.toBe(first)
    expect(put).toHaveLength(2)
    // The image of the old style is freed.
    expect((first as HTMLCanvasElement).width).toBe(0)

    releaseTileRaster(raster)
    expect((second as HTMLCanvasElement).width).toBe(0)
  })
})
