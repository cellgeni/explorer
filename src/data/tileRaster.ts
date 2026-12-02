import type { DisplayWindow } from '../codecs/jpeg2000'
import { percentileWindow } from '../zarr/omeZarrPixels'
import type { ImagePyramidPixelArray } from './imagePyramid'

// An image tile as decoded, before any window or colour (B1 of the
// 2026-12-02 review): one channel's samples, which the canvas windows and
// colours as it draws, or an RGB tile drawn as stored. A tile is decoded once
// and serves every window and colour its channel is shown in.
export type TileRaster = TileSamplesRaster | TileBitmapRaster | TileEmptyRaster

// One sample a pixel, row by row. 8- and 16-bit unsigned samples are kept as
// they are; other integers and 64-bit floats become 32-bit floats, which the
// GPU reads.
export type TileRasterSamples = Uint8Array | Uint16Array | Float32Array

export interface TileSamplesRaster {
  readonly kind: 'samples'
  readonly samples: TileRasterSamples
  readonly width: number
  readonly height: number
  // The tile's 2nd to 98th percentile: the window of a channel that has none.
  readonly lo: number
  readonly hi: number
}

// RGB or RGBA, drawn as stored (H&E slides).
export interface TileBitmapRaster {
  readonly kind: 'bitmap'
  readonly bitmap: ImageBitmap
  readonly width: number
  readonly height: number
}

// A tile the file leaves out (a TIFF tile of no bytes), drawn transparent.
export interface TileEmptyRaster {
  readonly kind: 'empty'
  readonly width: number
  readonly height: number
}

// How a samples raster is shown.
export interface TileRasterStyle {
  readonly window: DisplayWindow
  readonly color: readonly [number, number, number]
  // Alpha follows the windowed value; otherwise the tile is opaque.
  readonly alphaFromIntensity: boolean
}

// The samples of a decoded tile as a raster, with the tile's own window.
export function tileSamplesRaster(
  pixels: ImagePyramidPixelArray,
  width: number,
  height: number,
): TileSamplesRaster {
  const samples =
    pixels instanceof Uint8Array ||
    pixels instanceof Uint16Array ||
    pixels instanceof Float32Array
      ? pixels
      : Float32Array.from(pixels)
  const { lo, hi } = percentileWindow(samples)

  return { kind: 'samples', samples, width, height, lo, hi }
}

// What the raster holds, in bytes: an RGBA bitmap holds 4 a pixel.
export function tileRasterBytes(raster: TileRaster): number {
  switch (raster.kind) {
    case 'samples':
      return raster.samples.byteLength
    case 'bitmap':
      return raster.width * raster.height * 4
    case 'empty':
      return 0
  }
}

// The buffers a worker transfers with the raster.
export function tileRasterTransfer(raster: TileRaster): Transferable[] {
  switch (raster.kind) {
    case 'samples':
      return [raster.samples.buffer as ArrayBuffer]
    case 'bitmap':
      return [raster.bitmap]
    case 'empty':
      return []
  }
}

type ReleaseListener = (raster: TileRaster) => void

const releaseListeners = new Set<ReleaseListener>()
const released = new WeakSet<TileRaster>()

// Called when a raster is released, so that what was made from it (GPU
// textures, windowed copies) is freed with it. Returns what removes it.
export function onTileRasterRelease(listener: ReleaseListener): () => void {
  releaseListeners.add(listener)
  return () => {
    releaseListeners.delete(listener)
  }
}

// A cache that drops a tile releases its raster: a bitmap is closed, and
// what was made from it is freed.
export function releaseTileRaster(raster: TileRaster): void {
  if (released.has(raster)) return

  released.add(raster)

  if (raster.kind === 'bitmap') {
    raster.bitmap.close()
  }

  for (const listener of releaseListeners) {
    listener(raster)
  }
}

export function isTileRasterReleased(raster: TileRaster): boolean {
  return released.has(raster)
}
