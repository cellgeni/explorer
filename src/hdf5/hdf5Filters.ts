// Decodes a stored HDF5 chunk through its filter pipeline: deflate, shuffle,
// Fletcher-32 and scale-offset on integers, the filters BigDataViewer writers
// use, and the Zstandard plugin filter. Runs in the Zarr decode workers (see
// src/bdv/bdvChunkCodec.ts) as well as on the main thread for small datasets.
import { unzlibSync } from 'fflate'
import { decompress as decompressZstd } from 'fzstd'
import {
  FILTER_DEFLATE,
  FILTER_FLETCHER32,
  FILTER_NBIT,
  FILTER_SCALEOFFSET,
  FILTER_SHUFFLE,
  FILTER_SZIP,
  FILTER_ZSTD,
} from './hdf5Format'

export interface Hdf5FilterSpec {
  readonly id: number
  readonly name?: string
  readonly clientData: readonly number[]
}

export interface Hdf5ChunkDecodeOptions {
  // In pipeline order: the order the writer applied them.
  readonly filters: readonly Hdf5FilterSpec[]
  // Bit i set: filter i was skipped for this chunk.
  readonly filterMask: number
  readonly elementSize: number
  // Elements in a whole chunk.
  readonly elements: number
}

export class Hdf5FilterError extends Error {
  override readonly name = 'Hdf5FilterError'
}

// The chunk's bytes in the dataset's byte order.
export function decodeHdf5Chunk(
  stored: Uint8Array,
  options: Hdf5ChunkDecodeOptions,
): Uint8Array {
  let bytes = stored

  for (let index = options.filters.length - 1; index >= 0; index -= 1) {
    if ((options.filterMask & (1 << index)) !== 0) {
      continue
    }

    const filter = options.filters[index]

    if (filter === undefined) {
      continue
    }

    switch (filter.id) {
      case FILTER_DEFLATE:
        bytes = unzlibSync(bytes)
        break
      case FILTER_SHUFFLE:
        bytes = unshuffle(bytes, filter.clientData[0] ?? options.elementSize)
        break
      case FILTER_FLETCHER32:
        bytes = bytes.subarray(0, Math.max(0, bytes.byteLength - 4))
        break
      case FILTER_SCALEOFFSET:
        bytes = decodeScaleOffset(bytes, filter.clientData)
        break
      case FILTER_ZSTD:
        bytes = decompressZstd(bytes)
        break
      default:
        throw new Hdf5FilterError(
          `HDF5 ${hdf5FilterName(filter)} chunks cannot be decoded.`,
        )
    }
  }

  return bytes
}

export function hdf5FilterName(filter: Pick<Hdf5FilterSpec, 'id' | 'name'>): string {
  switch (filter.id) {
    case FILTER_DEFLATE:
      return 'deflate'
    case FILTER_SHUFFLE:
      return 'shuffle'
    case FILTER_FLETCHER32:
      return 'Fletcher-32'
    case FILTER_SZIP:
      return 'SZIP'
    case FILTER_NBIT:
      return 'N-bit'
    case FILTER_SCALEOFFSET:
      return 'scale-offset'
    case 32000:
      return 'LZF'
    case 32001:
      return 'Blosc'
    case 32004:
      return 'LZ4'
    case 32008:
      return 'Bitshuffle'
    case FILTER_ZSTD:
      return 'Zstandard'
    default:
      return filter.name === undefined || filter.name === ''
        ? `filter ${filter.id.toString()}`
        : `${filter.name} (filter ${filter.id.toString()})`
  }
}

// The shuffle filter stores the first byte of every element, then the second,
// and so on; bytes past the last whole element stay at the end.
export function unshuffle(bytes: Uint8Array, elementSize: number): Uint8Array {
  if (elementSize <= 1) {
    return bytes
  }

  const count = Math.floor(bytes.byteLength / elementSize)
  const output = new Uint8Array(bytes.byteLength)

  for (let byte = 0; byte < elementSize; byte += 1) {
    const plane = byte * count

    for (let element = 0; element < count; element += 1) {
      output[element * elementSize + byte] = bytes[plane + element] ?? 0
    }
  }

  output.set(bytes.subarray(count * elementSize), count * elementSize)
  return output
}

// Client data of the scale-offset filter, as H5Z__set_local_scaleoffset sets it.
const SCALEOFFSET_SCALE_TYPE = 0
const SCALEOFFSET_ELEMENTS = 2
const SCALEOFFSET_CLASS = 3
const SCALEOFFSET_SIZE = 4
const SCALEOFFSET_ORDER = 6
const SCALEOFFSET_FILL_DEFINED = 7
const SCALEOFFSET_FILL_VALUE = 8
const SCALEOFFSET_INTEGER = 2
// minbits (4 bytes), the size of minval (1 byte), minval (8 bytes) and 8
// bytes the library leaves unused come before the packed values.
const SCALEOFFSET_HEADER_BYTES = 21

// The scale-offset filter (H5Zscaleoffset.c) on integers: each value less the
// chunk's minimum, packed into `minbits` bits, most significant bit first;
// the largest such value stands for the fill value. Floating-point
// scale-offset (D- and E-scaling) is not decoded.
export function decodeScaleOffset(
  bytes: Uint8Array,
  clientData: readonly number[],
): Uint8Array {
  if (
    clientData[SCALEOFFSET_SCALE_TYPE] !== SCALEOFFSET_INTEGER ||
    clientData[SCALEOFFSET_CLASS] !== 0
  ) {
    throw new Hdf5FilterError(
      'HDF5 scale-offset chunks of floating-point values cannot be decoded.',
    )
  }

  const elements = clientData[SCALEOFFSET_ELEMENTS] ?? 0
  const size = clientData[SCALEOFFSET_SIZE] ?? 0
  const bigEndian = clientData[SCALEOFFSET_ORDER] === 1
  const fillDefined = clientData[SCALEOFFSET_FILL_DEFINED] === 1

  if (![1, 2, 4, 8].includes(size)) {
    throw new Hdf5FilterError(
      `HDF5 scale-offset chunks of ${size.toString()}-byte values cannot be decoded.`,
    )
  }

  if (bytes.byteLength < SCALEOFFSET_HEADER_BYTES) {
    throw new Hdf5FilterError('HDF5 scale-offset chunk ends inside its header.')
  }

  const minbits =
    (bytes[0] ?? 0) |
    ((bytes[1] ?? 0) << 8) |
    ((bytes[2] ?? 0) << 16) |
    ((bytes[3] ?? 0) * 2 ** 24)
  const minvalBytes = Math.min(8, bytes[4] ?? 8)
  let minval = 0n

  for (let index = minvalBytes - 1; index >= 0; index -= 1) {
    minval = (minval << 8n) | BigInt(bytes[5 + index] ?? 0)
  }

  const bits = size * 8
  const output = new Uint8Array(elements * size)

  // Values that needed every bit are stored as they were, in the writer's
  // (little-endian) order.
  if (minbits === bits) {
    output.set(
      bytes.subarray(
        SCALEOFFSET_HEADER_BYTES,
        SCALEOFFSET_HEADER_BYTES + output.byteLength,
      ),
    )
    return bigEndian ? swapBytes(output, size) : output
  }

  if (minbits > bits) {
    throw new Hdf5FilterError(
      'HDF5 scale-offset chunk has more bits per value than its type.',
    )
  }

  const fill = fillDefined ? scaleOffsetFillValue(clientData, size) : 0n
  const write = valueWriter(output, size, bigEndian)

  if (size === 8) {
    const modulus = 1n << 64n
    const marker = (1n << BigInt(minbits)) - 1n
    const reader = bitReader(bytes, SCALEOFFSET_HEADER_BYTES)

    for (let index = 0; index < elements; index += 1) {
      const packed = minbits === 0 ? 0n : reader.readBig(minbits)
      const value = fillDefined && packed === marker ? fill : (packed + minval) % modulus
      write.big(index, value)
    }

    return output
  }

  const modulus = 2 ** bits
  const offset = Number(minval % BigInt(modulus))
  const fillNumber = Number(fill % BigInt(modulus))
  const marker = 2 ** minbits - 1
  const reader = bitReader(bytes, SCALEOFFSET_HEADER_BYTES)

  for (let index = 0; index < elements; index += 1) {
    const packed = minbits === 0 ? 0 : reader.read(minbits)
    const value =
      fillDefined && packed === marker ? fillNumber : (packed + offset) % modulus
    write.number(index, value)
  }

  return output
}

// The fill value the writer stored in the client data, from index 8 on, as
// the native (little-endian) bytes of 32-bit values.
function scaleOffsetFillValue(clientData: readonly number[], size: number): bigint {
  let value = 0n

  for (let index = Math.ceil(size / 4) - 1; index >= 0; index -= 1) {
    value =
      (value << 32n) | BigInt((clientData[SCALEOFFSET_FILL_VALUE + index] ?? 0) >>> 0)
  }

  return value & ((1n << BigInt(size * 8)) - 1n)
}

function bitReader(bytes: Uint8Array, start: number) {
  let position = start * 8

  const read = (count: number): number => {
    let value = 0
    let remaining = count

    while (remaining > 0) {
      const byte = bytes[position >> 3] ?? 0
      const available = 8 - (position & 7)
      const take = Math.min(available, remaining)
      value = value * 2 ** take + ((byte >> (available - take)) & ((1 << take) - 1))
      remaining -= take
      position += take
    }

    return value
  }

  return {
    read,
    readBig(count: number): bigint {
      let value = 0n
      let remaining = count

      while (remaining > 0) {
        const take = Math.min(remaining, 32)
        value = (value << BigInt(take)) | BigInt(read(take))
        remaining -= take
      }

      return value
    },
  }
}

function valueWriter(output: Uint8Array, size: number, bigEndian: boolean) {
  const view = new DataView(output.buffer, output.byteOffset, output.byteLength)
  const little = !bigEndian

  return {
    number(index: number, value: number): void {
      const offset = index * size

      if (size === 1) {
        view.setUint8(offset, value)
      } else if (size === 2) {
        view.setUint16(offset, value, little)
      } else {
        view.setUint32(offset, value, little)
      }
    },
    big(index: number, value: bigint): void {
      view.setBigUint64(index * size, value, little)
    },
  }
}

export function swapBytes(bytes: Uint8Array, elementSize: number): Uint8Array {
  if (elementSize <= 1) {
    return bytes
  }

  const output = new Uint8Array(bytes.byteLength)

  for (let start = 0; start + elementSize <= bytes.byteLength; start += elementSize) {
    for (let byte = 0; byte < elementSize; byte += 1) {
      output[start + byte] = bytes[start + elementSize - 1 - byte] ?? 0
    }
  }

  return output
}
