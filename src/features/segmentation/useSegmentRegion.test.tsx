import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../../data/coords'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { SegmentationSource } from '../../datasets/segmentationSource'
import type { ElementBatch, SpatialElement } from '../../datasets/spatialDataset'
import { parseNpyHeader } from '../../numpy/npyFormat'
import { masksToFlows } from '../../segmentation/cellposeMasks'
import type { CellposeSegmenter } from '../../segmentation/cellposeSegmenter'
import type { StardistSegmenter } from '../../segmentation/stardistSegmenter'
import type { RunOutlineKind, RunSegmentation } from './segmentComparisonModel'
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
    adapterProblem: () => Promise.resolve(null),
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

// StarDist's candidates for a 64 x 64 region (plan 46): round nuclei of
// radius 5 at (15, 15), 6 at (40, 40) and 4 at (50, 15), of probability
// 0.9, 0.8 and 0.35.
const STARDIST_RAYS = 32

function stardistCandidates() {
  const nuclei = [
    { y: 15, x: 15, radius: 5, prob: 0.9 },
    { y: 40, x: 40, radius: 6, prob: 0.8 },
    { y: 50, x: 15, radius: 4, prob: 0.35 },
  ]

  return {
    prob: Float32Array.from(nuclei, (nucleus) => nucleus.prob),
    dist: Float32Array.from(
      nuclei.flatMap((nucleus) =>
        Array.from({ length: STARDIST_RAYS }, () => nucleus.radius),
      ),
    ),
    points: Int32Array.from(nuclei.flatMap((nucleus) => [nucleus.y, nucleus.x])),
  }
}

function stubStardist(): StardistSegmenter & {
  readonly predictCandidates: ReturnType<typeof vi.fn>
  readonly removeModel: ReturnType<typeof vi.fn>
} {
  return {
    isModelKept: () => Promise.resolve(false),
    removeModel: vi.fn(() => Promise.resolve()),
    predictCandidates: vi.fn((_input: Float32Array, width: number, height: number) =>
      Promise.resolve({
        candidates: stardistCandidates(),
        width,
        height,
        tiles: 1,
        networkMs: 5,
      }),
    ),
    dispose: vi.fn(),
  }
}

function setup(overrides: Partial<UseSegmentRegionInput> = {}) {
  const segmenter = stubSegmenter()
  const stardist = stubStardist()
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
    createStardistSegmenter: () => stardist,
    appendDebugEvent: vi.fn(),
    downloadFile,
    ...overrides,
  }
  const hook = renderHook(() => useSegmentRegion(input))
  return { hook, segmenter, stardist, onUseAsSegmentation, downloadFile }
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

async function runStardist(hook: ReturnType<typeof setup>['hook']) {
  act(() => {
    hook.result.current.model?.onModelChange('stardist')
  })
  await runPreview(hook)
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

  // a11y-ui review ISS-194: Firefox offers WebGPU with no adapter, and was
  // offered the 617 MB download that could not run.
  it('says so and offers no download where WebGPU has no adapter', async () => {
    const segmenter = stubSegmenter()
    const noAdapter = 'Cellpose-SAM needs WebGPU, and this browser found no adapter.'
    const { hook } = setup({
      createSegmenter: () => ({
        ...segmenter,
        adapterProblem: () => Promise.resolve(noAdapter),
      }),
    })

    await waitFor(() => {
      expect(hook.result.current.model?.unsupported).toBe(noAdapter)
    })
    act(() => {
      hook.result.current.model?.onRun()
    })
    expect(hook.result.current.model?.status.kind).toBe('idle')
    expect(segmenter.predictFlows).not.toHaveBeenCalled()
  })

  // a11y-ui review ISS-189: a blocked download said only "Failed to fetch".
  it('says where the model comes from when its download fails', async () => {
    const segmenter = stubSegmenter()
    segmenter.predictFlows.mockRejectedValue(new TypeError('Failed to fetch'))
    const { hook } = setup({ createSegmenter: () => segmenter })

    await waitFor(() => {
      expect(hook.result.current.model?.modelKept).toBe(false)
    })
    act(() => {
      hook.result.current.model?.onRun()
    })
    act(() => {
      hook.result.current.model?.onConfirm()
    })

    await waitFor(() => {
      expect(hook.result.current.model?.status).toEqual({
        kind: 'error',
        message:
          'Cellpose-SAM could not be downloaded from Hugging Face (Failed to fetch). Check the network connection, and that it can reach huggingface.co and hf.co, then press Run again.',
      })
    })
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
      hook.result.current.model?.onUseAsSegmentation?.()
    })

    const source = onUseAsSegmentation.mock.calls[0]?.[0]
    expect(source).toMatchObject({ format: 'geojson', coordinates: 'pixels' })
    const geojson = JSON.parse(await (source?.file ?? new Blob()).text()) as {
      features: unknown[]
    }
    expect(geojson.features).toHaveLength(2)
    expect(hook.result.current.model?.result).toBeNull()
  })

  it('fills the group from a link without downloading or running the model', async () => {
    const linkSettings = 'inputs:dapi;diameter:24;minsize:30;norm:DAPI~5~180'
    const { hook, segmenter } = setup({ linkSettings })

    await waitFor(() => {
      expect(hook.result.current.model?.modelKept).toBe(false)
    })
    const model = hook.result.current.model
    expect(model?.inputs).toEqual([{ channels: ['c0'], merge: 'max' }])
    expect(model?.diameter).toBe(24)
    expect(model?.masks.minSize).toBe(30)
    expect(model?.normalisation).toEqual([
      { key: 'c0', label: 'DAPI', low: 5, high: 180 },
    ])
    expect(model?.status.kind).toBe('idle')
    expect(model?.notice).toBeNull()
    expect(model?.linkNotice).toBeNull()
    expect(segmenter.predictFlows).not.toHaveBeenCalled()
    // Kept as it came until a setting changes.
    expect(hook.result.current.link).toBe(linkSettings)

    act(() => {
      hook.result.current.model?.onDiameterChange(20)
    })
    expect(hook.result.current.link).toBe(
      'inputs:DAPI;diameter:20;minsize:30;norm:DAPI~5~180',
    )

    // A run uses the link's normalisation rather than computing it.
    await runPreview(hook)
    expect(hook.result.current.model?.normalisation).toEqual([
      { key: 'c0', label: 'DAPI', low: 5, high: 180 },
    ])
  })

  it('says what a link names that the image does not have', () => {
    const { hook } = setup({ linkSettings: 'inputs:CD8;level:2' })

    expect(hook.result.current.model?.inputs).toEqual([
      { channels: ['c0'], merge: 'max' },
    ])
    expect(hook.result.current.model?.level).toBe(0)
    expect(hook.result.current.model?.linkNotice).toBe(
      'The link or manifest names what this image does not have: CD8, level 2.',
    )
    expect(hook.result.current.model?.notice).toBeNull()
  })

  it('writes the group’s settings for the link, nothing at its defaults', async () => {
    const { hook } = setup()

    expect(hook.result.current.link).toBe('')
    await runPreview(hook)
    // The run computed DAPI's normalisation, which the link keeps.
    expect(hook.result.current.link).toMatch(/^norm:DAPI~\d+(\.\d+)?~\d+(\.\d+)?$/)
  })

  it('keeps a link’s settings without an image', () => {
    expect(setup({ image: null }).hook.result.current.link).toBeNull()
    expect(
      setup({ image: null, linkSettings: 'diameter:30' }).hook.result.current.link,
    ).toBe('diameter:30')
  })
})

// A run's outline of a box, in µm, which is the image's pixels here.
function box(id: string, x0: number, y0: number, x1: number, y1: number): SpatialElement {
  return {
    id,
    geometry: {
      kind: 'polygon',
      rings: [
        [
          { x: micrometers(x0), y: micrometers(y0) },
          { x: micrometers(x1), y: micrometers(y0) },
          { x: micrometers(x1), y: micrometers(y1) },
          { x: micrometers(x0), y: micrometers(y1) },
        ],
      ],
    },
  }
}

// The run's cells: the stub's two squares, the second two pixels wider; its
// nuclei: the first square's top half.
function runSegmentation(
  load?: (kind: RunOutlineKind) => Promise<ElementBatch>,
): RunSegmentation & { readonly load: ReturnType<typeof vi.fn> } {
  return {
    kinds: ['cells', 'nuclei'],
    limit: 1000,
    load: vi.fn((kind: RunOutlineKind) =>
      load === undefined
        ? Promise.resolve({
            elements:
              kind === 'cells'
                ? [box('a', 10, 10, 20, 20), box('b', 35, 30, 49, 42)]
                : [box('a-nucleus', 10, 10, 20, 15)],
          })
        : load(kind),
    ),
  }
}

describe('useSegmentRegion on a run’s image (plan 45, M3)', () => {
  it('matches the preview with the run’s cells, and again for new thresholds without reading them', async () => {
    const run = runSegmentation()
    const { hook } = setup({ onUseAsSegmentation: null, runSegmentation: run })

    await runPreview(hook)

    await waitFor(() => {
      expect(hook.result.current.model?.comparison).toEqual({
        kind: 'ready',
        agreement: {
          previewCells: 2,
          referenceCells: 2,
          matched: 2,
          f1: 1,
          medianIou: (1 + 144 / 168) / 2,
          split: 0,
          merged: 0,
        },
      })
    })
    expect(run.load).toHaveBeenCalledTimes(1)
    expect(run.load.mock.calls[0]?.slice(0, 2)).toEqual([
      'cells',
      { minX: 0, maxX: SIZE, minY: 0, maxY: SIZE },
    ])
    expect(hook.result.current.model?.onUseAsSegmentation).toBeNull()
    expect(hook.result.current.model?.compareOptions).toEqual([
      { value: 'cells', label: 'Cells' },
      { value: 'nuclei', label: 'Nuclei' },
    ])

    act(() => {
      hook.result.current.model?.onMasksChange({ minSize: 120 })
    })

    await waitFor(() => {
      expect(hook.result.current.model?.comparison).toMatchObject({
        kind: 'ready',
        agreement: { previewCells: 1, referenceCells: 2, matched: 1 },
      })
    })
    expect(run.load).toHaveBeenCalledTimes(1)
  })

  it('reads the run’s nuclei under Compare with', async () => {
    const run = runSegmentation()
    const { hook } = setup({ onUseAsSegmentation: null, runSegmentation: run })

    await runPreview(hook)
    await waitFor(() => {
      expect(hook.result.current.model?.comparison?.kind).toBe('ready')
    })
    act(() => {
      hook.result.current.model?.onCompareChange('nuclei')
    })

    expect(hook.result.current.model?.compare).toBe('nuclei')
    expect(hook.result.current.model?.comparison).toEqual({ kind: 'reading' })
    await waitFor(() => {
      // Half the first cell: an IoU of 0.5, which pairs, as compare.py's does.
      expect(hook.result.current.model?.comparison).toMatchObject({
        kind: 'ready',
        agreement: { referenceCells: 1, matched: 1, medianIou: 0.5 },
      })
    })
    expect(run.load.mock.calls.map(([kind]) => kind as string)).toEqual([
      'cells',
      'nuclei',
    ])
  })

  it('says when the region holds more of the run’s cells than the limit, or the read fails', async () => {
    const overLimit = setup({
      onUseAsSegmentation: null,
      runSegmentation: runSegmentation(() =>
        Promise.resolve({ elements: [], overLimit: { count: 5000 } }),
      ),
    }).hook

    await runPreview(overLimit)
    await waitFor(() => {
      expect(overLimit.result.current.model?.comparison).toEqual({
        kind: 'over-limit',
        count: 5000,
      })
    })
    expect(overLimit.result.current.model?.compareLimit).toBe(1000)

    const failing = setup({
      onUseAsSegmentation: null,
      runSegmentation: runSegmentation(() => Promise.reject(new Error('HTTP 403'))),
    }).hook

    await runPreview(failing)
    await waitFor(() => {
      expect(failing.result.current.model?.comparison).toMatchObject({
        kind: 'error',
        message: expect.stringContaining('HTTP 403') as unknown,
      })
    })
  })

  // a11y-ui review ISS-189: the raw error, without what to check.
  it('says what to check when the run’s outlines cannot be read', async () => {
    const extension = Object.assign(new Error('parquet extension: Failed to fetch'), {
      name: 'DuckDbExtensionLoadError',
    })
    const { hook } = setup({
      onUseAsSegmentation: null,
      runSegmentation: runSegmentation(() => Promise.reject(extension)),
    })

    await runPreview(hook)
    await waitFor(() => {
      expect(hook.result.current.model?.comparison).toMatchObject({
        kind: 'error',
        message: 'DuckDB extension did not load: parquet extension: Failed to fetch',
        action: expect.stringContaining('extensions.duckdb.org') as unknown,
      })
    })
  })

  it('matches nothing on an image source', async () => {
    const { hook } = setup()

    await runPreview(hook)

    expect(hook.result.current.model?.comparison).toBeNull()
    expect(hook.result.current.model?.compareOptions).toEqual([])
  })
})

describe('useSegmentRegion with StarDist (plan 46)', () => {
  it('runs on one input where Cellpose-SAM cannot, asking before its download', async () => {
    const noWebGpu = 'Cellpose-SAM needs WebGPU, which this browser does not offer.'
    const { hook, segmenter, stardist } = setup({ unsupportedReason: () => noWebGpu })

    expect(hook.result.current.model?.unsupported).toBe(noWebGpu)
    await runStardist(hook)

    expect(hook.result.current.model?.unsupported).toBeNull()
    expect(segmenter.predictFlows).not.toHaveBeenCalled()
    expect(stardist.predictCandidates).toHaveBeenCalledTimes(1)
    const [input, width, height] = stardist.predictCandidates.mock.calls[0] as [
      Float32Array,
      number,
      number,
    ]
    // One value per pixel, normalised.
    expect([input.length, width, height]).toEqual([SIZE * SIZE, SIZE, SIZE])
    expect(hook.result.current.model?.result).toMatchObject({
      previewLabel: 'StarDist preview',
      summary: '2 cells · 64 × 64 px at level 0 · StarDist 0.0 s, 1 tile',
    })
    expect(hook.result.current.model?.modelKept).toBe(true)
    expect(hook.result.current.previewBoundaries).toHaveLength(2)
  })

  it('recomputes the masks for new thresholds without the network', async () => {
    const { hook, stardist } = setup()

    await runStardist(hook)
    act(() => {
      hook.result.current.model?.onStardistMasksChange({ probThreshold: 0.3 })
    })

    await waitFor(() => {
      expect(hook.result.current.model?.result?.cellCount).toBe(3)
    })
    expect(stardist.predictCandidates).toHaveBeenCalledTimes(1)
    expect(hook.result.current.link).toBe('model:stardist;prob:0.3;norm:DAPI~2~250')
  })

  it('keeps each model’s settings, and the other model’s preview as it was', async () => {
    const { hook } = setup()

    await runStardist(hook)
    act(() => {
      hook.result.current.model?.onModelChange('cellpose-sam')
      hook.result.current.model?.onMasksChange({ minSize: 200 })
    })

    // Cellpose-SAM's thresholds do not apply to StarDist's preview.
    expect(hook.result.current.model?.result).toMatchObject({
      cellCount: 2,
      previewLabel: 'StarDist preview',
      stale: true,
    })
    expect(hook.result.current.model?.normalisation).toEqual([])
    act(() => {
      hook.result.current.model?.onModelChange('stardist')
    })
    expect(hook.result.current.model?.result?.stale).toBe(false)
    expect(hook.result.current.model?.normalisation[0]).toMatchObject({ key: 'c0' })
  })

  it('exports its script, settings and mask under its own names', async () => {
    const { hook, downloadFile } = setup()

    await runStardist(hook)
    act(() => {
      hook.result.current.model?.onDownloadScript()
      hook.result.current.model?.onDownloadSettings()
      hook.result.current.model?.onDownloadMask()
    })

    await waitFor(() => {
      expect(downloadFile).toHaveBeenCalledTimes(3)
    })
    const files = new Map(downloadFile.mock.calls.map(([name, file]) => [name, file]))
    expect([...files.keys()].sort()).toEqual([
      'segment_stardist.py',
      'stardist_masks.npy',
      'stardist_settings.json',
    ])
    expect(await files.get('segment_stardist.py')?.text()).toContain(
      'StarDist2D.from_pretrained("2D_versatile_fluo")',
    )
    expect(
      JSON.parse((await files.get('stardist_settings.json')?.text()) ?? ''),
    ).toMatchObject({
      model: '2D_versatile_fluo',
      prob_thresh: 0.479071463157368,
      nms_thresh: 0.3,
    })
  })

  it('opens StarDist from a link, without downloading or running it', async () => {
    const { hook, stardist } = setup({ linkSettings: 'model:stardist;nms:0.4' })

    await waitFor(() => {
      expect(hook.result.current.model?.modelKept).toBe(false)
    })
    expect(hook.result.current.model?.modelId).toBe('stardist')
    expect(hook.result.current.model?.stardistMasks.nmsThreshold).toBe(0.4)
    expect(stardist.predictCandidates).not.toHaveBeenCalled()
  })

  it('removes its own model', async () => {
    const { hook, segmenter, stardist } = setup()

    await runStardist(hook)
    act(() => {
      hook.result.current.model?.onRemoveModel()
    })

    await waitFor(() => {
      expect(hook.result.current.model?.modelKept).toBe(false)
    })
    expect(stardist.removeModel).toHaveBeenCalledTimes(1)
    expect(segmenter.removeModel).not.toHaveBeenCalled()
    expect(hook.result.current.model?.notice).toBe('StarDist removed from this browser.')
  })

  // plan 46, D12.
  it('is matched with the run’s nuclei first', async () => {
    const run = runSegmentation()
    const { hook } = setup({ onUseAsSegmentation: null, runSegmentation: run })

    expect(hook.result.current.model?.compare).toBe('cells')
    act(() => {
      hook.result.current.model?.onModelChange('stardist')
    })
    expect(hook.result.current.model?.compare).toBe('nuclei')
  })
})
