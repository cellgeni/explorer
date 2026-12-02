import {
  isTileRasterReleased,
  onTileRasterRelease,
  type TileRaster,
  type TileRasterStyle,
  type TileSamplesRaster,
} from '../data/tileRaster'
import { numericPixelsToRgba } from '../zarr/omeZarrPixels'

// A tile as the 2D canvas draws it, where the GPU compositor cannot
// (src/rendering/gpuTileCompositor.ts): an RGB tile as it is, a tile of
// samples windowed and coloured on the main thread into a canvas, kept for
// the style it was made in until another is asked for or the tile is
// released.

type WindowedImage = HTMLCanvasElement | OffscreenCanvas

const windowedImages = new Map<
  TileSamplesRaster,
  { readonly key: string; readonly image: WindowedImage }
>()

onTileRasterRelease((raster) => {
  if (raster.kind === 'samples') {
    dropWindowedImage(raster)
  }
})

// The image to draw, or null for a tile left out, a tile of samples drawn
// with no window, or where no 2D canvas can be made.
export function tileRasterImage(
  raster: TileRaster,
  style: Omit<TileRasterStyle, 'window'> & Partial<Pick<TileRasterStyle, 'window'>>,
): CanvasImageSource | null {
  if (raster.kind === 'bitmap') {
    return raster.bitmap
  }

  if (raster.kind === 'empty' || style.window === undefined) {
    return null
  }

  const key = [
    style.window.lo,
    style.window.hi,
    ...style.color,
    style.alphaFromIntensity ? 'alpha' : 'opaque',
  ].join(':')
  const known = windowedImages.get(raster)

  if (known?.key === key) {
    return known.image
  }

  dropWindowedImage(raster)
  const image = windowedImage(raster, { ...style, window: style.window })

  if (image !== null && !isTileRasterReleased(raster)) {
    windowedImages.set(raster, { key, image })
  }

  return image
}

function windowedImage(
  raster: TileSamplesRaster,
  style: TileRasterStyle,
): WindowedImage | null {
  const canvas =
    typeof OffscreenCanvas === 'undefined'
      ? Object.assign(document.createElement('canvas'), {
          width: raster.width,
          height: raster.height,
        })
      : new OffscreenCanvas(raster.width, raster.height)
  const context = canvas.getContext('2d') as
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null

  if (context === null) {
    return null
  }

  const { rgba } = numericPixelsToRgba(raster.samples, raster.width, raster.height, {
    displayWindow: style.window,
    color: style.color,
    alphaFromIntensity: style.alphaFromIntensity,
  })
  const imageData = context.createImageData(raster.width, raster.height)
  imageData.data.set(rgba)
  context.putImageData(imageData, 0, 0)
  return canvas
}

function dropWindowedImage(raster: TileSamplesRaster): void {
  const known = windowedImages.get(raster)

  if (known === undefined) {
    return
  }

  windowedImages.delete(raster)
  // Frees the canvas's pixels now rather than when it is collected.
  known.image.width = 0
  known.image.height = 0
}
