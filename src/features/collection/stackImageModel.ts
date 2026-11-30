import { micrometers, micrometersPerPixelY, type BBox } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { OverviewViewState } from '../../rendering/deckLayerTypes'

// Section images in the stack: each section's image is one textured plane at
// its depth, drawn from a coarse level of the image's pyramid. The planes
// share one texture budget, so a stack of many sections takes coarser levels
// than one of a few, as the 3D volume view takes a coarser level for more
// channels (VOLUME_VOXEL_BUDGET).

// Pixels the planes hold in all, as RGBA: 64 MB on the GPU, and as much again
// in the canvases they are drawn on.
export const STACK_IMAGE_PIXEL_BUDGET = 16 * 1024 * 1024
// A texture side every desktop GPU takes; WebGL2 only promises 2048.
export const STACK_IMAGE_MAX_SIDE = 4096
// Translucent, so the planes behind show through and the cells in front stay
// legible; the Image opacity control changes it.
export const DEFAULT_STACK_IMAGE_OPACITY = 0.6

// A level of an image's pyramid as a plane would draw it: its size in its own
// pixels, as placed in the dataset (axes swapped when the image is).
export interface StackImageLevel {
  readonly level: number
  readonly width: number
  readonly height: number
}

type StackImageLoader = Pick<
  ImagePyramidLoader,
  | 'numLevels'
  | 'tileBounds'
  | 'tileSourceSize'
  | 'imageWidth'
  | 'imageHeight'
  | 'units'
  | 'placement'
>

// The levels of a loader, finest first, sized from the first tile of each
// (its bounds over its pixels give the level's pixel size), so no tile list is
// built for a level of a hundred thousand tiles.
export function stackImageLevels(loader: StackImageLoader): readonly StackImageLevel[] {
  const frameWidth = loader.imageWidth * loader.units.micrometersPerPixel
  const frameHeight = loader.imageHeight * micrometersPerPixelY(loader.units)
  // Axes swapped by the image's placement trade places in the dataset.
  const swapped = loader.placement?.a === 0
  const levels: StackImageLevel[] = []

  for (let level = 0; level < loader.numLevels; level += 1) {
    const bounds = loader.tileBounds(level, 0, 0)
    const size = loader.tileSourceSize(level, 0, 0)
    const perPixelX = (bounds.maxX - bounds.minX) / size.width
    const perPixelY = (bounds.maxY - bounds.minY) / size.height
    const across = Math.round(frameWidth / perPixelX)
    const down = Math.round(frameHeight / perPixelY)

    if (!(across >= 1 && down >= 1)) continue

    levels.push({
      level,
      width: swapped ? down : across,
      height: swapped ? across : down,
    })
  }

  return levels
}

// A flat image (Visium's tissue image) has one resolution, but is drawn on a
// canvas of any size: halved down to a few pixels, so it fits a small share.
export function flatImageLevels(
  width: number,
  height: number,
): readonly StackImageLevel[] {
  const levels: StackImageLevel[] = []

  for (let level = 0; ; level += 1) {
    const across = Math.max(1, Math.ceil(width / 2 ** level))
    const down = Math.max(1, Math.ceil(height / 2 ** level))
    levels.push({ level, width: across, height: down })
    if (across === 1 && down === 1) break
  }

  return levels
}

// Where a flat image lies: from the origin, `size` pixels at the scale factor
// of its full-resolution pixels, each `micrometersPerPixel` wide.
export function flatImageExtent(flat: {
  readonly size: readonly [number, number]
  readonly scaleFactor: number
  readonly micrometersPerPixel: number
}): BBox {
  return {
    minX: micrometers(0),
    minY: micrometers(0),
    maxX: micrometers((flat.size[0] / flat.scaleFactor) * flat.micrometersPerPixel),
    maxY: micrometers((flat.size[1] / flat.scaleFactor) * flat.micrometersPerPixel),
  }
}

export interface StackImageBudget {
  readonly pixelBudget?: number
  readonly maxSide?: number
}

// The level each image's plane is drawn from, finest first in each list; null
// for an image with no level that fits. An image whose finest level fits an
// equal share of the budget takes it, and what it leaves is shared again by
// the rest, until every image left takes the finest level within one share
// and the texture side: images of one size get the same level, and the budget
// is not spent on an image that does not use it.
export function planStackImageLevels(
  images: readonly (readonly StackImageLevel[] | null)[],
  budget: StackImageBudget = {},
): readonly (StackImageLevel | null)[] {
  const maxSide = budget.maxSide ?? STACK_IMAGE_MAX_SIDE
  const chosen: (StackImageLevel | null)[] = images.map(() => null)
  const fits = (level: StackImageLevel, share: number) =>
    level.width * level.height <= share && Math.max(level.width, level.height) <= maxSide
  let remaining = budget.pixelBudget ?? STACK_IMAGE_PIXEL_BUDGET
  let open = images.flatMap((levels, index) =>
    levels === null || levels.length === 0 ? [] : [index],
  )

  for (;;) {
    const share = remaining / open.length
    const small = open.filter((index) => {
      const finest = images[index]?.[0]
      return finest !== undefined && fits(finest, share)
    })
    if (small.length === 0) break

    for (const index of small) {
      const finest = images[index]?.[0]
      if (finest === undefined) continue
      chosen[index] = finest
      remaining -= finest.width * finest.height
    }
    open = open.filter((index) => !small.includes(index))
  }

  const share = remaining / Math.max(1, open.length)
  for (const index of open) {
    chosen[index] = images[index]?.find((level) => fits(level, share)) ?? null
  }

  return chosen
}

// Where a plane lies in the dataset's deck coordinates, as BitmapLayer takes
// it: left, bottom, right, top, with y negated as the cells' positions are.
export function stackImageBounds(
  extent: BBox,
): readonly [number, number, number, number] {
  return [extent.minX, -extent.maxY, extent.maxX, -extent.minY]
}

// The view that draws the image's extent over a canvas of `width` by `height`
// pixels, for the tile compositor.
export function stackImageViewState(
  extent: BBox,
  width: number,
  height: number,
): OverviewViewState {
  const across = extent.maxX - extent.minX
  const down = extent.maxY - extent.minY
  const scale = Math.min(width / across, height / down)

  return {
    target: [(extent.minX + extent.maxX) / 2, -(extent.minY + extent.maxY) / 2, 0],
    zoom: Math.log2(scale),
    minZoom: -20,
    maxZoom: 20,
  }
}
