declare const micrometersBrand: unique symbol
declare const imagePixelsBrand: unique symbol
declare const screenPixelsBrand: unique symbol

export type Micrometers = number & { readonly [micrometersBrand]: true }
export type ImagePixels = number & { readonly [imagePixelsBrand]: true }
export type ScreenPixels = number & { readonly [screenPixelsBrand]: true }

export interface UnitsDescriptor {
  readonly dataUnit: 'micrometer'
  readonly imageUnit: 'pixel'
  // The pixel width; also its height unless yMicrometersPerPixel is set.
  readonly micrometersPerPixel: Micrometers
  // The pixel height of an image whose pixels are not square, as an OME-Zarr
  // with a scale per axis.
  readonly yMicrometersPerPixel?: Micrometers
  readonly origin: 'top-left'
  readonly imageYAxis: 'down'
}

// An image's pixel height.
export function micrometersPerPixelY(units: UnitsDescriptor): Micrometers {
  return units.yMicrometersPerPixel ?? units.micrometersPerPixel
}

export interface DataPoint {
  readonly x: Micrometers
  readonly y: Micrometers
}

export interface DataVector {
  readonly x: Micrometers
  readonly y: Micrometers
}

export interface ScreenPoint {
  readonly x: ScreenPixels
  readonly y: ScreenPixels
}

export interface BBox {
  readonly minX: Micrometers
  readonly maxX: Micrometers
  readonly minY: Micrometers
  readonly maxY: Micrometers
}

export interface ViewportSize {
  readonly width: ScreenPixels
  readonly height: ScreenPixels
}

export interface OrthographicViewState {
  readonly target: readonly [Micrometers, Micrometers, number]
  readonly zoom: number
}

export interface TileGrid {
  readonly fullImageWidth?: ImagePixels
  readonly fullImageHeight?: ImagePixels
  readonly imageWidth: ImagePixels
  readonly imageHeight: ImagePixels
  readonly tileWidth: ImagePixels
  readonly tileHeight: ImagePixels
}

export interface TileIndex {
  readonly col: number
  readonly row: number
}

// One axis of a pyramid level's tile grid, placed in data micrometres.
export interface TileAxis {
  // Where the image starts on this axis.
  readonly origin: number
  // How far the image reaches from its origin. The unused part of a partial
  // last tile lies past it.
  readonly imageExtent: number
  // This level's micrometres per pixel along the axis.
  readonly micrometersPerPixel: number
  // Pixels per tile along the axis.
  readonly tileSize: number
  readonly tileCount: number
}

export function micrometers(value: number): Micrometers {
  assertFiniteNumber(value, 'micrometers')
  return value as Micrometers
}

export function imagePixels(value: number): ImagePixels {
  assertFiniteNumber(value, 'image pixels')
  return value as ImagePixels
}

export function screenPixels(value: number): ScreenPixels {
  assertFiniteNumber(value, 'screen pixels')
  return value as ScreenPixels
}

export function scaleFromZoom(zoom: number): number {
  assertFiniteNumber(zoom, 'zoom')
  return 2 ** zoom
}

export function micrometersToImagePixels(
  distance: Micrometers,
  units: UnitsDescriptor,
): ImagePixels {
  return imagePixels(distance / units.micrometersPerPixel)
}

export function imagePixelsToMicrometers(
  distance: ImagePixels,
  units: UnitsDescriptor,
): Micrometers {
  return micrometers(distance * units.micrometersPerPixel)
}

export function screenToData(
  point: ScreenPoint,
  viewState: OrthographicViewState,
  viewport: ViewportSize,
): DataPoint {
  const scale = scaleFromZoom(viewState.zoom)
  const offsetX = viewport.width / 2 - viewState.target[0] * scale
  const offsetY = viewport.height / 2 + viewState.target[1] * scale

  return {
    x: micrometers((point.x - offsetX) / scale),
    y: micrometers(-((point.y - offsetY) / scale)),
  }
}

export function dataToScreen(
  point: DataPoint,
  viewState: OrthographicViewState,
  viewport: ViewportSize,
): ScreenPoint {
  const scale = scaleFromZoom(viewState.zoom)
  const offsetX = viewport.width / 2 - viewState.target[0] * scale
  const offsetY = viewport.height / 2 + viewState.target[1] * scale

  return {
    x: screenPixels(point.x * scale + offsetX),
    y: screenPixels(-point.y * scale + offsetY),
  }
}

export function viewportBbox(
  viewState: OrthographicViewState,
  viewport: ViewportSize,
): BBox {
  const topLeft = screenToData(
    { x: screenPixels(0), y: screenPixels(0) },
    viewState,
    viewport,
  )
  const bottomRight = screenToData(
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

export function tileBounds(
  level: number,
  col: number,
  row: number,
  grid: TileGrid,
  units: UnitsDescriptor,
): BBox {
  const levelScale = units.micrometersPerPixel * 2 ** level
  const left = col * grid.tileWidth * levelScale
  const right = (col + 1) * grid.tileWidth * levelScale
  const bottom = row * grid.tileHeight * levelScale
  const top = (row + 1) * grid.tileHeight * levelScale
  const image = imageSizeMicrometers(level, grid, units)

  return {
    minX: micrometers(Math.max(0, left)),
    maxX: micrometers(Math.min(image.width, right)),
    minY: micrometers(Math.max(0, bottom)),
    maxY: micrometers(Math.min(image.height, top)),
  }
}

export function tilesForBbox(
  level: number,
  bbox: BBox,
  grid: TileGrid,
  units: UnitsDescriptor,
): readonly TileIndex[] {
  const levelScale = units.micrometersPerPixel * 2 ** level
  const image = imageSizeMicrometers(level, grid, units)

  return tilesForBboxOnAxes(
    bbox,
    {
      origin: 0,
      imageExtent: image.width,
      micrometersPerPixel: levelScale,
      tileSize: grid.tileWidth,
      tileCount: Math.ceil(grid.imageWidth / grid.tileWidth),
    },
    {
      origin: 0,
      imageExtent: image.height,
      micrometersPerPixel: levelScale,
      tileSize: grid.tileHeight,
      tileCount: Math.ceil(grid.imageHeight / grid.tileHeight),
    },
  )
}

// The tiles that a bbox meets on the image, row by row. A bbox that misses
// the image, or only touches its edge, gets none, as does one that only meets
// the unused part of a partial last tile. The image loaders call this with
// their own level scales, tile counts and origins.
export function tilesForBboxOnAxes(
  bbox: BBox,
  xAxis: TileAxis,
  yAxis: TileAxis,
): readonly TileIndex[] {
  const cols = tileSpan(bbox.minX, bbox.maxX, xAxis)
  const rows = tileSpan(bbox.minY, bbox.maxY, yAxis)
  const tiles: TileIndex[] = []

  if (cols === null || rows === null) {
    return tiles
  }

  for (let row = rows.first; row <= rows.last; row += 1) {
    for (let col = cols.first; col <= cols.last; col += 1) {
      tiles.push({ col, row })
    }
  }

  return tiles
}

// The first and last tile along one axis that [min, max] meets on the image,
// or null if it misses the image or only touches its edge. A span that ends
// on an edge between two tiles does not reach the second, but a zero-length
// span there still gets one tile.
function tileSpan(
  min: number,
  max: number,
  axis: TileAxis,
): { readonly first: number; readonly last: number } | null {
  if (axis.tileCount < 1) {
    return null
  }

  const start = min - axis.origin
  const end = max - axis.origin
  // Where both the image and this level's tiles reach. A level whose size was
  // rounded down can stop short of the image.
  const extent = Math.min(
    axis.imageExtent,
    axis.tileCount * axis.tileSize * axis.micrometersPerPixel,
  )

  if (!(start <= end && end > 0 && start < extent)) {
    return null
  }

  const lastTile = axis.tileCount - 1
  const first = Math.min(
    lastTile,
    Math.floor(Math.max(0, start / axis.micrometersPerPixel) / axis.tileSize),
  )
  const last = Math.floor(
    Math.max(0, Math.min(end, extent) / axis.micrometersPerPixel - 1e-9) / axis.tileSize,
  )

  return { first, last: Math.min(lastTile, Math.max(first, last)) }
}

// Where an image loader's own frame (the µm space of its tileBounds, x along
// image columns and y along rows) sits in the dataset, when the image is
// flipped, turned, sheared, or has its axes swapped:
//   x' = a * x + b * y + c
//   y' = d * x + e * y + f
// Scale stays in the loader, so each column of [a b; d e] has length 1: the
// matrix is a signed permutation for an image that stays axis-aligned (a frame
// bbox is then still a bbox in the dataset), a rotation when the image turns,
// and has non-perpendicular columns when it shears. SpatialData images placed
// by their element's affine set it (plan 10).
export interface ImageFramePlacement {
  readonly a: number
  readonly b: number
  readonly c: Micrometers
  readonly d: number
  readonly e: number
  readonly f: Micrometers
}

// Whether a placed frame bbox is a bbox in the dataset: the image is flipped
// or has its axes swapped, and so is turned by a multiple of 90°. Anything
// else draws its tiles as turned rectangles.
export function isAxisAlignedPlacement(placement: ImageFramePlacement): boolean {
  return (
    (placement.b === 0 && placement.d === 0) || (placement.a === 0 && placement.e === 0)
  )
}

// The placement that takes dataset coordinates back to the frame.
export function invertPlacement(placement: ImageFramePlacement): ImageFramePlacement {
  const { a, b, c, d, e, f } = placement
  const determinant = a * e - b * d

  if (!Number.isFinite(determinant) || determinant === 0) {
    throw new RangeError('An image placement that collapses the image cannot be undone.')
  }

  return {
    a: e / determinant,
    b: -b / determinant,
    c: micrometers((b * f - e * c) / determinant),
    d: -d / determinant,
    e: a / determinant,
    f: micrometers((d * c - a * f) / determinant),
  }
}

// A frame point in the dataset.
export function placeFramePoint(
  placement: ImageFramePlacement,
  x: number,
  y: number,
): DataPoint {
  const { a, b, c, d, e, f } = placement

  return { x: micrometers(a * x + b * y + c), y: micrometers(d * x + e * y + f) }
}

// A dataset point in the frame.
export function unplaceFramePoint(
  placement: ImageFramePlacement,
  x: number,
  y: number,
): DataPoint {
  return placeFramePoint(invertPlacement(placement), x, y)
}

// The bbox in the dataset around a frame bbox, which for a turned image holds
// more than the placed tile.
export function placeFrameBbox(placement: ImageFramePlacement, bbox: BBox): BBox {
  const { a, b, c, d, e, f } = placement
  const x1 = a * bbox.minX + b * bbox.minY
  const x2 = a * bbox.maxX + b * bbox.minY
  const x3 = a * bbox.minX + b * bbox.maxY
  const x4 = a * bbox.maxX + b * bbox.maxY
  const y1 = d * bbox.minX + e * bbox.minY
  const y2 = d * bbox.maxX + e * bbox.minY
  const y3 = d * bbox.minX + e * bbox.maxY
  const y4 = d * bbox.maxX + e * bbox.maxY

  return {
    minX: micrometers(Math.min(x1, x2, x3, x4) + c),
    maxX: micrometers(Math.max(x1, x2, x3, x4) + c),
    minY: micrometers(Math.min(y1, y2, y3, y4) + f),
    maxY: micrometers(Math.max(y1, y2, y3, y4) + f),
  }
}

// The frame bbox around a dataset bbox: all of the frame that can be under
// it. For a turned image it also holds frame outside the dataset bbox, so
// `placedBoundsMeetBbox` tells which tiles are really under it.
export function unplaceFrameBbox(placement: ImageFramePlacement, bbox: BBox): BBox {
  return placeFrameBbox(invertPlacement(placement), bbox)
}

// Whether a frame bbox (a tile's bounds), placed in the dataset, meets a
// bbox there. A turned image's tile is a parallelogram, which its own bbox
// overstates: at 45° the corners of a viewport's bbox in the frame hold as
// many tiles again as the viewport shows. Separating axes: the two of the
// bbox, and the normals of the parallelogram's two edge directions. A bbox
// that only touches the tile does not meet it.
export function placedBoundsMeetBbox(
  placement: ImageFramePlacement,
  bounds: BBox,
  bbox: BBox,
): boolean {
  const { a, b, d, e } = placement
  const corners = [
    placeFramePoint(placement, bounds.minX, bounds.minY),
    placeFramePoint(placement, bounds.maxX, bounds.minY),
    placeFramePoint(placement, bounds.maxX, bounds.maxY),
    placeFramePoint(placement, bounds.minX, bounds.maxY),
  ]
  const xs = corners.map((corner) => corner.x)
  const ys = corners.map((corner) => corner.y)

  if (
    Math.max(...xs) <= bbox.minX ||
    Math.min(...xs) >= bbox.maxX ||
    Math.max(...ys) <= bbox.minY ||
    Math.min(...ys) >= bbox.maxY
  ) {
    return false
  }

  const box = [
    [bbox.minX, bbox.minY],
    [bbox.maxX, bbox.minY],
    [bbox.maxX, bbox.maxY],
    [bbox.minX, bbox.maxY],
  ] as const

  // The normals of the frame's x and y edges, as placed.
  for (const [normalX, normalY] of [
    [-d, a],
    [-e, b],
  ] as const) {
    const tile = corners.map((corner) => corner.x * normalX + corner.y * normalY)
    const view = box.map(([x, y]) => x * normalX + y * normalY)

    if (
      Math.min(...view) >= Math.max(...tile) ||
      Math.max(...view) <= Math.min(...tile)
    ) {
      return false
    }
  }

  return true
}

// Where an image's full-resolution pixels sit in the dataset: pixel (0, 0)'s
// corner in the image's frame, the pixel size, and the frame's placement.
// QuPath and other image tools write coordinates in these pixels.
export interface ImagePixelFrame {
  readonly originX: number
  readonly originY: number
  readonly micrometersPerPixelX: number
  readonly micrometersPerPixelY: number
  readonly placement?: ImageFramePlacement | undefined
}

// Square pixels from the dataset origin, unplaced.
export function scaledImagePixelFrame(micrometersPerPixel: number): ImagePixelFrame {
  return {
    originX: 0,
    originY: 0,
    micrometersPerPixelX: micrometersPerPixel,
    micrometersPerPixelY: micrometersPerPixel,
  }
}

export function imagePixelToData(
  frame: ImagePixelFrame,
  x: number,
  y: number,
): DataPoint {
  const frameX = frame.originX + x * frame.micrometersPerPixelX
  const frameY = frame.originY + y * frame.micrometersPerPixelY

  return frame.placement === undefined
    ? { x: micrometers(frameX), y: micrometers(frameY) }
    : placeFramePoint(frame.placement, frameX, frameY)
}

export function dataToImagePixel(
  frame: ImagePixelFrame,
  point: DataPoint,
): { readonly x: number; readonly y: number } {
  let frameX: number = point.x
  let frameY: number = point.y

  if (frame.placement !== undefined) {
    const unplaced = unplaceFramePoint(frame.placement, point.x, point.y)
    frameX = unplaced.x
    frameY = unplaced.y
  }

  return {
    x: (frameX - frame.originX) / frame.micrometersPerPixelX,
    y: (frameY - frame.originY) / frame.micrometersPerPixelY,
  }
}

// The full-resolution image size, or this level's size when the grid does not
// give it.
function imageSizeMicrometers(
  level: number,
  grid: TileGrid,
  units: UnitsDescriptor,
): { readonly width: number; readonly height: number } {
  const levelScale = 2 ** level

  return {
    width:
      (grid.fullImageWidth ?? grid.imageWidth * levelScale) * units.micrometersPerPixel,
    height:
      (grid.fullImageHeight ?? grid.imageHeight * levelScale) *
      micrometersPerPixelY(units),
  }
}

function assertFiniteNumber(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite, received ${value}.`)
  }
}
