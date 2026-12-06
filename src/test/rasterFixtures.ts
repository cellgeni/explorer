import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

// PNG files for the raster reader's tests, written here: non-interlaced
// images with a chosen filter per row, a pHYs chunk, and chunks in any
// order. Interlaced images and palettes come from pypng and Pillow, in
// src/test/fixtures/raster (see make_fixtures.py there).

export function rasterFixture(name: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    readFileSync(join(process.cwd(), 'src/test/fixtures/raster', name)),
  )
}

// Little-endian 16-bit samples of a fixture.
export function rasterFixture16(name: string): Uint16Array {
  const bytes = rasterFixture(name)
  const samples = new Uint16Array(bytes.byteLength / 2)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getUint16(index * 2, true)
  }

  return samples
}

export interface TestPngOptions {
  readonly width: number
  readonly height: number
  // 0 grey, 2 RGB, 4 grey and alpha, 6 RGB and alpha.
  readonly colorType: 0 | 2 | 4 | 6
  readonly bitDepth: 8 | 16
  // Samples as stored, interleaved, row by row.
  readonly samples: ArrayLike<number>
  // The filter type of each row, cycling; 0 (none) by default.
  readonly filters?: readonly number[]
  readonly physical?: { readonly x: number; readonly y: number; readonly unit: 0 | 1 }
  // Chunks before IHDR (CgBI) or after IEND's place, as [type, data].
  readonly before?: readonly (readonly [string, Uint8Array])[]
  // Cuts the image data stream to this many bytes.
  readonly truncateDataTo?: number
}

const STORED_SAMPLES = { 0: 1, 2: 3, 4: 2, 6: 4 } as const

export function encodeTestPng(options: TestPngOptions): Uint8Array<ArrayBuffer> {
  const { width, height, colorType, bitDepth } = options
  const samplesPerPixel = STORED_SAMPLES[colorType]
  const sampleBytes = bitDepth / 8
  const pixelBytes = samplesPerPixel * sampleBytes
  const rowBytes = width * pixelBytes
  const raw = new Uint8Array(height * rowBytes)

  for (let index = 0; index < width * height * samplesPerPixel; index += 1) {
    const value = options.samples[index] ?? 0

    if (bitDepth === 16) {
      raw[index * 2] = value >> 8
      raw[index * 2 + 1] = value & 0xff
    } else {
      raw[index] = value
    }
  }

  const filtered = new Uint8Array(height * (rowBytes + 1))
  const filters = options.filters ?? [0]

  for (let y = 0; y < height; y += 1) {
    const filter = filters[y % filters.length] ?? 0
    const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes)
    const previous = y === 0 ? undefined : raw.subarray((y - 1) * rowBytes, y * rowBytes)
    const target = y * (rowBytes + 1)

    filtered[target] = filter

    for (let index = 0; index < rowBytes; index += 1) {
      const left = index >= pixelBytes ? (row[index - pixelBytes] ?? 0) : 0
      const up = previous?.[index] ?? 0
      const upLeft = index >= pixelBytes ? (previous?.[index - pixelBytes] ?? 0) : 0
      const predicted =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, upLeft)
                : 0

      filtered[target + 1 + index] = ((row[index] ?? 0) - predicted) & 0xff
    }
  }

  const header = new Uint8Array(13)
  const headerView = new DataView(header.buffer)
  headerView.setUint32(0, width)
  headerView.setUint32(4, height)
  header[8] = bitDepth
  header[9] = colorType

  let data = new Uint8Array(deflateSync(filtered))

  if (options.truncateDataTo !== undefined) {
    data = data.slice(0, options.truncateDataTo)
  }

  const chunks: (readonly [string, Uint8Array])[] = [
    ...(options.before ?? []),
    ['IHDR', header],
  ]

  if (options.physical !== undefined) {
    const physical = new Uint8Array(9)
    const view = new DataView(physical.buffer)
    view.setUint32(0, options.physical.x)
    view.setUint32(4, options.physical.y)
    physical[8] = options.physical.unit
    chunks.push(['pHYs', physical])
  }

  // Two IDAT chunks, as encoders split long streams.
  const middle = Math.floor(data.length / 2)
  chunks.push(
    ['IDAT', data.subarray(0, middle)],
    ['IDAT', data.subarray(middle)],
    ['IEND', new Uint8Array(0)],
  )

  return pngWithChunks(chunks)
}

export function pngWithChunks(
  chunks: readonly (readonly [string, Uint8Array])[],
): Uint8Array<ArrayBuffer> {
  const length = 8 + chunks.reduce((total, [, data]) => total + 12 + data.length, 0)
  const file = new Uint8Array(length)
  const view = new DataView(file.buffer)
  let offset = 8

  file.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  for (const [type, data] of chunks) {
    view.setUint32(offset, data.length)

    for (let index = 0; index < 4; index += 1) {
      file[offset + 4 + index] = type.charCodeAt(index)
    }

    file.set(data, offset + 8)
    view.setUint32(
      offset + 8 + data.length,
      crc32(file.subarray(offset + 4, offset + 8 + data.length)),
    )
    offset += 12 + data.length
  }

  return file
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const toLeft = Math.abs(estimate - left)
  const toUp = Math.abs(estimate - up)
  const toUpLeft = Math.abs(estimate - upLeft)

  if (toLeft <= toUp && toLeft <= toUpLeft) {
    return left
  }

  return toUp <= toUpLeft ? up : upLeft
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)

  for (let n = 0; n < 256; n += 1) {
    let c = n

    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }

    table[n] = c >>> 0
  }

  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff

  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }

  return (crc ^ 0xffffffff) >>> 0
}

// Samples of a pattern whose every pixel differs from its neighbours, for
// `width` × `height` pixels of `samplesPerPixel`.
export function patternSamples(
  width: number,
  height: number,
  samplesPerPixel: number,
  max: number,
): number[] {
  const samples: number[] = []

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let sample = 0; sample < samplesPerPixel; sample += 1) {
        samples.push((x * 37 + y * 101 + sample * 59 + ((x * y) % 13)) % (max + 1))
      }
    }
  }

  return samples
}
