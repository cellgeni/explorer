import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type {
  ImagePyramidLoader,
  ImagePyramidVolume,
  ImagePyramidVolumeLevel,
} from '../../data/imagePyramid'
import { micrometers } from '../../data/coords'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { CustomMorphologyLayer } from './customMorphologyLayers'
import type { MorphologyChannelSetting } from './morphologyChannels'
import {
  morphologyVolumeLevels,
  useMorphologyVolumeWorkflow,
  type MorphologyVolumeChannel,
} from './useMorphologyVolumeWorkflow'

const LEVELS: readonly ImagePyramidVolumeLevel[] = [
  { level: 0, width: 4, height: 2, depth: 3, voxelSize: { x: 1, y: 1 } },
]

interface Read {
  readonly channelId: string
  readonly level: number
  readonly signal: AbortSignal | undefined
  readonly onProgress: ((planesRead: number) => void) | undefined
  readonly resolve: (volume: ImagePyramidVolume) => void
  readonly reject: (error: unknown) => void
}

function volumeImage(
  url: string,
  reads: Read[],
  channelIds: readonly string[] = ['A', 'B'],
  timePoint?: number,
): MorphologyImage {
  const loader = (channelId: string) =>
    ({
      url,
      volumeLevels: () => LEVELS,
      loadVolume: (
        level: number,
        signal?: AbortSignal,
        onProgress?: (planesRead: number) => void,
      ) =>
        new Promise<ImagePyramidVolume>((resolve, reject) => {
          reads.push({ channelId, level, signal, onProgress, resolve, reject })
        }),
    }) as unknown as ImagePyramidLoader
  const channels = channelIds.map((id, index) => ({
    info: {
      id,
      index,
      name: `Channel ${id}`,
      color: [255, 255, 255] as const,
      contrast: { min: 0, max: 255 },
    },
    loader: loader(id),
  }))

  return {
    url,
    loader: channels[0]?.loader ?? loader('A'),
    channels: channels.map((channel) => channel.info),
    channelLoaders: channels,
    ...(timePoint === undefined ? {} : { timeSeries: { sizeT: 4, timePoint } }),
  }
}

// The stack at a time point, as the plane workflow makes it.
function timePointImage(timePoint: number, reads: Read[]): MorphologyImage {
  return volumeImage(
    `https://example.test/stack.ome.zarr#t=${timePoint.toString()}`,
    reads,
    ['A', 'B'],
    timePoint,
  )
}

// The first value of each drawn channel's volume.
function drawnValues(state: { readonly channels: readonly MorphologyVolumeChannel[] }) {
  return state.channels.map((channel) => [channel.id, channel.texture.data[0]])
}

function settings(
  enabledIds: readonly string[],
  channelIds: readonly string[] = ['A', 'B'],
): readonly MorphologyChannelSetting[] {
  return channelIds.map((id) => ({
    id,
    enabled: enabledIds.includes(id),
    color: id === 'A' ? [255, 0, 0] : [0, 255, 0],
    contrastMin: 10,
    contrastMax: 200,
  }))
}

function volume(value: number): ImagePyramidVolume {
  return { data: new Uint8Array(24).fill(value), width: 4, height: 2, depth: 3 }
}

function renderWorkflow(initial: {
  image: MorphologyImage | null
  settings: readonly MorphologyChannelSetting[]
}) {
  return renderHook((props) => useMorphologyVolumeWorkflow(props), {
    initialProps: initial,
  })
}

describe('useMorphologyVolumeWorkflow', () => {
  it('reads the enabled channels and reports planes read', async () => {
    const reads: Read[] = []
    const image = volumeImage('https://example.test/stack.ome.zarr', reads)
    const { result } = renderWorkflow({ image, settings: settings(['A']) })

    expect(reads.map((read) => [read.channelId, read.level])).toEqual([['A', 0]])
    expect(result.current).toMatchObject({
      level: LEVELS[0],
      levelCount: 1,
      channels: [],
      enabledChannelCount: 1,
      progress: { planesRead: 0, planesTotal: 3 },
      error: null,
      frameShown: false,
    })

    act(() => {
      reads[0]?.onProgress?.(2)
    })
    expect(result.current.progress).toEqual({ planesRead: 2, planesTotal: 3 })

    await act(async () => {
      reads[0]?.resolve(volume(7))
      await Promise.resolve()
    })

    expect(result.current.progress).toBeNull()
    expect(result.current.frameShown).toBe(true)
    expect(result.current.channels).toHaveLength(1)
    expect(result.current.channels[0]).toMatchObject({
      id: 'A',
      color: [255, 0, 0],
      contrastMin: 10,
      contrastMax: 200,
      texture: { format: 'r8unorm', width: 4, height: 2, depth: 3 },
    })
  })

  it('reads the first six enabled channels and counts them all', () => {
    const reads: Read[] = []
    const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
    const { result } = renderWorkflow({
      image: volumeImage('https://example.test/stack.ome.zarr', reads, ids),
      settings: settings(['A', 'C', 'D', 'E', 'F', 'G', 'H'], ids),
    })

    expect(reads.map((read) => read.channelId)).toEqual(['A', 'C', 'D', 'E', 'F', 'G'])
    expect(result.current).toMatchObject({
      enabledChannelCount: 7,
      progress: { planesRead: 0, planesTotal: 18 },
    })
  })

  it('keeps volumes across z planes and reads a channel turned on', async () => {
    const reads: Read[] = []
    const { result, rerender } = renderWorkflow({
      image: volumeImage('https://example.test/stack.ome.zarr', reads),
      settings: settings(['A']),
    })

    await act(async () => {
      reads[0]?.resolve(volume(1))
      await Promise.resolve()
    })
    rerender({
      image: volumeImage('https://example.test/stack.ome.zarr#z=2', reads),
      settings: settings(['A', 'B']),
    })

    expect(reads.map((read) => read.channelId)).toEqual(['A', 'B'])
    expect(result.current.channels.map((channel) => channel.id)).toEqual(['A'])
    expect(result.current.progress).toEqual({ planesRead: 0, planesTotal: 3 })
  })

  it('reads another time point whole while the last stays drawn (plan 28-D11)', async () => {
    const reads: Read[] = []
    const { result, rerender } = renderWorkflow({
      image: timePointImage(0, reads),
      settings: settings(['A', 'B']),
    })

    await act(async () => {
      reads[0]?.resolve(volume(1))
      reads[1]?.resolve(volume(2))
      await Promise.resolve()
    })
    rerender({ image: timePointImage(1, reads), settings: settings(['A', 'B']) })

    expect(reads.map((read) => read.channelId)).toEqual(['A', 'B', 'A', 'B'])
    expect(drawnValues(result.current)).toEqual([
      ['A', 1],
      ['B', 2],
    ])
    expect(result.current).toMatchObject({
      progress: { planesRead: 0, planesTotal: 6 },
      frameShown: false,
    })

    // One channel of the new time point is not drawn without the other.
    await act(async () => {
      reads[2]?.resolve(volume(11))
      await Promise.resolve()
    })
    expect(drawnValues(result.current)).toEqual([
      ['A', 1],
      ['B', 2],
    ])

    await act(async () => {
      reads[3]?.resolve(volume(12))
      await Promise.resolve()
    })
    expect(drawnValues(result.current)).toEqual([
      ['A', 11],
      ['B', 12],
    ])
    expect(result.current).toMatchObject({ progress: null, frameShown: true })
  })

  it('stops a time point still being read for the next, keeping the drawn one', async () => {
    const reads: Read[] = []
    const { result, rerender } = renderWorkflow({
      image: timePointImage(0, reads),
      settings: settings(['A']),
    })

    await act(async () => {
      reads[0]?.resolve(volume(1))
      await Promise.resolve()
    })
    rerender({ image: timePointImage(1, reads), settings: settings(['A']) })
    rerender({ image: timePointImage(2, reads), settings: settings(['A']) })

    expect(reads.map((read) => read.signal?.aborted)).toEqual([false, true, false])
    expect(drawnValues(result.current)).toEqual([['A', 1]])

    // The stopped time point settles late and is not drawn.
    await act(async () => {
      reads[1]?.resolve(volume(11))
      await Promise.resolve()
    })
    expect(drawnValues(result.current)).toEqual([['A', 1]])

    await act(async () => {
      reads[2]?.resolve(volume(21))
      await Promise.resolve()
    })
    expect(drawnValues(result.current)).toEqual([['A', 21]])
    expect(result.current.frameShown).toBe(true)
  })

  it('draws the new time point once its channels are read or failed', async () => {
    const reads: Read[] = []
    const { result, rerender } = renderWorkflow({
      image: timePointImage(0, reads),
      settings: settings(['A', 'B']),
    })

    await act(async () => {
      reads[0]?.resolve(volume(1))
      reads[1]?.resolve(volume(2))
      await Promise.resolve()
    })
    rerender({ image: timePointImage(1, reads), settings: settings(['A', 'B']) })
    await act(async () => {
      reads[2]?.resolve(volume(11))
      reads[3]?.reject(new Error('404 Not Found'))
      await Promise.resolve()
    })

    expect(drawnValues(result.current)).toEqual([['A', 11]])
    expect(result.current).toMatchObject({
      error: 'Could not read Channel B in 3D: 404 Not Found',
      frameShown: true,
    })
  })

  it('reports the time point shown when no level fits the 3D view', () => {
    const reads: Read[] = []
    const image = volumeImage('https://example.test/huge.ome.zarr', reads)
    const loader = {
      ...image.loader,
      volumeLevels: () => [{ ...LEVELS[0], width: 100_000 }],
    } as unknown as ImagePyramidLoader
    const { result } = renderWorkflow({
      image: { ...image, loader },
      settings: settings(['A']),
    })

    expect(reads).toEqual([])
    expect(result.current).toMatchObject({ level: null, frameShown: true })
  })

  it('stops the read of a channel turned off', () => {
    const reads: Read[] = []
    const image = volumeImage('https://example.test/stack.ome.zarr', reads)
    const { result, rerender } = renderWorkflow({ image, settings: settings(['A']) })

    rerender({ image, settings: settings([]) })

    expect(reads[0]?.signal?.aborted).toBe(true)
    expect(result.current).toMatchObject({ enabledChannelCount: 0, progress: null })
  })

  it('keeps one read of a channel turned off and on while the first settles', async () => {
    const reads: Read[] = []
    const image = volumeImage('https://example.test/stack.ome.zarr', reads)
    const { rerender } = renderWorkflow({ image, settings: settings(['A']) })

    rerender({ image, settings: settings([]) })
    rerender({ image, settings: settings(['A']) })
    // The stopped read settles while its replacement is still reading.
    await act(async () => {
      reads[0]?.reject(new DOMException('Aborted', 'AbortError'))
      await Promise.resolve()
    })
    rerender({ image, settings: settings(['A']) })

    expect(reads.map((read) => read.signal?.aborted)).toEqual([true, false])
  })

  it('reports a failed read without reading it again', async () => {
    const reads: Read[] = []
    const image = volumeImage('https://example.test/stack.ome.zarr', reads)
    const { result, rerender } = renderWorkflow({ image, settings: settings(['A']) })

    await act(async () => {
      reads[0]?.reject(new Error('403 Forbidden'))
      await Promise.resolve()
    })
    rerender({ image, settings: settings(['A']) })

    expect(result.current.error).toBe('Could not read Channel A in 3D: 403 Forbidden')
    expect(result.current.progress).toBeNull()
    expect(reads).toHaveLength(1)
  })

  it('drops the volumes of another image', async () => {
    const reads: Read[] = []
    const { result, rerender } = renderWorkflow({
      image: volumeImage('https://example.test/stack.ome.zarr', reads),
      settings: settings(['A', 'B']),
    })

    await act(async () => {
      reads[0]?.resolve(volume(1))
      await Promise.resolve()
    })
    rerender({
      image: volumeImage('https://example.test/other.ome.zarr', reads),
      settings: settings(['A', 'B']),
    })

    expect(result.current.channels).toEqual([])
    expect(reads.map((read) => read.signal?.aborted)).toEqual([false, true, false, false])

    // The first image's channel B arrives late and is not shown.
    await act(async () => {
      reads[1]?.resolve(volume(2))
      reads[2]?.resolve(volume(3))
      await Promise.resolve()
    })
    expect(result.current.channels.map((channel) => channel.id)).toEqual(['A'])
  })

  it('stops and ignores the reads of earlier images that settle late', async () => {
    const reads: Read[] = []
    const { result, rerender } = renderWorkflow({
      image: volumeImage('https://example.test/first.ome.zarr', reads),
      settings: settings(['A']),
    })

    rerender({
      image: volumeImage('https://example.test/second.ome.zarr', reads),
      settings: settings(['A']),
    })

    // The first image's stopped read rejects after the second image's starts.
    await act(async () => {
      reads[0]?.reject(new DOMException('The read was stopped', 'AbortError'))
      await Promise.resolve()
    })
    rerender({
      image: volumeImage('https://example.test/third.ome.zarr', reads),
      settings: settings(['A']),
    })

    expect(reads.map((read) => read.signal?.aborted)).toEqual([true, true, false])

    // The second image's read settles after the third image's.
    await act(async () => {
      reads[2]?.resolve(volume(3))
      await Promise.resolve()
    })
    await act(async () => {
      reads[1]?.onProgress?.(2)
      reads[1]?.resolve(volume(2))
      await Promise.resolve()
    })

    expect(reads).toHaveLength(3)
    expect(result.current).toMatchObject({ progress: null, error: null })
    expect(result.current.channels.map((channel) => channel.texture.data[0])).toEqual([3])
  })

  it('stops reading when it unmounts', () => {
    const reads: Read[] = []
    const { unmount } = renderWorkflow({
      image: volumeImage('https://example.test/stack.ome.zarr', reads),
      settings: settings(['A', 'B']),
    })

    unmount()

    expect(reads.map((read) => read.signal?.aborted)).toEqual([true, true])
  })
})

// Stacks of `levels`, whose channel reads are recorded with the stack's name.
interface StackRead extends Read {
  readonly stack: string
}

function stackLevel(index: number, width: number, height: number, depth = 3) {
  return {
    level: index,
    width,
    height,
    depth,
    voxelSize: { x: 2 ** index, y: 2 ** index, z: 2 },
  }
}

function stack(
  name: string,
  reads: StackRead[],
  levels: readonly ImagePyramidVolumeLevel[],
  channelIds: readonly string[] = ['A'],
  origin = { x: 0, y: 0 },
): MorphologyImage {
  const loader = (channelId: string) =>
    ({
      url: `https://example.test/${name}.ome.zarr`,
      volumeLevels: () => levels,
      tileBounds: () => ({
        minX: micrometers(origin.x),
        minY: micrometers(origin.y),
        maxX: micrometers(origin.x + 1),
        maxY: micrometers(origin.y + 1),
      }),
      loadVolume: (
        level: number,
        signal?: AbortSignal,
        onProgress?: (planesRead: number) => void,
      ) =>
        new Promise<ImagePyramidVolume>((resolve, reject) => {
          reads.push({
            stack: name,
            channelId,
            level,
            signal,
            onProgress,
            resolve,
            reject,
          })
        }),
    }) as unknown as ImagePyramidLoader
  const channels = channelIds.map((id, index) => ({
    info: {
      id,
      index,
      name: `${name} ${id}`,
      color: [255, 255, 255] as const,
      contrast: { min: 0, max: 255 },
    },
    loader: loader(id),
  }))

  return {
    url: `https://example.test/${name}.ome.zarr`,
    loader: channels[0]?.loader ?? loader('A'),
    channels: channels.map((channel) => channel.info),
    channelLoaders: channels,
  }
}

// A custom layer of the stack, its channel ids prefixed as layers' are.
function layerOf(id: string, image: MorphologyImage): CustomMorphologyLayer {
  return {
    id,
    label: `${id}.ome.zarr`,
    image,
    channels: image.channelLoaders.map((channel) => ({
      ...channel,
      info: { ...channel.info, id: `${id}:${channel.info.id}` },
    })),
  }
}

function layerSettings(
  layers: readonly CustomMorphologyLayer[],
  enabled = true,
): readonly MorphologyChannelSetting[] {
  return layers.flatMap((layer) =>
    layer.channels.map((channel) => ({
      id: channel.info.id,
      enabled,
      color: [0, 255, 0] as const,
      contrastMin: 1,
      contrastMax: 100,
    })),
  )
}

describe('custom image layers in the 3D view', () => {
  const small = [stackLevel(0, 4, 2)]

  function renderWithLayers(
    image: MorphologyImage,
    layers: readonly CustomMorphologyLayer[],
    settingsOf: readonly MorphologyChannelSetting[] = [
      ...settings(['A']),
      ...layerSettings(layers),
    ],
  ) {
    return renderHook(
      (props: {
        image: MorphologyImage
        layers: readonly CustomMorphologyLayer[]
        settings: readonly MorphologyChannelSetting[]
      }) => useMorphologyVolumeWorkflow(props),
      { initialProps: { image, layers, settings: settingsOf } },
    )
  }

  it('reads each layer’s channels at its own level, and reports them apart', async () => {
    const reads: StackRead[] = []
    const image = stack('image', reads, small)
    const layer = layerOf('custom-layer:1', stack('layer', reads, small, ['A', 'B']))
    const { result } = renderWithLayers(image, [layer])

    expect(reads.map((read) => [read.stack, read.channelId])).toEqual([
      ['image', 'A'],
      ['layer', 'A'],
      ['layer', 'B'],
    ])
    expect(result.current.layers).toMatchObject([
      {
        id: 'custom-layer:1',
        label: 'custom-layer:1.ome.zarr',
        level: small[0],
        enabledChannelCount: 2,
        progress: { planesRead: 0, planesTotal: 6 },
        leftOut: null,
        offset: [0, -0, 0],
      },
    ])

    act(() => {
      reads[1]?.onProgress?.(2)
    })
    expect(result.current.layers[0]?.progress).toEqual({ planesRead: 2, planesTotal: 6 })
    // The image's own progress is its own.
    expect(result.current.progress).toEqual({ planesRead: 0, planesTotal: 3 })

    await act(async () => {
      reads[0]?.resolve(volume(1))
      reads[1]?.resolve(volume(2))
      reads[2]?.resolve(volume(3))
      await Promise.resolve()
    })

    expect(drawnValues(result.current)).toEqual([['A', 1]])
    expect(drawnValues(result.current.layers[0] ?? { channels: [] })).toEqual([
      ['custom-layer:1:A', 2],
      ['custom-layer:1:B', 3],
    ])
    expect(result.current.layers[0]).toMatchObject({
      progress: null,
      channels: [{ color: [0, 255, 0], contrastMin: 1, contrastMax: 100 }, {}],
    })
    expect(result.current.frameShown).toBe(true)
  })

  it('reports a layer’s failed channel on the layer, not on the image', async () => {
    const reads: StackRead[] = []
    const layer = layerOf('custom-layer:1', stack('layer', reads, small))
    const { result } = renderWithLayers(stack('image', reads, small), [layer])

    await act(async () => {
      reads[1]?.reject(new Error('403 Forbidden'))
      await Promise.resolve()
    })

    expect(result.current.error).toBeNull()
    expect(result.current.layers[0]?.error).toBe(
      'Could not read layer A in 3D: 403 Forbidden',
    )
  })

  it('does not read a layer with no channel on, nor one that is not a z-stack', () => {
    const reads: StackRead[] = []
    const off = layerOf('custom-layer:1', stack('off', reads, small))
    const flatImage = stack('flat', reads, small)
    const flat = layerOf('custom-layer:2', {
      ...flatImage,
      loader: { url: flatImage.url } as unknown as ImagePyramidLoader,
    })
    const { result } = renderWithLayers(
      stack('image', reads, small),
      [off, flat],
      [...settings(['A']), ...layerSettings([off], false), ...layerSettings([flat])],
    )

    expect(reads.map((read) => read.stack)).toEqual(['image'])
    expect(result.current.layers.map((layer) => layer.leftOut)).toEqual([
      null,
      'not-stack',
    ])
  })

  it('reads the image at a coarser level when a layer joins and the two do not fit', () => {
    const reads: StackRead[] = []
    // The image is 40 Mi voxels at level 0 and 10 Mi at level 1; the layer
    // 30 Mi and 7.5 Mi.
    const image = stack('image', reads, [
      stackLevel(0, 1000, 1000, 40),
      stackLevel(1, 500, 500, 40),
    ])
    const layer = layerOf(
      'custom-layer:1',
      stack('layer', reads, [stackLevel(0, 1000, 750, 40), stackLevel(1, 500, 375, 40)]),
    )
    const { result, rerender } = renderWithLayers(image, [])

    expect(reads.map((read) => [read.stack, read.level])).toEqual([['image', 0]])
    expect(result.current.sharesBudget).toBe(false)

    rerender({
      image,
      layers: [layer],
      settings: [...settings(['A']), ...layerSettings([layer])],
    })

    // The larger volume, the image, steps coarser; its first read stops.
    expect(reads.map((read) => [read.stack, read.level, read.signal?.aborted])).toEqual([
      ['image', 0, true],
      ['image', 1, false],
      ['layer', 0, false],
    ])
    expect(result.current.sharesBudget).toBe(true)
    expect(result.current.level?.level).toBe(1)
    expect(result.current.layers[0]).toMatchObject({
      level: { level: 0 },
      sharesBudget: false,
    })
  })

  it('stops a layer’s reads and drops its volumes when it is removed', async () => {
    const reads: StackRead[] = []
    const image = stack('image', reads, small)
    const layer = layerOf('custom-layer:1', stack('layer', reads, small))
    const { result, rerender } = renderWithLayers(image, [layer])

    await act(async () => {
      reads[0]?.resolve(volume(1))
      await Promise.resolve()
    })
    rerender({ image, layers: [], settings: settings(['A']) })

    expect(reads[1]?.signal?.aborted).toBe(true)
    expect(reads[0]?.signal?.aborted).toBe(false)
    expect(result.current.layers).toEqual([])
    expect(drawnValues(result.current)).toEqual([['A', 1]])
    expect(reads).toHaveLength(2)
  })

  it('keeps the image’s drawn channels while a layer’s progress moves', async () => {
    const reads: StackRead[] = []
    const layer = layerOf('custom-layer:1', stack('layer', reads, small))
    const { result } = renderWithLayers(stack('image', reads, small), [layer])

    await act(async () => {
      reads[0]?.resolve(volume(1))
      await Promise.resolve()
    })
    const drawn = result.current.channels[0]

    act(() => {
      reads[1]?.onProgress?.(1)
    })

    expect(result.current.channels[0]).toBe(drawn)
  })

  it('places a layer against the image by where each starts in the dataset', () => {
    const reads: StackRead[] = []
    // The image is 4 x 2 voxels of 1 um with planes 2 um apart, from the
    // origin: centre (2, 1, 3). The layer is the same from (10, 4): centre
    // (12, 5, 3).
    const levels = [{ ...stackLevel(0, 4, 2), voxelSize: { x: 1, y: 1, z: 2 } }]
    const layer = layerOf(
      'custom-layer:1',
      stack('layer', reads, levels, ['A'], { x: 10, y: 4 }),
    )
    const { result } = renderWithLayers(stack('image', reads, levels), [layer])

    expect(result.current.layers[0]?.offset).toEqual([10, -4, 0])
  })
})

describe('a TIFF z-stack, whose planes are read one IFD at a time', () => {
  // Channels whose loaders cannot read a volume themselves; the image's
  // `volume` reads each channel by its index.
  function tiffStackImage(reads: Read[]): MorphologyImage {
    const channels = ['A', 'B'].map((id, index) => ({
      info: {
        id,
        index,
        name: `Channel ${id}`,
        color: [255, 255, 255] as const,
        contrast: { min: 0, max: 65_535 },
      },
      loader: {
        url: `https://example.test/stack.ome.tif#ifd=${index.toString()}`,
      } as unknown as ImagePyramidLoader,
    }))

    return {
      url: 'https://example.test/stack.ome.tif#ifd=1',
      loader: channels[0]?.loader as ImagePyramidLoader,
      channels: channels.map((channel) => channel.info),
      channelLoaders: channels,
      volume: {
        levels: () => LEVELS,
        loadChannel: (index, level, signal, onProgress) =>
          new Promise<ImagePyramidVolume>((resolve, reject) => {
            reads.push({
              channelId: channels[index]?.info.id ?? '?',
              level,
              signal,
              onProgress,
              resolve,
              reject,
            })
          }),
      },
    }
  }

  it('lists its levels and reads each enabled channel through the image', async () => {
    const reads: Read[] = []
    const image = tiffStackImage(reads)
    const { result } = renderWorkflow({ image, settings: settings(['B']) })

    expect(morphologyVolumeLevels(image)).toBe(LEVELS)
    expect(reads.map((read) => [read.channelId, read.level])).toEqual([['B', 0]])
    expect(result.current.progress).toEqual({ planesRead: 0, planesTotal: 3 })

    act(() => {
      reads[0]?.onProgress?.(1)
    })
    expect(result.current.progress).toEqual({ planesRead: 1, planesTotal: 3 })

    await act(async () => {
      reads[0]?.resolve(volume(5))
      await Promise.resolve()
    })
    expect(drawnValues(result.current)).toEqual([['B', 5]])
    expect(result.current.progress).toBeNull()
  })

  it('reports a plane that cannot be read as the channel’s error', async () => {
    const reads: Read[] = []
    const { result } = renderWorkflow({
      image: tiffStackImage(reads),
      settings: settings(['A']),
    })

    await act(async () => {
      reads[0]?.reject(new Error('Could not open z plane 3: HTTP 404'))
      await Promise.resolve()
    })

    expect(result.current.error).toBe(
      'Could not read Channel A in 3D: Could not open z plane 3: HTTP 404',
    )
  })
})

describe('morphologyVolumeLevels', () => {
  it('lists levels only for loaders that read volumes', () => {
    const image = volumeImage('https://example.test/stack.ome.zarr', [])

    expect(morphologyVolumeLevels(image)).toBe(LEVELS)
    expect(morphologyVolumeLevels(null)).toEqual([])
    expect(
      morphologyVolumeLevels({
        ...image,
        loader: { url: image.url } as unknown as ImagePyramidLoader,
      }),
    ).toEqual([])
  })
})
