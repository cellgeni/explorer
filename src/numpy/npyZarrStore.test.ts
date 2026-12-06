// @vitest-environment node
import * as zarr from 'zarrita'
import { describe, expect, it } from 'vitest'
import { npyFile, testNpyArray } from '../test/npyFixtures'
import { byteRangeFetcher, type ByteRangeRequest } from '../test/zipFixtures'
import { openNpyMask } from './npyMask'
import { NPY_LABEL_CHUNK_SIZE, npyLabelAttrs, npyZarrStore } from './npyZarrStore'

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

async function readWhole(file: Uint8Array<ArrayBuffer>) {
  const mask = await openNpyMask({ url: 'masks.npy', file: new Blob([file]) })
  const store = npyZarrStore(mask)
  const array = await zarr.open.v2(zarr.root(store).resolve('0'), { kind: 'array' })
  const whole = await zarr.get(array)
  return { mask, array, data: Array.from(whole.data as ArrayLike<number>) }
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
})
