import type { LifTileScan } from './lifMetadata'

// A tile scan stitched into one image (plan 40, M2): each tile placed at its
// stage position, in pixels from the scan's corner, as LAS X's Mosaic Merge
// places them before it blends the overlaps. `FlipX` and `FlipY` mean the
// image axis runs against the stage's, so the tile furthest along the stage
// axis is at the image's start: on Zenodo 19055391's two-tile scan
// (`FlipX="1"`), only that placement matches the file's merged copy.
// `SwapXY` takes stage X along the image's y. Tiles overlap where the stage
// moved less than a tile; they are drawn in order, a later tile over an
// earlier one.

export interface LifMosaic {
  readonly width: number
  readonly height: number
  // Each tile's top-left corner, in the order of the tile dimension.
  readonly tiles: readonly { readonly x: number; readonly y: number }[]
}

// The part of one tile under a window of the mosaic.
export interface LifMosaicPiece {
  readonly tile: number
  // The piece's corner in the tile, and in the window.
  readonly sourceLeft: number
  readonly sourceTop: number
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

// The mosaic of a tile scan of `tileCount` tiles, each `width` × `height`
// pixels of the given size in micrometres. Undefined when the attachment
// does not place every tile, or the pixel size is not known.
export function lifMosaic(options: {
  readonly tileScan: LifTileScan | undefined
  readonly tileCount: number
  readonly width: number
  readonly height: number
  readonly micrometersPerPixel: number | undefined
  readonly micrometersPerPixelY: number | undefined
}): LifMosaic | undefined {
  const { tileScan, tileCount, width, height } = options
  const pixelX = options.micrometersPerPixel
  const pixelY = options.micrometersPerPixelY ?? pixelX

  if (
    tileScan === undefined ||
    tileCount < 2 ||
    tileScan.tiles.length !== tileCount ||
    pixelX === undefined ||
    pixelY === undefined ||
    !(pixelX > 0) ||
    !(pixelY > 0)
  ) {
    return undefined
  }

  // Stage positions along the image's x and y, in micrometres.
  const along = tileScan.tiles.map((tile) =>
    tileScan.swapXY
      ? { x: tile.posY * 1e6, y: tile.posX * 1e6 }
      : { x: tile.posX * 1e6, y: tile.posY * 1e6 },
  )

  if (along.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) {
    return undefined
  }

  const xs = along.map(({ x }) => x)
  const ys = along.map(({ y }) => y)
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ]
  const tiles = along.map(({ x, y }) => ({
    x: Math.round((tileScan.flipX ? maxX - x : x - minX) / pixelX),
    y: Math.round((tileScan.flipY ? maxY - y : y - minY) / pixelY),
  }))

  return {
    width: Math.max(...tiles.map(({ x }) => x)) + width,
    height: Math.max(...tiles.map(({ y }) => y)) + height,
    tiles,
  }
}

// The tiles under a window of the mosaic, in drawing order, each cut to the
// window. Tiles are `tileWidth` × `tileHeight` pixels.
export function lifMosaicPieces(
  mosaic: LifMosaic,
  tileWidth: number,
  tileHeight: number,
  window: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  },
): readonly LifMosaicPiece[] {
  const pieces: LifMosaicPiece[] = []

  mosaic.tiles.forEach(({ x, y }, tile) => {
    const left = Math.max(window.left, x)
    const top = Math.max(window.top, y)
    const right = Math.min(window.left + window.width, x + tileWidth)
    const bottom = Math.min(window.top + window.height, y + tileHeight)

    if (right <= left || bottom <= top) {
      return
    }

    pieces.push({
      tile,
      sourceLeft: left - x,
      sourceTop: top - y,
      left: left - window.left,
      top: top - window.top,
      width: right - left,
      height: bottom - top,
    })
  })

  return pieces
}
