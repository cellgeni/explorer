import { describe, expect, it, vi } from 'vitest'
import {
  loadVisiumDataset,
  type PlatformDatasetLoad,
  type PlatformDatasetLoadDependencies,
} from './datasetPlatformLoads'

// A platform's load step runs from what startDatasetLoad hands it, with no
// hook around it.

function platformLoad(overrides: Partial<PlatformDatasetLoad> = {}) {
  const committed: (() => void)[] = []
  const load = {
    requestedUrl: 'https://example.test/visium',
    signal: new AbortController().signal,
    loadStartedAt: 0,
    loadImage: false,
    viewChange: undefined,
    shouldRestoreSharedState: false,
    restoreState: {},
    spatialDataSelection: undefined,
    restoredPlane: {},
    channelDefaults: undefined,
    channelDisplay: {},
    channelOptions: {},
    attachedImage: undefined,
    attachedImageSource: 'dataset manifest',
    isCurrentDatasetLoad: () => true,
    whenCommitted: (update: () => void) => {
      committed.push(update)
    },
    showViewWhenCommitted: vi.fn(),
    notifyFallbackWhenCommitted: vi.fn(),
    notifyAttachedImageUnused: vi.fn(),
    reportDatasetStep: vi.fn(),
    showStep: vi.fn(),
    startDatasetWarmup: vi.fn(),
    commit: vi.fn(),
    committedRequestId: () => 1,
    logUnmatchedChannelDefaults: vi.fn(),
    loadMorphologyInBackground: vi.fn(),
    loadPyramidImageInBackground: vi.fn(),
    ...overrides,
  } satisfies PlatformDatasetLoad

  return { load, committed }
}

function visiumDataset(summary: unknown) {
  return {
    overview: vi.fn(async () => []),
    genePanel: vi.fn(async () => []),
    annotationGroups: vi.fn(async () => []),
    embeddingOptions: vi.fn(async () => []),
    metadataTracks: vi.fn(async () => []),
    meta: vi.fn(),
    visiumSummary: vi.fn(async () => summary),
    tissueImage: vi.fn(async () => null),
  }
}

function dependencies(dataset: unknown) {
  const setters = {
    setDatasetPlatform: vi.fn(),
    setGenePanelState: vi.fn(),
    setShowCellBoundaries: vi.fn(),
    setShowNucleusBoundaries: vi.fn(),
  }
  const getSpatialDataset = vi.fn(async () => dataset)

  return {
    setters,
    getSpatialDataset,
    dependencies: {
      callbacks: { appendDebugEvent: vi.fn(), recordTelemetry: vi.fn() },
      loaders: { getSpatialDataset },
      refs: { initialShareableStateRef: { current: null } },
      setters,
    } as unknown as PlatformDatasetLoadDependencies,
  }
}

const detection = {
  platform: 'visium',
  baseUrl: 'https://example.test/visium',
  files: {
    tissuePositions: 'spatial/tissue_positions.csv',
    scalefactors: 'spatial/scalefactors_json.json',
    filteredMatrix: 'filtered_feature_bc_matrix.h5',
  },
  checked: [],
} as const

describe('platform load steps', () => {
  it('opens a Visium folder through the dataset, its controls set once committed', async () => {
    const { load, committed } = platformLoad()
    const dataset = visiumDataset(null)
    const { setters, getSpatialDataset, dependencies: deps } = dependencies(dataset)

    await expect(loadVisiumDataset(load, deps, detection)).rejects.toThrow(
      'Visium output has no spot layout.',
    )
    expect(getSpatialDataset).toHaveBeenCalledWith(
      'https://example.test/visium',
      expect.objectContaining({ detection, signal: load.signal }),
    )
    // Nothing reaches the page before the load commits.
    expect(setters.setDatasetPlatform).not.toHaveBeenCalled()
    committed.forEach((update) => update())
    expect(setters.setDatasetPlatform).toHaveBeenCalledWith('visium')
    expect(setters.setShowNucleusBoundaries).toHaveBeenCalledWith(false)
  })

  it('stops when another load has replaced it', async () => {
    const { load } = platformLoad({ isCurrentDatasetLoad: () => false })
    const dataset = visiumDataset(null)
    const { dependencies: deps } = dependencies(dataset)

    // A replaced load stops before it reads the missing spot layout.
    await expect(loadVisiumDataset(load, deps, detection)).resolves.toBeUndefined()
    expect(dataset.visiumSummary).toHaveBeenCalled()
    expect(dataset.overview).not.toHaveBeenCalled()
  })
})
