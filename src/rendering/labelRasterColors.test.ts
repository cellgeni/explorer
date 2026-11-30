import { describe, expect, it, vi } from 'vitest'
import { packLabelIds } from '../datasets/spatialDataLabelIds'
import {
  createLabelRasterColorizer,
  fillLabelRasterPixels,
  labelIdColor,
  labelRasterPalette,
  packLabelRasterColor,
} from './labelRasterColors'

// What a canvas holds for a pixel, in its byte order.
function bytesOf(packed: number): number[] {
  return Array.from(new Uint8Array(new Uint32Array([packed]).buffer))
}

describe('createLabelRasterColorizer', () => {
  it("paints a cell's pixels in the colour its point has, opaque", () => {
    const colorize = createLabelRasterColorizer({
      cellColor: (cellId) => (cellId === 'cell-a' ? [10, 20, 30, 140] : undefined),
    })

    expect(bytesOf(colorize(7, 'cell-a'))).toEqual([10, 20, 30, 255])
  })

  it('leaves out cells faded back, such as the cells of a hidden class', () => {
    const colorize = createLabelRasterColorizer({
      // The colour of a cell in no shown class: faded, near transparent.
      cellColor: () => [72, 68, 58, 16],
    })

    expect(colorize(7, 'cell-a')).toBe(0)
  })

  it('leaves out a cell the table has a row for but no point is drawn for', () => {
    expect(createLabelRasterColorizer({ cellColor: () => undefined })(7, 'cell-a')).toBe(
      0,
    )
  })

  it("gives a label no table row names a colour of its own, whatever the cells' colours", () => {
    const cellColor = vi.fn(() => [1, 2, 3, 255] as [number, number, number, number])
    const colorize = createLabelRasterColorizer({ cellColor })
    const [red, green, blue] = labelIdColor(7)

    expect(bytesOf(colorize(7, undefined))).toEqual([red, green, blue, 255])
    expect(cellColor).not.toHaveBeenCalled()
    // The same each time, and not the same as its neighbour's.
    expect(colorize(7, undefined)).toBe(colorize(7, undefined))
    expect(colorize(7, undefined)).not.toBe(colorize(8, undefined))
  })

  it("lets an override's colour win, and hide a cell's pixels", () => {
    const colorize = createLabelRasterColorizer({
      cellColor: () => [10, 20, 30, 255],
      cellOverride: (cellId) =>
        cellId === 'hidden' ? 'hidden' : cellId === 'red' ? [255, 0, 0, 255] : undefined,
    })

    expect(colorize(1, 'hidden')).toBe(0)
    expect(bytesOf(colorize(2, 'red'))).toEqual([255, 0, 0, 255])
    expect(bytesOf(colorize(3, 'other'))).toEqual([10, 20, 30, 255])
  })
})

describe('packLabelRasterColor', () => {
  it('packs the bytes a canvas reads as red, green, blue, alpha', () => {
    expect(bytesOf(packLabelRasterColor(1, 2, 3, 4))).toEqual([1, 2, 3, 4])
    expect(bytesOf(packLabelRasterColor(255, 255, 255))).toEqual([255, 255, 255, 255])
  })

  it('keeps a black pixel apart from none', () => {
    expect(packLabelRasterColor(0, 0, 0)).not.toBe(0)
  })
})

describe('labelRasterPalette and fillLabelRasterPixels', () => {
  // 4 x 2: 7 7 0 9 / 7 0 9 9
  const chunk = packLabelIds([7, 7, 0, 9, 7, 0, 9, 9], 4, 2)

  it('colours each label once and paints pixels from the palette', () => {
    const colorize = vi.fn((label: number, cellId: string | undefined) =>
      packLabelRasterColor(label, cellId === undefined ? 0 : 100, 0),
    )
    const palette = labelRasterPalette(
      chunk,
      (label) => (label === 7 ? 'cell-seven' : undefined),
      colorize,
    )

    expect(colorize).toHaveBeenCalledTimes(2)
    expect(palette).toHaveLength(3)
    expect(palette[0]).toBe(0)

    const pixels = new Uint32Array(8)
    fillLabelRasterPixels(chunk, palette, { x: 0, y: 0, width: 4, height: 2 }, pixels)

    expect(Array.from(pixels)).toEqual([
      palette[1],
      palette[1],
      0,
      palette[2],
      palette[1],
      0,
      palette[2],
      palette[2],
    ])
    expect(bytesOf(pixels[0] ?? 0)).toEqual([7, 100, 0, 255])
    expect(bytesOf(pixels[3] ?? 0)).toEqual([9, 0, 0, 255])
  })

  it('paints a window of the chunk', () => {
    const palette = Uint32Array.from([0, 11, 22])
    const pixels = new Uint32Array(2)

    fillLabelRasterPixels(chunk, palette, { x: 2, y: 1, width: 2, height: 1 }, pixels)

    expect(Array.from(pixels)).toEqual([22, 22])
  })
})
