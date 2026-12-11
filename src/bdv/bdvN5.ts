// BigDataViewer datasets stored as N5 (plan 38, M3): the XML's image loader
// is `bdv.n5` or `bdv.n5.cloud`, naming a folder that holds
// `setup{S}/timepoint{T}/s{L}`, each level an N5 dataset. A level's
// `attributes.json` gives its `dimensions` and `blockSize` (x, y, z), its
// `dataType` and its `compression`; each block is a file of its own at
// `{x}/{y}/{z}` below the level, a big-endian header (mode, the number of
// dimensions, the block's size on each, x first, and for mode 1 its element
// count) then its samples, big-endian, x fastest, compressed. Blocks at the
// far edges are stored at their own, smaller size. As N5's specification and
// n5-zarr read it.
import { gunzipSync, unzlibSync } from 'fflate'
import { decompress as decompressZstd } from 'fzstd'

export interface BdvN5Compression {
  readonly type: string
  // Gzip blocks written as zlib streams instead.
  readonly useZlib?: boolean
}

export interface BdvN5Level {
  // z, y, x.
  readonly shape: readonly [number, number, number]
  readonly blockShape: readonly [number, number, number]
  readonly dataType: string
  readonly compression: BdvN5Compression
}

// The N5 compressions the viewer decodes.
const COMPRESSIONS = new Set(['raw', 'gzip', 'zstd'])

// Bytes per sample and the Zarr v2 dtype the decoded block is, little-endian.
const DATA_TYPES: Readonly<
  Record<string, { readonly dtype: string; readonly size: number }>
> = {
  uint8: { dtype: '|u1', size: 1 },
  int8: { dtype: '|i1', size: 1 },
  uint16: { dtype: '<u2', size: 2 },
  int16: { dtype: '<i2', size: 2 },
  uint32: { dtype: '<u4', size: 4 },
  int32: { dtype: '<i4', size: 4 },
  float32: { dtype: '<f4', size: 4 },
  float64: { dtype: '<f8', size: 8 },
}

export class BdvN5Error extends Error {
  override readonly name = 'BdvN5Error'
}

// A level's attributes; an error names what the viewer cannot read.
export function parseBdvN5Level(attributes: unknown, where: string): BdvN5Level {
  const record =
    typeof attributes === 'object' && attributes !== null
      ? (attributes as Record<string, unknown>)
      : {}
  const triple = (value: unknown): [number, number, number] | undefined =>
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((entry) => Number.isInteger(entry) && (entry as number) > 0)
      ? [value[2] as number, value[1] as number, value[0] as number]
      : undefined
  const shape = triple(record.dimensions)
  const blockShape = triple(record.blockSize)
  const dataType = typeof record.dataType === 'string' ? record.dataType : ''
  const compressionRecord =
    typeof record.compression === 'object' && record.compression !== null
      ? (record.compression as Record<string, unknown>)
      : { type: 'raw' }
  const type = typeof compressionRecord.type === 'string' ? compressionRecord.type : ''

  if (shape === undefined || blockShape === undefined) {
    throw new BdvN5Error(
      `The N5 dataset ${where} has no three-dimensional dimensions and block size.`,
    )
  }

  if (DATA_TYPES[dataType] === undefined) {
    throw new BdvN5Error(
      `The N5 dataset ${where} stores ${dataType || 'unnamed'} samples; 8-, 16- and 32-bit integers and 32- and 64-bit floats can be read.`,
    )
  }

  if (!COMPRESSIONS.has(type)) {
    throw new BdvN5Error(
      `The N5 dataset ${where} is compressed with ${type || 'an unnamed method'}; raw, gzip and zstd blocks can be read.`,
    )
  }

  return {
    shape,
    blockShape,
    dataType,
    compression: {
      type,
      ...(compressionRecord.useZlib === true ? { useZlib: true } : {}),
    },
  }
}

export function bdvN5DataType(dataType: string): {
  readonly dtype: string
  readonly size: number
} {
  const known = DATA_TYPES[dataType]

  if (known === undefined) {
    throw new BdvN5Error(`N5 samples of type ${dataType} cannot be read.`)
  }

  return known
}

// Where a level's block is, below the N5 folder.
export function bdvN5BlockPath(
  setup: number,
  timepoint: number,
  level: number,
  block: readonly [number, number, number],
): string {
  const [z, y, x] = block
  return `setup${setup.toString()}/timepoint${timepoint.toString()}/s${level.toString()}/${x.toString()}/${y.toString()}/${z.toString()}`
}

// A block's file as the full block (z, y, x), little-endian, zeros past the
// size it was stored at.
export function decodeBdvN5Block(
  bytes: Uint8Array,
  options: {
    readonly blockShape: readonly [number, number, number]
    readonly elementSize: number
    readonly compression: BdvN5Compression
  },
): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes.byteLength < 4) {
    throw new BdvN5Error('An N5 block is cut short.')
  }

  const mode = view.getUint16(0)
  const dimensions = view.getUint16(2)
  let offset = 4 + 4 * dimensions

  if (mode > 1 || dimensions !== 3 || bytes.byteLength < offset + (mode === 1 ? 4 : 0)) {
    throw new BdvN5Error(
      `An N5 block of mode ${mode.toString()} with ${dimensions.toString()} dimensions cannot be read; the viewer reads three-dimensional blocks of samples.`,
    )
  }

  const stored = [view.getUint32(4), view.getUint32(8), view.getUint32(12)] as const
  const count = mode === 1 ? view.getUint32(offset) : stored[0] * stored[1] * stored[2]

  if (mode === 1) {
    offset += 4
  }

  const payload = bytes.subarray(offset)
  const { elementSize, compression } = options
  const samples =
    compression.type === 'zstd'
      ? decompressZstd(payload)
      : compression.type === 'gzip'
        ? compression.useZlib === true
          ? unzlibSync(payload)
          : gunzipSync(payload)
        : payload

  if (samples.byteLength < count * elementSize) {
    throw new BdvN5Error(
      `An N5 block holds ${samples.byteLength.toString()} bytes, fewer than its ${count.toString()} samples take.`,
    )
  }

  const [depth, height, width] = options.blockShape
  const output = new Uint8Array(depth * height * width * elementSize)
  const [storedWidth, storedHeight, storedDepth] = stored
  const rowBytes = Math.min(storedWidth, width) * elementSize

  for (let z = 0; z < Math.min(storedDepth, depth); z += 1) {
    for (let y = 0; y < Math.min(storedHeight, height); y += 1) {
      const source = (z * storedHeight + y) * storedWidth * elementSize
      const target = (z * height + y) * width * elementSize

      for (let byte = 0; byte < rowBytes; byte += elementSize) {
        // Big-endian to little-endian, sample by sample.
        for (let index = 0; index < elementSize; index += 1) {
          output[target + byte + index] =
            samples[source + byte + elementSize - 1 - index] ?? 0
        }
      }
    }
  }

  return output
}

// A block as the store hands it to the decode workers: a little-endian
// magic, the block's compression (as setups and time points may differ),
// then its file.
const ENVELOPE_MAGIC = 0x31354e42 // "BN51"
const COMPRESSION_CODES: readonly BdvN5Compression[] = [
  { type: 'raw' },
  { type: 'gzip' },
  { type: 'gzip', useZlib: true },
  { type: 'zstd' },
]

export function encodeBdvN5Envelope(
  compression: BdvN5Compression,
  block: Uint8Array,
): Uint8Array {
  const code = COMPRESSION_CODES.findIndex(
    (candidate) =>
      candidate.type === compression.type &&
      (candidate.useZlib === true) === (compression.useZlib === true),
  )

  if (code < 0) {
    throw new BdvN5Error(`N5 blocks compressed with ${compression.type} cannot be read.`)
  }

  const envelope = new Uint8Array(5 + block.byteLength)
  new DataView(envelope.buffer).setUint32(0, ENVELOPE_MAGIC, true)
  envelope[4] = code
  envelope.set(block, 5)
  return envelope
}

export function decodeBdvN5Envelope(
  bytes: Uint8Array,
  options: {
    readonly blockShape: readonly [number, number, number]
    readonly elementSize: number
  },
): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const compression = COMPRESSION_CODES[bytes[4] ?? -1]

  if (
    bytes.byteLength < 5 ||
    view.getUint32(0, true) !== ENVELOPE_MAGIC ||
    compression === undefined
  ) {
    throw new BdvN5Error('Not a BigDataViewer N5 block.')
  }

  return decodeBdvN5Block(bytes.subarray(5), { ...options, compression })
}
