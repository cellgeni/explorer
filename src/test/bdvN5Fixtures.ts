// N5 blocks, Zarr chunks and folders for the BigDataViewer N5 and OME-Zarr
// tests, written as N5's and Zarr's specifications lay them out (see
// src/bdv/bdvN5.ts and src/bdv/bdvZarr.ts).
import { gzipSync, zlibSync } from 'fflate'
import { zstdCompressSync } from 'node:zlib'

// A block file: the header for its size (x, y, z), then its samples,
// big-endian, x fastest, compressed.
export function n5Block(options: {
  readonly size: readonly [number, number, number]
  readonly elementSize: number
  readonly value: (x: number, y: number, z: number) => number
  readonly compression?: 'raw' | 'gzip' | 'zlib' | 'zstd'
  // Mode 1, with the element count after the size.
  readonly varLength?: boolean
}): Uint8Array {
  const [width, height, depth] = options.size
  const { elementSize } = options
  const samples = new Uint8Array(width * height * depth * elementSize)
  const view = new DataView(samples.buffer)

  for (let z = 0; z < depth; z += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = ((z * height + y) * width + x) * elementSize
        const value = options.value(x, y, z)

        if (elementSize === 1) {
          view.setUint8(at, value)
        } else if (elementSize === 2) {
          view.setUint16(at, value)
        } else {
          view.setUint32(at, value)
        }
      }
    }
  }

  const compression = options.compression ?? 'raw'
  const payload =
    compression === 'gzip'
      ? gzipSync(samples)
      : compression === 'zlib'
        ? zlibSync(samples)
        : compression === 'zstd'
          ? new Uint8Array(zstdCompressSync(samples))
          : samples
  const headerBytes = 4 + 12 + (options.varLength === true ? 4 : 0)
  const block = new Uint8Array(headerBytes + payload.byteLength)
  const header = new DataView(block.buffer)

  header.setUint16(0, options.varLength === true ? 1 : 0)
  header.setUint16(2, 3)
  header.setUint32(4, width)
  header.setUint32(8, height)
  header.setUint32(12, depth)

  if (options.varLength === true) {
    header.setUint32(16, width * height * depth)
  }

  block.set(payload, headerBytes)
  return block
}

// A fetch that serves `files` (by path below `base`) whole, 404 for others,
// and records the paths asked for.
export function n5FolderFetcher(
  base: string,
  files: ReadonlyMap<string, Uint8Array | string>,
): typeof fetch & { readonly requests: string[] } {
  const requests: string[] = []
  const fetcher = ((input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    const path = url.startsWith(base) ? url.slice(base.length) : url
    requests.push(path)
    const file = files.get(path)

    if (file === undefined) {
      return Promise.resolve(new Response('missing', { status: 403 }))
    }

    const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file
    return Promise.resolve(
      new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200 }),
    )
  }) as typeof fetch & { readonly requests: string[] }

  return Object.assign(fetcher, { requests })
}

// A Zarr v2 chunk of an OME-Zarr level for the BigDataViewer OME-Zarr tests:
// its samples (z, y, x, the chunk's full size), big-endian 16-bit, C order,
// raw or Zstandard.
export function zarrChunk(options: {
  readonly size: readonly [number, number, number]
  readonly value: (x: number, y: number, z: number) => number
  readonly compression?: 'raw' | 'zstd'
}): Uint8Array {
  const [depth, height, width] = options.size
  const samples = new Uint8Array(depth * height * width * 2)
  const view = new DataView(samples.buffer)

  for (let z = 0; z < depth; z += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        view.setUint16(((z * height + y) * width + x) * 2, options.value(x, y, z))
      }
    }
  }

  return options.compression === 'zstd'
    ? new Uint8Array(zstdCompressSync(samples))
    : samples
}
