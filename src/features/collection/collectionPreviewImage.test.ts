import { describe, expect, it, vi } from 'vitest'
import {
  imagePixels,
  micrometers,
  type BBox,
  type TileIndex,
  type UnitsDescriptor,
} from '../../data/coords'
import type { ImagePyramidChannelInfo, ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import { numericPixelsToRgba } from '../../zarr/omeZarrPixels'
import { PreviewUnavailableError } from './collectionPreviewData'
import {
  mainPreviewChannels,
  openPreviewImage,
  previewChannelStyles,
  previewChannelsToRead,
  previewImageFrame,
  tintPreviewPicture,
  type PreviewChannelStyle,
  type PreviewImageChannel,
  type PreviewImageLoaders,
  type PreviewPicture,
} from './collectionPreviewImage'
import type { PanelImage } from './panelImage'
import type { PreviewChannelRaster } from './previewImageRaster'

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
  {
    numLevels = 4,
    width = 4096,
    height = 2048,
    micrometersPerPixel = 1,
    overview = false,
  } = {},
): ImagePyramidLoader {
  const tileSize = (level: number) => 512 * 2 ** level * micrometersPerPixel
  const loader = {
    url: `https://example.test/${name}.tif`,
    units: { ...UNITS, micrometersPerPixel: micrometers(micrometersPerPixel) },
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
    // A thumbnail of 1,000 pixels across the whole slide.
    ...(overview
      ? {
          overview: fakeLoader(`${name}-thumbnail`, {
            numLevels: 1,
            width: 1000,
            height: (1000 * height) / width,
            micrometersPerPixel: (width * micrometersPerPixel) / 1000,
          }),
        }
      : {}),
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
    name: id.toUpperCase(),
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

const RASTER: PreviewChannelRaster = { kind: 'samples', values: new Uint16Array(4) }

function loaders(
  image: PanelImage | null,
  computeAutoChannelContrast: PreviewImageLoaders['computeAutoChannelContrast'] = vi.fn(
    async () => ({ min: 100, max: 900, histogram: {} as never }),
  ),
) {
  return {
    loadPanelImage: vi.fn(async () => image),
    computeAutoChannelContrast,
    readRaster: vi.fn<NonNullable<PreviewImageLoaders['readRaster']>>(async () => RASTER),
  } satisfies PreviewImageLoaders
}

const signal = () => new AbortController().signal

function pyramid(image: MorphologyImage, extra: Partial<PanelImage> = {}): PanelImage {
  return {
    kind: 'pyramid',
    image,
    enabledChannelIds: undefined,
    autoContrast: true,
    ...extra,
  } as PanelImage
}

describe('openPreviewImage', () => {
  it('lists the channels as the image opens, reading no tile', async () => {
    const image = fakeImage([
      channelInfo('dapi', { color: [0, 0, 255] }),
      channelInfo('cd45', { color: [0, 255, 0] }),
      channelInfo('rgb', { samplesPerPixel: 3 }),
    ])
    const given = loaders(
      pyramid(image, {
        enabledChannelIds: ['dapi', 'rgb'],
        // The collection's window for DAPI is kept.
        channelDefaults: { dapi: { contrast: [10, 20] } },
      }),
    )

    const opened = await openPreviewImage('https://example.test/a.json', given, signal())

    // The image's shape, its longer side 512 px.
    expect(opened?.info).toMatchObject({ width: 512, height: 256 })
    expect(opened?.info.channels).toEqual([
      {
        id: 'dapi',
        name: 'DAPI',
        enabled: true,
        color: [0, 0, 255],
        window: { lo: 10, hi: 20 },
        autoContrast: false,
        trueColor: false,
        alphaFromIntensity: true,
      },
      {
        id: 'cd45',
        name: 'CD45',
        enabled: false,
        color: [0, 255, 0],
        window: { lo: 0, hi: 65535 },
        autoContrast: true,
        trueColor: false,
        alphaFromIntensity: true,
      },
      {
        id: 'rgb',
        name: 'RGB',
        enabled: true,
        color: [255, 255, 255],
        window: { lo: 0, hi: 65535 },
        autoContrast: false,
        trueColor: true,
        alphaFromIntensity: true,
      },
    ])
    expect(given.readRaster).not.toHaveBeenCalled()
    expect(given.computeAutoChannelContrast).not.toHaveBeenCalled()
  })

  it('reads a channel at the picture’s size, with the window auto-contrast gives it', async () => {
    const image = fakeImage([channelInfo('dapi'), channelInfo('cd45')])
    const given = loaders(pyramid(image))
    const opened = await openPreviewImage('https://example.test/a.json', given, signal())

    expect(await opened?.readChannel('cd45', signal())).toEqual({
      raster: RASTER,
      window: { lo: 100, hi: 900 },
    })
    const [loader, extent, frame] = given.readRaster.mock.calls[0] ?? []
    expect(loader).toBe(image.channelLoaders[1]?.loader)
    expect(extent).toEqual({ minX: 0, minY: 0, maxX: 4096, maxY: 2048 })
    expect(frame).toEqual({ width: 512, height: 256 })
    expect(vi.mocked(given.computeAutoChannelContrast).mock.calls[0]?.[0].info.id).toBe(
      'cd45',
    )
  })

  it('keeps a window whose auto-contrast fails', async () => {
    const given = loaders(
      pyramid(fakeImage([channelInfo('dapi')])),
      vi.fn(async () => {
        throw new Error('HTTP 500')
      }),
    )
    const opened = await openPreviewImage('https://example.test/a.json', given, signal())

    expect((await opened?.readChannel('dapi', signal()))?.window).toEqual({
      lo: 0,
      hi: 65535,
    })
  })

  it('reads an SVS slide from its thumbnail, as the minimap does', async () => {
    const image = fakeImage([channelInfo('rgb', { samplesPerPixel: 3 })], {
      numLevels: 1,
      width: 40_000,
      height: 20_000,
      overview: true,
    })
    const given = loaders(pyramid(image, { autoContrast: false }))
    const opened = await openPreviewImage('https://example.test/a.json', given, signal())

    await opened?.readChannel('rgb', signal())
    expect(given.readRaster.mock.calls[0]?.[0].url).toBe(
      'https://example.test/rgb-thumbnail.tif',
    )
  })

  it('leaves an image without a level of 2,048 × 2,048 or less to be opened', async () => {
    const tooLarge = loaders(
      pyramid(
        fakeImage([channelInfo('dapi')], { numLevels: 1, width: 4096, height: 1025 }),
      ),
    )
    const error = await openPreviewImage(
      'https://example.test/a.json',
      tooLarge,
      signal(),
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(PreviewUnavailableError)
    expect((error as PreviewUnavailableError).unavailable).toEqual({
      reason: 'image-too-large',
    })
    expect(tooLarge.readRaster).not.toHaveBeenCalled()

    const largest = loaders(
      pyramid(
        fakeImage([channelInfo('dapi')], { numLevels: 1, width: 2048, height: 2048 }),
      ),
    )
    expect(
      await openPreviewImage('https://example.test/a.json', largest, signal()),
    ).not.toBe(null)
  })

  it('has no picture without an image, a pyramid or a channel', async () => {
    expect(
      await openPreviewImage('https://example.test/a.json', loaders(null), signal()),
    ).toBe(null)
    expect(
      await openPreviewImage(
        'https://example.test/a.json',
        loaders({
          kind: 'flat',
          image: { url: 'https://example.test/tissue.png' } as never,
        }),
        signal(),
      ),
    ).toBe(null)
    expect(
      await openPreviewImage(
        'https://example.test/a.json',
        loaders(pyramid(fakeImage([]))),
        signal(),
      ),
    ).toBe(null)
  })

  it('stops when aborted', async () => {
    const controller = new AbortController()
    const given = loaders(pyramid(fakeImage([channelInfo('dapi')])))
    given.loadPanelImage.mockImplementation(async () => {
      controller.abort()
      return pyramid(fakeImage([channelInfo('dapi')]))
    })

    await expect(
      openPreviewImage('https://example.test/a.json', given, controller.signal),
    ).rejects.toThrow()
  })
})

function channel(
  id: string,
  extra: Partial<PreviewImageChannel> = {},
): PreviewImageChannel {
  return {
    id,
    name: id.toUpperCase(),
    enabled: false,
    color: [255, 255, 255],
    window: { lo: 0, hi: 1000 },
    autoContrast: false,
    trueColor: false,
    alphaFromIntensity: true,
    ...extra,
  }
}

function picture(
  channels: readonly PreviewImageChannel[],
  extra: Partial<PreviewPicture> = {},
): PreviewPicture {
  return {
    info: { width: 2, height: 1, channels },
    rasters: new Map(),
    windows: new Map(),
    ...extra,
  }
}

function style(
  id: string,
  extra: Partial<PreviewChannelStyle> = {},
): PreviewChannelStyle {
  return {
    id,
    color: [255, 255, 255],
    window: { lo: 0, hi: 255 },
    trueColor: false,
    alphaFromIntensity: true,
    ...extra,
  }
}

describe('previewChannelStyles', () => {
  const channels = [
    channel('dapi', { enabled: true, color: [0, 0, 255] }),
    channel('cd45', { autoContrast: true }),
    channel('ki67', { enabled: true }),
  ]
  const dapi = {
    // Matched by name, case aside.
    name: 'dapi',
    enabled: true,
    color: [0, 255, 255] as const,
    window: { lo: 5, hi: 50 },
  }
  const main = [
    dapi,
    {
      name: 'CD45',
      enabled: true,
      color: [0, 255, 0] as const,
      window: { lo: 7, hi: 70 },
    },
    {
      name: 'KI67',
      enabled: false,
      color: [255, 0, 0] as const,
      window: { lo: 1, hi: 2 },
    },
  ]

  it('shows the image’s own channels while the main view shows no image', () => {
    expect(
      previewChannelStyles(
        picture(channels),
        { main: null, contrast: 'main' },
        false,
      ).map(({ id, color, window }) => [id, color, window]),
    ).toEqual([
      ['dapi', [0, 0, 255], { lo: 0, hi: 1000 }],
      ['ki67', [255, 255, 255], { lo: 0, hi: 1000 }],
    ])
  })

  it('shows the main view’s channels in its colours, in each image’s own windows', () => {
    const styles = previewChannelStyles(
      picture(channels, { windows: new Map([['cd45', { lo: 3, hi: 30 }]]) }),
      { main, contrast: 'own' },
      false,
    )

    expect(styles.map(({ id, color, window }) => [id, color, window])).toEqual([
      ['dapi', [0, 255, 255], { lo: 0, hi: 1000 }],
      ['cd45', [0, 255, 0], { lo: 3, hi: 30 }],
    ])
    // CD45's own window is read with its raster.
    expect(
      previewChannelStyles(picture(channels), { main, contrast: 'own' }, false)[1]
        ?.window,
    ).toBe(null)
  })

  it('takes the main view’s windows across images, and always for the open one', () => {
    const shared = previewChannelStyles(
      picture(channels),
      { main, contrast: 'main' },
      false,
    )
    const open = previewChannelStyles(picture(channels), { main, contrast: 'own' }, true)

    for (const styles of [shared, open]) {
      expect(styles.map(({ id, window }) => [id, window])).toEqual([
        ['dapi', { lo: 5, hi: 50 }],
        ['cd45', { lo: 7, hi: 70 }],
      ])
    }
  })

  it('keeps what the image opens with for a channel the main view lacks', () => {
    const styles = previewChannelStyles(
      picture(channels),
      { main: [dapi], contrast: 'main' },
      false,
    )

    expect(styles.map(({ id, color, window }) => [id, color, window])).toEqual([
      ['dapi', [0, 255, 255], { lo: 5, hi: 50 }],
      ['ki67', [255, 255, 255], { lo: 0, hi: 1000 }],
    ])
  })
})

describe('previewChannelsToRead', () => {
  it('reads a shown channel without a raster, or without its own window', () => {
    const styles = [
      style('dapi'),
      style('cd45', { window: null }),
      style('rgb', { window: null, trueColor: true }),
    ]
    const read = picture([], {
      rasters: new Map([
        ['dapi', RASTER],
        ['cd45', RASTER],
      ]),
    })

    expect(previewChannelsToRead(picture([]), styles)).toEqual(['dapi', 'cd45', 'rgb'])
    // CD45 has its raster but no window yet; RGB needs none.
    expect(previewChannelsToRead(read, styles)).toEqual(['cd45', 'rgb'])
  })
})

describe('tintPreviewPicture', () => {
  it('colours a channel as the main view’s canvas colours a tile', () => {
    const values = new Uint16Array([0, 250, 500, 1000])
    const opaque = style('dapi', {
      color: [0, 128, 255],
      window: { lo: 0, hi: 1000 },
      alphaFromIntensity: false,
    })
    const tinted = tintPreviewPicture(
      {
        info: { width: 4, height: 1, channels: [] },
        rasters: new Map([['dapi', { kind: 'samples', values }]]),
      },
      [opaque],
    )

    // An opaque channel matches numericPixelsToRgba, but leaves 0 unpainted.
    const expected = numericPixelsToRgba(values, 4, 1, {
      displayWindow: { lo: 0, hi: 1000 },
      color: [0, 128, 255],
      alphaFromIntensity: false,
    }).rgba
    expect([...tinted.slice(4)]).toEqual([...expected.slice(4)])
    expect([...tinted.slice(0, 4)]).toEqual([0, 0, 0, 0])
  })

  it('adds channels, as the canvas’s lighter blending does', () => {
    const tinted = tintPreviewPicture(
      {
        info: { width: 2, height: 1, channels: [] },
        rasters: new Map<string, PreviewChannelRaster>([
          ['red', { kind: 'samples', values: new Uint8Array([255, 0]) }],
          ['blue', { kind: 'samples', values: new Uint8Array([255, 255]) }],
          ['rgb', { kind: 'rgba', rgba: new Uint8ClampedArray(8) }],
        ]),
      },
      [
        style('red', { color: [255, 0, 0] }),
        style('blue', { color: [0, 0, 255] }),
        // Uncovered: adds nothing.
        style('rgb', { window: null, trueColor: true }),
        // Not read yet: not drawn.
        style('missing', { color: [0, 255, 0] }),
      ],
    )

    expect([...tinted]).toEqual([255, 0, 255, 255, 0, 0, 255, 255])
  })

  it('draws an RGB channel as stored, and a float channel’s gaps transparent', () => {
    const tinted = tintPreviewPicture(
      {
        info: { width: 2, height: 1, channels: [] },
        rasters: new Map<string, PreviewChannelRaster>([
          ['f', { kind: 'samples', values: new Float32Array([Number.NaN, 0]) }],
          [
            'rgb',
            { kind: 'rgba', rgba: new Uint8ClampedArray([0, 0, 0, 0, 10, 20, 30, 255]) },
          ],
        ]),
      },
      [style('f', { window: { lo: 0, hi: 1 } }), style('rgb', { trueColor: true })],
    )

    expect([...tinted]).toEqual([0, 0, 0, 0, 10, 20, 30, 255])
  })
})

describe('mainPreviewChannels', () => {
  it('names each of the main view’s channels with its shown state, colour and window', () => {
    const image = fakeImage([channelInfo('dapi'), channelInfo('cd45')])

    expect(
      mainPreviewChannels(image.channelLoaders, [
        {
          id: 'cd45',
          enabled: true,
          color: [0, 255, 0],
          contrastMin: 4,
          contrastMax: 40,
        },
      ]),
    ).toEqual([
      {
        name: 'DAPI',
        enabled: false,
        color: [255, 255, 255],
        window: { lo: 0, hi: 65535 },
      },
      { name: 'CD45', enabled: true, color: [0, 255, 0], window: { lo: 4, hi: 40 } },
    ])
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
