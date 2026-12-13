import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MorphologyCanvasChannel } from '../../components/MorphologyCanvas'
import {
  imagePixels,
  micrometers,
  type BBox,
  type TileIndex,
  type UnitsDescriptor,
} from '../../data/coords'
import type { ImagePyramidChannelInfo, ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type {
  ScreenshotImageOptions,
  ScreenshotImageSource,
} from '../screenshot/screenshotImage'
import { PreviewUnavailableError } from './collectionPreviewData'
import {
  loadPreviewImage,
  previewImageFrame,
  type PreviewImageLoaders,
} from './collectionPreviewImage'
import type { PanelImage } from './panelImage'

// The compositor is the screenshot's, tested with it: here it records what it
// is asked to draw.
const composed = vi.hoisted(() => ({
  calls: [] as {
    source: ScreenshotImageSource
    options: ScreenshotImageOptions
    drawn: boolean
    disposed: boolean
  }[],
  failure: null as Error | null,
}))

vi.mock('../screenshot/screenshotImage', () => ({
  ScreenshotImageComposer: class {
    private readonly call: (typeof composed.calls)[number]

    constructor(source: ScreenshotImageSource, options: ScreenshotImageOptions) {
      this.call = { source, options, drawn: false, disposed: false }
      composed.calls.push(this.call)
    }

    drawTile(): Promise<void> {
      if (composed.failure !== null) return Promise.reject(composed.failure)
      this.call.drawn = true
      return Promise.resolve()
    }

    dispose(): void {
      this.call.disposed = true
    }
  },
}))

beforeEach(() => {
  composed.calls = []
  composed.failure = null
})

const UNITS: UnitsDescriptor = {
  dataUnit: 'micrometer',
  imageUnit: 'pixel',
  micrometersPerPixel: micrometers(1),
  origin: 'top-left',
  imageYAxis: 'down',
}

// A 4,096 × 2,048 µm image at 1 µm a pixel in tiles of 512 pixels, each
// level half the last.
function fakeLoader(
  name: string,
  { numLevels = 4, width = 4096, height = 2048, overview = false } = {},
): ImagePyramidLoader {
  const tileSize = (level: number) => 512 * 2 ** level
  const loader = {
    url: `https://example.test/${name}.tif`,
    units: UNITS,
    tileWidth: imagePixels(512),
    tileHeight: imagePixels(512),
    numLevels,
    imageWidth: imagePixels(width),
    imageHeight: imagePixels(height),
    channels: [],
    bestLevel: (deckScale: number) =>
      Math.min(numLevels - 1, Math.max(0, Math.floor(Math.log2(1 / deckScale)))),
    tilesForBbox: (): readonly TileIndex[] => [],
    tilesForLevel: (): readonly TileIndex[] => [],
    tileBounds: (level: number, col: number, row: number): BBox => ({
      minX: micrometers(col * tileSize(level)),
      maxX: micrometers((col + 1) * tileSize(level)),
      minY: micrometers(row * tileSize(level)),
      maxY: micrometers((row + 1) * tileSize(level)),
    }),
    tileSourceSize: () => ({ width: imagePixels(512), height: imagePixels(512) }),
    loadTile: vi.fn(),
    ...(overview ? { overview: fakeLoader(`${name}-thumbnail`, { numLevels: 1 }) } : {}),
  }

  return loader as unknown as ImagePyramidLoader
}

function channelInfo(
  id: string,
  extra: Partial<ImagePyramidChannelInfo> = {},
): ImagePyramidChannelInfo {
  return {
    id,
    index: 0,
    name: id,
    color: [255, 255, 255],
    contrast: { min: 0, max: 65535 },
    ...extra,
  } as ImagePyramidChannelInfo
}

function fakeImage(
  channels: readonly ImagePyramidChannelInfo[],
  loaderOptions: Parameters<typeof fakeLoader>[1] = {},
): MorphologyImage {
  const channelLoaders = channels.map((info) => ({
    info,
    loader: fakeLoader(info.id, loaderOptions),
  }))

  return {
    url: 'https://example.test/image.ome.tif',
    loader: channelLoaders[0]?.loader ?? fakeLoader('image', loaderOptions),
    channels,
    channelLoaders,
  } as unknown as MorphologyImage
}

function loaders(
  image: PanelImage | null,
  computeAutoChannelContrast: PreviewImageLoaders['computeAutoChannelContrast'] = vi.fn(
    async () => ({ min: 100, max: 900, histogram: {} as never }),
  ),
) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({}),
  } as unknown as HTMLCanvasElement

  return {
    canvas,
    loaders: {
      loadPanelImage: vi.fn(async () => image),
      computeAutoChannelContrast,
      createCanvas: () => canvas,
    } satisfies PreviewImageLoaders,
  }
}

const signal = () => new AbortController().signal

function drawnChannels(): readonly MorphologyCanvasChannel[] {
  return composed.calls[0]?.source.channels ?? []
}

describe('loadPreviewImage', () => {
  it('draws the channels the image opens with, auto-contrasted, at a level this size needs', async () => {
    const image = fakeImage([
      channelInfo('dapi', { color: [0, 0, 255] }),
      channelInfo('cd45', { color: [0, 255, 0] }),
      channelInfo('ki67', { color: [255, 0, 0] }),
    ])
    const { loaders: given, canvas } = loaders({
      kind: 'pyramid',
      image,
      enabledChannelIds: ['dapi', 'ki67'],
      autoContrast: true,
      // The collection's window for DAPI is kept.
      channelDefaults: { dapi: { contrast: [10, 20] } },
    })

    const picture = await loadPreviewImage('https://example.test/a.json', given, signal())

    // The image's shape, its longer side 512 px.
    expect(picture).toEqual({ image: canvas, width: 512, height: 256 })
    expect([canvas.width, canvas.height]).toEqual([512, 256])
    expect(composed.calls).toHaveLength(1)
    expect(composed.calls[0]).toMatchObject({
      options: { frame: { width: 512, height: 256 }, scale: 1 },
      drawn: true,
      disposed: true,
    })
    // 4,096 µm over 512 px: the level of 8 µm pixels.
    const { viewState } = composed.calls[0]?.options ?? {}
    expect(viewState?.zoom).toBe(-3)
    expect(viewState?.target.slice(0, 2)).toEqual([2048, -1024])

    // The channels on, in their colours; only the one without a window of
    // its own is auto-contrasted.
    expect(drawnChannels().map(({ id, color }) => [id, color])).toEqual([
      ['dapi', [0, 0, 255]],
      ['ki67', [255, 0, 0]],
    ])
    expect(given.computeAutoChannelContrast).toHaveBeenCalledTimes(1)
    expect(vi.mocked(given.computeAutoChannelContrast).mock.calls[0]?.[0].info.id).toBe(
      'ki67',
    )
    expect(drawnChannels()[0]?.contrast).toEqual({ lo: 10, hi: 20 })
    expect(drawnChannels()[1]?.contrast).toEqual({ lo: 100, hi: 900 })
  })

  it('keeps a window whose auto-contrast fails, and draws an RGB image as it is', async () => {
    const failing = vi.fn(async () => {
      throw new Error('HTTP 500')
    })
    const { loaders: given } = loaders(
      {
        kind: 'pyramid',
        image: fakeImage([channelInfo('dapi')]),
        enabledChannelIds: undefined,
        autoContrast: true,
      },
      failing,
    )

    expect(
      await loadPreviewImage('https://example.test/a.json', given, signal()),
    ).not.toBe(null)
    expect(failing).toHaveBeenCalledTimes(1)
    expect(drawnChannels()[0]?.contrast).toEqual({ lo: 0, hi: 65535 })

    composed.calls = []
    const rgb = loaders({
      kind: 'pyramid',
      image: fakeImage([channelInfo('rgb', { samplesPerPixel: 3 })]),
      enabledChannelIds: undefined,
      autoContrast: true,
    })
    await loadPreviewImage('https://example.test/b.json', rgb.loaders, signal())
    expect(rgb.loaders.computeAutoChannelContrast).not.toHaveBeenCalled()
    expect(drawnChannels().map(({ id }) => id)).toEqual(['rgb'])
  })

  it('draws an SVS slide from its thumbnail, as the minimap does', async () => {
    const image = fakeImage([channelInfo('rgb', { samplesPerPixel: 3 })], {
      numLevels: 1,
      width: 40_000,
      height: 20_000,
      overview: true,
    })
    const { loaders: given } = loaders({
      kind: 'pyramid',
      image,
      enabledChannelIds: undefined,
      autoContrast: false,
    })

    expect(
      await loadPreviewImage('https://example.test/a.json', given, signal()),
    ).not.toBe(null)
    expect(drawnChannels()[0]?.loader.url).toBe('https://example.test/rgb-thumbnail.tif')
  })

  it('leaves an image without a small level to be opened, reading nothing', async () => {
    // One level of 8,192 × 4,096 pixels: 32 megapixels.
    const image = fakeImage([channelInfo('dapi')], {
      numLevels: 1,
      width: 8192,
      height: 4096,
    })
    const { loaders: given } = loaders({
      kind: 'pyramid',
      image,
      enabledChannelIds: undefined,
      autoContrast: true,
    })

    const error = await loadPreviewImage(
      'https://example.test/a.json',
      given,
      signal(),
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(PreviewUnavailableError)
    expect((error as PreviewUnavailableError).unavailable).toEqual({
      reason: 'image-too-large',
    })
    expect(given.computeAutoChannelContrast).not.toHaveBeenCalled()
    expect(composed.calls).toHaveLength(0)
  })

  it('draws four channels of 2,048 × 2,048 pixels, but not five', async () => {
    const options = { numLevels: 1, width: 2048, height: 2048 }
    const ids = ['a', 'b', 'c', 'd', 'e']
    const picture = (enabled: readonly string[]) =>
      loadPreviewImage(
        'https://example.test/a.json',
        loaders({
          kind: 'pyramid',
          image: fakeImage(
            ids.map((id) => channelInfo(id)),
            options,
          ),
          enabledChannelIds: enabled,
          autoContrast: false,
        }).loaders,
        signal(),
      )

    expect(await picture(ids.slice(0, 4))).not.toBe(null)
    await expect(picture(ids)).rejects.toBeInstanceOf(PreviewUnavailableError)
  })

  it('has no picture without an image, a pyramid or a channel on', async () => {
    expect(
      await loadPreviewImage(
        'https://example.test/a.json',
        loaders(null).loaders,
        signal(),
      ),
    ).toBe(null)
    expect(
      await loadPreviewImage(
        'https://example.test/a.json',
        loaders({
          kind: 'flat',
          image: { url: 'https://example.test/tissue.png' } as never,
        }).loaders,
        signal(),
      ),
    ).toBe(null)
    expect(
      await loadPreviewImage(
        'https://example.test/a.json',
        loaders({
          kind: 'pyramid',
          image: fakeImage([channelInfo('dapi')]),
          enabledChannelIds: [],
          autoContrast: true,
        }).loaders,
        signal(),
      ),
    ).toBe(null)
    expect(composed.calls).toHaveLength(0)
  })

  it('reports a failed read, and lets the compositor go', async () => {
    composed.failure = new Error('A tile of dapi could not be read: HTTP 503')
    const { loaders: given } = loaders({
      kind: 'pyramid',
      image: fakeImage([channelInfo('dapi')]),
      enabledChannelIds: undefined,
      autoContrast: false,
    })

    await expect(
      loadPreviewImage('https://example.test/a.json', given, signal()),
    ).rejects.toThrow('HTTP 503')
    expect(composed.calls[0]?.disposed).toBe(true)
  })

  it('stops when aborted', async () => {
    const controller = new AbortController()
    const { loaders: given } = loaders({
      kind: 'pyramid',
      image: fakeImage([channelInfo('dapi')]),
      enabledChannelIds: undefined,
      autoContrast: false,
    })
    given.loadPanelImage.mockImplementation(async () => {
      controller.abort()
      return {
        kind: 'pyramid',
        image: fakeImage([channelInfo('dapi')]),
        enabledChannelIds: undefined,
        autoContrast: false,
      }
    })

    await expect(
      loadPreviewImage('https://example.test/a.json', given, controller.signal),
    ).rejects.toThrow()
    expect(composed.calls).toHaveLength(0)
  })
})

describe('previewImageFrame', () => {
  it('fits the extent’s shape into 512 px', () => {
    const extent = (width: number, height: number): BBox => ({
      minX: micrometers(10),
      minY: micrometers(20),
      maxX: micrometers(10 + width),
      maxY: micrometers(20 + height),
    })

    expect(previewImageFrame(extent(1000, 3000))).toEqual({ width: 171, height: 512 })
    expect(previewImageFrame(extent(100, 100))).toEqual({ width: 512, height: 512 })
    expect(previewImageFrame(extent(100_000, 10))).toEqual({ width: 512, height: 1 })
    expect(previewImageFrame(extent(0, 100))).toBe(null)
  })
})
