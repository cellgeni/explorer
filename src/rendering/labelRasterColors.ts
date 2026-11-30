import type { Color } from '@deck.gl/core'
import type { LabelRasterChunk } from '../datasets/labelRaster'
import { isFadedCellColor } from './deckLayerColors'

// Colours for a labels element drawn as a raster. A label's colour is looked up
// per distinct label of a chunk into a palette, and the palette fills the
// chunk's pixels, so colouring the cells another way makes a new palette and
// reads no chunk again.

// A colour packed as the 32-bit pixel a canvas holds: 0 is no colour, which
// leaves the pixel unpainted. The bytes are in canvas order whatever the
// platform's endianness.
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1

export function packLabelRasterColor(
  red: number,
  green: number,
  blue: number,
  alpha = 255,
): number {
  return LITTLE_ENDIAN
    ? ((alpha << 24) | (blue << 16) | (green << 8) | red) >>> 0
    : ((red << 24) | (green << 16) | (blue << 8) | alpha) >>> 0
}

// A colour for a label no table row names, kept the same for the id: hues
// step by the golden angle so neighbouring ids differ.
export function labelIdColor(label: number): readonly [number, number, number] {
  const hue = ((label * 137.50776405) % 360) / 60
  const lightness = 0.55
  const chroma = (1 - Math.abs(2 * lightness - 1)) * 0.62
  const x = chroma * (1 - Math.abs((hue % 2) - 1))
  const sector = Math.floor(hue) % 6
  const [red = 0, green = 0, blue = 0] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x],
  ][sector] ?? [0, 0, 0]
  const offset = lightness - chroma / 2

  return [
    Math.round((red + offset) * 255),
    Math.round((green + offset) * 255),
    Math.round((blue + offset) * 255),
  ]
}

// The packed colour of a label's pixels, or 0 for none. `cellId` is the table
// cell the label is, undefined for a label the table has no row for.
export type LabelRasterColorizer = (label: number, cellId: string | undefined) => number

export interface LabelRasterColorSource {
  // The colour a cell's point has: its class, expression or metadata colour.
  readonly cellColor?: (cellId: string) => Color | undefined
  // Wins over `cellColor`; 'hidden' leaves the cell's pixels unpainted (the
  // Python console's layers).
  readonly cellOverride?: (cellId: string) => Color | 'hidden' | undefined
}

// Pixels take their cell's colour as outline fills do: its colour with the
// layer's opacity (the canvas's), not the colour's own alpha, which only
// marks cells faded back. A cell faded back, such as one of a class that is
// hidden, is not painted. A label with no row has a colour of its own.
export function createLabelRasterColorizer(
  source: LabelRasterColorSource,
): LabelRasterColorizer {
  return (label, cellId) => {
    if (cellId === undefined) {
      const [red, green, blue] = labelIdColor(label)
      return packLabelRasterColor(red, green, blue)
    }

    const override = source.cellOverride?.(cellId)

    if (override === 'hidden') {
      return 0
    }

    const color = override ?? source.cellColor?.(cellId)

    if (color === undefined || isFadedCellColor(color)) {
      return 0
    }

    return packLabelRasterColor(color[0] ?? 0, color[1] ?? 0, color[2] ?? 0)
  }
}

// Each label of the chunk's colour, by slot: slot 0, background, has none.
export function labelRasterPalette(
  chunk: Pick<LabelRasterChunk, 'labels'>,
  cellIdOf: (label: number) => string | undefined,
  colorize: LabelRasterColorizer,
): Uint32Array {
  const palette = new Uint32Array(chunk.labels.length + 1)

  for (let index = 0; index < chunk.labels.length; index += 1) {
    const label = chunk.labels[index] ?? 0
    palette[index + 1] = colorize(label, cellIdOf(label))
  }

  return palette
}

// Fills `output` (width x height pixels, row by row) with the palette colours
// of a window of the chunk.
export function fillLabelRasterPixels(
  chunk: Pick<LabelRasterChunk, 'slots' | 'width'>,
  palette: Uint32Array,
  window: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  },
  output: Uint32Array,
): void {
  for (let row = 0; row < window.height; row += 1) {
    const source = (window.y + row) * chunk.width + window.x
    const target = row * window.width

    for (let column = 0; column < window.width; column += 1) {
      output[target + column] = palette[chunk.slots[source + column] ?? 0] ?? 0
    }
  }
}
