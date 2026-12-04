import { afterEach, describe, expect, it } from 'vitest'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import { openImagePyramid } from '../data/morphologyImage'
import { bdvFixtureBytes, bdvFixtureFetcher, bdvFixtureValue } from '../test/bdvFixtures'
import { clearOpenBdvDatasets, openBdvImage } from './bdvLoader'

const BASE = 'https://example.org/bdv'

afterEach(() => {
  clearOpenBdvDatasets()
})

async function open(url: string, extra: Readonly<Record<string, string>> = {}) {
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
