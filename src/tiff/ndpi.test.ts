import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeTiffChunkSamples } from '../codecs/tiffTile'
import { morphologyImageFromPyramidLoader } from '../data/morphologyImage'
import { clearOpenTiffFiles, openTiff } from './loader'
import {
  isNdpiUrl,
  ndpiBandByteRange,
  ndpiBlockDecodeOptions,
  ndpiBlockJpeg,
  ndpiBlocksForWindow,
  ndpiBlockWindow,
  ndpiDcWindow,
  ndpiDefaultPlane,
  ndpiPlanes,
  ndpiLevelGeometry,
  ndpiTileBytes,
  parseNdpiJpegHeader,
} from './ndpi'
import type { NdpiIfdSummary, NdpiLevelGeometry, NdpiPlanOptions } from './ndpi'
import { svsChannelInfo } from './svs'
import {
  decodeWholeJpeg,
  mcuStarts,
  NDPI_FIXTURE_SIZES,
  ndpiFixtureFile,
  ndpiFixtureJpeg,
  sparseNdpiFixture,
  withZeroFrameWidth,
} from '../test/ndpiFixtures'
import type { NdpiFixtureJpeg } from '../test/ndpiFixtures'
import {
  stubRangeFetch,
  TIFF_LONG,
  TIFF_RATIONAL,
  TIFF_SHORT,
} from '../test/tiffFixtures'

beforeEach(() => {
  clearOpenTiffFiles()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('NDPI detection', () => {
  it('recognizes NDPI file names', () => {
    expect(isNdpiUrl('https://example.test/slides/kidney.ndpi')).toBe(true)
    expect(isNdpiUrl('https://example.test/slides/KIDNEY.NDPI?token=1')).toBe(true)
    expect(isNdpiUrl('https://example.test/slides/kidney.ndpi.json')).toBe(false)
    expect(isNdpiUrl('https://example.test/slides/kidney.tif')).toBe(false)
  })

  it("recognizes Zenodo's file URLs, which end in /content", () => {
    expect(isNdpiUrl('https://zenodo.org/api/records/1/files/CMU-1.ndpi/content')).toBe(
      true,
    )
    expect(isNdpiUrl('https://zenodo.org/api/records/1/files/CMU-1.svs/content')).toBe(
      false,
    )
  })
})

describe('ndpiPlanes', () => {
  it('reads the levels largest first, leaving out the macro image and the map', () => {
    expect(
      ndpiPlanes([
        summary(0, 68_096, 37_632, 40),
        summary(1, 34_048, 18_816, 20),
        summary(2, 17_024, 9_408, 10),
        summary(3, 1_048, 356, -1),
        summary(4, 600, 203, -2),
      ]),
    ).toEqual([{ zOffset: 0, levels: [0, 1, 2] }])
  })

  it('has a plane for each Z offset, lowest first, whatever order the IFDs come in', () => {
    // One plane after another.
    expect(
      ndpiPlanes([
        summary(0, 4_000, 2_000, 40, -1_000),
        summary(1, 2_000, 1_000, 20, -1_000),
        summary(2, 4_000, 2_000, 40, 0),
        summary(3, 2_000, 1_000, 20, 0),
        summary(4, 1_000, 500, 10, 0),
        summary(5, 4_000, 2_000, 40, 2_000),
        summary(6, 2_000, 1_000, 20, 2_000),
      ]),
    ).toEqual([
      { zOffset: -1_000, levels: [0, 1] },
      { zOffset: 0, levels: [2, 3, 4] },
      { zOffset: 2_000, levels: [5, 6] },
    ])
    // Each level of every plane in turn: planes are told apart by offset.
    expect(
      ndpiPlanes([
        summary(0, 4_000, 2_000, 40, 0),
        summary(1, 4_000, 2_000, 40, -1_000),
        summary(2, 4_000, 2_000, 40, 2_000),
        summary(3, 2_000, 1_000, 20, 0),
        summary(4, 2_000, 1_000, 20, -1_000),
        summary(5, 2_000, 1_000, 20, 2_000),
        summary(6, 1_000, 500, 10, 0),
      ]),
    ).toEqual([
      { zOffset: -1_000, levels: [1, 4] },
      { zOffset: 0, levels: [0, 3, 6] },
      { zOffset: 2_000, levels: [2, 5] },
    ])
  })

  it('keeps the levels of a plane that shrink', () => {
    expect(
      ndpiPlanes([
        summary(0, 4_000, 2_000, 40),
        summary(1, 2_000, 1_000, 20),
        summary(2, 2_000, 1_000, 20),
        summary(3, 1_000, 500, 10),
      ]),
    ).toEqual([{ zOffset: 0, levels: [0, 1, 3] }])
  })

  it('takes an image with no Z offset tag to lie at the centre', () => {
    expect(
      ndpiPlanes([
        { index: 0, width: 4_000, height: 2_000, magnification: 40 },
        { index: 1, width: 2_000, height: 1_000, magnification: 20, zOffset: 0 },
        summary(2, 4_000, 2_000, 40, 500),
      ]),
    ).toEqual([
      { zOffset: 0, levels: [0, 1] },
      { zOffset: 500, levels: [2] },
    ])
  })

  it('has no planes without a pyramid image', () => {
    expect(ndpiPlanes([summary(0, 1_048, 356, -1)])).toEqual([])
  })
})

describe('ndpiDefaultPlane', () => {
  const plane = (zOffset: number) => ({ zOffset, levels: [0] })

  it('is the plane at the slide centre', () => {
    expect(ndpiDefaultPlane([plane(-2_000), plane(0), plane(2_000)])).toBe(1)
  })

  it('is the first plane when none is at the centre', () => {
    expect(ndpiDefaultPlane([plane(-2_000), plane(1_000)])).toBe(0)
    expect(ndpiDefaultPlane([])).toBe(0)
  })
})

describe('parseNdpiJpegHeader', () => {
  it('reads the MCU size, restart interval, and where the scan starts', () => {
    const header = parseNdpiJpegHeader(ndpiFixtureJpeg('level0'))

    expect(header).toMatchObject({
      mcuWidth: 16,
      mcuHeight: 16,
      components: 3,
      restartInterval: 4,
    })
    expect(header.length).toBe(mcuStarts(ndpiFixtureJpeg('level0'))[0])
    expect(parseNdpiJpegHeader(ndpiFixtureJpeg('level1'))).toMatchObject({
      mcuWidth: 8,
      mcuHeight: 8,
      restartInterval: 2,
    })
    expect(parseNdpiJpegHeader(ndpiFixtureJpeg('level2')).restartInterval).toBe(0)
  })

  it('points at the frame size it patches', () => {
    const jpeg = ndpiFixtureJpeg('level0')
    const { frameSizeOffset } = parseNdpiJpegHeader(jpeg)

    expect(((jpeg[frameSizeOffset] ?? 0) << 8) | (jpeg[frameSizeOffset + 1] ?? 0)).toBe(
      44,
    )
    expect(
      ((jpeg[frameSizeOffset + 2] ?? 0) << 8) | (jpeg[frameSizeOffset + 3] ?? 0),
    ).toBe(118)
  })

  it('refuses streams it cannot cut into blocks', () => {
    const progressive = ndpiFixtureJpeg('level1')
    progressive[frameMarkerOffset(progressive) + 1] = 0xc2

    expect(() => parseNdpiJpegHeader(progressive)).toThrow('SOF marker 0xc2')
    expect(() => parseNdpiJpegHeader(new Uint8Array([0, 1, 2]))).toThrow(
      'does not start with a JPEG image',
    )
    expect(() => parseNdpiJpegHeader(ndpiFixtureJpeg('level1').subarray(0, 300))).toThrow(
      'ends before its scan starts',
    )
  })
})

describe('ndpiLevelGeometry', () => {
  it('lays out restart intervals along MCU rows', () => {
    const geometry = fixtureGeometry('level0')

    expect(geometry).toMatchObject({
      mcuRows: 3,
      intervalMcus: 4,
      intervalsPerRow: 2,
      // The default plan reads this small level as one block.
      bandMcuRows: 3,
      blockIntervals: 2,
    })
    expect(geometry.header.byteLength).toBe(mcuStarts(ndpiFixtureJpeg('level0'))[0])
  })

  it('shrinks bands, by halving, to the byte and decode limits', () => {
    expect(
      fixtureGeometry('level1', { tileHeight: 32, bandTargetBytes: 1_000 }).bandMcuRows,
    ).toBe(1)
    expect(
      fixtureGeometry('level1', { tileHeight: 32, blockMaxBytes: 2 * 8 * 59 * 3 })
        .bandMcuRows,
    ).toBe(2)
    expect(fixtureGeometry('level1', { blockTargetWidth: 16 }).blockIntervals).toBe(1)
  })

  it('checks the restart offsets against the image size', () => {
    const jpeg = ndpiFixtureJpeg('level1')
    const starts = mcuStarts(jpeg)
    const geometry = (intervalStarts: readonly number[], header = jpeg) =>
      ndpiLevelGeometry({
        width: 59,
        height: 22,
        samplesPerPixel: 3,
        header,
        intervalStarts,
        streamLength: jpeg.byteLength,
      })

    expect(() => geometry(starts.slice(1))).toThrow('not where its JPEG scan starts')
    expect(() => geometry([...starts, jpeg.byteLength - 4])).toThrow(
      'lists 13 restart intervals; its size needs 12',
    )
    expect(() => geometry([starts[0] ?? 0, ...starts.slice(2), 10])).toThrow(
      'out of order',
    )

    const everyThreeMcus = jpeg.slice()
    everyThreeMcus[driOffset(everyThreeMcus) + 5] = 3
    expect(() => geometry(starts, everyThreeMcus)).toThrow(
      'restart intervals of 3 MCUs do not divide its rows of 8 MCUs',
    )
    expect(() =>
      ndpiLevelGeometry({
        width: 30,
        height: 11,
        samplesPerPixel: 3,
        header: ndpiFixtureJpeg('level2'),
        intervalStarts: [623],
        streamLength: 1_000,
      }),
    ).toThrow('its JPEG has none')
  })
})

describe('NDPI blocks', () => {
  it.each([
    { name: 'level0', note: 'with the frame width written as 0' },
    { name: 'level1', note: 'with more restart markers than RST0 to RST7' },
  ] as const)(
    'decode $name to the pixels of the whole image ($note)',
    async ({ name }) => {
      const [width, height] = NDPI_FIXTURE_SIZES[name]
      const stream =
        name === 'level0'
          ? withZeroFrameWidth(ndpiFixtureJpeg(name))
          : ndpiFixtureJpeg(name)
      const whole = await decodeWholeJpeg(name)

      for (const plan of [
        {},
        { tileHeight: 8, bandTargetBytes: 1, blockTargetWidth: 1 },
        { tileHeight: 16, blockTargetWidth: 32 },
      ]) {
        const geometry = fixtureGeometry(name, plan, stream)
        const blocks = ndpiBlocksForWindow(geometry, { left: 0, top: 0, width, height })

        for (const block of blocks) {
          const range = ndpiBandByteRange(geometry, block.band)
          const jpeg = ndpiBlockJpeg(
            geometry,
            stream.slice(range.start, range.end),
            block,
          )
          const window = ndpiBlockWindow(geometry, block)
          const options = ndpiBlockDecodeOptions(geometry, jpeg, 6)
          const decoded = new Uint8Array(
            await decodeTiffChunkSamples(jpeg.bytes, {
              ...options,
              tileWidth: jpeg.width,
              tileHeight: jpeg.height,
            }),
          )

          expect([jpeg.width, jpeg.height]).toEqual([window.width, window.height])
          expect(options.jpegBrowserDecode).toBe(true)
          expect(decoded).toEqual(crop(whole, width, window))
        }
      }
    },
  )

  it.each(['level0', 'level1'] as const)(
    'decode %s from the DC terms to the pixels of the whole image at an eighth',
    async (name) => {
      const [width, height] = NDPI_FIXTURE_SIZES[name]
      const stream = ndpiFixtureJpeg(name)
      const whole = ndpiDcWindow({ left: 0, top: 0, width, height })
      const wholeDc = new Uint8Array(
        await decodeTiffChunkSamples(stream, {
          compression: 7,
          photometric: 6,
          bitsPerSample: [8, 8, 8],
          samplesPerPixel: 3,
          jpegDcOnly: true,
          tileWidth: whole.width,
          tileHeight: whole.height,
        }),
      )
      const geometry = fixtureGeometry(name, {
        tileHeight: 8,
        bandTargetBytes: 1,
        blockTargetWidth: 1,
      })

      for (const block of ndpiBlocksForWindow(geometry, {
        left: 0,
        top: 0,
        width,
        height,
      })) {
        const range = ndpiBandByteRange(geometry, block.band)
        const jpeg = ndpiBlockJpeg(geometry, stream.slice(range.start, range.end), block)
        const window = ndpiDcWindow(ndpiBlockWindow(geometry, block))
        const options = ndpiBlockDecodeOptions(geometry, jpeg, 6, true)
        const decoded = new Uint8Array(
          await decodeTiffChunkSamples(jpeg.bytes, {
            ...options,
            tileWidth: options.width,
            tileHeight: options.stripRows[0] ?? 0,
          }),
        )

        expect([options.width, options.stripRows[0]]).toEqual([
          window.width,
          window.height,
        ])
        expect(options.jpegBrowserDecode).toBeUndefined()
        expect(decoded).toEqual(crop(wholeDc, whole.width, window))
      }
    },
  )

  it('maps block windows to the DC level, partial blocks included', () => {
    expect(ndpiDcWindow({ left: 64, top: 16, width: 54, height: 28 })).toEqual({
      left: 8,
      top: 2,
      width: 7,
      height: 4,
    })
  })

  it('numbers restart markers afresh and ends with EOI', () => {
    const stream = ndpiFixtureJpeg('level1')
    const geometry = fixtureGeometry('level1')
    const range = ndpiBandByteRange(geometry, 0)
    const jpeg = ndpiBlockJpeg(geometry, stream.slice(range.start, range.end), {
      band: 0,
      group: 0,
    })
    const markers = [...jpeg.bytes.subarray(geometry.header.byteLength).entries()]
      .filter(
        ([index, byte]) =>
          byte === 0xff &&
          (jpeg.bytes[geometry.header.byteLength + index + 1] ?? 0) >= 0xd0,
      )
      .map(([index]) => jpeg.bytes[geometry.header.byteLength + index + 1])

    expect(markers).toEqual([
      0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd0, 0xd1, 0xd2, 0xd9,
    ])
  })

  it('finds the blocks across a window and the bytes of a band', () => {
    const geometry = fixtureGeometry('level1', { tileHeight: 8, blockTargetWidth: 16 })

    expect(
      ndpiBlocksForWindow(geometry, { left: 10, top: 6, width: 10, height: 4 }),
    ).toEqual([
      { band: 0, group: 0 },
      { band: 0, group: 1 },
      { band: 1, group: 0 },
      { band: 1, group: 1 },
    ])
    expect(
      ndpiBlocksForWindow(geometry, { left: 59, top: 0, width: 5, height: 5 }),
    ).toEqual([])
    expect(ndpiBlockWindow(geometry, { band: 2, group: 3 })).toEqual({
      left: 48,
      top: 16,
      width: 11,
      height: 6,
    })

    const starts = mcuStarts(ndpiFixtureJpeg('level1'))
    expect(ndpiBandByteRange(geometry, 1)).toEqual({ start: starts[4], end: starts[8] })
    expect(ndpiBandByteRange(geometry, 2)).toEqual({
      start: starts[8],
      end: ndpiFixtureJpeg('level1').byteLength,
    })
  })

  it('cuts a tile from the blocks across it, zero outside them', () => {
    const block = (left: number, top: number, value: number) => ({
      window: { left, top, width: 2, height: 2 },
      bytes: new Uint8Array(2 * 2).fill(value),
    })

    expect(
      ndpiTileBytes(
        [block(0, 0, 1), block(2, 0, 2), block(0, 2, 3)],
        { left: 1, top: 1, width: 2, height: 2 },
        3,
        3,
        1,
      ),
    ).toEqual(Uint8Array.from([1, 2, 0, 3, 0, 0, 0, 0, 0]))
  })
})

describe('openTiff with an NDPI', () => {
  it('opens the levels, read by block or whole, without the macro image', async () => {
    const url = 'https://example.test/slides/slide.ndpi'
    stubRangeFetch(url, ndpiFixtureFile())

    const loader = await openTiff(url)

    expect(loader).toMatchObject({
      numLevels: 3,
      imageWidth: 118,
      imageHeight: 44,
      tileWidth: 512,
      tileHeight: 512,
      units: { micrometersPerPixel: 0.5 },
    })
    expect(loader.channels).toEqual([svsChannelInfo(3, 8)])
    expect(loader.tileDecodeOptions(0, 0, 0)).toMatchObject({
      compression: 1,
      samplesPerPixel: 3,
      tileWidth: 512,
    })

    for (const [level, name] of [
      [0, 'level0'],
      [1, 'level1'],
      [2, 'level2'],
    ] as const) {
      const [width, height] = NDPI_FIXTURE_SIZES[name]

      expect(loader.tileSourceSize(level, 0, 0)).toEqual({ width, height })
      expect(
        crop(await loader.fetchTileBytes(level, 0, 0), 512, {
          left: 0,
          top: 0,
          width,
          height,
        }),
      ).toEqual(await decodeWholeJpeg(name))
    }
  })

  it('reads each band once for the blocks across it', async () => {
    const url = 'https://example.test/slides/requests.ndpi'
    const fetcher = stubRangeFetch(url, ndpiFixtureFile())
    const loader = await openTiff(url)
    const opened = fetcher.mock.calls.length

    await loader.fetchTileBytes(0, 0, 0)
    // The one band: the JPEG header was read at open, and the McuStarts tag
    // came with the IFD.
    expect(fetcher.mock.calls.length - opened).toBe(1)

    await loader.fetchTileBytes(0, 0, 0)
    expect(fetcher.mock.calls.length - opened).toBe(1)
  })

  it('opens an NDPI saved under another name, and one IFD on its own', async () => {
    const url = 'https://example.test/renamed/slide.tif'
    stubRangeFetch(url, ndpiFixtureFile())

    expect((await openTiff(url)).numLevels).toBe(3)

    const macro = await openTiff(`${url}#ifd=3`)
    expect([macro.numLevels, macro.imageWidth, macro.imageHeight]).toEqual([1, 40, 20])
  })

  it('lists the slide and its macro image as choices of one file', async () => {
    const url = 'https://example.test/slides/choices.ndpi'
    stubRangeFetch(url, ndpiFixtureFile())

    const slide = await openTiff(url)

    expect(slide.imageChoices).toEqual({
      selected: 0,
      choices: [
        expect.objectContaining({ label: 'Slide', url }),
        expect.objectContaining({ label: 'Macro', url: `${url}#ifd=3` }),
      ],
    })

    // The same list from the macro, so the slide can be chosen again.
    const macro = await openTiff(`${url}#ifd=3`)
    expect(macro.imageChoices).toEqual({ ...slide.imageChoices, selected: 1 })

    // A pyramid IFD opened on its own is a plain TIFF with no choices.
    expect((await openTiff(`${url}#ifd=1`)).imageChoices).toBeUndefined()
  })

  it('names no choices for a file in memory, which has no address to open them from', async () => {
    const bytes = Uint8Array.from(ndpiFixtureFile())
    const url = 'https://example.test/slides/inflated.ndpi'

    expect((await openTiff(url, undefined, undefined, { bytes })).imageChoices).toBe(
      undefined,
    )
    expect(
      (await openTiff(`${url}#ifd=3`, undefined, undefined, { bytes })).imageChoices,
    ).toBe(undefined)
  })

  it('opens the macro image on its own, in the pixel size the file records for it', async () => {
    const url = 'https://example.test/slides/macro-scale.ndpi'
    // The macro and map are 137 pixels per centimetre, as on the Sanger slide.
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelTags: (name) => (name === 'macro' ? [[282, TIFF_RATIONAL, [137, 1]]] : []),
      }),
    )

    const macro = await openTiff(`${url}#ifd=3`)

    expect([macro.numLevels, macro.imageWidth, macro.imageHeight]).toEqual([1, 40, 20])
    expect(macro.units.micrometersPerPixel).toBeCloseTo(10_000 / 137, 6)
    // The slide keeps its own scale.
    expect((await openTiff(url)).units.micrometersPerPixel).toBe(0.5)
    expect(macro.channels).toHaveLength(1)
    expect(macro.channels[0]).toMatchObject({ name: 'RGB', samplesPerPixel: 3 })
    expect(
      crop(await macro.fetchTileBytes(0, 0, 0), 256, {
        left: 0,
        top: 0,
        width: 40,
        height: 20,
      }),
    ).toEqual(await decodeWholeJpeg('macro'))
  })

  it('draws a slide with no recorded resolution at 1 µm per pixel, with a notice', async () => {
    const url = 'https://example.test/slides/no-scale.ndpi'
    // ResolutionUnit 1: no unit, so XResolution is not a length.
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelTags: (name) => (name === 'macro' ? [] : [[296, TIFF_SHORT, [1]]]),
      }),
    )
    const onFallback = vi.fn()

    const loader = await openTiff(url, undefined, onFallback)

    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(onFallback).toHaveBeenCalledWith({
      source: 'NDPI image',
      message:
        'The file does not give a pixel size, so the scale bar assumes 1 µm per pixel.',
      coalesceKey: `tiff-pixel-size:${url}`,
    })
  })

  it('draws a macro image with no recorded resolution at 1 µm per pixel, not at the slide’s', async () => {
    const url = 'https://example.test/slides/macro-no-scale.ndpi'
    // ResolutionUnit 1: no unit, so XResolution is not a length.
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelTags: (name) => (name === 'macro' ? [[296, TIFF_SHORT, [1]]] : []),
      }),
    )

    expect((await openTiff(`${url}#ifd=3`)).units.micrometersPerPixel).toBe(1)
  })

  it('leaves out a level it cannot read, but not the first', async () => {
    const url = 'https://example.test/slides/tiled-level.ndpi'
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        withoutMcuStarts: ['level1'],
        levelTags: (name) =>
          name === 'level1'
            ? [
                [322, TIFF_LONG, [16]],
                [323, TIFF_LONG, [16]],
              ]
            : [],
      }),
    )

    const loader = await openTiff(url)
    expect(loader.numLevels).toBe(2)
    expect(loader.tileSourceSize(1, 0, 0)).toEqual({ width: 30, height: 11 })

    // 100,000 x 1,000 RGB pixels in one strip without restart offsets.
    const firstUrl = 'https://example.test/slides/no-first.ndpi'
    stubRangeFetch(
      firstUrl,
      ndpiFixtureFile({
        withoutMcuStarts: ['level0'],
        levelTags: (name) =>
          name === 'level0'
            ? [
                [256, TIFF_LONG, [100_000]],
                [257, TIFF_LONG, [1_000]],
                [278, TIFF_LONG, [1_000]],
              ]
            : [],
      }),
    )
    await expect(openTiff(firstUrl)).rejects.toThrow(
      "The NDPI's full-resolution image cannot be read: TIFF level 0 is stored in compressed strips",
    )
  })

  // Its JPEG header is read at open, so a level whose restart intervals
  // cannot be cut into blocks is known before any tile is read.
  it('checks each level’s restart intervals at open', async () => {
    const everyThreeMcus = (stream: Uint8Array) => {
      const changed = stream.slice()
      changed[driOffset(changed) + 5] = 3
      return changed
    }
    const url = 'https://example.test/slides/bad-intervals.ndpi'
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelStream: (name, stream) =>
          name === 'level1' ? everyThreeMcus(stream) : stream,
      }),
    )

    // Left out, as a level that cannot be read is.
    expect((await openTiff(url)).numLevels).toBe(2)

    const firstUrl = 'https://example.test/slides/bad-first-intervals.ndpi'
    stubRangeFetch(
      firstUrl,
      ndpiFixtureFile({
        levelStream: (name, stream) =>
          name === 'level0' ? everyThreeMcus(stream) : stream,
      }),
    )
    await expect(openTiff(firstUrl)).rejects.toThrow(
      "The NDPI's full-resolution image cannot be read: The NDPI level's restart intervals of 3 MCUs do not divide its rows",
    )
  })

  it('reports restart offsets that do not fit the level when its tiles are read', async () => {
    const url = 'https://example.test/slides/bad-starts.ndpi'
    const starts = mcuStarts(ndpiFixtureJpeg('level1'))
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelTags: (name) =>
          name === 'level1' ? [[65426, TIFF_LONG, starts.slice(0, -1)]] : [],
      }),
    )

    const loader = await openTiff(url)

    await expect(loader.fetchTileBytes(1, 0, 0)).rejects.toThrow(
      'lists 11 restart intervals; its size needs 12',
    )
  })

  it('reads McuStartsHighBytes as the upper halves of the restart offsets', async () => {
    const url = 'https://example.test/slides/high-bytes.ndpi'
    const level0 = withZeroFrameWidth(ndpiFixtureJpeg('level0'))
    const zeros = mcuStarts(level0).map(() => 0)
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelTags: (name) => (name === 'level0' ? [[65432, TIFF_LONG, zeros]] : []),
      }),
    )
    const loader = await openTiff(url)

    expect(
      crop(await loader.fetchTileBytes(0, 0, 0), 512, {
        left: 0,
        top: 0,
        width: 118,
        height: 44,
      }),
    ).toEqual(await decodeWholeJpeg('level0'))

    clearOpenTiffFiles()
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        levelTags: (name) => (name === 'level0' ? [[65432, TIFF_LONG, [0, 1]]] : []),
      }),
    )

    await expect((await openTiff(url)).fetchTileBytes(0, 0, 0)).rejects.toThrow(
      'lists 6 restart intervals but 2 upper halves of their offsets',
    )
  })

  // As NanoZoomer writes a slide over 4 GiB (plan 19): the levels and every
  // IFD past it, offsets with their upper halves beside them, the header's
  // first-IFD offset in 8 bytes. Served sparse, on a host that hides the
  // size (`Content-Range: …/*`), as Zenodo does.
  it('opens an NDPI over 4 GiB, by its name or its header, at every level', async () => {
    const base = 2 ** 32 + 1_000
    const file = sparseNdpiFixture(ndpiFixtureFile({ base }), base)
    const requested: number[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const range = /^bytes=(\d+)-(\d+)$/.exec(
          new Headers(init?.headers).get('Range') ?? '',
        )
        if (range === null) {
          return new Response(null, { status: 416 })
        }
        const start = Number(range[1])
        const body = file.range(start, Number(range[2]))
        requested.push(start)
        return new Response(body, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${String(start + body.byteLength - 1)}/*`,
          },
        })
      }),
    )

    for (const url of [
      'https://example.test/records/1/files/huge.ndpi/content',
      'https://example.test/files/huge',
    ]) {
      clearOpenTiffFiles()
      const loader = await openTiff(url)

      expect([loader.numLevels, loader.imageWidth, loader.imageHeight]).toEqual([
        3, 118, 44,
      ])

      for (const [level, name] of [
        [0, 'level0'],
        [1, 'level1'],
        [2, 'level2'],
      ] as const) {
        const [width, height] = NDPI_FIXTURE_SIZES[name]

        expect(
          crop(await loader.fetchTileBytes(level, 0, 0), 512, {
            left: 0,
            top: 0,
            width,
            height,
          }),
          `${url} level ${String(level)}`,
        ).toEqual(await decodeWholeJpeg(name))
      }

      const macro = await openTiff(`${url}#ifd=3`)

      expect(
        crop(await macro.fetchTileBytes(0, 0, 0), 256, {
          left: 0,
          top: 0,
          width: 40,
          height: 20,
        }),
      ).toEqual(await decodeWholeJpeg('macro'))
    }

    // Nothing was read between the header's block and 4 GiB.
    expect(requested.filter((start) => start >= 65_536 && start < 2 ** 32)).toEqual([])
  })
})

// Focal planes: each plane repeats the three levels at its own Z offset, the
// plane at the slide's centre with the usual image and the others with the
// inverted one, so a tile read from the wrong plane shows.
describe('openTiff with an NDPI that has focal planes', () => {
  const planeOffsets = [-1_000, 0, 2_000]

  async function tile(loader: Awaited<ReturnType<typeof openTiff>>, level: 0 | 1 | 2) {
    const [width, height] =
      NDPI_FIXTURE_SIZES[(['level0', 'level1', 'level2'] as const)[level]]

    return crop(await loader.fetchTileBytes(level, 0, 0), 512, {
      left: 0,
      top: 0,
      width,
      height,
    })
  }

  it.each(['by-plane', 'by-level'] as const)(
    'opens the plane at the slide centre, the planes ordered by Z offset (IFDs %s)',
    async (planeOrder) => {
      const url = `https://example.test/slides/planes-${planeOrder}.ndpi`
      stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: planeOffsets, planeOrder }))

      const loader = await openTiff(url)

      expect(loader.numLevels).toBe(3)
      expect(loader.zStack).toEqual({
        sizeZ: 3,
        defaultZPlane: 1,
        planeOffsetsMicrometers: [-1, 0, 2],
      })
      expect(loader.channels).toHaveLength(1)
      expect(loader.channels[0]?.zPlanes).toEqual([
        { focalPlane: 0 },
        { focalPlane: 1 },
        { focalPlane: 2 },
      ])
      // The image the URL names is the centre plane's.
      expect(await tile(loader, 0)).toEqual(await decodeWholeJpeg('level0'))
    },
  )

  it('opens another plane with its own levels, from its address', async () => {
    const url = 'https://example.test/slides/other-planes.ndpi'
    stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: planeOffsets }))
    const centre = await openTiff(url)

    // Read before the other plane's, to show their bands are not shared.
    expect(await tile(centre, 0)).toEqual(await decodeWholeJpeg('level0'))

    const lowest = await openTiff(`${url}#z=0`)

    expect(lowest.url).toBe(`${url}#z=0`)
    expect(lowest.numLevels).toBe(3)
    expect(lowest.zStack?.defaultZPlane).toBe(0)
    expect(await tile(lowest, 0)).toEqual(await decodeWholeJpeg('level0-alt'))
    expect(await tile(lowest, 1)).toEqual(await decodeWholeJpeg('level1-alt'))
    expect(await tile(lowest, 2)).toEqual(await decodeWholeJpeg('level2-alt'))
    expect(await tile(centre, 1)).toEqual(await decodeWholeJpeg('level1'))
    expect(await tile(await openTiff(`${url}#z=2`), 0)).toEqual(
      await decodeWholeJpeg('level0-alt'),
    )
    // The slide's choices and extent do not depend on the plane.
    expect(lowest.imageChoices?.selected).toBe(0)
    expect([lowest.imageWidth, lowest.imageHeight]).toEqual([118, 44])
  })

  it('refuses a plane the slide does not have', async () => {
    const url = 'https://example.test/slides/no-such-plane.ndpi'
    stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: planeOffsets }))

    await expect(openTiff(`${url}#z=3`)).rejects.toThrow(
      'The NDPI has no focal plane 4: it has 3.',
    )
  })

  it('opens the first plane when none is at the centre', async () => {
    const url = 'https://example.test/slides/off-centre.ndpi'
    stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: [1_500, -500] }))

    const loader = await openTiff(url)

    // Ordered by offset, so the plane at -0.5 µm is the first.
    expect(loader.zStack).toEqual({
      sizeZ: 2,
      defaultZPlane: 0,
      planeOffsetsMicrometers: [-0.5, 1.5],
    })
    expect(await tile(loader, 0)).toEqual(await decodeWholeJpeg('level0-alt'))
  })

  it('has no z-stack when the slide has one plane', async () => {
    const url = 'https://example.test/slides/one-plane.ndpi'
    stubRangeFetch(url, ndpiFixtureFile())

    const loader = await openTiff(url)

    expect(loader.zStack).toBeUndefined()
    expect(loader.channels[0]?.zPlanes).toBeUndefined()
  })

  it('has no z-stack for a file in memory, whose other planes have no address', async () => {
    const bytes = Uint8Array.from(ndpiFixtureFile({ focalPlanes: planeOffsets }))
    const loader = await openTiff(
      'https://example.test/slides/inflated-planes.ndpi',
      undefined,
      undefined,
      { bytes },
    )

    expect(loader.zStack).toBeUndefined()
    expect(await tile(loader, 0)).toEqual(await decodeWholeJpeg('level0'))
  })

  it('reads another plane’s levels when it is wanted, so a bad one does not stop the open', async () => {
    const url = 'https://example.test/slides/bad-plane.ndpi'
    const altLevel0 = ndpiFixtureJpeg('level0-alt')
    stubRangeFetch(
      url,
      ndpiFixtureFile({
        focalPlanes: planeOffsets,
        // Restart intervals of 3 MCUs, which do not divide a row, in the
        // inverted level 0 only (told apart from the usual one by its size).
        levelStream: (name, stream) => {
          if (name !== 'level0' || stream.length !== altLevel0.length) {
            return stream
          }

          const changed = stream.slice()
          changed[driOffset(changed) + 5] = 3
          return changed
        },
      }),
    )

    expect((await openTiff(url)).zStack?.sizeZ).toBe(3)
    await expect(openTiff(`${url}#z=0`)).rejects.toThrow(
      "The NDPI's full-resolution image at -1 µm cannot be read: The NDPI level's restart intervals of 3 MCUs do not divide its rows",
    )
    // Asking again reads the plane again rather than keeping the failure.
    await expect(openTiff(`${url}#z=2`)).rejects.toThrow('restart intervals of 3 MCUs')
  })

  it('opens as a dataset image with a plane to choose, each plane its own loader', async () => {
    const url = 'https://example.test/slides/dataset-planes.ndpi'
    stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: planeOffsets }))
    const loader = await openTiff(url)
    const image = await morphologyImageFromPyramidLoader(url, loader, {
      openImage: openTiff,
    })

    expect(image.zStack).toEqual({
      sizeZ: 3,
      zPlane: 1,
      planeOffsetsMicrometers: [-1, 0, 2],
    })
    expect(image.channelLoaders[0]?.loader).toBe(loader)

    const lowest = await image.openPlane?.({ z: 0 })

    expect(lowest?.zStack?.zPlane).toBe(0)
    expect(lowest?.channelLoaders[0]?.loader.url).toBe(`${url}#z=0`)
    expect(lowest?.channelLoaders[0]?.loader.channels).toHaveLength(1)

    // The plane at the centre opens again as the loader the image started with.
    expect((await lowest?.openPlane?.({ z: 1 }))?.channelLoaders[0]?.loader).toBe(loader)
  })

  it('opens a dataset image at the plane a link names', async () => {
    const url = 'https://example.test/slides/linked-plane.ndpi'
    stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: planeOffsets }))
    const image = await morphologyImageFromPyramidLoader(url, await openTiff(url), {
      openImage: openTiff,
      zPlane: 2,
    })

    expect(image.zStack?.zPlane).toBe(2)
    expect(image.channelLoaders[0]?.loader.url).toBe(`${url}#z=2`)
  })

  it('names the planes of an NDPI saved under another name', async () => {
    const url = 'https://example.test/renamed/planes.tif'
    stubRangeFetch(url, ndpiFixtureFile({ focalPlanes: planeOffsets }))

    expect((await openTiff(url)).zStack?.sizeZ).toBe(3)
    expect(await tile(await openTiff(`${url}#z=0`), 0)).toEqual(
      await decodeWholeJpeg('level0-alt'),
    )
  })
})

function summary(
  index: number,
  width: number,
  height: number,
  magnification: number,
  zOffset = 0,
): NdpiIfdSummary {
  return { index, width, height, magnification, zOffset }
}

function fixtureGeometry(
  name: NdpiFixtureJpeg,
  plan: Partial<NdpiPlanOptions> = {},
  stream = ndpiFixtureJpeg(name),
): NdpiLevelGeometry {
  const [width, height] = NDPI_FIXTURE_SIZES[name]

  return ndpiLevelGeometry({
    width,
    height,
    samplesPerPixel: 3,
    header: stream,
    intervalStarts: mcuStarts(stream),
    streamLength: stream.byteLength,
    plan,
  })
}

function crop(
  pixels: Uint8Array,
  rowWidth: number,
  window: { left: number; top: number; width: number; height: number },
): Uint8Array {
  const out = new Uint8Array(window.width * window.height * 3)

  for (let row = 0; row < window.height; row += 1) {
    const start = ((window.top + row) * rowWidth + window.left) * 3
    out.set(pixels.subarray(start, start + window.width * 3), row * window.width * 3)
  }

  return out
}

function frameMarkerOffset(jpeg: Uint8Array): number {
  return markerOffset(jpeg, (marker) => marker === 0xc0 || marker === 0xc1)
}

function driOffset(jpeg: Uint8Array): number {
  return markerOffset(jpeg, (marker) => marker === 0xdd)
}

function markerOffset(jpeg: Uint8Array, matches: (marker: number) => boolean): number {
  let position = 2

  while (!matches(jpeg[position + 1] ?? 0)) {
    position += 2 + (((jpeg[position + 2] ?? 0) << 8) | (jpeg[position + 3] ?? 0))
  }

  return position
}
