import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImageChannel } from '../../data/morphologyImage'
import type { ImportedSegmentation } from '../../datasets/importedSegmentation'
import type { SegmentedImageSummary } from '../../datasets/segmentedImageModel'
import { SpatialDataShapesBuilder } from '../../datasets/spatialDataShapes'
import { fakeCellImage } from '../../test/cellImageFixtures'
import { IDLE_IMAGE_CELLS_STATE, type ImageCellsState } from './imageCellsState'
import { useImageCellsModel, type UseImageCellsModelInput } from './useImageCellsModel'

// A 64 x 64 image at 1 µm/px with three levels, whose every tile reads
// `tileBytes`.
function channels(tileBytes = 1024 ** 2, count = 2): readonly MorphologyImageChannel[] {
  const { loader } = fakeCellImage({
    width: 64,
    height: 64,
    levels: 3,
    tileSize: 16,
    pixel: () => 1,
  })
  const sized = {
    ...loader,
    tileReadBytes: async (_level: number, tiles: readonly unknown[]) =>
      tiles.length * tileBytes,
  } as unknown as ImagePyramidLoader

  return Array.from({ length: count }, (_, index) => ({
    info: { id: `Channel:${index.toString()}`, index, name: `C${index.toString()}` },
    loader: sized,
  })) as unknown as readonly MorphologyImageChannel[]
}

// Cells of `size` µm square: 64 µm² for 8, which level 1 (2 µm/px) holds 16
// pixels of and level 0 64.
function segmentation(size = 8, polygons = true): ImportedSegmentation {
  const builder = new SpatialDataShapesBuilder()
  builder.addPolygon('a', [0, 0, size, 0, size, size, 0, size])
  return {
    source: {
      url: 'https://example.test/cells.geojson',
      format: 'geojson',
      coordinates: 'pixels',
    },
    name: 'cells.geojson',
    ...(polygons ? { polygons: builder.build() } : {}),
  } as unknown as ImportedSegmentation
}

function input(
  overrides: Partial<UseImageCellsModelInput> = {},
): UseImageCellsModelInput {
  const imageChannels = overrides.channels ?? channels()
  return {
    platformKind: 'image',
    segmentation: segmentation(),
    imageLoader: imageChannels[0]?.loader ?? null,
    channels: imageChannels,
    state: IDLE_IMAGE_CELLS_STATE,
    onMeasure: vi.fn(),
    onCancelMeasuring: vi.fn(),
    onImageOnly: vi.fn(),
    linkLevel: null,
    onLinkLevelUsed: vi.fn(),
    ...overrides,
  }
}

describe('useImageCellsModel', () => {
  it('offers nothing without a segmentation', () => {
    expect(
      renderHook(() => useImageCellsModel(input({ segmentation: null }))).result.current,
    ).toBeNull()
    expect(
      renderHook(() =>
        useImageCellsModel(input({ segmentation: segmentation(8, false) })),
      ).result.current,
    ).toMatchObject({ kind: 'unavailable' })
  })

  it('turns a mask’s labels into cells at the level for its typical cell', async () => {
    // 144 µm²: 36 pixels at level 1, 9 at level 2.
    const mask = {
      ...segmentation(8, false),
      typicalCellArea: vi.fn(async () => 144),
    } as unknown as ImportedSegmentation
    const props = input({ segmentation: mask })
    const { result } = renderHook(() => useImageCellsModel(props))

    await waitFor(() => {
      expect(result.current).toMatchObject({
        kind: 'measure',
        cellsFrom: 'labels',
        level: 1,
        refusal: null,
      })
    })

    act(() => {
      if (result.current?.kind === 'measure') result.current.onMeasure()
    })
    expect(props.onMeasure).toHaveBeenCalledWith(expect.objectContaining({ level: 1 }))
  })

  it('starts at the coarsest level whose cells hold 25 pixels, and measures there', async () => {
    const props = input({ segmentation: segmentation(12) })
    const { result } = renderHook(() => useImageCellsModel(props))
    const model = result.current

    // 144 µm²: 36 pixels at level 1, 9 at level 2.
    expect(model).toMatchObject({ kind: 'measure', level: 1, channelCount: 2 })
    await waitFor(() => {
      expect(result.current?.kind === 'measure' && result.current.read).toEqual({
        bytes: 2 * 4 * 1024 ** 2,
        exact: true,
      })
    })
    if (result.current?.kind !== 'measure') throw new Error('Expected measure')
    expect(result.current.levels.map((option) => option.label)).toEqual([
      'Level 0 · 1 µm/px · 32 MiB',
      'Level 1 · 2 µm/px · 8.0 MiB (default)',
      'Level 2 · 4 µm/px · 2.0 MiB',
    ])

    act(() => {
      if (result.current?.kind === 'measure') result.current.onMeasure()
    })

    expect(props.onMeasure).toHaveBeenCalledWith({
      segmentation: props.segmentation?.source,
      level: 1,
      opened: props.segmentation,
    })
  })

  it('asks before a read over 4 GiB and refuses one over 32 GiB', async () => {
    // Level 0 (the default for 8 µm cells): 16 tiles of 2 channels.
    const asking = input({ channels: channels(0.15 * 1024 ** 3) })
    const { result } = renderHook(() => useImageCellsModel(asking))
    await waitFor(() => {
      expect(result.current).toMatchObject({ decision: 'ask' })
    })

    act(() => {
      if (result.current?.kind === 'measure') result.current.onMeasure()
    })
    expect(result.current).toMatchObject({ confirming: true })
    expect(asking.onMeasure).not.toHaveBeenCalled()
    act(() => {
      if (result.current?.kind === 'measure') result.current.onConfirm()
    })
    expect(asking.onMeasure).toHaveBeenCalledTimes(1)

    const refusing = input({ channels: channels(5 * 1024 ** 3) })
    const refused = renderHook(() => useImageCellsModel(refusing))
    await waitFor(() => {
      expect(refused.result.current).toMatchObject({ decision: 'refuse' })
    })
    act(() => {
      if (refused.result.current?.kind === 'measure') refused.result.current.onMeasure()
    })
    expect(refusing.onMeasure).not.toHaveBeenCalled()
  })

  it('measures a link’s level once the read is known to be within the budget', async () => {
    const props = input({ linkLevel: 0 })
    renderHook(() => useImageCellsModel(props))

    await waitFor(() => {
      expect(props.onMeasure).toHaveBeenCalledWith(expect.objectContaining({ level: 0 }))
    })
    expect(props.onLinkLevelUsed).toHaveBeenCalled()
  })

  it('asks for a link’s level above the budget rather than reading it', async () => {
    const props = input({ linkLevel: 0, channels: channels(0.3 * 1024 ** 3) })
    const { result } = renderHook(() => useImageCellsModel(props))

    await waitFor(() => {
      expect(result.current).toMatchObject({
        level: 0,
        decision: 'ask',
        confirming: true,
      })
    })
    expect(props.onMeasure).not.toHaveBeenCalled()
  })

  it('shows the measurement under way, and the cells view’s summary', () => {
    const view = { segmentation: segmentation().source, level: 1 }
    const measuring: ImageCellsState = {
      status: 'measuring',
      url: 'https://example.test/image.ome.zarr',
      view,
      progress: {
        stage: 'measuring',
        channel: 'CD3',
        channelsDone: 1,
        channelCount: 4,
        fraction: 0.4,
      },
    }

    expect(
      renderHook(() => useImageCellsModel(input({ state: measuring }))).result.current,
    ).toMatchObject({ measuring: { detail: 'CD3, 2 of 4 channels', progress: 0.4 } })

    const summary = { cellCount: 12 } as unknown as SegmentedImageSummary
    const onImageOnly = vi.fn()
    const cells = renderHook(() =>
      useImageCellsModel(
        input({
          platformKind: 'image-cells',
          segmentation: null,
          onImageOnly,
          state: { status: 'ready', url: measuring.url, view, summary },
        }),
      ),
    ).result.current

    expect(cells).toMatchObject({ kind: 'cells', summary })
    if (cells?.kind === 'cells') cells.onImageOnly()
    expect(onImageOnly).toHaveBeenCalled()
  })

  it('waits for the image, then takes one without channels as nothing to read', () => {
    const [first] = channels()
    expect(
      renderHook(() => useImageCellsModel(input({ imageLoader: null }))).result.current,
    ).toMatchObject({ kind: 'unavailable', reason: 'The image is still opening.' })
    expect(
      renderHook(() =>
        useImageCellsModel(input({ imageLoader: first?.loader ?? null, channels: [] })),
      ).result.current,
    ).toMatchObject({ kind: 'measure', levels: [], channelCount: 0, decision: 'measure' })
  })

  it('turns an RGB image’s outlines into cells without reading it', () => {
    const rgb = channels().map((channel) => ({
      ...channel,
      info: { ...channel.info, samplesPerPixel: 3 },
    }))
    const model = renderHook(() => useImageCellsModel(input({ channels: rgb }))).result
      .current

    expect(model).toMatchObject({
      kind: 'measure',
      levels: [],
      channelCount: 0,
      skippedChannels: 2,
      read: { bytes: 0, exact: true },
      decision: 'measure',
    })
  })
})
