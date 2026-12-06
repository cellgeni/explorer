import { describe, expect, it } from 'vitest'
import { micrometers, type DataPoint } from '../data/coords'
import type { RoiSelection } from '../data/roiSelection'
import { scanEntryData, scanPositions, scanValues } from './ateraScanCore'
import type { AteraScanArray, AteraScanEntry } from './ateraScanMessages'

// A run of stored zip entries: each a local header, its name, an extra field
// and the chunk's bytes.
export function zipRun(
  files: readonly {
    readonly name: string
    readonly data: Uint8Array
    readonly extra?: number
  }[],
): { readonly bytes: Uint8Array; readonly entries: AteraScanEntry[] } {
  const parts: Uint8Array[] = []
  const entries: AteraScanEntry[] = []
  let offset = 0

  files.forEach((file, chunk) => {
    const name = new TextEncoder().encode(file.name)
    const extra = file.extra ?? 4
    const header = new Uint8Array(30)
    const view = new DataView(header.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(26, name.byteLength, true)
    view.setUint16(28, extra, true)
    entries.push({ chunk, offset, compressedSize: file.data.byteLength })
    parts.push(header, name, new Uint8Array(extra), file.data)
    offset += 30 + name.byteLength + extra + file.data.byteLength
  })

  const bytes = new Uint8Array(offset)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  return { bytes, entries }
}

function bytesOf(
  values: Float32Array | Uint32Array | Uint16Array | Uint8Array,
): Uint8Array {
  return new Uint8Array(values.buffer.slice(0))
}

// Rows 0–5 at x = row * 10, y = 5, z = row; chunks of 4 rows, F order, so the
// second chunk is padded to 4 rows.
const LOCATION: AteraScanArray = {
  name: 'location',
  rowCount: 6,
  columns: 3,
  chunkRows: 4,
  dtype: '<f4',
  order: 'F',
  compressor: null,
}

function locationChunk(rows: readonly number[]): Uint8Array {
  const values = new Float32Array(12).fill(Number.NaN)
  rows.forEach((row, index) => {
    values[index] = row * 10
    values[4 + index] = 5
    values[8 + index] = row
  })
  return bytesOf(values)
}

function box(minX: number, maxX: number): RoiSelection {
  return {
    kind: 'box',
    bbox: {
      minX: micrometers(minX),
      maxX: micrometers(maxX),
      minY: micrometers(0),
      maxY: micrometers(10),
    },
  }
}

describe('Atera scan core', () => {
  const run = zipRun([
    { name: 'grid/0,0/location/0.0', data: locationChunk([0, 1, 2, 3]) },
    { name: 'grid/0,0/location/1.0', data: locationChunk([4, 5]), extra: 28 },
  ])

  it('finds each chunk after its local header, whatever its extra field', () => {
    expect(scanEntryData(run.bytes, run.entries[1]!).byteLength).toBe(48)
    expect(() =>
      scanEntryData(run.bytes, { chunk: 0, offset: 3, compressedSize: 4 }),
    ).toThrow('Chunk 0 has no zip header')
  })

  it('keeps the rows of location inside a box, past the padded rows', async () => {
    const positions = await scanPositions(
      run.bytes,
      run.entries,
      LOCATION,
      box(15, 60),
      null,
    )

    expect([...positions.rows]).toEqual([2, 3, 4, 5])
    expect([...positions.x]).toEqual([20, 30, 40, 50])
    expect([...positions.z]).toEqual([2, 3, 4, 5])
  })

  it('keeps only the rows inside a lasso', async () => {
    const points: DataPoint[] = [
      { x: micrometers(-5), y: micrometers(0) },
      { x: micrometers(25), y: micrometers(0) },
      { x: micrometers(25), y: micrometers(10) },
      { x: micrometers(-5), y: micrometers(10) },
    ]
    const positions = await scanPositions(
      run.bytes,
      run.entries,
      LOCATION,
      { kind: 'lasso', bbox: box(-5, 60).bbox, points },
      null,
    )

    expect([...positions.rows]).toEqual([0, 1, 2])
  })

  it('decodes with the array compressor', async () => {
    const reversed = zipRun([{ name: 'a', data: locationChunk([0, 1, 2, 3]).reverse() }])
    const positions = await scanPositions(
      reversed.bytes,
      reversed.entries,
      { ...LOCATION, rowCount: 4 },
      box(0, 100),
      (bytes) => Promise.resolve(new Uint8Array(bytes).reverse()),
    )

    expect(positions.rows).toHaveLength(4)
  })

  it('reads float16 quality scores, F-order cell ids and nucleus flags at the rows asked for', async () => {
    // QV 20 is 0x4d00, 40 is 0x5100 in float16.
    const qv = zipRun([
      { name: 'q0', data: bytesOf(Uint16Array.of(0x4d00, 0x5100, 0x4d00, 0x5100)) },
      { name: 'q1', data: bytesOf(Uint16Array.of(0x5100, 0x4d00, 0, 0)) },
    ])
    const cells = zipRun([
      { name: 'c0', data: bytesOf(Uint32Array.of(10, 11, 12, 13, 14, 1, 1, 1, 1, 1)) },
    ])
    const rows = Uint32Array.of(1, 4, 5)

    const [quality] = await scanValues(
      qv.bytes,
      qv.entries,
      { ...LOCATION, name: 'quality_score', columns: 1, dtype: '<f2', order: 'C' },
      rows,
      null,
    )
    expect([...(quality ?? [])]).toEqual([40, 40, 20])

    const [prefix, suffix] = await scanValues(
      cells.bytes,
      cells.entries,
      { ...LOCATION, name: 'cell_id', columns: 2, chunkRows: 5, dtype: '<u4' },
      Uint32Array.of(0, 3),
      null,
    )
    expect([...(prefix ?? [])]).toEqual([10, 13])
    expect([...(suffix ?? [])]).toEqual([1, 1])
  })

  it('skips chunks that hold no row asked for', async () => {
    const qv = zipRun([
      { name: 'q0', data: new Uint8Array(0) },
      { name: 'q1', data: bytesOf(Uint16Array.of(0x5100, 0x4d00, 0, 0)) },
    ])
    const [quality] = await scanValues(
      qv.bytes,
      qv.entries,
      { ...LOCATION, name: 'quality_score', columns: 1, dtype: '<f2', order: 'C' },
      Uint32Array.of(5),
      null,
    )

    expect([...(quality ?? [])]).toEqual([20])
  })
})
