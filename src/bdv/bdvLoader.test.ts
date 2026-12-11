import { afterEach, describe, expect, it } from 'vitest'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import { openImagePyramid } from '../data/morphologyImage'
import { bdvFixtureBytes, bdvFixtureFetcher, bdvFixtureValue } from '../test/bdvFixtures'
import { n5Block, n5FolderFetcher, zarrChunk } from '../test/bdvN5Fixtures'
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

  it('reads a dataset stored as N5, block by block, a missing block as zeros (plan 38, M3)', async () => {
    // Two channels of 40 × 20 × 6 uint16 at time point 3, in blocks of
    // 16 × 8 × 4 (x, y, z), zstd and gzip, with a level at half x and y.
    const value = (setup: number, level: number, x: number, y: number, z: number) =>
      10_000 * setup + 5000 * level + 1000 * z + 40 * y + x
    const files = new Map<string, Uint8Array | string>()
    const sizes = [
      [40, 20, 6],
      [20, 10, 6],
    ] as const
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<SpimData version="0.2"><BasePath type="relative">.</BasePath><SequenceDescription>
  <ImageLoader format="bdv.n5.cloud" version="0.1"><n5 type="relative">dataset.n5</n5></ImageLoader>
  <ViewSetups>
    ${[0, 1]
      .map(
        (setup) =>
          `<ViewSetup><id>${setup.toString()}</id><name>${setup.toString()}</name><size>40 20 6</size><voxelSize><unit>µm</unit><size>0.5 0.5 2.0</size></voxelSize><attributes><channel>${setup.toString()}</channel></attributes></ViewSetup>`,
      )
      .join('')}
    <Attributes name="channel"><Channel><id>0</id><name>DAPI</name></Channel><Channel><id>1</id><name>GFP</name></Channel></Attributes>
  </ViewSetups>
  <Timepoints type="pattern"><integerpattern>3</integerpattern></Timepoints>
</SequenceDescription></SpimData>`

    files.set('n5.xml', xml)

    for (const setup of [0, 1]) {
      const compression = setup === 0 ? 'zstd' : 'gzip'
      files.set(
        `dataset.n5/setup${setup.toString()}/attributes.json`,
        JSON.stringify({
          downsamplingFactors: [
            [1, 1, 1],
            [2, 2, 1],
          ],
          dataType: 'uint16',
          blockSize: [16, 8, 4],
        }),
      )

      for (const [level, [width, height, depth]] of sizes.entries()) {
        const folder = `dataset.n5/setup${setup.toString()}/timepoint3/s${level.toString()}`
        files.set(
          `${folder}/attributes.json`,
          JSON.stringify({
            dimensions: [width, height, depth],
            blockSize: [16, 8, 4],
            dataType: 'uint16',
            compression: { type: compression },
          }),
        )

        for (let bz = 0; bz * 4 < depth; bz += 1) {
          for (let by = 0; by * 8 < height; by += 1) {
            for (let bx = 0; bx * 16 < width; bx += 1) {
              // Setup 0's block x 2, y 0, z 0 was never written.
              if (setup === 0 && level === 0 && bx === 2 && by === 0 && bz === 0) {
                continue
              }

              files.set(
                `${folder}/${bx.toString()}/${by.toString()}/${bz.toString()}`,
                n5Block({
                  size: [
                    Math.min(16, width - bx * 16),
                    Math.min(8, height - by * 8),
                    Math.min(4, depth - bz * 4),
                  ],
                  elementSize: 2,
                  compression,
                  value: (x, y, z) =>
                    value(setup, level, bx * 16 + x, by * 8 + y, bz * 4 + z),
                }),
              )
            }
          }
        }
      }
    }

    const fetcher = n5FolderFetcher(`${BASE}/`, files)
    const loader = await openBdvImage(`${BASE}/n5.xml`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect([loader.imageWidth, loader.imageHeight, loader.numLevels]).toEqual([40, 20, 2])
    expect(loader.channels.map((channel) => channel.name)).toEqual(['DAPI', 'GFP'])
    expect(loader.zStack).toMatchObject({ sizeZ: 6, defaultZPlane: 2 })
    // Tiles are the blocks: the first, the missing one, and at the coarser
    // level the GFP channel's block x 1, y 1 (an edge block, 4 × 2).
    const tile = async (
      from: ImagePyramidLoader,
      level: number,
      col: number,
      row: number,
    ) => [...((await from.loadTilePixels?.(level, col, row))?.pixels ?? [])]

    expect(await tile(loader, 0, 0, 0)).toEqual(
      Array.from({ length: 16 * 8 }, (_value, index) =>
        value(0, 0, index % 16, Math.floor(index / 16), 2),
      ),
    )
    expect((await tile(loader, 0, 2, 0)).every((sample) => sample === 0)).toBe(true)

    const gfp = await openBdvImage(`${BASE}/n5.xml#c=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const edge = await tile(gfp, 1, 1, 1)

    expect(edge[0]).toBe(value(1, 1, 16, 8, 2))
    expect(edge).toContain(value(1, 1, 19, 9, 2))
    expect(fetcher.requests).toContain('dataset.n5/setup1/timepoint3/s1/1/1/0')
  })

  it('reads a dataset stored as OME-Zarr, chunk by chunk, each view at its indices (plan 38, M3)', async () => {
    // BigStitcher's fused form: two channels of one OME-Zarr image (t, c, z,
    // y, x) of 40 × 20 × 6, big-endian uint16 in Zstandard chunks of
    // 16 × 8 × 4 below `/`, fill value 7, with a level at half x and y.
    const value = (channel: number, level: number, x: number, y: number, z: number) =>
      10_000 * channel + 5000 * level + 1000 * z + 40 * y + x
    const files = new Map<string, Uint8Array | string>()
    const sizes = [
      [40, 20, 6],
      [20, 10, 6],
    ] as const
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<SpimData version="0.2"><BasePath type="relative">.</BasePath><SequenceDescription>
  <ImageLoader format="bdv.multimg.zarr" version="3.0">
    <zarr type="relative">.</zarr>
    <zgroups>
      <zgroup setup="0" tp="3" path="fused.ome.zarr" indicies="0 0" />
      <zgroup setup="1" tp="3" path="fused.ome.zarr" indicies="1 0" />
    </zgroups>
  </ImageLoader>
  <ViewSetups>
    ${[0, 1]
      .map(
        (setup) =>
          `<ViewSetup><id>${setup.toString()}</id><size>40 20 6 2 1</size><voxelSize><unit>micrometer</unit><size>0.5 0.5 2.0</size></voxelSize><attributes><channel>${setup.toString()}</channel></attributes></ViewSetup>`,
      )
      .join('')}
    <Attributes name="channel"><Channel><id>0</id><name>DAPI</name></Channel><Channel><id>1</id><name>GFP</name></Channel></Attributes>
  </ViewSetups>
  <Timepoints type="pattern"><integerpattern>3</integerpattern></Timepoints>
</SequenceDescription></SpimData>`

    files.set('fused.xml', xml)
    files.set(
      'fused.ome.zarr/.zattrs',
      JSON.stringify({
        multiscales: [
          {
            version: '0.4',
            axes: [
              { name: 't', type: 'time' },
              { name: 'c', type: 'channel' },
              { name: 'z', type: 'space' },
              { name: 'y', type: 'space' },
              { name: 'x', type: 'space' },
            ],
            datasets: [
              {
                path: '0',
                coordinateTransformations: [
                  { type: 'scale', scale: [1, 1, 2, 0.5, 0.5] },
                ],
              },
              {
                path: '1',
                coordinateTransformations: [{ type: 'scale', scale: [1, 1, 2, 1, 1] }],
              },
            ],
          },
        ],
      }),
    )

    for (const [level, [width, height, depth]] of sizes.entries()) {
      const folder = `fused.ome.zarr/${level.toString()}`
      files.set(
        `${folder}/.zarray`,
        JSON.stringify({
          zarr_format: 2,
          shape: [1, 2, depth, height, width],
          chunks: [1, 1, 4, 8, 16],
          dtype: '>u2',
          compressor: { id: 'zstd', level: 3 },
          filters: null,
          fill_value: 7,
          order: 'C',
          dimension_separator: '/',
        }),
      )

      for (const channel of [0, 1]) {
        for (let cz = 0; cz * 4 < depth; cz += 1) {
          for (let cy = 0; cy * 8 < height; cy += 1) {
            for (let cx = 0; cx * 16 < width; cx += 1) {
              // DAPI's chunk x 2, y 0, z 0 was never written.
              if (channel === 0 && level === 0 && cx === 2 && cy === 0 && cz === 0) {
                continue
              }

              files.set(
                `${folder}/0/${channel.toString()}/${cz.toString()}/${cy.toString()}/${cx.toString()}`,
                zarrChunk({
                  size: [4, 8, 16],
                  compression: 'zstd',
                  value: (x, y, z) =>
                    value(channel, level, cx * 16 + x, cy * 8 + y, cz * 4 + z),
                }),
              )
            }
          }
        }
      }
    }

    const fetcher = n5FolderFetcher(`${BASE}/`, files)
    const loader = await openBdvImage(`${BASE}/fused.xml`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const plane = loader.zStack?.defaultZPlane ?? 0

    expect([loader.imageWidth, loader.imageHeight, loader.numLevels]).toEqual([40, 20, 2])
    expect(loader.channels.map((channel) => channel.name)).toEqual(['DAPI', 'GFP'])
    expect(loader.zStack).toMatchObject({ sizeZ: 6 })

    const tile = async (
      from: ImagePyramidLoader,
      level: number,
      col: number,
      row: number,
    ) => [...((await from.loadTilePixels?.(level, col, row))?.pixels ?? [])]

    expect(await tile(loader, 0, 0, 0)).toEqual(
      Array.from({ length: 16 * 8 }, (_value, index) =>
        value(0, 0, index % 16, Math.floor(index / 16), plane),
      ),
    )
    expect((await tile(loader, 0, 2, 0)).every((sample) => sample === 7)).toBe(true)

    const gfp = await openBdvImage(`${BASE}/fused.xml#c=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const edge = await tile(gfp, 1, 1, 1)

    expect(edge[0]).toBe(value(1, 1, 16, 8, plane))
    expect(edge).toContain(value(1, 1, 19, 9, plane))
    expect(fetcher.requests).toContain(
      `fused.ome.zarr/1/0/1/${Math.floor(plane / 4).toString()}/1/1`,
    )
    // The image's metadata is read once for both views.
    expect(
      fetcher.requests.filter((path) => path === 'fused.ome.zarr/.zattrs'),
    ).toHaveLength(1)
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
