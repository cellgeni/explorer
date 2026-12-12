import { describe, expect, it, vi } from 'vitest'
import { summarizeCellTranscriptZDistribution } from '../../data/cellTranscripts'
import { micrometers, type BBox } from '../../data/coords'
import type { CellId } from '../../data/cellid'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import type { RoiSelection } from '../../data/roiSelection'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'
import type { Affine2D } from '../../datasets/spatialDataTransforms'
import type { DatasetCell, Platform } from '../../datasets/spatialDataset'
import type { CollectionPreviewLoaders } from './collectionPreviewData'
import {
  LENS_SIDES,
  panelLensQuery,
  panelLensUnavailable,
  panelReferenceCells,
  panelToolLoaders,
  sectionPoint,
  sectionSelection,
  shownPoint,
  shownSelection,
} from './panelTools'

const point = (x: number, y: number) => ({ x: micrometers(x), y: micrometers(y) })
const bbox = (minX: number, minY: number, maxX: number, maxY: number): BBox => ({
  minX: micrometers(minX),
  minY: micrometers(minY),
  maxX: micrometers(maxX),
  maxY: micrometers(maxY),
})
// Twice the size, then 10 µm right and 20 µm down.
const SCALED: Affine2D = { a: 2, b: 0, c: 10, d: 0, e: 2, f: 20 }
// A quarter turn: x' = -y, y' = x.
const TURNED: Affine2D = { a: 0, b: -1, c: 0, d: 1, e: 0, f: 0 }
// A shear along x.
const SHEARED: Affine2D = { a: 1, b: 0.5, c: 0, d: 0, e: 1, f: 0 }

describe('a panel’s tools in a placed section', () => {
  it('takes a point back into the section and out again', () => {
    expect(sectionPoint(point(30, 60), SCALED)).toEqual(point(10, 20))
    expect(shownPoint(point(10, 20), SCALED)).toEqual(point(30, 60))
    expect(sectionPoint(point(3, 4), null)).toEqual(point(3, 4))
  })

  it('keeps a box a box where the placement only scales and moves', () => {
    const drawn: RoiSelection = { kind: 'box', bbox: bbox(10, 20, 30, 60) }

    expect(sectionSelection(drawn, null)).toBe(drawn)
    expect(sectionSelection(drawn, SCALED)).toEqual({
      kind: 'box',
      bbox: bbox(0, 0, 10, 20),
    })
  })

  it('turns a box drawn over a turned section into its corners, turned back', () => {
    const drawn: RoiSelection = { kind: 'box', bbox: bbox(0, 0, 10, 20) }
    const read = sectionSelection(drawn, TURNED)

    expect(read.kind).toBe('lasso')
    if (read.kind !== 'lasso') return
    // Undone, a quarter turn takes (x, y) to (y, -x).
    expect(read.points.map(({ x, y }) => [x + 0, y + 0])).toEqual([
      [0, 0],
      [0, -10],
      [20, -10],
      [20, 0],
    ])
    expect(read.bbox).toEqual(bbox(0, -10, 20, 0))
  })

  it('draws a selection the link names where the placement puts it (plan 30)', () => {
    const read: RoiSelection = { kind: 'box', bbox: bbox(0, 0, 10, 20) }

    expect(shownSelection(read, null)).toBe(read)
    // Scaled and moved, a box stays a box, sectionSelection undone.
    expect(shownSelection(read, SCALED)).toEqual({
      kind: 'box',
      bbox: bbox(10, 20, 30, 60),
    })
    expect(sectionSelection(shownSelection(read, SCALED), SCALED)).toEqual(read)
    // Turned, its corners make a lasso.
    const turned = shownSelection(read, TURNED)
    expect(turned.kind).toBe('lasso')
    expect(turned.bbox).toEqual(bbox(-20, 0, 0, 10))
  })

  it('reads the lens as the main view’s: the box around its circle, then the circle', () => {
    expect(panelLensQuery(point(100, 50), 20, null)).toEqual({
      selection: bbox(80, 30, 120, 70),
      filter: { center: point(100, 50), radiusMicrometers: 20 },
    })
  })

  it('keeps the lens a circle in a section turned or scaled evenly', () => {
    const query = panelLensQuery(point(30, 60), 20, SCALED)

    expect(query.filter).toEqual({ center: point(10, 20), radiusMicrometers: 10 })
    expect(query.selection).toEqual(bbox(0, 10, 20, 30))
  })

  it('reads the lens as a polygon in a sheared section', () => {
    const query = panelLensQuery(point(0, 0), 10, SHEARED)

    expect(query.filter).toBeNull()
    expect(query.selection).toMatchObject({ kind: 'lasso' })
    if (!('kind' in query.selection) || query.selection.kind !== 'lasso') return
    expect(query.selection.points).toHaveLength(LENS_SIDES)
  })
})

describe('the reference cells of a panel’s selection', () => {
  it('takes cells spread through the section, leaving out those without an ID', () => {
    const cells = panelReferenceCells({
      positions: new Float32Array([0, 1, 2, 3, 4, 5]),
      cellIds: ['a', '', 'c'],
      bounds: { minX: 0, minY: 1, maxX: 4, maxY: 5 },
    })

    expect(cells).toEqual([
      { id: 'a', position: point(0, 1) },
      { id: 'c', position: point(4, 5) },
    ])
  })
})

describe('a panel’s Magic Lens', () => {
  it('is offered where the main view offers it, once the section is open', () => {
    expect(panelLensUnavailable('https://example.test/x', null)).toBe(
      'Reading the section…',
    )
    expect(panelLensUnavailable('https://example.test/x', 'xenium')).toBeNull()
    expect(panelLensUnavailable('https://example.test/x', 'atera')).toBeNull()
    expect(panelLensUnavailable('https://example.test/x', 'h5ad')).toBeNull()
    expect(panelLensUnavailable('https://example.test/x', 'visium-hd')).toBe(
      'Bins pending',
    )
    expect(panelLensUnavailable('https://example.test/x', 'image')).toBe(
      'Unavailable for image-only sources',
    )
  })
})

describe('what a panel’s tools read', () => {
  const URL = 'https://example.test/s2.zarr'
  const CELLS: readonly DatasetCell[] = [
    { id: 'a' as CellId, position: point(0, 0) },
    { id: 'b' as CellId, position: point(10, 10) },
  ]
  const STATS = {
    genes: [],
    cellCount: 1,
    sampledCellCount: 1,
    totalCount: 0,
    hitCellLimit: false,
  }

  function setup(
    platform: Platform,
    options: {
      readonly openUrl?: string
      readonly unitSource?: 'declared' | 'unknown'
      readonly coordinateEmbedding?: string
    } = {},
  ) {
    const overview: CellOverviewPoint[] = [
      { cellId: 'a' as CellId, position: point(0, 0), transcriptCount: 0 },
      {
        cellId: 'b' as CellId,
        position: point(10, 10),
        transcriptCount: 0,
        readMetadata: () => ({ leiden: '3' }),
      },
    ]
    const dataset = {
      meta: vi.fn(() =>
        Promise.resolve({
          platform,
          ...(options.coordinateEmbedding === undefined
            ? {}
            : { coordinateEmbedding: options.coordinateEmbedding }),
        }),
      ),
      ...(options.unitSource === undefined
        ? {}
        : { units: vi.fn(() => Promise.resolve({ source: options.unitSource })) }),
      cells: vi.fn(() => Promise.resolve(CELLS)),
      matrix: vi.fn(() => Promise.resolve({ cells: new Map(), genes: [] })),
      overview: vi.fn(() => Promise.resolve(overview)),
    }
    const detection = { platform: 'xenium', baseUrl: URL } as SpatialDatasetDetection
    const previewLoaders = {
      detectSpatialDataset: vi.fn(() => Promise.resolve(detection)),
    } as unknown as CollectionPreviewLoaders
    const getSpatialDataset = vi.fn(() => Promise.resolve(dataset as never))
    const loadRoiCells = vi.fn(() => Promise.resolve(CELLS))
    const loadRoiGeneStats = vi.fn(() => Promise.resolve(STATS))
    const loadCellRow = vi.fn((_url: string, id: string) =>
      Promise.resolve<DatasetCell | null>(
        id === 'b'
          ? {
              id: 'b' as CellId,
              position: point(10, 10),
              nucleusCount: 1,
              segmentationMethod: 'Boundary',
            }
          : null,
      ),
    )
    const loadCellTranscriptDistribution = vi.fn(() =>
      Promise.resolve(summarizeCellTranscriptZDistribution([{ zLocation: 1 }])),
    )
    const loaders = panelToolLoaders(previewLoaders, {
      getSpatialDataset,
      loadRoiCells,
      loadRoiGeneStats,
      loadCellRow,
      loadCellTranscriptDistribution,
      matrix: '/raw/X',
      openUrl: options.openUrl ?? null,
    })

    return {
      loaders,
      loadCellTranscriptDistribution,
      dataset,
      previewLoaders,
      getSpatialDataset,
      loadRoiCells,
      loadRoiGeneStats,
      loadCellRow,
    }
  }

  it('gives the unit of the section’s areas as the main view does (plan 30)', async () => {
    await expect(
      setup('spatialdata', { unitSource: 'unknown' }).loaders.unitLabel(URL),
    ).resolves.toBe('units')
    await expect(
      setup('spatialdata', { unitSource: 'declared' }).loaders.unitLabel(URL),
    ).resolves.toBe('µm')
    await expect(
      setup('h5ad', { coordinateEmbedding: 'X_umap' }).loaders.unitLabel(URL),
    ).resolves.toBe('units')
    await expect(setup('xenium').loaders.unitLabel(URL)).resolves.toBe('µm')
  })

  it('opens the section as its preview does, planned once', async () => {
    const { loaders, previewLoaders, getSpatialDataset } = setup('xenium')

    await expect(loaders.platform(URL)).resolves.toBe('xenium')
    await loaders.platform(URL)

    expect(previewLoaders.detectSpatialDataset).toHaveBeenCalledTimes(1)
    expect(getSpatialDataset).toHaveBeenCalledWith(URL, {})
  })

  it('opens the open dataset as the main view does', async () => {
    const { loaders, previewLoaders } = setup('h5ad', { openUrl: URL })

    await loaders.platform(URL)
    expect(previewLoaders.detectSpatialDataset).not.toHaveBeenCalled()
  })

  it('reads a Xenium cell’s transcripts by depth through Xenium’s own loader', async () => {
    const { loaders, loadCellTranscriptDistribution } = setup('xenium')
    const options = {
      minQv: 20,
      boundaryPolygon: [point(0, 0), point(2, 0), point(0, 2)],
    }

    await expect(
      loaders.loadCellTranscriptDistribution?.(URL, 'b' as CellId, ['CD3E'], options),
    ).resolves.toMatchObject({ zCount: 1 })
    expect(loadCellTranscriptDistribution).toHaveBeenCalledWith(URL, 'b', options)
  })

  it('reads a Xenium section’s cells and genes through Xenium’s own loaders', async () => {
    const { loaders, loadRoiCells, loadRoiGeneStats, dataset } = setup('xenium')
    const selection = bbox(0, 0, 5, 5)

    await loaders.loadRoiCells(URL, selection, { limit: 10 })
    await loaders.loadRoiGeneStats(URL, CELLS, { cellLimit: 1 })

    expect(loadRoiCells).toHaveBeenCalledWith(URL, selection, { limit: 10 })
    expect(loadRoiGeneStats).toHaveBeenCalledWith(URL, CELLS, { cellLimit: 1 })
    expect(dataset.cells).not.toHaveBeenCalled()
  })

  it('reads an AnnData section’s from its table, genes from the main view’s matrix', async () => {
    const { loaders, loadRoiCells, dataset } = setup('h5ad')
    const selection = bbox(0, 0, 5, 5)

    await expect(loaders.loadRoiCells(URL, selection, { limit: 10 })).resolves.toBe(CELLS)
    await loaders.loadRoiGeneStats(URL, CELLS, { cellLimit: 1, sampleStrategy: 'head' })

    expect(loadRoiCells).not.toHaveBeenCalled()
    expect(dataset.cells).toHaveBeenCalledWith(selection, { limit: 10 })
    expect(dataset.matrix).toHaveBeenCalledWith(['a'], { matrix: '/raw/X' })
  })

  it('reads an AnnData cell from the overview, with its observations', async () => {
    const { loaders, dataset } = setup('h5ad')

    const cell = await loaders.loadCell(URL, {
      index: 1,
      id: 'b',
      position: point(10, 10),
    })

    expect(cell).toMatchObject({ id: 'b', position: [10, -10] })
    expect(cell?.readMetadata?.()).toEqual({ leiden: '3' })
    expect(dataset.cells).not.toHaveBeenCalled()
  })

  it('reads a Xenium cell’s whole row, by its ID where it lies', async () => {
    const { loaders, loadCellRow, loadRoiCells } = setup('xenium')

    const cell = await loaders.loadCell(URL, {
      index: 0,
      id: 'b',
      position: point(10, 10),
    })

    expect(cell).toMatchObject({
      id: 'b',
      position: [10, -10],
      nucleusCount: 1,
      segmentationMethod: 'Boundary',
    })
    expect(loadCellRow).toHaveBeenCalledWith(URL, 'b', bbox(9, 9, 11, 11), {})
    expect(loadRoiCells).not.toHaveBeenCalled()
    await expect(
      loaders.loadCell(URL, { index: 0, id: 'z', position: point(10, 10) }),
    ).resolves.toBeNull()
  })

  it('finds an AnnData cell the overview does not list where it lies', async () => {
    const { loaders, dataset } = setup('h5ad')

    const cell = await loaders.loadCell(URL, {
      index: 5,
      id: 'b',
      position: point(10, 10),
    })

    expect(cell).toMatchObject({ id: 'b', position: [10, -10] })
    expect(dataset.cells).toHaveBeenCalledWith(bbox(9, 9, 11, 11), { limit: 64 })
  })
})
