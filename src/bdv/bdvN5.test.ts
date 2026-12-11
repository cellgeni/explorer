import { describe, expect, it } from 'vitest'
import { n5Block } from '../test/bdvN5Fixtures'
import {
  bdvN5BlockPath,
  decodeBdvN5Block,
  decodeBdvN5Envelope,
  encodeBdvN5Envelope,
  parseBdvN5Level,
} from './bdvN5'

const level = {
  dataType: 'uint16',
  compression: { type: 'zstd', level: 3 },
  blockSize: [16, 8, 4],
  dimensions: [40, 20, 6],
}

describe('parseBdvN5Level', () => {
  it('reads the size and block size z, y, x, the data type and compression', () => {
    expect(parseBdvN5Level(level, 'setup0/timepoint0/s0')).toEqual({
      shape: [6, 20, 40],
      blockShape: [4, 8, 16],
      dataType: 'uint16',
      compression: { type: 'zstd' },
    })
    expect(
      parseBdvN5Level({ ...level, compression: { type: 'gzip', useZlib: true } }, 's0')
        .compression,
    ).toEqual({ type: 'gzip', useZlib: true })
  })

  it('refuses compressions, data types and shapes it cannot read', () => {
    expect(() =>
      parseBdvN5Level({ ...level, compression: { type: 'blosc' } }, 's0'),
    ).toThrow(/compressed with blosc; raw, gzip and zstd/)
    expect(() => parseBdvN5Level({ ...level, dataType: 'uint64' }, 's0')).toThrow(
      /stores uint64 samples/,
    )
    expect(() => parseBdvN5Level({ ...level, dimensions: [40, 20] }, 's0')).toThrow(
      /no three-dimensional/,
    )
  })
})

describe('decodeBdvN5Block', () => {
  const value = (x: number, y: number, z: number) => 1000 * z + 40 * y + x + 300

  it.each(['raw', 'gzip', 'zlib', 'zstd'] as const)(
    'reads a %s edge block, big-endian, into the full block with zeros past it',
    (compression) => {
      // Stored 3 × 2 × 2 in a block of 4 × 3 × 2 (x, y, z).
      const decoded = decodeBdvN5Block(
        n5Block({ size: [3, 2, 2], elementSize: 2, value, compression }),
        {
          blockShape: [2, 3, 4],
          elementSize: 2,
          compression:
            compression === 'zlib'
              ? { type: 'gzip', useZlib: true }
              : { type: compression },
        },
      )
      const samples = Array.from(new Uint16Array(decoded.buffer))

      expect(samples.slice(0, 12)).toEqual([
        300, 301, 302, 0, 340, 341, 342, 0, 0, 0, 0, 0,
      ])
      expect(samples[12]).toBe(1300)
    },
  )

  it('reads a block with its element count (mode 1)', () => {
    const decoded = decodeBdvN5Block(
      n5Block({ size: [2, 1, 1], elementSize: 1, value: (x) => 7 + x, varLength: true }),
      { blockShape: [1, 1, 2], elementSize: 1, compression: { type: 'raw' } },
    )

    expect(Array.from(decoded)).toEqual([7, 8])
  })

  it('names the block file of a setup, time point, level and block', () => {
    expect(bdvN5BlockPath(3, 18, 1, [2, 5, 7])).toBe('setup3/timepoint18/s1/7/5/2')
  })
})

describe('the N5 block envelope', () => {
  it('carries each block’s compression to the decode workers', () => {
    // Setups of one level may be compressed differently; the codec takes
    // the compression from the block.
    const block = n5Block({
      size: [2, 1, 1],
      elementSize: 2,
      value: (x) => 500 + x,
      compression: 'zlib',
    })
    const decoded = decodeBdvN5Envelope(
      encodeBdvN5Envelope({ type: 'gzip', useZlib: true }, block),
      { blockShape: [1, 1, 2], elementSize: 2 },
    )

    expect(Array.from(new Uint16Array(decoded.buffer))).toEqual([500, 501])
    expect(() =>
      decodeBdvN5Envelope(block, { blockShape: [1, 1, 2], elementSize: 2 }),
    ).toThrow(/Not a BigDataViewer N5 block/)
    expect(() => encodeBdvN5Envelope({ type: 'lz4' }, block)).toThrow(/lz4/)
  })
})
