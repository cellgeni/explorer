// @vitest-environment node
import * as zarr from 'zarrita'
import { describe, expect, it } from 'vitest'
import { npyFile, testNpyArray } from '../test/npyFixtures'
import { byteRangeFetcher, type ByteRangeRequest } from '../test/zipFixtures'
import { SpatialDataLabelsReader } from '../datasets/spatialDataLabels'
import { IDENTITY_AFFINE } from '../datasets/spatialDataTransforms'
import { openNpyMask, type NpyMaskArray } from './npyMask'
import {
  NPY_LABEL_CHUNK_SIZE,
  NPY_REDUCED_LEVEL_MAX_PLANE_BYTES,
  npyLabelAttrs,
  npyReducedLevelCount,
  npyZarrStore,
} from './npyZarrStore'

// Wider and taller than one chunk, so edge chunks are cut.
const WIDTH = NPY_LABEL_CHUNK_SIZE + 37
const HEIGHT = NPY_LABEL_CHUNK_SIZE + 5

function labelAt(x: number, y: number, z = 0): number {
  return (x * 3 + y * 7 + z * 11) % 251
}

function labels(width: number, height: number, depth = 1): number[] {
  const values: number[] = []
  for (let z = 0; z < depth; z += 1)
    for (let y = 0; y < height; y += 1)
      for (let x = 0; x < width; x += 1) values.push(labelAt(x, y, z))
  return values
}

async function readWhole(file: Uint8Array<ArrayBuffer>, level = 0) {
  const mask = await openNpyMask({ url: 'masks.npy', file: new Blob([file]) })
  const store = npyZarrStore(mask, level)
  const array = await zarr.open.v2(zarr.root(store).resolve(level.toString()), {
    kind: 'array',
  })
  const whole = await zarr.get(array)
  return { mask, array, data: Array.from(whole.data as ArrayLike<number>) }
}

// Every `step`th label of every `step`th row (and plane after plane).
function sampled(width: number, height: number, step: number, depth = 1): number[] {
  const values: number[] = []
  for (let z = 0; z < depth; z += 1)
    for (let y = 0; y < height; y += step)
      for (let x = 0; x < width; x += step) values.push(labelAt(x, y, z))
  return values
}

describe('npyZarrStore', () => {
  it.each([
    ['<u2', false],
    ['>u2', false],
    ['<i4', false],
    ['<u2', true],
  ] as const)(
    'reads a %s mask (Fortran order: %s) as a Zarr array',
    async (descr, fortran) => {
      const values = labels(WIDTH, HEIGHT)
      const { array, data } = await readWhole(
        npyFile(testNpyArray(descr, [HEIGHT, WIDTH], values, fortran)),
      )

      expect(array.shape).toEqual([HEIGHT, WIDTH])
      expect(array.chunks).toEqual([NPY_LABEL_CHUNK_SIZE, NPY_LABEL_CHUNK_SIZE])
      expect(data).toEqual(values)
    },
  )

  it('reads a z-stack a plane a chunk', async () => {
    const values = labels(40, 30, 3)
    const { mask, array, data } = await readWhole(
      npyFile(testNpyArray('|u1', [3, 30, 40], values)),
    )

    expect(array.shape).toEqual([3, 30, 40])
    expect(array.chunks).toEqual([1, NPY_LABEL_CHUNK_SIZE, NPY_LABEL_CHUNK_SIZE])
    expect(data).toEqual(values)
    expect(npyLabelAttrs(mask)).toMatchObject({
      multiscales: [{ axes: [{ name: 'z' }, { name: 'y' }, { name: 'x' }] }],
    })
  })

  it('reads bools as bytes, a mask of one label', async () => {
    const values = labels(20, 10).map((value) => (value > 120 ? 1 : 0))
    const { array, data } = await readWhole(
      npyFile(testNpyArray('|b1', [10, 20], values)),
    )

    expect(array.dtype).toBe('uint8')
    expect(data).toEqual(values)
  })

  it('reads 64-bit labels', async () => {
    const values = labels(20, 10).map((value) => value * 1_000_003)
    const { data } = await readWhole(npyFile(testNpyArray('<i8', [10, 20], values)))

    expect(data.map(Number)).toEqual(values)
  })

  it('answers chunks outside the mask, and other keys, with nothing', async () => {
    const mask = await openNpyMask({
      url: 'masks.npy',
      file: new Blob([npyFile(testNpyArray('<u2', [10, 20], labels(20, 10)))]),
    })
    const store = npyZarrStore(mask)

    expect(await store.get('/0/1.0')).toBeUndefined()
    expect(await store.get('/0/0')).toBeUndefined()
    expect(await store.get('/1/.zarray')).toBeUndefined()
    expect(await store.get('/0/0.0')).toHaveLength(NPY_LABEL_CHUNK_SIZE ** 2 * 2)
  })

  it('reads the rows of a band once for every chunk across it', async () => {
    const values = labels(WIDTH, HEIGHT)
    const file = npyFile(testNpyArray('<u2', [HEIGHT, WIDTH], values))
    const requests: ByteRangeRequest[] = []
    const url = 'https://data.example/masks.npy'
    const fetcher = byteRangeFetcher(new Map([[url, file]]), requests)
    const mask = await openNpyMask({ url }, { fetcher })
    const store = npyZarrStore(mask)
    const before = requests.length

    await Promise.all([store.get('/0/0.0'), store.get('/0/0.1')])

    // The rows of a chunk row are one band of under 8 MiB.
    expect(requests.length - before).toBe(1)
  })

  it.each([
    ['<u2', false, 1],
    ['<u2', false, 2],
    ['>i4', false, 2],
    ['<u2', true, 1],
    ['<u2', true, 2],
  ] as const)(
    'reads a %s mask (Fortran order: %s) at level %d, every other label of every other row (plan 41)',
    async (descr, fortran, level) => {
      const step = 2 ** level
      const { array, data } = await readWhole(
        npyFile(testNpyArray(descr, [HEIGHT, WIDTH], labels(WIDTH, HEIGHT), fortran)),
        level,
      )

      expect(array.shape).toEqual([Math.ceil(HEIGHT / step), Math.ceil(WIDTH / step)])
      expect(data).toEqual(sampled(WIDTH, HEIGHT, step))
    },
  )

  it("reads a z-stack's reduced levels plane by plane (plan 41)", async () => {
    const { array, data } = await readWhole(
      npyFile(testNpyArray('|u1', [3, 30, 41], labels(41, 30, 3))),
      2,
    )

    expect(array.shape).toEqual([3, 8, 11])
    expect(data).toEqual(sampled(41, 30, 4, 3))
  })

  it('gives reduced levels to a mask too large to trace whole, within the band cache (plan 41)', () => {
    const mask = (width: number, height: number, itemSize: number) =>
      ({
        width,
        height,
        depth: 1,
        dtype: { kind: 'u', itemSize, littleEndian: true },
      }) as unknown as NpyMaskArray

    expect(npyReducedLevelCount(mask(4000, 4000, 4), 16_000_000)).toBe(0)
    expect(npyReducedLevelCount(mask(6000, 6000, 4), 16_000_000)).toBe(2)
    expect(
      npyReducedLevelCount(
        mask(NPY_REDUCED_LEVEL_MAX_PLANE_BYTES / 4 / 8192 + 1, 8192, 4),
        16_000_000,
      ),
    ).toBe(0)
  })

  it('lists the reduced levels with their scales, which the labels reader takes (plan 41)', async () => {
    const mask = await openNpyMask({
      url: 'masks.npy',
      file: new Blob([
        npyFile(testNpyArray('<u2', [HEIGHT, WIDTH], labels(WIDTH, HEIGHT))),
      ]),
    })
    const attrs = npyLabelAttrs(mask, 2)
    const reader = await SpatialDataLabelsReader.open(
      npyZarrStore(mask, 2),
      2,
      '',
      attrs,
      IDENTITY_AFFINE,
    )

    expect(attrs).toMatchObject({
      multiscales: [
        {
          datasets: [
            { path: '0' },
            { path: '1', coordinateTransformations: [{ type: 'scale', scale: [2, 2] }] },
            { path: '2', coordinateTransformations: [{ type: 'scale', scale: [4, 4] }] },
          ],
        },
      ],
    })
    expect(reader.levels.map((level) => [level.width, level.scaleX])).toEqual([
      [WIDTH, 1],
      [Math.ceil(WIDTH / 2), 2],
      [Math.ceil(WIDTH / 4), 4],
    ])
  })

  it("cuts a reduced level's chunks from the bands level 0 reads (plan 41)", async () => {
    const file = npyFile(testNpyArray('<u2', [HEIGHT, WIDTH], labels(WIDTH, HEIGHT)))
    const requests: ByteRangeRequest[] = []
    const url = 'https://data.example/masks.npy'
    const fetcher = byteRangeFetcher(new Map([[url, file]]), requests)
    const mask = await openNpyMask({ url }, { fetcher })
    const store = npyZarrStore(mask, 2)
    const before = requests.length

    await store.get('/0/0.0')
    await store.get('/1/0.0')
    await store.get('/2/0.0')

    // One band holds every row of this mask.
    expect(requests.length - before).toBe(1)
    expect(await store.get('/3/0.0')).toBeUndefined()
    expect(await store.get('/2/1.0')).toBeUndefined()
  })
})
