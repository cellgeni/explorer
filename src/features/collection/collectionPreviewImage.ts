import type { MorphologyCanvasChannel } from '../../components/MorphologyCanvas'
import { visibleMorphologyChannels } from '../../components/morphologyCanvasChannels'
import { minimapImageChannels } from '../../components/viewerMinimapModel'
import type { BBox } from '../../data/coords'
import { placedImageExtent } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import { isAbortError, throwIfAborted } from '../../utils/abort'
import type { AutoChannelContrastLoader } from '../app-shell/appDependencies'
import {
  channelsToAutoContrastOnLoad,
  type MorphologyChannelSetting,
} from '../morphology/morphologyChannels'
import { ScreenshotImageComposer } from '../screenshot/screenshotImage'
import { screenshotImageLevel, type ScreenshotSize } from '../screenshot/screenshotPlan'
import { PreviewUnavailableError } from './collectionPreviewData'
import type { PanelImage } from './panelImage'
import { stackImageLevels, stackImageViewState } from './stackImageModel'
import { panelCanvasChannels, startingSettings } from './usePanelImage'

// The picture a collection preview draws for a dataset that is an image, in
// place of cells: the image as the dataset opens with it (its channels,
// colours and windows, auto-contrasted as the main view does), drawn from the
// level of its pyramid a picture this size needs, as the minimap draws the
// open dataset's image, or from its overview (an SVS thumbnail). It is drawn
// once, and the bar's previews scale it to their size.

// The picture's longer side, in pixels: a preview in the bar at twice the
// CSS pixels, or one in the grid at its default size, takes it whole.
export const PREVIEW_IMAGE_SIDE = 512
// The pixels a picture may read, over every channel drawn: a pyramid level of
// 4,096 × 4,096, or four channels of 2,048 × 2,048. An image whose levels are
// all larger (one without a pyramid) is left to be opened.
export const PREVIEW_IMAGE_MAX_READ_PIXELS = 16 * 1024 * 1024
// Tile requests in flight for one picture, as MorphologyCanvas's default.
const PREVIEW_IMAGE_TILE_REQUESTS = 4

export interface PreviewImage {
  // The image over its extent, in the image's shape.
  readonly image: CanvasImageSource
  readonly width: number
  readonly height: number
}

export interface PreviewImageLoaders {
  // Opens the image the dataset opens with (panelImage.ts).
  readonly loadPanelImage: (
    url: string,
    signal: AbortSignal,
  ) => Promise<PanelImage | null>
  readonly computeAutoChannelContrast: AutoChannelContrastLoader
  readonly createCanvas?: () => HTMLCanvasElement
}

// Null for a dataset without an image, or with none of its channels on.
// Throws PreviewUnavailableError when the image has no level small enough.
export async function loadPreviewImage(
  url: string,
  loaders: PreviewImageLoaders,
  signal: AbortSignal,
): Promise<PreviewImage | null> {
  const opened = await loaders.loadPanelImage(url, signal)
  throwIfAborted(signal)

  // A flat image is a Visium tissue image, not an image dataset's.
  if (opened?.kind !== 'pyramid') return null

  const { image } = opened
  const extent = placedImageExtent(image.loader)
  const frame = previewImageFrame(extent)
  if (frame === null) return null

  const viewState = stackImageViewState(extent, frame.width, frame.height)
  const { settings } = startingSettings(
    image.channelLoaders,
    opened.enabledChannelIds,
    null,
    null,
    opened.channelDefaults,
  )
  const shown = previewImageChannels(image, settings)
  if (shown.length === 0) return null

  // Checked before anything is read.
  if (previewImageReadPixels(shown, viewState.zoom) > PREVIEW_IMAGE_MAX_READ_PIXELS) {
    throw new PreviewUnavailableError({ reason: 'image-too-large' })
  }

  const channels = opened.autoContrast
    ? previewImageChannels(
        image,
        await autoContrastSettings(image, settings, loaders, signal),
      )
    : shown

  const canvas = (loaders.createCanvas ?? createCanvas)()
  canvas.width = frame.width
  canvas.height = frame.height
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('A 2D canvas is not available.')

  const composer = new ScreenshotImageComposer(
    { channels, flatImage: null, opacity: 1 },
    {
      viewState,
      frame,
      scale: 1,
      maxConcurrentRequests: PREVIEW_IMAGE_TILE_REQUESTS,
      signal,
    },
  )

  try {
    await composer.drawTile(context, { x: 0, y: 0, ...frame })
  } finally {
    composer.dispose()
  }

  return { image: canvas, width: frame.width, height: frame.height }
}

// The picture's size: the extent's shape, its longer side PREVIEW_IMAGE_SIDE.
export function previewImageFrame(extent: BBox): ScreenshotSize | null {
  const across = extent.maxX - extent.minX
  const down = extent.maxY - extent.minY
  if (!(across > 0 && down > 0)) return null

  const scale = PREVIEW_IMAGE_SIDE / Math.max(across, down)

  return {
    width: Math.max(1, Math.round(across * scale)),
    height: Math.max(1, Math.round(down * scale)),
  }
}

// The pixels the channels read at the level a view at `zoom` needs: each
// channel's whole level, as the picture covers the image.
export function previewImageReadPixels(
  channels: readonly MorphologyCanvasChannel[],
  zoom: number,
): number {
  return channels.reduce((total, channel) => {
    const level = screenshotImageLevel(channel.loader, zoom, 1)
    const size = stackImageLevels(channel.loader).find(
      (candidate) => candidate.level === level,
    )

    return total + (size === undefined ? 0 : size.width * size.height)
  }, 0)
}

// The channels drawn: those on, in their settings, from the overview where
// the image has one.
function previewImageChannels(
  image: MorphologyImage,
  settings: readonly MorphologyChannelSetting[],
): readonly MorphologyCanvasChannel[] {
  return minimapImageChannels(
    visibleMorphologyChannels(image.loader, panelCanvasChannels(image, settings, 1)),
  )
}

// The windows of the channels drawn that the main view would auto-contrast
// when the image opens. A channel whose contrast cannot be read keeps its
// window, as in a panel.
async function autoContrastSettings(
  image: MorphologyImage,
  settings: readonly MorphologyChannelSetting[],
  loaders: PreviewImageLoaders,
  signal: AbortSignal,
): Promise<readonly MorphologyChannelSetting[]> {
  const enabled = new Set(
    settings.filter((setting) => setting.enabled).map((setting) => setting.id),
  )
  const channels = channelsToAutoContrastOnLoad(image.channelLoaders, settings).filter(
    (channel) => enabled.has(channel.info.id),
  )
  const windows = new Map<string, { readonly min: number; readonly max: number }>()

  await Promise.all(
    channels.map(async (channel) => {
      try {
        const contrast = await loaders.computeAutoChannelContrast(channel, { signal })
        windows.set(channel.info.id, { min: contrast.min, max: contrast.max })
      } catch (error) {
        if (isAbortError(error)) throw error
      }
    }),
  )
  throwIfAborted(signal)

  return settings.map((setting) => {
    const window = windows.get(setting.id)

    return window === undefined
      ? setting
      : { ...setting, contrastMin: window.min, contrastMax: window.max }
  })
}

function createCanvas(): HTMLCanvasElement {
  return document.createElement('canvas')
}
