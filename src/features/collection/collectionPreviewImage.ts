import type { BBox } from '../../data/coords'
import { placedImageExtent, type ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import { isAbortError, throwIfAborted } from '../../utils/abort'
import type { AutoChannelContrastLoader } from '../app-shell/appDependencies'
import type { MorphologyChannelSetting } from '../morphology/morphologyChannels'
import type { ScreenshotSize } from '../screenshot/screenshotPlan'
import { PreviewUnavailableError } from './collectionPreviewData'
import type { PanelImage } from './panelImage'
import {
  previewRasterLevel,
  readPreviewChannelRaster,
  type PreviewChannelRaster,
} from './previewImageRaster'
import { stackImageLevels } from './stackImageModel'
import { startingSettings } from './usePanelImage'

// The picture a collection preview draws for a dataset that is an image, in
// place of cells, as the minimap draws the open dataset's image. Each channel
// is read once, when it is first shown, at the picture's size and before any
// window or colour (previewImageRaster.ts); the picture is coloured again from
// those whenever the channels change. It shows the channels the main view
// shows, matched by name, in the main view's colours; each image keeps its
// own windows (those it opens with, auto-contrasted as the main view does),
// or takes the main view's to compare levels across images. A channel the
// main view does not have keeps what the image opens with.

// The picture's longer side, in pixels: a preview in the bar at twice the
// CSS pixels, or one in the grid at its default size, takes it whole.
export const PREVIEW_IMAGE_SIDE = 512
// The pixels one channel may read: a level of 2,048 × 2,048. An image whose
// levels are all larger (one without a pyramid) is left to be opened.
export const PREVIEW_IMAGE_MAX_CHANNEL_PIXELS = 2048 * 2048

type Rgb = readonly [number, number, number]

export interface PreviewWindow {
  readonly lo: number
  readonly hi: number
}

// A channel of the image, as the dataset opens with it.
export interface PreviewImageChannel {
  readonly id: string
  readonly name: string
  readonly enabled: boolean
  readonly color: Rgb
  // Its window from the image, its manifest or the collection; with
  // `autoContrast`, the window read with its raster takes its place.
  readonly window: PreviewWindow
  readonly autoContrast: boolean
  // RGB (H&E), drawn as stored: no window or colour.
  readonly trueColor: boolean
  readonly alphaFromIntensity: boolean
}

export interface PreviewImageInfo {
  // The picture's size: the image's shape, its longer side PREVIEW_IMAGE_SIDE.
  readonly width: number
  readonly height: number
  readonly channels: readonly PreviewImageChannel[]
}

export interface PreviewChannelRead {
  readonly raster: PreviewChannelRaster
  // For a channel with `autoContrast`: the window the main view would give
  // it, or its own where that cannot be read.
  readonly window?: PreviewWindow
}

export interface OpenedPreviewImage {
  readonly info: PreviewImageInfo
  readonly readChannel: (id: string, signal: AbortSignal) => Promise<PreviewChannelRead>
}

export interface PreviewImageLoaders {
  // Opens the image the dataset opens with (panelImage.ts).
  readonly loadPanelImage: (
    url: string,
    signal: AbortSignal,
  ) => Promise<PanelImage | null>
  readonly computeAutoChannelContrast: AutoChannelContrastLoader
  readonly readRaster?: typeof readPreviewChannelRaster
}

// Opens a dataset's image for its picture; null for a dataset without an
// image, or with no channels. Throws PreviewUnavailableError when no level of
// the image is small enough. Nothing is read of its tiles until a channel is.
export async function openPreviewImage(
  url: string,
  loaders: PreviewImageLoaders,
  signal: AbortSignal,
): Promise<OpenedPreviewImage | null> {
  const opened = await loaders.loadPanelImage(url, signal)
  throwIfAborted(signal)

  // A flat image is a Visium tissue image, not an image dataset's.
  if (opened?.kind !== 'pyramid') return null

  const { image } = opened
  if (image.channelLoaders.length === 0) return null

  const extent = placedImageExtent(image.loader)
  const frame = previewImageFrame(extent)
  if (frame === null) return null

  if (
    image.channelLoaders.every(
      (channel) =>
        previewChannelReadPixels(pictureLoader(channel), extent, frame) >
        PREVIEW_IMAGE_MAX_CHANNEL_PIXELS,
    )
  ) {
    throw new PreviewUnavailableError({ reason: 'image-too-large' })
  }

  const { settings } = startingSettings(
    image.channelLoaders,
    opened.enabledChannelIds,
    null,
    null,
    opened.channelDefaults,
  )
  const channels = image.channelLoaders.map((channel, index): PreviewImageChannel => {
    const setting = settings[index]
    const trueColor = (channel.info.samplesPerPixel ?? 1) > 1

    return {
      id: channel.info.id,
      name: channel.info.name,
      enabled: setting?.enabled ?? false,
      color: setting?.color ?? channel.info.color,
      window: {
        lo: setting?.contrastMin ?? channel.info.contrast.min,
        hi: setting?.contrastMax ?? channel.info.contrast.max,
      },
      autoContrast: opened.autoContrast && !trueColor && setting?.contrastSet !== true,
      trueColor,
      alphaFromIntensity: channel.info.alphaFromIntensity ?? true,
    }
  })

  return {
    info: { ...frame, channels },
    readChannel: async (id, readSignal) => {
      const index = channels.findIndex((channel) => channel.id === id)
      const channel = image.channelLoaders[index]
      const own = channels[index]
      if (channel === undefined || own === undefined) {
        throw new Error(`The image has no channel ${id}.`)
      }

      const loader = pictureLoader(channel)
      if (
        previewChannelReadPixels(loader, extent, frame) > PREVIEW_IMAGE_MAX_CHANNEL_PIXELS
      ) {
        throw new PreviewUnavailableError({ reason: 'image-too-large' })
      }

      const [raster, window] = await Promise.all([
        (loaders.readRaster ?? readPreviewChannelRaster)(loader, extent, frame, {
          signal: readSignal,
        }),
        own.autoContrast
          ? autoContrastWindow(channel, own.window, loaders, readSignal)
          : undefined,
      ])

      return { raster, ...(window === undefined ? {} : { window }) }
    },
  }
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

// The pixels a channel reads for the picture: the whole of the level it
// needs.
export function previewChannelReadPixels(
  loader: ImagePyramidLoader,
  extent: BBox,
  frame: ScreenshotSize,
): number {
  const level = previewRasterLevel(loader, extent, frame)
  const size = stackImageLevels(loader).find((candidate) => candidate.level === level)

  return size === undefined ? 0 : size.width * size.height
}

// How the previews take the main view's channels.
export type PreviewContrast =
  // Each image keeps its own windows.
  | 'own'
  // Every image takes the main view's window of a channel it shares.
  | 'main'

// A channel of the main view's image.
export interface MainPreviewChannel {
  readonly name: string
  readonly enabled: boolean
  readonly color: Rgb
  readonly window: PreviewWindow
}

export interface PreviewImageChannelsRequest {
  // Null while the main view shows no image.
  readonly main: readonly MainPreviewChannel[] | null
  readonly contrast: PreviewContrast
}

export const OWN_IMAGE_CHANNELS: PreviewImageChannelsRequest = {
  main: null,
  contrast: 'own',
}

// The main view's image channels as the pictures take them: each channel's
// name, and whether it is shown, in what colour and window.
export function mainPreviewChannels(
  channels: readonly MorphologyImageChannel[],
  settings: readonly MorphologyChannelSetting[],
): readonly MainPreviewChannel[] {
  return channels.map((channel) => {
    const setting = settings.find((candidate) => candidate.id === channel.info.id)

    return {
      name: channel.info.name,
      enabled: setting?.enabled ?? false,
      color: setting?.color ?? channel.info.color,
      window: {
        lo: setting?.contrastMin ?? channel.info.contrast.min,
        hi: setting?.contrastMax ?? channel.info.contrast.max,
      },
    }
  })
}

// What a picture holds: its image's channels, and those read so far.
export interface PreviewPicture {
  readonly info: PreviewImageInfo
  readonly rasters: ReadonlyMap<string, PreviewChannelRaster>
  // The windows auto-contrast gave the channels with `autoContrast`.
  readonly windows: ReadonlyMap<string, PreviewWindow>
}

// How a channel is drawn.
export interface PreviewChannelStyle {
  readonly id: string
  readonly color: Rgb
  // Null until its own window is read with its raster.
  readonly window: PreviewWindow | null
  readonly trueColor: boolean
  readonly alphaFromIntensity: boolean
}

// The channels a picture shows, in the image's order: those the main view
// shows, matched by name (case aside), in its colours; the image's own
// windows, or the main view's with `main` contrast. The open dataset is the
// main view's own, so takes its windows either way. A channel the main view
// does not have keeps what the image opens with.
export function previewChannelStyles(
  picture: Pick<PreviewPicture, 'info' | 'windows'>,
  request: PreviewImageChannelsRequest,
  open: boolean,
): readonly PreviewChannelStyle[] {
  const main = new Map(
    (request.main ?? []).map((channel) => [channel.name.toLowerCase(), channel]),
  )

  return picture.info.channels.flatMap((channel) => {
    const followed = main.get(channel.name.toLowerCase())
    if (!(followed?.enabled ?? channel.enabled)) return []

    const ownWindow = channel.autoContrast
      ? (picture.windows.get(channel.id) ?? null)
      : channel.window

    return [
      {
        id: channel.id,
        color: followed?.color ?? channel.color,
        window:
          followed !== undefined && (open || request.contrast === 'main')
            ? followed.window
            : ownWindow,
        trueColor: channel.trueColor,
        alphaFromIntensity: channel.alphaFromIntensity,
      },
    ]
  })
}

// The channels still to read: shown, but without a raster, or without the
// own window they are drawn in.
export function previewChannelsToRead(
  picture: Pick<PreviewPicture, 'rasters'>,
  styles: readonly PreviewChannelStyle[],
): readonly string[] {
  return styles
    .filter(
      (style) =>
        !picture.rasters.has(style.id) || (!style.trueColor && style.window === null),
    )
    .map(({ id }) => id)
}

// The picture as RGBA pixels, row by row: the shown channels read so far,
// each windowed and coloured as the main view's canvas colours a tile
// (numericPixelsToRgba), added as its canvas adds channels ('lighter').
export function tintPreviewPicture(
  picture: Pick<PreviewPicture, 'info' | 'rasters'>,
  styles: readonly PreviewChannelStyle[],
): Uint8ClampedArray<ArrayBuffer> {
  const { width, height } = picture.info
  const pixels = width * height
  // Premultiplied, as the canvas adds them.
  const red = new Float32Array(pixels)
  const green = new Float32Array(pixels)
  const blue = new Float32Array(pixels)
  const alpha = new Float32Array(pixels)

  for (const style of styles) {
    const raster = picture.rasters.get(style.id)
    if (raster === undefined) continue

    if (raster.kind === 'rgba') {
      const { rgba } = raster
      for (let pixel = 0; pixel < pixels; pixel += 1) {
        const offset = pixel * 4
        const share = (rgba[offset + 3] ?? 0) / 255
        red[pixel] = (red[pixel] ?? 0) + (rgba[offset] ?? 0) * share
        green[pixel] = (green[pixel] ?? 0) + (rgba[offset + 1] ?? 0) * share
        blue[pixel] = (blue[pixel] ?? 0) + (rgba[offset + 2] ?? 0) * share
        alpha[pixel] = (alpha[pixel] ?? 0) + (rgba[offset + 3] ?? 0)
      }
      continue
    }

    const { window } = style
    if (window === null) continue

    const range = Math.max(1e-12, window.hi - window.lo)
    const [r, g, b] = style.color
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const sample = raster.values[pixel] ?? Number.NaN
      if (!Number.isFinite(sample)) continue

      const value = Math.min(
        255,
        Math.max(0, Math.round(((sample - window.lo) / range) * 255)),
      )
      if (value === 0) continue

      const opacity = style.alphaFromIntensity ? value : 255
      const share = opacity / 255
      red[pixel] = (red[pixel] ?? 0) + Math.round((r * value) / 255) * share
      green[pixel] = (green[pixel] ?? 0) + Math.round((g * value) / 255) * share
      blue[pixel] = (blue[pixel] ?? 0) + Math.round((b * value) / 255) * share
      alpha[pixel] = (alpha[pixel] ?? 0) + opacity
    }
  }

  const rgba = new Uint8ClampedArray(pixels * 4)
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const opacity = Math.min(255, alpha[pixel] ?? 0)
    if (opacity === 0) continue

    const offset = pixel * 4
    rgba[offset] = (Math.min(255, red[pixel] ?? 0) * 255) / opacity
    rgba[offset + 1] = (Math.min(255, green[pixel] ?? 0) * 255) / opacity
    rgba[offset + 2] = (Math.min(255, blue[pixel] ?? 0) * 255) / opacity
    rgba[offset + 3] = opacity
  }

  return rgba
}

// A channel's picture is read from its overview (an SVS thumbnail) where it
// has one, as the minimap's.
function pictureLoader(channel: MorphologyImageChannel): ImagePyramidLoader {
  return channel.loader.overview ?? channel.loader
}

async function autoContrastWindow(
  channel: MorphologyImageChannel,
  fallback: PreviewWindow,
  loaders: PreviewImageLoaders,
  signal: AbortSignal,
): Promise<PreviewWindow> {
  try {
    const contrast = await loaders.computeAutoChannelContrast(channel, { signal })
    return { lo: contrast.min, hi: contrast.max }
  } catch (error) {
    if (isAbortError(error)) throw error
    // The channel keeps its window, as in a panel; the picture still draws.
    return fallback
  }
}
