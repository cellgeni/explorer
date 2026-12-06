import { roiSelectionContains, type RoiSelection } from '../data/roiSelection'
import { micrometers } from '../data/coords'
import { halfFloatToNumber } from '../datasets/ateraFormat'
import type {
  AteraScanArray,
  AteraScanColumn,
  AteraScanEntry,
  AteraScanPositions,
} from './ateraScanMessages'

// The Atera transcript scan's work on a run of chunk files (see
// src/datasets/ateraTranscriptScan.ts): each file is found in the run's bytes
// from its zip local header, decoded with the array's compressor, and only
// the rows the selection needs are kept. Zarr v2 writes every chunk at its
// full size, so the last chunk's rows past the array's end are skipped.

export type ChunkDecoder = (bytes: Uint8Array) => Promise<Uint8Array>

const LOCAL_HEADER_SIGNATURE = 0x04034b50
const LOCAL_HEADER_SIZE = 30

// A stored entry's data in the run's bytes, after its local header, whose
// extra field may differ in length from the central directory's.
export function scanEntryData(bytes: Uint8Array, entry: AteraScanEntry): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const { offset, compressedSize } = entry

  if (
    offset + LOCAL_HEADER_SIZE > bytes.byteLength ||
    view.getUint32(offset, true) !== LOCAL_HEADER_SIGNATURE
  ) {
    throw new Error(
      `Chunk ${entry.chunk.toLocaleString('en')} has no zip header where the zip's directory puts it.`,
    )
  }

  const start =
    offset +
    LOCAL_HEADER_SIZE +
    view.getUint16(offset + 26, true) +
    view.getUint16(offset + 28, true)

  if (start + compressedSize > bytes.byteLength) {
    throw new Error(`Chunk ${entry.chunk.toLocaleString('en')} runs past the bytes read.`)
  }

  return bytes.subarray(start, start + compressedSize)
}

// A chunk's elements, `chunkRows * columns` of them, as numbers.
export async function decodeScanChunk(
  data: Uint8Array,
  array: AteraScanArray,
  decode: ChunkDecoder | null,
): Promise<ArrayLike<number>> {
  const raw = decode === null ? data : await decode(data)
  const { kind, size } = scanDtype(array.dtype)
  const length = array.chunkRows * array.columns

  if (raw.byteLength < length * size) {
    throw new Error(
      `A ${array.name} chunk decoded to ${raw.byteLength.toLocaleString('en')} bytes, short of ${(length * size).toLocaleString('en')}.`,
    )
  }

  // Typed arrays need their element alignment.
  const aligned =
    raw.byteOffset % size === 0 ? raw : new Uint8Array(raw.subarray(0, length * size))
  const { buffer, byteOffset } = aligned

  switch (kind) {
    case 'f4':
      return new Float32Array(buffer, byteOffset, length)
    case 'f8':
      return new Float64Array(buffer, byteOffset, length)
    case 'f2': {
      const bits = new Uint16Array(buffer, byteOffset, length)
      const values = new Float32Array(length)
      for (let index = 0; index < length; index += 1) {
        values[index] = halfFloatToNumber(bits[index] ?? 0)
      }
      return values
    }
    case 'u1':
      return new Uint8Array(buffer, byteOffset, length)
    case 'u2':
      return new Uint16Array(buffer, byteOffset, length)
    case 'u4':
      return new Uint32Array(buffer, byteOffset, length)
    case 'i1':
      return new Int8Array(buffer, byteOffset, length)
    case 'i2':
      return new Int16Array(buffer, byteOffset, length)
    case 'i4':
      return new Int32Array(buffer, byteOffset, length)
  }
}

type ScanDtypeKind = 'f2' | 'f4' | 'f8' | 'u1' | 'u2' | 'u4' | 'i1' | 'i2' | 'i4'

const DTYPE_SIZES: Readonly<Record<ScanDtypeKind, number>> = {
  f2: 2,
  f4: 4,
  f8: 8,
  u1: 1,
  u2: 2,
  u4: 4,
  i1: 1,
  i2: 2,
  i4: 4,
}

export function scanDtype(dtype: string): {
  readonly kind: ScanDtypeKind
  readonly size: number
} {
  const match = /^([<|])([fui][1248])$/.exec(dtype)
  const kind = match?.[2]

  if (kind === undefined || !(kind in DTYPE_SIZES)) {
    throw new Error(`The transcript scan cannot read ${dtype} arrays.`)
  }

  return { kind: kind as ScanDtypeKind, size: DTYPE_SIZES[kind as ScanDtypeKind] }
}

// Where a chunk's element is, in the array's order.
function elementIndex(array: AteraScanArray, row: number, column: number): number {
  return array.order === 'F'
    ? column * array.chunkRows + row
    : row * array.columns + column
}

function rowsInChunk(array: AteraScanArray, chunk: number): number {
  return Math.max(0, Math.min(array.chunkRows, array.rowCount - chunk * array.chunkRows))
}

// The rows of `location` (x, y, z in micrometres) inside the selection.
export async function scanPositions(
  bytes: Uint8Array,
  entries: readonly AteraScanEntry[],
  array: AteraScanArray,
  selection: RoiSelection,
  decode: ChunkDecoder | null,
): Promise<AteraScanPositions> {
  if (array.columns < 3) {
    throw new Error(
      `${array.name} has ${array.columns.toLocaleString('en')} columns, not x, y and z.`,
    )
  }

  const { minX, minY, maxX, maxY } = selection.bbox
  const lasso = selection.kind === 'lasso'
  const rows: number[] = []
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []

  for (const entry of entries) {
    const values = await decodeScanChunk(scanEntryData(bytes, entry), array, decode)
    const first = entry.chunk * array.chunkRows
    const count = rowsInChunk(array, entry.chunk)

    for (let row = 0; row < count; row += 1) {
      const x = values[elementIndex(array, row, 0)] ?? Number.NaN
      const y = values[elementIndex(array, row, 1)] ?? Number.NaN

      if (
        x < minX ||
        x > maxX ||
        y < minY ||
        y > maxY ||
        Number.isNaN(x) ||
        Number.isNaN(y) ||
        (lasso &&
          !roiSelectionContains(selection, { x: micrometers(x), y: micrometers(y) }))
      ) {
        continue
      }

      rows.push(first + row)
      xs.push(x)
      ys.push(y)
      zs.push(values[elementIndex(array, row, 2)] ?? Number.NaN)
    }
  }

  return {
    rows: Uint32Array.from(rows),
    x: Float32Array.from(xs),
    y: Float32Array.from(ys),
    z: Float32Array.from(zs),
  }
}

// Each column's values at `rows` (ascending, all within the run's chunks).
export async function scanValues(
  bytes: Uint8Array,
  entries: readonly AteraScanEntry[],
  array: AteraScanArray,
  rows: Uint32Array,
  decode: ChunkDecoder | null,
): Promise<AteraScanColumn[]> {
  const { kind } = scanDtype(array.dtype)
  const columns: AteraScanColumn[] = Array.from({ length: array.columns }, () =>
    kind === 'u4'
      ? new Uint32Array(rows.length)
      : kind === 'u1'
        ? new Uint8Array(rows.length)
        : new Float32Array(rows.length),
  )
  let next = 0

  for (const entry of entries) {
    const first = entry.chunk * array.chunkRows
    const end = first + rowsInChunk(array, entry.chunk)
    let index = lowerBound(rows, first, next)

    if (index >= rows.length || (rows[index] ?? end) >= end) {
      next = index
      continue
    }

    const values = await decodeScanChunk(scanEntryData(bytes, entry), array, decode)

    for (; index < rows.length; index += 1) {
      const row = rows[index] ?? end
      if (row >= end) break

      for (let column = 0; column < array.columns; column += 1) {
        const target = columns[column]
        if (target !== undefined) {
          target[index] = values[elementIndex(array, row - first, column)] ?? 0
        }
      }
    }

    next = index
  }

  return columns
}

// The first index at or after `from` whose row is at least `row`.
function lowerBound(rows: Uint32Array, row: number, from: number): number {
  let low = from
  let high = rows.length

  while (low < high) {
    const middle = (low + high) >>> 1
    if ((rows[middle] ?? 0) < row) low = middle + 1
    else high = middle
  }

  return low
}
