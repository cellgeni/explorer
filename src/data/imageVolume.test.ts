import { describe, expect, it } from 'vitest'
import type { ImagePyramidVolumeLevel } from './imagePyramid'
import {
  chooseVolumeLevel,
  DEFAULT_MAX_3D_TEXTURE_SIZE,
  float16Bits,
  noteGpuMax3dTextureSize,
  planVolumeLevels,
  volumeExtent,
  volumeOffset,
  volumePlaneStrideChoices,
  volumeTextureData,
} from './imageVolume'

function level(
  index: number,
  width: number,
  height: number,
  depth: number,
): ImagePyramidVolumeLevel {
  return {
    level: index,
    width,
    height,
    depth,
    voxelSize: { x: 2 ** index, y: 2 ** index },
  }
}

// A bioformats2raw z-stack: 41 planes, x and y halved at each level.
const STACK_LEVELS = [
  level(0, 8781, 2253, 41),
  level(1, 4391, 1127, 41),
  level(2, 2196, 564, 41),
  level(3, 1098, 282, 41),
]

describe('chooseVolumeLevel', () => {
  it('picks the finest level within the texture size and voxel budget', () => {
    expect(chooseVolumeLevel(STACK_LEVELS, { channelCount: 1 })?.level).toBe(3)
    expect(
      chooseVolumeLevel(STACK_LEVELS, { channelCount: 1, maxTextureSize: 4096 })?.level,
    ).toBe(2)
    // More channels share the budget.
    expect(
      chooseVolumeLevel(STACK_LEVELS, {
        channelCount: 2,
        maxTextureSize: 4096,
        voxelBudget: 64_000_000,
      })?.level,
    ).toBe(3)
  })

  it('reads a small volume at full resolution', () => {
    expect(
      chooseVolumeLevel([level(0, 256, 256, 128), level(1, 128, 128, 128)], {
        channelCount: 3,
      })?.level,
    ).toBe(0)
  })

  it('returns null when no level fits', () => {
    expect(chooseVolumeLevel([level(0, 4096, 4096, 10)], { channelCount: 1 })).toBeNull()
  })

  it('keeps to the 3D texture size the GPU gives, once it has given one', () => {
    try {
      noteGpuMax3dTextureSize(4096)
      expect(chooseVolumeLevel(STACK_LEVELS, { channelCount: 1 })?.level).toBe(2)
      noteGpuMax3dTextureSize(1024)
      expect(chooseVolumeLevel(STACK_LEVELS, { channelCount: 1 })).toBeNull()
      // Not a size: the last one stands.
      noteGpuMax3dTextureSize(Number.NaN)
      expect(chooseVolumeLevel(STACK_LEVELS, { channelCount: 1 })).toBeNull()
    } finally {
      noteGpuMax3dTextureSize(DEFAULT_MAX_3D_TEXTURE_SIZE)
    }
  })
})

// A stack of 1,000 x 1,000 x 40 voxels with levels of half and a quarter the
// width and height: 40 Mi (as 40,000,000), 10,000,000 and 2,500,000 voxels.
const WIDE_LEVELS = [
  level(0, 1000, 1000, 40),
  level(1, 500, 500, 40),
  level(2, 250, 250, 40),
]
const BUDGET = 64_000_000

describe('planVolumeLevels', () => {
  const planned = (
    sources: readonly { levels: typeof WIDE_LEVELS; channelCount: number }[],
    voxelBudget = BUDGET,
  ) => planVolumeLevels(sources, { voxelBudget, maxTextureSize: 2048 })

  it('gives one source what chooseVolumeLevel gives', () => {
    for (const channelCount of [1, 2, 3]) {
      for (const voxelBudget of [BUDGET, 12_000_000, 1_000_000]) {
        const [only] = planVolumeLevels([{ levels: WIDE_LEVELS, channelCount }], {
          voxelBudget,
          maxTextureSize: 2048,
        })

        expect(only?.level).toBe(
          chooseVolumeLevel(WIDE_LEVELS, {
            channelCount,
            voxelBudget,
            maxTextureSize: 2048,
          }),
        )
      }
    }
  })

  it('reads two volumes at full resolution while both fit', () => {
    const plan = planned(
      [
        { levels: WIDE_LEVELS, channelCount: 1 },
        { levels: WIDE_LEVELS, channelCount: 1 },
      ].map((source) => ({ ...source })),
      100_000_000,
    )

    expect(plan.map((choice) => choice.level?.level)).toEqual([0, 0])
  })

  it('steps the later of two equal volumes coarser first, until they fit', () => {
    const plan = planned([
      { levels: WIDE_LEVELS, channelCount: 1 },
      { levels: WIDE_LEVELS, channelCount: 1 },
    ])

    // 40 Mi + 40 Mi is over 64 Mi; 40 Mi + 10 Mi is not.
    expect(plan.map((choice) => choice.level?.level)).toEqual([0, 1])
    // Alone each would be read at full resolution.
    expect(plan.map((choice) => choice.aloneLevel?.level)).toEqual([0, 0])
    expect(plan.map((choice) => choice.leftOut)).toEqual([null, null])
  })

  it('steps the volume that holds the most', () => {
    const plan = planned([
      { levels: WIDE_LEVELS, channelCount: 1 },
      { levels: WIDE_LEVELS, channelCount: 2 },
    ])

    // 40 + 80 Mi: the two-channel volume steps to 20 Mi, which fits.
    expect(plan.map((choice) => choice.level?.level)).toEqual([0, 1])
  })

  it('shares a smaller budget between volumes that each fit alone', () => {
    const plan = planned(
      [
        { levels: WIDE_LEVELS, channelCount: 1 },
        { levels: WIDE_LEVELS, channelCount: 1 },
      ],
      30_000_000,
    )

    // Alone each is read at level 2 (10 Mi); together they are 20 Mi.
    expect(plan.map((choice) => choice.level?.level)).toEqual([1, 1])
    expect(plan.map((choice) => choice.aloneLevel?.level)).toEqual([1, 1])
  })

  it('leaves out a volume too large at its coarsest level, without costing the rest', () => {
    const plan = planned([
      { levels: WIDE_LEVELS, channelCount: 1 },
      { levels: [level(0, 9000, 9000, 40)], channelCount: 1 },
    ])

    expect(plan.map((choice) => [choice.level?.level ?? null, choice.leftOut])).toEqual([
      [0, null],
      [null, 'too-large'],
    ])
  })

  it('leaves out a volume whose coarsest level does not fit beside those before it', () => {
    const big = (width: number) => [level(0, width, 1000, 40)]
    const plan = planVolumeLevels(
      [
        { levels: big(1000), channelCount: 1 },
        { levels: big(700), channelCount: 1 },
        { levels: [level(0, 100, 100, 10)], channelCount: 1 },
      ],
      { voxelBudget: BUDGET, maxTextureSize: 2048 },
    )

    // 40 Mi + 28 Mi is over 64 Mi, so the second goes; the small third still
    // fits beside the first.
    expect(plan.map((choice) => [choice.level?.level ?? null, choice.leftOut])).toEqual([
      [0, null],
      [null, 'no-room'],
      [0, null],
    ])
  })

  it('leaves a volume out when the GPU’s 3D textures are too small for it', () => {
    const [plan] = planVolumeLevels([{ levels: WIDE_LEVELS, channelCount: 1 }], {
      voxelBudget: BUDGET,
      maxTextureSize: 128,
    })

    expect(plan).toMatchObject({ level: null, aloneLevel: null, leftOut: 'too-large' })
  })
})

describe('volumeOffset', () => {
  it('puts a layer’s centre against the image’s, from their origins and extents', () => {
    const image = {
      level: { width: 100, height: 50, depth: 10, voxelSize: { x: 1, y: 1, z: 2 } },
      origin: { x: 0, y: 0 },
    }
    const layer = {
      level: { width: 40, height: 20, depth: 5, voxelSize: { x: 1, y: 1, z: 2 } },
      origin: { x: 20, y: 10 },
    }

    // Centres: image (50, 25, 10), layer (40, 20, 5). World y falls as rows
    // go down.
    expect(volumeOffset(layer, image)).toEqual([-10, 5, -5])
    expect(volumeOffset(image, image)).toEqual([0, -0, 0])
  })

  it('places a coarser level of a layer by its own voxel size', () => {
    const image = {
      level: { width: 100, height: 100, depth: 10, voxelSize: { x: 1, y: 1, z: 1 } },
      origin: { x: 0, y: 0 },
    }
    // The same 100 x 100 extent, read at half the resolution.
    const layer = {
      level: { width: 50, height: 50, depth: 10, voxelSize: { x: 2, y: 2, z: 1 } },
      origin: { x: 0, y: 0 },
    }

    expect(volumeOffset(layer, image)).toEqual([0, -0, 0])
  })

  it('treats an unknown plane spacing as a voxel as thick as it is wide', () => {
    const image = {
      level: { width: 10, height: 10, depth: 10, voxelSize: { x: 1, y: 1, z: 1 } },
      origin: { x: 0, y: 0 },
    }
    const layer = {
      level: { width: 10, height: 10, depth: 10, voxelSize: { x: 2, y: 2 } },
      origin: { x: 0, y: 0 },
    }

    // z extents 10 and 20.
    expect(volumeOffset(layer, image)[2]).toBe(5)
  })
})

describe('volumeExtent', () => {
  it('uses the plane spacing and stretches depth', () => {
    expect(
      volumeExtent({
        width: 10,
        height: 20,
        depth: 5,
        voxelSize: { x: 0.5, y: 0.5, z: 2 },
      }),
    ).toEqual([5, 10, 10])
    expect(
      volumeExtent(
        { width: 10, height: 20, depth: 5, voxelSize: { x: 0.5, y: 0.5, z: 2 } },
        3,
      ),
    ).toEqual([5, 10, 30])
  })

  it('makes planes as thick as a voxel is wide when the spacing is unknown', () => {
    expect(
      volumeExtent({ width: 10, height: 20, depth: 5, voxelSize: { x: 4, y: 4 } }),
    ).toEqual([40, 80, 20])
    // Every 2nd plane, each standing for two.
    expect(
      volumeExtent({
        width: 10,
        height: 20,
        depth: 3,
        voxelSize: { x: 4, y: 4 },
        planeStride: 2,
      }),
    ).toEqual([40, 80, 24])
  })
})

describe('volumePlaneStrideChoices', () => {
  it('offers powers of two while four planes or more are left', () => {
    expect(volumePlaneStrideChoices(194)).toEqual([1, 2, 4, 8, 16, 32, 64])
    expect(volumePlaneStrideChoices(21)).toEqual([1, 2, 4])
    expect(volumePlaneStrideChoices(7)).toEqual([1, 2])
    expect(volumePlaneStrideChoices(5)).toEqual([1])
  })
})

describe('volumeTextureData', () => {
  it('uploads 8-bit volumes as they are', () => {
    const data = new Uint8Array([0, 128, 255, 7])
    const texture = volumeTextureData({ data, width: 2, height: 2, depth: 1 })

    expect(texture).toMatchObject({ format: 'r8unorm', scale: 255 })
    expect(texture.data).toBe(data)
  })

  it('scales 16-bit volumes into half floats by their largest value', () => {
    const texture = volumeTextureData({
      data: new Uint16Array([0, 1000, 4000, 2000]),
      width: 4,
      height: 1,
      depth: 1,
    })

    expect(texture).toMatchObject({ format: 'r16float', scale: 4000 })
    expect(Array.from(texture.data)).toEqual([0, 0.25, 1, 0.5].map(float16Bits))
  })

  it('keeps the sign of signed and float volumes', () => {
    expect(
      Array.from(
        volumeTextureData({
          data: new Int16Array([-200, 100]),
          width: 2,
          height: 1,
          depth: 1,
        }).data,
      ),
    ).toEqual([-1, 0.5].map(float16Bits))
    expect(
      volumeTextureData({
        data: new Float32Array([0.5, -0.25]),
        width: 2,
        height: 1,
        depth: 1,
      }),
    ).toMatchObject({ scale: 0.5 })
  })
})

describe('float16Bits', () => {
  it('encodes normal, subnormal and out-of-range values', () => {
    expect(float16Bits(0)).toBe(0x0000)
    expect(float16Bits(-0)).toBe(0x8000)
    expect(float16Bits(1)).toBe(0x3c00)
    expect(float16Bits(-2)).toBe(0xc000)
    expect(float16Bits(0.5)).toBe(0x3800)
    expect(float16Bits(65504)).toBe(0x7bff)
    expect(float16Bits(1e6)).toBe(0x7c00)
    expect(float16Bits(Number.NaN) & 0x7e00).toBe(0x7e00)
    // The smallest subnormal half float, and values that round to zero.
    expect(float16Bits(2 ** -24)).toBe(0x0001)
    expect(float16Bits(2 ** -26)).toBe(0x0000)
    // 1 + 2^-11 is halfway between 1 and the next half float; it rounds up.
    expect(float16Bits(1 + 2 ** -11)).toBe(0x3c01)
    expect(float16Bits(1 + 2 ** -12)).toBe(0x3c00)
  })
})
