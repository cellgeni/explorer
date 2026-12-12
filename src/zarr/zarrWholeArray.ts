import * as zarr from 'zarrita'

type NumericChunkData =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array

// Reads a whole array of one or more dimensions, as
// `zarr.get(array, [null, ...])` does. zarrita copies
// each chunk into the result one innermost row at a time, about 100 ns a row
// on the main thread: 150 ms for the Xenium matrix's [cells, 2] cell IDs.
// When every chunk spans all axes but the first, the result is the chunks'
// rows end to end, so each chunk is copied in one go instead.
export async function getWholeArray<D extends zarr.DataType, Store extends zarr.Readable>(
  array: zarr.Array<D, Store>,
): Promise<zarr.Chunk<D>> {
  const { shape, chunks } = array
  const zarritaCopy = () =>
    zarr.get(
      array,
      shape.map(() => null),
    )
  const rows = shape[0] ?? 0
  const chunkRows = chunks[0] ?? 0
  const spansTrailingAxes = chunks.every(
    (size, axis) => axis === 0 || size === shape[axis],
  )

  if (shape.length < 2 || rows === 0 || chunkRows <= 0 || !spansTrailingAxes) {
    return zarritaCopy()
  }

  const trailing = shape.slice(1)
  const rowSize = trailing.reduce((size, axis) => size * axis, 1)
  const decoded = await Promise.all(
    Array.from({ length: Math.ceil(rows / chunkRows) }, (_value, index) =>
      array.getChunk([index, ...trailing.map(() => 0)]),
    ),
  )
  const parts: NumericChunkData[] = []

  for (const chunk of decoded) {
    // Strings, booleans and column-major chunks take zarrita's own copy.
    if (!isNumericChunkData(chunk.data) || !isRowMajor(chunk.shape, chunk.stride)) {
      return zarritaCopy()
    }

    parts.push(chunk.data)
  }

  const data = emptyLike(parts[0] ?? new Uint8Array(0), rows * rowSize)
  const bytes = new Uint8Array(data.buffer)
  const rowBytes = rowSize * data.BYTES_PER_ELEMENT

  parts.forEach((part, index) => {
    const partRows = Math.min(chunkRows, rows - index * chunkRows)
    bytes.set(
      new Uint8Array(part.buffer, part.byteOffset, partRows * rowBytes),
      index * chunkRows * rowBytes,
    )
  })

  return {
    data: data as zarr.TypedArray<D>,
    shape: [...shape],
    stride: rowMajorStrides(shape),
  }
}

// Rows `start` to `end` of an array of two or more dimensions, all of each row
// or, with `column`, one column of a 2D array, as `zarr.get(array,
// [zarr.slice(start, end), null])` and `[zarr.slice(start, end), column]` do.
// When every chunk spans all axes but the first, each chunk's rows are copied
// in one go, or picked out in one loop, rather than zarrita's one innermost
// row at a time: one column of 1M rows of 50 took 244-378 ms with zarrita's
// copy and 16-93 ms with a loop (Node, decoded chunks). A 2D array stored
// column-major (as Atera's transcript locations are) is read through its
// strides and given column-major, as zarrita gives it. Anything else takes
// zarrita's own copy.
export async function getRows<D extends zarr.DataType, Store extends zarr.Readable>(
  array: zarr.Array<D, Store>,
  start: number,
  end: number,
  column: number | null = null,
): Promise<zarr.Chunk<D>> {
  const { shape, chunks } = array
  const zarritaCopy = () =>
    zarr.get(array, [
      zarr.slice(start, end),
      ...shape.slice(1).map((_size, axis) => (axis === 0 ? column : null)),
    ])
  const rows = shape[0] ?? 0
  const chunkRows = chunks[0] ?? 0
  const first = Math.max(0, Math.min(rows, start))
  const last = Math.max(first, Math.min(rows, end))
  const trailing = shape.slice(1)
  const rowSize = trailing.reduce((size, axis) => size * axis, 1)
  const spansTrailingAxes = chunks.every(
    (size, axis) => axis === 0 || size === shape[axis],
  )

  // Checked before any chunk is read, so that zarrita does not read them again.
  if (
    shape.length < 2 ||
    chunkRows <= 0 ||
    last === first ||
    !spansTrailingAxes ||
    !NUMERIC_DATA_TYPES.has(array.dtype) ||
    (column !== null &&
      (shape.length !== 2 ||
        !Number.isInteger(column) ||
        column < 0 ||
        column >= rowSize))
  ) {
    return zarritaCopy()
  }

  const firstChunk = Math.floor(first / chunkRows)
  const decoded = await Promise.all(
    Array.from({ length: Math.floor((last - 1) / chunkRows) - firstChunk + 1 }, (_v, i) =>
      array.getChunk([firstChunk + i, ...trailing.map(() => 0)]),
    ),
  )
  const parts: { readonly data: NumericChunkData; readonly stride: readonly number[] }[] =
    []

  for (const chunk of decoded) {
    if (
      !isNumericChunkData(chunk.data) ||
      !(isRowMajor(chunk.shape, chunk.stride) || shape.length === 2)
    ) {
      return zarritaCopy()
    }

    parts.push({ data: chunk.data, stride: chunk.stride })
  }

  const count = last - first
  const columns = column === null ? rowSize : 1
  // zarrita gives a column-major array's rows column-major too.
  const columnMajor =
    column === null && shape.length === 2 && parts[0]?.stride[0] === 1 && rowSize > 1
  const data = emptyLike(parts[0]?.data ?? new Uint8Array(0), count * columns)
  const bytes = new Uint8Array(data.buffer)
  const elementBytes = data.BYTES_PER_ELEMENT

  parts.forEach(({ data: part, stride }, index) => {
    const chunkStart = (firstChunk + index) * chunkRows
    const from = Math.max(first, chunkStart) - chunkStart
    const to = Math.min(last, chunkStart + chunkRows) - chunkStart
    const offset = chunkStart + from - first
    const partBytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
    const rowStride = stride[0] ?? rowSize
    const columnStride = stride[1] ?? 1

    if (
      column === null &&
      rowStride === rowSize &&
      (shape.length > 2 || columnStride === 1)
    ) {
      bytes.set(
        partBytes.subarray(from * rowSize * elementBytes, to * rowSize * elementBytes),
        offset * rowSize * elementBytes,
      )
      return
    }

    const firstColumn = column ?? 0

    // A column-major chunk holds each column's rows end to end.
    if (rowStride === 1) {
      for (let col = 0; col < columns; col += 1) {
        const source = ((firstColumn + col) * columnStride + from) * elementBytes
        bytes.set(
          partBytes.subarray(source, source + (to - from) * elementBytes),
          (col * count + offset) * elementBytes,
        )
      }
      return
    }

    // One column of a row-major chunk: element by element.
    for (let row = from; row < to; row += 1) {
      for (let col = 0; col < columns; col += 1) {
        const source =
          (row * rowStride + (firstColumn + col) * columnStride) * elementBytes
        const target =
          (columnMajor
            ? col * count + offset + row - from
            : (offset + row - from) * columns + col) * elementBytes

        for (let byte = 0; byte < elementBytes; byte += 1) {
          bytes[target + byte] = partBytes[source + byte] ?? 0
        }
      }
    }
  })

  return {
    data: data as zarr.TypedArray<D>,
    shape: column === null ? [count, ...trailing] : [count],
    stride: columnMajor
      ? [1, count]
      : rowMajorStrides(column === null ? [count, ...trailing] : [count]),
  }
}

const NUMERIC_DATA_TYPES: ReadonlySet<string> = new Set([
  'int8',
  'int16',
  'int32',
  'int64',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'float32',
  'float64',
])

function isNumericChunkData(value: unknown): value is NumericChunkData {
  return (
    value instanceof Int8Array ||
    value instanceof Uint8Array ||
    value instanceof Int16Array ||
    value instanceof Uint16Array ||
    value instanceof Int32Array ||
    value instanceof Uint32Array ||
    value instanceof Float32Array ||
    value instanceof Float64Array ||
    value instanceof BigInt64Array ||
    value instanceof BigUint64Array
  )
}

function emptyLike(source: NumericChunkData, length: number): NumericChunkData {
  if (source instanceof Int8Array) return new Int8Array(length)
  if (source instanceof Uint8Array) return new Uint8Array(length)
  if (source instanceof Int16Array) return new Int16Array(length)
  if (source instanceof Uint16Array) return new Uint16Array(length)
  if (source instanceof Int32Array) return new Int32Array(length)
  if (source instanceof Uint32Array) return new Uint32Array(length)
  if (source instanceof Float32Array) return new Float32Array(length)
  if (source instanceof Float64Array) return new Float64Array(length)
  if (source instanceof BigInt64Array) return new BigInt64Array(length)
  return new BigUint64Array(length)
}

function isRowMajor(shape: readonly number[], stride: readonly number[]): boolean {
  return rowMajorStrides(shape).every((value, axis) => stride[axis] === value)
}

function rowMajorStrides(shape: readonly number[]): number[] {
  const strides = new Array<number>(shape.length)
  let size = 1

  for (let axis = shape.length - 1; axis >= 0; axis -= 1) {
    strides[axis] = size
    size *= shape[axis] ?? 1
  }

  return strides
}
