import { describe, expect, it } from 'vitest'
import type { CziDimension, CziDirectoryEntry } from './cziFormat'
import { cziFrameKey, cziImageLayout } from './cziLayout'

let position = 512

function entry(
  dimensions: Record<string, number | readonly [number, number, number]>,
  pixelType = 1,
): CziDirectoryEntry {
  position += 1000

  return {
    pixelType,
    compression: 0,
    filePosition: position,
    filePart: 0,
    pyramidType: 0,
    dimensions: new Map(
      Object.entries(dimensions).map(([name, value]): [string, CziDimension] => [
        name,
        typeof value === 'number'
          ? { start: value, size: 1, storedSize: 1 }
          : { start: value[0], size: value[1], storedSize: value[2] },
      ]),
    ),
  }
}

const frame = (width: number, height: number) => ({
  X: [0, width, width] as const,
  Y: [0, height, height] as const,
})

describe('cziImageLayout', () => {
  it('gives each channel, z plane, time point and scene its frame', () => {
    const entries = [0, 1, 2].flatMap((z) =>
      [3, 5].map((c) => entry({ ...frame(8, 6), C: c, Z: z, T: 0, M: 0 })),
    )
    const layout = cziImageLayout(entries)

    expect(layout).toMatchObject({
      channels: [3, 5],
      zPlanes: [0, 1, 2],
      timePoints: [0],
      scenes: [0],
      width: 8,
      height: 6,
      pixelTypes: [1, 1],
      tilesPerPlane: 1,
      firstOnly: [],
    })
    expect(layout.frames.get(cziFrameKey({ c: 1, z: 2, t: 0, s: 0 }))?.entry).toBe(
      entries[5],
    )
  })

  it('keeps a pyramid’s reduced copies with the plane’s tiles, not as its frame', () => {
    const full = entry({ ...frame(8, 6), C: 0 })
    const reduced = entry({ X: [0, 8, 4], Y: [0, 6, 3], C: 0 })
    const layout = cziImageLayout([full, reduced])

    expect(layout.tilesPerPlane).toBe(1)
    expect([...layout.frames.values()].map((value) => value.entry)).toEqual([full])
    expect(layout.reducedCopies).toBe(true)
    expect(
      layout.tiles
        .get(cziFrameKey({ c: 0, z: 0, t: 0, s: 0 }))
        ?.map((tile) => [tile.frame.entry, tile.ratio, tile.frame.width]),
    ).toEqual([
      [full, 1, 8],
      [reduced, 2, 4],
    ])
  })

  it('counts a mosaic’s tiles per plane, and lists them in their mosaic order', () => {
    const entries = [
      entry({ X: [14, 8, 8], Y: [3, 6, 6], C: 0, M: 2 }),
      entry({ X: [0, 8, 8], Y: [0, 6, 6], C: 0, M: 0 }),
      entry({ X: [7, 8, 8], Y: [0, 6, 6], C: 0, M: 1 }),
    ]
    const layout = cziImageLayout(entries)

    expect(layout.tilesPerPlane).toBe(3)
    expect(layout.reducedCopies).toBe(false)
    expect(
      layout.tiles
        .get(cziFrameKey({ c: 0, z: 0, t: 0, s: 0 }))
        ?.map((tile) => [tile.x, tile.y]),
    ).toEqual([
      [0, 0],
      [7, 0],
      [14, 3],
    ])
  })

  it('leaves out copies of planes the image does not have, or of uneven ratios', () => {
    const layout = cziImageLayout([
      entry({ ...frame(8, 6), C: 0 }),
      // Another channel, another phase, and a ratio of 8 / 3 across.
      entry({ X: [0, 8, 4], Y: [0, 6, 3], C: 1 }),
      entry({ X: [0, 8, 4], Y: [0, 6, 3], C: 0, H: 1 }),
      entry({ X: [0, 8, 3], Y: [0, 6, 3], C: 0 }),
    ])

    expect(layout.reducedCopies).toBe(false)
    expect(layout.tiles.get(cziFrameKey({ c: 0, z: 0, t: 0, s: 0 }))).toHaveLength(1)
  })

  it('takes the largest frame as the image, and scenes as their own axis', () => {
    const layout = cziImageLayout([
      entry({ ...frame(8, 6), C: 0, S: 0 }),
      entry({ ...frame(5, 9), C: 0, S: 1 }),
    ])

    expect(layout).toMatchObject({
      width: 8,
      height: 9,
      scenes: [0, 1],
      tilesPerPlane: 1,
    })
    expect(layout.frames.get(cziFrameKey({ c: 0, z: 0, t: 0, s: 1 }))).toMatchObject({
      width: 5,
      height: 9,
    })
  })

  it('keeps the first coordinate of other dimensions', () => {
    const entries = [0, 1].flatMap((h) =>
      [0, 1].map((r) => entry({ ...frame(8, 6), C: 0, H: h, R: r })),
    )
    const layout = cziImageLayout(entries)

    expect(layout.firstOnly).toEqual([
      { dimension: 'H', count: 2 },
      { dimension: 'R', count: 2 },
    ])
    expect(layout.tilesPerPlane).toBe(1)
    expect([...layout.frames.values()].map((value) => value.entry)).toEqual([entries[0]])
  })

  it('reads each channel’s pixel type, and refuses a channel of two', () => {
    expect(
      cziImageLayout([
        entry({ ...frame(8, 6), C: 0 }, 0),
        entry({ ...frame(8, 6), C: 1 }, 4),
      ]).pixelTypes,
    ).toEqual([0, 4])
    expect(() =>
      cziImageLayout([
        entry({ ...frame(8, 6), C: 0, Z: 0 }, 0),
        entry({ ...frame(8, 6), C: 0, Z: 1 }, 1),
      ]),
    ).toThrow(/channel 1 stores planes of more than one pixel type/)
  })

  it('refuses a file of reduced copies only', () => {
    expect(() => cziImageLayout([entry({ X: [0, 8, 4], Y: [0, 6, 3] })])).toThrow(
      /no full-resolution/,
    )
  })
})
