// A BigDataViewer image is shown through the OME-Zarr loader (bdvStore.ts),
// in chunks larger than the HDF5 file's (BDV writes 32 × 32 × 4 voxels), so
// that a tile is not a few thousand pixels. Each such chunk is a bundle of the
// stored HDF5 chunks it covers, which this codec decodes and places, in the
// Zarr decode workers: zarrita finds it in its registry by the name
// `bdv-hdf5`, from the compressor of the arrays bdvStore.ts describes.
//
// A bundle is a little-endian uint32 magic, the uint32 length of a JSON header,
// the header, then each stored chunk's bytes in the header's order.
import * as zarr from 'zarrita'
import { decodeHdf5Chunk, swapBytes, type Hdf5FilterSpec } from '../hdf5/hdf5Filters'
import { decodeBdvN5Envelope } from './bdvN5'

export const BDV_CHUNK_CODEC = 'bdv-hdf5'
// An N5 block's file in its envelope (bdvN5.ts): the arrays of an N5
// dataset name it as their compressor, with the block's shape and sample
// size.
export const BDV_N5_CODEC = 'bdv-n5'
const BUNDLE_MAGIC = 0x31564442 // "BDV1"

export interface BdvChunkBundleHeader {
  // The bundle's chunk, z, y, x.
  readonly shape: readonly [number, number, number]
  readonly elementSize: number
  // The file stores values big-endian; the bundle decodes to little-endian.
  readonly bigEndian: boolean
  // The dataset's fill value, in its byte order, for chunks never written.
  readonly fill?: readonly number[]
  // The file's chunk, z, y, x, and its filter pipeline.
  readonly chunk: readonly [number, number, number]
  readonly filters: readonly Hdf5FilterSpec[]
  // Other pipelines, for a mosaic whose tiles' datasets differ in filters.
  readonly filterSets?: readonly (readonly Hdf5FilterSpec[])[]
  // For each stored chunk: its origin less the bundle's (z, y, x, in
  // voxels), the filters it skipped, its stored byte length, 1 when it is
  // stored without its filters (edge chunks of some files), and the index of
  // its pipeline in `filterSets` when it is not `filters`.
  readonly entries: readonly (
    | readonly [number, number, number, number, number, number]
    | readonly [number, number, number, number, number, number, number]
  )[]
}

export function encodeBdvChunkBundle(
  header: BdvChunkBundleHeader,
  chunks: readonly Uint8Array[],
): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header))
  const dataBytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  const output = new Uint8Array(8 + json.byteLength + dataBytes)
  const view = new DataView(output.buffer)
  view.setUint32(0, BUNDLE_MAGIC, true)
  view.setUint32(4, json.byteLength, true)
  output.set(json, 8)
  let offset = 8 + json.byteLength

  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }

  return output
}

// The bundle's chunk, little-endian, z then y then x.
export function decodeBdvChunkBundle(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes.byteLength < 8 || view.getUint32(0, true) !== BUNDLE_MAGIC) {
    throw new Error('Not a BigDataViewer chunk bundle.')
  }

  const headerLength = view.getUint32(4, true)
  const header = JSON.parse(
    new TextDecoder().decode(bytes.subarray(8, 8 + headerLength)),
  ) as BdvChunkBundleHeader
  const [depth, height, width] = header.shape
  const [chunkDepth, chunkHeight, chunkWidth] = header.chunk
  const { elementSize } = header
  const output = new Uint8Array(depth * height * width * elementSize)
  const fill = header.fill ?? []

  if (fill.some((byte) => byte !== 0)) {
    for (let offset = 0; offset < output.byteLength; offset += elementSize) {
      output.set(fill.slice(0, elementSize), offset)
    }
  }

  const chunkElements = chunkDepth * chunkHeight * chunkWidth
  let offset = 8 + headerLength

  for (const [
    originZ,
    originY,
    originX,
    filterMask,
    byteLength,
    unfiltered,
    filterSet,
  ] of header.entries) {
    const stored = bytes.subarray(offset, offset + byteLength)
    offset += byteLength
    const chunk =
      unfiltered === 1
        ? stored
        : decodeHdf5Chunk(stored, {
            filters:
              filterSet === undefined
                ? header.filters
                : (header.filterSets?.[filterSet] ?? header.filters),
            filterMask,
            elementSize,
            elements: chunkElements,
          })
    const z0 = Math.max(0, originZ)
    const z1 = Math.min(depth, originZ + chunkDepth)
    const y0 = Math.max(0, originY)
    const y1 = Math.min(height, originY + chunkHeight)
    const x0 = Math.max(0, originX)
    const x1 = Math.min(width, originX + chunkWidth)
    const rowBytes = (x1 - x0) * elementSize

    if (rowBytes <= 0) {
      continue
    }

    for (let z = z0; z < z1; z += 1) {
      for (let y = y0; y < y1; y += 1) {
        const source =
          (((z - originZ) * chunkHeight + (y - originY)) * chunkWidth + (x0 - originX)) *
          elementSize
        const target = ((z * height + y) * width + x0) * elementSize
        output.set(chunk.subarray(source, source + rowBytes), target)
      }
    }
  }

  return header.bigEndian ? swapBytes(output, elementSize) : output
}

class BdvChunkCodec {
  readonly kind = 'bytes_to_bytes'

  static fromConfig(): BdvChunkCodec {
    return new BdvChunkCodec()
  }

  encode(): Uint8Array {
    throw new Error('BigDataViewer chunks cannot be written.')
  }

  decode(bytes: Uint8Array): Uint8Array {
    return decodeBdvChunkBundle(bytes)
  }
}

class BdvN5Codec {
  readonly kind = 'bytes_to_bytes'

  constructor(
    private readonly blockShape: readonly [number, number, number],
    private readonly elementSize: number,
  ) {}

  static fromConfig(config: {
    readonly blockShape: readonly [number, number, number]
    readonly elementSize: number
  }): BdvN5Codec {
    return new BdvN5Codec(config.blockShape, config.elementSize)
  }

  encode(): Uint8Array {
    throw new Error('BigDataViewer N5 blocks cannot be written.')
  }

  decode(bytes: Uint8Array): Uint8Array {
    return decodeBdvN5Envelope(bytes, {
      blockShape: this.blockShape,
      elementSize: this.elementSize,
    })
  }
}

type ZarrCodecLoader = typeof zarr.registry extends Map<string, infer Load> ? Load : never

// Adds the codec to zarrita's registry, under its name and the `numcodecs.`
// name that a Zarr v2 compressor is looked up by. Modules that read BDV
// chunks import this one, so the codec is there on the main thread and in
// the decode workers.
export function registerBdvChunkCodec(
  registry: Map<string, ZarrCodecLoader> = zarr.registry,
): void {
  const codecs: readonly [string, unknown][] = [
    [BDV_CHUNK_CODEC, BdvChunkCodec],
    [BDV_N5_CODEC, BdvN5Codec],
  ]

  for (const [name, codec] of codecs) {
    const load = (() => Promise.resolve(codec)) as unknown as ZarrCodecLoader

    for (const key of [name, `numcodecs.${name}`]) {
      if (!registry.has(key)) {
        registry.set(key, load)
      }
    }
  }
}

registerBdvChunkCodec()
