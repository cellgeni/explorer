import type { BBox } from '../../data/coords'
import { throwIfAborted } from '../../utils/abort'
import { createAsyncLimiter } from '../../utils/asyncLimiter'
import {
  ScreenshotImageComposer,
  type ScreenshotImageOptions,
  type ScreenshotImageSource,
} from '../screenshot/screenshotImage'
import {
  stackImageBounds,
  stackImageViewState,
  type StackImageLevel,
} from './stackImageModel'

// A section's image as the texture of its plane in the stack: the tiles of
// one level of every channel shown, in the colours and windows the panel
// shows, composited on a canvas the size of that level. The screenshot's
// compositor does the reading and drawing (tile caches of its own that leave
// the byte-range cache as it is, retries of failed tiles, placement), so the
// plane is the image as a panel draws it.

// Tile requests in flight for one plane, as MorphologyCanvas's default.
const PLANE_TILE_REQUESTS = 4
// One plane at a time, so a stack of many sections does not read every
// image at once.
const composeOne = createAsyncLimiter(1)

// The plane drawn: the canvas, and where it lies in the section's deck
// coordinates (left, bottom, right, top).
export interface StackImagePlane {
  readonly image: HTMLCanvasElement
  readonly bounds: readonly [number, number, number, number]
  readonly level: StackImageLevel
}

export interface StackImageTextureOptions extends Pick<
  ScreenshotImageOptions,
  'decodeTile' | 'loadFlatImage'
> {
  readonly signal: AbortSignal
  readonly createCanvas?: () => HTMLCanvasElement
}

// Reads and draws one level of the image over its extent. The channels are
// those shown (MorphologyCanvasChannel, enabled ones); a flat image (Visium)
// is drawn scaled to the level's size.
export function composeStackImage(
  source: ScreenshotImageSource,
  extent: BBox,
  level: StackImageLevel,
  options: StackImageTextureOptions,
): Promise<StackImagePlane> {
  return composeOne(async () => {
    const { signal } = options
    throwIfAborted(signal)

    const canvas = (options.createCanvas ?? createCanvas)()
    canvas.width = level.width
    canvas.height = level.height
    const context = canvas.getContext('2d')
    if (context === null) throw new Error('A 2D canvas is not available.')

    const frame = { width: level.width, height: level.height }
    const composer = new ScreenshotImageComposer(source, {
      viewState: stackImageViewState(extent, level.width, level.height),
      frame,
      scale: 1,
      maxConcurrentRequests: PLANE_TILE_REQUESTS,
      imageLevel: level.level,
      signal,
      ...(options.decodeTile === undefined ? {} : { decodeTile: options.decodeTile }),
      ...(options.loadFlatImage === undefined
        ? {}
        : { loadFlatImage: options.loadFlatImage }),
    })

    try {
      await composer.drawTile(context, { x: 0, y: 0, ...frame })
    } finally {
      composer.dispose()
    }

    return { image: canvas, bounds: stackImageBounds(extent), level }
  })
}

function createCanvas(): HTMLCanvasElement {
  return document.createElement('canvas')
}
