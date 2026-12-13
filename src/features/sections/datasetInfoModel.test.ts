import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reportZarrCodecWorkerFailure } from '../../zarr/zarrCodecWorkerStatus'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import {
  datasetFacts,
  datasetImageSize,
  useDatasetInfoModel,
  type DatasetFactsInput,
  type DatasetInfoModelInput,
} from './datasetInfoModel'

function input(overrides: Partial<DatasetInfoModelInput> = {}): DatasetInfoModelInput {
  return {
    activeErrors: [],
    appendDebugEvent: vi.fn(),
    boundaryCellLimit: 50_000,
    cellFeatureMatrixCapabilityState: { status: 'idle' },
    datasetAbout: null,
    datasetFactsInput: null,
    datasetImageLoader: null,
    datasetUrl: 'https://example.test/output',
    datasetReader: null,
    debugLog: [],
    debugMode: false,
    diagnosticsState: { status: 'idle' },
    fallbackNotices: [],
    handleBrowseStructure: vi.fn(),
    handleBrowseFolder: vi.fn(),
    handleBrowseLocalFile: vi.fn(),
    handleDatasetSubmit: vi.fn(),
    handleDownloadDiagnostics: vi.fn(),
    handleRunDatasetDiagnostics: vi.fn(async () => {}),
    handleSpatialDataSelectionChange: vi.fn(),
    handleVisiumHdBinSizeChange: vi.fn(async () => {}),
    handleVisiumImageChange: vi.fn(),
    handleVisiumViewChange: vi.fn(),
    isDatasetLoaded: false,
    isLoading: false,
    isVisiumHdDataset: false,
    performanceBudget: {
      profile: 'balanced',
      overviewRenderCellLimit: 150_000,
      boundaryCellLimit: 50_000,
      maxConcurrentTileRequests: 4,
      tileCacheMaxTiles: 120,
      timePointPrefetch: 2,
      telemetryEventLimit: 120,
      neighbourPairLimit: 40_000_000,
      neighbourPermutationLimit: 1_000,
      neighbourShuffleWorkers: 4,
      neighbourShufflePairBudget: 80_000_000,
    },
    setBoundaryCellLimit: vi.fn(),
    setSimplifyOutlines: vi.fn(),
    setDatasetUrl: vi.fn(),
    setDatasetReader: vi.fn(),
    s3Settings: {},
    setS3Settings: vi.fn(),
    setDebugLog: vi.fn(),
    setShouldLoadMorphology: vi.fn(),
    shareUrl: () => 'https://example.test/#dataset=a',
    shapesLinkNotice: null,
    imageOpen: false,
    shouldLoadMorphology: true,
    simplifyOutlines: true,
    spatialDataControlState: { status: 'idle' },
    visiumControlState: { status: 'idle' },
    visiumHdControlState: { status: 'idle' },
    merscopeImageState: { status: 'idle' },
    handleMerscopeImageChange: vi.fn(),
    ateraImageState: { status: 'idle' },
    handleAteraImageChange: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useDatasetInfoModel', () => {
  it('normalizes dataset controls before updating app state', () => {
    const options = input()
    const { result } = renderHook(() => useDatasetInfoModel(options))

    result.current.open.onDatasetUrlChange('https://example.test/next')
    result.current.open.onShouldLoadMorphologyChange(false)
    result.current.open.onBoundaryCellLimitChange(250_001)
    result.current.open.onSimplifyOutlinesChange(false)

    expect(options.setDatasetUrl).toHaveBeenCalledWith('https://example.test/next')
    expect(options.setShouldLoadMorphology).toHaveBeenCalledWith(false)
    expect(options.appendDebugEvent).toHaveBeenCalledWith('Morphology image disabled')
    expect(options.setBoundaryCellLimit).toHaveBeenCalledWith(250_000)
    expect(options.appendDebugEvent).toHaveBeenCalledWith('Boundary limit: 250,000', {
      coalesceKey: 'boundary-limit',
    })
    expect(options.setSimplifyOutlines).toHaveBeenCalledWith(false)
    expect(options.appendDebugEvent).toHaveBeenCalledWith('Simplify outlines off', {
      coalesceKey: 'simplify-outlines',
    })
    expect(result.current.open.morphologyLabel).toBe('Morphology image')
    expect(result.current.open.boundaryLimitDisabled).toBe(false)
  })

  it('names the tissue image and fixes the boundary limit on Visium HD', () => {
    const options = input({ isVisiumHdDataset: true })
    const { result } = renderHook(() => useDatasetInfoModel(options))

    result.current.viewOptions.visiumHd.onBinSizeChange(8)

    expect(result.current.open.morphologyLabel).toBe('Tissue image')
    expect(result.current.open.boundaryLimitDisabled).toBe(true)
    expect(options.handleVisiumHdBinSizeChange).toHaveBeenCalledWith(8)
  })

  it('disables the Visium and SpatialData choices while loading', () => {
    const { result } = renderHook(() => useDatasetInfoModel(input({ isLoading: true })))

    expect(result.current.viewOptions.visium.disabled).toBe(true)
    expect(result.current.viewOptions.spatialData.disabled).toBe(true)
  })

  it('runs diagnostics only with an address and clears the log', () => {
    const options = input({ datasetUrl: '  ' })
    const { result } = renderHook(() => useDatasetInfoModel(options))

    result.current.diagnostics.onRun()
    result.current.diagnostics.onClearLog()

    expect(result.current.diagnostics.canRun).toBe(false)
    expect(options.handleRunDatasetDiagnostics).toHaveBeenCalledTimes(1)
    expect(options.setDebugLog).toHaveBeenCalledWith([])
  })

  it('shows the layer stack only in debug mode', () => {
    const { result, rerender } = renderHook(
      (props: { readonly debugMode: boolean }) =>
        useDatasetInfoModel(input({ debugMode: props.debugMode })),
      { initialProps: { debugMode: false } },
    )

    expect(result.current.diagnostics.layerStack).toBeNull()

    rerender({ debugMode: true })

    expect(result.current.diagnostics.layerStack).toMatchObject({
      performanceBudget: { profile: 'balanced' },
    })
  })

  it('copies the current link and says whether the clipboard took it', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const options = input({ isDatasetLoaded: true })
    const { result } = renderHook(() => useDatasetInfoModel(options))

    expect(result.current.share.canCopyLink).toBe(true)
    await expect(result.current.share.onCopyLink()).resolves.toBe('copied')
    expect(writeText).toHaveBeenCalledWith('https://example.test/#dataset=a')
    expect(options.appendDebugEvent).toHaveBeenCalledWith('Link copied')

    writeText.mockRejectedValueOnce(new Error('denied'))
    await expect(result.current.share.onCopyLink()).resolves.toBe('failed')
  })

  it('passes what the copied link leaves out of the shapes', () => {
    const notice = '2 shapes are too large for the link; export them as GeoJSON.'
    const { result } = renderHook(() =>
      useDatasetInfoModel(input({ shapesLinkNotice: notice })),
    )

    expect(result.current.share.shapesNotice).toBe(notice)
  })

  it('says what the link for the current state holds (ISS-174)', () => {
    const { result } = renderHook(() =>
      useDatasetInfoModel(
        input({
          imageOpen: true,
          shareUrl: () => 'https://example.test/#xv=2&dataset=a&view=1,2,0,3&genes=Actb',
        }),
      ),
    )

    expect(result.current.share.contents()).toEqual(['view', 'genes'])
    expect(result.current.share.leavesOutContrast).toBe(true)
  })

  // Last here, since the failure lasts for the rest of the test file.
  it('lists a Zarr decode worker failure before the dataset notices, across loads', () => {
    const datasetNotice = {
      id: 1,
      timestamp: 2,
      source: 'Expression',
      message: 'Read by range',
    }
    const { result, rerender } = renderHook(
      (props: DatasetInfoModelInput) => useDatasetInfoModel(props),
      { initialProps: input({ fallbackNotices: [datasetNotice] }) },
    )

    expect(result.current.diagnostics.fallbackNotices).toEqual([datasetNotice])

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    act(() => {
      reportZarrCodecWorkerFailure(new Error('Zarr decode worker failed.'))
    })
    warn.mockRestore()

    expect(result.current.diagnostics.fallbackNotices).toMatchObject([
      { id: 0, source: 'Zarr decoding', detail: 'Zarr decode worker failed.' },
      datasetNotice,
    ])

    // A new load clears the dataset's notices but not this one.
    rerender(input({ fallbackNotices: [] }))

    expect(result.current.diagnostics.fallbackNotices).toMatchObject([
      { id: 0, source: 'Zarr decoding' },
    ])
  })
})

describe('datasetFacts', () => {
  const xenium: DatasetFactsInput = {
    platform: 'xenium',
    url: 'https://example.test/output',
    elementNoun: 'cells',
    elementCount: 1_414_155,
    geneCount: 5001,
    channelCount: 4,
    zPlaneCount: 1,
    imageLoading: false,
    hasFlatImage: false,
    imageSize: {
      width: 40_960,
      height: 31_232,
      widthMicrometers: 8704,
      heightMicrometers: 6636.8,
    },
    micrometersPerPixel: 0.2125,
  }

  it('lists the platform, exact counts, image, its size, pixel size and address', () => {
    expect(datasetFacts(xenium)).toEqual([
      { label: 'Platform', value: 'Xenium' },
      { label: 'Cells', value: '1,414,155' },
      { label: 'Genes', value: '5,001' },
      { label: 'Image', value: '4 channels' },
      { label: 'Image size', value: '40,960 × 31,232 px · 8.7 × 6.64 mm' },
      { label: 'Pixel size', value: '0.2125 µm/px' },
      { label: 'Address', value: 'https://example.test/output' },
    ])
  })

  it('describes spots with a tissue image, and images by their planes', () => {
    expect(
      datasetFacts({
        ...xenium,
        platform: 'visium',
        elementNoun: 'spots',
        elementCount: 370,
        channelCount: 0,
        hasFlatImage: true,
        imageSize: null,
        micrometersPerPixel: undefined,
      }).map((fact) => fact.value),
    ).toEqual(['Visium', '370', '5,001', 'Tissue image', 'https://example.test/output'])
    expect(
      datasetFacts({
        ...xenium,
        platform: 'image',
        geneCount: null,
        channelCount: 1,
        zPlaneCount: 15,
      }).map((fact) => fact.label),
    ).toEqual(['Platform', 'Image', 'Image size', 'Pixel size', 'Address'])
    expect(datasetFacts({ ...xenium, channelCount: 1, zPlaneCount: 15 })[3]?.value).toBe(
      '1 channel · 15 z planes',
    )
    expect(
      datasetFacts({ ...xenium, channelCount: 3, zPlaneCount: 31, timePointCount: 40 })[3]
        ?.value,
    ).toBe('3 channels · 31 z planes · 40 time points')
    expect(
      datasetFacts({
        ...xenium,
        channelCount: 3,
        zPlaneCount: 1,
        timePointCount: 107,
        positionCount: 25,
      })[3]?.value,
    ).toBe('3 channels · 107 time points · 25 stage positions')
    expect(
      datasetFacts({
        ...xenium,
        channelCount: 2,
        zPlaneCount: 5,
        positionCount: 15,
        positionPlural: 'tiles',
      })[3]?.value,
    ).toBe('2 channels · 5 z planes · 15 tiles')
  })

  it('says the image is loading until its channels are known', () => {
    const loading = { ...xenium, channelCount: 0, imageSize: null, imageLoading: true }

    expect(datasetFacts(loading)[3]).toEqual({ label: 'Image', value: 'Loading…' })
    expect(datasetFacts({ ...loading, imageLoading: false })[3]?.value).toBe('None')
  })

  it('gives an image size in µm when it is small, and only pixels when uncalibrated', () => {
    const small = {
      width: 2048,
      height: 1024,
      widthMicrometers: 665.6,
      heightMicrometers: 332.8,
    }

    expect(datasetFacts({ ...xenium, imageSize: small })[4]?.value).toBe(
      '2,048 × 1,024 px · 666 × 333 µm',
    )
    expect(
      datasetFacts({ ...xenium, imageSize: small, micrometersPerPixel: undefined })[4]
        ?.value,
    ).toBe('2,048 × 1,024 px')
  })

  it('sizes a pyramid by level 0 and a flat image at full resolution', () => {
    const loader = {
      imageWidth: 1000,
      imageHeight: 500,
      units: { micrometersPerPixel: 0.5, yMicrometersPerPixel: 2 },
    } as unknown as ImagePyramidLoader

    expect(datasetImageSize(loader, null)).toEqual({
      width: 1000,
      height: 500,
      widthMicrometers: 500,
      heightMicrometers: 1000,
    })
    expect(
      datasetImageSize(null, {
        size: [2000, 1800],
        scaleFactor: 0.08,
        micrometersPerPixel: 0.3236,
      }),
    ).toMatchObject({ width: 25_000, height: 22_500 })
    expect(
      datasetImageSize(null, { scaleFactor: 0.08, micrometersPerPixel: 0.3236 }),
    ).toBeNull()
    expect(datasetImageSize(null, null)).toBeNull()
    expect(
      datasetImageSize(
        { imageWidth: 1000, imageHeight: 500 } as unknown as ImagePyramidLoader,
        null,
      ),
    ).toEqual({ width: 1000, height: 500 })
  })

  it('is empty in the model until a dataset is ready', () => {
    const empty = renderHook(() => useDatasetInfoModel(input()))
    const ready = renderHook(() =>
      useDatasetInfoModel(input({ datasetFactsInput: xenium })),
    )

    expect(empty.result.current.facts).toEqual([])
    expect(ready.result.current.facts[0]).toEqual({ label: 'Platform', value: 'Xenium' })
  })
})
