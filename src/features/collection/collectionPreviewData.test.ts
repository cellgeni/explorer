import { describe, expect, it, vi } from 'vitest'
import { asAnyCellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import { setDatasetManifest } from '../../data/datasetFiles'
import type { CellOverviewPoint } from '../../data/hyparquetCells'
import { parseDatasetManifest } from '../../datasets/datasetManifest'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'
import type {
  GeneExpressionBatch,
  GeneExpressionElement,
} from '../../datasets/spatialDataset'
import {
  openPreviewSource,
  PREVIEW_MAX_WHOLE_FILE_BYTES,
  PreviewMatrixUnavailableError,
  PreviewScoresUnavailableError,
  PreviewUnavailableError,
  previewMeanExpression,
  shownClassOf,
  type CollectionPreviewLoaders,
  type PreviewClasses,
} from './collectionPreviewData'

const URL_A = 'https://example.test/a.zarr'

function point(x: number, y: number, cellId?: string) {
  return {
    position: { x: micrometers(x), y: micrometers(y) },
    transcriptCount: 0,
    ...(cellId === undefined ? {} : { cellId: asAnyCellId(cellId) }),
  }
}

function loaders(
  detection: Partial<SpatialDatasetDetection> | Record<string, unknown>,
  overrides: Partial<CollectionPreviewLoaders> = {},
): CollectionPreviewLoaders {
  return {
    detectSpatialDataset: vi.fn(async () => ({
      baseUrl: URL_A,
      checked: [],
      ...detection,
    })) as unknown as CollectionPreviewLoaders['detectSpatialDataset'],
    getSpatialDataset: vi.fn(async () => {
      throw new Error('Unexpected dataset.')
    }),
    loadDatasetOverview: vi.fn(async () => {
      throw new Error('Unexpected overview.')
    }),
    loadGeneExpression: vi.fn(async () => {
      throw new Error('Unexpected expression.')
    }),
    loadAnnotations: vi.fn(async () => {
      throw new Error('Unexpected annotations.')
    }),
    fetchImpl: rangeHost(),
    ...overrides,
  }
}

// A host that answers a Range request with 206 and anything else with 200,
// without saying a size; `headers` are those of a HEAD response.
function rangeHost(headers: Record<string, string> = {}) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? new Response(null, { headers })
      : new Response(null, {
          status: new Headers(init?.headers).has('range') ? 206 : 200,
        }),
  ) as unknown as typeof fetch
}

async function unavailableReason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(PreviewUnavailableError)
    return (error as Error).message
  }

  throw new Error('Expected no preview.')
}

describe('openPreviewSource', () => {
  it('reads AnnData cells and scores through the dataset', async () => {
    const geneExpression = vi.fn(async () => ({
      genes: ['Aqp4', 'Gfap'],
      maxCount: 6,
      elements: [
        { id: 'a', position: { x: micrometers(0), y: micrometers(0) }, count: 2 },
        { id: 'b', position: { x: micrometers(10), y: micrometers(4) }, count: 6 },
      ],
    }))
    const dataset = {
      meta: vi.fn(),
      overview: vi.fn(async () => [point(0, 0), point(10, 4)]),
      geneExpression,
    }
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        { getSpatialDataset: vi.fn(async () => dataset as never) },
      ),
    )

    const cells = await source.cells()
    expect([...cells.positions]).toEqual([0, 0, 10, 4])
    expect(cells.bounds).toEqual({ minX: 0, maxX: 10, minY: 0, maxY: 4 })

    const scores = await source.scores(cells, ['Aqp4', 'Gfap'], 'mean')
    expect([...scores.scores]).toEqual([1, 3])
    expect(scores.maxScore).toBe(3)

    // A stored NaN is no score, so the highest is that of the others
    // (EXP-241).
    geneExpression.mockResolvedValueOnce({
      genes: ['Aqp4'],
      maxCount: 5,
      elements: [
        {
          id: 'a',
          position: { x: micrometers(0), y: micrometers(0) },
          count: Number.NaN,
        },
        { id: 'b', position: { x: micrometers(10), y: micrometers(4) }, count: 5 },
      ],
    })
    expect((await source.scores(cells, ['Aqp4'], 'sum')).maxScore).toBe(5)
    // Every cell: the query box is the cells' bounds and a little more.
    const [bbox, genes] = geneExpression.mock.calls[0] as unknown as [
      { minX: number; maxX: number; minY: number; maxY: number },
      readonly string[],
    ]
    expect(genes).toEqual(['Aqp4', 'Gfap'])
    expect(bbox.minX).toBeLessThan(0)
    expect(bbox.maxX).toBeGreaterThan(10)
    expect(bbox.maxY).toBeGreaterThan(4)
  })

  it('gives the mean over every cell of the section, whichever cells the reader lists', async () => {
    // A section of four cells, one with 6 of the gene, one with 2.
    const cellOf = (index: number, count: number): GeneExpressionElement => ({
      id: `c${index.toString()}`,
      position: { x: micrometers(index), y: micrometers(0) },
      count,
    })
    const read = async (batch: Partial<GeneExpressionBatch>) => {
      const dataset = {
        meta: vi.fn(),
        overview: vi.fn(async () => [
          point(0, 0, 'c0'),
          point(1, 0, 'c1'),
          point(2, 0, 'c2'),
          point(3, 0, 'c3'),
        ]),
        geneExpression: vi.fn(async () => ({
          genes: ['Aqp4'],
          maxCount: 6,
          population: 'all' as const,
          elements: [],
          ...batch,
        })),
      }
      const source = await openPreviewSource(
        URL_A,
        loaders(
          { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
          { getSpatialDataset: vi.fn(async () => dataset as never) },
        ),
      )
      return source.scores(await source.cells(), ['Aqp4'], 'sum')
    }

    // Every cell listed, zeros included: (6 + 0 + 2 + 0) / 4.
    expect(
      (
        await read({
          elements: [cellOf(0, 6), cellOf(1, 0), cellOf(2, 2), cellOf(3, 0)],
          cellCount: 4,
        })
      ).meanExpression,
    ).toBe(2)
    // Only the cells with expression listed, as Xenium's reader does: the
    // other two count as 0, so the mean is not that of the two listed (4).
    expect(
      (
        await read({
          population: 'expressing',
          elements: [cellOf(0, 6), cellOf(2, 2)],
          cellCount: 4,
        })
      ).meanExpression,
    ).toBe(2)
    // The cells with expression and a sample of the others.
    expect(
      (
        await read({
          population: 'sampled',
          elements: [cellOf(0, 6), cellOf(1, 0), cellOf(2, 2)],
          cellCount: 4,
        })
      ).meanExpression,
    ).toBe(2)
    // The score mode does not change it: two genes, a mean of their counts.
    const mean = await read({
      genes: ['Aqp4', 'Gfap'],
      population: 'expressing',
      elements: [cellOf(0, 6), cellOf(2, 2)],
      cellCount: 4,
    })
    expect(mean.meanExpression).toBe(2)
    expect([...mean.scores]).toEqual([6, 2])
  })

  it('gives no mean where the read does not cover the section, or does not say what it covers', async () => {
    const element = (index: number, count: number): GeneExpressionElement => ({
      id: `c${index.toString()}`,
      position: { x: micrometers(index), y: micrometers(0) },
      count,
    })
    const batch = (overrides: Partial<GeneExpressionBatch>): GeneExpressionBatch => ({
      genes: ['Aqp4'],
      maxCount: 6,
      population: 'expressing',
      elements: [element(0, 6), element(2, 2)],
      ...overrides,
    })

    expect(previewMeanExpression(batch({ cellCount: 4 }), 4)).toBe(2)
    // A read capped at 3 of the section's 4 cells has a partial sum.
    expect(previewMeanExpression(batch({ cellCount: 3 }), 4)).toBeUndefined()
    // Cells it read are not those of the section, or more than it read.
    expect(previewMeanExpression(batch({ cellCount: 5 }), 4)).toBeUndefined()
    expect(previewMeanExpression(batch({ cellCount: 1 }), 1)).toBeUndefined()
    // Only the cells with expression, and no count of the others: the total
    // is not known, so it is not guessed from the cells listed.
    expect(previewMeanExpression(batch({}), 2)).toBeUndefined()
    expect(previewMeanExpression(batch({ population: 'sampled' }), 2)).toBeUndefined()
    // A batch that lists every cell says how many it read.
    expect(previewMeanExpression(batch({ population: 'all' }), 2)).toBe(4)
    expect(previewMeanExpression(batch({ population: 'all' }), 4)).toBeUndefined()
    // It says every cell, but lists fewer than it read.
    expect(
      previewMeanExpression(batch({ population: 'all', cellCount: 4 }), 4),
    ).toBeUndefined()
  })

  it('leaves a stored NaN or infinity out of the mean, with its cell', () => {
    const element = (index: number, count: number): GeneExpressionElement => ({
      id: `c${index.toString()}`,
      position: { x: micrometers(index), y: micrometers(0) },
      count,
    })
    const batch = (counts: readonly number[]): GeneExpressionBatch => ({
      genes: ['Aqp4'],
      maxCount: 6,
      population: 'all',
      cellCount: counts.length,
      elements: counts.map((count, index) => element(index, count)),
    })

    // (6 + 2 + 0) / 3 cells with a value.
    expect(previewMeanExpression(batch([6, Number.NaN, 2, 0]), 4)).toBe(8 / 3)
    expect(previewMeanExpression(batch([6, Number.POSITIVE_INFINITY, 0]), 3)).toBe(3)
    expect(previewMeanExpression(batch([Number.NaN]), 1)).toBeUndefined()
  })

  it('keeps the z of cells placed in 3D, for the cells and their scores', async () => {
    const deep = (x: number, z: number, cellId: string): CellOverviewPoint => ({
      ...point(x, 0, cellId),
      z,
    })
    const dataset = {
      overview: vi.fn(async (): Promise<CellOverviewPoint[]> => [
        deep(0, 5, 'a'),
        deep(10, 25, 'b'),
        deep(20, 15, 'c'),
      ]),
      geneExpression: vi.fn(async () => ({
        genes: ['Aqp4'],
        maxCount: 4,
        elements: [
          { id: 'c', position: { x: micrometers(20), y: micrometers(0) }, count: 4 },
          { id: 'a', position: { x: micrometers(0), y: micrometers(0) }, count: 1 },
        ],
      })),
    }
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        { getSpatialDataset: vi.fn(async () => dataset as never) },
      ),
    )

    const cells = await source.cells()
    expect(cells.depths).toEqual({ values: Float32Array.of(5, 25, 15), min: 5, max: 25 })
    const scores = await source.scores(cells, ['Aqp4'], 'sum')
    expect([...(scores.depths ?? [])]).toEqual([15, 5])

    // Cells in a plane have no depths.
    dataset.overview.mockResolvedValueOnce([deep(0, 5, 'a'), deep(10, 5, 'b')])
    expect((await source.cells()).depths).toBeUndefined()
    dataset.overview.mockResolvedValueOnce([point(0, 0, 'a'), deep(10, 5, 'b')])
    expect((await source.cells()).depths).toBeUndefined()
  })

  it('sizes cells by their areas, and Visium spots at their size at every zoom', async () => {
    const spotArea = Math.PI * 27.5 ** 2
    const sized = (x: number, cellId: string, cellArea?: number): CellOverviewPoint => ({
      ...point(x, 0, cellId),
      ...(cellArea === undefined ? {} : { cellArea }),
    })
    const dataset = {
      meta: vi.fn(async () => ({ platform: 'visium' })),
      overview: vi.fn(async (): Promise<CellOverviewPoint[]> => [
        sized(0, 'a', spotArea),
        sized(10, 'b', spotArea),
      ]),
      geneExpression: vi.fn(async () => ({
        genes: ['Aqp4'],
        maxCount: 1,
        elements: [
          {
            id: 'b',
            position: { x: micrometers(10), y: micrometers(0) },
            count: 1,
            cellArea: spotArea,
          },
        ],
      })),
    }
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A },
        { getSpatialDataset: vi.fn(async () => dataset as never) },
      ),
    )

    // Spots share one radius, so none is stored per spot.
    const spots = await source.cells()
    expect(spots.radius).toBeCloseTo(27.5)
    expect(spots.trueSize).toBe(true)
    expect((await source.scores(spots, ['Aqp4'], 'sum')).radius).toBeCloseTo(27.5)

    // Cells of different areas keep their own; one without an area is a
    // point 10 µm across.
    dataset.meta.mockResolvedValueOnce({ platform: 'h5ad' })
    dataset.overview.mockResolvedValueOnce([
      sized(0, 'a', Math.PI * 4),
      sized(10, 'b'),
      sized(20, 'c', Math.PI * 36),
    ])
    const cells = await source.cells()
    expect(cells.radius).toEqual(Float32Array.of(2, 5, 6))
    expect(cells.trueSize).toBeUndefined()

    dataset.overview.mockResolvedValueOnce([sized(0, 'a'), sized(10, 'b')])
    expect((await source.cells()).radius).toBeUndefined()
  })

  it('takes the points’ full-view size from the dataset’s own platform', async () => {
    const dataset = {
      meta: vi.fn(async () => ({ platform: 'h5ad' })),
      overview: vi.fn(async () => [point(0, 0, 'a'), point(10, 0, 'b')]),
      geneExpression: vi.fn(),
    }
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        { getSpatialDataset: vi.fn(async () => dataset as never) },
      ),
    )

    // An .h5ad table's points are drawn at half the full-view size, a
    // Visium table's and a Xenium dataset's at the whole.
    expect((await source.cells()).pointSizeFullViewScale).toBe(0.5)
    dataset.meta.mockResolvedValueOnce({ platform: 'visium' })
    expect((await source.cells()).pointSizeFullViewScale).toBeUndefined()

    const xenium = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'xenium', baseUrl: URL_A },
        {
          loadDatasetOverview: vi.fn(async () => [point(0, 0, 'a')]) as never,
        },
      ),
    )
    expect((await xenium.cells()).pointSizeFullViewScale).toBeUndefined()
  })

  it('asks for the dataset again on each read, so a disposed one is reopened', async () => {
    const opened = [
      { overview: vi.fn(async () => [point(0, 0)]), geneExpression: vi.fn() },
      { overview: vi.fn(async () => [point(1, 1)]), geneExpression: vi.fn() },
    ]
    const getSpatialDataset = vi.fn(async () => opened.shift() as never)
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        { getSpatialDataset },
      ),
    )

    const cells = await source.cells()

    expect([...cells.positions]).toEqual([1, 1])
    expect(getSpatialDataset).toHaveBeenCalledTimes(2)
  })

  it('reads an AnnData table’s cells and genes without its obs columns, and its classes with them', async () => {
    const dataset = {
      overview: async () => [point(0, 0, 'c1')],
      geneExpression: vi.fn(async () => ({
        elements: [],
        genes: ['Aqp4'],
        population: 'all' as const,
        cellCount: 1,
        maxCount: 0,
      })),
      annotations: vi.fn(async () => []),
    }
    const getSpatialDataset = vi.fn<CollectionPreviewLoaders['getSpatialDataset']>(
      async () => dataset as never,
    )
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        { getSpatialDataset },
      ),
    )
    const options = () => getSpatialDataset.mock.calls.map(([, opened]) => opened)

    const cells = await source.cells()
    await source.scores(cells, ['Aqp4'], 'sum')
    expect(options()).toEqual([
      { skipObsColumns: true },
      { skipObsColumns: true },
      { skipObsColumns: true },
    ])

    // Classes, cells read for them, and the genes of the dataset the main
    // view has open come from the table the main view opens.
    getSpatialDataset.mockClear()
    await source.classes(cells, 'analysis:type')
    await source.cells(undefined, { obsColumns: true })
    await source.scores(cells, ['Aqp4'], 'sum', undefined, undefined, true)
    expect(options()).toEqual([{}, {}, {}])
  })

  it('reads a section of a file, which its obs columns split, with them', async () => {
    const getSpatialDataset = vi.fn<CollectionPreviewLoaders['getSpatialDataset']>(
      async () =>
        ({ overview: async () => [point(0, 0)], geneExpression: vi.fn() }) as never,
    )
    const source = await openPreviewSource(
      URL_A,
      loaders(
        {
          platform: 'h5ad',
          h5adUrl: URL_A,
          source: 'zarr',
          section: { fileUrl: URL_A, column: 'slide', value: 'S1' },
        },
        { getSpatialDataset },
      ),
    )

    await source.cells()
    expect(getSpatialDataset.mock.calls.map(([, opened]) => opened)).toEqual([{}, {}])
  })

  it('reads Xenium through the loaders the main view uses', async () => {
    const loadDatasetOverview = vi.fn(async () => [point(1, 1), point(5, 9)])
    const loadGeneExpression = vi.fn(async () => ({
      genes: ['EPCAM'],
      population: 'all' as const,
      maxCount: 3,
      elements: [
        { id: 'a', position: { x: micrometers(5), y: micrometers(9) }, count: 3 },
      ],
    }))
    const getSpatialDataset = vi.fn()
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'xenium' },
        { loadDatasetOverview, loadGeneExpression, getSpatialDataset },
      ),
    )
    const cells = await source.cells()
    const scores = await source.scores(cells, ['EPCAM'], 'sum')

    expect(loadDatasetOverview).toHaveBeenCalledWith(URL_A, { limit: null })
    expect(loadGeneExpression).toHaveBeenCalledWith(
      URL_A,
      expect.objectContaining({ minX: expect.any(Number) }),
      ['EPCAM'],
      {},
    )
    expect(scores.maxScore).toBe(3)
    expect(getSpatialDataset).not.toHaveBeenCalled()
  })

  it('keeps a Xenium run read from cell_feature_matrix.h5 to the Plots budget', async () => {
    setDatasetManifest(
      URL_A,
      parseDatasetManifest(
        { version: 1, platform: 'xenium', files: { cellFeatureMatrix: null } },
        `${URL_A}/explorer.json`,
      ),
    )
    const loadDatasetOverview = vi.fn(async () => [point(0, 0, 'a'), point(10, 20, 'b')])
    const loadGeneExpression = vi.fn(async () => ({
      genes: ['EPCAM'],
      maxCount: 3,
      population: 'expressing' as const,
      elements: [
        { id: 'a', position: { x: micrometers(0), y: micrometers(0) }, count: 3 },
      ],
    }))
    const estimateH5GeneRead = vi.fn(async () => ({
      kind: 'read' as const,
      bytes: 64 * 1024 * 1024,
    }))

    try {
      const preview = loaders(
        { platform: 'xenium' },
        { loadDatasetOverview, loadGeneExpression, estimateH5GeneRead },
      )
      const source = await openPreviewSource(URL_A, preview)
      const cells = await source.cells()

      await expect(source.scores(cells, ['EPCAM'], 'sum')).rejects.toBeInstanceOf(
        PreviewScoresUnavailableError,
      )
      expect(estimateH5GeneRead).toHaveBeenCalledWith(`${URL_A}/cell_feature_matrix.h5`)
      expect(loadGeneExpression).not.toHaveBeenCalled()

      // Within the budget, or open in the main view, it is read.
      estimateH5GeneRead.mockResolvedValueOnce({ kind: 'read', bytes: 1024 })
      await expect(source.scores(cells, ['EPCAM'], 'sum')).resolves.toMatchObject({
        maxScore: 3,
      })
      const open = await openPreviewSource(URL_A, preview, undefined, { open: true })
      await open.scores(await open.cells(), ['EPCAM'], 'sum')
      // A collection's source reads it once the main view opens it.
      await source.scores(cells, ['EPCAM'], 'sum', undefined, undefined, true)
      expect(estimateH5GeneRead).toHaveBeenCalledTimes(2)
      expect(loadGeneExpression).toHaveBeenCalledTimes(3)
    } finally {
      setDatasetManifest(URL_A, undefined)
    }
  })

  it('reads the classes of an annotation set for the drawn cells', async () => {
    const annotations = vi.fn(async () => [
      { id: 'analysis:type:a', label: 'type: A', cellIds: ['c1', 'c3', 'not-drawn'] },
      // c1 is in A already, so it stays A.
      { id: 'analysis:type:b', label: 'type: B', cellIds: ['c1', 'c2'] },
    ])
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        {
          getSpatialDataset: vi.fn(
            async () =>
              ({
                overview: async () => [
                  point(0, 0, 'c1'),
                  point(1, 0, 'c2'),
                  point(2, 0, 'c3'),
                  point(3, 0, 'c4'),
                ],
                geneExpression: vi.fn(),
                annotations,
              }) as never,
          ),
        },
      ),
    )
    const cells = await source.cells()
    const classes = await source.classes(cells, 'analysis:type')

    expect(annotations).toHaveBeenCalledWith({ groupId: 'analysis:type' })
    expect(classes.classes).toEqual([
      { id: 'analysis:type:a', label: 'type: A', cellCount: 3 },
      { id: 'analysis:type:b', label: 'type: B', cellCount: 2 },
    ])
    expect([...classes.classOf]).toEqual([0, 1, 0, -1])
  })

  it('reads Xenium classes through the main view loader', async () => {
    const loadAnnotations = vi.fn(async () => [
      { id: 'graphclust:1', label: 'Cluster 1', cellIds: [asAnyCellId('b')] },
    ])
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'xenium' },
        {
          loadDatasetOverview: vi.fn(async () => [point(0, 0, 'a'), point(1, 1, 'b')]),
          loadAnnotations,
        },
      ),
    )
    const classes = await source.classes(await source.cells(), 'graphclust')

    expect(loadAnnotations).toHaveBeenCalledWith(URL_A, { groupId: 'graphclust' })
    expect([...classes.classOf]).toEqual([-1, 0])
  })

  it('reads the values of a metadata track for the drawn cells', async () => {
    const metadataTrackValues = vi.fn(async () => [
      { cellId: 'c1', value: 2.5 },
      { cellId: 'c2', value: Number.NaN },
      { cellId: 'c3', value: -4 },
      { cellId: 'not-drawn', value: 9 },
    ])
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        {
          getSpatialDataset: vi.fn(
            async () =>
              ({
                overview: async () => [
                  point(0, 0, 'c1'),
                  point(1, 0, 'c2'),
                  point(2, 0, 'c3'),
                  point(3, 0, 'c4'),
                ],
                geneExpression: vi.fn(),
                metadataTracks: async () => [{ id: 'h5ad:qv' }],
                metadataTrackValues,
              }) as never,
          ),
        },
      ),
    )
    const values = await source.values(await source.cells(), 'h5ad:qv')

    expect(metadataTrackValues).toHaveBeenCalledWith('h5ad:qv', {})
    // A stored NaN, and a cell the track does not list, have no value.
    expect([...values.values]).toEqual([2.5, Number.NaN, -4, Number.NaN])
    expect(values.count).toBe(2)
  })

  it('leaves a dataset without the track, or without tracks, uncoloured', async () => {
    const metadataTrackValues = vi.fn()
    const datasets = [
      {
        overview: async () => [point(0, 0, 'c1')],
        geneExpression: vi.fn(),
        metadataTracks: async () => [{ id: 'h5ad:other' }],
        metadataTrackValues,
      },
      { overview: async () => [point(0, 0, 'c1')], geneExpression: vi.fn() },
    ]

    for (const dataset of datasets) {
      const source = await openPreviewSource(
        URL_A,
        loaders(
          { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
          { getSpatialDataset: vi.fn(async () => dataset as never) },
        ),
      )
      const values = await source.values(await source.cells(), 'h5ad:qv')

      expect([...values.values]).toEqual([Number.NaN])
      expect(values.count).toBe(0)
    }
    // Asking for a track the dataset lacks is an error, so it is not asked.
    expect(metadataTrackValues).not.toHaveBeenCalled()
  })

  it('reads no values for Xenium, which has no tracks of its own', async () => {
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'xenium' },
        { loadDatasetOverview: vi.fn(async () => [point(0, 0, 'a'), point(1, 1, 'b')]) },
      ),
    )
    const values = await source.values(await source.cells(), 'import:qv')

    expect(values.count).toBe(0)
  })

  it('keeps every cell, however many', async () => {
    const many = Array.from({ length: 250_001 }, (_, index) => point(index, 0))
    const source = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'h5ad', h5adUrl: URL_A, source: 'zarr' },
        {
          getSpatialDataset: vi.fn(
            async () =>
              ({
                overview: async () => many,
                geneExpression: vi.fn(),
              }) as never,
          ),
        },
      ),
    )

    const cells = await source.cells()
    expect(cells.positions.length / 2).toBe(many.length)
    expect(cells.cellIds).toHaveLength(many.length)
    expect(cells.bounds.maxX).toBe(many.length - 1)
  })

  it('has no preview for images, Visium HD or a dataset without cells', async () => {
    expect(
      await unavailableReason(
        openPreviewSource(URL_A, loaders({ platform: 'image', imageUrl: URL_A })),
      ),
    ).toBe('No cells to preview')
    expect(
      await unavailableReason(
        openPreviewSource(URL_A, loaders({ platform: 'visium-hd' })),
      ),
    ).toBe('No cells to preview')

    // An image is previewed by its picture instead; Visium HD bins are not,
    // as its tissue image is placed by reading every bin.
    const unavailableOf = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: unknown) => (error as PreviewUnavailableError).unavailable,
      )
    expect(
      await unavailableOf(
        openPreviewSource(URL_A, loaders({ platform: 'image', imageUrl: URL_A })),
      ),
    ).toEqual({ reason: 'no-cells', image: true })
    expect(
      await unavailableOf(openPreviewSource(URL_A, loaders({ platform: 'visium-hd' }))),
    ).toEqual({ reason: 'no-cells' })

    const empty = await openPreviewSource(
      URL_A,
      loaders(
        { platform: 'spatialdata', spatialDataUrl: URL_A },
        {
          getSpatialDataset: vi.fn(
            async () => ({ overview: async () => [], geneExpression: vi.fn() }) as never,
          ),
        },
      ),
    )
    expect(await unavailableReason(empty.cells())).toBe('No cells to preview')
  })

  it('leaves a large .h5ad to be opened when its host ignores Range requests', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          headers: { 'content-length': String(PREVIEW_MAX_WHOLE_FILE_BYTES + 1) },
        }),
    )
    const getSpatialDataset = vi.fn()

    expect(
      await unavailableReason(
        openPreviewSource(
          'https://example.test/ignores-range.h5ad',
          loaders(
            { platform: 'h5ad', h5adUrl: 'https://example.test/ignores-range.h5ad' },
            { fetchImpl: fetchImpl as unknown as typeof fetch, getSpatialDataset },
          ),
        ),
      ),
    ).toBe('64 MiB file, read when opened')
    // The size, then the Range probe that answered 200: nothing was
    // downloaded whole, and the dataset was not opened.
    expect(fetchImpl.mock.calls.map(([, init]) => init)).toEqual([
      { method: 'HEAD' },
      expect.objectContaining({ method: 'GET', headers: { Range: 'bytes=0-0' } }),
    ])
    expect(getSpatialDataset).not.toHaveBeenCalled()
  })

  it('previews a large .h5ad by range, with /X sliced per request', async () => {
    const url = 'https://example.test/big-range.h5ad'
    const fetchImpl = rangeHost({
      'content-length': String(PREVIEW_MAX_WHOLE_FILE_BYTES + 1),
    })
    const dataset = {
      overview: vi.fn(async () => [point(0, 0, 'a'), point(10, 4, 'b')]),
      geneExpression: vi.fn(),
    }
    const getSpatialDataset = vi.fn(async () => dataset as never)
    const detection = { platform: 'h5ad', h5adUrl: url } as const
    const source = await openPreviewSource(
      url,
      loaders(detection, { fetchImpl, getSpatialDataset }),
    )

    expect((await source.cells()).cellIds).toEqual(['a', 'b'])
    expect(getSpatialDataset).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        boundedRead: true,
        detection: expect.objectContaining(detection),
      }),
    )
  })

  it('reads a large .h5ad the main view has open, as the main view does', async () => {
    const fetchImpl = vi.fn()
    const getSpatialDataset = vi.fn(
      async () =>
        ({ overview: async () => [point(0, 0)], geneExpression: vi.fn() }) as never,
    )
    const source = await openPreviewSource(
      'https://example.test/big.h5ad',
      loaders(
        { platform: 'h5ad', h5adUrl: 'https://example.test/big.h5ad' },
        { fetchImpl: fetchImpl as unknown as typeof fetch, getSpatialDataset },
      ),
      undefined,
      { open: true },
    )

    expect([...(await source.cells()).positions]).toEqual([0, 0])
    expect(fetchImpl).not.toHaveBeenCalled()
    // Its own cache entry, whose /X the main view reads whole.
    expect(getSpatialDataset).toHaveBeenCalledWith('https://example.test/big.h5ad', {})
  })

  it('previews a small .h5ad whole, and one whose size the host does not say by range', async () => {
    const getSpatialDataset = vi.fn<CollectionPreviewLoaders['getSpatialDataset']>(
      async () =>
        ({ overview: async () => [point(0, 0)], geneExpression: vi.fn() }) as never,
    )

    for (const headers of [{ 'content-length': '1000' }, {}]) {
      const source = await openPreviewSource(
        'https://example.test/small.h5ad',
        loaders(
          { platform: 'h5ad', h5adUrl: 'https://example.test/small.h5ad' },
          { getSpatialDataset, fetchImpl: rangeHost(headers) },
        ),
      )
      expect((await source.cells()).positions).toHaveLength(2)
    }

    // The small file is read whole, the one of unknown size by range, each
    // without its obs columns.
    const options = getSpatialDataset.mock.calls.map(([, opened]) => opened)
    expect(options).toContainEqual({ skipObsColumns: true })
    expect(options).toContainEqual(
      expect.objectContaining({ boundedRead: true, skipObsColumns: true }),
    )
  })

  it('leaves an .h5ad of unknown size whose host ignores Range requests to be opened', async () => {
    const url = 'https://example.test/unknown-size.h5ad'

    expect(
      await unavailableReason(
        openPreviewSource(
          url,
          loaders(
            { platform: 'h5ad', h5adUrl: url },
            {
              fetchImpl: vi.fn(async () => new Response(null)) as unknown as typeof fetch,
            },
          ),
        ),
      ),
    ).toBe('Large file whose host does not answer range requests, read when opened')
  })

  it('draws the cells and classes of a large .h5ad whose genes are too costly to read', async () => {
    const url = 'https://example.test/big-csr.h5ad'
    const estimate = vi.fn(async () => ({
      kind: 'read' as const,
      bytes: 40 * 1024 * 1024,
    }))
    const dataset = {
      overview: vi.fn(async () => [point(0, 0, 'a'), point(10, 4, 'b')]),
      estimateGeneValuesRead: estimate,
      annotations: vi.fn(async () => [
        { id: 'analysis:type:a', label: 'A', cellIds: ['a'] },
      ]),
      geneExpression: vi.fn(),
    }
    const source = await openPreviewSource(
      url,
      loaders(
        { platform: 'h5ad', h5adUrl: url },
        {
          fetchImpl: rangeHost({
            'content-length': String(PREVIEW_MAX_WHOLE_FILE_BYTES + 1),
          }),
          getSpatialDataset: vi.fn(async () => dataset as never),
        },
      ),
    )
    const cells = await source.cells()

    expect((await source.classes(cells, 'analysis:type')).classes).toHaveLength(1)
    await expect(source.scores(cells, ['Aqp4'], 'sum')).rejects.toThrow(
      'Genes: 40 MiB to read, read when opened',
    )
    await expect(source.scores(cells, ['Aqp4'], 'sum')).rejects.toBeInstanceOf(
      PreviewScoresUnavailableError,
    )
    expect(estimate).toHaveBeenCalledWith(['Aqp4'])
    expect(dataset.geneExpression).not.toHaveBeenCalled()
  })

  describe('an expression matrix other than /X', () => {
    const url = 'https://example.test/matrices.h5ad'

    function openedWith(matrices: readonly string[] | undefined) {
      const dataset = {
        overview: vi.fn(async () => [point(0, 0, 'a'), point(10, 4, 'b')]),
        ...(matrices === undefined
          ? {}
          : { expressionMatrices: vi.fn(async () => matrices) }),
        estimateGeneValuesRead: vi.fn(async () => ({ kind: 'read' as const, bytes: 0 })),
        geneExpression: vi.fn(
          async (
            _bbox: unknown,
            genes: readonly string[],
            options: { readonly matrix?: string },
          ) => ({
            // raw has Sst only.
            genes:
              options.matrix === '/raw/X'
                ? genes.filter((gene) => gene === 'Sst')
                : genes,
            maxCount: 4,
            elements: [
              { id: 'a', position: { x: micrometers(0), y: micrometers(0) }, count: 0 },
              { id: 'b', position: { x: micrometers(10), y: micrometers(4) }, count: 4 },
            ],
          }),
        ),
      }
      const sourceLoaders = loaders(
        { platform: 'h5ad', h5adUrl: url },
        { getSpatialDataset: vi.fn(async () => dataset as never) },
      )

      return { dataset, sourceLoaders }
    }

    it('reads the genes from the matrix the main view reads', async () => {
      const { dataset, sourceLoaders } = openedWith(['/X', '/layers/counts', '/raw/X'])
      const source = await openPreviewSource(url, sourceLoaders)
      const cells = await source.cells()

      const scores = await source.scores(cells, ['Sst'], 'sum', undefined, '/raw/X')

      expect([...scores.scores]).toEqual([0, 4])
      expect(dataset.geneExpression).toHaveBeenLastCalledWith(
        expect.anything(),
        ['Sst'],
        { matrix: '/raw/X' },
      )
    })

    it('reads /X as it always has, with no matrix named', async () => {
      const { dataset, sourceLoaders } = openedWith(['/X', '/raw/X'])
      const source = await openPreviewSource(url, sourceLoaders)
      const cells = await source.cells()

      await source.scores(cells, ['Sst'], 'sum')
      await source.scores(cells, ['Sst'], 'sum', undefined, '/X')

      expect(dataset.geneExpression).toHaveBeenCalledTimes(2)
      for (const call of dataset.geneExpression.mock.calls) {
        expect(call[2]).toEqual({})
      }
    })

    it('says a dataset lacks the matrix, rather than colouring by its /X', async () => {
      const { dataset, sourceLoaders } = openedWith(['/X', '/layers/counts'])
      const source = await openPreviewSource(url, sourceLoaders)
      const cells = await source.cells()

      await expect(
        source.scores(cells, ['Sst'], 'sum', undefined, '/raw/X'),
      ).rejects.toThrow('No /raw/X in this dataset')
      await expect(
        source.scores(cells, ['Sst'], 'sum', undefined, '/raw/X'),
      ).rejects.toBeInstanceOf(PreviewMatrixUnavailableError)
      expect(dataset.geneExpression).not.toHaveBeenCalled()
    })

    it('says so for a dataset with one matrix, as Xenium and a table without a list are', async () => {
      const { dataset, sourceLoaders } = openedWith(undefined)
      const source = await openPreviewSource(url, sourceLoaders)

      await expect(
        source.scores(await source.cells(), ['Sst'], 'sum', undefined, '/layers/counts'),
      ).rejects.toThrow('No /layers/counts in this dataset')
      expect(dataset.geneExpression).not.toHaveBeenCalled()

      const xeniumLoaders = loaders({ platform: 'xenium', baseUrl: URL_A })
      const xenium = await openPreviewSource(URL_A, xeniumLoaders)

      await expect(
        xenium.scores(
          {
            positions: new Float32Array(),
            cellIds: [],
            bounds: { minX: 0, maxX: 1, minY: 0, maxY: 1 },
          },
          ['Sst'],
          'sum',
          undefined,
          '/raw/X',
        ),
      ).rejects.toThrow('No /raw/X in this dataset')
      expect(xeniumLoaders.loadGeneExpression).not.toHaveBeenCalled()
    })

    it('says when the matrix has none of the genes, which raw/var can differ in', async () => {
      const { sourceLoaders } = openedWith(['/X', '/raw/X'])
      const source = await openPreviewSource(url, sourceLoaders)
      const cells = await source.cells()

      await expect(
        source.scores(cells, ['Gad1'], 'sum', undefined, '/raw/X'),
      ).rejects.toThrow('Gad1 is not in /raw/X')
    })
  })

  it('reads the genes of a large .h5ad within the Plots panel budget', async () => {
    const url = 'https://example.test/big-csc.h5ad'
    const dataset = {
      overview: vi.fn(async () => [point(0, 0, 'a')]),
      estimateGeneValuesRead: vi.fn(async () => ({ kind: 'read' as const, bytes: 1024 })),
      geneExpression: vi.fn(async () => ({
        genes: ['Aqp4'],
        maxCount: 2,
        elements: [
          { id: 'a', position: { x: micrometers(0), y: micrometers(0) }, count: 2 },
        ],
      })),
    }
    const source = await openPreviewSource(
      url,
      loaders(
        { platform: 'h5ad', h5adUrl: url },
        {
          fetchImpl: rangeHost({
            'content-length': String(PREVIEW_MAX_WHOLE_FILE_BYTES + 1),
          }),
          getSpatialDataset: vi.fn(async () => dataset as never),
        },
      ),
    )

    expect([
      ...(await source.scores(await source.cells(), ['Aqp4'], 'sum')).scores,
    ]).toEqual([2])
  })

  it.each([
    [
      'a MERSCOPE CSV',
      {
        platform: 'merscope',
        baseUrl: 'https://example.test/merscope',
        files: { cellByGene: 'cell_by_gene.csv', cellMetadata: 'cell_metadata.csv' },
      },
      'https://example.test/merscope/cell_by_gene.csv',
    ],
    [
      'a Visium matrix',
      {
        platform: 'visium',
        baseUrl: 'https://example.test/visium',
        files: {
          tissuePositions: 'spatial/tissue_positions.csv',
          scalefactors: 'spatial/scalefactors_json.json',
          filteredMatrix: 'filtered_feature_bc_matrix.h5',
        },
      },
      'https://example.test/visium/filtered_feature_bc_matrix.h5',
    ],
  ])(
    'leaves %s over the whole-read size to be opened',
    async (_name, detection, file) => {
      const getSpatialDataset = vi.fn()
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
        String(url) === file
          ? new Response(null, {
              headers: { 'content-length': String(PREVIEW_MAX_WHOLE_FILE_BYTES + 5) },
            })
          : new Response(null, { headers: { 'content-length': '10' } }),
      ) as unknown as typeof fetch

      expect(
        await unavailableReason(
          openPreviewSource(
            detection.baseUrl,
            loaders(detection, { fetchImpl, getSpatialDataset }),
          ),
        ),
      ).toBe('64 MiB file, read when opened')
      expect(getSpatialDataset).not.toHaveBeenCalled()
    },
  )

  it('previews a MERSCOPE CSV or Visium matrix within the whole-read size', async () => {
    const getSpatialDataset = vi.fn(
      async () =>
        ({ overview: async () => [point(0, 0)], geneExpression: vi.fn() }) as never,
    )

    for (const detection of [
      {
        platform: 'merscope',
        baseUrl: 'https://example.test/merscope',
        files: { cellByGene: 'cell_by_gene.csv', cellMetadata: 'cell_metadata.csv' },
      },
      {
        platform: 'visium',
        baseUrl: 'https://example.test/visium',
        files: { filteredMatrix: 'matrix.h5' },
      },
    ]) {
      const source = await openPreviewSource(
        detection.baseUrl,
        loaders(detection, {
          getSpatialDataset,
          fetchImpl: rangeHost({ 'content-length': '1000' }),
        }),
      )
      expect((await source.cells()).positions).toHaveLength(2)
    }
  })

  it('stops opening a preview when its signal aborts', async () => {
    const controller = new AbortController()
    const signals: (AbortSignal | undefined)[] = []
    const url = 'https://example.test/aborted.h5ad'
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signals.push(init?.signal ?? undefined)
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    ) as unknown as typeof fetch
    const opening = openPreviewSource(
      url,
      loaders({ platform: 'h5ad', h5adUrl: url }, { fetchImpl }),
      controller.signal,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()

    await expect(opening).rejects.toMatchObject({ name: 'AbortError' })
    // The size check was sent with the signal.
    expect(signals).toEqual([controller.signal])
  })
})

// A cell in a hidden class and a shown one took its first class, hidden or
// not (EXP-243).
describe('shownClassOf', () => {
  const classes: PreviewClasses = {
    classes: [
      { id: 'celltype:T', label: 'T', cellCount: 1 },
      { id: 'cluster:5', label: '5', cellCount: 2 },
    ],
    classOf: Int32Array.from([0, 1, -1]),
    members: [Uint32Array.of(0), Uint32Array.of(0, 1)],
  }

  it('gives each cell the first class listing it that is shown', () => {
    expect(shownClassOf(classes, new Set())).toBe(classes.classOf)
    expect([...shownClassOf(classes, new Set(['celltype:T']))]).toEqual([1, 1, -1])
    expect([...shownClassOf(classes, new Set(['cluster:5']))]).toEqual([0, -1, -1])
    expect(shownClassOf(classes, new Set(['celltype:T']))).toBe(
      shownClassOf(classes, new Set(['celltype:T'])),
    )
  })
})
