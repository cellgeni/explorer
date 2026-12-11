import { globals, ImageFileDirectory } from 'geotiff'

// The IFDs of an NDPI over 4 GiB (plan 19). Hamamatsu keeps classic TIFF
// entries rather than BigTIFF ones, and stores the upper 32 bits elsewhere,
// as tifffile reads them: the header's first-IFD offset and each IFD's
// next-IFD offset are 8 bytes, and each next-IFD offset is followed by the
// upper 32 bits of every entry's value field (offsets to tag data, and single
// LONG values such as StripOffsets). Below 4 GiB every upper half is zero, so
// this reads a smaller NDPI as well. The directories are geotiff's own, with
// values as geotiff gives them, so the NDPI reader reads them as any other.

export interface NdpiDirectorySource {
  fetch(
    slices: readonly { readonly offset: number; readonly length: number }[],
    signal?: AbortSignal,
  ): Promise<ArrayBufferLike[]>
}

const ENTRY_BYTES = 12
const FIRST_READ_BYTES = 4096
// Tag data up to this size is read with the IFD, as geotiff reads the tags it
// needs at once; larger arrays (McuStarts) when first asked for.
const ACTUALIZED_MAX_BYTES = 1024

// TIFF field types (TIFF 6.0 section 2) and their sizes.
const TYPE_SIZES: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
}
const LONG = 4
const IFD = 13

type FieldValue = number | string | ArrayLike<number>

interface RawEntry {
  readonly tag: number
  readonly type: number
  readonly count: number
  // The value field's 4 bytes, as stored.
  readonly field: Uint8Array
  readonly high: number
}

// Where each directory read here starts.
const directoryOffsets = new WeakMap<ImageFileDirectory, number>()

export function ndpiDirectoryOffset(directory: ImageFileDirectory): number | undefined {
  return directoryOffsets.get(directory)
}

export class NdpiDirectoryError extends Error {
  override readonly name = 'NdpiDirectoryError'
}

// The directory at `offset`, and the offset of the next one (0 for none).
export async function readNdpiDirectory(
  source: NdpiDirectorySource,
  offset: number,
  littleEndian: boolean,
  signal?: AbortSignal,
): Promise<ImageFileDirectory> {
  let bytes = await fetchBytes(source, offset, FIRST_READ_BYTES, signal)

  if (bytes.byteLength < 2) {
    throw new NdpiDirectoryError(`The NDPI has no IFD at byte ${offset.toString()}.`)
  }

  const entries = view(bytes).getUint16(0, littleEndian)
  const size = 2 + entries * ENTRY_BYTES + 8 + entries * 4

  if (bytes.byteLength < size) {
    bytes = await fetchBytes(source, offset, size, signal)

    if (bytes.byteLength < size) {
      throw new NdpiDirectoryError(
        `The NDPI's IFD at byte ${offset.toString()} ends past the file.`,
      )
    }
  }

  const data = view(bytes)
  const nextOffset = wide(
    data.getUint32(2 + entries * ENTRY_BYTES, littleEndian),
    data.getUint32(2 + entries * ENTRY_BYTES + 4, littleEndian),
  )
  const raw: RawEntry[] = Array.from({ length: entries }, (_, index) => {
    const start = 2 + index * ENTRY_BYTES

    return {
      tag: data.getUint16(start, littleEndian),
      type: data.getUint16(start + 2, littleEndian),
      count: data.getUint32(start + 4, littleEndian),
      field: bytes.subarray(start + 8, start + 12),
      high: data.getUint32(2 + entries * ENTRY_BYTES + 8 + index * 4, littleEndian),
    }
  })
  const actualized = new Map<number, FieldValue>()
  const deferred = new Map<number, () => Promise<FieldValue>>()
  const toRead: { readonly entry: RawEntry; readonly offset: number }[] = []

  for (const entry of raw) {
    const typeSize = TYPE_SIZES[entry.type]

    if (typeSize === undefined) {
      continue
    }

    const length = typeSize * entry.count

    if (length <= 4) {
      const value = decodeValues(
        entry.field,
        entry.type,
        entry.count,
        entry.tag,
        littleEndian,
      )
      // A single LONG keeps its upper half beside the value field. A tag
      // geotiff keeps as an array (StripOffsets) stays one, of a width that
      // holds the whole offset.
      if (
        (entry.type === LONG || entry.type === IFD) &&
        entry.count === 1 &&
        entry.high !== 0
      ) {
        const full = wide(view(entry.field).getUint32(0, littleEndian), entry.high)
        actualized.set(entry.tag, isArrayTag(entry.tag) ? Float64Array.of(full) : full)
      } else {
        actualized.set(entry.tag, value)
      }
      continue
    }

    const dataOffset = wide(view(entry.field).getUint32(0, littleEndian), entry.high)

    if (length <= ACTUALIZED_MAX_BYTES) {
      toRead.push({ entry, offset: dataOffset })
    } else {
      deferred.set(entry.tag, async () =>
        decodeValues(
          await fetchBytes(source, dataOffset, length, undefined, true),
          entry.type,
          entry.count,
          entry.tag,
          littleEndian,
        ),
      )
    }
  }

  if (toRead.length > 0) {
    const read = await source.fetch(
      toRead.map(({ entry, offset: dataOffset }) => ({
        offset: dataOffset,
        length: (TYPE_SIZES[entry.type] ?? 1) * entry.count,
      })),
      signal,
    )

    toRead.forEach(({ entry }, index) => {
      const buffer = read[index]

      if (buffer !== undefined) {
        actualized.set(
          entry.tag,
          decodeValues(
            new Uint8Array(buffer),
            entry.type,
            entry.count,
            entry.tag,
            littleEndian,
          ),
        )
      }
    })
  }

  const directory = new ImageFileDirectory(
    actualized as Map<string | number, number | string | (number | string)[]>,
    deferred,
    new Map(),
    nextOffset,
  )
  directoryOffsets.set(directory, offset)
  return directory
}

// Every directory from `firstOffset`, until a next offset of 0, one seen
// before, `maxIfds`, or `isLast` says so.
export async function readNdpiDirectoryChain(
  source: NdpiDirectorySource,
  firstOffset: number,
  littleEndian: boolean,
  options: {
    readonly maxIfds: number
    readonly isLast?: (directory: ImageFileDirectory, index: number) => Promise<boolean>
  },
): Promise<readonly ImageFileDirectory[]> {
  const directories: ImageFileDirectory[] = []
  const seen = new Set<number>()
  let offset = firstOffset

  while (offset !== 0 && !seen.has(offset) && directories.length < options.maxIfds) {
    seen.add(offset)
    const directory = await readNdpiDirectory(source, offset, littleEndian)
    directories.push(directory)

    if (
      options.isLast !== undefined &&
      (await options.isLast(directory, directories.length - 1))
    ) {
      break
    }

    offset = directory.nextIFDByteOffset
  }

  return directories
}

// McuStarts with McuStartsHighBytes: each restart interval's offset in full.
export function combineNdpiMcuStarts(
  low: ArrayLike<number>,
  high: ArrayLike<number> | undefined,
): ArrayLike<number> {
  if (high === undefined) {
    return low
  }

  if (high.length !== low.length) {
    throw new NdpiDirectoryError(
      `The NDPI lists ${low.length.toString()} restart intervals but ${high.length.toString()} upper halves of their offsets.`,
    )
  }

  const starts = new Float64Array(low.length)

  for (let index = 0; index < low.length; index += 1) {
    starts[index] = wide(low[index] ?? 0, high[index] ?? 0)
  }

  return starts
}

function wide(low: number, high: number): number {
  return high * 2 ** 32 + low
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

async function fetchBytes(
  source: NdpiDirectorySource,
  offset: number,
  length: number,
  signal?: AbortSignal,
  exact = false,
): Promise<Uint8Array> {
  const [buffer] = await source.fetch([{ offset, length }], signal)
  const bytes = new Uint8Array(buffer ?? new ArrayBuffer(0))

  if (exact && bytes.byteLength < length) {
    throw new NdpiDirectoryError(
      `The NDPI's tag data at byte ${offset.toString()} ends past the file.`,
    )
  }

  return bytes
}

// A field's values as geotiff gives them: text as a string, one value of a
// tag geotiff does not keep as an array as a number, and otherwise a typed
// array (rationals as numerator, denominator pairs).
function decodeValues(
  bytes: Uint8Array,
  type: number,
  count: number,
  tag: number,
  littleEndian: boolean,
): FieldValue {
  const data = view(bytes)

  if (type === 2) {
    return new TextDecoder('utf-8').decode(bytes.subarray(0, count))
  }

  const rational = type === 5 || type === 10
  const values = arrayFor(type, rational ? count * 2 : count)
  const size = rational ? 4 : (TYPE_SIZES[type] ?? 1)

  for (let index = 0; index < values.length; index += 1) {
    values[index] = read(data, type, index * size, littleEndian)
  }

  return count === 1 && !isArrayTag(tag) && !rational ? (values[0] ?? 0) : values
}

function isArrayTag(tag: number): boolean {
  return globals.tagDefinitions[tag]?.isArray === true
}

function arrayFor(type: number, length: number) {
  switch (type) {
    case 1:
    case 7:
      return new Uint8Array(length)
    case 6:
      return new Int8Array(length)
    case 3:
      return new Uint16Array(length)
    case 8:
      return new Int16Array(length)
    case 4:
    case 5:
    case 13:
      return new Uint32Array(length)
    case 9:
    case 10:
      return new Int32Array(length)
    case 11:
      return new Float32Array(length)
    default:
      return new Float64Array(length)
  }
}

function read(
  data: DataView,
  type: number,
  offset: number,
  littleEndian: boolean,
): number {
  switch (type) {
    case 1:
    case 7:
      return data.getUint8(offset)
    case 6:
      return data.getInt8(offset)
    case 3:
      return data.getUint16(offset, littleEndian)
    case 8:
      return data.getInt16(offset, littleEndian)
    case 4:
    case 5:
    case 13:
      return data.getUint32(offset, littleEndian)
    case 9:
    case 10:
      return data.getInt32(offset, littleEndian)
    case 11:
      return data.getFloat32(offset, littleEndian)
    default:
      return data.getFloat64(offset, littleEndian)
  }
}
