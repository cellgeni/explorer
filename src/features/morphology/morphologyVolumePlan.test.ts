import { describe, expect, it, vi } from 'vitest'
import { micrometers } from '../../data/coords'
import type { ImagePyramidLoader, ImagePyramidVolumeLevel } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { ImageFramePlacement } from '../../data/coords'
import type { MorphologyChannelSetting } from './morphologyChannels'
import {
  IMAGE_VOLUME_ID,
  morphologyVolumeReader,
  planMorphologyVolumes,
  type MorphologyVolumeInput,
} from './morphologyVolumePlan'

function level(
  index: number,
  width: number,
  height: number,
  depth: number,
  voxel = 2 ** index,
): ImagePyramidVolumeLevel {
  return {
    level: index,
    width,
    height,
    depth,
    voxelSize: { x: voxel, y: voxel, z: 2 },
  }
}

interface StackOptions {
  readonly levels?: readonly ImagePyramidVolumeLevel[]
  readonly channels?: number
  // The image's top-left corner in the dataset.
  readonly origin?: { readonly x: number; readonly y: number }
  readonly placement?: ImageFramePlacement
  // A 2D image: no volume levels.
  readonly flat?: boolean
}

// A z-stack image of one or more channels, or a flat one.
function stackImage(url: string, options: StackOptions = {}): MorphologyImage {
  const origin = options.origin ?? { x: 0, y: 0 }
  const levels = options.levels ?? [level(0, 100, 50, 10, 1)]
  const loader = {
    url,
    ...(options.flat === true
      ? {}
      : { volumeLevels: () => levels, loadVolume: () => Promise.reject(new Error('')) }),
    tileBounds: () => ({
      minX: micrometers(origin.x),
      minY: micrometers(origin.y),
      maxX: micrometers(origin.x + 1),
      maxY: micrometers(origin.y + 1),
    }),
    ...(options.placement === undefined ? {} : { placement: options.placement }),
  } as unknown as ImagePyramidLoader
  const channelLoaders = Array.from(
    { length: options.channels ?? 1 },
    (_unused, index) => ({
      info: {
        id: `${url}:${index.toString()}`,
        index,
        name: `Channel ${index.toString()}`,
        color: [255, 255, 255] as const,
        contrast: { min: 0, max: 255 },
      },
      loader,
    }),
  )

  return {
    url,
    loader,
    channels: channelLoaders.map((channel) => channel.info),
    channelLoaders,
  }
}

function input(id: string, image: MorphologyImage): MorphologyVolumeInput {
  return { id, label: `${id}.ome.tif`, image, channels: image.channelLoaders }
}

function settingsFor(
  inputs: readonly MorphologyVolumeInput[],
  disabled: readonly string[] = [],
): readonly MorphologyChannelSetting[] {
  return inputs.flatMap((source) =>
    source.channels.map((channel) => ({
      id: channel.info.id,
      enabled: !disabled.includes(channel.info.id),
      color: channel.info.color,
      contrastMin: 0,
      contrastMax: 255,
    })),
  )
}

// The dataset image's own volume plus any layers, all channels on.
function plan(
  inputs: readonly MorphologyVolumeInput[],
  disabled: readonly string[] = [],
) {
  return planMorphologyVolumes(inputs, settingsFor(inputs, disabled))
}

describe('planMorphologyVolumes', () => {
  it('plans the dataset image alone at the finest level that fits', () => {
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const [planned] = plan([image])

    expect(planned).toMatchObject({
      id: IMAGE_VOLUME_ID,
      level: { level: 0 },
      sharesBudget: false,
      leftOut: null,
      offset: [0, 0, 0],
    })
    expect(planned?.sourceKey).toBe('https://example.test/a.ome.tif\n0\n')
    expect(planned?.drawnChannels).toHaveLength(1)
  })

  it('reads another volume for another position, but not for another z plane', () => {
    const at = (url: string, position: number) => {
      const image = stackImage(url)
      return plan([
        input(IMAGE_VOLUME_ID, {
          ...image,
          positions: { sizeP: 3, position },
        }),
      ])[0]?.sourceKey
    }

    expect(at('https://example.test/a.czi#z=4&p=1', 1)).toBe(
      'https://example.test/a.czi#p=1\n0\n',
    )
    expect(at('https://example.test/a.czi#z=9&p=1', 1)).toBe(
      at('https://example.test/a.czi#z=4&p=1', 1),
    )
    expect(at('https://example.test/a.czi#p=2', 2)).not.toBe(
      at('https://example.test/a.czi#p=1', 1),
    )
  })

  it('places a layer by its own origin and voxel size against the image', () => {
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const layer = input(
      'custom-layer:1',
      stackImage('https://example.test/b.ome.tif', {
        levels: [level(0, 40, 20, 5, 1)],
        origin: { x: 20, y: 10 },
      }),
    )
    const [, planned] = plan([image, layer])

    // Image: 100 x 50 x 20 from the origin, centre (50, 25, 10); layer: 40 x
    // 20 x 10 from (20, 10), centre (40, 20, 5). World y falls as rows go
    // down.
    expect(planned).toMatchObject({
      level: { level: 0 },
      leftOut: null,
      offset: [-10, 5, -5],
    })
  })

  it('places a layer read at a coarser level over the same extent', () => {
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const layer = input(
      'custom-layer:1',
      stackImage('https://example.test/b.ome.tif', {
        // 100 x 50 pixels of 1 um, and half that at 2 um: the same extent.
        levels: [level(0, 100, 50, 10, 1), level(1, 50, 25, 10, 2)],
      }),
    )
    const [, planned] = planMorphologyVolumes([image, layer], settingsFor([image, layer]))

    expect(planned?.offset).toEqual([0, -0, 0])
  })

  it('reads the volumes at coarser levels when they share the memory, and says so', () => {
    // Each is 40 Mi voxels at level 0, 10 Mi at level 1.
    const stack = (url: string) =>
      stackImage(url, {
        levels: [level(0, 1000, 1000, 40, 1), level(1, 500, 500, 40, 2)],
      })
    const image = input(IMAGE_VOLUME_ID, stack('https://example.test/a.ome.tif'))
    const layer = input('custom-layer:1', stack('https://example.test/b.ome.tif'))
    const [planned, plannedLayer] = plan([image, layer])

    // 40M + 40M is over 64 Mi; the layer, which has the lower priority, steps.
    expect(planned).toMatchObject({ level: { level: 0 }, sharesBudget: false })
    expect(plannedLayer).toMatchObject({ level: { level: 1 }, sharesBudget: true })
    expect(plannedLayer?.sourceKey).toBe('https://example.test/b.ome.tif\n1\n')
  })

  it('counts a layer’s enabled channels against the memory, and not a layer with none', () => {
    const stack = (url: string, channels: number) =>
      stackImage(url, {
        channels,
        levels: [level(0, 1000, 1000, 20, 1), level(1, 500, 500, 20, 2)],
      })
    const image = input(IMAGE_VOLUME_ID, stack('https://example.test/a.ome.tif', 1))
    const layer = input('custom-layer:1', stack('https://example.test/b.ome.tif', 3))
    // 20 Mi + 3 x 20 Mi is over 64 Mi, and 20 Mi + 3 x 5 Mi is not.
    const all = plan([image, layer])

    expect(all.map((planned) => planned.level?.level)).toEqual([0, 1])

    // With the layer’s channels off it takes no memory and plans no level.
    const off = plan(
      [image, layer],
      layer.channels.map((channel) => channel.info.id),
    )

    expect(off[1]).toMatchObject({ level: null, leftOut: null, sourceKey: null })
    expect(off[0]?.sharesBudget).toBe(false)
  })

  it('draws the first six enabled channels of a layer', () => {
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const layer = input(
      'custom-layer:1',
      stackImage('https://example.test/b.ome.tif', {
        channels: 8,
        levels: [level(0, 10, 10, 10, 1)],
      }),
    )
    const [, planned] = plan([image, layer], [layer.channels[1]?.info.id ?? ''])

    expect(planned?.enabledChannels).toHaveLength(7)
    expect(planned?.drawnChannels.map((channel) => channel.info.index)).toEqual([
      0, 2, 3, 4, 5, 6,
    ])
  })

  it('leaves out a layer that is not a z-stack, rather than guessing a z for it', () => {
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const flat = input(
      'custom-layer:1',
      stackImage('https://example.test/b.ome.tif', { flat: true }),
    )
    const [, planned] = plan([image, flat])

    expect(planned).toMatchObject({ level: null, leftOut: 'not-stack', sourceKey: null })
  })

  it('leaves out a layer whose axes are flipped or swapped, or all of them if the image’s are', () => {
    const placement = { a: 0, b: 1, c: 0, d: 1, e: 0, f: 0 } as ImageFramePlacement
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const turned = input(
      'custom-layer:1',
      stackImage('https://example.test/b.ome.tif', { placement }),
    )
    const plain = input('custom-layer:2', stackImage('https://example.test/c.ome.tif'))

    expect(plan([image, turned, plain]).map((planned) => planned.leftOut)).toEqual([
      null,
      'placement',
      null,
    ])

    const turnedImage = input(
      IMAGE_VOLUME_ID,
      stackImage('https://example.test/a.ome.tif', { placement }),
    )

    expect(plan([turnedImage, plain])[1]).toMatchObject({
      leftOut: 'placement',
      level: null,
    })
    // The image itself is drawn as it is stored.
    expect(plan([turnedImage, plain])[0]?.level).not.toBeNull()
  })

  it('leaves out a layer too large even at its coarsest level, and one with no room', () => {
    const image = input(
      IMAGE_VOLUME_ID,
      stackImage('https://example.test/a.ome.tif', {
        levels: [level(0, 1000, 1000, 40, 1)],
      }),
    )
    const huge = input(
      'custom-layer:1',
      stackImage('https://example.test/b.ome.tif', {
        levels: [level(0, 9000, 9000, 40, 1)],
      }),
    )
    const crowded = input(
      'custom-layer:2',
      stackImage('https://example.test/c.ome.tif', {
        levels: [level(0, 800, 1000, 40, 1)],
      }),
    )

    expect(plan([image, huge, crowded]).map((planned) => planned.leftOut)).toEqual([
      null,
      'too-large',
      'no-room',
    ])
  })

  it('reads no layer while the dataset image cannot be drawn', () => {
    const image = input(
      IMAGE_VOLUME_ID,
      stackImage('https://example.test/a.ome.tif', {
        levels: [level(0, 9000, 9000, 40, 1)],
      }),
    )
    const layer = input('custom-layer:1', stackImage('https://example.test/b.ome.tif'))
    const planned = plan([image, layer])

    expect(planned[0]).toMatchObject({ level: null, leftOut: 'too-large' })
    expect(planned[1]).toMatchObject({ level: null, leftOut: null, sourceKey: null })
  })

  it('keeps the same levels for the same image while only settings change', () => {
    const image = input(IMAGE_VOLUME_ID, stackImage('https://example.test/a.ome.tif'))
    const first = plan([image])[0]?.level
    const second = planMorphologyVolumes(
      [image],
      settingsFor([image]).map((setting) => ({ ...setting, contrastMax: 99 })),
    )[0]?.level

    expect(second).toBe(first)
  })
})

describe('morphologyVolumeReader', () => {
  it('keeps its levels across the z planes of a stack, which are other images of its loader', () => {
    const image = stackImage('https://example.test/a.ome.zarr')
    const otherPlane = { ...image, channelLoaders: [...image.channelLoaders] }

    expect(morphologyVolumeReader(otherPlane)?.levels).toBe(
      morphologyVolumeReader(image)?.levels,
    )
  })

  it('is null for an image that is not a z-stack', () => {
    expect(morphologyVolumeReader(null)).toBeNull()
    expect(
      morphologyVolumeReader(
        stackImage('https://example.test/a.ome.tif', { flat: true }),
      ),
    ).toBeNull()
  })

  it('reads an OME-Zarr channel with its own loader, at the level asked for', async () => {
    const image = stackImage('https://example.test/a.ome.zarr')
    const volume = { data: new Uint8Array(1), width: 1, height: 1, depth: 1 }
    const loadVolume = vi.fn(() => Promise.resolve(volume))
    const channel = {
      ...(image.channelLoaders[0] as NonNullable<(typeof image.channelLoaders)[0]>),
      loader: { loadVolume } as unknown as ImagePyramidLoader,
    }

    await expect(morphologyVolumeReader(image)?.load(channel, 1)).resolves.toBe(volume)
    expect(loadVolume).toHaveBeenCalledWith(1, undefined, undefined)
  })
})
