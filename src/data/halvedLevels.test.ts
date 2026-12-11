import { describe, expect, it } from 'vitest'
import { halvedLevelSizes, halveRows } from './halvedLevels'

describe('halvedLevelSizes', () => {
  it('halves the image, rounding up, until a level fits in one tile', () => {
    expect(halvedLevelSizes(25_371, 35_053, 512)).toEqual([
      { width: 25_371, height: 35_053 },
      { width: 12_686, height: 17_527 },
      { width: 6343, height: 8764 },
      { width: 3172, height: 4382 },
      { width: 1586, height: 2191 },
      { width: 793, height: 1096 },
      { width: 397, height: 548 },
      { width: 199, height: 274 },
    ])
  })

  it('gives an image that fits in a tile no reduced level', () => {
    expect(halvedLevelSizes(512, 300, 512)).toEqual([{ width: 512, height: 300 }])
  })
})

describe('halveRows', () => {
  it('averages each 2 × 2 block, rounding, an odd last column and row standing for both', () => {
    // 3 × 3 grey: the right column and bottom row pair with themselves.
    const source = Uint8Array.from([1, 2, 10, 3, 5, 20, 100, 101, 250])

    expect(
      Array.from(
        halveRows({ source, width: 3, height: 3, samplesPerPixel: 1, sampleBytes: 1 }),
      ),
    ).toEqual([
      // (1 + 2 + 3 + 5) / 4 = 2.75; (10 + 10 + 20 + 20) / 4 = 15
      3, 15,
      // (100 + 101 + 100 + 101) / 4 = 100.5; 250
      101, 250,
    ])
  })

  it('averages each sample of interleaved colour pixels on its own', () => {
    // 2 × 2 RGB.
    const source = Uint8Array.from([0, 100, 200, 4, 100, 200, 8, 100, 200, 12, 104, 201])

    expect(
      Array.from(
        halveRows({ source, width: 2, height: 2, samplesPerPixel: 3, sampleBytes: 1 }),
      ),
    ).toEqual([6, 101, 200])
  })

  it('reads and writes 16-bit samples little-endian', () => {
    const values = Uint16Array.from([1000, 3000, 65_535, 65_533])
    const source = new Uint8Array(8)
    const view = new DataView(source.buffer)

    values.forEach((value, index) => view.setUint16(index * 2, value, true))

    const half = halveRows({
      source,
      width: 2,
      height: 2,
      samplesPerPixel: 1,
      sampleBytes: 2,
    })

    expect(new DataView(half.buffer).getUint16(0, true)).toBe(33_767)
  })
})
