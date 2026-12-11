import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeTiffTilePixels } from '../codecs/tiffTile'
import type { VolumePlaneCache, VolumePlaneKey } from '../data/volumePlaneCache'
import {
  buildLifFile,
  planarGray16Image,
  type TestLifImage,
  type TestLifOptions,
} from '../test/lifFixtures'
import { nd2RangeFetcher as rangeFetcher } from '../test/nd2Fixtures'
import { clearOpenLifFiles, isLifUrl, LIF_TILE_SIZE, openLifImage } from './lifLoader'

const URL = 'https://example.test/leica/Experiment%20001.lif'
const WIDTH = 40
const HEIGHT = 30

// A sample that tells the channel, z plane and pixel apart.
const sample = (c: number, z: number, x: number, y: number) =>
  10_000 * c + 1000 * z + 40 * y + x

// Two 12-bit channels at three z planes, channels planar inside each plane,
// as an SP8 writes a sequential scan.
const STACK = planarGray16Image({
  name: 'Series001',
  width: WIDTH,
  height: HEIGHT,
  channels: 2,
  outer: [[3, 3]],
  value: ({ c, x, y, outer }) => sample(c, outer[0] ?? 0, x, y),
  lutNames: ['Magenta', 'Blue'],
  resolution: 12,
  micrometersPerPixel: 0.2841,
  micrometersPerPlane: 1.5,
})

function expectedTile(
  width: number,
  height: number,
  value: (x: number, y: number) => number,
) {
  const samples = new Array<number>(LIF_TILE_SIZE * LIF_TILE_SIZE).fill(0)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      samples[y * LIF_TILE_SIZE + x] = value(x, y)
    }
  }

  return samples
}

function tileSamples(tile: Uint8Array): number[] {
  return Array.from(new Uint16Array(tile.buffer, tile.byteOffset, tile.byteLength / 2))
}

// A level halved as the loader halves it: each pixel the rounded mean of
// the 2 × 2 block it covers, an odd last column or row standing for both.
function halvedReference(values: ArrayLike<number>, width: number, height: number) {
  const half = { width: Math.ceil(width / 2), height: Math.ceil(height / 2) }
  const halved = new Float64Array(half.width * half.height)

  for (let y = 0; y < half.height; y += 1) {
    const top = 2 * y * width
    const bottom = Math.min(2 * y + 1, height - 1) * width

    for (let x = 0; x < half.width; x += 1) {
      const left = 2 * x
      const right = Math.min(2 * x + 1, width - 1)
      const sum =
        (values[top + left] ?? 0) +
        (values[top + right] ?? 0) +
        (values[bottom + left] ?? 0) +
        (values[bottom + right] ?? 0)

      halved[y * half.width + x] = Math.floor((sum + 2) / 4)
    }
  }

  return { ...half, values: halved }
}

async function open(
  options: TestLifOptions,
  hash = '',
  onFallback = vi.fn(),
  hostOptions: { readonly exposeContentRange?: boolean } = {},
  volumePlaneCache: VolumePlaneCache | null = null,
) {
  const { fetcher, requests } = rangeFetcher(buildLifFile(options), hostOptions)
  const loader = await openLifImage(`${URL}${hash}`, undefined, onFallback, {
    fetcher,
    byteRangeCache: null,
    volumePlaneCache,
  })

  return { loader, requests, onFallback, fetcher }
}

// The volume plane cache in memory.
function memoryVolumePlanes() {
  const planes = new Map<string, ArrayBuffer>()
  const id = (key: VolumePlaneKey) =>
    [key.namespace, key.url, key.version, key.plane, key.factor].join('\n')
  const cache: VolumePlaneCache = {
    read: (key) => Promise.resolve(planes.get(id(key))?.slice(0) ?? null),
    write: (key, bytes) => {
      planes.set(id(key), bytes.slice().buffer)
      return Promise.resolve()
    },
  }

  return { cache, planes }
}

// An 8-bit colour camera image, samples stored blue, green, red.
function colourImage(name: string, width: number, height: number): TestLifImage {
  const data = new Uint8Array(width * height * 3)

  for (let index = 0; index < width * height; index += 1) {
    data.set([index % 7, 100, 200 + (index % 50)], index * 3)
  }

  return {
    name,
    dimensions: [
      { dimId: 1, size: width, bytesInc: 3, length: (width - 1) * 1e-6 },
      { dimId: 2, size: height, bytesInc: width * 3, length: (height - 1) * 1e-6 },
    ],
    channels: [
      { bytesInc: 0, channelTag: 3, lutName: '' },
      { bytesInc: 1, channelTag: 2, lutName: '' },
      { bytesInc: 2, channelTag: 1, lutName: '' },
    ],
    data,
  }
}

beforeEach(() => {
  clearOpenLifFiles()
})

describe('isLifUrl', () => {
  it('recognizes LIF file names, with a query, hash or Zenodo /content', () => {
    expect(isLifUrl('https://example.test/a/Experiment%20001.lif')).toBe(true)
    expect(isLifUrl('https://example.test/a/PROJECT.LIF?token=1')).toBe(true)
    expect(isLifUrl('https://example.test/a/p.lif#image=3&c=1')).toBe(true)
    expect(isLifUrl('https://zenodo.org/api/records/1/files/a.lif/content')).toBe(true)
    expect(isLifUrl('https://example.test/a/p.lif.json')).toBe(false)
    expect(isLifUrl('https://example.test/a/p.lift')).toBe(false)
  })
})

describe('openLifImage', () => {
  it('reads the image, its channels and z planes from the XML', async () => {
    const { loader, requests, onFallback } = await open({ images: [STACK] })

    expect(loader.imageWidth).toBe(WIDTH)
    expect(loader.imageHeight).toBe(HEIGHT)
    expect(loader.numLevels).toBe(1)
    expect(loader.units.micrometersPerPixel).toBeCloseTo(0.2841, 9)
    expect(loader.units.yMicrometersPerPixel).toBeUndefined()
    expect(loader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'Channel 1',
        color: [255, 0, 255],
        contrast: { min: 0, max: 4095 },
        zPlanes: [{ zIndex: 0 }, { zIndex: 1 }, { zIndex: 2 }],
      },
      {
        id: 'Channel:1',
        index: 1,
        name: 'Channel 2',
        color: [0, 0, 255],
        contrast: { min: 0, max: 4095 },
        sourceUrl: `${URL}#c=1`,
        zPlanes: [{ zIndex: 0 }, { zIndex: 1 }, { zIndex: 2 }],
      },
    ])
    expect(loader.zStack).toEqual({
      sizeZ: 3,
      micrometersPerPlane: 1.5,
      defaultZPlane: 1,
    })
    expect(loader.timeSeries).toBeUndefined()
    expect(loader.positions).toBeUndefined()
    expect(loader.imageChoices).toBeUndefined()
    expect(onFallback).not.toHaveBeenCalled()
    // The header and XML in one read with a HEAD for the size alongside,
    // then the image's memory block header.
    expect(requests).toEqual(['HEAD', 'bytes=0-1048575', expect.any(String)])
  })

  it('reads a channel’s tile from its own rows, as an uncompressed 16-bit TIFF tile', async () => {
    const { loader, requests } = await open({ images: [STACK] }, '#c=1')
    const opened = requests.length
    const decoded = await decodeTiffTilePixels(
      await loader.fetchTileBytes(0, 0, 0),
      loader.tileDecodeOptions(),
    )

    expect(decoded.width).toBe(LIF_TILE_SIZE)
    expect(Array.from(decoded.pixels as Uint16Array)).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(1, 1, x, y)),
    )
    expect(requests.length - opened).toBe(1)

    await loader.fetchTileBytes(0, 0, 0)
    expect(requests.length - opened).toBe(1)
  })

  it('opens other z planes and channels from the loader', async () => {
    const { loader, fetcher } = await open({ images: [STACK] })
    const top = loader.atPlane({ z: 2 })

    expect(top.url).toBe(`${URL}#z=2`)
    expect(top.zStack?.defaultZPlane).toBe(2)
    expect(loader.atPlane({ z: 2 })).toBe(top)
    expect(top.atPlane({ z: 1 })).toBe(loader)
    expect(tileSamples(await top.fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(0, 2, x, y)),
    )

    const second = await openLifImage(
      loader.channels[1]?.sourceUrl ?? '',
      undefined,
      undefined,
      { fetcher, byteRangeCache: null },
    )
    expect(tileSamples(await second.atPlane({ z: 0 }).fetchTileBytes(0, 0, 0))).toEqual(
      expectedTile(WIDTH, HEIGHT, (x, y) => sample(1, 0, x, y)),
    )
  })

  it('cuts every tile across a band from one read', async () => {
    const width = 1200
    const { loader, requests } = await open({
      images: [
        planarGray16Image({
          name: 'Wide',
          width,
          height: 20,
          channels: 1,
          value: ({ x, y }) => (x + y) % 65_536,
        }),
      ],
    })
    const opened = requests.length
    const tiles = await Promise.all(
      [0, 1, 2].map((col) => loader.fetchTileBytes(0, col, 0)),
    )

    expect(requests.length - opened).toBe(1)
    expect(tileSamples(tiles[2] ?? new Uint8Array())).toEqual(
      expectedTile(
        width - 2 * LIF_TILE_SIZE,
        20,
        (x, y) => (x + 2 * LIF_TILE_SIZE + y) % 65_536,
      ),
    )
  })

  it('shows a colour camera’s samples as one RGB channel, red first', async () => {
    const { loader } = await open({ images: [colourImage('Snapshot', 10, 4)] })

    expect(loader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'RGB',
        color: [255, 255, 255],
        contrast: { min: 0, max: 255 },
        samplesPerPixel: 3,
        alphaFromIntensity: false,
      },
    ])
    expect(loader.tileDecodeOptions()).toMatchObject({
      samplesPerPixel: 3,
      bitsPerSample: [8, 8, 8],
      photometric: 2,
    })

    const tile = await loader.fetchTileBytes(0, 0, 0)

    // Pixel 13 (x 3, y 1): stored 6, 100, 213 as blue, green, red.
    const at = (LIF_TILE_SIZE + 3) * 3
    expect(Array.from(tile.subarray(at, at + 3))).toEqual([213, 100, 6])
  })

  it('reads channels interleaved in each pixel from shared bands', async () => {
    const width = 6
    const height = 5
    const data = new Uint8Array(width * height * 4)
    const view = new DataView(data.buffer)

    for (let index = 0; index < width * height; index += 1) {
      view.setUint16(index * 4, index, true)
      view.setUint16(index * 4 + 2, 1000 + index, true)
    }

    const image: TestLifImage = {
      name: 'Interleaved',
      dimensions: [
        { dimId: 1, size: width, bytesInc: 4 },
        { dimId: 2, size: height, bytesInc: width * 4 },
      ],
      channels: [
        { bytesInc: 0, resolution: 16 },
        { bytesInc: 2, resolution: 16 },
      ],
      data,
    }
    const { loader, requests, fetcher } = await open({ images: [image] })
    const opened = requests.length
    const first = tileSamples(await loader.fetchTileBytes(0, 0, 0))
    const second = await openLifImage(`${URL}#c=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const secondTile = tileSamples(await second.fetchTileBytes(0, 0, 0))

    expect(first.slice(0, width)).toEqual([0, 1, 2, 3, 4, 5])
    expect(secondTile.slice(LIF_TILE_SIZE, LIF_TILE_SIZE + width)).toEqual([
      1006, 1007, 1008, 1009, 1010, 1011,
    ])
    // One band for both channels.
    expect(requests.length - opened).toBe(1)
  })

  it('reads time points with their step, and tiles as positions', async () => {
    const image = planarGray16Image({
      name: 'TileScan 1',
      width: 8,
      height: 6,
      channels: 1,
      outer: [
        [4, 2],
        [10, 3],
      ],
      value: ({ outer, x }) => 100 * (outer[0] ?? 0) + 10 * (outer[1] ?? 0) + x,
    })
    const { loader, onFallback } = await open({
      images: [
        {
          ...image,
          dimensions: image.dimensions.map((dimension) =>
            dimension.dimId === 4 ? { ...dimension, length: 90, unit: 's' } : dimension,
          ),
        },
      ],
    })

    expect(loader.timeSeries).toEqual({
      sizeT: 2,
      defaultTimePoint: 0,
      timeStep: { value: 90, unit: 's' },
    })
    expect(loader.positions).toEqual({
      sizeP: 3,
      defaultPosition: 0,
      noun: { singular: 'tile', plural: 'tiles' },
    })
    expect(
      tileSamples(await loader.atPlane({ t: 1, p: 2 }).fetchTileBytes(0, 0, 0)).slice(
        0,
        3,
      ),
    ).toEqual([120, 121, 122])
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(
          /tile scan of 3 tiles, shown one at a time .* does not place every tile/,
        ),
      }),
    )
  })

  it('stitches a tile scan at its stage positions, later tiles over earlier (plan 40, M2)', async () => {
    // Three 8 × 6 tiles at 1 µm a pixel: the second 6 µm before the first
    // along the stage's x, the third 4 µm along its y from the second. With
    // FlipX the stage's x runs right to left, so the first is at the left.
    const image = planarGray16Image({
      name: 'TileScan 1',
      width: 8,
      height: 6,
      channels: 1,
      micrometersPerPixel: 1,
      outer: [[10, 3]],
      value: ({ outer, x, y }) => 1000 * ((outer[0] ?? 0) + 1) + 10 * y + x,
    })
    const tiles = [
      { fieldX: 0, fieldY: 0, posX: 0.001012, posY: 0.002 },
      { fieldX: 1, fieldY: 0, posX: 0.001006, posY: 0.002 },
      { fieldX: 1, fieldY: 1, posX: 0.001006, posY: 0.002004 },
    ]
    const { loader, onFallback } = await open({
      images: [{ ...image, tileScan: { flipX: true, tiles } }],
    })

    expect(loader.stitched).toBe(true)
    expect(loader.positions).toBeUndefined()
    expect([loader.imageWidth, loader.imageHeight]).toEqual([14, 10])
    const samples = tileSamples(await loader.fetchTileBytes(0, 0, 0))
    const at = (x: number, y: number) => samples[y * LIF_TILE_SIZE + x]
    // The first tile at the left, the second from x 6 over it, the third at
    // (6, 4) over the second; nothing past the tiles.
    expect([at(0, 0), at(5, 0), at(6, 0), at(13, 0)]).toEqual([1000, 1005, 2000, 2007])
    expect([at(6, 4), at(13, 9), at(0, 4), at(0, 9)]).toEqual([3000, 3057, 1040, 0])
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/tile scan of 3 tiles, stitched/),
      }),
    )

    // `#p=` still opens one tile.
    const { loader: one, onFallback: oneFallback } = await open(
      { images: [{ ...image, tileScan: { flipX: true, tiles } }] },
      '#p=2',
    )
    expect(one.stitched).toBe(false)
    expect(oneFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/opened at the one #p= names/),
      }),
    )
    expect(one.positions?.sizeP).toBe(3)
    expect(tileSamples(await one.fetchTileBytes(0, 0, 0))[0]).toBe(3000)
  })

  it('makes reduced levels from the rows, each halving the level above, down to one tile (plan 40)', async () => {
    // 4,200 16-bit pixels a row: the first reduced level's row of tiles is
    // cut from the image's rows in two reads of 998 and 26 rows.
    const width = 4200
    const height = 1030
    const value = (x: number, y: number) => (7 * x + 13 * y) % 4096
    const { loader, requests } = await open({
      images: [
        planarGray16Image({
          name: 'Slide',
          width,
          height,
          channels: 1,
          micrometersPerPixel: 0.5,
          value: ({ x, y }) => value(x, y),
        }),
      ],
    })
    const image = new Float64Array(width * height)

    for (let index = 0; index < image.length; index += 1) {
      image[index] = value(index % width, Math.floor(index / width))
    }

    let above = { width, height, values: image }
    const levels = [above]

    while (levels.length < 5) {
      above = halvedReference(above.values, above.width, above.height)
      levels.push(above)
    }

    expect(loader.numLevels).toBe(5)
    expect(levels.map((level) => [level.width, level.height])).toEqual([
      [4200, 1030],
      [2100, 515],
      [1050, 258],
      [525, 129],
      [263, 65],
    ])
    expect([loader.bestLevel(4), loader.bestLevel(1), loader.bestLevel(0.1)]).toEqual([
      0, 1, 4,
    ])
    expect(loader.tilesForLevel(1)).toHaveLength(10)
    expect(loader.tileSourceSize(1, 4, 1)).toEqual({ width: 52, height: 3 })
    expect(loader.tileBounds(2, 1, 0)).toEqual({
      minX: 1024,
      maxX: 2048,
      minY: 0,
      maxY: 515,
    })

    // The smallest level reads the plane's two bands once; every level above
    // it is then made from rows already made.
    const opened = requests.length
    // The pixels of a level's tile that differ from the reference, as
    // [x, y, read, expected], the first few.
    const tileMismatches = async (level: number, col: number, row: number) => {
      const reference = levels[level] ?? above
      const size = loader.tileSourceSize(level, col, row)
      const tile = await loader.fetchTileBytes(level, col, row)
      const samples = new Uint16Array(tile.buffer, tile.byteOffset, tile.byteLength / 2)
      const mismatches: number[][] = []

      for (let y = 0; y < LIF_TILE_SIZE; y += 1) {
        for (let x = 0; x < LIF_TILE_SIZE; x += 1) {
          const read = samples[y * LIF_TILE_SIZE + x] ?? -1
          const expected =
            x < size.width && y < size.height
              ? (reference.values[
                  (row * LIF_TILE_SIZE + y) * reference.width + col * LIF_TILE_SIZE + x
                ] ?? -1)
              : 0

          if (read !== expected && mismatches.length < 5) {
            mismatches.push([x, y, read, expected])
          }
        }
      }

      return mismatches
    }

    expect(await tileMismatches(4, 0, 0)).toEqual([])
    expect(requests.length - opened).toBe(2)
    expect(await tileMismatches(1, 1, 0)).toEqual([])
    expect(await tileMismatches(1, 4, 1)).toEqual([])
    expect(await tileMismatches(2, 2, 0)).toEqual([])
    expect(await tileMismatches(3, 1, 0)).toEqual([])
    expect(requests.length - opened).toBe(2)
  })

  it('turns a colour image’s reduced levels red first, and makes a stitched tile scan’s from its stitched rows', async () => {
    const { loader: colour } = await open({ images: [colourImage('Snapshot', 600, 3)] })

    expect(colour.numLevels).toBe(2)
    // Pixels 0, 1, 600 and 601, stored blue, green, red: (0, 100, 200),
    // (1, 100, 201), (5, 100, 200) and (6, 100, 201).
    expect(Array.from((await colour.fetchTileBytes(1, 0, 0)).subarray(0, 3))).toEqual([
      201, 100, 3,
    ])

    // Three 300 × 4 tiles 290 µm apart along x: 880 × 4 stitched.
    clearOpenLifFiles()
    const image = planarGray16Image({
      name: 'TileScan 1',
      width: 300,
      height: 4,
      channels: 1,
      micrometersPerPixel: 1,
      outer: [[10, 3]],
      value: ({ outer, x, y }) => 1000 * ((outer[0] ?? 0) + 1) + 10 * y + x,
    })
    const tiles = [0, 1, 2].map((index) => ({
      fieldX: index,
      fieldY: 0,
      posX: 0.001 + index * 0.00029,
      posY: 0.002,
    }))
    const { loader: stitched } = await open({
      images: [{ ...image, tileScan: { tiles } }],
    })

    expect([stitched.imageWidth, stitched.imageHeight, stitched.numLevels]).toEqual([
      880, 4, 2,
    ])
    const first = tileSamples(await stitched.fetchTileBytes(0, 0, 0))
    const second = tileSamples(await stitched.fetchTileBytes(0, 1, 0))
    const full = Array.from({ length: 880 * 4 }, (_v, index) => {
      const x = index % 880
      const y = Math.floor(index / 880)
      return x < LIF_TILE_SIZE
        ? (first[y * LIF_TILE_SIZE + x] ?? -1)
        : (second[y * LIF_TILE_SIZE + x - LIF_TILE_SIZE] ?? -1)
    })
    const half = halvedReference(full, 880, 4)

    expect(tileSamples(await stitched.fetchTileBytes(1, 0, 0))).toEqual(
      expectedTile(
        half.width,
        half.height,
        (x, y) => half.values[y * half.width + x] ?? -1,
      ),
    )
  })

  it('lists the file’s images, and opens another from #image=', async () => {
    const images = [STACK, { ...colourImage('Snapshot', 10, 4), folders: ['Snapshots'] }]
    const { loader } = await open({ images })

    expect(loader.imageChoices).toEqual({
      label: 'Image',
      title: expect.stringMatching(/images this LIF file holds/),
      selected: 0,
      choices: [
        { label: 'Series001', url: URL, title: 'Series001: 40 × 30, 3 z planes' },
        {
          label: 'Snapshots/Snapshot',
          url: `${URL}#image=1`,
          title: 'Snapshots/Snapshot: 10 × 4',
        },
      ],
    })

    const { loader: snapshot } = await open({ images }, '#image=1')

    expect(snapshot.channels[0]?.name).toBe('RGB')
    expect(snapshot.imageChoices?.selected).toBe(1)
    expect(snapshot.url).toBe(`${URL}#image=1`)
    expect(snapshot.atPlane({}).url).toBe(`${URL}#image=1`)
  })

  it('opens the first image it can show, and names the others it leaves out', async () => {
    const flim: TestLifImage = {
      name: 'Fast Flim',
      dimensions: [
        { dimId: 1, size: 4, bytesInc: 4 },
        { dimId: 2, size: 4, bytesInc: 16 },
      ],
      channels: [{ bytesInc: 0, dataType: 1, resolution: 32 }],
      data: new Uint8Array(64),
    }
    const { loader, onFallback } = await open({ images: [flim, STACK] })

    expect(loader.imageWidth).toBe(WIDTH)
    expect(loader.imageChoices).toBeUndefined()
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(
          /cannot show 1 of the file’s 2 images.*“Fast Flim” \(.*floating-point/,
        ),
      }),
    )
    await expect(open({ images: [flim, STACK] }, '#image=0')).rejects.toThrow(
      /cannot show “Fast Flim” of this LIF file: its channel 1 holds floating-point samples.*1 other image/,
    )
    clearOpenLifFiles()
    await expect(open({ images: [flim] })).rejects.toThrow(/None of the file’s images/)
  })

  it('finds blocks stored out of the tree’s order by walking their headers', async () => {
    const images = [
      STACK,
      planarGray16Image({
        name: 'Series002',
        width: 5,
        height: 5,
        channels: 1,
        value: ({ x }) => 7 + x,
      }),
    ]
    const { loader, requests } = await open({ images, reverseBlocks: true }, '#image=1')

    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0)).slice(0, 3)).toEqual([
      7, 8, 9,
    ])
    // The predicted header, then a read at each block in turn.
    expect(requests.length).toBeGreaterThan(4)
  })

  it('reads the XML in a second read when it is longer than the first', async () => {
    const images = Array.from({ length: 1200 }, (_value, index) =>
      planarGray16Image({
        name: `Series${String(index).padStart(4, '0')}`,
        width: 2,
        height: 2,
        channels: 1,
        value: () => index,
      }),
    )
    const { loader, requests } = await open({ images, trailingZeros: 64 }, '#image=1100')

    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0))[0]).toBe(1100)
    expect(requests.slice(0, 3)).toEqual([
      'HEAD',
      'bytes=0-1048575',
      expect.stringMatching(/^bytes=1048576-/),
    ])
  })

  it('refuses images whose pixels the file does not reach', async () => {
    const file = buildLifFile({ images: [STACK] })
    const { fetcher } = rangeFetcher(file.slice(0, file.byteLength - 100))

    await expect(
      openLifImage(URL, undefined, undefined, { fetcher, byteRangeCache: null }),
    ).rejects.toThrow(/file ends before its pixels; it may be cut short/)
  })

  it('takes the size from a HEAD when the host hides Content-Range', async () => {
    const { loader, requests } = await open({ images: [STACK] }, '', vi.fn(), {
      exposeContentRange: false,
    })

    expect(loader.imageWidth).toBe(WIDTH)
    expect(requests).toContain('HEAD')
  })

  it('notices a missing pixel size and dimensions it reads the first of', async () => {
    const image = planarGray16Image({
      name: 'Lambda',
      width: 4,
      height: 4,
      channels: 1,
      outer: [[5, 8]],
      value: () => 1,
    })
    const { onFallback } = await open({ images: [image] })

    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/1 µm per pixel/) }),
    )
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/8 emission wavelengths \(a lambda scan\)/),
      }),
    )
  })

  it('lists volume levels for a grey z-stack, halved down to 64 pixels', async () => {
    const image = planarGray16Image({
      name: 'Big',
      width: 300,
      height: 200,
      channels: 1,
      outer: [[3, 9]],
      value: () => 0,
      micrometersPerPixel: 0.5,
      micrometersPerPlane: 2,
    })
    const { loader } = await open({ images: [image] })

    expect(
      loader.volumeLevels().map((level) => [level.width, level.height, level.depth]),
    ).toEqual([
      [300, 200, 9],
      [150, 100, 9],
      [75, 50, 9],
      [38, 25, 9],
    ])
    expect(loader.volumeLevels(4)[0]).toMatchObject({
      depth: 3,
      planeStride: 4,
      voxelSize: { x: 0.5, y: 0.5, z: 8 },
    })

    clearOpenLifFiles()
    const { loader: colour } = await open({ images: [colourImage('Snapshot', 10, 4)] })
    expect(colour.volumeLevels()).toEqual([])
  })

  it('reads a volume plane by plane, averaging squares, and keeps the planes', async () => {
    const { cache, planes } = memoryVolumePlanes()
    const value = (z: number, x: number, y: number) => 1000 * z + 3 * x + 7 * y
    const image = planarGray16Image({
      name: 'Stack',
      width: 131,
      height: 70,
      channels: 2,
      outer: [[3, 3]],
      value: ({ c, x, y, outer }) => 10_000 * c + value(outer[0] ?? 0, x, y),
    })
    const { loader, requests } = await open({ images: [image] }, '', vi.fn(), {}, cache)
    const full = await loader.loadVolume(0)

    expect(full.depth).toBe(3)
    expect(Array.from(full.data.subarray(0, 3))).toEqual([0, 3, 6])

    const halved = await loader.loadVolume(1)
    const planeSize = 66 * 35
    // The square at (0, 0) of plane 2, and the last column's, one pixel wide.
    expect(halved.data[2 * planeSize]).toBe(Math.round(2000 + (0 + 3 + 7 + 10) / 4))
    expect(halved.data[2 * planeSize + 65]).toBe(Math.round(2000 + 3 * 130 + 7 / 2))
    expect(planes.size).toBe(6)

    const before = requests.length
    await loader.loadVolume(1)
    expect(requests.length).toBe(before)
  })

  it('reads small planes through file windows shared by every channel', async () => {
    const image = planarGray16Image({
      name: 'Small',
      width: 64,
      height: 48,
      channels: 3,
      outer: [[3, 20]],
      value: ({ c, x, outer }) => 1000 * c + 10 * (outer[0] ?? 0) + (x % 10),
    })
    const { loader, requests, fetcher } = await open({ images: [image] })
    const opened = requests.length
    const first = await loader.loadVolume(0)

    // The whole stack (360 KB) is in one window.
    expect(requests.length - opened).toBe(1)
    expect(Array.from(first.data.subarray(64 * 48 * 7, 64 * 48 * 7 + 3))).toEqual([
      70, 71, 72,
    ])

    const third = await openLifImage(`${URL}#c=2`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
      volumePlaneCache: null,
    })
    const volume = await third.loadVolume(0)

    expect(requests.length - opened).toBe(1)
    expect(volume.data[64 * 48 * 19 + 5]).toBe(2000 + 190 + 5)
  })

  it('reads a volume of channels interleaved in each pixel', async () => {
    const width = 4
    const height = 4
    const depth = 2
    const data = new Uint8Array(width * height * 2 * depth)

    for (let z = 0; z < depth; z += 1) {
      for (let index = 0; index < width * height; index += 1) {
        data[z * width * height * 2 + index * 2] = z * 50 + index
        data[z * width * height * 2 + index * 2 + 1] = 200
      }
    }

    const { loader } = await open({
      images: [
        {
          name: 'Two',
          dimensions: [
            { dimId: 1, size: width, bytesInc: 2 },
            { dimId: 2, size: height, bytesInc: width * 2 },
            { dimId: 3, size: depth, bytesInc: width * height * 2 },
          ],
          channels: [{ bytesInc: 0 }, { bytesInc: 1 }],
          data,
        },
      ],
    })
    const volume = await loader.loadVolume(0)

    expect(Array.from(volume.data.subarray(16, 20))).toEqual([50, 51, 52, 53])
  })
})
