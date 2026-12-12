import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../../data/coords'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { SegmentationSource } from '../../datasets/segmentationSource'
import { parseNpyHeader } from '../../numpy/npyFormat'
import { masksToFlows } from '../../segmentation/cellposeMasks'
import type { CellposeSegmenter } from '../../segmentation/cellposeSegmenter'
import { useSegmentRegion, type UseSegmentRegionInput } from './useSegmentRegion'

// A 64 x 64 image at 1 µm/px in one tile, and a stub of the network whose
// output is the flows of two squares, 100 and 144 pixels.
const SIZE = 64

function image(): MorphologyImage {
  const bounds: BBox = {
    minX: micrometers(0),
    minY: micrometers(0),
    maxX: micrometers(SIZE),
    maxY: micrometers(SIZE),
  }
  const loader = {
    url: 'https://example.test/cells.ome.tif',
    imageWidth: SIZE,
    imageHeight: SIZE,
    numLevels: 1,
    units: {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(1),
      origin: 'top-left',
      imageYAxis: 'down',
    },
    tileBounds: () => bounds,
    tileSourceSize: () => ({ width: SIZE, height: SIZE }),
    tilesForLevel: () => [{ col: 0, row: 0 }],
    tilesForBbox: () => [{ col: 0, row: 0 }],
    loadTilePixels: () =>
      Promise.resolve({
        width: SIZE,
        height: SIZE,
        pixels: Float32Array.from(
          { length: SIZE * SIZE },
          (_unused, index) => index % 251,
        ),
      }),
  }

  return {
    url: 'https://example.test/cells.ome.tif',
    channelLoaders: [
      {
        info: {
          id: 'c0',
          index: 0,
          name: 'DAPI',
          color: [255, 255, 255],
          contrast: { min: 0, max: 255 },
        },
        loader,
      },
    ],
  } as unknown as MorphologyImage
}

function networkOutput(width: number, height: number): Float32Array {
  const labels = new Uint32Array(width * height)
  const square = (label: number, x0: number, y0: number, side: number) => {
    for (let y = y0; y < y0 + side; y += 1) {
      for (let x = x0; x < x0 + side; x += 1) labels[y * width + x] = label
    }
  }
  square(1, 10, 10, 10)
  square(2, 35, 30, 12)

  const plane = width * height
  const flows = masksToFlows(labels, width, height, 2)
  const output = new Float32Array(3 * plane)
  for (let index = 0; index < 2 * plane; index += 1)
    output[index] = (flows[index] ?? 0) * 5
  for (let index = 0; index < plane; index += 1) {
    output[2 * plane + index] = (labels[index] ?? 0) > 0 ? 4 : -4
  }
  return output
}

function stubSegmenter(): CellposeSegmenter & {
  readonly predictFlows: ReturnType<typeof vi.fn>
} {
  return {
    unsupportedReason: () => null,
    isModelKept: () => Promise.resolve(false),
    removeModel: vi.fn(() => Promise.resolve()),
    predictFlows: vi.fn((_input: Float32Array, width: number, height: number) =>
      Promise.resolve({
        flows: networkOutput(width, height),
        width,
        height,
        niter: 200,
        tiles: 1,
        totalMs: 5,
      }),
    ),
    dispose: vi.fn(),
  }
}

function setup() {
  const segmenter = stubSegmenter()
  const onUseAsSegmentation = vi.fn<(source: SegmentationSource) => void>()
  const downloadFile = vi.fn<(fileName: string, file: Blob) => void>()
  const input: UseSegmentRegionInput = {
    image: image(),
    enabledChannelIds: new Set(['c0']),
    shapes: [],
    viewport: {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(SIZE),
      maxY: micrometers(SIZE),
    },
    hasImportedSegmentation: false,
    onUseAsSegmentation,
    createSegmenter: () => segmenter,
    unsupportedReason: () => null,
    appendDebugEvent: vi.fn(),
    downloadFile,
  }
  const hook = renderHook(() => useSegmentRegion(input))
  return { hook, segmenter, onUseAsSegmentation, downloadFile }
}

async function runPreview(hook: ReturnType<typeof setup>['hook']) {
  await waitFor(() => {
    expect(hook.result.current.model?.modelKept).toBe(false)
  })
  act(() => {
    hook.result.current.model?.onRun()
  })
  expect(hook.result.current.model?.status.kind).toBe('confirm-download')
  act(() => {
    hook.result.current.model?.onConfirm()
  })
  await waitFor(() => {
    expect(hook.result.current.model?.result?.cellCount).toBe(2)
  })
}

describe('useSegmentRegion', () => {
  it('asks before the download, runs the network once and draws its cells', async () => {
    const { hook, segmenter } = setup()

    await runPreview(hook)

    expect(segmenter.predictFlows).toHaveBeenCalledTimes(1)
    expect(segmenter.predictFlows.mock.calls[0]?.slice(1, 3)).toEqual([SIZE, SIZE])
    expect(hook.result.current.previewBoundaries).toHaveLength(2)
    expect(hook.result.current.model?.result?.summary).toBe(
      '2 cells · 64 × 64 px at level 0 · Cellpose-SAM 0.0 s, 1 tile',
    )
    expect(hook.result.current.model?.normalisation[0]).toMatchObject({ key: 'c0' })
  })

  it('recomputes the masks for a new minimum size without the network', async () => {
    const { hook, segmenter } = setup()

    await runPreview(hook)
    act(() => {
      hook.result.current.model?.onMasksChange({ minSize: 120 })
    })

    await waitFor(() => {
      expect(hook.result.current.model?.result?.cellCount).toBe(1)
    })
    expect(segmenter.predictFlows).toHaveBeenCalledTimes(1)
  })

  it('saves the label mask as .npy and the script', async () => {
    const { hook, downloadFile } = setup()

    await runPreview(hook)
    act(() => {
      hook.result.current.model?.onDownloadMask()
      hook.result.current.model?.onDownloadScript()
    })

    await waitFor(() => {
      expect(downloadFile).toHaveBeenCalledTimes(2)
    })
    const files = new Map(downloadFile.mock.calls.map(([name, file]) => [name, file]))
    const mask = new Uint8Array(
      await (files.get('cellpose_masks.npy') ?? new Blob()).arrayBuffer(),
    )
    const header = parseNpyHeader(mask)
    const labels = new Uint32Array(mask.slice(header.dataOffset).buffer)

    expect(header.shape).toEqual([SIZE, SIZE])
    expect(labels.filter((label) => label === 1)).toHaveLength(100)
    expect(labels.filter((label) => label === 2)).toHaveLength(144)
    expect(await files.get('segment_cellpose.py')?.text()).toContain(
      'models.CellposeModel(gpu=True, pretrained_model="cpsam")',
    )
  })

  it('makes the preview the segmentation as GeoJSON in image pixels', async () => {
    const { hook, onUseAsSegmentation } = setup()

    await runPreview(hook)
    act(() => {
      hook.result.current.model?.onUseAsSegmentation()
    })

    const source = onUseAsSegmentation.mock.calls[0]?.[0]
    expect(source).toMatchObject({ format: 'geojson', coordinates: 'pixels' })
    const geojson = JSON.parse(await (source?.file ?? new Blob()).text()) as {
      features: unknown[]
    }
    expect(geojson.features).toHaveLength(2)
    expect(hook.result.current.model?.result).toBeNull()
  })
})
