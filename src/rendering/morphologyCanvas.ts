import {
  isAxisAlignedPlacement,
  micrometers,
  placeFrameBbox,
  scaleFromZoom,
} from '../data/coords'
import type { BBox, ImageFramePlacement } from '../data/coords'
import type { TileIndex } from '../data/coords'
import type { ReadyTile } from '../tiff/tileCache'
import type { OverviewViewState } from './deckLayers'

const MAX_UNFILTERED_TILE_SHRINK = 2
// How far a turned tile reaches past its edges, in device pixels, where tiles
// are drawn over each other (see addMorphologyTileChannels).
const TURNED_TILE_BLEED_PIXELS = 0.5

export interface CssViewportSize {
  readonly width: number
  readonly height: number
}

export interface ScreenCoordinate {
  readonly x: number
  readonly y: number
}

export interface MorphologyChannelTileBatch {
  readonly color: readonly [number, number, number]
  readonly opacity: number
  readonly tiles: readonly ReadyTile[]
  // The loader's placement; tile bounds are in its frame.
  readonly placement?: ImageFramePlacement
}

export interface FlatImageCanvasSource {
  readonly image: CanvasImageSource
  readonly size: readonly [number, number]
  readonly scaleFactor: number
  readonly micrometersPerPixel: number
}

export function morphologyViewportBbox(
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): BBox {
  const topLeft = screenToRawData({ x: 0, y: 0 }, viewState, viewport)
  const bottomRight = screenToRawData(
    { x: viewport.width, y: viewport.height },
    viewState,
    viewport,
  )

  return {
    minX: micrometers(Math.min(topLeft.x, bottomRight.x)),
    maxX: micrometers(Math.max(topLeft.x, bottomRight.x)),
    minY: micrometers(Math.min(topLeft.y, bottomRight.y)),
    maxY: micrometers(Math.max(topLeft.y, bottomRight.y)),
  }
}

export function drawMorphologyTiles(
  context: CanvasRenderingContext2D,
  tiles: readonly ReadyTile[],
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): void {
  context.clearRect(0, 0, viewport.width, viewport.height)

  for (const tile of tiles) {
    drawReadyTile(context, tile, viewState, viewport, globalThis.devicePixelRatio || 1)
  }
}

export function drawMorphologyTileChannels(
  context: CanvasRenderingContext2D,
  batches: readonly MorphologyChannelTileBatch[],
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): void {
  context.clearRect(0, 0, viewport.width, viewport.height)
  addMorphologyTileChannels(context, batches, viewState, viewport)
}

// Draws the batches' tiles over what the context holds. Channels add, and a
// single RGB channel's tiles do not overlap, so tiles can be drawn in any
// order, as a screenshot draws them as they arrive (plan 27). `pixelRatio`
// is device pixels per unit of `viewport`.
export function addMorphologyTileChannels(
  context: CanvasRenderingContext2D,
  batches: readonly MorphologyChannelTileBatch[],
  viewState: OverviewViewState,
  viewport: CssViewportSize,
  pixelRatio = globalThis.devicePixelRatio || 1,
): void {
  if (batches.length === 1 && isWhite(batches[0]?.color)) {
    const opacity = batches[0]?.opacity ?? 1

    for (const tile of batches[0]?.tiles ?? []) {
      context.globalAlpha = opacity
      // Opaque tiles drawn over each other show no more than one, so a turned
      // tile can reach past its edges to cover the seam of anti-aliasing its
      // neighbour leaves. Translucent ones would show the overlap.
      drawReadyTile(
        context,
        tile,
        viewState,
        viewport,
        pixelRatio,
        batches[0]?.placement,
        opacity >= 1 ? TURNED_TILE_BLEED_PIXELS : 0,
      )
    }
    context.globalAlpha = 1
    return
  }

  // Channels add, and so do the anti-aliased edges of neighbouring turned
  // tiles: the two shares of an edge pixel sum to one tile's, with no seam.
  for (const batch of batches) {
    context.globalAlpha = batch.opacity
    context.globalCompositeOperation = 'lighter'

    for (const tile of batch.tiles) {
      drawReadyTile(context, tile, viewState, viewport, pixelRatio, batch.placement)
    }
  }

  context.globalAlpha = 1
  context.globalCompositeOperation = 'source-over'
}

export function drawFlatImage(
  context: CanvasRenderingContext2D,
  source: FlatImageCanvasSource,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): void {
  context.clearRect(0, 0, viewport.width, viewport.height)

  const target = flatImageTargetRect(source, viewState, viewport)

  if (target === null) {
    return
  }

  context.drawImage(
    source.image,
    0,
    0,
    source.size[0],
    source.size[1],
    target.x,
    target.y,
    target.width,
    target.height,
  )
}

export function selectCenteredTiles(
  tiles: readonly TileIndex[],
  maxTiles: number,
  bbox: BBox,
  tileBounds: (tile: TileIndex) => BBox,
): readonly TileIndex[] {
  if (maxTiles <= 0) {
    return []
  }

  const centerX = (bbox.minX + bbox.maxX) / 2
  const centerY = (bbox.minY + bbox.maxY) / 2

  return tiles
    .map((tile, index) => {
      const bounds = tileBounds(tile)
      const tileCenterX = (bounds.minX + bounds.maxX) / 2
      const tileCenterY = (bounds.minY + bounds.maxY) / 2
      const dx = tileCenterX - centerX
      const dy = tileCenterY - centerY

      return {
        tile,
        index,
        distanceSquared: dx * dx + dy * dy,
      }
    })
    .sort((a, b) => a.distanceSquared - b.distanceSquared || a.index - b.index)
    .slice(0, maxTiles)
    .map(({ tile }) => tile)
}

function screenToRawData(
  point: ScreenCoordinate,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): ScreenCoordinate {
  const scale = scaleFromZoom(viewState.zoom)
  const offsetX = viewport.width / 2 - viewState.target[0] * scale
  const offsetY = viewport.height / 2 + viewState.target[1] * scale
  const deckY = -((point.y - offsetY) / scale)

  return {
    x: (point.x - offsetX) / scale,
    y: -deckY,
  }
}

function deckDataToScreen(
  point: ScreenCoordinate,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): ScreenCoordinate {
  const scale = scaleFromZoom(viewState.zoom)
  const offsetX = viewport.width / 2 - viewState.target[0] * scale
  const offsetY = viewport.height / 2 + viewState.target[1] * scale

  return {
    x: point.x * scale + offsetX,
    y: -point.y * scale + offsetY,
  }
}

function drawReadyTile(
  context: CanvasRenderingContext2D,
  tile: ReadyTile,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
  pixelRatio: number,
  placement?: ImageFramePlacement,
  turnedBleedPixels = 0,
): void {
  if (placement !== undefined && !isAxisAlignedPlacement(placement)) {
    drawTurnedTile(
      context,
      tile,
      viewState,
      viewport,
      pixelRatio,
      placement,
      turnedBleedPixels,
    )
    return
  }

  const target = bboxTargetRect(
    placement === undefined ? tile.bounds : placeFrameBbox(placement, tile.bounds),
    viewState,
    viewport,
  )

  if (target === null) {
    return
  }

  if (placement === undefined || isUnflippedPlacement(placement)) {
    context.imageSmoothingQuality = tileSmoothingQuality(tile, target, pixelRatio)
    context.drawImage(
      tile.image,
      0,
      0,
      tile.sourceWidth,
      tile.sourceHeight,
      target.x,
      target.y,
      target.width,
      target.height,
    )
    return
  }

  // The tile fills the snapped target, drawn about its centre with the frame
  // axes turned to their screen directions (screen y runs with data y). With
  // swapped axes, the tile's width runs down the screen.
  const swapped = placement.a === 0
  const width = swapped ? target.height : target.width
  const height = swapped ? target.width : target.height

  context.imageSmoothingQuality = tileSmoothingQuality(
    tile,
    { width, height },
    pixelRatio,
  )
  context.save()
  context.translate(target.x + target.width / 2, target.y + target.height / 2)
  context.transform(placement.a, placement.d, placement.b, placement.e, 0, 0)
  context.drawImage(
    tile.image,
    0,
    0,
    tile.sourceWidth,
    tile.sourceHeight,
    -width / 2,
    -height / 2,
    width,
    height,
  )
  context.restore()
}

function isUnflippedPlacement(placement: ImageFramePlacement): boolean {
  return placement.a === 1 && placement.e === 1
}

// A tile of an image turned or sheared in the dataset: its frame rectangle is
// drawn through the placement and the view in one transform that starts at
// the tile's own corner, so the numbers stay small however far the image lies
// from the origin. Its edges are not on whole pixels, so neighbouring tiles
// share anti-aliased edge pixels; `bleedPixels` makes the tile reach that far
// past its edges where tiles are drawn over each other.
function drawTurnedTile(
  context: CanvasRenderingContext2D,
  tile: ReadyTile,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
  pixelRatio: number,
  placement: ImageFramePlacement,
  bleedPixels: number,
): void {
  const scale = scaleFromZoom(viewState.zoom)
  const { a, b, c, d, e, f } = placement
  const { minX, minY } = tile.bounds
  const width = tile.bounds.maxX - minX
  const height = tile.bounds.maxY - minY
  // The frame's axes on the screen, in CSS pixels per frame µm. Screen y runs
  // with data y; the view's target holds the y negated.
  const xAxisX = scale * a
  const xAxisY = scale * d
  const yAxisX = scale * b
  const yAxisY = scale * e
  const cornerX =
    scale * (a * minX + b * minY + c) + viewport.width / 2 - viewState.target[0] * scale
  const cornerY =
    scale * (d * minX + e * minY + f) + viewport.height / 2 + viewState.target[1] * scale
  // The screen box around the tile's four corners: a tile wholly off the
  // canvas is not drawn.
  const left = cornerX + Math.min(0, xAxisX * width) + Math.min(0, yAxisX * height)
  const right = cornerX + Math.max(0, xAxisX * width) + Math.max(0, yAxisX * height)
  const top = cornerY + Math.min(0, xAxisY * width) + Math.min(0, yAxisY * height)
  const bottom = cornerY + Math.max(0, xAxisY * width) + Math.max(0, yAxisY * height)

  if (right <= 0 || left >= viewport.width || bottom <= 0 || top >= viewport.height) {
    return
  }

  const bleed = bleedPixels / pixelRatio / scale

  context.imageSmoothingQuality = tileSmoothingQuality(
    tile,
    {
      width: Math.hypot(xAxisX, xAxisY) * width,
      height: Math.hypot(yAxisX, yAxisY) * height,
    },
    pixelRatio,
  )
  context.save()
  context.transform(xAxisX, xAxisY, yAxisX, yAxisY, cornerX, cornerY)
  context.drawImage(
    tile.image,
    0,
    0,
    tile.sourceWidth,
    tile.sourceHeight,
    0 - bleed,
    0 - bleed,
    width + 2 * bleed,
    height + 2 * bleed,
  )
  context.restore()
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

function bboxTargetRect(
  bounds: BBox,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
} | null {
  const topLeft = deckDataToScreen(
    { x: bounds.minX, y: -bounds.minY },
    viewState,
    viewport,
  )
  const bottomRight = deckDataToScreen(
    { x: bounds.maxX, y: -bounds.maxY },
    viewState,
    viewport,
  )
  // Edges snap to whole pixels, so neighbouring tiles meet exactly instead
  // of leaving an anti-aliased seam of background between them (visible on
  // the white of brightfield slides).
  const x = Math.round(topLeft.x)
  const y = Math.round(topLeft.y)
  const width = Math.round(bottomRight.x) - x
  const height = Math.round(bottomRight.y) - y

  if (width <= 0 || height <= 0) {
    return null
  }

  return { x, y, width, height }
}

function flatImageTargetRect(
  source: FlatImageCanvasSource,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
} | null {
  const [imageWidth, imageHeight] = source.size

  if (
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    source.scaleFactor <= 0 ||
    source.micrometersPerPixel <= 0
  ) {
    return null
  }

  const fullresWidthMicrometers =
    (imageWidth / source.scaleFactor) * source.micrometersPerPixel
  const fullresHeightMicrometers =
    (imageHeight / source.scaleFactor) * source.micrometersPerPixel
  const topLeft = deckDataToScreen({ x: 0, y: 0 }, viewState, viewport)
  const bottomRight = deckDataToScreen(
    { x: fullresWidthMicrometers, y: -fullresHeightMicrometers },
    viewState,
    viewport,
  )
  const width = bottomRight.x - topLeft.x
  const height = bottomRight.y - topLeft.y

  if (width <= 0 || height <= 0) {
    return null
  }

  return {
    x: topLeft.x,
    y: topLeft.y,
    width,
    height,
  }
}

function isWhite(color: readonly [number, number, number] | undefined): boolean {
  return color !== undefined && color[0] === 255 && color[1] === 255 && color[2] === 255
}
