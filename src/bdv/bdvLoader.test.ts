import { afterEach, describe, expect, it } from 'vitest'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import { openImagePyramid } from '../data/morphologyImage'
import { bdvFixtureBytes, bdvFixtureFetcher, bdvFixtureValue } from '../test/bdvFixtures'
import { clearOpenBdvDatasets, isBdvHdf5File, openBdvImage } from './bdvLoader'

const BASE = 'https://example.org/bdv'
const bdvFixtureText = (name: string) => new TextDecoder().decode(bdvFixtureBytes(name))

afterEach(() => {
  clearOpenBdvDatasets()
})

async function open(url: string, extra: Readonly<Record<string, string | null>> = {}) {
  const fetcher = bdvFixtureFetcher(extra)
  const notices: string[] = []
  const loader = await openBdvImage(
    url,
    undefined,
    (notice) => {
      notices.push(notice.message)
    },
    { fetcher, byteRangeCache: null },
  )
  return { loader, fetcher, notices }
}

async function tileValues(loader: ImagePyramidLoader, level = 0): Promise<number[]> {
  if (loader.loadTilePixels === undefined) {
    throw new Error('no tile pixels')
  }

  const tile = await loader.loadTilePixels(level, 0, 0)
  return [...tile.pixels]
}

function expectedPlane(
  setup: number,
  timepoint: number,
  level: number,
  z: number,
  width: number,
  height: number,
): number[] {
  return Array.from({ length: width * height }, (_value, index) =>
    bdvFixtureValue(setup, timepoint, level, z, Math.floor(index / width), index % width),
  )
}

describe('openBdvImage', () => {
  it('opens setups as channels, the other attributes as views, and timepoints', async () => {
    const { loader } = await open(`${BASE}/tiny.xml`)

    expect(loader.imageWidth).toBe(72)
    expect(loader.imageHeight).toBe(24)
    expect(loader.numLevels).toBe(2)
    expect(loader.units.micrometersPerPixel).toBe(0.5)
    expect(loader.channels.map((channel) => channel.name)).toEqual(['488 nm', '561 nm'])
    expect(loader.zStack).toMatchObject({
      sizeZ: 6,
      micrometersPerPlane: 2,
      defaultZPlane: 2,
    })
    expect(loader.timeSeries).toMatchObject({ sizeT: 2, defaultTimePoint: 0 })
    expect(loader.positions).toEqual({
      sizeP: 2,
      defaultPosition: 0,
      names: ['Tile 0', 'Tile 1'],
      noun: { singular: 'tile', plural: 'tiles' },
    })
    expect(loader.imageChoices).toBeUndefined()
  })

  it('reads the cells of each channel, view, timepoint and plane', async () => {
    const { loader } = await open(`${BASE}/tiny.xml`)
    const channel1 = await openBdvImage(`${BASE}/tiny.xml#c=1`, undefined, undefined, {
      fetcher: bdvFixtureFetcher(),
      byteRangeCache: null,
    })

    // Setup 0: shuffle and deflate. Setup 1: scale-offset.
    expect(await tileValues(loader)).toEqual(expectedPlane(0, 0, 0, 2, 72, 24))
    expect(await tileValues(channel1)).toEqual(expectedPlane(1, 0, 0, 2, 72, 24))
    // Tile 1 of channel 1 is setup 3, whose int16 cells hold uint16 values.
    const tile1 = channel1.atPlane?.({ p: 1, z: 5 })

    expect(tile1?.url).toBe(`${BASE}/tiny.xml#c=1&p=1&t=0&z=5`)
    expect(await tileValues(tile1 as ImagePyramidLoader)).toEqual(
      expectedPlane(3, 0, 0, 5, 72, 24),
    )
    expect(Math.max(...(await tileValues(tile1 as ImagePyramidLoader)))).toBeGreaterThan(
      32767,
    )
    // The second timepoint is timepoint 2; a coarser level.
    const later = loader.atPlane?.({ t: 1, z: 0 }) as ImagePyramidLoader

    expect(await tileValues(later, 1)).toEqual(expectedPlane(0, 2, 1, 0, 36, 12))
  })

  it('shows missing views and chunks never written as zeros', async () => {
    const { loader } = await open(`${BASE}/tiny.xml#c=1&p=1&t=1`)
    const tile0 = await open(`${BASE}/tiny.xml#c=0&p=1&z=1`)

    // Timepoint 2 has no setup 3.
    expect((await tileValues(loader)).every((value) => value === 0)).toBe(true)

    // Setup 2 (channel 0 of tile 1) at timepoint 0 has only x < 32 of z < 2.
    const values = await tileValues(tile0.loader)
    const expected = expectedPlane(2, 0, 0, 1, 72, 24).map((value, index) =>
      index % 72 < 32 ? value : 0,
    )

    expect(values).toEqual(expected)
  })

  it('places tiles by their registrations as one image, with the saved colours (plan 38, M2)', async () => {
    // Tile 1 (setups 2 and 3) shifted 40 voxels right, 5 down and one plane
    // (4 in the calibrated world) deeper; channel 1 green from 100 to 3000.
    const shifted = '1.0 0.0 0.0 40.0 0.0 1.0 0.0 5.0 0.0 0.0 1.0 4.0'
    const xml = bdvFixtureText('tiny.xml').replace(
      /(<ViewRegistration timepoint="0" setup="[23]">)/g,
      `$1<ViewTransform type="affine"><Name>stitching</Name><affine>${shifted}</affine></ViewTransform>`,
    )
    const settings = `<Settings><SetupAssignments><ConverterSetups>
      <ConverterSetup><id>1</id><min>100</min><max>3000</max><color>-16711936</color></ConverterSetup>
    </ConverterSetups></SetupAssignments></Settings>`
    const { loader, notices } = await open(`${BASE}/mosaic.xml#c=1`, {
      'mosaic.xml': xml,
      'mosaic.settings.xml': settings,
    })

    expect([loader.imageWidth, loader.imageHeight]).toEqual([112, 29])
    expect(loader.zStack).toMatchObject({ sizeZ: 7, defaultZPlane: 3 })
    expect(loader.positions).toBeUndefined()
    expect(notices).toContain(
      "The dataset's 2 tiles are placed where their registrations put them, a later tile over an earlier one where they overlap.",
    )
    expect(loader.channels[1]).toMatchObject({
      name: '561 nm',
      color: [0, 255, 0],
      contrast: { min: 100, max: 3000 },
    })

    // Setup 1 (scale-offset) at its plane 3 under setup 3 (Fletcher-32 after
    // deflate) at its plane 2; nothing past either.
    const values = await tileValues(loader)
    const expected = Array.from({ length: 112 * 29 }, (_value, index) => {
      const x = index % 112
      const y = Math.floor(index / 112)

      if (x >= 40 && y >= 5) {
        return bdvFixtureValue(3, 0, 0, 2, y - 5, x - 40)
      }

      return x < 72 && y < 24 ? bdvFixtureValue(1, 0, 0, 3, y, x) : 0
    })

    expect(values).toEqual(expected)
  })

  it('reads a level of a channel whole for the 3D view', async () => {
    const { loader } = await open(`${BASE}/tiny.xml`)
    const volume = await loader.loadVolume?.(1)

    expect(loader.volumeLevels?.()).toHaveLength(2)
    expect(volume?.depth).toBe(6)
    expect([...(volume?.data ?? [])].slice(36 * 12 * 3, 36 * 12 * 4)).toEqual(
      expectedPlane(0, 0, 1, 3, 36, 12),
    )
  })

  it('reads setups that give their data type, in HDF5 1.8 and 1.10 formats', async () => {
    const uint8 = await open(`${BASE}/uint8.xml`)
    const latest = await open(`${BASE}/latest.xml`)

    expect(uint8.loader.units.micrometersPerPixel).toBeCloseTo(0.1)
    expect(await tileValues(uint8.loader)).toEqual(
      expectedPlane(0, 0, 0, 1, 20, 16).map((value) => value % 251),
    )
    expect(latest.loader.numLevels).toBe(3)

    // The image opens on z plane 1 of level 0, which is plane 0 of the
    // coarser levels (z halves at each).
    for (const [level, width, height, z] of [
      [0, 24, 16, 1],
      [1, 12, 8, 0],
      [2, 6, 4, 0],
    ] as const) {
      expect(await tileValues(latest.loader, level)).toEqual(
        expectedPlane(0, 0, level, z, width, height),
      )
    }
  })

  it('offers setups of other sizes as images of their own', async () => {
    const xml = new TextDecoder()
      .decode(bdvFixtureBytes('tiny.xml'))
      .replace('<size>72 24 6</size>', '<size>36 12 6</size>')
    const { loader } = await open(`${BASE}/two-images.xml`, { 'two-images.xml': xml })
    const second = await open(`${BASE}/two-images.xml#image=1`, { 'two-images.xml': xml })

    expect(loader.imageChoices).toMatchObject({
      label: 'Image',
      selected: 0,
      choices: [
        { label: '488 nm', url: `${BASE}/two-images.xml` },
        { label: '488 nm, 561 nm', url: `${BASE}/two-images.xml#image=1` },
      ],
    })
    expect(loader.channels).toHaveLength(1)
    expect(second.loader.imageChoices?.selected).toBe(1)
    expect(second.loader.channels.map((channel) => channel.name)).toEqual([
      '488 nm',
      '561 nm',
    ])
    expect(second.loader.channels[1]?.sourceUrl).toBe(
      `${BASE}/two-images.xml#image=1&c=1`,
    )

    // A manifest's image path can also name a view and time point.
    const selected = await open(`${BASE}/two-images.xml#image=1&p=1&t=1`, {
      'two-images.xml': xml,
    })

    expect(selected.loader.imageChoices?.selected).toBe(1)
    expect(selected.loader.positions?.defaultPosition).toBe(1)
    expect(selected.loader.timeSeries?.defaultTimePoint).toBe(1)
  })

  it('is opened by the image opener for .xml URLs', async () => {
    await expect(openImagePyramid(`${BASE}/missing.xml`)).rejects.toThrow()
  })
})

describe('openBdvImage on an .h5 URL', () => {
  it('opens the dataset through the XML beside the file', async () => {
    const { loader, notices } = await open(`${BASE}/tiny.h5`)

    expect(loader.channels.map((channel) => channel.name)).toEqual(['488 nm', '561 nm'])
    expect(loader.positions?.names).toEqual(['Tile 0', 'Tile 1'])
    expect(loader.units.micrometersPerPixel).toBe(0.5)
    expect(notices).toEqual([])
    expect(await tileValues(loader)).toEqual(expectedPlane(0, 0, 0, 2, 72, 24))
  })

  it('opens a file without its XML from its groups', async () => {
    const { loader, notices, fetcher } = await open(`${BASE}/tiny.h5`, {
      'tiny.xml': null,
    })

    // Without the XML, every setup is a channel, and the scale is in pixels.
    expect(loader.channels.map((channel) => channel.name)).toEqual([
      'Setup 0',
      'Setup 1',
      'Setup 2',
      'Setup 3',
    ])
    expect(loader.positions).toBeUndefined()
    expect(loader.timeSeries).toMatchObject({ sizeT: 2 })
    expect(loader.zStack).toMatchObject({ sizeZ: 6 })
    expect(loader.zStack?.micrometersPerPlane).toBeUndefined()
    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(notices).toEqual([
      expect.stringContaining('tiny.h5 has no BigDataViewer XML beside it (tiny.xml)'),
    ])
    expect(fetcher.requests.map((request) => request.url)).toContain(`${BASE}/tiny.xml`)

    const channel3 = await openBdvImage(`${BASE}/tiny.h5#c=3&z=5`, undefined, undefined, {
      fetcher: bdvFixtureFetcher({ 'tiny.xml': null }),
      byteRangeCache: null,
    })

    expect(await tileValues(channel3)).toEqual(expectedPlane(3, 0, 0, 5, 72, 24))

    // The second timepoint group is t00002.
    const later = loader.atPlane?.({ t: 1, z: 0 }) as ImagePyramidLoader

    expect(await tileValues(later, 1)).toEqual(expectedPlane(0, 2, 1, 0, 36, 12))
  })

  it('takes timepoints the file has no cells for as empty', async () => {
    const { loader } = await open(`${BASE}/many-timepoints.h5`)
    const at17 = loader.atPlane?.({ t: 17 }) as ImagePyramidLoader
    const at5 = loader.atPlane?.({ t: 5 }) as ImagePyramidLoader

    expect(loader.timeSeries).toMatchObject({ sizeT: 40 })
    expect(await tileValues(at17)).toEqual(expectedPlane(0, 17, 0, 0, 4, 4))
    expect((await tileValues(at5)).every((value) => value === 0)).toBe(true)
  })

  it('reads chunks compressed with Zstandard', async () => {
    // Setup 0: Zstandard alone. Setup 1: shuffle, then Zstandard.
    const { loader } = await open(`${BASE}/zstd.h5`)
    const channel1 = await openBdvImage(`${BASE}/zstd.h5#c=1`, undefined, undefined, {
      fetcher: bdvFixtureFetcher(),
      byteRangeCache: null,
    })
    const z = loader.zStack?.defaultZPlane ?? 0

    expect(loader.channels.map((channel) => channel.name)).toEqual(['Setup 0', 'Setup 1'])
    expect(await tileValues(loader)).toEqual(expectedPlane(0, 0, 0, z, 320, 128))
    expect(await tileValues(channel1)).toEqual(expectedPlane(1, 0, 0, z, 320, 128))
  })

  it('ignores an XML beside the file that names another file', async () => {
    const xml = new TextDecoder()
      .decode(bdvFixtureBytes('tiny.xml'))
      .replace('>tiny.h5<', '>other.h5<')
    const { loader } = await open(`${BASE}/tiny.h5`, { 'tiny.xml': xml })

    expect(loader.channels[0]?.name).toBe('Setup 0')
  })

  it('tells BigDataViewer files from other HDF5 files', async () => {
    const fetcher = bdvFixtureFetcher({ 'tiny.xml': null })

    await expect(
      isBdvHdf5File(`${BASE}/tiny.h5`, undefined, { fetcher, byteRangeCache: null }),
    ).resolves.toBe(true)
    // A 10x feature-barcode matrix, say: an HDF5 file without s00 and t00000.
    await expect(
      isBdvHdf5File(`${BASE}/paged-fixed-array.h5`, undefined, {
        fetcher,
        byteRangeCache: null,
      }),
    ).resolves.toBe(false)
    // Not an HDF5 file at all.
    await expect(
      isBdvHdf5File(`${BASE}/notes.h5`, undefined, {
        fetcher: bdvFixtureFetcher({ 'notes.h5': 'plain text, not HDF5' }),
        byteRangeCache: null,
      }),
    ).resolves.toBe(false)
    await expect(openImagePyramid(`${BASE}/missing.h5`)).rejects.toThrow()
  })
})
