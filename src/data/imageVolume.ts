import type {
  ImagePyramidPixelArray,
  ImagePyramidVolume,
  ImagePyramidVolumeLevel,
} from './imagePyramid'

// Voxels the 3D view uploads, summed over its channels: 64 MB of 8-bit or
// 128 MB of 16-bit textures.
export const VOLUME_VOXEL_BUDGET = 64 * 1024 * 1024
// The 3D texture size desktop GPUs take; WebGL2 only promises 256.
export const DEFAULT_MAX_3D_TEXTURE_SIZE = 2048
// Channels the 3D view draws at once, one texture each.
export const MAX_VOLUME_CHANNELS = 6

// The GPU's own 3D texture size, once the main view's WebGL context gives
// it, which it does before the 3D view can open.
let gpuMax3dTextureSize: number | null = null

export function noteGpuMax3dTextureSize(size: number | undefined): void {
  if (size !== undefined && Number.isInteger(size) && size > 0) {
    gpuMax3dTextureSize = size
  }
}

// The finest level whose channels fit the voxel budget and the GPU's 3D
// texture size (DEFAULT_MAX_3D_TEXTURE_SIZE until the GPU gives its own), or
// null when even the coarsest does not.
export function chooseVolumeLevel(
  levels: readonly ImagePyramidVolumeLevel[],
  options: {
    readonly channelCount: number
    readonly voxelBudget?: number
    readonly maxTextureSize?: number
  },
): ImagePyramidVolumeLevel | null {
  const voxelBudget = options.voxelBudget ?? VOLUME_VOXEL_BUDGET
  const maxTextureSize =
    options.maxTextureSize ?? gpuMax3dTextureSize ?? DEFAULT_MAX_3D_TEXTURE_SIZE
  const channelCount = Math.max(1, options.channelCount)
  const finestFirst = [...levels].sort(
    (left, right) => volumeVoxels(right) - volumeVoxels(left),
  )

  return (
    finestFirst.find(
      (level) =>
        level.width <= maxTextureSize &&
        level.height <= maxTextureSize &&
        level.depth <= maxTextureSize &&
        volumeVoxels(level) * channelCount <= voxelBudget,
    ) ?? null
  )
}

// How the volumes of several z-stacks (the dataset image and the custom
// layers) share the 3D view's memory.
export interface VolumePlanSource {
  readonly levels: readonly ImagePyramidVolumeLevel[]
  // Channels read; at least one counts, as for chooseVolumeLevel.
  readonly channelCount: number
}

// Why a custom layer's volume is not drawn in the 3D view.
export type VolumeLeftOut =
  // It is not a z-stack, or not one the 3D view can read. A 2D image has no z
  // to put a single plane at, and none is guessed.
  | 'not-stack'
  // Its axes, or the dataset image's, are flipped or swapped in the dataset,
  // which volumes are not turned to follow, so it cannot be placed.
  | 'placement'
  // Even its coarsest level is larger than the GPU's 3D textures or the
  // voxel budget allow, on its own.
  | 'too-large'
  // The volumes before it leave no room for its coarsest level.
  | 'no-room'

export interface PlannedVolume {
  // The level to read, or null when the source is left out.
  readonly level: ImagePyramidVolumeLevel | null
  // The level it would get with the memory to itself. `level` is coarser
  // when the volumes share it.
  readonly aloneLevel: ImagePyramidVolumeLevel | null
  readonly leftOut: Extract<VolumeLeftOut, 'too-large' | 'no-room'> | null
}

// Picks each source's level so that all the volumes fit the voxel budget
// together and each fits the GPU's 3D texture size. Sources are in priority
// order. One that cannot fit even at its coarsest level alone is left out, and
// so is one whose coarsest level does not fit beside the coarsest levels of
// those before it. Then the source that holds the most is stepped to its next
// coarser level, again and again (the later one on a tie), until the volumes
// fit, so volumes of a size lose resolution alike. A single source gets what
// chooseVolumeLevel gives.
export function planVolumeLevels(
  sources: readonly VolumePlanSource[],
  options: { readonly voxelBudget?: number; readonly maxTextureSize?: number } = {},
): readonly PlannedVolume[] {
  const voxelBudget = options.voxelBudget ?? VOLUME_VOXEL_BUDGET
  const maxTextureSize =
    options.maxTextureSize ?? gpuMax3dTextureSize ?? DEFAULT_MAX_3D_TEXTURE_SIZE
  // Each source's levels that the GPU takes, finest first.
  const candidates = sources.map((source) =>
    [...source.levels]
      .filter(
        (level) =>
          level.width <= maxTextureSize &&
          level.height <= maxTextureSize &&
          level.depth <= maxTextureSize,
      )
      .sort((left, right) => volumeVoxels(right) - volumeVoxels(left)),
  )
  const cost = (index: number, level: ImagePyramidVolumeLevel) =>
    volumeVoxels(level) * Math.max(1, sources[index]?.channelCount ?? 1)
  const alone = candidates.map(
    (levels, index) => levels.find((level) => cost(index, level) <= voxelBudget) ?? null,
  )
  const leftOut = new Map<number, 'too-large' | 'no-room'>()
  // The coarsest level each source could be read at.
  const coarsestCost = (index: number) => {
    const level = candidates[index]?.at(-1)
    return level === undefined ? 0 : cost(index, level)
  }
  const kept: number[] = []
  let coarsestTotal = 0

  // In priority order, a source is kept if its coarsest level fits beside
  // those kept before it.
  alone.forEach((level, index) => {
    if (level === null) {
      leftOut.set(index, 'too-large')
    } else if (coarsestTotal + coarsestCost(index) <= voxelBudget) {
      coarsestTotal += coarsestCost(index)
      kept.push(index)
    } else {
      leftOut.set(index, 'no-room')
    }
  })

  const step = new Map<number, number>(kept.map((index) => [index, 0]))
  const currentCost = (index: number) => {
    const level = candidates[index]?.[step.get(index) ?? 0]
    return level === undefined ? 0 : cost(index, level)
  }

  for (;;) {
    const total = kept.reduce((sum, index) => sum + currentCost(index), 0)

    if (total <= voxelBudget) {
      break
    }

    let largest: number | null = null

    for (const index of kept) {
      const canStep = (step.get(index) ?? 0) + 1 < (candidates[index]?.length ?? 0)

      if (canStep && (largest === null || currentCost(index) >= currentCost(largest))) {
        largest = index
      }
    }

    if (largest === null) {
      break
    }

    step.set(largest, (step.get(largest) ?? 0) + 1)
  }

  return sources.map((_source, index) => ({
    level: step.has(index) ? (candidates[index]?.[step.get(index) ?? 0] ?? null) : null,
    aloneLevel: alone[index] ?? null,
    leftOut: leftOut.get(index) ?? null,
  }))
}

export function volumeVoxels(
  level: Pick<ImagePyramidVolumeLevel, 'width' | 'height' | 'depth'>,
): number {
  return level.width * level.height * level.depth
}

// The volume's extent in the image's units, x by y by z. A plane is as thick
// as a voxel is wide when the image does not give its spacing (times the
// plane stride, so that taking fewer planes keeps the depth), and
// `depthScale` stretches z.
export function volumeExtent(
  level: Pick<
    ImagePyramidVolumeLevel,
    'width' | 'height' | 'depth' | 'voxelSize' | 'planeStride'
  >,
  depthScale = 1,
): readonly [number, number, number] {
  const { x, y } = level.voxelSize
  const z = level.voxelSize.z ?? x * (level.planeStride ?? 1)

  return [level.width * x, level.height * y, level.depth * z * depthScale]
}

// A strided volume keeps at least this many planes.
const MIN_STRIDED_PLANES = 4

// The plane strides offered for a stack of `depth` planes whose loader takes
// them: every plane, then every 2nd, 4th, 8th… while at least
// MIN_STRIDED_PLANES are left. Powers of two, so that the planes of a larger
// stride are among those of a smaller one, which keeps them in the volume
// plane cache for it.
export function volumePlaneStrideChoices(depth: number): readonly number[] {
  const strides = [1]

  for (let stride = 2; Math.ceil(depth / stride) >= MIN_STRIDED_PLANES; stride *= 2) {
    strides.push(stride)
  }

  return strides
}

// Where a custom layer's volume sits against the dataset image's in the 3D
// view's world, which has the dataset image's volume centred on the origin:
// the offset of its centre from the image's, in the images' units (before
// `Depth`, which scales z). Each volume spans the image's extent from its
// origin in the dataset (x and y, as 2D places it) and from z = 0 (a stack
// gives no z offset), so the stacks start together. x and z grow with columns
// and planes, and world y falls as rows go down, as in VolumeLayer.
export function volumeOffset(
  layer: { readonly level: VolumeBoxLevel; readonly origin: VolumeOrigin },
  image: { readonly level: VolumeBoxLevel; readonly origin: VolumeOrigin },
): readonly [number, number, number] {
  const [layerX, layerY, layerZ] = volumeCentre(layer.level, layer.origin)
  const [imageX, imageY, imageZ] = volumeCentre(image.level, image.origin)

  return [layerX - imageX, -(layerY - imageY), layerZ - imageZ]
}

type VolumeBoxLevel = Pick<
  ImagePyramidVolumeLevel,
  'width' | 'height' | 'depth' | 'voxelSize'
>
// A volume's top-left corner in the dataset, in the same units.
type VolumeOrigin = { readonly x: number; readonly y: number }

function volumeCentre(
  level: VolumeBoxLevel,
  origin: VolumeOrigin,
): readonly [number, number, number] {
  const [width, height, depth] = volumeExtent(level)
  return [origin.x + width / 2, origin.y + height / 2, depth / 2]
}

// A volume as 3D texture data. 8-bit images upload as they are; others as
// half floats of each value divided by `scale`, the largest magnitude in the
// volume, which keeps every dtype in half-float range.
export interface VolumeTextureData {
  readonly data: Uint8Array | Uint16Array
  readonly format: 'r8unorm' | 'r16float'
  readonly width: number
  readonly height: number
  readonly depth: number
  // A raw value v samples as v / scale.
  readonly scale: number
}

export function volumeTextureData(volume: ImagePyramidVolume): VolumeTextureData {
  const { data, width, height, depth } = volume

  if (data instanceof Uint8Array) {
    return { data, format: 'r8unorm', width, height, depth, scale: 255 }
  }

  const scale = largestMagnitude(data) || 1

  return {
    data: halfFloats(data, scale),
    format: 'r16float',
    width,
    height,
    depth,
    scale,
  }
}

function largestMagnitude(data: ImagePyramidPixelArray): number {
  let largest = 0

  for (let index = 0; index < data.length; index += 1) {
    const value = Math.abs(data[index] ?? 0)

    if (value > largest && Number.isFinite(value)) {
      largest = value
    }
  }

  return largest
}

function halfFloats(data: ImagePyramidPixelArray, scale: number): Uint16Array {
  const result = new Uint16Array(data.length)

  // 16-bit and smaller integers convert through a table of every value.
  if (
    data instanceof Uint16Array ||
    data instanceof Int16Array ||
    data instanceof Int8Array
  ) {
    const offset =
      data instanceof Uint16Array ? 0 : data instanceof Int16Array ? 32768 : 128
    const size = data instanceof Int8Array ? 256 : 65536
    const table = new Uint16Array(size)

    for (let index = 0; index < size; index += 1) {
      table[index] = float16Bits((index - offset) / scale)
    }

    for (let index = 0; index < data.length; index += 1) {
      result[index] = table[(data[index] ?? 0) + offset] ?? 0
    }

    return result
  }

  for (let index = 0; index < data.length; index += 1) {
    result[index] = float16Bits((data[index] ?? 0) / scale)
  }

  return result
}

const float32Scratch = new Float32Array(1)
const float32BitsScratch = new Uint32Array(float32Scratch.buffer)

// The IEEE half-float bits nearest to `value`.
export function float16Bits(value: number): number {
  float32Scratch[0] = value
  const bits = float32BitsScratch[0] ?? 0
  const sign = (bits >>> 16) & 0x8000
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15
  const mantissa = bits & 0x7fffff

  if (exponent >= 31) {
    // Too large for a half float, infinity, or NaN.
    const isNaN = ((bits >>> 23) & 0xff) === 0xff && mantissa !== 0
    return sign | 0x7c00 | (isNaN ? 0x200 : 0)
  }

  if (exponent <= 0) {
    if (exponent < -10) {
      return sign
    }

    // A subnormal half float.
    const fullMantissa = mantissa | 0x800000
    const shift = 14 - exponent
    return sign | ((fullMantissa + (1 << (shift - 1))) >>> shift)
  }

  // Rounding may carry into the exponent, which is still the nearest value.
  return (sign | (exponent << 10) | (mantissa >>> 13)) + ((mantissa >>> 12) & 1)
}
