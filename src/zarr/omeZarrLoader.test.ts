import type * as zarr from 'zarrita'
import { describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { placedImageExtent, type ImagePyramidLoader } from '../data/imagePyramid'
import {
  defaultMorphologyImageZPlane,
  loadCustomMorphologyLayer,
  morphologyImageFromPyramidLoader,
} from '../data/morphologyImage'
import { ImageOnlyDataset } from '../datasets/imageOnlyDataset'
import { sampleDecodedTile } from '../data/tileSamples'
import { ICECHUNK_FIXTURE_ORIGIN, icechunkFixtureFetcher } from '../test/icechunkFixtures'
import { shardedArrayFiles } from '../test/shardedZarrFixtures'
import { byteRangeFetcher, type ByteRangeRequest, zipArchive } from '../test/zipFixtures'
import { chunkWindowSamples, decodeChunk } from '../workers/zarrDecodeCore'
import { clearMissingZarrChunks, missingZarrChunks } from './zarrMissingChunks'
import type { ZarrDecodeRequest, ZarrDecodeResponse } from '../workers/zarrDecodeMessages'
import { ZarrDecodePool, type ZarrDecodeWorkerLike } from '../workers/zarrDecodePool'
import {
  omeZarrImageRootUrl,
  omeZarrPlaneSelectionUrl,
  openOmeZarrImageWithOptions,
} from './omeZarrLoader'

const encoder = new TextEncoder()

// Holds chunks and samples them with the real worker code, behind a
// structured-clone boundary.
class SamplingZarrWorker implements ZarrDecodeWorkerLike {
  onmessage: ((event: MessageEvent<ZarrDecodeResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  private readonly chunks = new Map<string, Promise<zarr.Chunk<zarr.DataType>>>()

  postMessage(message: ZarrDecodeRequest): void {
    const request = structuredClone(message)

    if (request.type === 'put-chunk') {
      this.chunks.set(request.cacheKey, decodeChunk(request.source, request.bytes))
      return
    }

    if (request.type !== 'sample-tile') {
      throw new Error(`Unexpected ${request.type} request.`)
    }

    const chunk = this.chunks.get(request.cacheKey)
    void (async (): Promise<ZarrDecodeResponse> => {
      if (chunk === undefined) {
        return { type: 'miss', id: request.id }
      }

      const tile = chunkWindowSamples(await chunk, request.window, request.sampling)
      return { type: 'samples', id: request.id, ...tile }
    })().then((response) => {
      this.onmessage?.({
        data: structuredClone(response),
      } as MessageEvent<ZarrDecodeResponse>)
    })
  }

  terminate(): void {}
}

describe('OME-Zarr image loader', () => {
  it('opens an OME-Zarr 0.5 image from an Icechunk repository', async () => {
    const loader = await openOmeZarrImageWithOptions(
      `${ICECHUNK_FIXTURE_ORIGIN}/image.icechunk`,
      { fetcher: icechunkFixtureFetcher() },
    )

    expect([loader.imageWidth, loader.imageHeight]).toEqual([8, 8])
    expect([loader.tileWidth, loader.tileHeight]).toEqual([4, 4])
    expect(loader.units.micrometersPerPixel).toBe(0.5)

    const tile = await loader.loadTilePixels(0, 1, 1)

    // Pixel (x=4, y=4) of the image, whose value is 4 × its index.
    expect(tile.pixels[0]).toBe((4 * 8 + 4) * 4)
  })

  it('opens a zipped OME-Zarr image from a store folder in the zip', async () => {
    const url = 'https://example.test/images/image.ome.zarr.zip'
    const files = legacyV2OmeZarrFiles('image.ome.zarr')
    // As macOS zips a folder: deflated entries and resource-fork copies.
    const fetcher = byteRangeFetcher(
      new Map([
        [
          url,
          zipArchive([
            ...Array.from(files, ([name, data]) => ({ name, data, deflate: true })),
            { name: '__MACOSX/image.ome.zarr/._.zattrs', data: Uint8Array.of(0xa3) },
          ]),
        ],
      ]),
    )
    const loader = await openOmeZarrImageWithOptions(url, { fetcher, decodePool: null })

    expect([loader.imageWidth, loader.imageHeight]).toEqual([4, 4])
    expect(loader.units.micrometersPerPixel).toBe(0.5)
    expect(loader.channels.map((channel) => channel.sourceUrl)).toEqual([
      undefined,
      `${url}#c=1`,
      `${url}#c=2`,
    ])
    // Chunk 1.0.0 of level 0 is the green channel's top-left tile.
    const green = await openOmeZarrImageWithOptions(`${url}#c=1`, {
      fetcher,
      decodePool: null,
    })

    await expect(green.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([10, 20, 30, 40]),
    })
  })

  it('opens legacy multiscales metadata and exposes RGB channel loaders', async () => {
    const rootUrl = 'https://example.test/images/sample.ome.zarr'
    const loader = await openOmeZarrImageWithOptions(rootUrl, {
      fetcher: fetcherForFiles(legacyV2OmeZarrFiles('/images/sample.ome.zarr')),
    })

    expect(loader.url).toBe(rootUrl)
    expect(loader.imageWidth).toBe(4)
    expect(loader.imageHeight).toBe(4)
    expect(loader.tileWidth).toBe(2)
    expect(loader.tileHeight).toBe(2)
    expect(loader.units.micrometersPerPixel).toBe(0.5)
    expect(loader.channels).toEqual([
      expect.objectContaining({
        id: 'Channel:0',
        name: 'Red',
        color: [255, 0, 0],
        alphaFromIntensity: false,
      }),
      expect.objectContaining({
        id: 'Channel:1',
        name: 'Green',
        color: [0, 255, 0],
        sourceUrl: `${rootUrl}#c=1`,
        alphaFromIntensity: false,
      }),
      expect.objectContaining({
        id: 'Channel:2',
        name: 'Blue',
        color: [0, 0, 255],
        sourceUrl: `${rootUrl}#c=2`,
        alphaFromIntensity: false,
      }),
    ])
  })

  it('splits large chunks into virtual tiles that share one chunk read', async () => {
    const rootPath = '/images/big.zarr'
    const size = 600
    const pixels = new Uint8Array(size * size)

    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        pixels[y * size + x] = (x + y) % 251
      }
    }

    const fetcher = fetcherForFiles(
      new Map([
        [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
        [
          `${rootPath}/.zattrs`,
          jsonBytes({
            multiscales: [
              {
                axes: [
                  { name: 'y', type: 'space' },
                  { name: 'x', type: 'space' },
                ],
                datasets: [{ path: '0' }],
              },
            ],
          }),
        ],
        [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([size, size], [size, size]))],
        [`${rootPath}/0/0.0`, pixels],
      ]),
    )
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher,
    })

    expect([loader.tileWidth, loader.tileHeight]).toEqual([300, 300])
    expect(loader.tilesForLevel(0)).toHaveLength(4)

    const tiles = await Promise.all(
      loader.tilesForLevel(0).map((tile) => loader.loadTilePixels(0, tile.col, tile.row)),
    )
    const bottomRight = tiles[3]

    expect(bottomRight?.width).toBe(300)
    // Pixel (x=310, y=305) of the image is (10, 5) in the bottom-right tile.
    expect(bottomRight?.pixels[5 * 300 + 10]).toBe((310 + 305) % 251)
    expect(
      requestedPaths(fetcher).filter((path) => path === `${rootPath}/0/0.0`),
    ).toHaveLength(1)
  })

  it('sizes the pixels of OME-Zarr 0.3 levels without a scale from their shapes', async () => {
    const rootPath = '/images/v03.zarr'
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher: fetcherForFiles(
        new Map([
          [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
          [
            `${rootPath}/.zattrs`,
            jsonBytes({
              multiscales: [
                {
                  version: '0.3',
                  axes: ['z', 'y', 'x'],
                  datasets: [{ path: '0' }, { path: '1' }],
                },
              ],
            }),
          ],
          [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([4, 8, 6], [1, 8, 6]))],
          [`${rootPath}/1/.zarray`, jsonBytes(v2ArrayMetadata([2, 4, 3], [1, 4, 3]))],
        ]),
      ),
      decodePool: null,
    })

    // Level 1's one tile covers the whole 6 × 8 µm image, not 3 × 4 µm.
    expect(loader.tileBounds(1, 0, 0)).toMatchObject({
      minX: 0,
      maxX: 6,
      minY: 0,
      maxY: 8,
    })
    expect(loader.bestLevel(0.01)).toBe(1)
    expect(loader.volumeLevels().map((level) => level.voxelSize)).toEqual([
      { x: 1, y: 1, z: 1 },
      { x: 2, y: 2, z: 2 },
    ])
  })

  it('reads OME-Zarr 0.1 and 0.2 arrays without axes as t, c, z, y, x', async () => {
    const rootPath = '/images/v01.zarr'
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher: fetcherForFiles(
        new Map([
          [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
          [
            `${rootPath}/.zattrs`,
            jsonBytes({ multiscales: [{ version: '0.1', datasets: [{ path: '0' }] }] }),
          ],
          [
            `${rootPath}/0/.zarray`,
            jsonBytes(v2ArrayMetadata([1, 2, 5, 4, 4], [1, 1, 1, 4, 4], '<u2')),
          ],
        ]),
      ),
      decodePool: null,
    })

    expect(loader.channels).toHaveLength(2)
    expect(loader.zStack?.sizeZ).toBe(5)
  })

  it('treats SpatialData index-labelled 8-bit three-channel images as RGB', async () => {
    const rootUrl = 'https://example.test/images/he.zarr'
    const loader = await openOmeZarrImageWithOptions(rootUrl, {
      fetcher: fetcherForFiles(
        legacyV2OmeZarrFiles('/images/he.zarr', {
          omero: { channels: [{ label: 0 }, { label: 1 }, { label: '2' }] },
        }),
      ),
    })

    expect(loader.channels.map((channel) => [channel.name, channel.color])).toEqual([
      ['Red', [255, 0, 0]],
      ['Green', [0, 255, 0]],
      ['Blue', [0, 0, 255]],
    ])
    expect(loader.channels.every((channel) => channel.alphaFromIntensity === false)).toBe(
      true,
    )
  })

  it('keeps index-labelled 16-bit three-channel images as fluorescence channels', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/if.zarr',
      {
        fetcher: fetcherForFiles(
          legacyV2OmeZarrFiles('/images/if.zarr', {
            omero: { channels: [{ label: 0 }, { label: 1 }, { label: 2 }] },
            dtype: '<u2',
          }),
        ),
      },
    )

    expect(loader.channels.map((channel) => channel.name)).toEqual([
      'Channel 1',
      'Channel 2',
      'Channel 3',
    ])
    expect(loader.channels.some((channel) => channel.alphaFromIntensity === false)).toBe(
      false,
    )
  })

  it('keeps 16-bit three-channel images coloured or labelled R, G, B as fluorescence', async () => {
    const primaries = await openOmeZarrImageWithOptions(
      'https://example.test/images/primaries.zarr',
      {
        fetcher: fetcherForFiles(
          legacyV2OmeZarrFiles('/images/primaries.zarr', {
            omero: {
              channels: [
                { label: 'CD3', color: 'FF0000' },
                { label: 'CD20', color: '00FF00' },
                { label: 'DAPI', color: '0000FF' },
              ],
            },
            dtype: '<u2',
          }),
        ),
      },
    )
    const labelled = await openOmeZarrImageWithOptions(
      'https://example.test/images/labelled.zarr',
      {
        fetcher: fetcherForFiles(
          legacyV2OmeZarrFiles('/images/labelled.zarr', {
            omero: { channels: [{ label: 'R' }, { label: 'G' }, { label: 'B' }] },
            dtype: '<u2',
          }),
        ),
      },
    )

    expect(primaries.channels.map((channel) => [channel.name, channel.color])).toEqual([
      ['CD3', [255, 0, 0]],
      ['CD20', [0, 255, 0]],
      ['DAPI', [0, 0, 255]],
    ])
    expect(labelled.channels.map((channel) => channel.name)).toEqual(['R', 'G', 'B'])

    for (const loader of [primaries, labelled]) {
      expect(
        loader.channels.some((channel) => channel.alphaFromIntensity === false),
      ).toBe(false)
    }
  })

  it('keeps the omero labels of 8-bit three-channel images coloured R, G, B', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/stained.zarr',
      {
        fetcher: fetcherForFiles(
          legacyV2OmeZarrFiles('/images/stained.zarr', {
            omero: {
              channels: [
                { label: 'Eosin', color: 'FF0000' },
                { label: 'g', color: '00FF00' },
                { label: 'Haematoxylin', color: '0000FF' },
              ],
            },
          }),
        ),
      },
    )

    expect(loader.channels.map((channel) => channel.name)).toEqual([
      'Eosin',
      'Green',
      'Haematoxylin',
    ])
    expect(loader.channels.every((channel) => channel.alphaFromIntensity === false)).toBe(
      true,
    )
  })

  it('parses v0.5 metadata under the ome attribute and converts spatial units', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/plain/zarr.json',
      {
        fetcher: fetcherForFiles(v3OmeZarrFiles('/plain')),
      },
    )

    expect(loader.imageWidth).toBe(20)
    expect(loader.imageHeight).toBe(10)
    expect(loader.tileWidth).toBe(5)
    expect(loader.tileHeight).toBe(5)
    expect(loader.units.micrometersPerPixel).toBe(0.5)
    expect(loader.channels).toEqual([
      expect.objectContaining({
        id: 'Channel:0',
        name: 'DAPI',
        color: [88, 144, 255],
        contrast: { min: 5, max: 200 },
      }),
      expect.objectContaining({
        id: 'Channel:1',
        name: 'Marker',
        sourceUrl: 'https://example.test/plain/zarr.json#c=1',
      }),
    ])
  })

  it('sizes non-square pixels and converts every spec length unit', async () => {
    const open = (rootPath: string, unit: string, scale: [number, number]) =>
      openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
        fetcher: fetcherForFiles(
          new Map([
            [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
            [
              `${rootPath}/.zattrs`,
              jsonBytes({
                multiscales: [
                  {
                    version: '0.4',
                    axes: [
                      { name: 'y', type: 'space', unit },
                      { name: 'x', type: 'space', unit },
                    ],
                    datasets: [
                      {
                        path: '0',
                        coordinateTransformations: [{ type: 'scale', scale }],
                      },
                    ],
                  },
                ],
              }),
            ],
            [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([8, 16], [8, 16]))],
          ]),
        ),
        decodePool: null,
      })
    const tall = await open('/tall.zarr', 'micrometer', [0.25, 0.5])

    // 16 pixels 0.5 µm wide by 8 pixels 0.25 µm tall.
    expect(tall.units).toMatchObject({
      micrometersPerPixel: 0.5,
      yMicrometersPerPixel: 0.25,
    })
    expect(placedImageExtent(tall)).toMatchObject({ maxX: 8, maxY: 2 })
    await expect(
      new ImageOnlyDataset({
        imageUrl: 'https://example.test/tall.zarr',
        openImage: async () => tall,
      }).meta(),
    ).resolves.toMatchObject({ extent: { maxX: 8, maxY: 2 } })

    const tomogram = await open('/tomogram.zarr', 'angstrom', [10, 10])

    expect(tomogram.units.micrometersPerPixel).toBeCloseTo(0.001, 12)
    expect(tomogram.units).not.toHaveProperty('yMicrometersPerPixel')
  })

  it('selects tiles and level bounds from OME-Zarr coordinate transforms', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/sample.ome.zarr',
      {
        fetcher: fetcherForFiles(legacyV2OmeZarrFiles('/images/sample.ome.zarr')),
      },
    )
    const bbox: BBox = {
      minX: micrometers(0),
      maxX: micrometers(2),
      minY: micrometers(0),
      maxY: micrometers(2),
    }

    expect(loader.bestLevel(1)).toBe(1)
    expect(loader.bestLevel(2)).toBe(0)
    expect(loader.tilesForBbox(0, bbox)).toEqual([
      { col: 0, row: 0 },
      { col: 1, row: 0 },
      { col: 0, row: 1 },
      { col: 1, row: 1 },
    ])
    expect(loader.tileBounds(0, 1, 1)).toEqual({
      minX: 1,
      maxX: 2,
      minY: 1,
      maxY: 2,
    })
  })

  it('places levels in an external coordinate system with a planar transform', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/sample.ome.zarr',
      {
        fetcher: fetcherForFiles(legacyV2OmeZarrFiles('/images/sample.ome.zarr')),
        planarTransform: { scaleX: 2, scaleY: 3, translateX: 100, translateY: 50 },
      },
    )

    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(loader.tileBounds(0, 1, 1)).toEqual({
      minX: 102,
      maxX: 104,
      minY: 53,
      maxY: 56,
    })
    expect(
      loader.tilesForBbox(0, {
        minX: micrometers(100),
        maxX: micrometers(101),
        minY: micrometers(54),
        maxY: micrometers(55),
      }),
    ).toEqual([{ col: 0, row: 1 }])
  })

  it('keeps tile bounds in its frame when the image is flipped or axis-swapped', async () => {
    const placement = {
      a: 0,
      b: 1,
      c: micrometers(100),
      d: -1,
      e: 0,
      f: micrometers(50),
    }
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/sample.ome.zarr',
      {
        fetcher: fetcherForFiles(legacyV2OmeZarrFiles('/images/sample.ome.zarr')),
        planarTransform: {
          scaleX: 2,
          scaleY: 3,
          translateX: 0,
          translateY: 0,
          placement,
        },
      },
    )

    expect(loader.placement).toEqual(placement)
    // The frame starts at 0; the placement holds the translation.
    expect(loader.tileBounds(0, 1, 1)).toEqual({ minX: 2, maxX: 4, minY: 3, maxY: 6 })
  })

  it('selects no tiles for a bbox that misses the image', async () => {
    const rootPath = '/images/partial.zarr'
    const files = new Map([
      [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
      [
        `${rootPath}/.zattrs`,
        jsonBytes({
          multiscales: [
            {
              axes: [
                { name: 'y', type: 'space' },
                { name: 'x', type: 'space' },
              ],
              datasets: [{ path: '0' }],
            },
          ],
        }),
      ],
      // 250 × 180 px in 100 × 80 px chunks.
      [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([180, 250], [80, 100]))],
    ])
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher: fetcherForFiles(files),
      planarTransform: { scaleX: 1, scaleY: 1, translateX: 1000, translateY: 2000 },
    })
    const bbox = (minX: number, maxX: number, minY: number, maxY: number): BBox => ({
      minX: micrometers(minX),
      maxX: micrometers(maxX),
      minY: micrometers(minY),
      maxY: micrometers(maxY),
    })

    expect(loader.tileBounds(0, 2, 2)).toEqual({
      minX: 1200,
      maxX: 1250,
      minY: 2160,
      maxY: 2180,
    })
    // Left of and above the image.
    expect(loader.tilesForBbox(0, bbox(500, 900, 2000, 2200))).toEqual([])
    expect(loader.tilesForBbox(0, bbox(1000, 1100, 1500, 1900))).toEqual([])
    // Past the right and bottom edges, over the unused part of the last tiles.
    expect(loader.tilesForBbox(0, bbox(1260, 1280, 2000, 2050))).toEqual([])
    expect(loader.tilesForBbox(0, bbox(1000, 1050, 2185, 2230))).toEqual([])
    // Touching the top edge.
    expect(loader.tilesForBbox(0, bbox(1000, 1050, 1950, 2000))).toEqual([])
    // Reaching onto the image from off its top-left and bottom-right corners.
    expect(loader.tilesForBbox(0, bbox(500, 1010, 1500, 2010))).toEqual([
      { col: 0, row: 0 },
    ])
    expect(loader.tilesForBbox(0, bbox(1240, 1500, 2170, 2500))).toEqual([
      { col: 2, row: 2 },
    ])
  })

  it('samples a virtual tile in the worker that holds its chunk', async () => {
    const rootPath = '/images/sampled.zarr'
    const size = 600
    const pixels = Uint8Array.from(
      { length: size * size },
      (_value, index) => index % 251,
    )
    const files = new Map([
      [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
      [
        `${rootPath}/.zattrs`,
        jsonBytes({
          multiscales: [
            {
              axes: [
                { name: 'y', type: 'space' },
                { name: 'x', type: 'space' },
              ],
              datasets: [{ path: '0' }],
            },
          ],
        }),
      ],
      [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([size, size], [size, size]))],
      [`${rootPath}/0/0.0`, pixels],
    ])
    const url = `https://example.test${rootPath}`
    const inWorker = await openOmeZarrImageWithOptions(url, {
      fetcher: fetcherForFiles(files),
      decodePool: new ZarrDecodePool({
        size: 1,
        workerFactory: () => new SamplingZarrWorker(),
      }),
    })
    const onMainThread = await openOmeZarrImageWithOptions(url, {
      fetcher: fetcherForFiles(files),
      decodePool: null,
    })
    const sampling = { startIndex: 90_001, stride: 7, width: 300, height: 300 }
    const decoded = await onMainThread.loadTilePixels(0, 1, 1)
    const expected = sampleDecodedTile(
      decoded.pixels,
      decoded.width,
      decoded.height,
      sampling,
    )

    const tile = await inWorker.sampleTilePixels(0, 1, 1, sampling)

    expect(Array.from(tile?.samples ?? [])).toEqual(Array.from(expected.samples))
    expect(tile?.pixelCount).toBe(90_000)
    expect(expected.samples.length).toBeGreaterThan(12_000)
    await expect(onMainThread.sampleTilePixels(0, 1, 1, sampling)).resolves.toBeNull()
  })

  it('reads a selected Zarr channel tile as decoded pixels and as a tile raster', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/sample.ome.zarr#c=1',
      { fetcher: fetcherForFiles(legacyV2OmeZarrFiles('/images/sample.ome.zarr')) },
    )

    await expect(loader.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      width: 2,
      height: 2,
      pixels: new Uint8Array([10, 20, 30, 40]),
    })

    // The samples as stored, with the tile's own window; the canvas windows
    // and colours them as it draws (B1).
    await expect(loader.loadTile(0, 0, 0)).resolves.toEqual({
      kind: 'samples',
      samples: new Uint8Array([10, 20, 30, 40]),
      width: 2,
      height: 2,
      lo: 10,
      hi: 40,
    })
  })

  it('treats 403s for missing metadata keys as absent on buckets that deny listing', async () => {
    const rootPath = '/images/sample.ome.zarr'
    const files = legacyV2OmeZarrFiles(rootPath)
    files.delete(`${rootPath}/0/.zattrs`)
    files.delete(`${rootPath}/1/.zattrs`)
    const fetcher = fetcherForFiles(files, { missingStatus: 403 })
    const loader = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#c=1`,
      { fetcher },
    )

    expect(loader.imageWidth).toBe(4)
    expect(loader.channels).toHaveLength(3)
    await expect(loader.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([10, 20, 30, 40]),
    })

    const channelZero = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#c=0`,
      { fetcher: fetcherForFiles(files, { missingStatus: 403, absentKeyStatus: 404 }) },
    )

    // A host that answers 404 for a missing key refuses this chunk for real.
    await expect(channelZero.loadTilePixels(0, 0, 0)).rejects.toThrow('403')
  })

  it('reads chunks a host that refuses missing keys refuses as the fill value', async () => {
    clearMissingZarrChunks()
    const rootPath = '/images/sample.ome.zarr'
    const files = legacyV2OmeZarrFiles(rootPath)
    const loader = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#c=0`,
      { fetcher: fetcherForFiles(files, { missingStatus: 403 }) },
    )

    const tile = await loader.loadTilePixels(0, 0, 0)

    expect(Array.from(tile.pixels)).toEqual([0, 0, 0, 0])
    await vi.waitFor(() => {
      expect(missingZarrChunks().chunks).toEqual([
        {
          store: `https://example.test${rootPath}`,
          key: '0/0.0.0',
          status: 403,
        },
      ])
    })
  })

  it('reads level metadata from consolidated metadata when the image root has it', async () => {
    const rootPath = '/images/sample.ome.zarr'
    const files = legacyV2OmeZarrFiles(rootPath)
    const metadata = Object.fromEntries(
      Array.from(files)
        .filter(([path]) => /\/\.z(?:group|attrs|array)$/.test(path))
        .map(([path, bytes]) => [
          path.slice(rootPath.length + 1),
          JSON.parse(new TextDecoder().decode(bytes)) as unknown,
        ]),
    )
    const fetcher = fetcherForFiles(
      new Map([
        [`${rootPath}/.zmetadata`, jsonBytes({ zarr_consolidated_format: 1, metadata })],
        [`${rootPath}/0/1.0.0`, files.get(`${rootPath}/0/1.0.0`) ?? new Uint8Array()],
      ]),
      { missingStatus: 403 },
    )
    const loader = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#c=1`,
      { fetcher },
    )

    expect(loader.imageWidth).toBe(4)
    await expect(loader.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([10, 20, 30, 40]),
    })
    expect(requestedPaths(fetcher)).not.toContainEqual(
      expect.stringMatching(/\.z(?:group|attrs|array)$/),
    )
  })

  it('normalizes metadata URLs to their Zarr root', () => {
    expect(omeZarrImageRootUrl('https://example.test/image/zarr.json')).toBe(
      'https://example.test/image',
    )
    expect(omeZarrImageRootUrl('https://example.test/image/.zattrs?token=1')).toBe(
      'https://example.test/image?token=1',
    )
  })

  it('opens the first series of a bioformats2raw layout', async () => {
    const rootPath = '/images/converted.zarr'
    const layoutFiles = new Map([
      [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
      [`${rootPath}/.zattrs`, jsonBytes({ 'bioformats2raw.layout': 3 })],
    ])
    const withSeries = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#c=1`,
      {
        fetcher: fetcherForFiles(
          new Map([
            ...layoutFiles,
            [`${rootPath}/OME/.zgroup`, jsonBytes({ zarr_format: 2 })],
            [`${rootPath}/OME/.zattrs`, jsonBytes({ series: ['1'] })],
            ...legacyV2OmeZarrFiles(`${rootPath}/1`),
          ]),
        ),
      },
    )

    expect(withSeries.imageWidth).toBe(4)
    expect(withSeries.channels).toHaveLength(3)
    await expect(withSeries.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([10, 20, 30, 40]),
    })

    // Without an OME group, the first series is at 0.
    const withoutOmeGroup = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#c=1`,
      {
        fetcher: fetcherForFiles(
          new Map([...layoutFiles, ...legacyV2OmeZarrFiles(`${rootPath}/0`)]),
          { missingStatus: 403 },
        ),
      },
    )

    await expect(withoutOmeGroup.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([10, 20, 30, 40]),
    })
  })

  it('opens a z-stack on the plane omero rendering settings name, else the middle one', async () => {
    const rootPath = '/images/stack.ome.zarr'
    const open = (omero?: unknown) =>
      openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
        fetcher: fetcherForFiles(zStackOmeZarrFiles(rootPath, { omero })),
      })
    const withDefaultZ = await open({ rdefs: { defaultZ: 2 } })
    const zPlanes = [{ zIndex: 0 }, { zIndex: 1 }, { zIndex: 2 }]

    expect(withDefaultZ.zStack).toEqual({ sizeZ: 3, defaultZPlane: 2 })
    expect(withDefaultZ.channels.map((channel) => channel.zPlanes)).toEqual([
      zPlanes,
      zPlanes,
    ])
    await expect(firstPixel(withDefaultZ)).resolves.toBe(3)

    // Without rendering settings, or with an out-of-range plane, the middle
    // plane is read, as for other z-stacks.
    for (const omero of [undefined, { rdefs: { defaultZ: 3 } }]) {
      const loader = await open(omero)

      expect(loader.zStack?.defaultZPlane).toBe(1)
      await expect(firstPixel(loader)).resolves.toBe(2)
    }
  })

  // Plan 26: Cell Query measures a level chunk by chunk.
  it('reads a chunk as stored, with the window of its channel and plane', async () => {
    const fetcher = fetcherForFiles(zStackOmeZarrFiles('/images/stack.ome.zarr'))
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/stack.ome.zarr#c=1&z=2',
      { fetcher, decodePool: null },
    )

    expect(loader.chunkGrid(0)).toEqual({
      chunkWidth: 2,
      chunkHeight: 2,
      chunkBytes: 4,
      micrometersPerPixel: 1,
      micrometersPerPixelY: 1,
    })
    const chunk = await loader.readChunk(0, 0, 0)

    expect(chunk.source).toMatchObject({ chunkKey: '1.2.0.0', coords: [1, 2, 0, 0] })
    expect(Array.from(chunk.bytes ?? [])).toEqual([13, 13, 13, 13])
    expect(chunk.window).toEqual({
      xAxis: 3,
      yAxis: 2,
      x0: 0,
      y0: 0,
      width: 2,
      height: 2,
      fixedAxes: [
        { axis: 0, index: 0 },
        { axis: 1, index: 0 },
      ],
    })
  })

  it('selects a z plane with a z hash parameter beside the channel selector', async () => {
    const rootUrl = 'https://example.test/images/stack.ome.zarr'
    const fetcher = fetcherForFiles(zStackOmeZarrFiles('/images/stack.ome.zarr'))
    const open = (hash: string) =>
      openOmeZarrImageWithOptions(`${rootUrl}${hash}`, { fetcher })
    const channelOnePlaneZero = await open('#c=1&z=0')

    expect(channelOnePlaneZero.zStack?.defaultZPlane).toBe(0)
    await expect(firstPixel(channelOnePlaneZero)).resolves.toBe(11)

    // The image's channel loaders read the plane its URL selects.
    const planeTwo = await open('#z=2')

    await expect(firstPixel(planeTwo)).resolves.toBe(3)
    expect(planeTwo.channels[1]?.sourceUrl).toBe(`${rootUrl}#z=2&c=1`)

    // Selectors that are not planes of the stack read the default plane.
    for (const hash of ['#z=3', '#z=-1', '#z=one', '#z=']) {
      await expect(firstPixel(await open(hash))).resolves.toBe(2)
    }

    expect(omeZarrPlaneSelectionUrl(`${rootUrl}#c=1`, 2)).toBe(`${rootUrl}#c=1&z=2`)
  })

  // Plan 28: time points.
  it('opens a time series on the time point omero rendering settings name, else the first', async () => {
    const rootPath = '/images/movie.ome.zarr'
    const open = (omero?: unknown) =>
      openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
        fetcher: fetcherForFiles(timeLapseOmeZarrFiles(rootPath, { omero })),
      })
    const withDefaultT = await open({ rdefs: { defaultT: 2 } })

    expect(withDefaultT.timeSeries).toEqual({ sizeT: 4, defaultTimePoint: 2 })
    // z opens on the middle plane, as for other z-stacks.
    await expect(firstPixel(withDefaultT)).resolves.toBe(50 * 2 + 1 + 1)

    for (const omero of [undefined, { rdefs: { defaultT: 4 } }]) {
      const loader = await open(omero)

      expect(loader.timeSeries?.defaultTimePoint).toBe(0)
      await expect(firstPixel(loader)).resolves.toBe(2)
    }

    // One time point is not a time series.
    const still = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher: fetcherForFiles(timeLapseOmeZarrFiles(rootPath, { sizeT: 1 })),
    })

    expect(still.timeSeries).toBeUndefined()
  })

  it('selects a time point with a t hash parameter and keeps it in channel URLs', async () => {
    const rootUrl = 'https://example.test/images/movie.ome.zarr'
    const fetcher = fetcherForFiles(timeLapseOmeZarrFiles('/images/movie.ome.zarr'))
    const open = (hash: string) =>
      openOmeZarrImageWithOptions(`${rootUrl}${hash}`, { fetcher })
    const timeThree = await open('#t=3')

    expect(timeThree.timeSeries?.defaultTimePoint).toBe(3)
    await expect(firstPixel(timeThree)).resolves.toBe(50 * 3 + 1 + 1)
    expect(timeThree.channels[1]?.sourceUrl).toBe(`${rootUrl}#t=3&c=1`)

    const channelOne = await open('#c=1&t=1&z=0')

    await expect(firstPixel(channelOne)).resolves.toBe(50 + 10 + 0 + 1)
    expect(channelOne.channels[1]?.sourceUrl).toBe(`${rootUrl}#t=1&z=0&c=1`)

    for (const hash of ['#t=4', '#t=-1', '#t=one', '#t=']) {
      await expect(firstPixel(await open(hash))).resolves.toBe(2)
    }
  })

  it('makes a loader at another plane without requests', async () => {
    // A path of its own: decoded chunks are cached by URL across tests.
    const rootUrl = 'https://example.test/images/planes.ome.zarr'
    const fetcher = fetcherForFiles(timeLapseOmeZarrFiles('/images/planes.ome.zarr'))
    const loader = await openOmeZarrImageWithOptions(rootUrl, {
      fetcher,
      decodePool: null,
    })
    const requestsBefore = requestedPaths(fetcher).length
    const later = loader.atPlane({ t: 3 })

    expect(requestedPaths(fetcher)).toHaveLength(requestsBefore)
    expect(later.url).toBe(`${rootUrl}#t=3&z=1`)
    expect(later.timeSeries).toEqual({ sizeT: 4, defaultTimePoint: 3 })
    expect(later.zStack).toEqual({ sizeZ: 3, defaultZPlane: 1 })
    await expect(firstPixel(later)).resolves.toBe(50 * 3 + 1 + 1)

    // The loader's own plane maps back to it, from a derived loader too.
    expect(loader.atPlane({ t: 0, z: 1 })).toBe(loader)
    expect(later.atPlane({ t: 0 })).toBe(loader)
    // A plane asked for again gets the same loader, so its tile requests
    // carry on.
    expect(loader.atPlane({ t: 3 })).toBe(later)
    expect(later.atPlane({ z: 1 })).toBe(later)

    // An axis left out keeps the loader's index; indices are clamped.
    const deeper = later.atPlane({ z: 2 })

    expect(deeper.url).toBe(`${rootUrl}#t=3&z=2`)
    await expect(firstPixel(deeper)).resolves.toBe(50 * 3 + 2 + 1)
    expect(loader.atPlane({ t: 99, z: -4 }).url).toBe(`${rootUrl}#t=3&z=0`)
    // Reading the new planes requested only their chunks.
    expect(requestedPaths(fetcher).slice(requestsBefore)).toEqual([
      '/images/planes.ome.zarr/0/3.0.1.0.0',
      '/images/planes.ome.zarr/0/3.0.2.0.0',
    ])

    // A channel's loader keeps its channel.
    const channelOne = await openOmeZarrImageWithOptions(`${rootUrl}#c=1`, {
      fetcher,
      decodePool: null,
    })
    const channelOneLater = channelOne.atPlane({ t: 2 })

    expect(channelOneLater.url).toBe(`${rootUrl}#c=1&t=2&z=1`)
    await expect(firstPixel(channelOneLater)).resolves.toBe(50 * 2 + 10 + 1 + 1)
  })

  it('reports the time step only when the t axis has a time unit', async () => {
    const rootPath = '/images/movie.ome.zarr'
    const open = (options: { readonly tUnit?: string; readonly tScale?: number }) =>
      openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
        fetcher: fetcherForFiles(timeLapseOmeZarrFiles(rootPath, options)),
      })

    expect((await open({ tUnit: 'minute', tScale: 1.5 })).timeSeries?.timeStep).toEqual({
      value: 1.5,
      unit: 'min',
    })
    expect((await open({ tUnit: 'seconds' })).timeSeries?.timeStep).toEqual({
      value: 1,
      unit: 's',
    })

    for (const options of [{ tUnit: 'meter', tScale: 2 }, { tScale: 2 }]) {
      expect((await open(options)).timeSeries?.timeStep).toBeUndefined()
    }
  })

  it('finds a time axis by name without a type, beside no channel axis', async () => {
    // As OME-Zarr 0.3 writes it (IDR idr0109A): axes are names only.
    const rootPath = '/images/cells.ome.zarr'
    const files = new Map([
      [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
      [
        `${rootPath}/.zattrs`,
        jsonBytes({
          multiscales: [
            { version: '0.3', axes: ['t', 'y', 'x'], datasets: [{ path: '0' }] },
          ],
        }),
      ],
      [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([3, 2, 2], [1, 2, 2]))],
      [`${rootPath}/0/0.0.0`, new Uint8Array(4).fill(1)],
      [`${rootPath}/0/1.0.0`, new Uint8Array(4).fill(2)],
      [`${rootPath}/0/2.0.0`, new Uint8Array(4).fill(3)],
    ])
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher: fetcherForFiles(files),
      decodePool: null,
    })

    expect(loader.timeSeries).toEqual({ sizeT: 3, defaultTimePoint: 0 })
    expect(loader.zStack).toBeUndefined()
    await expect(firstPixel(loader.atPlane({ t: 2 }))).resolves.toBe(3)
  })

  it('reports the z spacing only when the z axis has a length unit', async () => {
    const rootPath = '/images/stack.ome.zarr'
    const open = (zAxisUnit?: string) =>
      openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
        fetcher: fetcherForFiles(
          zStackOmeZarrFiles(rootPath, {
            zScale: 500,
            ...(zAxisUnit === undefined ? {} : { zAxisUnit }),
          }),
        ),
      })

    expect((await open('nanometer')).zStack?.micrometersPerPlane).toBe(0.5)
    // bioformats2raw writes a unitless z scale when the spacing is unknown.
    expect((await open()).zStack).not.toHaveProperty('micrometersPerPlane')
  })

  it('reads the matching plane of pyramid levels downsampled along z', async () => {
    const rootPath = '/images/isotropic.ome.zarr'
    const files = new Map([
      [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
      [
        `${rootPath}/.zattrs`,
        jsonBytes({
          multiscales: [
            {
              axes: [
                { name: 'z', type: 'space' },
                { name: 'y', type: 'space' },
                { name: 'x', type: 'space' },
              ],
              datasets: [{ path: '0' }, { path: '1' }],
            },
          ],
        }),
      ],
      [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([4, 2, 2], [1, 2, 2]))],
      [`${rootPath}/1/.zarray`, jsonBytes(v2ArrayMetadata([2, 1, 1], [1, 1, 1]))],
      ...[0, 1, 2, 3].map(
        (z) =>
          [`${rootPath}/0/${z.toString()}.0.0`, new Uint8Array(4).fill(z + 1)] as const,
      ),
      ...[0, 1].map(
        (z) =>
          [`${rootPath}/1/${z.toString()}.0.0`, new Uint8Array([10 * (z + 1)])] as const,
      ),
    ])
    const loader = await openOmeZarrImageWithOptions(
      `https://example.test${rootPath}#z=3`,
      { fetcher: fetcherForFiles(files) },
    )

    await expect(loader.loadTilePixels(0, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([4, 4, 4, 4]),
    })
    // Level 1 halves z, so level-0 plane 3 is its plane 1.
    await expect(loader.loadTilePixels(1, 0, 0)).resolves.toMatchObject({
      pixels: new Uint8Array([20]),
    })
  })

  it('opens other z planes of a morphology z-stack with a z selector', async () => {
    const rootUrl = 'https://example.test/images/stack.ome.zarr'
    const fetcher = fetcherForFiles(
      zStackOmeZarrFiles('/images/stack.ome.zarr', { omero: { rdefs: { defaultZ: 2 } } }),
    )
    const openImage = vi.fn((url: string) =>
      openOmeZarrImageWithOptions(url, { fetcher }),
    )
    const baseLoader = await openImage(rootUrl)
    const image = await morphologyImageFromPyramidLoader(rootUrl, baseLoader, {
      openImage,
    })

    expect(image.zStack).toMatchObject({ sizeZ: 3, zPlane: 2 })
    // Channel 0 at the default plane is the image URL's own loader.
    expect(image.channelLoaders[0]?.loader).toBe(baseLoader)
    expect(image.channelLoaders[1]?.loader.url).toBe(`${rootUrl}#c=1`)
    await expect(channelFirstPixels(image.channelLoaders)).resolves.toEqual([3, 13])

    const firstPlane = await image.openPlane?.({ z: 0 })

    expect(firstPlane?.zStack?.zPlane).toBe(0)
    expect(firstPlane?.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${rootUrl}#z=0`,
      `${rootUrl}#c=1&z=0`,
    ])
    await expect(channelFirstPixels(firstPlane?.channelLoaders ?? [])).resolves.toEqual([
      1, 11,
    ])

    // A restored plane opens there.
    const restored = await morphologyImageFromPyramidLoader(rootUrl, baseLoader, {
      openImage,
      zPlane: 1,
    })

    await expect(channelFirstPixels(restored.channelLoaders)).resolves.toEqual([2, 12])
  })

  it('opens a custom layer’s z-stack at its default plane, or the plane a link names', async () => {
    const rootUrl = 'https://example.test/images/stack.ome.zarr'
    const open = (omero: unknown, zPlane?: number) => {
      const fetcher = fetcherForFiles(
        zStackOmeZarrFiles('/images/stack.ome.zarr', { omero }),
      )

      return loadCustomMorphologyLayer(rootUrl, {
        openImage: (url) => openOmeZarrImageWithOptions(url, { fetcher }),
        ...(zPlane === undefined ? {} : { zPlane }),
      })
    }

    // The plane the file names is the layer's default, else the middle one.
    const named = await open({ rdefs: { defaultZ: 2 } })
    const unnamed = await open(undefined)

    expect(named.zStack?.zPlane).toBe(2)
    expect(unnamed.zStack?.zPlane).toBe(1)
    expect(defaultMorphologyImageZPlane(named.loader.zStack!)).toBe(2)
    expect(defaultMorphologyImageZPlane(unnamed.loader.zStack!)).toBe(1)

    const linked = await open({ rdefs: { defaultZ: 2 } }, 0)

    expect(linked.zStack?.zPlane).toBe(0)
    // The plane is in the loaders' URLs, so its tiles are cached on their own.
    expect(linked.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${rootUrl}#z=0`,
      `${rootUrl}#c=1&z=0`,
    ])
    expect(named.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      rootUrl,
      `${rootUrl}#c=1`,
    ])
    await expect(channelFirstPixels(linked.channelLoaders)).resolves.toEqual([1, 11])
    await expect(channelFirstPixels(named.channelLoaders)).resolves.toEqual([3, 13])

    // A plane past the stack's end is its last.
    expect((await open(undefined, 99)).zStack?.zPlane).toBe(2)
  })

  // Plan 28-D5.
  it('opens other time points of a morphology image without opening loaders', async () => {
    const rootUrl = 'https://example.test/images/series.ome.zarr'
    const fetcher = fetcherForFiles(
      timeLapseOmeZarrFiles('/images/series.ome.zarr', {
        omero: { rdefs: { defaultT: 1 } },
        tUnit: 'second',
        tScale: 30,
      }),
    )
    const openImage = vi.fn((url: string) =>
      openOmeZarrImageWithOptions(url, { fetcher }),
    )
    const baseLoader = await openImage(rootUrl)
    const image = await morphologyImageFromPyramidLoader(rootUrl, baseLoader, {
      openImage,
    })

    expect(image.timeSeries).toEqual({
      sizeT: 4,
      timePoint: 1,
      timeStep: { value: 30, unit: 's' },
    })
    expect(image.zStack).toMatchObject({ sizeZ: 3, zPlane: 1 })
    expect(image.channelLoaders[0]?.loader).toBe(baseLoader)
    await expect(channelFirstPixels(image.channelLoaders)).resolves.toEqual([52, 62])

    openImage.mockClear()
    const later = await image.openPlane?.({ t: 3 })

    expect(openImage).not.toHaveBeenCalled()
    expect(later?.timeSeries?.timePoint).toBe(3)
    expect(later?.zStack?.zPlane).toBe(1)
    expect(later?.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${rootUrl}#t=3&z=1`,
      `${rootUrl}#c=1&t=3&z=1`,
    ])
    await expect(channelFirstPixels(later?.channelLoaders ?? [])).resolves.toEqual([
      152, 162,
    ])

    // z changes keep the time point; the image's plane gives its loaders back.
    const deeper = await later?.openPlane?.({ z: 2 })

    expect(deeper?.timeSeries?.timePoint).toBe(3)
    await expect(channelFirstPixels(deeper?.channelLoaders ?? [])).resolves.toEqual([
      153, 163,
    ])
    expect((await deeper?.openPlane?.({ z: 1, t: 1 }))?.channelLoaders).toBe(
      image.channelLoaders,
    )

    // A restored time point opens there.
    const restored = await morphologyImageFromPyramidLoader(rootUrl, baseLoader, {
      openImage,
      timePoint: 2,
    })

    expect(restored.timeSeries?.timePoint).toBe(2)
    await expect(channelFirstPixels(restored.channelLoaders)).resolves.toEqual([102, 112])
  })

  it('opens other z planes of a z-stack without a channel axis', async () => {
    const rootPath = '/images/volume.ome.zarr'
    const rootUrl = `https://example.test${rootPath}`
    const fetcher = fetcherForFiles(
      new Map([
        [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
        [
          `${rootPath}/.zattrs`,
          jsonBytes({
            omero: { channels: [{ label: 'CT', window: { start: 1, end: 150 } }] },
            multiscales: [
              {
                axes: [
                  { name: 'z', type: 'space' },
                  { name: 'y', type: 'space' },
                  { name: 'x', type: 'space' },
                ],
                datasets: [{ path: '0' }],
              },
            ],
          }),
        ],
        [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([3, 2, 2], [1, 2, 2]))],
        ...[0, 1, 2].map(
          (z) =>
            [`${rootPath}/0/${z.toString()}.0.0`, new Uint8Array(4).fill(z + 1)] as const,
        ),
      ]),
    )
    const openImage = vi.fn((url: string) =>
      openOmeZarrImageWithOptions(url, { fetcher }),
    )
    const baseLoader = await openImage(rootUrl)

    // The image is one grayscale channel, so the z-stack has planes to list.
    expect(baseLoader.zStack).toEqual({ sizeZ: 3, defaultZPlane: 1 })
    expect(baseLoader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'CT',
        color: [255, 255, 255],
        contrast: { min: 1, max: 150 },
        zPlanes: [{ zIndex: 0 }, { zIndex: 1 }, { zIndex: 2 }],
      },
    ])

    const image = await morphologyImageFromPyramidLoader(rootUrl, baseLoader, {
      openImage,
    })

    expect(image.zStack).toMatchObject({ sizeZ: 3, zPlane: 1 })
    expect(image.channelLoaders[0]?.loader).toBe(baseLoader)
    await expect(channelFirstPixels(image.channelLoaders)).resolves.toEqual([2])

    const firstPlane = await image.openPlane?.({ z: 0 })

    expect(firstPlane?.channelLoaders.map((channel) => channel.loader.url)).toEqual([
      `${rootUrl}#z=0`,
    ])
    await expect(channelFirstPixels(firstPlane?.channelLoaders ?? [])).resolves.toEqual([
      1,
    ])
  })

  it('reads a channel of a z-stack as a volume', async () => {
    const rootUrl = 'https://example.test/images/stack.ome.zarr'
    const fetcher = fetcherForFiles(
      zStackOmeZarrFiles('/images/stack.ome.zarr', {
        zAxisUnit: 'micrometer',
        zScale: 2,
      }),
    )
    const loader = await openOmeZarrImageWithOptions(`${rootUrl}#c=1&z=0`, { fetcher })
    const progress: number[] = []

    expect(loader.volumeLevels()).toEqual([
      { level: 0, width: 2, height: 2, depth: 3, voxelSize: { x: 1, y: 1, z: 2 } },
    ])

    const volume = await loader.loadVolume(0, undefined, (planes) => {
      progress.push(planes)
    })

    // Every plane of channel 1, whichever plane the URL selects.
    expect(volume).toMatchObject({ width: 2, height: 2, depth: 3 })
    expect(Array.from(volume.data)).toEqual([
      11, 11, 11, 11, 12, 12, 12, 12, 13, 13, 13, 13,
    ])
    expect(progress).toEqual([1, 2, 3])
  })

  it('reads a sharded z-stack a whole shard per request', async () => {
    const rootUrl = 'https://example.test/images/sharded.ome.zarr'
    const requests: ByteRangeRequest[] = []
    const loader = await openOmeZarrImageWithOptions(rootUrl, {
      fetcher: byteRangeFetcher(shardedZStackFiles(rootUrl, 1), requests),
    })
    const progress: number[] = []

    requests.length = 0
    const volume = await loader.loadVolume(0, undefined, (planes) => {
      progress.push(planes)
    })

    // Planes 2 and 3 are in the missing shard.
    expect(volume).toMatchObject({ width: 4, height: 3, depth: 5 })
    expect(Array.from(volume.data)).toEqual(shardedZStackVoxels(0, [2, 3]))
    expect(shardRequests(rootUrl, requests)).toEqual([
      'GET c/0/0/0',
      'GET c/1/0/0',
      'GET c/2/0/0',
    ])
    expect(progress.at(-1)).toBe(5)
  })

  it('reads every 2nd plane of a z-stack, leaving the other chunks unread', async () => {
    const rootUrl = 'https://example.test/images/stack.ome.zarr'
    const fetcher = fetcherForFiles(
      zStackOmeZarrFiles('/images/stack.ome.zarr', {
        zAxisUnit: 'micrometer',
        zScale: 2,
      }),
    )
    const loader = await openOmeZarrImageWithOptions(`${rootUrl}#c=1&z=0`, { fetcher })
    const progress: number[] = []

    expect(loader.volumePlaneStrides).toBe(true)
    expect(loader.volumeLevels(2)).toEqual([
      {
        level: 0,
        width: 2,
        height: 2,
        depth: 2,
        voxelSize: { x: 1, y: 1, z: 4 },
        planeStride: 2,
      },
    ])

    vi.mocked(fetcher).mockClear()
    const volume = await loader.loadVolume(
      0,
      undefined,
      (planes) => {
        progress.push(planes)
      },
      2,
    )

    expect(volume).toMatchObject({ width: 2, height: 2, depth: 2 })
    expect(Array.from(volume.data)).toEqual([11, 11, 11, 11, 13, 13, 13, 13])
    expect(progress).toEqual([1, 2])
    // Plane 1's chunk is not read.
    expect(
      requestedPaths(fetcher)
        .filter((path) => !path.endsWith('/.zarray'))
        .sort(),
    ).toEqual(['/images/stack.ome.zarr/0/1.0.0.0', '/images/stack.ome.zarr/0/1.2.0.0'])
  })

  it('takes as many fewer planes of a level whose z is reduced', async () => {
    const rootPath = '/images/reduced.ome.zarr'
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher: fetcherForFiles(
        new Map([
          [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
          [
            `${rootPath}/.zattrs`,
            jsonBytes({
              multiscales: [
                {
                  axes: ['z', 'y', 'x'].map((name) => ({ name, type: 'space' })),
                  datasets: [
                    {
                      path: '0',
                      coordinateTransformations: [{ type: 'scale', scale: [1, 1, 1] }],
                    },
                    {
                      path: '1',
                      coordinateTransformations: [{ type: 'scale', scale: [2, 2, 2] }],
                    },
                  ],
                },
              ],
            }),
          ],
          [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([8, 4, 4], [1, 4, 4]))],
          [`${rootPath}/1/.zarray`, jsonBytes(v2ArrayMetadata([4, 2, 2], [1, 2, 2]))],
        ]),
      ),
    })

    // Every 4th plane of the image is every 2nd of level 1.
    expect(
      loader.volumeLevels(4).map(({ level, depth, planeStride }) => ({
        level,
        depth,
        planeStride,
      })),
    ).toEqual([
      { level: 0, depth: 2, planeStride: 4 },
      { level: 1, depth: 2, planeStride: 2 },
    ])
    expect(loader.volumeLevels(2)[1]).toMatchObject({ depth: 4 })
    expect(loader.volumeLevels(2)[1]).not.toHaveProperty('planeStride')
  })

  it('reads every 2nd plane of a sharded z-stack a whole shard per request', async () => {
    const rootUrl = 'https://example.test/images/sharded.ome.zarr'
    const requests: ByteRangeRequest[] = []
    const loader = await openOmeZarrImageWithOptions(rootUrl, {
      fetcher: byteRangeFetcher(shardedZStackFiles(rootUrl, 1), requests),
    })
    const progress: number[] = []

    requests.length = 0
    const volume = await loader.loadVolume(
      0,
      undefined,
      (planes) => {
        progress.push(planes)
      },
      2,
    )
    const planeSize = 3 * 4
    const voxels = shardedZStackVoxels(0, [2, 3])

    // Planes 0, 2 (in the missing shard) and 4.
    expect(volume).toMatchObject({ width: 4, height: 3, depth: 3 })
    expect(Array.from(volume.data)).toEqual([
      ...voxels.slice(0, planeSize),
      ...voxels.slice(2 * planeSize, 3 * planeSize),
      ...voxels.slice(4 * planeSize, 5 * planeSize),
    ])
    // Shards this small are quicker read whole than chunk by chunk.
    expect(shardRequests(rootUrl, requests)).toEqual([
      'GET c/0/0/0',
      'GET c/1/0/0',
      'GET c/2/0/0',
    ])
    expect(progress.at(-1)).toBe(3)
  })

  it('range-reads a sharded z-stack whose shards hold every channel', async () => {
    const rootUrl = 'https://example.test/images/sharded-channels.ome.zarr'
    const requests: ByteRangeRequest[] = []
    const loader = await openOmeZarrImageWithOptions(`${rootUrl}#c=1`, {
      fetcher: byteRangeFetcher(shardedZStackFiles(rootUrl, 2), requests),
    })

    requests.length = 0
    const volume = await loader.loadVolume(0)
    const reads = shardRequests(rootUrl, requests)

    expect(Array.from(volume.data)).toEqual(shardedZStackVoxels(1, [2, 3]))
    // Whole shards would read channel 0 too.
    expect(reads).toContain('HEAD c/0/0/0/0')
    expect(
      reads.every((read) => read.startsWith('HEAD ') || read.includes('bytes=')),
    ).toBe(true)
  })

  it('stops a volume read when its own signal aborts', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/stack.ome.zarr#c=1',
      { fetcher: fetcherForFiles(zStackOmeZarrFiles('/images/stack.ome.zarr')) },
    )
    const controller = new AbortController()
    controller.abort()

    await expect(loader.loadVolume(0, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('starts no more slabs, and reports no progress, once a slab fails', async () => {
    const rootPath = '/images/deep.zarr'
    const depth = 12
    const files = new Map<string, Uint8Array>([
      [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
      [
        `${rootPath}/.zattrs`,
        jsonBytes({
          multiscales: [
            { version: '0.4', axes: ['z', 'y', 'x'], datasets: [{ path: '0' }] },
          ],
        }),
      ],
      [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([depth, 2, 2], [1, 2, 2]))],
      ...Array.from(
        { length: depth },
        (_value, z) => [`${rootPath}/0/${z}.0.0`, new Uint8Array(4).fill(z)] as const,
      ),
    ])
    const served = fetcherForFiles(files)
    const chunkReads: string[] = []
    // Plane 0 is refused at once; the others take a moment.
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = requestUrl(input).pathname

      if (/\/0\/\d+\.0\.0$/.test(path)) {
        chunkReads.push(path)

        if (path.endsWith('/0/0.0.0')) {
          return new Response(null, { status: 403 })
        }

        await new Promise((resolve) => setTimeout(resolve, 10))
      }

      return served(input)
    }) as unknown as typeof fetch
    const loader = await openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
      fetcher,
      decodePool: null,
    })
    let rejected = false
    let progressAfterFailure = 0

    await expect(
      loader.loadVolume(0, undefined, () => {
        progressAfterFailure += rejected ? 1 : 0
      }),
    ).rejects.toMatchObject({ name: 'ZarrChunkUnavailableError' })
    rejected = true
    await new Promise((resolve) => setTimeout(resolve, 50))

    // The eight slabs read at once, and no more.
    expect(chunkReads).toHaveLength(8)
    expect(progressAfterFailure).toBe(0)
  })

  // zarrita 0.7.6 and earlier read a shard's index under the signal of the
  // first read that wanted it, so cancelling that read failed the other reads
  // of that shard.
  it('leaves a volume read running when an earlier read of its shards is cancelled', async () => {
    const rootUrl = 'https://example.test/images/shared-index-volume.ome.zarr'
    const files = shardedZStackFiles(rootUrl, 2)
    const index = holdShardIndexRead(
      byteRangeFetcher(files),
      files,
      `${rootUrl}/0/c/0/0/0/0`,
    )
    const loader = await openOmeZarrImageWithOptions(`${rootUrl}#c=1`, {
      fetcher: index.fetcher,
      decodePool: null,
    })
    const cancelled = new AbortController()

    const first = loader.loadVolume(0, cancelled.signal)
    await index.requested
    const second = loader.loadVolume(0, new AbortController().signal)
    await nextTasks()
    cancelled.abort()
    index.release()

    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(Array.from((await second).data)).toEqual(shardedZStackVoxels(1, [2, 3]))
    expect(index.reads).toBe(1)
  })

  it("leaves a tile's chunk read running when a volume read of its shard is cancelled", async () => {
    const rootUrl = 'https://example.test/images/shared-index-tile.ome.zarr'
    const files = shardedZStackFiles(rootUrl, 2)
    const index = holdShardIndexRead(
      byteRangeFetcher(files),
      files,
      `${rootUrl}/0/c/0/0/0/0`,
    )
    const loader = await openOmeZarrImageWithOptions(`${rootUrl}#c=1&z=0`, {
      fetcher: index.fetcher,
      decodePool: null,
    })
    const cancelled = new AbortController()

    const volume = loader.loadVolume(0, cancelled.signal)
    await index.requested
    // Read for the shared decoded-chunk cache, with no signal.
    const tile = loader.loadTilePixels(0, 0, 0)
    await nextTasks()
    cancelled.abort()
    index.release()

    await expect(volume).rejects.toMatchObject({ name: 'AbortError' })
    await expect(tile).resolves.toMatchObject({
      pixels: new Uint8Array([100, 101, 104, 105]),
    })
    expect(index.reads).toBe(1)
  })

  it('leaves the plane spacing unknown when only x and y have units', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/stack.ome.zarr',
      {
        fetcher: fetcherForFiles(
          zStackOmeZarrFiles('/images/stack.ome.zarr', { xyUnit: 'micrometer' }),
        ),
      },
    )

    expect(loader.volumeLevels()[0]?.voxelSize).toEqual({ x: 1, y: 1 })
  })

  it('has no volume levels without a z axis', async () => {
    const loader = await openOmeZarrImageWithOptions(
      'https://example.test/images/legacy.ome.zarr',
      { fetcher: fetcherForFiles(legacyV2OmeZarrFiles('/images/legacy.ome.zarr')) },
    )

    expect(loader.volumeLevels()).toEqual([])
    await expect(loader.loadVolume(0)).rejects.toThrow('no z axis')
  })

  it('names a data type it cannot draw when the image opens', async () => {
    for (const dtype of ['<i8', '<u8', '<f2', '|b1']) {
      const rootPath = `/images/dtype-${dtype.slice(1)}.zarr`

      await expect(
        openOmeZarrImageWithOptions(`https://example.test${rootPath}`, {
          fetcher: fetcherForFiles(
            new Map([
              [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
              [
                `${rootPath}/.zattrs`,
                jsonBytes({
                  multiscales: [
                    { version: '0.4', axes: ['y', 'x'], datasets: [{ path: '0' }] },
                  ],
                }),
              ],
              [
                `${rootPath}/0/.zarray`,
                jsonBytes(v2ArrayMetadata([4, 4], [4, 4], dtype)),
              ],
            ]),
          ),
          decodePool: null,
        }),
      ).rejects.toThrow(
        /^OME-Zarr images of data type (int64|uint64|float16|bool) cannot be shown\. Supported data types: uint8, uint16, uint32, int8, int16, int32, float32, float64\.$/,
      )
    }
  })

  it('rejects generic Zarr groups without OME multiscales metadata', async () => {
    await expect(
      openOmeZarrImageWithOptions('https://example.test/generic.zarr', {
        fetcher: fetcherForFiles(
          new Map([
            ['/generic.zarr/.zgroup', jsonBytes({ zarr_format: 2 })],
            ['/generic.zarr/.zattrs', jsonBytes({ unrelated: true })],
          ]),
        ),
      }),
    ).rejects.toThrow('missing multiscales metadata')
  })
})

function legacyV2OmeZarrFiles(
  rootPath: string,
  options: { readonly omero?: unknown; readonly dtype?: string } = {},
): Map<string, Uint8Array> {
  const attrs = {
    ...(options.omero === undefined ? {} : { omero: options.omero }),
    multiscales: [
      {
        axes: [
          { name: 'c', type: 'channel' },
          { name: 'y', type: 'space', unit: 'micrometer' },
          { name: 'x', type: 'space', unit: 'micrometer' },
        ],
        datasets: [
          {
            path: '0',
            coordinateTransformations: [{ type: 'scale', scale: [1, 0.5, 0.5] }],
          },
          {
            path: '1',
            coordinateTransformations: [{ type: 'scale', scale: [1, 1, 1] }],
          },
        ],
      },
    ],
  }

  return new Map([
    [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
    [`${rootPath}/.zattrs`, jsonBytes(attrs)],
    [
      `${rootPath}/0/.zarray`,
      jsonBytes(v2ArrayMetadata([3, 4, 4], [1, 2, 2], options.dtype)),
    ],
    [`${rootPath}/0/.zattrs`, jsonBytes({ _ARRAY_DIMENSIONS: ['c', 'y', 'x'] })],
    [
      `${rootPath}/1/.zarray`,
      jsonBytes(v2ArrayMetadata([3, 2, 2], [1, 2, 2], options.dtype)),
    ],
    [`${rootPath}/1/.zattrs`, jsonBytes({ _ARRAY_DIMENSIONS: ['c', 'y', 'x'] })],
    [`${rootPath}/0/1.0.0`, new Uint8Array([10, 20, 30, 40])],
  ])
}

// A c, z, y, x image of 2 channels by 3 planes of 2 × 2 pixels. Each plane is
// filled with 10c + z + 1.
function zStackOmeZarrFiles(
  rootPath: string,
  options: {
    readonly omero?: unknown
    readonly zAxisUnit?: string
    readonly zScale?: number
    readonly xyUnit?: string
  } = {},
): Map<string, Uint8Array> {
  const xyUnit = options.xyUnit === undefined ? {} : { unit: options.xyUnit }

  const files = new Map([
    [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
    [
      `${rootPath}/.zattrs`,
      jsonBytes({
        ...(options.omero === undefined ? {} : { omero: options.omero }),
        multiscales: [
          {
            axes: [
              { name: 'c', type: 'channel' },
              {
                name: 'z',
                type: 'space',
                ...(options.zAxisUnit === undefined ? {} : { unit: options.zAxisUnit }),
              },
              { name: 'y', type: 'space', ...xyUnit },
              { name: 'x', type: 'space', ...xyUnit },
            ],
            datasets: [
              {
                path: '0',
                coordinateTransformations: [
                  { type: 'scale', scale: [1, options.zScale ?? 1, 1, 1] },
                ],
              },
            ],
          },
        ],
      }),
    ],
    [`${rootPath}/0/.zarray`, jsonBytes(v2ArrayMetadata([2, 3, 2, 2], [1, 1, 2, 2]))],
  ])

  for (const c of [0, 1]) {
    for (const z of [0, 1, 2]) {
      files.set(
        `${rootPath}/0/${c.toString()}.${z.toString()}.0.0`,
        new Uint8Array(4).fill(10 * c + z + 1),
      )
    }
  }

  return files
}

// Axes t, c, z, y, x: `sizeT` time points, 2 channels and 3 z planes of 2 x 2
// pixels, each chunk one plane filled with 50t + 10c + z + 1.
function timeLapseOmeZarrFiles(
  rootPath: string,
  options: {
    readonly omero?: unknown
    readonly sizeT?: number
    readonly tUnit?: string
    readonly tScale?: number
  } = {},
): Map<string, Uint8Array> {
  const sizeT = options.sizeT ?? 4
  const files = new Map([
    [`${rootPath}/.zgroup`, jsonBytes({ zarr_format: 2 })],
    [
      `${rootPath}/.zattrs`,
      jsonBytes({
        ...(options.omero === undefined ? {} : { omero: options.omero }),
        multiscales: [
          {
            axes: [
              {
                name: 't',
                type: 'time',
                ...(options.tUnit === undefined ? {} : { unit: options.tUnit }),
              },
              { name: 'c', type: 'channel' },
              { name: 'z', type: 'space' },
              { name: 'y', type: 'space' },
              { name: 'x', type: 'space' },
            ],
            datasets: [
              {
                path: '0',
                coordinateTransformations: [
                  { type: 'scale', scale: [options.tScale ?? 1, 1, 1, 1, 1] },
                ],
              },
            ],
          },
        ],
      }),
    ],
    [
      `${rootPath}/0/.zarray`,
      jsonBytes(v2ArrayMetadata([sizeT, 2, 3, 2, 2], [1, 1, 1, 2, 2])),
    ],
  ])

  for (let t = 0; t < sizeT; t += 1) {
    for (const c of [0, 1]) {
      for (const z of [0, 1, 2]) {
        files.set(
          `${rootPath}/0/${t.toString()}.${c.toString()}.${z.toString()}.0.0`,
          new Uint8Array(4).fill(50 * t + 10 * c + z + 1),
        )
      }
    }
  }

  return files
}

async function firstPixel(loader: ImagePyramidLoader): Promise<number | undefined> {
  return (await loader.loadTilePixels?.(0, 0, 0))?.pixels[0]
}

function channelFirstPixels(
  channels: readonly { readonly loader: ImagePyramidLoader }[],
): Promise<(number | undefined)[]> {
  return Promise.all(channels.map((channel) => firstPixel(channel.loader)))
}

function v3OmeZarrFiles(rootPath: string): Map<string, Uint8Array> {
  const groupMetadata = {
    zarr_format: 3,
    node_type: 'group',
    attributes: {
      ome: {
        version: '0.5',
        multiscales: [
          {
            axes: [
              { name: 'c', type: 'channel' },
              { name: 'y', type: 'space', unit: 'nanometer' },
              { name: 'x', type: 'space', unit: 'nanometer' },
            ],
            datasets: [
              {
                path: '0',
                coordinateTransformations: [{ type: 'scale', scale: [1, 500, 500] }],
              },
            ],
          },
        ],
        omero: {
          channels: [
            {
              label: 'DAPI',
              color: '5890FF',
              window: { start: 5, end: 200 },
            },
            {
              label: 'Marker',
              color: 'D73F7C',
              window: { start: 1, end: 100 },
            },
          ],
        },
      },
    },
  }

  return new Map([
    [`${rootPath}/zarr.json`, jsonBytes(groupMetadata)],
    [`${rootPath}/0/zarr.json`, jsonBytes(v3ArrayMetadata([2, 10, 20], [1, 5, 5]))],
  ])
}

// An OME-NGFF 0.5 z-stack of 5 × 3 × 4 voxels (z, y, x) per channel, each
// channel * 100 + z * 16 + y * 4 + x, in shards two planes deep that hold
// every channel. The shard of planes 2 and 3 is missing.
function shardedZStackFiles(rootUrl: string, channels: number): Map<string, Uint8Array> {
  const spatialAxes = ['z', 'y', 'x'].map((name) => ({ name, type: 'space' }))
  const axes =
    channels > 1 ? [{ name: 'c', type: 'channel' }, ...spatialAxes] : spatialAxes
  const withChannels = (spatial: readonly number[], channel: number) =>
    channels > 1 ? [channel, ...spatial] : [...spatial]
  const files = shardedArrayFiles({
    arrayUrl: `${rootUrl}/0`,
    shape: withChannels([5, 3, 4], channels),
    shardShape: withChannels([2, 4, 4], channels),
    chunkShape: withChannels([1, 2, 2], 1),
    dimensionNames: axes.map((axis) => axis.name),
    value: (index) => {
      const [channel = 0, z = 0, y = 0, x = 0] = channels > 1 ? index : [0, ...index]
      return channel * 100 + z * 16 + y * 4 + x
    },
    missingShard: (shard) => shard[channels > 1 ? 1 : 0] === 1,
  })

  files.set(
    `${rootUrl}/zarr.json`,
    jsonBytes({
      zarr_format: 3,
      node_type: 'group',
      attributes: {
        ome: {
          version: '0.5',
          multiscales: [
            {
              axes,
              datasets: [
                {
                  path: '0',
                  coordinateTransformations: [
                    { type: 'scale', scale: axes.map(() => 1) },
                  ],
                },
              ],
            },
          ],
        },
      },
    }),
  )
  return files
}

// A channel of shardedZStackFiles, plane after plane.
function shardedZStackVoxels(channel: number, missingPlanes: readonly number[]) {
  const voxels: number[] = []

  for (let z = 0; z < 5; z += 1) {
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        voxels.push(missingPlanes.includes(z) ? 0 : channel * 100 + z * 16 + y * 4 + x)
      }
    }
  }

  return voxels
}

// The requests for shards of level 0, as method, shard key and range.
function shardRequests(rootUrl: string, requests: readonly ByteRangeRequest[]) {
  return requests
    .filter((request) => request.url.startsWith(`${rootUrl}/0/c/`))
    .map((request) =>
      [request.method, request.url.slice(`${rootUrl}/0/`.length), request.range ?? '']
        .join(' ')
        .trim(),
    )
    .sort()
}

// Holds the first read of a shard's index, the range that ends the shard,
// until released, failing it as fetch does if its request is aborted, and
// counts the index reads.
function holdShardIndexRead(
  fetcher: typeof fetch,
  files: ReadonlyMap<string, Uint8Array>,
  shardUrl: string,
) {
  const lastByte = (files.get(shardUrl)?.byteLength ?? 0) - 1
  const indexRange = new RegExp(`^bytes=\\d+-${lastByte.toString()}$`)
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let markRequested = () => {}
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve
  })
  const held = {
    reads: 0,
    requested,
    release: () => {
      release()
    },
    fetcher: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)

      if (
        request.url === shardUrl &&
        request.method === 'GET' &&
        indexRange.test(request.headers.get('Range') ?? '')
      ) {
        held.reads += 1

        if (held.reads === 1) {
          markRequested()
          await new Promise<void>((resolve, reject) => {
            request.signal.addEventListener('abort', () => {
              reject(new DOMException('This operation was aborted', 'AbortError'))
            })
            void released.then(resolve)
          })
        }
      }

      return fetcher(request)
    }) as typeof fetch,
  }

  return held
}

// Lets reads already started reach the requests they wait on.
async function nextTasks(): Promise<void> {
  for (let task = 0; task < 5; task += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function v2ArrayMetadata(
  shape: readonly number[],
  chunks: readonly number[],
  dtype = '|u1',
) {
  return {
    zarr_format: 2,
    shape,
    chunks,
    dtype,
    compressor: null,
    fill_value: 0,
    order: 'C',
    filters: null,
    dimension_separator: '.',
  }
}

function v3ArrayMetadata(shape: readonly number[], chunks: readonly number[]) {
  return {
    zarr_format: 3,
    node_type: 'array',
    shape,
    data_type: 'uint8',
    chunk_grid: {
      name: 'regular',
      configuration: { chunk_shape: chunks },
    },
    chunk_key_encoding: {
      name: 'default',
      configuration: { separator: '/' },
    },
    codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
    fill_value: 0,
    attributes: { dimension_names: ['c', 'y', 'x'] },
  }
}

function jsonBytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value))
}

// `absentKeyStatus` answers the store's check of what a missing key returns
// (createZarrFetchStore), `missingStatus` by default.
function fetcherForFiles(
  files: ReadonlyMap<string, Uint8Array>,
  options: { readonly missingStatus?: number; readonly absentKeyStatus?: number } = {},
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    const bytes = files.get(url.pathname)
    const missingStatus = url.pathname.includes('/explorer-absent-key-check/')
      ? (options.absentKeyStatus ?? options.missingStatus ?? 404)
      : (options.missingStatus ?? 404)

    return bytes === undefined
      ? new Response(null, { status: missingStatus })
      : new Response(copyToArrayBuffer(bytes))
  }) as unknown as typeof fetch
}

function requestedPaths(fetcher: typeof fetch): string[] {
  return vi.mocked(fetcher).mock.calls.map(([input]) => requestUrl(input).pathname)
}

function requestUrl(input: RequestInfo | URL): URL {
  return input instanceof Request ? new URL(input.url) : new URL(String(input))
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)

  new Uint8Array(buffer).set(bytes)
  return buffer
}
