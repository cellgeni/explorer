// A z-stack with no reduced levels of its own (CZI, LIF) read for the 3D
// view: levels the loader makes itself (the image and its halvings in x and
// y, down to MIN_VOLUME_SIDE pixels a side, each with every plane or every
// `planeStride`th from the first), and each plane read whole and averaged
// into voxels as its rows arrive. Moved from cziLoader.ts unchanged.
import type { ImagePyramidVolume, ImagePyramidVolumeLevel } from './imagePyramid'
import type { RowBand } from './rowBands'
import { throwIfAborted } from '../utils/abort'

// Planes of a volume read at once, for each channel: each is a few bands,
// so two keep a browser's six connections to a host busy for two channels.
const VOLUME_PLANE_LANES = 2
// Volume levels halve the image until both sides are this small or smaller.
const MIN_VOLUME_SIDE = 64

// A plane stride is a whole number of planes, at least one.
export function checkedPlaneStride(stride: number): number {
  if (!Number.isSafeInteger(stride) || stride < 1) {
    throw new Error(
      `A plane stride must be a whole number from 1, not ${String(stride)}.`,
    )
  }

  return stride
}

// The levels of a stack of `sizeZ` planes: the image and its halvings in x
// and y, each taking every `stride`th plane from the first.
export function stackVolumeLevels(options: {
  readonly width: number
  readonly height: number
  readonly sizeZ: number
  readonly micrometersPerPixel: number
  // The pixel height, when it differs from the width.
  readonly micrometersPerPixelY?: number
  readonly micrometersPerPlane: number | undefined
  readonly stride: number
}): ImagePyramidVolumeLevel[] {
  const { sizeZ, micrometersPerPixel, micrometersPerPlane, stride } = options
  const pixelHeight = options.micrometersPerPixelY ?? micrometersPerPixel
  const levels: ImagePyramidVolumeLevel[] = []

  for (let level = 0; ; level += 1) {
    const factor = 2 ** level
    const width = Math.ceil(options.width / factor)
    const height = Math.ceil(options.height / factor)

    levels.push({
      level,
      width,
      height,
      depth: Math.ceil(sizeZ / stride),
      voxelSize: {
        x: micrometersPerPixel * factor,
        y: pixelHeight * factor,
        ...(micrometersPerPlane === undefined ? {} : { z: micrometersPerPlane * stride }),
      },
      ...(stride === 1 ? {} : { planeStride: stride }),
    })

    if (Math.max(width, height) <= MIN_VOLUME_SIDE) {
      break
    }
  }

  return levels
}

export interface StackVolumePlane {
  readonly z: number
  // The level's plane stride: `z` and the planes read with it are this far
  // apart.
  readonly planeStride: number
  // Each voxel averages a square of this many pixels a side.
  readonly factor: number
  readonly output: Uint8Array | Uint16Array
  readonly width: number
  readonly height: number
  readonly signal: AbortSignal
}

// Reads every plane of a level, `planeStride` apart, VOLUME_PLANE_LANES at
// a time; one failure stops the others.
export async function readStackVolume(options: {
  readonly volumeLevel: ImagePyramidVolumeLevel
  readonly bitsPerSample: number
  readonly signal: AbortSignal | undefined
  readonly onProgress: ((planesRead: number) => void) | undefined
  readonly readPlane: (plane: StackVolumePlane) => Promise<void>
}): Promise<ImagePyramidVolume> {
  const { volumeLevel, signal, onProgress } = options
  const stride = volumeLevel.planeStride ?? 1
  const { width, height, depth } = volumeLevel
  const planeSize = width * height
  const data =
    options.bitsPerSample === 8
      ? new Uint8Array(planeSize * depth)
      : new Uint16Array(planeSize * depth)
  // Stops the other planes once one fails, as well as on the caller's abort.
  const controller = new AbortController()
  const stop = () => {
    controller.abort(signal?.reason)
  }
  let next = 0
  let planesRead = 0

  signal?.addEventListener('abort', stop, { once: true })

  if (signal?.aborted === true) {
    stop()
  }

  const lane = async (): Promise<void> => {
    for (let index = next++; index < depth; index = next++) {
      await options.readPlane({
        z: index * stride,
        planeStride: stride,
        factor: 2 ** volumeLevel.level,
        output: data.subarray(index * planeSize, (index + 1) * planeSize),
        width,
        height,
        signal: controller.signal,
      })
      planesRead += 1
      onProgress?.(planesRead)
    }
  }

  try {
    await Promise.all(
      Array.from({ length: Math.min(VOLUME_PLANE_LANES, depth) }, () =>
        lane().catch((cause: unknown) => {
          controller.abort(cause)
          throw cause
        }),
      ),
    )
  } finally {
    signal?.removeEventListener('abort', stop)
  }

  throwIfAborted(signal)
  return { data, width, height, depth }
}

// Adds each sample of a band of a plane to the sum of the `factor`-pixel
// square it falls in (`width` squares a row).
export function addBlockSums(options: {
  readonly sums: Float64Array
  readonly band: RowBand
  readonly frameWidth: number
  readonly factor: number
  readonly width: number
  readonly sampleBytes: number
}): void {
  const { sums, band, frameWidth, factor, width, sampleBytes } = options
  const samples =
    sampleBytes === 1
      ? band.bytes
      : new Uint16Array(
          band.bytes.byteOffset % 2 === 0 ? band.bytes.buffer : band.bytes.slice().buffer,
          band.bytes.byteOffset % 2 === 0 ? band.bytes.byteOffset : 0,
          Math.floor(band.bytes.byteLength / 2),
        )
  const rows = Math.floor(samples.length / frameWidth)
  const blocks = Math.min(width, Math.ceil(frameWidth / factor))

  for (let row = 0; row < rows; row += 1) {
    const sumRow = Math.floor((band.top + row) / factor) * width
    const rowStart = row * frameWidth

    for (let block = 0; block < blocks; block += 1) {
      const first = rowStart + block * factor
      const last = rowStart + Math.min(frameWidth, (block + 1) * factor)
      let sum = 0

      for (let index = first; index < last; index += 1) {
        sum += samples[index] ?? 0
      }

      sums[sumRow + block] = (sums[sumRow + block] ?? 0) + sum
    }
  }
}

// Each square's sum divided by the pixels the frame has in it (fewer at its
// right and bottom edges), into `output`.
export function averageBlockSums(options: {
  readonly sums: Float64Array
  readonly output: Uint8Array | Uint16Array
  readonly width: number
  readonly height: number
  readonly factor: number
  readonly frameWidth: number
  readonly frameHeight: number
}): void {
  const { sums, output, width, factor, frameWidth, frameHeight } = options

  for (let row = 0; row < options.height; row += 1) {
    const blockHeight = Math.min(factor, frameHeight - row * factor)

    for (let col = 0; col < width; col += 1) {
      const blockWidth = Math.min(factor, frameWidth - col * factor)

      if (blockHeight > 0 && blockWidth > 0) {
        const index = row * width + col
        output[index] = Math.round((sums[index] ?? 0) / (blockWidth * blockHeight))
      }
    }
  }
}
