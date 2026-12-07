import { describe, expect, it } from 'vitest'
import { slabPlanes, volumeSlabs } from './volumeSlabs'

describe('volumeSlabs', () => {
  it('reads a chunk deep, every plane', () => {
    expect(volumeSlabs({ depth: 5, planeStride: 1, chunkDepth: 2 })).toEqual([
      { start: 0, stop: 2, step: 1 },
      { start: 2, stop: 4, step: 1 },
      { start: 4, stop: 5, step: 1 },
    ])
  })

  it('reads only the planes of the stride, and skips chunks that hold none', () => {
    expect(volumeSlabs({ depth: 10, planeStride: 3, chunkDepth: 4 })).toEqual([
      { start: 0, stop: 4, step: 3 },
      { start: 6, stop: 7, step: 3 },
      { start: 9, stop: 10, step: 3 },
    ])
    expect(volumeSlabs({ depth: 9, planeStride: 4, chunkDepth: 1 })).toEqual([
      { start: 0, stop: 1, step: 4 },
      { start: 4, stop: 5, step: 4 },
      { start: 8, stop: 9, step: 4 },
    ])
  })

  it('reads whole shards at every plane', () => {
    expect(
      volumeSlabs({
        depth: 25,
        planeStride: 1,
        chunkDepth: 1,
        shards: { depth: 10, planeBytes: 8 * 1024 * 1024, planeChunks: 64 },
      }),
    ).toEqual([
      { start: 0, stop: 10, step: 1 },
      { start: 10, stop: 20, step: 1 },
      { start: 20, stop: 25, step: 1 },
    ])
  })

  it('reads small shards whole, whatever planes the stride takes', () => {
    // A 128 × 128 16-bit plane in one chunk: a request saved is worth more
    // than the planes read for nothing.
    const slabs = volumeSlabs({
      depth: 40,
      planeStride: 16,
      chunkDepth: 1,
      shards: { depth: 10, planeBytes: 32 * 1024, planeChunks: 1 },
    })

    expect(slabs).toEqual([
      { start: 0, stop: 10, step: 1 },
      { start: 10, stop: 20, step: 1 },
      { start: 30, stop: 40, step: 1 },
    ])
  })

  it('reads the chunks it needs of large shards that the stride mostly skips', () => {
    // 2,048 × 2,048 16-bit planes in 64 chunks each.
    const shards = { depth: 10, planeBytes: 8 * 1024 * 1024, planeChunks: 64 }

    expect(volumeSlabs({ depth: 40, planeStride: 16, chunkDepth: 1, shards })).toEqual([
      { start: 0, stop: 1, step: 16 },
      { start: 16, stop: 17, step: 16 },
      { start: 32, stop: 33, step: 16 },
    ])
    // Every 2nd plane leaves half unread, but saves hundreds of requests.
    expect(volumeSlabs({ depth: 20, planeStride: 2, chunkDepth: 1, shards })).toEqual([
      { start: 0, stop: 10, step: 1 },
      { start: 10, stop: 20, step: 1 },
    ])
  })

  it('counts the planes of a slab', () => {
    expect(slabPlanes({ start: 0, stop: 10, step: 1 })).toBe(10)
    expect(slabPlanes({ start: 4, stop: 9, step: 4 })).toBe(2)
    expect(slabPlanes({ start: 8, stop: 9, step: 4 })).toBe(1)
  })
})
