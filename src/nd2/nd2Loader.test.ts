import { deflateSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeTiffTilePixels } from '../codecs/tiffTile'
import type { ImagePyramidLoader } from '../data/imagePyramid'
import { clearOpenNd2Files, isNd2Url, ND2_TILE_SIZE, openNd2Image } from './nd2Loader'
import {
  buildNd2File,
  defaultNd2Sample,
  nd2RangeFetcher,
  type TestNd2Options,
} from '../test/nd2Fixtures'

const URL = 'https://example.test/runs/ecoli.nd2'
// Three channels at 21 time points 5 minutes apart and 4 stage positions, as
// the BioImage Archive's S-BIAD3015 time-lapses are laid out.
const TIME_LAPSE: TestNd2Options = {
  width: 40,
  height: 30,
  components: 3,
  significantBits: 14,
  loops: [
    { kind: 'time', count: 3, periodMs: 300_000 },
    { kind: 'position', count: 4 },
  ],
  channels: [
    { name: 'PhC', color: 0xffffff },
    { name: 'm-Cherry', color: 0x0000ff },
    { name: 'YFP', color: 0x00ff8d },
  ],
  micrometersPerPixel: 0.0645,
}

beforeEach(() => {
  clearOpenNd2Files()
})

describe('isNd2Url', () => {
  it('recognizes ND2 file names, with a query or hash', () => {
    expect(isNd2Url('https://example.test/a/run.nd2')).toBe(true)
    expect(isNd2Url('https://example.test/a/RUN.ND2?token=1')).toBe(true)
    expect(isNd2Url('https://example.test/a/run.nd2#c=1&t=2')).toBe(true)
    expect(isNd2Url('https://example.test/a/run.nd2.json')).toBe(false)
  })

  it("recognizes Zenodo's file URLs, which end in /content", () => {
    expect(
      isNd2Url('https://zenodo.org/api/records/5775647/files/wt-60x.nd2/content'),
    ).toBe(true)
    expect(isNd2Url('https://zenodo.org/api/records/1/files/a.nd2/content#p=2')).toBe(
      true,
    )
    expect(isNd2Url('https://zenodo.org/api/records/1/files/a.tif/content')).toBe(false)
    expect(isNd2Url('https://example.test/a.nd2/contents')).toBe(false)
  })
})

describe('openNd2Image', () => {
  it('reads the image, its channels and time points from the metadata alone', async () => {
    const { fetcher, requests } = nd2RangeFetcher(buildNd2File(TIME_LAPSE))
    const onFallback = vi.fn()
    const loader = await openNd2Image(URL, undefined, onFallback, {
      fetcher,
      byteRangeCache: null,
    })

    expect(loader.imageWidth).toBe(40)
    expect(loader.imageHeight).toBe(30)
    expect(loader.numLevels).toBe(1)
    expect(loader.units.micrometersPerPixel).toBe(0.0645)
    expect(loader.channels).toEqual([
      {
        id: 'Channel:0',
        index: 0,
        name: 'PhC',
        color: [255, 255, 255],
        contrast: { min: 0, max: 16_383 },
      },
      {
        id: 'Channel:1',
        index: 1,
        name: 'm-Cherry',
        color: [255, 0, 0],
        contrast: { min: 0, max: 16_383 },
        sourceUrl: `${URL}#c=1`,
      },
      {
        id: 'Channel:2',
        index: 2,
        name: 'YFP',
        color: [141, 255, 0],
        contrast: { min: 0, max: 16_383 },
        sourceUrl: `${URL}#c=2`,
      },
    ])
    expect(loader.timeSeries).toEqual({
      sizeT: 3,
      defaultTimePoint: 0,
      timeStep: { value: 5, unit: 'min' },
    })
    expect(loader.zStack).toBeUndefined()
    expect(loader.positions).toEqual({
      sizeP: 4,
      defaultPosition: 0,
      names: ['Point 0', 'Point 1', 'Point 2', 'Point 3'],
    })
    expect(onFallback).not.toHaveBeenCalled()
    // The start and the end, which holds the whole small file, with a HEAD
    // for the size alongside the first read.
    expect(requests).toHaveLength(3)
    expect(requests).toContain('HEAD')
  })

  it('cuts each channel out of the frame, sharing the band read between channels', async () => {
    const { fetcher, requests } = nd2RangeFetcher(buildNd2File(TIME_LAPSE))
    const options = { fetcher, byteRangeCache: null }
    const phase = await openNd2Image(URL, undefined, undefined, options)
    const mCherry = await openNd2Image(`${URL}#c=1`, undefined, undefined, options)
    const opened = requests.length

    const [phaseTile, mCherryTile] = await Promise.all([
      phase.fetchTileBytes(0, 0, 0),
      mCherry.fetchTileBytes(0, 0, 0),
    ])

    expect(requests.length - opened).toBe(1)
    expect(tileSamples(phaseTile, 16)).toEqual(expectedTile(40, 30, 0, 0))
    expect(tileSamples(mCherryTile, 16)).toEqual(expectedTile(40, 30, 0, 1))
  })

  it('decodes its tiles as uncompressed 16-bit TIFF tiles', async () => {
    const { fetcher } = nd2RangeFetcher(buildNd2File(TIME_LAPSE))
    const loader = await openNd2Image(`${URL}#c=2`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const decoded = await decodeTiffTilePixels(
      await loader.fetchTileBytes(0, 0, 0),
      loader.tileDecodeOptions(),
    )

    expect(decoded.width).toBe(ND2_TILE_SIZE)
    expect(Array.from(decoded.pixels as Uint16Array)).toEqual(expectedTile(40, 30, 0, 2))
  })

  it('reads other time points and stage positions', async () => {
    const { fetcher } = nd2RangeFetcher(buildNd2File(TIME_LAPSE))
    const options = { fetcher, byteRangeCache: null }
    const atPosition = await openNd2Image(`${URL}#p=2`, undefined, undefined, options)
    const later = atPosition.atPlane({ t: 2 })

    expect(later.url).toBe(`${URL}#p=2&t=2`)
    expect(later.timeSeries?.defaultTimePoint).toBe(2)
    expect(atPosition.atPlane({ t: 2 })).toBe(later)
    expect(later.atPlane({ t: 0 })).toBe(atPosition)
    // Frames are stored time point by time point, positions within each.
    expect(tileSamples(await atPosition.fetchTileBytes(0, 0, 0), 16)).toEqual(
      expectedTile(40, 30, 2, 0),
    )
    expect(tileSamples(await later.fetchTileBytes(0, 0, 0), 16)).toEqual(
      expectedTile(40, 30, 2 * 4 + 2, 0),
    )

    const elsewhere = later.atPlane({ p: 3 })

    expect(elsewhere.url).toBe(`${URL}#p=3&t=2`)
    expect(elsewhere.positions?.defaultPosition).toBe(3)
    expect(atPosition.atPlane({ p: 3, t: 2 })).toBe(elsewhere)
    expect(tileSamples(await elsewhere.fetchTileBytes(0, 0, 0), 16)).toEqual(
      expectedTile(40, 30, 2 * 4 + 3, 0),
    )
  })

  it('opens version 2 files, whose metadata is XML', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        ...TIME_LAPSE,
        loops: [
          { kind: 'time', count: 3, periodMs: 300_000 },
          { kind: 'position', count: 3, valid: [true, false, true] },
        ],
        xmlMetadata: true,
        version: 'Ver2.1',
      }),
    )
    const loader = await openNd2Image(`${URL}#c=1&p=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect(loader.channels.map((channel) => channel.name)).toEqual([
      'PhC',
      'm-Cherry',
      'YFP',
    ])
    expect(loader.units.micrometersPerPixel).toBe(0.0645)
    expect(loader.timeSeries?.sizeT).toBe(3)
    expect(loader.positions).toEqual({
      sizeP: 2,
      defaultPosition: 1,
      names: ['Point 0', 'Point 2'],
    })
    expect(
      tileSamples(await loader.atPlane({ t: 1 }).fetchTileBytes(0, 0, 0), 16),
    ).toEqual(expectedTile(40, 30, 1 * 2 + 1, 1))
  })

  it('inflates a compressed frame once for every tile and channel', async () => {
    const width = ND2_TILE_SIZE + 20
    const { fetcher, requests } = nd2RangeFetcher(
      buildNd2File({
        width,
        height: 3,
        components: 2,
        rowPadding: 4,
        compression: 0,
        loops: [{ kind: 'time', count: 2, periodMs: 1000 }],
        channels: [
          { name: 'A', color: 0xffffff },
          { name: 'B', color: 0xffffff },
        ],
      }),
    )
    const options = { fetcher, byteRangeCache: null }
    const first = await openNd2Image(URL, undefined, undefined, options)
    const second = await openNd2Image(`${URL}#c=1`, undefined, undefined, options)
    const opened = requests.length
    const later = second.atPlane({ t: 1 })
    const [left, right, laterRight] = await Promise.all([
      first.fetchTileBytes(0, 0, 0),
      second.fetchTileBytes(0, 1, 0),
      later.fetchTileBytes(0, 1, 0),
    ])

    // One read for each frame, the whole chunk.
    expect(requests.length - opened).toBe(2)
    expect(tileSamples(left, 16).slice(0, 3)).toEqual([
      defaultNd2Sample(0, 0, 0, 0),
      defaultNd2Sample(0, 1, 0, 0),
      defaultNd2Sample(0, 2, 0, 0),
    ])
    expect(tileSamples(right, 16)[ND2_TILE_SIZE * 2 + 19]).toBe(
      defaultNd2Sample(0, width - 1, 2, 1),
    )
    expect(tileSamples(laterRight, 16)[0]).toBe(defaultNd2Sample(1, ND2_TILE_SIZE, 0, 1))
  })

  it('refuses a compressed frame that inflates past the size the image attributes give', async () => {
    const file = buildNd2File({
      width: 40,
      height: 30,
      components: 1,
      compression: 0,
      loops: [{ kind: 'time', count: 2, periodMs: 1000 }],
      channels: [{ name: 'A', color: 0xffffff }],
    })
    const { fetcher: honest } = nd2RangeFetcher(file)
    const frameBytes = 40 * 30 * 2
    // Frame reads return the whole chunk; its zlib stream is replaced by one
    // that inflates to ten times the frame, which is far smaller to send.
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await honest(input, init)
      const bytes = new Uint8Array(await response.clone().arrayBuffer())
      const view = new DataView(bytes.buffer)

      if (
        init?.method === 'HEAD' ||
        bytes.byteLength < 200 ||
        view.getUint32(0, true) !== 0x0abeceda ||
        !new TextDecoder().decode(bytes.subarray(16, 40)).startsWith('ImageDataSeq|')
      ) {
        return response
      }

      const dataStart = 16 + view.getUint32(4, true)
      const bomb = new Uint8Array(deflateSync(new Uint8Array(frameBytes * 10)))
      const patched = new Uint8Array(bytes.byteLength)

      patched.set(bytes.subarray(0, dataStart + 8))
      patched.set(bomb, dataStart + 8)
      new DataView(patched.buffer).setBigUint64(8, BigInt(8 + bomb.byteLength), true)
      return new Response(patched, { status: 206, headers: response.headers })
    }) as typeof fetch
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    await expect(loader.fetchTileBytes(0, 0, 0)).rejects.toThrow(
      `The ND2 frame 0 inflates to more than the ${frameBytes} bytes the image attributes give (30 rows of 80).`,
    )
  })

  it('reads frames whose chunk names are not padded', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width: 5,
        height: 4,
        components: 1,
        loops: [{ kind: 'time', count: 12, periodMs: 1000 }],
        channels: [{ name: 'Mono', color: 0xffffff }],
        frameNameLength: 0,
      }),
    )
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    for (const t of [0, 9, 10, 11]) {
      expect(
        tileSamples(await loader.atPlane({ t }).fetchTileBytes(0, 0, 0), 16),
      ).toEqual(expectedTile(5, 4, t, 0))
    }
  })

  it('opens files at Zenodo /content URLs', async () => {
    const zenodo = 'https://zenodo.org/api/records/1/files/run.nd2/content'
    const { fetcher } = nd2RangeFetcher(buildNd2File(TIME_LAPSE))
    const loader = await openNd2Image(`${zenodo}#p=3`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect(loader.channels[1]?.sourceUrl).toBe(`${zenodo}#p=3&c=1`)
    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0), 16)).toEqual(
      expectedTile(40, 30, 3, 0),
    )
  })

  it('reads z-stacks, opening on the middle plane', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width: 8,
        height: 8,
        components: 1,
        loops: [{ kind: 'z', count: 5, stepMicrometers: 0.3 }],
        channels: [{ name: 'DAPI', color: 0xff0000 }],
        micrometersPerPixel: 0.1,
      }),
    )
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect(loader.zStack).toEqual({
      sizeZ: 5,
      micrometersPerPlane: 0.3,
      defaultZPlane: 2,
    })
    expect(loader.channels[0]?.zPlanes).toHaveLength(5)
    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0), 16)).toEqual(
      expectedTile(8, 8, 2, 0),
    )
    expect(
      tileSamples(await loader.atPlane({ z: 4 }).fetchTileBytes(0, 0, 0), 16),
    ).toEqual(expectedTile(8, 8, 4, 0))
  })

  it('makes reduced levels from the rows, down to one tile (plan 31, M3)', async () => {
    // 1,100 × 700 of two 16-bit channels: levels of 550 × 350 and 275 × 175.
    const { fetcher, requests } = nd2RangeFetcher(
      buildNd2File({
        width: 1100,
        height: 700,
        components: 2,
        channels: [
          { name: 'A', color: 0xffffff },
          { name: 'B', color: 0xffffff },
        ],
        micrometersPerPixel: 0.5,
      }),
    )
    const loader = await openNd2Image(`${URL}#c=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    // A level's pixel averages the 2 × 2 pixels above it: channel B's
    // samples, 100 + 7y + x, average to 104 + 14y + 2x, then 112 + 28y + 4x.
    const levelOne = (x: number, y: number) => 104 + 14 * y + 2 * x
    const levelTwo = (x: number, y: number) => 112 + 28 * y + 4 * x

    expect(loader.numLevels).toBe(3)
    expect([0.5, 1, 4].map((deckScale) => loader.bestLevel(deckScale))).toEqual([2, 1, 0])
    expect(loader.tileSourceSize(1, 1, 0)).toEqual({ width: 38, height: 350 })
    expect(loader.tileBounds(1, 1, 0)).toEqual({
      minX: 512,
      maxX: 550,
      minY: 0,
      maxY: 350,
    })
    expect(loader.tilesForLevel(2)).toEqual([{ col: 0, row: 0 }])

    const right = tileSamples(await loader.fetchTileBytes(1, 1, 0), 16)
    const read = requests.length
    const left = tileSamples(await loader.fetchTileBytes(1, 0, 0), 16)
    const whole = tileSamples(await loader.fetchTileBytes(2, 0, 0), 16)

    expect(right[0]).toBe(levelOne(512, 0))
    expect(right[ND2_TILE_SIZE * 349 + 37]).toBe(levelOne(549, 349))
    expect(right[38]).toBe(0)
    expect(left[ND2_TILE_SIZE * 20 + 10]).toBe(levelOne(10, 20))
    expect(whole[ND2_TILE_SIZE * 174 + 274]).toBe(levelTwo(274, 174))
    // The row of tiles is made once, and the level below from it.
    expect(requests.length).toBe(read)
  })

  it('makes reduced levels of a compressed frame from the inflated frame', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width: 600,
        height: 9,
        components: 1,
        rowPadding: 2,
        compression: 0,
        channels: [{ name: 'A', color: 0xffffff }],
      }),
    )
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const tile = tileSamples(await loader.fetchTileBytes(1, 0, 0), 16)

    expect(loader.numLevels).toBe(2)
    // The last row stands for both of its pair: rows 8 and 8.
    expect(tile[ND2_TILE_SIZE * 4 + 299]).toBe(
      Math.round((2 * (56 + 598) + 2 * (56 + 599)) / 4),
    )
    expect(tile[0]).toBe(4)
  })

  it('reads a z-stack for the 3D view, every plane or every second, averaged per level', async () => {
    const { fetcher, requests } = nd2RangeFetcher(
      buildNd2File({
        width: 100,
        height: 80,
        components: 1,
        loops: [{ kind: 'z', count: 5, stepMicrometers: 0.3 }],
        channels: [{ name: 'DAPI', color: 0xff0000 }],
        micrometersPerPixel: 0.1,
      }),
    )
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
      volumePlaneCache: null,
    })

    expect(loader.volumePlaneStrides).toBe(true)
    expect(
      loader.volumeLevels().map(({ width, height, depth }) => [width, height, depth]),
    ).toEqual([
      [100, 80, 5],
      [50, 40, 5],
    ])
    expect(loader.volumeLevels(2)[1]).toMatchObject({
      depth: 3,
      planeStride: 2,
      voxelSize: { x: 0.2, y: 0.2, z: 0.6 },
    })

    const volume = await loader.loadVolume(1)
    // Plane z's samples are 1000z + 7y + x; a voxel averages 2 × 2 of them.
    const voxel = (x: number, y: number, z: number) => volume.data[(z * 40 + y) * 50 + x]

    expect(volume).toMatchObject({ width: 50, height: 40, depth: 5 })
    expect(volume.data).toBeInstanceOf(Uint16Array)
    expect([voxel(0, 0, 0), voxel(49, 39, 4), voxel(3, 5, 2)]).toEqual([
      4,
      4000 + 14 * 39 + 2 * 49 + 4,
      2000 + 14 * 5 + 2 * 3 + 4,
    ])

    const before = requests.length
    const strided = await loader.atPlane({ z: 0 }).loadVolume(0, undefined, undefined, 2)

    expect(strided.depth).toBe(3)
    expect(strided.data[2 * 100 * 80 + 80 * 100 - 1]).toBe(4000 + 7 * 79 + 99)
    // The planes' frames were kept from the first read.
    expect(requests.length - before).toBe(0)
  })

  it('reads each frame once for the 3D view of every channel', async () => {
    const { fetcher, requests } = nd2RangeFetcher(
      buildNd2File({
        width: 100,
        height: 80,
        components: 2,
        loops: [{ kind: 'z', count: 4 }],
        channels: [
          { name: 'GFP', color: 0x00ff00 },
          { name: 'DIC', color: 0xffffff },
        ],
      }),
    )
    const options = { fetcher, byteRangeCache: null, volumePlaneCache: null }
    const gfp = await openNd2Image(URL, undefined, undefined, options)
    const dic = await openNd2Image(`${URL}#c=1`, undefined, undefined, options)
    const before = requests.length
    const [green, grey] = await Promise.all([gfp.loadVolume(0), dic.loadVolume(0)])

    expect(requests.length - before).toBe(4)
    expect([green.data[100 * 80 + 1], grey.data[100 * 80 + 1]]).toEqual([1001, 1101])
  })

  it('offers no 3D view for a single plane or an RGB image', async () => {
    const plane = await openNd2Image(URL, undefined, undefined, {
      fetcher: nd2RangeFetcher(buildNd2File(TIME_LAPSE)).fetcher,
      byteRangeCache: null,
    })

    clearOpenNd2Files()

    const rgb = await openNd2Image(URL, undefined, undefined, {
      fetcher: nd2RangeFetcher(
        buildNd2File({
          width: 8,
          height: 8,
          components: 3,
          bitsPerComponent: 8,
          loops: [{ kind: 'z', count: 3 }],
          channels: [{ name: 'RGB', color: 0xffffff }],
        }),
      ).fetcher,
      byteRangeCache: null,
    })

    expect(plane.volumeLevels()).toEqual([])
    expect(rgb.volumeLevels()).toEqual([])
    await expect(rgb.loadVolume(0)).rejects.toThrow(/no level 0 to show in 3D/)
  })

  it('cuts edge tiles from padded rows, whatever the frame name padding', async () => {
    const width = ND2_TILE_SIZE + 9
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width,
        height: 6,
        components: 2,
        rowPadding: 6,
        frameNameLength: 40,
        channels: [
          { name: 'A', color: 0xffffff },
          { name: 'B', color: 0xffffff },
        ],
      }),
    )
    const loader = await openNd2Image(`${URL}#c=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const edge = tileSamples(await loader.fetchTileBytes(0, 1, 0), 16)

    expect((loader as ImagePyramidLoader).tilesForLevel(0)).toEqual([
      { col: 0, row: 0 },
      { col: 1, row: 0 },
    ])
    expect(edge.slice(0, 9)).toEqual(
      Array.from({ length: 9 }, (_value, x) =>
        defaultNd2Sample(0, ND2_TILE_SIZE + x, 0, 1),
      ),
    )
    expect(edge[9]).toBe(0)
    expect(edge[ND2_TILE_SIZE * 5 + 8]).toBe(defaultNd2Sample(0, width - 1, 5, 1))
  })

  it('shows an RGB camera image as one RGB channel', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width: 4,
        height: 2,
        components: 3,
        bitsPerComponent: 8,
        channels: [{ name: 'Brightfield', color: 0xffffff }],
        sample: (_frame, x, y, component) => x * 10 + y * 100 + component,
      }),
    )
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const tile = await loader.fetchTileBytes(0, 0, 0)

    expect(loader.channels).toEqual([
      expect.objectContaining({
        name: 'Brightfield',
        color: [255, 255, 255],
        samplesPerPixel: 3,
        alphaFromIntensity: false,
        contrast: { min: 0, max: 255 },
      }),
    ])
    expect(loader.tileDecodeOptions()).toMatchObject({
      samplesPerPixel: 3,
      bitsPerSample: [8, 8, 8],
      photometric: 2,
    })
    expect(Array.from(tile.subarray(0, 6))).toEqual([0, 1, 2, 10, 11, 12])
    expect(Array.from(tile.subarray(ND2_TILE_SIZE * 3, ND2_TILE_SIZE * 3 + 3))).toEqual([
      100, 101, 102,
    ])
  })

  it('reads the size from a HEAD when the host hides Content-Range', async () => {
    const { fetcher, requests } = nd2RangeFetcher(buildNd2File(TIME_LAPSE), {
      exposeContentRange: false,
    })
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect(requests).toContain('HEAD')
    expect(tileSamples(await loader.fetchTileBytes(0, 0, 0), 16)).toEqual(
      expectedTile(40, 30, 0, 0),
    )
  })

  it('refuses a host that ignores Range, cancelling the file it sends', async () => {
    let pulled = 0
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1_000_000
          controller.enqueue(new Uint8Array(1_000_000))
        },
        cancel() {
          cancelled = true
        },
      },
      { highWaterMark: 0 },
    )
    const { fetcher: honest } = nd2RangeFetcher(buildNd2File(TIME_LAPSE))
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? honest(input, init)
        : new Response(stream, { status: 200 })) as typeof fetch

    await expect(
      openNd2Image(URL, undefined, undefined, { fetcher, byteRangeCache: null }),
    ).rejects.toThrow('the host ignored the range request')
    expect(cancelled).toBe(true)
    expect(pulled).toBe(0)
  })

  describe('a range reply that is not the bytes asked for', () => {
    // Answers the second range read, the end of the file, with `change`.
    function changedSecondRead(
      file: Uint8Array,
      change: (response: Response, bytes: Uint8Array<ArrayBuffer>) => Response,
    ) {
      const { fetcher: honest, requests } = nd2RangeFetcher(file)
      let ranged = 0
      const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await honest(input, init)

        if (init?.method === 'HEAD') {
          return response
        }

        ranged += 1
        return ranged === 2
          ? change(response, new Uint8Array(await response.arrayBuffer()))
          : response
      }) as typeof fetch

      return { fetcher, requests }
    }

    const open = (fetcher: typeof fetch) =>
      openNd2Image(URL, undefined, undefined, { fetcher, byteRangeCache: null })

    it('is refused when its Content-Range names other bytes', async () => {
      const file = buildNd2File(TIME_LAPSE)
      const { fetcher } = changedSecondRead(
        file,
        (_response, bytes) =>
          new Response(bytes, {
            status: 206,
            headers: {
              'Content-Range': `bytes 7-${6 + bytes.byteLength}/${file.byteLength}`,
            },
          }),
      )

      await expect(open(fetcher)).rejects.toThrow(/failed http request .*ecoli\.nd2, /)
    })

    it('is refused when its body ends short and no header says how long it should be', async () => {
      const { fetcher } = changedSecondRead(
        buildNd2File(TIME_LAPSE),
        (_response, bytes) =>
          new Response(bytes.slice(0, bytes.byteLength - 1), { status: 206 }),
      )

      await expect(open(fetcher)).rejects.toThrow(/bytes returned for bytes \d+-\d+/)
    })

    it('is read on from where it ended when its Content-Range says how long it should be', async () => {
      const file = buildNd2File(TIME_LAPSE)
      const { fetcher, requests } = changedSecondRead(
        file,
        (response, bytes) =>
          new Response(bytes.slice(0, bytes.byteLength - 1), {
            status: 206,
            headers: response.headers,
          }),
      )
      const loader = await open(fetcher)

      expect(tileSamples(await loader.fetchTileBytes(0, 0, 0), 16)).toEqual(
        expectedTile(40, 30, 0, 0),
      )
      // The end of the file, and again from where its reply stopped.
      expect(
        requests.filter((range) => range.endsWith(`-${file.byteLength - 1}`)),
      ).toHaveLength(2)
    })
  })

  it('reads metadata chunks outside the end of a large file with requests of their own', async () => {
    const file = buildNd2File({
      width: ND2_TILE_SIZE,
      height: ND2_TILE_SIZE,
      components: 1,
      loops: [{ kind: 'time', count: 4, periodMs: 1500 }],
      channels: [{ name: 'GFP', color: 0x00ff00 }],
      micrometersPerPixel: 0.2,
      metadataAfterFrame: 0,
    })
    const { fetcher, requests } = nd2RangeFetcher(file)
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect(file.byteLength).toBeGreaterThan(2 * 1024 * 1024)
    // HEAD, the start (with the first frame's header) and the end, then the
    // three metadata chunks between the first frame and the second.
    expect(requests).toHaveLength(6)
    expect(loader.timeSeries?.timeStep).toEqual({ value: 1.5, unit: 's' })
    expect(loader.channels[0]?.name).toBe('GFP')
  })

  it('shows the time points an acquisition stopped early reached, blank where frames are missing', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        ...TIME_LAPSE,
        loops: [
          { kind: 'time', count: 10, periodMs: 300_000 },
          { kind: 'position', count: 4 },
        ],
        frames: 9,
      }),
    )
    const loader = await openNd2Image(`${URL}#p=1`, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })
    const last = loader.atPlane({ t: 2 })

    expect(loader.timeSeries?.sizeT).toBe(3)
    expect(
      tileSamples(await last.fetchTileBytes(0, 0, 0), 16).every((value) => value === 0),
    ).toBe(true)
  })

  it('assumes 1 µm per pixel for an uncalibrated image, and says so', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width: 4,
        height: 4,
        components: 1,
        channels: [{ name: 'A', color: 0 }],
      }),
    )
    const onFallback = vi.fn()
    const loader = await openNd2Image(URL, undefined, onFallback, {
      fetcher,
      byteRangeCache: null,
    })

    expect(loader.units.micrometersPerPixel).toBe(1)
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'The file does not give a pixel size, so the scale bar assumes 1 µm per pixel.',
      }),
    )
  })

  it('names one channel per component when the file lists none', async () => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({ width: 4, height: 4, components: 2, withoutPictureMetadata: true }),
    )
    const loader = await openNd2Image(URL, undefined, undefined, {
      fetcher,
      byteRangeCache: null,
    })

    expect(loader.channels.map((channel) => channel.name)).toEqual([
      'Channel 1',
      'Channel 2',
    ])
  })

  it.each([
    [
      'frames with lossy compression',
      { compression: 1 as const },
      'stores its frames with lossy compression',
    ],
    ['32-bit samples', { bitsPerComponent: 32 }, '32-bit samples cannot be shown'],
  ])('refuses %s with a message', async (_label, options, message) => {
    const { fetcher } = nd2RangeFetcher(
      buildNd2File({
        width: 4,
        height: 4,
        components: 1,
        channels: [{ name: 'A', color: 0 }],
        ...options,
      }),
    )

    await expect(
      openNd2Image(URL, undefined, undefined, { fetcher, byteRangeCache: null }),
    ).rejects.toThrow(message)
  })
})

function tileSamples(tile: Uint8Array, bits: 8 | 16): number[] {
  return bits === 8
    ? Array.from(tile)
    : Array.from(new Uint16Array(tile.buffer, tile.byteOffset, tile.byteLength / 2))
}

// A whole tile of one channel's samples, zero outside the image.
function expectedTile(
  width: number,
  height: number,
  frame: number,
  component: number,
): number[] {
  const samples: number[] = []

  for (let y = 0; y < ND2_TILE_SIZE; y += 1) {
    for (let x = 0; x < ND2_TILE_SIZE; x += 1) {
      samples.push(x < width && y < height ? defaultNd2Sample(frame, x, y, component) : 0)
    }
  }

  return samples
}
