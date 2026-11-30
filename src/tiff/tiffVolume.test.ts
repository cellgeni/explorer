import { describe, expect, it, vi } from 'vitest'
import { imagePixels } from '../data/coords'
import type { ImagePyramidVolumeLevel } from '../data/imagePyramid'
import { readTiffVolume, type TiffVolumePlaneLoader } from './tiffVolume'

// A 5 x 4 level in 4 x 4 tiles: two tiles side by side, the second stored
// whole but only one column wide.
const LEVEL: ImagePyramidVolumeLevel = {
  level: 1,
  width: 5,
  height: 4,
  depth: 3,
  voxelSize: { x: 2, y: 2, z: 5 },
}
const TILES = [
  { col: 0, row: 0 },
  { col: 1, row: 0 },
]

// The tile's bytes name its plane and column, which the decoder turns into
// the tile's pixels: 100 z + 10 col + position in the tile.
function bytesFor(z: number, col: number): Uint8Array {
  return Uint8Array.from([z, col])
}

function decodeTile(bytes: Uint8Array) {
  const [z = 0, col = 0] = bytes

  return Promise.resolve({
    pixels: Uint16Array.from({ length: 16 }, (_unused, position) => {
      return 100 * z + 10 * col + position
    }),
    width: 4,
    height: 4,
  })
}

interface PlaneOptions {
  readonly bits?: number
  readonly fetchTileBytes?: TiffVolumePlaneLoader['fetchTileBytes']
}

function planeLoader(z: number, options: PlaneOptions = {}): TiffVolumePlaneLoader {
  return {
    tileWidth: imagePixels(4),
    tileHeight: imagePixels(4),
    tilesForLevel: () => TILES,
    tileSourceSize: (_level, col) => ({
      width: imagePixels(col === 0 ? 4 : 1),
      height: imagePixels(4),
    }),
    fetchTileBytes:
      options.fetchTileBytes ?? ((_level, col) => Promise.resolve(bytesFor(z, col))),
    tileDecodeOptions: () => ({ bitsPerSample: [options.bits ?? 16] }),
  }
}

describe('readTiffVolume', () => {
  it('sets each plane’s tiles into one volume, plane after plane', async () => {
    const onProgress = vi.fn()
    const openPlane = vi.fn((z: number) => Promise.resolve(planeLoader(z)))

    const volume = await readTiffVolume({
      level: LEVEL,
      openPlane,
      decodeTile,
      onProgress,
    })

    expect(volume).toMatchObject({ width: 5, height: 4, depth: 3 })
    expect(volume.data).toBeInstanceOf(Uint16Array)
    expect(volume.data.length).toBe(5 * 4 * 3)
    // Plane z, row r: the first tile's four columns, then the second's
    // first, which is stored 4 wide and cut to the one column the level has.
    for (let z = 0; z < 3; z += 1) {
      for (let row = 0; row < 4; row += 1) {
        const start = (z * 4 + row) * 5

        expect(Array.from(volume.data.slice(start, start + 5))).toEqual([
          100 * z + row * 4,
          100 * z + row * 4 + 1,
          100 * z + row * 4 + 2,
          100 * z + row * 4 + 3,
          100 * z + 10 + row * 4,
        ])
      }
    }

    expect(openPlane.mock.calls.map(([z]) => z).sort()).toEqual([0, 1, 2])
    // A plane counts once all its tiles are read.
    expect(onProgress.mock.calls.map(([planes]) => planes)).toEqual([1, 2, 3])
  })

  it('reads 8-bit samples into bytes, and leaves a tile the file omits as zeros', async () => {
    const volume = await readTiffVolume({
      level: { ...LEVEL, depth: 1 },
      openPlane: () =>
        Promise.resolve(
          planeLoader(0, {
            bits: 8,
            fetchTileBytes: (_level, col) =>
              Promise.resolve(col === 0 ? bytesFor(0, 0) : new Uint8Array(0)),
          }),
        ),
      decodeTile: (bytes) =>
        Promise.resolve({
          pixels: Uint8Array.from({ length: 16 }, () => (bytes[1] === 0 ? 7 : 9)),
          width: 4,
          height: 4,
        }),
    })

    expect(volume.data).toBeInstanceOf(Uint8Array)
    expect(Array.from(volume.data.slice(0, 5))).toEqual([7, 7, 7, 7, 0])
  })

  it('tells each tile fetch which tiles follow it, so adjacent ones share a request', async () => {
    const upcoming: unknown[] = []

    await readTiffVolume({
      level: { ...LEVEL, depth: 1 },
      openPlane: () =>
        Promise.resolve(
          planeLoader(0, {
            fetchTileBytes: (_level, col, _row, _signal, options) => {
              upcoming.push([col, options?.upcoming])
              return Promise.resolve(bytesFor(0, col))
            },
          }),
        ),
      decodeTile,
    })

    expect(upcoming).toEqual([
      [0, [{ col: 1, row: 0 }]],
      [1, []],
    ])
  })

  it('keeps no more than twelve tiles in flight, across planes', async () => {
    let inFlight = 0
    let peak = 0
    const wide: ImagePyramidVolumeLevel = { ...LEVEL, depth: 40 }

    await readTiffVolume({
      level: wide,
      openPlane: (z) =>
        Promise.resolve(
          planeLoader(z, {
            fetchTileBytes: async (_level, col) => {
              inFlight += 1
              peak = Math.max(peak, inFlight)
              await new Promise((resolve) => setTimeout(resolve, 1))
              inFlight -= 1
              return bytesFor(z, col)
            },
          }),
        ),
      decodeTile,
    })

    expect(peak).toBe(12)
  })

  it('names the plane it could not open', async () => {
    await expect(
      readTiffVolume({
        level: LEVEL,
        openPlane: (z) =>
          z === 2
            ? Promise.reject(new Error('HTTP 404'))
            : Promise.resolve(planeLoader(z)),
        decodeTile,
      }),
    ).rejects.toThrow('Could not open z plane 3: HTTP 404')
  })

  it('stops the other reads when one tile fails', async () => {
    const fetched: number[] = []

    await expect(
      readTiffVolume({
        level: { ...LEVEL, depth: 60 },
        openPlane: (z) =>
          Promise.resolve(
            planeLoader(z, {
              fetchTileBytes: async (_level, col, _row, signal) => {
                fetched.push(z)
                await new Promise((resolve) => setTimeout(resolve, 1))
                signal?.throwIfAborted()

                if (z === 3 && col === 0) {
                  throw new Error('HTTP 503')
                }

                return bytesFor(z, col)
              },
            }),
          ),
        decodeTile,
      }),
    ).rejects.toThrow('HTTP 503')

    // Planes past the failure were never started.
    expect(Math.max(...fetched)).toBeLessThan(40)
  })

  it('stops on the caller’s signal, without reading on', async () => {
    const controller = new AbortController()
    const openPlane = vi.fn((z: number) => Promise.resolve(planeLoader(z)))
    const onProgress = vi.fn(() => {
      controller.abort()
    })

    await expect(
      readTiffVolume({
        level: { ...LEVEL, depth: 30 },
        openPlane,
        decodeTile,
        signal: controller.signal,
        onProgress,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(onProgress).toHaveBeenCalledOnce()
    expect(openPlane.mock.calls.length).toBeLessThan(30)
  })

  it('refuses tiles that hold wider samples than the plane’s first tags say', async () => {
    await expect(
      readTiffVolume({
        level: LEVEL,
        openPlane: (z) => Promise.resolve(planeLoader(z, { bits: 8 })),
        decodeTile,
      }),
    ).rejects.toThrow("hold 16-bit samples, but the first plane's say 8")
  })

  it('refuses tiles of several samples per pixel', async () => {
    await expect(
      readTiffVolume({
        level: LEVEL,
        openPlane: (z) => Promise.resolve(planeLoader(z)),
        decodeTile: (bytes) =>
          decodeTile(bytes).then((tile) => ({ ...tile, samplesPerPixel: 3 })),
      }),
    ).rejects.toThrow('several samples per pixel')
  })
})
