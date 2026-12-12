import {
  dataToImagePixel,
  imagePixelToData,
  type DataPoint,
  type ImagePixelFrame,
} from '../data/coords'

// Where a region sits in an image (plan 45, D8): its box in full-resolution
// image pixels, the same box in a level's pixels, and the way back from a
// level pixel to the image and the dataset.

// A box in pixels, [x0, x1) × [y0, y1).
export interface PixelRect {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

export function rectWidth(rect: PixelRect): number {
  return Math.max(0, rect.x1 - rect.x0)
}

export function rectHeight(rect: PixelRect): number {
  return Math.max(0, rect.y1 - rect.y0)
}

// A level of the image: its size in its own pixels and its pixel size as a
// multiple of full resolution's.
export interface RegionLevel {
  readonly level: number
  readonly width: number
  readonly height: number
  readonly scaleX: number
  readonly scaleY: number
  readonly micrometersPerPixelX: number
  readonly micrometersPerPixelY: number
}

// The region a shape (or the view) covers, in full-resolution image pixels:
// the box around its points, cut to the image. Null when it misses the image.
export function regionImageRect(
  frame: ImagePixelFrame,
  points: readonly DataPoint[],
  imageWidth: number,
  imageHeight: number,
): PixelRect | null {
  if (points.length === 0) {
    return null
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const point of points) {
    const pixel = dataToImagePixel(frame, point)
    minX = Math.min(minX, pixel.x)
    minY = Math.min(minY, pixel.y)
    maxX = Math.max(maxX, pixel.x)
    maxY = Math.max(maxY, pixel.y)
  }

  const rect = {
    x0: Math.max(0, Math.floor(minX)),
    y0: Math.max(0, Math.floor(minY)),
    x1: Math.min(imageWidth, Math.ceil(maxX)),
    y1: Math.min(imageHeight, Math.ceil(maxY)),
  }

  return rectWidth(rect) > 0 && rectHeight(rect) > 0 ? rect : null
}

// The full-resolution box in a level's pixels, grown to whole level pixels.
export function levelRect(imageRect: PixelRect, level: RegionLevel): PixelRect {
  return {
    x0: Math.max(0, Math.floor(imageRect.x0 / level.scaleX)),
    y0: Math.max(0, Math.floor(imageRect.y0 / level.scaleY)),
    x1: Math.min(level.width, Math.ceil(imageRect.x1 / level.scaleX)),
    y1: Math.min(level.height, Math.ceil(imageRect.y1 / level.scaleY)),
  }
}

// A ring traced in the region's level pixels ([x, y, x, y, …], vertex
// coordinates from the region's corner) in full-resolution image pixels.
export function ringToImagePixels(
  ring: ArrayLike<number>,
  rect: PixelRect,
  level: RegionLevel,
): Float64Array {
  const output = new Float64Array(ring.length)

  for (let index = 0; index + 1 < ring.length; index += 2) {
    output[index] = ((ring[index] ?? 0) + rect.x0) * level.scaleX
    output[index + 1] = ((ring[index + 1] ?? 0) + rect.y0) * level.scaleY
  }

  return output
}

// A ring in full-resolution image pixels as dataset points.
export function imageRingToData(
  ring: ArrayLike<number>,
  frame: ImagePixelFrame,
): readonly DataPoint[] {
  const points: DataPoint[] = []

  for (let index = 0; index + 1 < ring.length; index += 2) {
    points.push(imagePixelToData(frame, ring[index] ?? 0, ring[index + 1] ?? 0))
  }

  return points
}

// Whether a point lies inside a polygon (even-odd rule), both in the same
// pixels; the polygon as [x, y, x, y, …].
export function pointInRing(x: number, y: number, ring: ArrayLike<number>): boolean {
  let inside = false
  const count = Math.floor(ring.length / 2)

  for (let index = 0, previous = count - 1; index < count; previous = index, index += 1) {
    const xi = ring[index * 2] ?? 0
    const yi = ring[index * 2 + 1] ?? 0
    const xj = ring[previous * 2] ?? 0
    const yj = ring[previous * 2 + 1] ?? 0

    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }

  return inside
}

// A shape's points as a ring in full-resolution image pixels.
export function dataRingToImagePixels(
  points: readonly DataPoint[],
  frame: ImagePixelFrame,
): Float64Array {
  const ring = new Float64Array(points.length * 2)

  points.forEach((point, index) => {
    const pixel = dataToImagePixel(frame, point)
    ring[index * 2] = pixel.x
    ring[index * 2 + 1] = pixel.y
  })

  return ring
}
