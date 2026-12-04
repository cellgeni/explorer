import { zlibSync } from 'fflate'
import * as zarr from 'zarrita'
import { describe, expect, it } from 'vitest'
import { arrayChunk } from './bdvDataset'
import {
  BDV_CHUNK_CODEC,
  decodeBdvChunkBundle,
  encodeBdvChunkBundle,
  type BdvChunkBundleHeader,
} from './bdvChunkCodec'

// A 2 × 2 × 2 uint16 chunk of the values from `first`.
function chunkOf(first: number): Uint8Array {
  return new Uint8Array(
    Uint16Array.from({ length: 8 }, (_value, index) => first + index).buffer,
  )
}

function header(overrides: Partial<BdvChunkBundleHeader>): BdvChunkBundleHeader {
  return {
    shape: [2, 3, 3],
    elementSize: 2,
    bigEndian: false,
    chunk: [2, 2, 2],
    filters: [],
    entries: [],
    ...overrides,
  }
}

describe('BigDataViewer chunk bundles', () => {
  it('places file chunks in the bundle chunk, cutting those that reach past it', () => {
    const chunks = [chunkOf(100), chunkOf(200)]
    const bundle = encodeBdvChunkBundle(
      header({
        entries: [
          [0, 0, 0, 0, 16, 0],
          // Reaches past the bundle's last row and column.
          [0, 2, 2, 0, 16, 0],
        ],
      }),
      chunks,
    )
    const values = new Uint16Array(decodeBdvChunkBundle(bundle).buffer)

    // z = 0: rows of three; the second file chunk adds (2, 2).
    expect([...values.subarray(0, 9)]).toEqual([100, 101, 0, 102, 103, 0, 0, 0, 200])
    expect([...values.subarray(9, 18)]).toEqual([104, 105, 0, 106, 107, 0, 0, 0, 204])
  })

  it('cuts file chunks that start before the bundle chunk', () => {
    const bundle = encodeBdvChunkBundle(header({ entries: [[0, -1, -1, 0, 16, 0]] }), [
      chunkOf(100),
    ])
    const values = new Uint16Array(decodeBdvChunkBundle(bundle).buffer)

    expect(values[0]).toBe(103)
    expect(values[9]).toBe(107)
    expect(values.filter((value) => value !== 0)).toHaveLength(2)
  })

  it('decodes deflated chunks, skips masked filters and keeps unfiltered edges as stored', () => {
    const deflated = zlibSync(chunkOf(10))
    const bundle = encodeBdvChunkBundle(
      header({
        filters: [{ id: 1, clientData: [6] }],
        entries: [
          [0, 0, 0, 0, deflated.byteLength, 0],
          // Filter 0 skipped for this chunk.
          [0, 0, 2, 1, 16, 0],
          // An edge chunk the file stores unfiltered.
          [0, 2, 0, 0, 16, 1],
        ],
      }),
      [deflated, chunkOf(20), chunkOf(30)],
    )
    const values = new Uint16Array(decodeBdvChunkBundle(bundle).buffer)

    expect([...values.subarray(0, 9)]).toEqual([10, 11, 20, 12, 13, 22, 30, 31, 0])
  })

  it('fills chunks never written with the fill value and swaps big-endian values', () => {
    const bigEndian = Uint8Array.from([
      0x01, 0x02, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
    const bundle = encodeBdvChunkBundle(
      header({
        shape: [1, 1, 4],
        chunk: [1, 1, 2],
        bigEndian: true,
        fill: [0x00, 0x07],
        entries: [[0, 0, 0, 0, 4, 0]],
      }),
      [bigEndian.subarray(0, 4)],
    )

    expect([...new Uint16Array(decodeBdvChunkBundle(bundle).buffer)]).toEqual([
      0x0102, 0x0304, 7, 7,
    ])
  })

  it('is in zarrita’s registry under its name and as a Zarr v2 compressor', () => {
    expect(zarr.registry.has(BDV_CHUNK_CODEC)).toBe(true)
    expect(zarr.registry.has(`numcodecs.${BDV_CHUNK_CODEC}`)).toBe(true)
  })
})

describe('arrayChunk', () => {
  it('groups BDV’s small chunks into tiles of up to 512 pixels', () => {
    expect(arrayChunk([855, 2560, 2160], [4, 32, 32], 2)).toEqual([4, 512, 512])
    expect(arrayChunk([6, 24, 72], [2, 8, 8], 2)).toEqual([2, 24, 72])
  })

  it('keeps chunks deep in z within the byte budget', () => {
    const [depth, height, width] = arrayChunk([416, 6336, 9056], [64, 64, 64], 1)

    expect(depth).toBe(64)
    expect(height % 64).toBe(0)
    expect(depth * height * width).toBeLessThanOrEqual(8 * 1024 * 1024)
  })

  it('takes a file chunk larger than the budget whole', () => {
    expect(arrayChunk([100, 2048, 2048], [64, 1024, 1024], 2)).toEqual([64, 1024, 1024])
  })
})
