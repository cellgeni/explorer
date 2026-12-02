import type { DisplayWindow } from '../codecs/jpeg2000'
import type { ImageFramePlacement } from '../data/coords'
import type { ReadyTile } from '../tiff/tileCache'

// What the image canvases draw, shared by the GPU compositor and the 2D
// canvas one (src/rendering/morphologyCanvas.ts).

const MAX_UNFILTERED_TILE_SHRINK = 2

export interface CssViewportSize {
  readonly width: number
  readonly height: number
}

// One channel's tiles, and how they are shown. Tiles hold samples as
// decoded; the window and colour are applied as they are drawn (B1).
export interface MorphologyChannelTileBatch {
  readonly color: readonly [number, number, number]
  readonly opacity: number
  // The window samples are drawn in; tiles of samples are left out without
  // one. RGB tiles are drawn as stored.
  readonly window?: DisplayWindow
  // Alpha follows the windowed value, so dark pixels show what lies under
  // them; false draws the tiles opaque.
  readonly alphaFromIntensity: boolean
  readonly tiles: readonly ReadyTile[]
  // The loader's placement; tile bounds are in its frame.
  readonly placement?: ImageFramePlacement
}

// Default smoothing samples a few source pixels per device pixel, so a tile
// shrunk more than 2x loses whatever falls between them: the minimap of a
// single-level image kept 2 of 11 grid lines and read as a zoomed-in crop.
// 'high' filters through mipmaps instead. Tiles drawn larger keep the
// default filter. The target is in CSS pixels.
export function tileSmoothingQuality(
  tile: Pick<ReadyTile, 'sourceWidth' | 'sourceHeight'>,
  target: { readonly width: number; readonly height: number },
  pixelRatio = 1,
): ImageSmoothingQuality {
  const maxShrink = MAX_UNFILTERED_TILE_SHRINK * pixelRatio

  return target.width * maxShrink < tile.sourceWidth ||
    target.height * maxShrink < tile.sourceHeight
    ? 'high'
    : 'low'
}
