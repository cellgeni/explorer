import { describe, expect, it } from 'vitest'
import type { ImagePyramidPixelArray } from '../data/imagePyramid'
import {
  isSupportedPixelArray,
  newPixelArray,
  numericPixelsToRgba,
} from './omeZarrPixels'

// One entry per data type the tile and volume paths draw from.
const pixelTypes: ReadonlyArray<
  readonly [string, (values: readonly number[]) => ImagePyramidPixelArray]
> = [
  ['Uint8Array', (values) => Uint8Array.from(values)],
  ['Uint16Array', (values) => Uint16Array.from(values)],
  ['Int8Array', (values) => Int8Array.from(values)],
  ['Int16Array', (values) => Int16Array.from(values)],
  ['Int32Array', (values) => Int32Array.from(values)],
  ['Uint32Array', (values) => Uint32Array.from(values)],
  ['Float32Array', (values) => Float32Array.from(values)],
  ['Float64Array', (values) => Float64Array.from(values)],
]

// Grey RGBA bytes (alpha 255) for each intensity.
function grey(...values: readonly number[]): number[] {
  return values.flatMap((value) => [value, value, value, 255])
}

describe('newPixelArray', () => {
  it.each(pixelTypes)('makes a zeroed %s of the same type', (_name, make) => {
    const source = make([1, 2, 3])
    const result = newPixelArray(source, 5)

    expect(result.constructor).toBe(source.constructor)
    expect(result.BYTES_PER_ELEMENT).toBe(source.BYTES_PER_ELEMENT)
    expect(Array.from(result)).toEqual([0, 0, 0, 0, 0])
    // A new buffer, so writing the copy never changes the decoded chunk.
    expect(result.buffer).not.toBe(source.buffer)
    expect(Array.from(source)).toEqual([1, 2, 3])
  })

  it('takes the length from the argument, not the source', () => {
    const source = new Uint16Array([7, 8, 9, 10])

    expect(newPixelArray(source, 2)).toHaveLength(2)
    expect(newPixelArray(source, 9)).toHaveLength(9)
    expect(newPixelArray(source, 0)).toHaveLength(0)
  })

  it('makes an empty array from an empty source', () => {
    const result = newPixelArray(new Int16Array(0), 3)

    expect(result).toBeInstanceOf(Int16Array)
    expect(Array.from(result)).toEqual([0, 0, 0])
  })

  it('falls back to Float64Array for a type outside the supported set', () => {
    // Callers check isSupportedPixelArray first; the fallback only has to stay safe.
    const clamped = new Uint8ClampedArray(2) as unknown as ImagePyramidPixelArray
    const big = new BigInt64Array(2) as unknown as ImagePyramidPixelArray

    for (const source of [clamped, big]) {
      const result = newPixelArray(source, 3)

      expect(result).toBeInstanceOf(Float64Array)
      expect(Array.from(result)).toEqual([0, 0, 0])
    }
  })
})

describe('isSupportedPixelArray', () => {
  it.each(pixelTypes)('accepts a %s', (_name, make) => {
    expect(isSupportedPixelArray(make([1, 2]))).toBe(true)
    expect(isSupportedPixelArray(make([]))).toBe(true)
  })

  it.each([
    ['a Uint8ClampedArray', new Uint8ClampedArray(2)],
    ['a BigInt64Array', new BigInt64Array(2)],
    ['a BigUint64Array', new BigUint64Array(2)],
    ['a plain number array', [1, 2, 3]],
    ['an ArrayBuffer', new ArrayBuffer(4)],
    ['a DataView', new DataView(new ArrayBuffer(4))],
    ['an array-like object', { length: 2, 0: 1, 1: 2 }],
    ['a number', 3],
    ['a string', 'abc'],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s', (_name, value) => {
    expect(isSupportedPixelArray(value)).toBe(false)
  })
})

describe('numericPixelsToRgba', () => {
  it.each(pixelTypes)('maps a %s through the display window', (_name, make) => {
    const result = numericPixelsToRgba(make([0, 10, 20]), 3, 1, {
      displayWindow: { lo: 0, hi: 20 },
    })

    // 10 / 20 * 255 = 127.5 rounds up.
    expect(Array.from(result.rgba)).toEqual(grey(0, 128, 255))
    expect(result.lo).toBe(0)
    expect(result.hi).toBe(20)
  })

  it('returns a clamped byte array of width * height * 4', () => {
    const result = numericPixelsToRgba(new Uint8Array(6), 3, 2, {
      displayWindow: { lo: 0, hi: 255 },
    })

    expect(result.rgba).toBeInstanceOf(Uint8ClampedArray)
    expect(result.rgba).toHaveLength(3 * 2 * 4)
  })

  it('scales linearly and rounds each intensity to the nearest byte', () => {
    const result = numericPixelsToRgba(new Uint8Array([0, 50, 100, 150, 200]), 5, 1, {
      displayWindow: { lo: 0, hi: 200 },
    })

    // 63.75, 127.5 and 191.25 round to 64, 128 and 191.
    expect(Array.from(result.rgba)).toEqual(grey(0, 64, 128, 191, 255))
  })

  it('clamps pixels below the window to black and above it to white', () => {
    const result = numericPixelsToRgba(new Uint16Array([0, 100, 150, 200, 300]), 5, 1, {
      displayWindow: { lo: 100, hi: 200 },
    })

    expect(Array.from(result.rgba)).toEqual(grey(0, 0, 128, 255, 255))
  })

  it('handles negative values in a signed window', () => {
    const result = numericPixelsToRgba(
      new Int16Array([-300, -100, -50, 0, 50, 100, 300]),
      7,
      1,
      { displayWindow: { lo: -100, hi: 100 } },
    )

    expect(Array.from(result.rgba)).toEqual(grey(0, 0, 64, 128, 191, 255, 255))
  })

  it('handles fractional float values in a unit window', () => {
    const result = numericPixelsToRgba(new Float32Array([-1, 0, 0.25, 0.5, 1, 2]), 6, 1, {
      displayWindow: { lo: 0, hi: 1 },
    })

    expect(Array.from(result.rgba)).toEqual(grey(0, 0, 64, 128, 255, 255))
  })

  it('keeps a zero-width window from dividing by zero', () => {
    const result = numericPixelsToRgba(new Uint8Array([4, 5, 6]), 3, 1, {
      displayWindow: { lo: 5, hi: 5 },
    })

    // Anything above the single level is white, the level and below is black.
    expect(Array.from(result.rgba)).toEqual(grey(0, 0, 255))
    expect(result.lo).toBe(5)
    expect(result.hi).toBe(5)
  })

  it('lays pixels out in row-major order, four bytes each', () => {
    const result = numericPixelsToRgba(new Uint8Array([0, 255, 255, 0, 0, 255]), 3, 2, {
      displayWindow: { lo: 0, hi: 255 },
    })

    expect(Array.from(result.rgba)).toEqual(grey(0, 255, 255, 0, 0, 255))
  })

  describe('colour', () => {
    const pixels = new Uint8Array([0, 128, 255])
    const displayWindow = { lo: 0, hi: 255 }

    it('scales each channel of the colour by the intensity', () => {
      const result = numericPixelsToRgba(pixels, 3, 1, {
        displayWindow,
        color: [255, 128, 0],
      })

      // At 128: 255 * 128 / 255 = 128, 128 * 128 / 255 = 64.25 rounds to 64.
      expect(Array.from(result.rgba)).toEqual([
        ...[0, 0, 0, 255],
        ...[128, 64, 0, 255],
        ...[255, 128, 0, 255],
      ])
    })

    it('keeps alpha opaque unless alphaFromIntensity is true', () => {
      const color = [10, 20, 30] as const

      for (const options of [{}, { alphaFromIntensity: false }]) {
        const result = numericPixelsToRgba(pixels, 3, 1, {
          displayWindow,
          color,
          ...options,
        })

        const alphas = Array.from(result.rgba).filter((_v, i) => i % 4 === 3)

        expect(alphas).toEqual([255, 255, 255])
      }
    })

    it('takes alpha from the intensity when alphaFromIntensity is true', () => {
      const result = numericPixelsToRgba(pixels, 3, 1, {
        displayWindow,
        color: [255, 0, 255],
        alphaFromIntensity: true,
      })

      expect(Array.from(result.rgba)).toEqual([
        ...[0, 0, 0, 0],
        ...[128, 0, 128, 128],
        ...[255, 0, 255, 255],
      ])
    })

    it('ignores alphaFromIntensity for an uncoloured grey tile', () => {
      const result = numericPixelsToRgba(pixels, 3, 1, {
        displayWindow,
        alphaFromIntensity: true,
      })

      expect(Array.from(result.rgba)).toEqual(grey(0, 128, 255))
    })

    it('tints the clamped intensity, not the raw pixel', () => {
      const result = numericPixelsToRgba(new Uint16Array([0, 1000]), 2, 1, {
        displayWindow: { lo: 0, hi: 100 },
        color: [10, 20, 30],
      })

      expect(Array.from(result.rgba)).toEqual([...[0, 0, 0, 255], ...[10, 20, 30, 255]])
    })
  })

  describe('automatic window', () => {
    it('uses the 2nd and 98th percentiles of the pixels', () => {
      const pixels = Uint8Array.from({ length: 100 }, (_v, i) => i)
      const result = numericPixelsToRgba(pixels, 10, 10, {})
      const bytes = Array.from(result.rgba)

      expect(result.lo).toBe(2)
      expect(result.hi).toBe(98)
      // 0 and 2 sit at or below lo, 50 is halfway (48 / 96), 98 and 99 are at or above hi.
      expect(bytes.slice(0, 4)).toEqual([0, 0, 0, 255])
      expect(bytes.slice(2 * 4, 2 * 4 + 4)).toEqual([0, 0, 0, 255])
      expect(bytes.slice(50 * 4, 50 * 4 + 4)).toEqual([128, 128, 128, 255])
      expect(bytes.slice(98 * 4, 98 * 4 + 4)).toEqual([255, 255, 255, 255])
      expect(bytes.slice(99 * 4, 99 * 4 + 4)).toEqual([255, 255, 255, 255])
    })

    it('sorts the sample, so the window does not depend on pixel order', () => {
      const ascending = Uint8Array.from({ length: 100 }, (_v, i) => i)
      const descending = Uint8Array.from({ length: 100 }, (_v, i) => 99 - i)
      const forward = numericPixelsToRgba(ascending, 10, 10, {})
      const backward = numericPixelsToRgba(descending, 10, 10, {})

      expect([backward.lo, backward.hi]).toEqual([forward.lo, forward.hi])
      // Pixel 0 holds 99 (white) and pixel 49 holds 50 (mid grey).
      expect(Array.from(backward.rgba.slice(0, 4))).toEqual([255, 255, 255, 255])
      expect(Array.from(backward.rgba.slice(49 * 4, 49 * 4 + 4))).toEqual([
        128, 128, 128, 255,
      ])
    })

    it('reads the window from a sample of about 10,000 pixels on large tiles', () => {
      // 30,000 pixels means every third one is sampled. The sampled pixels hold 0..9,999;
      // the others hold 65,535 and would pull the window to 65,535 if they were read.
      const pixels = Uint16Array.from({ length: 30_000 }, (_v, i) =>
        i % 3 === 0 ? i / 3 : 65_535,
      )
      const result = numericPixelsToRgba(pixels, 300, 100, {})

      expect(result.lo).toBe(200)
      expect(result.hi).toBe(9_800)
    })

    it('widens a flat window by one so a constant tile is black', () => {
      const result = numericPixelsToRgba(new Uint16Array(16).fill(7), 4, 4, {})

      expect(result.lo).toBe(7)
      expect(result.hi).toBe(8)
      expect(Array.from(result.rgba)).toEqual(grey(...new Array<number>(16).fill(0)))
    })

    it('widens the window of a single-pixel tile', () => {
      const result = numericPixelsToRgba(new Uint8Array([42]), 1, 1, {})

      expect(result.lo).toBe(42)
      expect(result.hi).toBe(43)
      expect(Array.from(result.rgba)).toEqual([0, 0, 0, 255])
    })

    it('widens the window when the percentiles meet', () => {
      // 98 of the 100 pixels share one value, so both percentiles land on it.
      const pixels = new Float32Array(100).fill(3)
      pixels[0] = 0
      pixels[99] = 9
      const result = numericPixelsToRgba(pixels, 10, 10, {})

      expect(result.lo).toBe(3)
      expect(result.hi).toBe(4)
      expect(Array.from(result.rgba.slice(0, 4))).toEqual([0, 0, 0, 255])
      expect(Array.from(result.rgba.slice(99 * 4, 99 * 4 + 4))).toEqual([
        255, 255, 255, 255,
      ])
    })

    it('leaves NaN and infinite pixels out of the window', () => {
      // A float image's masked pixels; NaN made the sort's order undefined and
      // the window NaN, so the whole tile drew black.
      const pixels = new Float32Array([Number.NaN, 0, 1, 2, 3, 4, Infinity, -Infinity])
      const result = numericPixelsToRgba(pixels, 8, 1, {})

      expect(result.lo).toBe(0)
      expect(result.hi).toBe(4)
      expect(result.rgba[2 * 4]).toBe(64)
      expect(result.rgba[5 * 4]).toBe(255)

      expect(
        numericPixelsToRgba(new Float32Array(4).fill(Number.NaN), 2, 2, {}),
      ).toMatchObject({
        lo: 0,
        hi: 1,
      })
    })

    it('computes the window for each data type', () => {
      for (const [, make] of pixelTypes) {
        const result = numericPixelsToRgba(
          make(Array.from({ length: 100 }, (_v, i) => i)),
          10,
          10,
          {},
        )

        expect([result.lo, result.hi]).toEqual([2, 98])
      }
    })

    it('ignores the pixels when a display window is given', () => {
      const pixels = Uint8Array.from({ length: 100 }, (_v, i) => i)
      const result = numericPixelsToRgba(pixels, 10, 10, {
        displayWindow: { lo: 0, hi: 99 },
      })

      expect(result.lo).toBe(0)
      expect(result.hi).toBe(99)
      expect(Array.from(result.rgba.slice(2 * 4, 2 * 4 + 4))).toEqual([5, 5, 5, 255])
    })
  })

  describe('empty and mismatched sizes', () => {
    it('returns the default 0..1 window for an empty tile', () => {
      const result = numericPixelsToRgba(new Uint8Array(0), 0, 0, {})

      expect(result.rgba).toHaveLength(0)
      expect(result.lo).toBe(0)
      expect(result.hi).toBe(1)
    })

    it('leaves pixels the array does not reach fully transparent', () => {
      const result = numericPixelsToRgba(new Uint8Array(0), 2, 1, {})

      expect(result.lo).toBe(0)
      expect(result.hi).toBe(1)
      expect(Array.from(result.rgba)).toEqual(new Array<number>(8).fill(0))
    })

    it('echoes the display window for an empty tile', () => {
      const result = numericPixelsToRgba(new Float32Array(0), 0, 0, {
        displayWindow: { lo: 5, hi: 9 },
      })

      expect(result.rgba).toHaveLength(0)
      expect(result.lo).toBe(5)
      expect(result.hi).toBe(9)
    })

    it('leaves the tail transparent when there are fewer pixels than width * height', () => {
      const result = numericPixelsToRgba(new Uint8Array([10, 20]), 2, 2, {
        displayWindow: { lo: 0, hi: 20 },
      })

      expect(result.rgba).toHaveLength(16)
      expect(Array.from(result.rgba)).toEqual([
        ...grey(128, 255),
        ...new Array<number>(8).fill(0),
      ])
    })

    it('ignores pixels beyond width * height', () => {
      const result = numericPixelsToRgba(new Uint8Array([0, 255, 255, 255]), 2, 1, {
        displayWindow: { lo: 0, hi: 255 },
      })

      expect(result.rgba).toHaveLength(8)
      expect(Array.from(result.rgba)).toEqual(grey(0, 255))
    })
  })
})
