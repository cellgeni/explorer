import { describe, expect, it, vi } from 'vitest'
import { asCellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import type { CellBoundaryDatum } from '../../rendering/deckLayers'
import type {
  BoundaryElementsLoader,
  CellTranscriptDistributionLoader,
  GeneExpressionLoader,
  RegionTranscriptsLoader,
  RoiTranscriptsLoader,
  SpatialDatasetLoader,
  TranscriptAggregateLoader,
  TranscriptCapabilitiesLoader,
  TranscriptViewportLoader,
} from './appDependencies'
import type { DatasetLoadState } from '../dataset/datasetLoadModel'
import type { VisiumHdControlState } from '../dataset/visiumHdModel'
import type { RoiState } from '../roi/roiModel'
import { IDLE_VISIUM_HD_ROI_STATE, type VisiumHdRoiState } from '../roi/visiumHdRoiModel'
import {
  activeVisiumHdRoiStateForPlatform,
  appPlatformAdapterFor,
  isAnnDataPlatform,
  PLATFORM_NAMES,
  isVisiumHdPlatform,
  loadDatasetPlatformAdapter,
  loadPlatformBoundaryElements,
  loadPlatformCellOutlines,
  loadPlatformCellTranscriptDistribution,
  loadPlatformGeneExpression,
  loadPlatformNucleusBoundaryElements,
  loadPlatformRegionTranscripts,
  openPlatformRegionScan,
  loadPlatformRoiTranscripts,
  loadPlatformTranscriptAggregates,
  loadPlatformTranscriptCapabilities,
  loadPlatformTranscriptViewport,
  nucleusBoundaryControlsVisibleFor,
  platformActiveBoundaryCell,
  platformAnalysisEmbeddingOptions,
  platformBoundarySurfaceReserved,
  platformExpressionProfileSelection,
  platformRoiElementIds,
  platformRoiCompleteHandler,
  platformRoiSelection,
  platformSelectedEmbeddingElementId,
  transcriptsUnavailableReason,
  trueSizePointsFor,
} from './platformAdapter'

const readyLoadState: DatasetLoadState = {
  status: 'ready',
  url: 'https://example.test/output',
  cellCount: 2,
}

const selection: RoiSelection = {
  kind: 'box',
  bbox: {
    minX: micrometers(0),
    maxX: micrometers(10),
    minY: micrometers(0),
    maxY: micrometers(10),
  },
}

const roiState: RoiState = {
  status: 'ready',
  url: readyLoadState.url,
  bbox: selection.bbox,
  selection,
  cells: [
    {
      id: asCellId('aaaaaaaa-1'),
      position: { x: micrometers(1), y: micrometers(1) },
      transcriptCount: 4,
    },
  ],
  hitCellLimit: false,
}

const visiumHdRoiState: VisiumHdRoiState = {
  status: 'ready',
  url: readyLoadState.url,
  binSizeMicrometers: 16,
  bbox: selection.bbox,
  selection,
  bins: [
    {
      barcode: 'bin-1',
      gridId: 'grid-16um',
      row: 1,
      col: 2,
      center: { x: micrometers(1), y: micrometers(1) },
      binSizeMicrometers: 16,
    },
  ],
  hitBinLimit: false,
}

const boundaryCell: CellBoundaryDatum = {
  id: 'cell-boundary-1',
  polygon: [],
  fillColor: [0, 0, 0, 255],
  lineColor: [255, 255, 255, 255],
}

describe('platformAdapter', () => {
  it('selects the active app platform from ready dataset state', () => {
    const idleVisium = appPlatformAdapterFor({ status: 'idle' }, 'visium-hd')
    const loadingImage = appPlatformAdapterFor(
      { status: 'loading', url: 'https://example.test/slide.ome.tif' },
      'image',
    )
    const loadingUncommitted = appPlatformAdapterFor(
      { status: 'loading', url: 'https://example.test/a.h5ad' },
      null,
    )
    const xenium = appPlatformAdapterFor(readyLoadState, 'xenium')
    const visiumHd = appPlatformAdapterFor(readyLoadState, 'visium-hd')
    const h5ad = appPlatformAdapterFor(readyLoadState, 'h5ad')
    const image = appPlatformAdapterFor(readyLoadState, 'image')

    expect(idleVisium.kind).toBe('xenium')
    // A committed load uses its platform's adapter before it is ready, so
    // sections do not appear and then vanish.
    expect(loadingImage.kind).toBe('image')
    expect(loadingUncommitted.kind).toBe('xenium')
    expect(xenium.kind).toBe('xenium')
    expect(visiumHd.kind).toBe('visium-hd')
    expect(h5ad.kind).toBe('h5ad')
    expect(image.kind).toBe('image')
    expect(xenium.pointSizeFullViewScale).toBe(1)
    expect(visiumHd.pointSizeFullViewScale).toBe(1)
    expect(h5ad.pointSizeFullViewScale).toBe(0.5)
    expect(isVisiumHdPlatform(visiumHd)).toBe(true)
  })

  it('offers the Magic Lens on every AnnData platform once its dataset is ready', () => {
    const annDataPlatforms = [
      'h5ad',
      'visium',
      'spatialdata',
      'atera',
      'merscope',
      'cosmx',
    ] as const

    for (const platform of annDataPlatforms) {
      const adapter = appPlatformAdapterFor(readyLoadState, platform)

      expect(isAnnDataPlatform(adapter)).toBe(true)
      expect(adapter.capabilities.magicLens).toBe(true)
      expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
        loadEnabled: true,
      })
      expect(
        adapter.magicLensAvailability(
          { status: 'loading', url: 'https://example.test/a.h5ad' },
          0,
        ),
      ).toEqual({ loadEnabled: false })
    }
  })

  it('disables spatial transcriptomics workflows for image-only datasets', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'image')
    const handlers = {
      image: () => 'image',
      xenium: () => 'xenium',
      visiumHd: () => 'visium-hd',
    }
    const getSpatialDataset = vi.fn()
    const loadBoundaryElements = vi.fn()
    const loadGeneExpression = vi.fn()

    expect(adapter.capabilities).toMatchObject({
      annotations: false,
      geometricAnnotations: true,
      nucleusBoundaries: false,
      transcripts: false,
    })
    expect(adapter.featureLoadEnabled(readyLoadState)).toBe(false)
    expect(adapter.effectiveTranscriptOverlay(true)).toBe(false)
    // Outlines come from an imported segmentation, shown by its checkbox.
    expect(adapter.capabilities.segmentationImport).toBe(true)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.geneExpressionOverlayEnabled(0)).toBe(false)
    expect(adapter.cellBoundaryHoverEnabled(true)).toBe(true)
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: false,
      unavailableReason: 'Unavailable for image-only sources',
    })
    expect(
      adapter.canDrawRoi({
        isDatasetPreparationPending: false,
        loadState: readyLoadState,
        spatialGridCellCount: 0,
        visiumHdControlState: { status: 'idle' },
      }),
    ).toBe(true)
    expect(platformRoiElementIds(adapter, roiState, visiumHdRoiState)).toEqual([])
    expect(platformRoiSelection(adapter, roiState, visiumHdRoiState)).toBeNull()
    expect(
      platformSelectedEmbeddingElementId(adapter, { id: 'cell-1' }, { id: 'bin-1' }),
    ).toBeNull()
    expect(platformRoiCompleteHandler(adapter, handlers)()).toBe('image')

    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: [] })
    expect(loadBoundaryElements).not.toHaveBeenCalled()

    const outlines = vi.fn(async () => ({ elements: [], overLimit: { count: 9 } }))
    const signal = new AbortController().signal
    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
          importedSegmentation: {
            source: { url: 'mask.tif', format: 'label-tiff', coordinates: 'pixels' },
            name: 'mask.tif',
            estimateCount: () => 1,
            outlines,
          },
        },
        readyLoadState.url,
        selection.bbox,
        { signal },
      ),
    ).resolves.toEqual({ elements: [], overLimit: { count: 9 } })
    expect(outlines).toHaveBeenCalledWith(selection.bbox, { signal })
    expect(getSpatialDataset).not.toHaveBeenCalled()

    await expect(
      loadPlatformGeneExpression(
        adapter,
        {
          activeBinSize: undefined,
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadGeneExpression: loadGeneExpression as GeneExpressionLoader,
        },
        readyLoadState.url,
        selection.bbox,
        ['Actb'],
      ),
    ).resolves.toEqual({
      genes: ['Actb'],
      elements: [],
      population: 'all',
      maxCount: 0,
    })
    expect(getSpatialDataset).not.toHaveBeenCalled()
    expect(loadGeneExpression).not.toHaveBeenCalled()
  })

  it('centralizes Xenium feature gates and labels', () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'xenium')
    const loadingControl: VisiumHdControlState = {
      status: 'loading',
      url: readyLoadState.url,
      selectedBinSize: 16,
      options: [],
    }

    expect(adapter.labels.embeddingElementPlural).toBe('cells')
    expect(adapter.capabilities).toMatchObject({
      annotations: true,
      nucleusBoundaries: true,
      transcripts: true,
      cellTranscriptDistribution: true,
      transcriptGeneOnlyFilter: true,
    })
    expect(adapter.featureLoadEnabled(readyLoadState)).toBe(true)
    expect(adapter.effectiveTranscriptOverlay(true)).toBe(true)
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.geneExpressionOverlayEnabled(25)).toBe(true)
    expect(adapter.cellBoundaryHoverEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryHoverEnabled(true)).toBe(true)
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: true,
    })
    expect(
      adapter.canDrawRoi({
        isDatasetPreparationPending: true,
        loadState: readyLoadState,
        spatialGridCellCount: 0,
        visiumHdControlState: loadingControl,
      }),
    ).toBe(false)
  })

  it('centralizes Visium HD feature gates and labels', () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'visium-hd')
    const readyControl: VisiumHdControlState = {
      status: 'ready',
      url: readyLoadState.url,
      selectedBinSize: 16,
      options: [],
    }
    const loadingControl: VisiumHdControlState = {
      ...readyControl,
      status: 'loading',
    }

    expect(adapter.labels.embeddingElementPlural).toBe('bins')
    expect(adapter.capabilities).toMatchObject({
      annotations: true,
      nucleusBoundaries: true,
      transcripts: false,
    })
    expect(adapter.featureLoadEnabled(readyLoadState)).toBe(false)
    expect(adapter.effectiveTranscriptOverlay(true)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.geneExpressionOverlayEnabled(25)).toBe(false)
    expect(adapter.cellBoundaryHoverEnabled(true)).toBe(true)
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: false,
      unavailableReason: 'Bins pending',
    })
    expect(adapter.magicLensAvailability(readyLoadState, 3)).toEqual({
      loadEnabled: true,
    })
    expect(
      adapter.canDrawRoi({
        isDatasetPreparationPending: false,
        loadState: readyLoadState,
        spatialGridCellCount: 3,
        visiumHdControlState: readyControl,
      }),
    ).toBe(true)
    expect(
      adapter.canDrawRoi({
        isDatasetPreparationPending: false,
        loadState: readyLoadState,
        spatialGridCellCount: 3,
        visiumHdControlState: loadingControl,
      }),
    ).toBe(false)
  })

  it('adapts ROI, embedding, and analysis-loading state by platform', () => {
    const xenium = appPlatformAdapterFor(readyLoadState, 'xenium')
    const visiumHd = appPlatformAdapterFor(readyLoadState, 'visium-hd')

    expect(
      activeVisiumHdRoiStateForPlatform({
        activeBinSize: 16,
        adapter: xenium,
        loadState: readyLoadState,
        state: visiumHdRoiState,
      }),
    ).toBe(IDLE_VISIUM_HD_ROI_STATE)
    expect(
      activeVisiumHdRoiStateForPlatform({
        activeBinSize: 16,
        adapter: visiumHd,
        loadState: readyLoadState,
        state: visiumHdRoiState,
      }),
    ).toBe(visiumHdRoiState)
    expect(
      activeVisiumHdRoiStateForPlatform({
        activeBinSize: 8,
        adapter: visiumHd,
        loadState: readyLoadState,
        state: visiumHdRoiState,
      }),
    ).toBe(IDLE_VISIUM_HD_ROI_STATE)
    // Drawn on the 16 µm squares that stand in for a finer selected size.
    expect(
      activeVisiumHdRoiStateForPlatform({
        activeBinSize: 2,
        adapter: visiumHd,
        drawnBinSize: 16,
        loadState: readyLoadState,
        state: visiumHdRoiState,
      }),
    ).toBe(visiumHdRoiState)
    expect(
      activeVisiumHdRoiStateForPlatform({
        activeBinSize: 2,
        adapter: visiumHd,
        drawnBinSize: 8,
        loadState: readyLoadState,
        state: visiumHdRoiState,
      }),
    ).toBe(IDLE_VISIUM_HD_ROI_STATE)
    expect(platformRoiElementIds(xenium, roiState, visiumHdRoiState)).toEqual([
      'aaaaaaaa-1',
    ])
    expect(platformRoiElementIds(visiumHd, roiState, visiumHdRoiState)).toEqual(['bin-1'])
    expect(platformRoiSelection(xenium, roiState, visiumHdRoiState)).toBe(selection)
    expect(platformRoiSelection(visiumHd, roiState, visiumHdRoiState)).toBe(selection)
    expect(
      platformSelectedEmbeddingElementId(xenium, { id: 'aaaaaaaa-1' }, { id: 'bin-1' }),
    ).toBe('aaaaaaaa-1')
    expect(
      platformSelectedEmbeddingElementId(visiumHd, { id: 'cell-1' }, { id: 'bin-1' }),
    ).toBe('bin-1')
    expect(platformAnalysisEmbeddingOptions(xenium, 16)).toEqual({})
    expect(platformAnalysisEmbeddingOptions(visiumHd, 16)).toEqual({
      visiumHdBinSizeMicrometers: 16,
    })
  })

  it('adapts derived viewer selections and surface policy by platform', () => {
    const xenium = appPlatformAdapterFor(readyLoadState, 'xenium')
    const visiumHd = appPlatformAdapterFor(readyLoadState, 'visium-hd')
    const handlers = {
      xenium: () => 'xenium',
      visiumHd: () => 'visium-hd',
    }

    expect(
      platformBoundarySurfaceReserved(visiumHd, {
        boundaryState: { status: 'loading', url: readyLoadState.url },
        expressionBoundaryCount: 0,
        showCellBoundaries: true,
      }),
    ).toBe(true)
    expect(
      platformBoundarySurfaceReserved(visiumHd, {
        boundaryState: { status: 'ready', url: readyLoadState.url, cellCount: 1 },
        expressionBoundaryCount: 1,
        showCellBoundaries: true,
      }),
    ).toBe(false)
    expect(
      platformBoundarySurfaceReserved(xenium, {
        boundaryState: { status: 'loading', url: readyLoadState.url },
        expressionBoundaryCount: 1,
        showCellBoundaries: true,
      }),
    ).toBe(false)
    expect(platformActiveBoundaryCell(xenium, boundaryCell, [boundaryCell])).toBeNull()
    expect(platformActiveBoundaryCell(visiumHd, boundaryCell, [boundaryCell])).toBe(
      boundaryCell,
    )
    expect(
      platformExpressionProfileSelection(visiumHd, boundaryCell, { id: 'bin-1' }),
    ).toEqual({ id: 'cell-boundary-1', kind: 'cell' })
    expect(platformExpressionProfileSelection(visiumHd, null, { id: 'bin-1' })).toEqual({
      id: 'bin-1',
      kind: 'bin',
    })
    expect(
      platformExpressionProfileSelection(xenium, boundaryCell, { id: 'bin-1' }),
    ).toBeNull()
    expect(platformRoiCompleteHandler(xenium, handlers)()).toBe('xenium')
    expect(platformRoiCompleteHandler(visiumHd, handlers)()).toBe('visium-hd')
  })

  it('delegates Xenium loaders to the standard app dependencies', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'xenium')
    const boundaryBatch = { elements: [] }
    const expressionBatch = {
      elements: [],
      genes: ['Actb'],
      population: 'all' as const,
      maxCount: 0,
    }
    const loadBoundaryElements = vi.fn(async () => boundaryBatch)
    const loadGeneExpression = vi.fn(async () => expressionBatch)
    const getSpatialDataset = vi.fn()

    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toBe(boundaryBatch)
    expect(loadBoundaryElements).toHaveBeenCalledWith(
      readyLoadState.url,
      selection.bbox,
      {},
    )
    expect(getSpatialDataset).not.toHaveBeenCalled()

    await expect(
      loadPlatformGeneExpression(
        adapter,
        {
          activeBinSize: undefined,
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadGeneExpression: loadGeneExpression as GeneExpressionLoader,
        },
        readyLoadState.url,
        selection.bbox,
        ['Actb'],
      ),
    ).resolves.toBe(expressionBatch)
    expect(loadGeneExpression).toHaveBeenCalledWith(
      readyLoadState.url,
      selection.bbox,
      ['Actb'],
      {},
    )
  })

  describe('cell outlines for the Cell Query pictures (plan 23-H)', () => {
    const outline = (id: string) => ({
      id,
      geometry: {
        kind: 'polygon' as const,
        rings: [[{ x: micrometers(0), y: micrometers(0) }]],
      },
    })
    const cells = [
      { id: 'a', overviewRow: 0, bbox: selection.bbox },
      { id: 'b', overviewRow: 1, bbox: selection.bbox },
    ]

    it("uses the dataset's own read for given cells", async () => {
      const adapter = appPlatformAdapterFor(readyLoadState, 'xenium')
      const dataset = {
        meta: vi.fn(async () => ({ capabilities: { cellBoundaries: true } })),
        cellOutlines: vi.fn(async () => [outline('b')]),
      }
      const loadBoundaryElements = vi.fn()

      const found = await loadPlatformCellOutlines(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        cells,
      )

      expect([...found.keys()]).toEqual(['b'])
      expect(dataset.cellOutlines).toHaveBeenCalledWith(cells, {})
      expect(loadBoundaryElements).not.toHaveBeenCalled()
    })

    it('reads around each cell where the dataset has no such read', async () => {
      const adapter = appPlatformAdapterFor(readyLoadState, 'spatialdata')
      const dataset = {
        meta: vi.fn(async () => ({ capabilities: { cellBoundaries: true } })),
        elements: vi.fn(async () => ({ elements: [outline('a'), outline('c')] })),
      }

      const found = await loadPlatformCellOutlines(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
          loadBoundaryElements: vi.fn() as unknown as BoundaryElementsLoader,
        },
        readyLoadState.url,
        cells,
      )

      // Each box finds a and c; only the cells asked for are kept.
      expect([...found.keys()]).toEqual(['a'])
      expect(dataset.elements).toHaveBeenCalledTimes(2)
    })

    it('reads nothing for a dataset without outlines', async () => {
      const adapter = appPlatformAdapterFor(readyLoadState, 'h5ad')
      const dataset = {
        meta: vi.fn(async () => ({ capabilities: { cellBoundaries: false } })),
        elements: vi.fn(),
      }

      const found = await loadPlatformCellOutlines(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
          loadBoundaryElements: vi.fn() as unknown as BoundaryElementsLoader,
        },
        readyLoadState.url,
        cells,
      )

      expect(found.size).toBe(0)
      expect(dataset.elements).not.toHaveBeenCalled()
    })
  })

  it('reads Xenium nuclei from the dataset when it lists nucleus outlines', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'xenium')
    const nucleusElements = [
      {
        id: 'aaaaaaaa-1',
        geometry: {
          kind: 'polygon' as const,
          rings: [[{ x: micrometers(0), y: micrometers(0) }]],
        },
      },
    ]
    const dataset = {
      meta: vi.fn(async () => ({
        capabilities: { cellBoundaries: true },
        segmentations: [{ kind: 'cell' }, { kind: 'nucleus' }],
      })),
      segmentationElements: vi.fn(async () => nucleusElements),
    }

    await expect(
      loadPlatformNucleusBoundaryElements(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: nucleusElements })
    expect(dataset.segmentationElements).toHaveBeenCalledWith('nucleus', selection.bbox)
  })

  it('reads SpatialData nuclei only from stores with a nucleus shapes element', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'spatialdata')
    const nucleusElements = [
      {
        id: 'cell-a',
        geometry: {
          kind: 'polygon' as const,
          rings: [[{ x: micrometers(0), y: micrometers(0) }]],
        },
      },
    ]
    const datasetFor = (segmentations: readonly { readonly kind: string }[]) => ({
      meta: vi.fn(async () => ({
        capabilities: { cellBoundaries: true },
        segmentations,
      })),
      segmentationElements: vi.fn(async () => nucleusElements),
    })
    const load = (dataset: ReturnType<typeof datasetFor>) =>
      loadPlatformNucleusBoundaryElements(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
        },
        readyLoadState.url,
        selection.bbox,
      )
    const withNuclei = datasetFor([{ kind: 'cell' }, { kind: 'nucleus' }])
    const cellsOnly = datasetFor([{ kind: 'cell' }])

    expect(adapter.capabilities.nucleusBoundaries).toBe(true)
    expect(
      nucleusBoundaryControlsVisibleFor(adapter, 'nucleus_boundaries', undefined),
    ).toBe(true)
    expect(nucleusBoundaryControlsVisibleFor(adapter, undefined, true)).toBe(false)
    expect(
      nucleusBoundaryControlsVisibleFor(
        appPlatformAdapterFor(readyLoadState, 'xenium'),
        undefined,
        undefined,
      ),
    ).toBe(true)
    expect(
      nucleusBoundaryControlsVisibleFor(
        appPlatformAdapterFor(readyLoadState, 'h5ad'),
        'nucleus_boundaries',
        true,
      ),
    ).toBe(false)
    // A Visium HD run whose metadata lists no nucleus segmentation (C4).
    expect(
      nucleusBoundaryControlsVisibleFor(
        appPlatformAdapterFor(readyLoadState, 'visium-hd'),
        undefined,
        false,
      ),
    ).toBe(false)
    expect(
      nucleusBoundaryControlsVisibleFor(
        appPlatformAdapterFor(readyLoadState, 'visium-hd'),
        undefined,
        true,
      ),
    ).toBe(true)
    // Nuclei alone load without the cell shapes.
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    await expect(load(withNuclei)).resolves.toEqual({ elements: nucleusElements })
    expect(withNuclei.segmentationElements).toHaveBeenCalledWith(
      'nucleus',
      selection.bbox,
    )
    await expect(load(cellsOnly)).resolves.toEqual({ elements: [] })
    expect(cellsOnly.segmentationElements).not.toHaveBeenCalled()
  })

  it('reads H5AD boundaries from the dataset only when it has label outlines', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'h5ad')
    const elements = [
      {
        id: '12',
        geometry: {
          kind: 'polygon' as const,
          rings: [[{ x: micrometers(0), y: micrometers(0) }]],
        },
      },
    ]
    const datasetFor = (cellBoundaries: boolean) => ({
      meta: vi.fn(async () => ({ capabilities: { cellBoundaries } })),
      elements: vi.fn(async () => ({ elements })),
    })
    const load = (dataset: ReturnType<typeof datasetFor>) =>
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: (async () => dataset) as unknown as SpatialDatasetLoader,
          loadBoundaryElements: vi.fn() as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      )
    const plain = datasetFor(false)
    const labelled = datasetFor(true)

    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.cellBoundaryHoverEnabled(true)).toBe(true)
    await expect(load(plain)).resolves.toEqual({ elements: [] })
    expect(plain.elements).not.toHaveBeenCalled()
    await expect(load(labelled)).resolves.toEqual({ elements })
    expect(labelled.elements).toHaveBeenCalledWith(selection.bbox)
  })

  it('reads SpatialData through AnnData workflows with dataset boundaries', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'spatialdata')
    const elements = [
      {
        id: 'cell-a',
        geometry: {
          kind: 'polygon' as const,
          rings: [[{ x: micrometers(0), y: micrometers(0) }]],
        },
      },
    ]
    const dataset = {
      meta: vi.fn(async () => ({ capabilities: { cellBoundaries: true } })),
      elements: vi.fn(async () => ({ elements })),
    }
    const loadBoundaryElements = vi.fn()

    expect(adapter.kind).toBe('spatialdata')
    expect(isAnnDataPlatform(adapter)).toBe(true)
    expect(isAnnDataPlatform(appPlatformAdapterFor(readyLoadState, 'h5ad'))).toBe(true)
    expect(isAnnDataPlatform(appPlatformAdapterFor(readyLoadState, 'xenium'))).toBe(false)
    expect(adapter.capabilities).toMatchObject({ annotations: true, transcripts: false })
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: true,
    })
    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements })
    expect(dataset.elements).toHaveBeenCalledWith(selection.bbox)
    expect(loadBoundaryElements).not.toHaveBeenCalled()
  })

  it('reads MERSCOPE through AnnData workflows with boundaries only while shown', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'merscope')
    const dataset = {
      meta: vi.fn(async () => ({ capabilities: { cellBoundaries: true } })),
      elements: vi.fn(async () => ({ elements: [] })),
    }
    const loadBoundaryElements = vi.fn()

    expect(adapter.kind).toBe('merscope')
    expect(PLATFORM_NAMES[adapter.kind]).toBe('MERSCOPE')
    expect(isAnnDataPlatform(adapter)).toBe(true)
    expect(adapter.capabilities).toMatchObject({
      annotations: true,
      nucleusBoundaries: false,
      transcripts: false,
    })
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.effectiveTranscriptOverlay(true)).toBe(false)
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: true,
    })
    await loadPlatformBoundaryElements(
      adapter,
      {
        getSpatialDataset: vi.fn(async () => dataset) as unknown as SpatialDatasetLoader,
        loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
      },
      readyLoadState.url,
      selection.bbox,
    )
    expect(dataset.elements).toHaveBeenCalledWith(selection.bbox)
    expect(loadBoundaryElements).not.toHaveBeenCalled()
  })

  it('reads Visium through AnnData workflows with true-size spots and outlines', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'visium')
    const elements = [
      {
        id: 'AAACAAGTATCTCCCA-1',
        geometry: {
          kind: 'polygon' as const,
          rings: [[{ x: micrometers(0), y: micrometers(0) }]],
        },
      },
    ]
    const dataset = {
      meta: vi.fn(async () => ({ capabilities: { cellBoundaries: true } })),
      elements: vi.fn(async () => ({ elements })),
    }
    const loadBoundaryElements = vi.fn()

    expect(adapter.kind).toBe('visium')
    expect(adapter.labels.embeddingElementPlural).toBe('spots')
    expect(adapter.trueSizePoints).toBe(true)
    expect(appPlatformAdapterFor(readyLoadState, 'h5ad').trueSizePoints).toBe(false)
    // A panel beside the main view draws a dataset as the main view would.
    expect(trueSizePointsFor('visium')).toBe(true)
    expect(trueSizePointsFor('xenium')).toBe(false)
    expect(isAnnDataPlatform(adapter)).toBe(true)
    expect(adapter.capabilities).toMatchObject({
      annotations: true,
      transcripts: false,
      nucleusBoundaries: false,
    })
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.geneExpressionOverlayEnabled(0)).toBe(true)
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: true,
    })
    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: vi.fn(
            async () => dataset,
          ) as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements })
    expect(dataset.elements).toHaveBeenCalledWith(selection.bbox)
    expect(loadBoundaryElements).not.toHaveBeenCalled()
  })

  it('reads Atera through AnnData workflows with cell and nucleus boundaries', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'atera')
    const cellElements = [
      {
        id: 'aaaaaaaa-1',
        geometry: {
          kind: 'polygon' as const,
          rings: [[{ x: micrometers(0), y: micrometers(0) }]],
        },
      },
    ]
    const nucleusElements = [{ ...cellElements[0], id: 'aaaaaaaa-1' }]
    const dataset = {
      meta: vi.fn(async () => ({
        capabilities: { cellBoundaries: true },
        segmentations: [{ kind: 'cell' }, { kind: 'nucleus' }],
      })),
      elements: vi.fn(async () => ({ elements: cellElements })),
      segmentationElements: vi.fn(async () => nucleusElements),
    }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const loadBoundaryElements = vi.fn()

    expect(adapter.kind).toBe('atera')
    expect(isAnnDataPlatform(adapter)).toBe(true)
    expect(adapter.capabilities).toMatchObject({
      annotations: true,
      nucleusBoundaries: true,
      transcripts: true,
      cellTranscriptDistribution: true,
      transcriptGeneOnlyFilter: false,
    })
    expect(adapter.effectiveTranscriptOverlay(true)).toBe(true)
    expect(adapter.cellBoundaryLoadingEnabled(false)).toBe(false)
    expect(adapter.cellBoundaryLoadingEnabled(true)).toBe(true)
    // Magic Lens reads ROI cells and matrix rows through the AnnData table.
    expect(adapter.magicLensAvailability(readyLoadState, 0)).toEqual({
      loadEnabled: true,
    })
    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: cellElements })
    await expect(
      loadPlatformNucleusBoundaryElements(
        adapter,
        { getSpatialDataset },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: nucleusElements })
    expect(dataset.segmentationElements).toHaveBeenCalledWith('nucleus', selection.bbox)
    expect(loadBoundaryElements).not.toHaveBeenCalled()
  })

  it('routes Atera transcripts to the dataset and keeps Xenium on its loaders', async () => {
    const capabilities = { rawParquet: false, nativeZarr: true, geneRanges: true }
    const aggregate = {
      bins: [],
      level: { level: 0, gridSizeMicrometers: 5, gridKeys: [], transcriptCounts: [] },
      source: 'native-zarr' as const,
      selectedFeatureNames: ['UMOD'],
      visibleTranscriptCount: 12,
    }
    const viewport = { points: [], groups: [], hitPointLimit: false }
    const dataset = {
      transcriptCapabilities: vi.fn(async () => capabilities),
      transcriptAggregates: vi.fn(async () => aggregate),
      transcriptViewport: vi.fn(async () => viewport),
    }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const loadTranscriptCapabilities = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: true,
    })) as TranscriptCapabilitiesLoader
    const loadTranscriptAggregates = vi.fn(
      async () => aggregate,
    ) as TranscriptAggregateLoader
    const loadTranscriptViewport = vi.fn(async () => viewport) as TranscriptViewportLoader
    const atera = appPlatformAdapterFor(readyLoadState, 'atera')
    const xenium = appPlatformAdapterFor(readyLoadState, 'xenium')
    const signal = new AbortController().signal

    await expect(
      loadPlatformTranscriptCapabilities(
        atera,
        { getSpatialDataset, loadTranscriptCapabilities },
        readyLoadState.url,
        { signal },
      ),
    ).resolves.toEqual(capabilities)
    await expect(
      loadPlatformTranscriptAggregates(
        atera,
        { getSpatialDataset, loadTranscriptAggregates },
        readyLoadState.url,
        selection.bbox,
        { signal, mode: 'density', featureNames: ['UMOD'], maxBins: 1_500 },
      ),
    ).resolves.toBe(aggregate)
    await expect(
      loadPlatformTranscriptViewport(
        atera,
        { getSpatialDataset, loadTranscriptViewport },
        readyLoadState.url,
        selection.bbox,
        {
          signal,
          pointLimit: 100,
          groupLimit: 4,
          minQv: 30,
          geneOnly: true,
          featureNames: ['UMOD'],
        },
      ),
    ).resolves.toBe(viewport)

    expect(getSpatialDataset).toHaveBeenCalledWith(readyLoadState.url)
    expect(dataset.transcriptAggregates).toHaveBeenCalledWith(selection.bbox, {
      featureNames: ['UMOD'],
      maxBins: 1_500,
      signal,
    })
    expect(dataset.transcriptViewport).toHaveBeenCalledWith(selection.bbox, {
      featureNames: ['UMOD'],
      pointLimit: 100,
      groupLimit: 4,
      minQv: 30,
      signal,
    })
    expect(loadTranscriptCapabilities).not.toHaveBeenCalled()
    expect(loadTranscriptAggregates).not.toHaveBeenCalled()
    expect(loadTranscriptViewport).not.toHaveBeenCalled()

    await loadPlatformTranscriptCapabilities(
      xenium,
      { getSpatialDataset, loadTranscriptCapabilities },
      readyLoadState.url,
      { signal },
    )
    await loadPlatformTranscriptAggregates(
      xenium,
      { getSpatialDataset, loadTranscriptAggregates },
      readyLoadState.url,
      selection.bbox,
      { signal, featureNames: [] },
    )
    await loadPlatformTranscriptViewport(
      xenium,
      { getSpatialDataset, loadTranscriptViewport },
      readyLoadState.url,
      selection.bbox,
      { signal, geneOnly: true },
    )

    expect(loadTranscriptCapabilities).toHaveBeenCalledWith(readyLoadState.url, {
      signal,
    })
    expect(loadTranscriptAggregates).toHaveBeenCalledWith(
      readyLoadState.url,
      selection.bbox,
      { signal, featureNames: [] },
    )
    expect(loadTranscriptViewport).toHaveBeenCalledWith(
      readyLoadState.url,
      selection.bbox,
      { signal, geneOnly: true },
    )
    expect(getSpatialDataset).toHaveBeenCalledTimes(3)
  })

  it('gives a SpatialData store transcripts from the dataset only when it has points', async () => {
    const point = {
      id: '4',
      cellId: null,
      cellAssignment: 'unassigned' as const,
      featureName: 'Actb',
      fovName: null,
      position: { x: micrometers(2), y: micrometers(3) },
      qv: Number.NaN,
    }
    const viewport = { points: [point], groups: [], hitPointLimit: false }
    const dataset = {
      transcriptCapabilities: vi.fn(async () => ({ rawParquet: true, nativeZarr: true })),
      transcriptAggregates: vi.fn(),
      transcriptViewport: vi.fn(async () => viewport),
    }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const withPoints = appPlatformAdapterFor(readyLoadState, 'spatialdata', 'transcripts')
    const withoutPoints = appPlatformAdapterFor(readyLoadState, 'spatialdata')
    const signal = new AbortController().signal

    expect(withoutPoints.capabilities).toMatchObject({
      transcripts: false,
      transcriptQualityScores: false,
    })
    expect(withoutPoints.effectiveTranscriptOverlay(true)).toBe(false)
    expect(withPoints.kind).toBe('spatialdata')
    expect(withPoints.capabilities).toMatchObject({
      transcripts: true,
      transcriptGeneOnlyFilter: false,
      transcriptQualityScores: false,
      cellTranscriptDistribution: false,
    })
    expect(withPoints.effectiveTranscriptOverlay(true)).toBe(true)

    await loadPlatformTranscriptCapabilities(
      withPoints,
      { getSpatialDataset, loadTranscriptCapabilities: vi.fn() },
      readyLoadState.url,
      { signal },
    )
    expect(dataset.transcriptCapabilities).toHaveBeenCalledWith({ signal })

    // Without selected genes, the export and the 3D view take every point.
    await expect(
      loadPlatformRoiTranscripts(
        withPoints,
        { getSpatialDataset, loadRoiTranscripts: vi.fn(), selectedGenes: [] },
        readyLoadState.url,
        selection,
      ),
    ).resolves.toEqual([
      {
        cellId: null,
        featureName: 'Actb',
        position: point.position,
        zLocation: undefined,
        qv: Number.NaN,
        overlapsNucleus: undefined,
        isGene: undefined,
      },
    ])
    await expect(
      loadPlatformRegionTranscripts(
        withPoints,
        { getSpatialDataset, loadRegionTranscripts: vi.fn() },
        readyLoadState.url,
        selection,
      ),
    ).resolves.toEqual({ points: [point], hitPointLimit: false })
    expect(dataset.transcriptViewport).toHaveBeenCalledWith(
      selection.bbox,
      expect.objectContaining({ featureNames: [] }),
    )
  })

  it('gives a MERSCOPE run transcripts from the dataset only when it has detected_transcripts.csv', async () => {
    const point = {
      id: '6',
      cellId: null,
      cellAssignment: 'unassigned' as const,
      featureName: 'GENE_A',
      fovName: null,
      position: { x: micrometers(1020), y: micrometers(2020) },
      qv: Number.NaN,
    }
    const dataset = {
      transcriptCapabilities: vi.fn(async () => ({ rawParquet: true, nativeZarr: true })),
      transcriptAggregates: vi.fn(),
      transcriptViewport: vi.fn(async () => ({
        points: [point],
        groups: [],
        hitPointLimit: false,
      })),
    }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const loadTranscriptCapabilities = vi.fn()
    const withTranscripts = appPlatformAdapterFor(
      readyLoadState,
      'merscope',
      'detected_transcripts.csv',
    )
    const withoutTranscripts = appPlatformAdapterFor(readyLoadState, 'merscope')
    const signal = new AbortController().signal

    expect(withoutTranscripts.capabilities.transcripts).toBe(false)
    expect(withoutTranscripts.effectiveTranscriptOverlay(true)).toBe(false)
    expect(withTranscripts.kind).toBe('merscope')
    expect(withTranscripts.capabilities).toMatchObject({
      cells: true,
      transcripts: true,
      transcriptGeneOnlyFilter: false,
      transcriptQualityScores: false,
      cellTranscriptDistribution: false,
      nucleusBoundaries: false,
    })
    expect(withTranscripts.effectiveTranscriptOverlay(true)).toBe(true)
    // CosMx, which shares MERSCOPE's adapter, keeps no transcripts.
    expect(
      appPlatformAdapterFor(readyLoadState, 'cosmx', 'detected_transcripts.csv')
        .capabilities.transcripts,
    ).toBe(false)

    await loadPlatformTranscriptCapabilities(
      withTranscripts,
      { getSpatialDataset, loadTranscriptCapabilities },
      readyLoadState.url,
      { signal },
    )
    expect(dataset.transcriptCapabilities).toHaveBeenCalledWith({ signal })
    expect(loadTranscriptCapabilities).not.toHaveBeenCalled()

    // Without selected genes, the export and the 3D view take every transcript.
    await expect(
      loadPlatformRoiTranscripts(
        withTranscripts,
        { getSpatialDataset, loadRoiTranscripts: vi.fn(), selectedGenes: [] },
        readyLoadState.url,
        selection,
      ),
    ).resolves.toMatchObject([{ featureName: 'GENE_A', cellId: null }])
    await expect(
      loadPlatformRegionTranscripts(
        withTranscripts,
        { getSpatialDataset, loadRegionTranscripts: vi.fn() },
        readyLoadState.url,
        selection,
      ),
    ).resolves.toEqual({ points: [point], hitPointLimit: false })
    expect(dataset.transcriptViewport).toHaveBeenCalledWith(
      selection.bbox,
      expect.objectContaining({ featureNames: [] }),
    )

    // A run without the file keeps refusing the export.
    await expect(
      loadPlatformRoiTranscripts(
        withoutTranscripts,
        { getSpatialDataset, loadRoiTranscripts: vi.fn(), selectedGenes: [] },
        readyLoadState.url,
        selection,
      ),
    ).rejects.toThrow('MERSCOPE datasets do not support ROI transcript export.')
  })

  it('exports and bins Atera transcripts for the selected genes only', async () => {
    const point = {
      id: '0,0:0',
      cellId: asCellId('aaaaaaaa-1'),
      featureName: 'UMOD',
      fovName: null,
      position: { x: micrometers(1), y: micrometers(1) },
      zLocation: 2,
      qv: 30,
      isGene: true,
    }
    const dataset = {
      transcriptCapabilities: vi.fn(),
      transcriptAggregates: vi.fn(),
      transcriptViewport: vi.fn(async () => ({
        points: [point],
        groups: [],
        hitPointLimit: false,
      })),
    }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const loadRoiTranscripts = vi.fn(async () => []) as RoiTranscriptsLoader
    const loadCellTranscriptDistribution = vi.fn() as CellTranscriptDistributionLoader
    const atera = appPlatformAdapterFor(readyLoadState, 'atera')
    const outline = [
      { x: micrometers(0), y: micrometers(0) },
      { x: micrometers(4), y: micrometers(0) },
      { x: micrometers(4), y: micrometers(4) },
    ]

    await expect(
      loadPlatformRoiTranscripts(
        atera,
        { getSpatialDataset, loadRoiTranscripts, selectedGenes: ['UMOD'] },
        readyLoadState.url,
        selection,
      ),
    ).resolves.toMatchObject([{ featureName: 'UMOD', qv: 30, zLocation: 2 }])
    await expect(
      loadPlatformCellTranscriptDistribution(
        atera,
        { getSpatialDataset, loadCellTranscriptDistribution, selectedGenes: ['UMOD'] },
        readyLoadState.url,
        asCellId('aaaaaaaa-1'),
        { boundaryPolygon: outline, minQv: 20 },
      ),
    ).resolves.toMatchObject({ transcriptCount: 1, featureNames: ['UMOD'] })

    expect(dataset.transcriptViewport).toHaveBeenCalledTimes(2)
    expect(dataset.transcriptViewport).toHaveBeenLastCalledWith(
      { minX: 0, maxX: 4, minY: 0, maxY: 4 },
      expect.objectContaining({ featureNames: ['UMOD'], minQv: 20 }),
    )
    expect(loadRoiTranscripts).not.toHaveBeenCalled()
    expect(loadCellTranscriptDistribution).not.toHaveBeenCalled()

    // Xenium keeps its loaders; H5AD has no transcripts to export.
    await loadPlatformRoiTranscripts(
      appPlatformAdapterFor(readyLoadState, 'xenium'),
      { getSpatialDataset, loadRoiTranscripts, selectedGenes: [] },
      readyLoadState.url,
      selection,
    )
    expect(loadRoiTranscripts).toHaveBeenCalledWith(readyLoadState.url, selection, {})
    await expect(
      loadPlatformRoiTranscripts(
        appPlatformAdapterFor(readyLoadState, 'h5ad'),
        { getSpatialDataset, loadRoiTranscripts, selectedGenes: [] },
        readyLoadState.url,
        selection,
      ),
    ).rejects.toThrow(
      'H5AD and SpatialData datasets do not support ROI transcript export.',
    )
  })

  it("reads a selection's transcripts for 3D: Atera's selected genes, Xenium's own loader (plan 36)", async () => {
    const point = {
      id: '0,0:0',
      cellId: asCellId('aaaaaaaa-1'),
      featureName: 'UMOD',
      fovName: null,
      position: { x: micrometers(1), y: micrometers(1) },
      zLocation: 2,
      qv: 30,
    }
    const dataset = {
      transcriptCapabilities: vi.fn(),
      transcriptAggregates: vi.fn(),
      transcriptViewport: vi.fn(async () => ({
        points: [point],
        groups: [],
        hitPointLimit: true,
      })),
    }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const loadRegionTranscripts = vi.fn(async () => ({
      points: [],
      hitPointLimit: false,
    })) as RegionTranscriptsLoader

    await expect(
      loadPlatformRegionTranscripts(
        appPlatformAdapterFor(readyLoadState, 'atera'),
        { getSpatialDataset, loadRegionTranscripts },
        readyLoadState.url,
        selection,
        { featureNames: ['UMOD'], pointLimit: 50, minQv: 25 },
      ),
    ).resolves.toEqual({ points: [point], hitPointLimit: true })
    expect(dataset.transcriptViewport).toHaveBeenCalledWith(
      selection.bbox,
      expect.objectContaining({ featureNames: ['UMOD'], pointLimit: 50, minQv: 25 }),
    )
    expect(loadRegionTranscripts).not.toHaveBeenCalled()

    await loadPlatformRegionTranscripts(
      appPlatformAdapterFor(readyLoadState, 'xenium'),
      { getSpatialDataset, loadRegionTranscripts },
      readyLoadState.url,
      selection,
      { minQv: 30 },
    )
    expect(loadRegionTranscripts).toHaveBeenCalledWith(readyLoadState.url, selection, {
      minQv: 30,
    })

    await expect(
      loadPlatformRegionTranscripts(
        appPlatformAdapterFor(readyLoadState, 'merscope'),
        { getSpatialDataset, loadRegionTranscripts },
        readyLoadState.url,
        selection,
      ),
    ).rejects.toThrow('MERSCOPE datasets have no transcripts to show in 3D.')
  })

  it("opens Atera's scan of every gene in a selection, and no other platform's", async () => {
    const scan = { bytesTotal: 1 }
    const dataset = { transcriptScan: vi.fn(async () => scan) }
    const getSpatialDataset = vi.fn(
      async () => dataset,
    ) as unknown as SpatialDatasetLoader
    const box = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(5),
        maxY: micrometers(5),
      },
    }

    await expect(
      openPlatformRegionScan(
        appPlatformAdapterFor(readyLoadState, 'atera'),
        getSpatialDataset,
        readyLoadState.url,
        box,
      ),
    ).resolves.toBe(scan)
    expect(dataset.transcriptScan).toHaveBeenCalledWith(box)
    await expect(
      openPlatformRegionScan(
        appPlatformAdapterFor(readyLoadState, 'xenium'),
        getSpatialDataset,
        readyLoadState.url,
        box,
      ),
    ).rejects.toThrow('Xenium datasets read every gene without a scan.')
  })

  it('rejects Atera transcript requests when the dataset has no transcript readers', async () => {
    const getSpatialDataset = vi.fn(async () => ({})) as unknown as SpatialDatasetLoader

    await expect(
      loadPlatformTranscriptCapabilities(
        appPlatformAdapterFor(readyLoadState, 'atera'),
        { getSpatialDataset, loadTranscriptCapabilities: vi.fn() },
        readyLoadState.url,
      ),
    ).rejects.toThrow('Loaded dataset does not read its own transcripts.')
  })

  it('loads Visium HD boundary, nucleus, and expression data through dataset capabilities', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'visium-hd')
    const elements = [{ id: 'cell-1', geometry: { kind: 'polygon' as const, rings: [] } }]
    const nuclei = [
      { id: 'nucleus-1', geometry: { kind: 'polygon' as const, rings: [] } },
    ]
    const expressionBatch = {
      elements: [],
      genes: ['Actb'],
      population: 'all' as const,
      maxCount: 0,
    }
    const dataset = {
      meta: vi.fn(async () => ({
        capabilities: { cellBoundaries: true },
        segmentations: [{ kind: 'nucleus' }],
      })),
      elements: vi.fn(async () => ({ elements })),
      segmentationElements: vi.fn(async () => nuclei),
      geneExpression: vi.fn(async () => expressionBatch),
    }
    const getSpatialDataset = vi.fn(async () => dataset)
    const loadBoundaryElements = vi.fn()
    const loadGeneExpression = vi.fn()

    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadBoundaryElements: loadBoundaryElements as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements })
    expect(loadBoundaryElements).not.toHaveBeenCalled()
    expect(dataset.elements).toHaveBeenCalledWith(selection.bbox)

    await expect(
      loadPlatformNucleusBoundaryElements(
        adapter,
        { getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: nuclei })
    expect(dataset.segmentationElements).toHaveBeenCalledWith('nucleus', selection.bbox)

    await expect(
      loadPlatformGeneExpression(
        adapter,
        {
          activeBinSize: 16,
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadGeneExpression: loadGeneExpression as GeneExpressionLoader,
        },
        readyLoadState.url,
        selection.bbox,
        ['Actb'],
      ),
    ).resolves.toBe(expressionBatch)
    expect(loadGeneExpression).not.toHaveBeenCalled()
    expect(dataset.geneExpression).toHaveBeenCalledWith(selection.bbox, ['Actb'], {
      binSizeMicrometers: 16,
    })
  })

  it('lets Visium HD expression LOD override the active display bin size', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'visium-hd')
    const expressionBatch = {
      elements: [],
      genes: ['Actb'],
      population: 'all' as const,
      maxCount: 0,
    }
    const dataset = {
      geneExpression: vi.fn(async () => expressionBatch),
    }
    const getSpatialDataset = vi.fn(async () => dataset)
    const loadGeneExpression = vi.fn()

    await expect(
      loadPlatformGeneExpression(
        adapter,
        {
          activeBinSize: 2,
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadGeneExpression: loadGeneExpression as GeneExpressionLoader,
        },
        readyLoadState.url,
        selection.bbox,
        ['Actb'],
        {
          limit: 120_000,
          sampleStride: 1,
          visiumHdBinSizeMicrometers: 8,
        },
      ),
    ).resolves.toBe(expressionBatch)

    expect(loadGeneExpression).not.toHaveBeenCalled()
    expect(dataset.geneExpression).toHaveBeenCalledWith(selection.bbox, ['Actb'], {
      limit: 120_000,
      sampleStride: 1,
      binSizeMicrometers: 8,
    })
  })

  it('returns empty Visium HD overlays when boundary capabilities are absent', async () => {
    const adapter = appPlatformAdapterFor(readyLoadState, 'visium-hd')
    const dataset = {
      meta: vi.fn(async () => ({
        capabilities: { cellBoundaries: false },
        segmentations: [],
      })),
      elements: vi.fn(),
    }
    const getSpatialDataset = vi.fn(async () => dataset)

    await expect(
      loadPlatformBoundaryElements(
        adapter,
        {
          getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader,
          loadBoundaryElements: vi.fn() as BoundaryElementsLoader,
        },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: [] })
    expect(dataset.elements).not.toHaveBeenCalled()

    await expect(
      loadPlatformNucleusBoundaryElements(
        adapter,
        { getSpatialDataset: getSpatialDataset as unknown as SpatialDatasetLoader },
        readyLoadState.url,
        selection.bbox,
      ),
    ).resolves.toEqual({ elements: [] })
  })
})

describe('a dataset beside the open one', () => {
  const named = (name: string | null) => ({
    transcriptSourceName: vi.fn(() => Promise.resolve(name)),
  })

  it('has transcripts where its dataset names some, as the open dataset would', async () => {
    const points = named('transcripts')
    const spatialData = await loadDatasetPlatformAdapter(points, 'spatialdata')
    expect(spatialData.capabilities.transcripts).toBe(true)
    expect(spatialData).toBe(
      appPlatformAdapterFor(readyLoadState, 'spatialdata', 'transcripts'),
    )

    const csv = await loadDatasetPlatformAdapter(
      named('detected_transcripts.csv'),
      'merscope',
      {
        signal: new AbortController().signal,
      },
    )
    expect(csv).toBe(
      appPlatformAdapterFor(readyLoadState, 'merscope', 'detected_transcripts.csv'),
    )
    expect(csv.capabilities.transcripts).toBe(true)
  })

  it('has none where its dataset names none, and asks only SpatialData and MERSCOPE', async () => {
    const none = named(null)
    const spatialData = await loadDatasetPlatformAdapter(none, 'spatialdata')
    expect(spatialData.capabilities.transcripts).toBe(false)
    expect(transcriptsUnavailableReason(spatialData)).toBe(
      'its store has no points element in its coordinate system',
    )
    const merscope = await loadDatasetPlatformAdapter(none, 'merscope')
    expect(transcriptsUnavailableReason(merscope)).toBe(
      'its run has no detected_transcripts.csv',
    )
    expect(none.transcriptSourceName).toHaveBeenCalledTimes(2)

    // Other platforms are their platform's adapter, asked nothing.
    const asked = named('transcripts')
    const xenium = await loadDatasetPlatformAdapter(asked, 'xenium')
    expect(xenium.capabilities.transcripts).toBe(true)
    const cosmx = await loadDatasetPlatformAdapter(asked, 'cosmx')
    expect(transcriptsUnavailableReason(cosmx)).toBe(
      `${PLATFORM_NAMES.cosmx} datasets have no transcripts to read`,
    )
    expect(asked.transcriptSourceName).not.toHaveBeenCalled()
    // A dataset that cannot say is taken to have none.
    expect(
      (await loadDatasetPlatformAdapter({}, 'spatialdata')).capabilities.transcripts,
    ).toBe(false)
  })
})
