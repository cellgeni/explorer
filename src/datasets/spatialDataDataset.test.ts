import { describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import {
  placedImageExtent,
  tilesForDataBbox,
  type ImagePyramidLoader,
} from '../data/imagePyramid'
import { SpatialDataDataset, type SpatialDataImageRequest } from './spatialDataDataset'
import type { SpatialElement } from './spatialDataset'
import { labelIdAt } from './spatialDataLabelIds'
import {
  shapesFromRows,
  SpatialDataShapesBuilder,
  type SpatialDataShapesReader,
} from './spatialDataShapes'
import { withCellMetadata } from '../test/cellMetadataFixtures'
import { byteRangeFetcher, zipArchive, type ZipFixtureFile } from '../test/zipFixtures'
import {
  readSpatialDataPoints,
  readSpatialDataPointsRowGroups,
  surveySpatialDataPoints,
  type SpatialDataPointsReader,
  type SpatialDataPointsRowGroupReader,
  type SpatialDataPointsSurveyor,
} from './spatialDataPoints'
import {
  SPATIALDATA_POINTS_FIXTURE_PARTS,
  spatialDataPointsFixtureBytes,
  withSpatialDataPointsFixtureFiles,
} from '../test/spatialDataPointsFixtures'
import { clearMissingZarrChunks, missingZarrChunks } from '../zarr/zarrMissingChunks'

const STORE_URL = 'https://example.test/sample.sdata.zarr'
const XY = { name: 'xy', axes: [{ name: 'x' }, { name: 'y' }] }
const CYX = { name: 'cyx', axes: [{ name: 'c' }, { name: 'y' }, { name: 'x' }] }

describe('SpatialDataDataset', () => {
  it('joins table rows to shapes on instance IDs above 2^53 exactly', async () => {
    // As spatialdata-io keeps MERSCOPE EntityIDs. As numbers, all three round
    // to 2305843009213693952.
    const ids = [
      2_305_843_009_213_693_964n,
      2_305_843_009_213_693_965n,
      2_305_843_009_213_693_966n,
    ]
    const open = (cellIds?: readonly bigint[]) =>
      new SpatialDataDataset({
        url: STORE_URL,
        fetcher: inMemoryZarrFetcher(
          storeFixture(cellIds === undefined ? {} : { cellIds }),
        ),
        readShapes: shapesReaderFixture({
          cells: polygonRows().map((row, index) =>
            cellIds === undefined ? row : { ...row, id: cellIds[index] },
          ),
        }),
        openImage: imageOpenerFixture(),
      })
    const placed = async (dataset: SpatialDataDataset) =>
      (await dataset.overview()).map((cell) => [cell.cellId, cell.position])

    // The same places as the small IDs give.
    await expect(placed(open(ids))).resolves.toEqual(await placed(open()))
    await expect(placed(open(ids))).resolves.toHaveLength(2)
  })

  it('stops reading its table once every load waiting on it is cancelled', async () => {
    const shapesSignals: (AbortSignal | undefined)[] = []
    let releaseShapes = () => undefined as void
    const shapesHeld = new Promise<void>((resolve) => {
      releaseShapes = resolve
    })
    const readShapes = shapesReaderFixture({ cells: polygonRows() })
    const fetcher = inMemoryZarrFetcher(storeFixture())
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher,
      readShapes: async (options) => {
        shapesSignals.push(options.signal)
        await shapesHeld
        return readShapes(options)
      },
      openImage: imageOpenerFixture(),
    })
    const controller = new AbortController()
    const { signal } = controller
    // What a load reads at once: the image's units wait on the table too.
    const reads = [
      dataset.summary({ signal }),
      dataset.image({ signal }),
      dataset.overview({ signal }),
      dataset.genePanel({ signal }),
    ]

    await vi.waitFor(() => {
      expect(shapesSignals).toHaveLength(1)
    })
    controller.abort()

    for (const read of reads) {
      await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    }

    // The shapes that place the table's rows were read with the table's own
    // signal, which aborted once every caller had.
    expect(shapesSignals[0]?.aborted).toBe(true)
    // A request still made goes with the aborted signal, so a browser never
    // sends it.
    const requests = vi.mocked(fetcher).mock.calls.length
    releaseShapes()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const later = vi.mocked(fetcher).mock.calls.slice(requests)
    expect(
      later.every(([input, init]) => {
        const requestSignal = input instanceof Request ? input.signal : undefined
        return (init?.signal ?? requestSignal)?.aborted === true
      }),
    ).toBe(true)
  })

  it("says why gene reads are slow from its table's /X", async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    // Cells 10 and 11, which have shapes, store a value each, at 4 bytes and
    // 4 for its index; cell 99 is not placed, so not read.
    await expect(dataset.geneReadNote({ minBytes: 0 })).resolves.toMatchObject({
      message: expect.stringContaining(
        '/X is stored by cell (CSR), so each gene over all 2 cells reads 16 B of values',
      ),
    })
    await expect(dataset.geneReadNote()).resolves.toBeNull()
  })

  it("reads the table's layers and raw/X by path, as the AnnData table does", async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ matrices: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.expressionMatrices()).resolves.toEqual([
      '/X',
      '/layers/counts',
      '/raw/X',
    ])
    // raw/var has Sst, which var has not.
    await expect(dataset.expressionGenes('/raw/X')).resolves.toMatchObject({
      genes: ['Actb', 'Gad1', 'Sst'],
    })
    await expect(dataset.expressionGenes('/layers/counts')).resolves.toMatchObject({
      genes: ['Actb', 'Gad1'],
    })
    await expect(
      dataset.matrix(['cell-b'], { matrix: '/layers/counts' }),
    ).resolves.toMatchObject({
      cells: new Map([['cell-b', { geneNames: ['Gad1'], counts: [20] }]]),
    })
    await expect(dataset.matrix(['cell-b'], { matrix: '/raw/X' })).resolves.toMatchObject(
      {
        cells: new Map([['cell-b', { geneNames: ['Sst'], counts: [2] }]]),
      },
    )
    await expect(
      dataset.geneValues(['Sst', 'Pvalb'], { matrix: '/raw/X' }),
    ).resolves.toEqual([
      { gene: 'Sst', rows: Uint32Array.of(1, 2), values: Float32Array.of(2, 4) },
      { gene: 'Pvalb', error: 'Pvalb is not in /raw/X.' },
    ])
    await expect(
      dataset.geneValues(['Sst'], { matrix: '/layers/counts' }),
    ).resolves.toEqual([{ gene: 'Sst', error: 'Sst is not in /layers/counts.' }])
  })

  it('places table rows on annotated shapes and exposes AnnData readers', async () => {
    const progress: string[] = []
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expect(dataset.summary()).resolves.toEqual({
      coordinateSystem: 'global',
      coordinateSystems: ['global'],
      image: 'he',
      images: ['he'],
      imageLayers: [],
      table: 'table',
      tables: ['table'],
      regions: ['cells'],
      cellLabels: [],
      cellShapesOptions: [],
      boundaries: 'cells',
      skippedElements: [],
      units: {
        micrometersPerUnit: 1,
        source: 'unknown',
        detail: 'coordinate system axes have no physical unit',
      },
    })

    const overview = await dataset.overview()
    // cell-c annotates an instance missing from the shapes element.
    expect(overview.map((cell) => cell.cellId)).toEqual(['cell-a', 'cell-b'])
    expect(overview[0]?.position).toEqual({ x: 1, y: 1 })
    expect(withCellMetadata(overview)[1]?.metadata).toEqual({
      region: 'cells',
      cell_id: 11,
    })
    await expect(dataset.genePanel()).resolves.toEqual(['Actb', 'Gad1'])
    await expect(dataset.geneAliases()).resolves.toEqual(new Map())

    const matrix = await dataset.matrix(['cell-b', 'cell-c'])
    expect(matrix.cells.get('cell-b')).toEqual({ geneNames: ['Gad1'], counts: [2] })
    expect(matrix.cells.get('cell-c')).toEqual({
      geneNames: ['Actb', 'Gad1'],
      counts: [3, 4],
    })

    // The table's expression batch passes through.
    await expect(
      dataset.geneExpression(
        {
          minX: micrometers(0),
          maxX: micrometers(10),
          minY: micrometers(0),
          maxY: micrometers(10),
        },
        ['Actb'],
      ),
    ).resolves.toMatchObject({ population: 'all' })

    const elements = await dataset.elements({
      minX: micrometers(3),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    })
    expect(elements.elements.map((element) => element.id)).toEqual(['cell-b'])
    expect(progress).toContain('SpatialData placed 2 of 3 table rows in global')
  })

  it('opens the image with its coordinate-system placement', async () => {
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage,
    })

    const meta = await dataset.meta()

    expect(openImage).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${STORE_URL}/images/he`,
        transform: { scaleX: 0.5, scaleY: 0.5, translateX: 20, translateY: 10 },
      }),
    )
    expect(meta).toMatchObject({
      platform: 'spatialdata',
      capabilities: { cellBoundaries: true },
      extent: { minX: 1, minY: 1, maxX: 70, maxY: 60 },
    })

    const image = await dataset.image()
    expect(image?.kind).toBe('pyramid')
    if (image?.kind === 'pyramid') {
      await image.openChannelLoader?.(`${STORE_URL}/images/he#c=1`)
    }
    expect(openImage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: `${STORE_URL}/images/he#c=1`,
        transform: { scaleX: 0.5, scaleY: 0.5, translateX: 20, translateY: 10 },
      }),
    )
  })

  it('opens the image at one micrometre per unit before the shapes that estimate the units', async () => {
    const openImage = imageOpenerFixture()
    const readCells = shapesReaderFixture({ cells: polygonRows() })
    let releaseShapes = () => {}
    const shapesHeld = new Promise<void>((resolve) => {
      releaseShapes = resolve
    })
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: async (request) => {
        await shapesHeld
        return readCells(request)
      },
      openImage,
    })
    let placedImage: unknown = null
    const placed = dataset.image().then((image) => {
      placedImage = image
      return image
    })

    const provisional = await dataset.provisionalImage()

    expect(provisional?.kind).toBe('pyramid')
    // The affine to the coordinate system, unscaled.
    expect(openImage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: `${STORE_URL}/images/he`,
        transform: { scaleX: 0.5, scaleY: 0.5, translateX: 20, translateY: 10 },
      }),
    )
    expect(placedImage).toBeNull()

    releaseShapes()
    await expect(placed).resolves.toMatchObject({ kind: 'pyramid' })
    // The units are known now, and image() answers as soon.
    await expect(dataset.provisionalImage()).resolves.toBeNull()
  })

  it('has no provisional image when the units are known without the shapes', async () => {
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage,
      micrometersPerUnit: 0.25,
    })

    await expect(dataset.provisionalImage()).resolves.toBeNull()
    expect(openImage).not.toHaveBeenCalled()
  })

  it('opens an image with swapped and flipped axes through a frame placement', async () => {
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ flippedImage: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage,
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      image: 'he',
      images: ['he'],
      skippedElements: [],
    })
    const meta = await dataset.meta()

    expect(openImage).toHaveBeenCalledWith(
      expect.objectContaining({
        transform: {
          scaleX: 0.5,
          scaleY: 0.5,
          translateX: 0,
          translateY: 0,
          placement: { a: 0, b: 1, c: 10, d: -1, e: 0, f: 60 },
        },
      }),
    )
    // The 50 × 50 µm frame lands at x 10-60, y 10-60.
    expect(meta.extent).toEqual({ minX: 1, minY: 1, maxX: 60, maxY: 60 })
  })

  it('opens a rotated image through a frame placement and says how far it is turned', async () => {
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ rotatedImage: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage,
    })

    const summary = await dataset.summary()

    // The image is shown, not skipped, and the summary says it is turned.
    expect(summary).toMatchObject({ image: 'he', images: ['he'], skippedElements: [] })
    expect(summary.imageTurn?.rotationDegrees).toBeCloseTo(36.87, 2)
    expect(summary.imageTurn?.shearDegrees).toBeCloseTo(0)
    expect(summary.imageTurn?.mirrored).toBe(false)

    const meta = await dataset.meta()
    const { transform } = openImage.mock.calls[0]?.[0] ?? {}

    // The loader keeps the 0.5 µm pixels; the placement holds the turn and the
    // corner.
    expect(transform).toMatchObject({
      scaleX: expect.closeTo(0.5, 9),
      scaleY: expect.closeTo(0.5, 9),
      translateX: 0,
      translateY: 0,
      placement: {
        a: expect.closeTo(0.8, 9),
        b: expect.closeTo(-0.6, 9),
        c: 20,
        d: expect.closeTo(0.6, 9),
        e: expect.closeTo(0.8, 9),
        f: 10,
      },
    })
    // The loader's 50 × 50 µm frame, turned about (20, 10): corners (20, 10),
    // (60, 40), (-10, 50) and (30, 80), around the table's points.
    expect(meta.extent).toMatchObject({
      minX: expect.closeTo(-10, 9),
      maxX: expect.closeTo(60, 9),
      minY: 1,
      maxY: expect.closeTo(80, 9),
    })

    // Another channel opens with the same placement.
    const image = await dataset.image()
    if (image?.kind === 'pyramid') {
      await image.openChannelLoader?.(`${STORE_URL}/images/he#c=1`)
    }
    expect(openImage.mock.lastCall?.[0].transform.placement).toEqual(transform?.placement)
  })

  it('places the image a real loader opens at the rotated affine, in micrometres', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(
        storeFixture({ rotatedImage: true, imageArray: true }),
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
    })
    const image = await dataset.image()

    expect(image?.kind).toBe('pyramid')
    if (image?.kind !== 'pyramid') return
    const { loader } = image

    // 60 × 40 pixels of 0.5 µm: a 30 × 20 µm frame from the origin.
    expect(loader.tileBounds(0, 0, 0)).toMatchObject({
      minX: 0,
      minY: 0,
      maxX: expect.closeTo(30, 9),
      maxY: expect.closeTo(20, 9),
    })
    // Its corners, (0, 0), (30, 0), (0, 20) and (30, 20) in the frame, are at
    // (20, 10), (44, 28), (8, 26) and (32, 44).
    expect(placedImageExtent(loader)).toEqual({
      minX: expect.closeTo(8, 9),
      maxX: expect.closeTo(44, 9),
      minY: expect.closeTo(10, 9),
      maxY: expect.closeTo(44, 9),
    })
    // A view over the corner at (8, 26) meets the tile; one in the empty
    // corner of the placed frame's bbox, (8, 10), does not.
    const around = (x: number, y: number): BBox => ({
      minX: micrometers(x - 1),
      maxX: micrometers(x + 1),
      minY: micrometers(y - 1),
      maxY: micrometers(y + 1),
    })
    expect(tilesForDataBbox(loader, 0, around(9, 26))).toHaveLength(1)
    expect(tilesForDataBbox(loader, 0, around(10, 11))).toEqual([])
  })

  it('loads boundaries when the image cannot be opened', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: vi.fn(async () => {
        throw new Error('OME-Zarr image has invalid width.')
      }),
    })

    await expect(dataset.meta()).resolves.toMatchObject({
      capabilities: { cellBoundaries: true },
      extent: { minX: 1, minY: 1, maxX: 5, maxY: 1 },
    })
    const elements = await dataset.elements({
      minX: micrometers(0),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    })
    expect(elements.elements.map((element) => element.id)).toEqual(['cell-a', 'cell-b'])
    await expect(dataset.image()).rejects.toThrow('OME-Zarr image has invalid width.')
  })

  it('matches rows to shapes stored in another order and outlines region circles', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({
        cells: [
          { geometry: { type: 'Point', coordinates: [2.5, 0.5] }, radius: 1, id: 11n },
          { geometry: { type: 'Point', coordinates: [0.5, 0.5] }, radius: 1, id: 10n },
        ],
      }),
      openImage: imageOpenerFixture(),
    })
    const bbox = {
      minX: micrometers(0),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    }

    const overview = await dataset.overview()
    expect(overview.map((cell) => [cell.cellId, cell.position])).toEqual([
      ['cell-a', { x: 1, y: 1 }],
      ['cell-b', { x: 5, y: 1 }],
    ])

    const { elements } = await dataset.elements(bbox)
    const outline =
      elements[0]?.geometry.kind === 'polygon' ? elements[0].geometry.rings[0] : undefined
    expect(elements.map((element) => element.id)).toEqual(['cell-a', 'cell-b'])
    // A 32-segment polygon around the circle at (1, 1) with radius 2.
    expect(outline).toHaveLength(32)
    expect(outline?.[0]).toEqual({ x: 3, y: 1 })
    // Cells still in view keep their element objects.
    expect((await dataset.elements(bbox)).elements[0]).toBe(elements[0])
  })

  it('draws every ring and part of a region polygon, and places its row by them', async () => {
    const ring = (x: number, y: number, size: number) => [
      [x, y],
      [x + size, y],
      [x + size, y + size],
      [x, y + size],
      [x, y],
    ]
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({
        cells: [
          {
            geometry: { type: 'Polygon', coordinates: [ring(0, 0, 4), ring(1, 1, 1)] },
            id: 10n,
          },
          {
            geometry: {
              type: 'MultiPolygon',
              coordinates: [[ring(10, 0, 1)], [ring(20, 0, 6)]],
            },
            id: 11n,
          },
        ],
      }),
      openImage: imageOpenerFixture(),
    })
    const at = (minX: number, maxX: number) => ({
      minX: micrometers(minX),
      maxX: micrometers(maxX),
      minY: micrometers(-100),
      maxY: micrometers(100),
    })

    // The rows sit on the centroids of the shapes, a hole taking away its
    // area and a second part adding its own; the shapes' units are 2 µm.
    const overview = await dataset.overview()
    const [cellA, cellB] = overview.map((cell) => cell.position)
    expect(cellA?.x).toBeCloseTo(((16 * 2 - 1.5) / 15) * 2, 6)
    expect(cellB?.x).toBeCloseTo(((36 * 23 + 10.5) / 37) * 2, 6)

    const { elements } = await dataset.elements(at(0, 100))
    const [holed, multi] = elements.map((element) => element.geometry)
    const corners = (points: readonly { x: number; y: number }[] | undefined) =>
      points?.map(({ x, y }) => [x, y])

    // A hole is a ring of the same part, in µm.
    expect(holed).toMatchObject({ kind: 'polygon' })
    expect(holed?.kind === 'polygon' ? holed.parts?.length : undefined).toBe(1)
    expect(
      holed?.kind === 'polygon' ? corners(holed.parts?.[0]?.[1]) : undefined,
    ).toEqual([
      [2, 2],
      [4, 2],
      [4, 4],
      [2, 4],
      [2, 2],
    ])
    expect(holed?.kind === 'polygon' ? holed.rings : undefined).toHaveLength(2)
    // The larger part first; the smaller one is a part of its own.
    expect(multi?.kind === 'polygon' ? multi.parts?.length : undefined).toBe(2)
    expect(multi?.kind === 'polygon' ? corners(multi.rings[0]) : undefined).toEqual([
      [40, 0],
      [52, 0],
      [52, 12],
      [40, 12],
      [40, 0],
    ])
    expect(
      multi?.kind === 'polygon' ? corners(multi.parts?.[1]?.[0]) : undefined,
    ).toEqual([
      [20, 0],
      [22, 0],
      [22, 2],
      [20, 2],
      [20, 0],
    ])

    // A view of only the smaller part still finds the cell.
    expect((await dataset.elements(at(19, 23))).elements.map((e) => e.id)).toEqual([
      'cell-b',
    ])
  })

  it('gives a polygon of one ring no parts', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })
    const { elements } = await dataset.elements({
      minX: micrometers(0),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    })

    expect(elements).toHaveLength(2)
    for (const element of elements) {
      expect(element.geometry).not.toHaveProperty('parts')
      expect(
        element.geometry.kind === 'polygon' ? element.geometry.rings : [],
      ).toHaveLength(1)
    }
  })

  it('draws a polygon companion element instead of region circles', async () => {
    const readShapes = shapesReaderFixture({
      cells: [
        { geometry: { type: 'Point', coordinates: [0.5, 0.5] }, radius: 1, id: 10n },
        { geometry: { type: 'Point', coordinates: [2.5, 0.5] }, radius: 1, id: 11n },
      ],
      cell_boundaries: polygonRows(),
    })
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ companionBoundaries: true })),
      readShapes,
      openImage: imageOpenerFixture(),
    })

    const elements = await dataset.elements({
      minX: micrometers(0),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    })

    expect(elements.elements.map((element) => element.id)).toEqual(['cell-a', 'cell-b'])
    expect(elements.elements[0]?.geometry).toMatchObject({
      kind: 'polygon',
      rings: [
        [
          { x: 0, y: 0 },
          { x: 2, y: 0 },
          { x: 2, y: 2 },
          { x: 0, y: 2 },
        ],
      ],
    })
    await expect(dataset.summary()).resolves.toMatchObject({
      boundaries: 'cell_boundaries',
    })
  })
})

describe('SpatialDataDataset nucleus boundaries', () => {
  const everywhere = {
    minX: micrometers(0),
    maxX: micrometers(100),
    minY: micrometers(0),
    maxY: micrometers(100),
  }
  const nucleus = (x: number, id: unknown) => ({
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, 0],
          [x + 0.5, 0],
          [x + 0.5, 0.5],
        ],
      ],
    },
    id,
  })

  it('matches nuclei to table rows through the region shapes', async () => {
    const progress: string[] = []
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ nucleusBoundaries: true })),
      readShapes: shapesReaderFixture({
        cells: polygonRows(),
        // Cell 10 has two nuclei; 77 matches no shape.
        nucleus_boundaries: [
          nucleus(0, 10n),
          nucleus(0.25, 10n),
          nucleus(2, 11n),
          nucleus(4, 77n),
        ],
      }),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      boundaries: 'cells',
      nuclei: 'nucleus_boundaries',
      skippedElements: [],
    })
    await expect(dataset.meta()).resolves.toMatchObject({
      segmentations: [
        {
          id: 'cell',
          kind: 'cell',
          sourceKind: 'parquet',
          path: 'shapes/cells/shapes.parquet',
        },
        {
          id: 'nucleus',
          kind: 'nucleus',
          sourceKind: 'parquet',
          path: 'shapes/nucleus_boundaries/shapes.parquet',
        },
      ],
    })

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)
    expect(nuclei.map((element) => element.id)).toEqual([
      'cell-a',
      'cell-a#nucleus-2',
      'cell-b',
    ])
    // Each nucleus names its cell, for hover and the Cell card.
    expect(nuclei.map((element) => element.metadata?.segmentation?.cellId)).toEqual([
      'cell-a',
      'cell-a',
      'cell-b',
    ])
    expect(nuclei[0]).toMatchObject({
      metadata: { segmentation: { kind: 'nucleus' } },
      // The element transform scales shapes by 2.
      geometry: {
        rings: [
          [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
          ],
        ],
      },
    })
    expect(progress).toContain(
      'SpatialData shapes nucleus_boundaries: 3 of 4 nuclei match table rows',
    )

    const inView = await dataset.segmentationElements('nucleus', {
      minX: micrometers(3),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    })
    expect(inView.map((element) => element.id)).toEqual(['cell-b'])
    // Nuclei still in view keep their element objects.
    expect(inView[0]).toBe(nuclei[2])
    await expect(dataset.segmentationElements('cell', everywhere)).resolves.toHaveLength(
      2,
    )
  })

  it('draws every nucleus when none matches a table row', async () => {
    const progress: string[] = []
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ nucleusBoundaries: true })),
      readShapes: shapesReaderFixture({
        cells: polygonRows(),
        nucleus_boundaries: [nucleus(0, 'n-1'), nucleus(2, 'n-2')],
      }),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)

    expect(nuclei.map((element) => element.id)).toEqual([
      'nucleus_boundaries#n-1',
      'nucleus_boundaries#n-2',
    ])
    expect(nuclei[0]?.metadata).toEqual({ segmentation: { kind: 'nucleus' } })
    expect(progress).toContain(
      'SpatialData shapes nucleus_boundaries: no nucleus matches a row of table table; drawing every nucleus',
    )
  })

  it('matches nuclei by table cell id when the table annotates labels', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture({ nucleusBoundaries: true })),
      readShapes: shapesReaderFixture({
        nucleus_boundaries: [nucleus(1, 'cell-b'), nucleus(3, 'cell-z')],
      }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.meta()).resolves.toMatchObject({
      segmentations: [
        { kind: 'cell', sourceKind: 'zarr', path: 'labels/seg' },
        { kind: 'nucleus', sourceKind: 'parquet' },
      ],
    })
    const nuclei = await dataset.segmentationElements('nucleus', everywhere)
    expect(nuclei.map((element) => element.id)).toEqual(['cell-b'])
  })

  it('has no nucleus layer without a nucleus shapes element', async () => {
    const readShapes = shapesReaderFixture({ cells: polygonRows() })
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes,
      openImage: imageOpenerFixture(),
    })

    expect((await dataset.summary()).nuclei).toBeUndefined()
    expect((await dataset.meta()).segmentations?.map((entry) => entry.kind)).toEqual([
      'cell',
    ])
    await expect(dataset.segmentationElements('nucleus', everywhere)).resolves.toEqual([])
  })
})

describe('SpatialDataDataset with a table and no spatial element', () => {
  it('places the rows from obsm', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(tableOnlyStoreFixture()),
    })

    const overview = await dataset.overview()
    expect(overview.map((cell) => [cell.cellId, cell.position])).toEqual([
      ['cell-a', { x: 1, y: 2 }],
      ['cell-b', { x: 3, y: 4 }],
      ['cell-c', { x: 5, y: 6 }],
    ])
    await expect(dataset.summary()).resolves.toMatchObject({
      coordinateSystem: 'global',
      coordinateSystems: [],
      table: 'table',
    })
  })
})

describe('SpatialDataDataset units and labels', () => {
  it('scales placements, boundaries, and the image by the µm-per-unit override', async () => {
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage,
      micrometersPerUnit: 0.25,
    })

    const overview = await dataset.overview()
    expect(overview[0]?.position).toEqual({ x: 0.25, y: 0.25 })
    await expect(dataset.units()).resolves.toMatchObject({
      micrometersPerUnit: 0.25,
      source: 'override',
    })

    await dataset.meta()
    expect(openImage).toHaveBeenCalledWith(
      expect.objectContaining({
        transform: { scaleX: 0.125, scaleY: 0.125, translateX: 5, translateY: 2.5 },
      }),
    )

    const elements = await dataset.elements({
      minX: micrometers(0),
      maxX: micrometers(1),
      minY: micrometers(0),
      maxY: micrometers(1),
    })
    const ring = elements.elements[0]?.geometry
    expect(ring?.kind === 'polygon' ? ring.rings[0]?.[2] : undefined).toEqual({
      x: 0.5,
      y: 0.5,
    })
  })

  it('opens the image on a Xenium table pixel size without reading shapes', async () => {
    const readShapes = shapesReaderFixture({ cells: polygonRows() })
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(withXeniumPixelSize(storeFixture(), 0.25)),
      readShapes,
      openImage,
    })

    await dataset.image()
    expect(readShapes).not.toHaveBeenCalled()
    expect(openImage).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${STORE_URL}/images/he`,
        transform: { scaleX: 0.125, scaleY: 0.125, translateX: 5, translateY: 2.5 },
      }),
    )
    await expect(dataset.units()).resolves.toEqual({
      micrometersPerUnit: 0.25,
      source: 'declared',
      detail: 'Xenium pixel_size 0.25 µm in table table',
    })
    const overview = await dataset.overview()
    expect(overview[0]?.position).toEqual({ x: 0.25, y: 0.25 })
  })

  it('reads a Xenium pixel size only beside a Xenium morphology image', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(withXeniumPixelSize(storeFixture(), 0.25, 'if')),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.units()).resolves.toMatchObject({ source: 'unknown' })
  })

  it('selects a requested image from the coordinate system', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ secondImage: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
      image: 'if',
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      image: 'if',
      images: ['he', 'if'],
    })
    await expect(dataset.imageUrl()).resolves.toBe(`${STORE_URL}/images/if`)
  })

  it("opens the coordinate system's other images as layers, each by its own transformation", async () => {
    const openImage = imageOpenerFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ secondImage: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage,
      micrometersPerUnit: 0.5,
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      image: 'he',
      imageLayers: [{ name: 'if', url: `${STORE_URL}/images/if` }],
    })

    // As the custom layer form or a link writes it, with a trailing slash.
    const layer = await dataset.imageLayer(`${STORE_URL}/images/if/`)
    const ifTransform = { scaleX: 0.5, scaleY: 0.5, translateX: 0, translateY: 0 }

    expect(layer?.kind).toBe('pyramid')
    expect(openImage).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: `${STORE_URL}/images/if`, transform: ifTransform }),
    )
    if (layer?.kind === 'pyramid') {
      await layer.openChannelLoader?.(`${STORE_URL}/images/if#c=1`)
    }
    expect(openImage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: `${STORE_URL}/images/if#c=1`,
        transform: ifTransform,
      }),
    )
    // Any other address is not the store's to place.
    await expect(dataset.imageLayer(`${STORE_URL}/images/dapi`)).resolves.toBeNull()
    await expect(
      dataset.imageLayer('https://example.test/he.ome.tif'),
    ).resolves.toBeNull()
  })

  it('places label-annotated rows and traces their outlines', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture()),
      openImage: imageOpenerFixture(),
    })

    const overview = await dataset.overview()
    expect(overview.map((cell) => [cell.cellId, cell.position])).toEqual([
      ['cell-a', { x: 4, y: 2 }],
      ['cell-b', { x: 11, y: 3 }],
    ])
    await expect(dataset.summary()).resolves.toMatchObject({
      regions: ['seg'],
      boundaries: 'seg',
    })
    await expect(dataset.meta()).resolves.toMatchObject({
      capabilities: { cellBoundaries: true },
    })

    const elements = await dataset.elements({
      minX: micrometers(0),
      maxX: micrometers(12),
      minY: micrometers(0),
      maxY: micrometers(8),
    })
    const bounds = new Map(
      elements.elements.map((element) => {
        const ring =
          element.geometry.kind === 'polygon' ? (element.geometry.rings[0] ?? []) : []
        return [
          element.id,
          [
            Math.min(...ring.map((point) => point.x)),
            Math.max(...ring.map((point) => point.x)),
            Math.min(...ring.map((point) => point.y)),
            Math.max(...ring.map((point) => point.y)),
          ],
        ]
      }),
    )

    // Label 1 spans both chunks and is drawn as one outline.
    expect(bounds.get('cell-a')).toEqual([0, 8, 0, 4])
    expect(bounds.get('cell-b')).toEqual([10, 12, 2, 6])
  })
})

describe('SpatialDataDataset labels tables without obsm', () => {
  const everywhere = {
    minX: micrometers(0),
    maxX: micrometers(100),
    minY: micrometers(0),
    maxY: micrometers(100),
  }
  const square = (x: number, y: number, id: string) => ({
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, y],
          [x + 2, y],
          [x + 2, y + 2],
          [x, y + 2],
          [x, y],
        ],
      ],
    },
    id,
  })

  it('places rows at the centroids of their labels, and outlines them', async () => {
    const progress: string[] = []
    const fetcher = inMemoryZarrFetcher(withoutObsm(labelsStoreFixture()))
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher,
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    // Label 1 covers x 0-4, y 0-2 and label 2 x 5-6, y 1-3 in label pixels,
    // scaled by 2 into global.
    const overview = await dataset.overview()
    expect(overview.map((cell) => [cell.cellId, cell.position])).toEqual([
      ['cell-a', { x: 4, y: 2 }],
      ['cell-b', { x: 11, y: 4 }],
    ])
    expect(progress).toContain(
      'SpatialData labels seg: no obsm coordinates, reading label centroids at level 0 (6 × 4 pixels)',
    )
    expect(
      progress.some((message) =>
        message.startsWith('SpatialData labels seg: 2 label centroids from 2 chunks in '),
      ),
    ).toBe(true)
    expect(progress).toContain('SpatialData placed 2 of 2 table rows in global')
    await expect(dataset.summary()).resolves.toMatchObject({
      regions: ['seg'],
      boundaries: 'seg',
      cellLabels: ['seg'],
      cellShapesOptions: [],
    })
    expect(
      (await dataset.elements(everywhere)).elements.map((element) => element.id).sort(),
    ).toEqual(['cell-a', 'cell-b'])
  })

  it('places and outlines rows by a chosen shapes element, matched on the instance key', async () => {
    const fetcher = inMemoryZarrFetcher(
      withoutObsm(labelsStoreFixture({ shapes: 'cell_polygons' })),
    )
    const readShapes = shapesReaderFixture({
      // The instance key, cell_id, holds aa and bb; shapes are matched by
      // their index, in any order.
      cell_polygons: [square(20, 10, 'bb'), square(0, 0, 'aa'), square(40, 0, 'zz')],
    })
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher,
      readShapes,
      openImage: imageOpenerFixture(),
      cellShapes: 'cell_polygons',
    })

    const overview = await dataset.overview()
    expect(overview.map((cell) => [cell.cellId, cell.position])).toEqual([
      ['cell-a', { x: 1, y: 1 }],
      ['cell-b', { x: 21, y: 11 }],
    ])
    await expect(dataset.summary()).resolves.toMatchObject({
      regions: ['cell_polygons'],
      boundaries: 'cell_polygons',
      cellLabels: ['seg'],
      cellShapesOptions: ['cell_polygons'],
      cellShapes: 'cell_polygons',
      skippedElements: ['labels/seg'],
    })
    await expect(dataset.labelRaster()).resolves.toBeNull()
    expect(
      (await dataset.elements(everywhere)).elements.map((element) => element.id).sort(),
    ).toEqual(['cell-a', 'cell-b'])
    // The labels are not read.
    expect(fetcher).not.toHaveBeenCalledWith(
      expect.stringContaining('/labels/seg/0/'),
      expect.anything(),
    )
  })

  it('offers the shapes beside labels and keeps the labels first', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture({ shapes: 'cell_polygons' })),
      readShapes: shapesReaderFixture({ cell_polygons: [square(0, 0, 'aa')] }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      regions: ['seg'],
      boundaries: 'seg',
      cellLabels: ['seg'],
      cellShapesOptions: ['cell_polygons'],
    })
    expect((await dataset.summary()).cellShapes).toBeUndefined()
  })
})

describe('SpatialDataDataset labels at a plane (plan 28-D9)', () => {
  it("traces the labels at the image's time point", async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture({ timeLapse: true })),
      openImage: imageOpenerFixture(),
    })
    const bbox = {
      minX: micrometers(0),
      maxX: micrometers(12),
      minY: micrometers(0),
      maxY: micrometers(8),
    }
    const cellB = async (t: number) => {
      const batch = await dataset.elements(bbox, { plane: { t } })
      const element = batch.elements.find((candidate) => candidate.id === 'cell-b')
      const ring =
        element?.geometry.kind === 'polygon' ? (element.geometry.rings[0] ?? []) : []
      return {
        plane: batch.plane,
        planeNotice: batch.planeNotice,
        minX: Math.min(...ring.map((point) => point.x)),
      }
    }

    await expect(cellB(0)).resolves.toEqual({
      plane: ':0',
      planeNotice: undefined,
      minX: 10,
    })
    await expect(cellB(1)).resolves.toEqual({
      plane: ':1',
      planeNotice: undefined,
      minX: 8,
    })
    // Past the labels' time points: the last, with a notice.
    await expect(cellB(4)).resolves.toEqual({
      plane: ':4',
      planeNotice: 'The labels have 2 time points; later ones show the last.',
      minX: 8,
    })
  })

  it('names no plane for labels without z or t', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture()),
      openImage: imageOpenerFixture(),
    })
    const batch = await dataset.elements(
      {
        minX: micrometers(0),
        maxX: micrometers(12),
        minY: micrometers(0),
        maxY: micrometers(8),
      },
      { plane: { t: 3 } },
    )

    expect(batch.elements).toHaveLength(2)
    expect(batch.plane).toBeUndefined()
  })
})

describe('SpatialDataDataset labels as a raster', () => {
  const bbox = {
    minX: micrometers(0),
    maxX: micrometers(12),
    minY: micrometers(0),
    maxY: micrometers(8),
  }

  it('lists the labels the table annotates, with their cells, in µm', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture()),
      openImage: imageOpenerFixture(),
    })

    const source = await dataset.labelRaster()
    const region = source?.regions[0]

    expect(source?.regions.map((entry) => entry.name)).toEqual(['seg'])
    if (region === undefined) throw new Error('Expected a region')
    // The table's rows name labels 1 and 2; any other id has no row.
    expect([1, 2, 9].map((label) => region.cellIdOf(label))).toEqual([
      'cell-a',
      'cell-b',
      undefined,
    ])
    // Label pixels are 2 units, and a unit is a µm here.
    expect(region.levelToMicrometres(0)).toEqual({ a: 2, b: 0, c: 0, d: 0, e: 2, f: 0 })
    expect(region.levelForBbox(bbox, 1_000)).toBe(0)
    expect(region.chunksForBbox(0, bbox)).toEqual([
      { col: 0, row: 0 },
      { col: 1, row: 0 },
    ])
    // Only the first chunk's columns are over x 0-4.
    expect(region.chunksForBbox(0, { ...bbox, maxX: micrometers(4) })).toEqual([
      { col: 0, row: 0 },
    ])

    // The raster is 1 1 1 | 1 0 0 over 1 1 1 | 1 0 2, and so on.
    const left = await region.chunk(0, 0, 0)
    const right = await region.chunk(0, 1, 0)

    expect(region.chunkWindow(0, 1, 0)).toEqual({ x0: 3, y0: 0, width: 3, height: 4 })
    expect([labelIdAt(left, 2, 1), labelIdAt(left, 0, 2)]).toEqual([1, 0])
    expect([
      labelIdAt(right, 0, 0),
      labelIdAt(right, 2, 1),
      labelIdAt(right, 2, 2),
    ]).toEqual([1, 2, 2])
    // The chunk is kept, so a new colouring reads nothing again.
    await expect(region.chunk(0, 1, 0)).resolves.toBe(right)
  })

  it('reads the labels at the image time point', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture({ timeLapse: true })),
      openImage: imageOpenerFixture(),
    })
    const region = (await dataset.labelRaster())?.regions[0]
    if (region === undefined) throw new Error('Expected a region')

    const first = await region.chunk(0, 1, 0, { plane: { t: 0 } })
    const second = await region.chunk(0, 1, 0, { plane: { t: 1 } })

    // Label 2 is one pixel further left at the second time point.
    expect(labelIdAt(first, 2, 1)).toBe(2)
    expect(labelIdAt(second, 2, 1)).toBe(0)
    expect(labelIdAt(second, 1, 1)).toBe(2)
    await expect(region.chunk(0, 1, 0, { plane: { t: 1 } })).resolves.toBe(second)
  })

  it('has no raster where cells are outlined from shapes', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.labelRaster()).resolves.toBeNull()
  })

  it('has a region for every labels element the table annotates', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(fieldOfViewLabelsStoreFixture()),
    })

    const source = await dataset.labelRaster()

    expect(source?.regions.map((region) => region.name)).toEqual(['fov1', 'fov2'])
    // The second field of view sits 100 units to the right.
    expect(source?.regions[1]?.levelToMicrometres(0)).toMatchObject({ c: 100, f: 0 })
  })
})

describe('SpatialDataDataset nucleus labels', () => {
  // The cells' labels (see labelsStoreFixture):
  //   1 1 1 | 1 0 0
  //   1 1 1 | 1 0 2
  //   0 0 0 | 0 0 2
  //   0 0 0 | 0 0 0
  // Label pixels are 2 units, so a pixel at column c, row r spans x 2c-2c+2.
  const everywhere = {
    minX: micrometers(0),
    maxX: micrometers(12),
    minY: micrometers(0),
    maxY: micrometers(8),
  }
  const boundsOf = (element: SpatialElement) => {
    const ring = element.geometry.kind === 'polygon' ? element.geometry.rings[0] : []
    return [
      Math.min(...(ring?.map((point) => point.x) ?? [])),
      Math.max(...(ring?.map((point) => point.x) ?? [])),
      Math.min(...(ring?.map((point) => point.y) ?? [])),
      Math.max(...(ring?.map((point) => point.y) ?? [])),
    ]
  }
  // Nuclei numbered as no cell is: 7 and 8 in cell a (8 across the chunk
  // edge), 9 in cell b, and 5 over no cell.
  const SHIFTED = [
    ...[7, 7, 0, 0, 0, 0],
    ...[0, 0, 8, 8, 0, 0],
    ...[0, 0, 0, 0, 0, 9],
    ...[0, 0, 0, 0, 5, 0],
  ]
  const open = (
    nucleusLabels: { readonly pixels: readonly number[]; readonly chunkWidth?: number },
    progress: string[] = [],
  ) =>
    new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture({ nucleusLabels })),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })
  const ids = (elements: readonly SpatialElement[]) =>
    elements.map((element) => element.id).sort()

  it('offers them as the nucleus layer, named by the element and read from its raster', async () => {
    const dataset = open({ pixels: SHIFTED })

    await expect(dataset.summary()).resolves.toMatchObject({
      nuclei: 'nucleus_labels',
      // The cells' labels stay the cells' layer; nothing is skipped.
      regions: ['seg'],
      skippedElements: [],
    })
    await expect(dataset.meta()).resolves.toMatchObject({
      segmentations: [
        { kind: 'cell', sourceKind: 'zarr', path: 'labels/seg' },
        {
          kind: 'nucleus',
          sourceKind: 'zarr',
          path: 'labels/nucleus_labels',
          label: 'Nucleus boundaries (nucleus_labels)',
        },
      ],
    })
  })

  it("links each nucleus to the cell its pixels lie in, whatever the nucleus's number", async () => {
    const progress: string[] = []
    const dataset = open({ pixels: SHIFTED }, progress)

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)

    // 7 and 8 lie in cell a (8 across two chunks, drawn once) and 9 in cell b;
    // 5 lies over no cell, so it is left out. No nucleus is numbered as its
    // cell.
    expect(ids(nuclei)).toEqual([
      'cell-a#nucleus-7',
      'cell-a#nucleus-8',
      'cell-b#nucleus-9',
    ])
    expect(nuclei.find((element) => element.id === 'cell-a#nucleus-8')?.metadata).toEqual(
      { segmentation: { kind: 'nucleus', cellId: 'cell-a' } },
    )
    expect(
      new Map(nuclei.map((element) => [element.id, boundsOf(element)] as const)),
    ).toEqual(
      new Map([
        ['cell-a#nucleus-7', [0, 4, 0, 2]],
        ['cell-a#nucleus-8', [4, 8, 2, 4]],
        ['cell-b#nucleus-9', [10, 12, 4, 6]],
      ]),
    )
    expect(progress).toContain(
      'SpatialData labels nucleus_labels: nuclei are linked to cells by the cell label seg under their pixels',
    )
    expect(progress).toContain(
      'SpatialData labels nucleus_labels: 3 of 4 nuclei in the first view lie in a cell the table lists',
    )

    // Nuclei still in view keep their element objects.
    const again = await dataset.segmentationElements('nucleus', everywhere)
    expect(again.find((element) => element.id === 'cell-b#nucleus-9')).toBe(
      nuclei.find((element) => element.id === 'cell-b#nucleus-9'),
    )
  })

  it('links nuclei numbered as their cells to those cells', async () => {
    const dataset = open({
      pixels: [
        ...[0, 1, 0, 0, 0, 0],
        ...[0, 1, 0, 0, 0, 0],
        ...[0, 0, 0, 0, 0, 2],
        ...[0, 0, 0, 0, 0, 0],
      ],
    })

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)

    expect(ids(nuclei)).toEqual(['cell-a#nucleus-1', 'cell-b#nucleus-2'])
  })

  it('does not link a nucleus by its number alone', async () => {
    // Nucleus 2 lies in cell a and nucleus 1 in cell b: each numbered as the
    // other cell, and linked to the cell it lies in.
    const dataset = open({
      pixels: [
        ...[2, 2, 0, 0, 0, 0],
        ...[0, 0, 0, 0, 0, 1],
        ...[0, 0, 0, 0, 0, 1],
        ...[0, 0, 0, 0, 0, 0],
      ],
    })

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)

    expect(ids(nuclei)).toEqual(['cell-a#nucleus-2', 'cell-b#nucleus-1'])
  })

  it('only draws the nuclei over the view', async () => {
    const dataset = open({ pixels: SHIFTED })

    // Pixels 5 and 6 of the last two rows.
    const nuclei = await dataset.segmentationElements('nucleus', {
      ...everywhere,
      minX: micrometers(10),
      minY: micrometers(4),
    })

    expect(ids(nuclei)).toEqual(['cell-b#nucleus-9'])
  })

  it('draws them without a cell link, and says so, when their pixel grid is not the cells', async () => {
    const progress: string[] = []
    const dataset = open({ pixels: SHIFTED, chunkWidth: 2 }, progress)

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)

    expect(ids(nuclei)).toEqual([
      'nucleus_labels#5',
      'nucleus_labels#7',
      'nucleus_labels#8',
      'nucleus_labels#9',
    ])
    expect(nuclei[0]?.metadata).toEqual({ segmentation: { kind: 'nucleus' } })
    expect(progress).toContain(
      'SpatialData labels nucleus_labels: not linked to table cells (its pixel grid differs from that of the cell labels seg, so they cannot be compared pixel by pixel); drawing every nucleus without a cell link',
    )
  })

  it('draws every nucleus, and says so, when none lies in a cell the table lists', async () => {
    const progress: string[] = []
    // Nuclei 5 and 6 over no cell.
    const dataset = open(
      {
        pixels: [
          ...[0, 0, 0, 0, 0, 0],
          ...[0, 0, 0, 0, 0, 0],
          ...[6, 0, 0, 0, 0, 0],
          ...[0, 0, 0, 0, 5, 0],
        ],
      },
      progress,
    )

    const nuclei = await dataset.segmentationElements('nucleus', everywhere)

    expect(ids(nuclei)).toEqual(['nucleus_labels#5', 'nucleus_labels#6'])
    expect(progress).toContain(
      'SpatialData labels nucleus_labels: no nucleus lies in a cell the table lists; drawing every nucleus without a cell link',
    )
  })

  it('draws them without a cell link when the table annotates shapes, not labels', async () => {
    const progress: string[] = []
    const files = new Map(storeFixture())
    const consolidated = JSON.parse(
      new TextDecoder().decode(files.get('/zmetadata')),
    ) as { metadata: Record<string, unknown> }
    const yx = { name: 'yx', axes: [{ name: 'y' }, { name: 'x' }] }
    consolidated.metadata['labels/.zgroup'] = { zarr_format: 2 }
    consolidated.metadata['labels/nucleus_labels/.zgroup'] = { zarr_format: 2 }
    consolidated.metadata['labels/nucleus_labels/.zattrs'] = {
      multiscales: [
        {
          axes: yx.axes,
          datasets: [
            { path: '0', coordinateTransformations: [{ type: 'scale', scale: [1, 1] }] },
          ],
          coordinateTransformations: [
            {
              type: 'identity',
              input: yx,
              output: { name: 'global', axes: yx.axes },
            },
          ],
        },
      ],
    }
    consolidated.metadata['labels/nucleus_labels/0/.zarray'] = arrayMeta([2, 2], '<i4')
    files.set('/zmetadata', new TextEncoder().encode(JSON.stringify(consolidated)))
    files.set('/labels/nucleus_labels/0/0.0', bytes(new Int32Array([3, 3, 0, 4])))
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(files),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expect(dataset.summary()).resolves.toMatchObject({ nuclei: 'nucleus_labels' })
    const nuclei = await dataset.segmentationElements('nucleus', {
      minX: micrometers(0),
      maxX: micrometers(10),
      minY: micrometers(0),
      maxY: micrometers(10),
    })

    expect(ids(nuclei)).toEqual(['nucleus_labels#3', 'nucleus_labels#4'])
    expect(progress).toContain(
      'SpatialData labels nucleus_labels: not linked to table cells (table table annotates no labels element); drawing every nucleus without a cell link',
    )
  })

  it('prefers a nucleus shapes element, and lists the nucleus labels as skipped', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(
        labelsStoreFixture({
          nucleusBoundaries: true,
          nucleusLabels: { pixels: SHIFTED },
        }),
      ),
      readShapes: shapesReaderFixture({
        nucleus_boundaries: [
          {
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [1, 0],
                  [1.5, 0],
                  [1.5, 0.5],
                ],
              ],
            },
            id: 'cell-b',
          },
        ],
      }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      nuclei: 'nucleus_boundaries',
      skippedElements: ['labels/nucleus_labels'],
    })
    await expect(dataset.meta()).resolves.toMatchObject({
      segmentations: [{ kind: 'cell' }, { kind: 'nucleus', sourceKind: 'parquet' }],
    })
  })

  it('has no nucleus layer for labels not named like nuclei', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(labelsStoreFixture()),
      openImage: imageOpenerFixture(),
    })

    expect((await dataset.summary()).nuclei).toBeUndefined()
    await expect(dataset.segmentationElements('nucleus', everywhere)).resolves.toEqual([])
  })
})

describe('SpatialDataDataset with one labels element per field of view', () => {
  it('traces the outlines of every labels region the table annotates', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(fieldOfViewLabelsStoreFixture()),
    })

    const overview = await dataset.overview()
    expect(overview.map((cell) => [cell.cellId, cell.position])).toEqual([
      ['cell-a', { x: 2, y: 2 }],
      ['cell-b', { x: 102, y: 2 }],
    ])
    await expect(dataset.summary()).resolves.toMatchObject({
      regions: ['fov1', 'fov2'],
      boundaries: 'fov1, fov2',
    })
    await expect(dataset.meta()).resolves.toMatchObject({
      segmentations: [
        { kind: 'cell', label: 'Cell boundaries (fov1, fov2)', sourceKind: 'zarr' },
      ],
    })

    const { elements } = await dataset.elements({
      minX: micrometers(0),
      maxX: micrometers(110),
      minY: micrometers(0),
      maxY: micrometers(4),
    })
    expect(elements.map((element) => element.id).sort()).toEqual(['cell-a', 'cell-b'])
  })
})

describe('SpatialDataDataset incomplete stores', () => {
  it('logs table chunks that were read as fill values', async () => {
    const progress: string[] = []
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(
        withoutFiles(storeFixture(), '/tables/table/obs/region/codes/0'),
        {
          missingStatus: 404,
        },
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expect(dataset.overview()).resolves.toHaveLength(2)
    expect(progress).toContain(
      'SpatialData table read missing chunks as fill values; the store may be incomplete: 1 chunk is missing (tables/table/obs/region/codes/0).',
    )
  })

  it('blames missing chunks when the table cannot be placed', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(
        withoutFiles(storeFixture(), '/tables/table/obs/cell_id/0'),
        { missingStatus: 404 },
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.overview()).rejects.toMatchObject({
      name: 'SpatialDataIncompleteStoreError',
      missingKeys: ['tables/table/obs/cell_id/0'],
    })
  })

  it('skips an unreadable region column for a single-region table', async () => {
    const progress: string[] = []
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      // A host that answers 404 for a missing key refuses the chunk for real.
      fetcher: inMemoryZarrFetcher(
        withoutFiles(storeFixture(), '/tables/table/obs/region/codes/0'),
        { absentKeyStatus: 404 },
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
      onProgress: (message) => {
        progress.push(message)
      },
    })

    await expect(dataset.overview()).resolves.toHaveLength(2)
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^SpatialData table table: region column unreadable, using cells\./,
        ),
        expect.stringMatching(/^SpatialData table table: skipped obs column region\./),
      ]),
    )
  })

  it('reads anndata 0.13 nullable string indexes and instance keys', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(withNullableTableStrings(storeFixture())),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    const overview = await dataset.overview()
    // cell-c's masked instance id is not matched to a shape.
    expect(overview.map((cell) => cell.cellId)).toEqual(['cell-a', 'cell-b'])
    expect(withCellMetadata(overview)[1]?.metadata).toEqual({
      region: 'cells',
      cell_id: '11',
    })
    await expect(dataset.genePanel()).resolves.toEqual(['Actb', 'var-1'])
  })

  it('leaves out uns arrays zarrita cannot open', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(withRankGenesGroups(storeFixture())),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.overview()).resolves.toHaveLength(2)
  })

  it('reports forbidden chunks directly', async () => {
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(
        withoutFiles(storeFixture(), '/tables/table/var/_index/0'),
        { absentKeyStatus: 404 },
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.overview()).rejects.toMatchObject({
      name: 'ZarrChunkUnavailableError',
      status: 403,
      message:
        'Zarr chunk tables/table/var/_index/0 could not be read (HTTP 403). The host answers 404 for files it does not have, so the object is there but not publicly readable.',
    })
  })

  it('reads chunks a host that refuses missing keys refuses as fill values', async () => {
    clearMissingZarrChunks()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      // As zarr-python 3 writes a single-region table: no codes chunk, which
      // holds only the fill value 0.
      fetcher: inMemoryZarrFetcher(
        withoutFiles(storeFixture(), '/tables/table/obs/region/codes/0'),
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      openImage: imageOpenerFixture(),
    })

    const overview = await dataset.overview()

    expect(overview).toHaveLength(2)
    expect(withCellMetadata(overview)[0]?.metadata).toMatchObject({ region: 'cells' })
    await vi.waitFor(() => {
      expect(missingZarrChunks().chunks).toEqual([
        { store: STORE_URL, key: 'tables/table/obs/region/codes/0', status: 403 },
      ])
    })
  })
})

describe('SpatialDataDataset long tables', () => {
  it('reads numeric obs ranges of tables too long to spread into Math.min', async () => {
    const rows = 150_000
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(longTableFixture(rows)),
      readShapes: vi.fn(async () => {
        const shapes = new SpatialDataShapesBuilder()

        for (let index = 0; index < rows; index += 1) {
          shapes.addCircle(String(index), index, 0, 1)
        }

        return shapes.build()
      }),
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.metadataTracks()).resolves.toContainEqual(
      expect.objectContaining({ label: 'cell_id', min: 0, max: rows - 1 }),
    )
  })

  it('builds the overview once, and per-cell metadata only when asked', async () => {
    const rows = 150_000
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(longTableFixture(rows)),
      readShapes: vi.fn(async () => {
        const shapes = new SpatialDataShapesBuilder()

        for (let index = 0; index < rows; index += 1) {
          shapes.addCircle(String(index), index, 0, 1)
        }

        return shapes.build()
      }),
      openImage: imageOpenerFixture(),
    })

    await dataset.summary()
    const overview = await dataset.overview()

    expect(overview).toHaveLength(rows)
    expect(await dataset.overview()).toBe(overview)
    expect(overview[7]?.metadata).toBeUndefined()
    expect(overview[7]?.readMetadata?.()).toEqual({
      cell_id: 7,
      barcode: 'b7',
      batch: 'b2',
    })
    // Distinct values stop being counted past 10,000, so a column of cell
    // barcodes reads as 10,001 groups.
    await expect(dataset.annotationGroups()).resolves.toEqual([
      expect.objectContaining({ label: 'barcode', groupCount: 10_001 }),
      expect.objectContaining({ label: 'batch', groupCount: 2 }),
    ])
  })
})

describe('SpatialDataDataset zipped stores', () => {
  const ZIP_URL = 'https://example.test/sample.zarr.zip'
  const SHAPES = new TextEncoder().encode('PAR1 shapes PAR1')

  it('reads the store and its shapes from a zip', async () => {
    const readShapes = shapesReaderFixture({ cells: polygonRows() })
    const dataset = new SpatialDataDataset({
      url: ZIP_URL,
      fetcher: zippedStoreFetcher(ZIP_URL, [
        { name: 'sample.zarr/shapes/cells/shapes.parquet', data: SHAPES },
      ]),
      readShapes,
      openImage: imageOpenerFixture(),
    })

    const overview = await dataset.overview()
    expect(overview.map((cell) => cell.cellId)).toEqual(['cell-a', 'cell-b'])
    const matrix = await dataset.matrix(['cell-c'])
    expect(matrix.cells.get('cell-c')).toEqual({
      geneNames: ['Actb', 'Gad1'],
      counts: [3, 4],
    })

    const request = vi.mocked(readShapes).mock.calls[0]?.[0]
    expect(request?.url).toBe(`${ZIP_URL}/shapes/cells/shapes.parquet`)
    expect(new TextDecoder().decode(await request?.file?.slice(0))).toBe(
      'PAR1 shapes PAR1',
    )
  })

  it('names a shapes file missing from the zip', async () => {
    const readShapes = shapesReaderFixture({ cells: polygonRows() })
    const dataset = new SpatialDataDataset({
      url: 'https://example.test/no-shapes.zarr.zip',
      fetcher: zippedStoreFetcher('https://example.test/no-shapes.zarr.zip', []),
      readShapes,
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.overview()).rejects.toThrow(
      'shapes/cells/shapes.parquet is missing from the zip',
    )
    expect(readShapes).not.toHaveBeenCalled()
  })
})

describe('SpatialDataDataset points', () => {
  const ZIP_URL = 'https://example.test/points.zarr.zip'
  const box = {
    minX: micrometers(0),
    maxX: micrometers(30),
    minY: micrometers(0),
    maxY: micrometers(30),
  }

  it('shows its points element as transcripts, finding the parts one by one', async () => {
    const readPoints = pointsReaderFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ points: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      readPoints,
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.summary()).resolves.toMatchObject({
      points: 'transcripts',
      skippedElements: [],
    })
    // Named for a panel or the stack from the metadata, without reading them.
    await expect(dataset.transcriptSourceName()).resolves.toBe('transcripts')
    expect(readPoints).not.toHaveBeenCalled()
    await expect(dataset.transcriptCapabilities()).resolves.toMatchObject({
      rawParquet: true,
      nativeZarr: true,
      nativeZarrGridCounts: { level: 0 },
    })

    const request = vi.mocked(readPoints).mock.calls[0]?.[0]
    // The host lists no folders, so part.2.parquet answering 403 ends the parts.
    expect(request?.parts.map((part) => part.url)).toEqual(
      SPATIALDATA_POINTS_FIXTURE_PARTS.map(
        (part) => `${STORE_URL}/points/transcripts/points.parquet/${part}`,
      ),
    )
    expect(request).toMatchObject({
      label: 'points/transcripts',
      layout: { x: 'x', y: 'y', featureKey: 'gene', instanceKey: 'cell' },
      affine: { a: 2, b: 0, c: 0, d: 0, e: 2, f: 0 },
    })

    // Scaled by 2 into global, at 1 µm per unit: row 0 at (1, 1) is at (2, 2).
    const viewport = await dataset.transcriptViewport(box, { featureNames: ['Actb'] })
    expect(viewport.points.map((point) => [point.id, point.position])).toEqual([
      ['0', { x: 2, y: 2 }],
      ['4', { x: 18, y: 18 }],
    ])
    await expect(
      dataset.transcriptAggregates(box, { featureNames: [], maxBins: 1 }),
    ).resolves.toMatchObject({
      visibleTranscriptCount: 5,
      sourceFile: 'points/transcripts',
    })
    // The points are read once.
    expect(readPoints).toHaveBeenCalledTimes(1)
  })

  it('has no transcripts without a points element', async () => {
    const readPoints = pointsReaderFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture()),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      readPoints,
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.summary()).resolves.not.toHaveProperty('points')
    await expect(dataset.transcriptSourceName()).resolves.toBeNull()
    await expect(dataset.transcriptCapabilities()).resolves.toEqual({
      rawParquet: false,
      nativeZarr: false,
      rawParquetError: 'The store has no points element in coordinate system global.',
    })
    expect(readPoints).not.toHaveBeenCalled()
  })

  it('reads only the row groups a view touches when the points are too many to read whole', async () => {
    const readPointRowGroups = rowGroupReaderFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ points: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      readPoints: pointsReaderFixture(),
      surveyPoints: surveyorFixture(),
      readPointRowGroups,
      pointsRowLimit: 4,
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.transcriptCapabilities()).resolves.toMatchObject({
      rawParquet: true,
      nativeZarr: true,
      nativeZarrGridCounts: { level: 0 },
      pointsElement: 'points/transcripts',
    })

    // Scaled by 2: part 0 (4 rows) spans (2, 2) to (16, 18), part 1 (3 rows)
    // (0, 0) to (100, 80), so the box meets both, 7 rows over the 4.
    const overBudget = {
      rowCount: 7,
      rowGroupCount: 2,
      rowLimit: 4,
      sourceFile: 'points/transcripts',
    }
    await expect(dataset.transcriptViewport(box, { featureNames: [] })).resolves.toEqual({
      points: [],
      groups: [],
      hitPointLimit: true,
      rowOverBudget: overBudget,
    })
    await expect(
      dataset.transcriptAggregates(box, { featureNames: [] }),
    ).resolves.toMatchObject({ bins: [], rowOverBudget: overBudget })
    expect(readPointRowGroups).not.toHaveBeenCalled()

    // Past part 0's range only part 1 is read: row 5 at (50, 40).
    const farBox = {
      minX: micrometers(60),
      maxX: micrometers(110),
      minY: micrometers(60),
      maxY: micrometers(90),
    }
    const viewport = await dataset.transcriptViewport(farBox, { featureNames: [] })
    expect(viewport.points.map((point) => [point.id, point.position])).toEqual([
      ['5', { x: 100, y: 80 }],
    ])
    expect(
      vi
        .mocked(readPointRowGroups)
        .mock.calls[0]?.[0].rowGroups.map((group) => [group.part, group.index]),
    ).toEqual([[1, 0]])
    await expect(
      dataset.transcriptAggregates(farBox, { featureNames: [], maxBins: 1 }),
    ).resolves.toMatchObject({ visibleTranscriptCount: 1 })
    expect(readPointRowGroups).toHaveBeenCalledTimes(1)
  })

  it('says when the points are too many to read whole and their row groups record no ranges', async () => {
    const surveyPoints = surveyorFixture()
    const dataset = new SpatialDataDataset({
      url: STORE_URL,
      fetcher: inMemoryZarrFetcher(storeFixture({ points: true })),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      readPoints: pointsReaderFixture(),
      surveyPoints: vi.fn<SpatialDataPointsSurveyor>(async (options) => {
        const survey = await surveyPoints(options)
        return {
          ...survey,
          rowGroups: survey.rowGroups.map((group) => ({ ...group, bounds: null })),
        }
      }),
      pointsRowLimit: 4,
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.transcriptCapabilities()).rejects.toThrow(
      'points/transcripts has 7 points, more than the 4 read whole, and 2 of its 2 row groups record no x and y range, so they cannot be read by view.',
    )
  })

  it('reads the parts of a zipped store from its directory', async () => {
    const readPoints = pointsReaderFixture()
    const dataset = new SpatialDataDataset({
      url: ZIP_URL,
      fetcher: zippedStoreFetcher(
        ZIP_URL,
        [
          // Placing the table, for its units, reads the region shapes.
          {
            name: 'sample.zarr/shapes/cells/shapes.parquet',
            data: new TextEncoder().encode('PAR1 shapes PAR1'),
          },
          ...SPATIALDATA_POINTS_FIXTURE_PARTS.map((part) => ({
            name: `sample.zarr/points/transcripts/points.parquet/${part}`,
            data: spatialDataPointsFixtureBytes(part),
          })),
        ],
        { points: true },
      ),
      readShapes: shapesReaderFixture({ cells: polygonRows() }),
      readPoints,
      openImage: imageOpenerFixture(),
    })

    await expect(dataset.transcriptCapabilities()).resolves.toMatchObject({
      rawParquet: true,
    })
    const request = vi.mocked(readPoints).mock.calls[0]?.[0]
    expect(request?.parts.map((part) => part.url)).toEqual(
      SPATIALDATA_POINTS_FIXTURE_PARTS.map(
        (part) => `${ZIP_URL}/points/transcripts/points.parquet/${part}`,
      ),
    )
    expect(request?.parts.every((part) => part.file !== undefined)).toBe(true)
  })
})

// Read the fixture parts by their names, whatever URL the dataset gives them.
function pointsReaderFixture(): SpatialDataPointsReader {
  return vi.fn<SpatialDataPointsReader>(async (options) =>
    readSpatialDataPoints({
      ...options,
      parts: withSpatialDataPointsFixtureFiles(options.parts),
    }),
  )
}

function surveyorFixture(): SpatialDataPointsSurveyor {
  return vi.fn<SpatialDataPointsSurveyor>(async (options) =>
    surveySpatialDataPoints({
      ...options,
      parts: withSpatialDataPointsFixtureFiles(options.parts),
    }),
  )
}

function rowGroupReaderFixture(): SpatialDataPointsRowGroupReader {
  return vi.fn<SpatialDataPointsRowGroupReader>(async (options) =>
    readSpatialDataPointsRowGroups({
      ...options,
      parts: withSpatialDataPointsFixtureFiles(options.parts),
    }),
  )
}

// storeFixture() zipped in a sample.zarr/ folder, with the matrix chunks
// deflated and the rest stored.
function zippedStoreFetcher(
  url: string,
  extra: readonly ZipFixtureFile[],
  options: Parameters<typeof storeFixture>[0] = {},
): typeof fetch {
  const files = Array.from(storeFixture(options), ([path, data]) => ({
    name: `sample.zarr${path}`,
    data,
    deflate: path.startsWith('/tables/table/X/'),
  }))

  return byteRangeFetcher(new Map([[url, zipArchive([...files, ...extra])]]))
}

function storeFixture(
  options: {
    readonly companionBoundaries?: boolean
    // he is placed with its x and y swapped and flipped, as STHELAR's H&E.
    readonly flippedImage?: boolean
    // he is turned by cos 0.8, sin 0.6 (36.87°) at 0.5 µm per pixel, with its
    // corner at (20, 10), as a registered image would be.
    readonly rotatedImage?: boolean
    // he has its level-0 array (3 channels of 40 × 60 pixels), which a loader
    // that opens the image reads; its chunks are left out.
    readonly imageArray?: boolean
    readonly nucleusBoundaries?: boolean
    readonly secondImage?: boolean
    // The table's int64 cell_id values; defaults to 10, 11 and 99.
    readonly cellIds?: readonly bigint[]
    // A layer `counts` over X's genes, and raw/X over one more gene, Sst.
    readonly matrices?: boolean
    // points/transcripts, scaled by 2 into global, with the points fixture's
    // two parts (src/test/spatialDataPointsFixtures.ts).
    readonly points?: boolean
  } = {},
): ReadonlyMap<string, Uint8Array> {
  const shapesTransform = (name: string) => ({
    'encoding-type': 'ngff:shapes',
    coordinateTransformations: [
      {
        type: 'scale',
        scale: [2, 2],
        input: XY,
        output: { name: 'global', axes: XY.axes },
      },
    ],
    spatialdata_attrs: { version: '0.2', name },
  })
  const metadata: Record<string, unknown> = {
    '.zgroup': { zarr_format: 2 },
    '.zattrs': { spatialdata_attrs: { version: '0.1' } },
    'images/.zgroup': { zarr_format: 2 },
    'images/he/.zgroup': { zarr_format: 2 },
    'images/he/.zattrs': {
      multiscales: [
        {
          axes: CYX.axes,
          datasets: [{ path: '0' }],
          coordinateTransformations: [
            options.rotatedImage === true
              ? {
                  // x = 0.4 * x_px - 0.3 * y_px + 20, y = 0.3 * x_px + 0.4 *
                  // y_px + 10: 0.5 µm pixels turned by cos 0.8, sin 0.6.
                  type: 'affine',
                  input: CYX,
                  output: {
                    name: 'global',
                    axes: [{ name: 'c' }, { name: 'x' }, { name: 'y' }],
                  },
                  affine: [
                    [1, 0, 0, 0],
                    [0, -0.3, 0.4, 20],
                    [0, 0.4, 0.3, 10],
                  ],
                }
              : options.flippedImage === true
                ? {
                    // x = 0.5 * y_px + 10, y = -0.5 * x_px + 60.
                    type: 'affine',
                    input: CYX,
                    output: {
                      name: 'global',
                      axes: [{ name: 'c' }, { name: 'x' }, { name: 'y' }],
                    },
                    affine: [
                      [1, 0, 0, 0],
                      [0, 0.5, 0, 10],
                      [0, 0, -0.5, 60],
                    ],
                  }
                : {
                    type: 'sequence',
                    input: CYX,
                    output: { name: 'global', axes: CYX.axes },
                    transformations: [
                      { type: 'scale', scale: [1, 0.5, 0.5], input: CYX, output: CYX },
                      {
                        type: 'translation',
                        translation: [0, 10, 20],
                        input: CYX,
                        output: CYX,
                      },
                    ],
                  },
          ],
        },
      ],
    },
    ...(options.imageArray === true
      ? { 'images/he/0/.zarray': arrayMeta([3, 40, 60], '|u1') }
      : {}),
    ...(options.secondImage === true
      ? {
          'images/if/.zgroup': { zarr_format: 2 },
          'images/if/.zattrs': {
            multiscales: [
              {
                axes: CYX.axes,
                datasets: [{ path: '0' }],
                coordinateTransformations: [
                  {
                    type: 'scale',
                    scale: [1, 1, 1],
                    input: CYX,
                    output: { name: 'global', axes: CYX.axes },
                  },
                ],
              },
            ],
          },
        }
      : {}),
    'shapes/.zgroup': { zarr_format: 2 },
    'shapes/cells/.zgroup': { zarr_format: 2 },
    'shapes/cells/.zattrs': shapesTransform('cells'),
    ...(options.companionBoundaries === true
      ? {
          'shapes/cell_boundaries/.zgroup': { zarr_format: 2 },
          'shapes/cell_boundaries/.zattrs': shapesTransform('cell_boundaries'),
        }
      : {}),
    ...(options.nucleusBoundaries === true
      ? {
          'shapes/nucleus_boundaries/.zgroup': { zarr_format: 2 },
          'shapes/nucleus_boundaries/.zattrs': shapesTransform('nucleus_boundaries'),
        }
      : {}),
    ...(options.points === true
      ? {
          'points/.zgroup': { zarr_format: 2 },
          'points/transcripts/.zgroup': { zarr_format: 2 },
          'points/transcripts/.zattrs': {
            axes: ['x', 'y'],
            'encoding-type': 'ngff:points',
            coordinateTransformations: [
              {
                type: 'scale',
                scale: [2, 2],
                input: XY,
                output: { name: 'global', axes: XY.axes },
              },
            ],
            spatialdata_attrs: {
              feature_key: 'gene',
              instance_key: 'cell',
              version: '0.1',
            },
          },
        }
      : {}),
    'tables/.zgroup': { zarr_format: 2 },
    'tables/table/.zgroup': { zarr_format: 2 },
    'tables/table/.zattrs': {
      'encoding-type': 'anndata',
      region: 'cells',
      region_key: 'region',
      instance_key: 'cell_id',
    },
    'tables/table/obs/.zgroup': { zarr_format: 2 },
    'tables/table/obs/.zattrs': {
      _index: '_index',
      'column-order': ['region', 'cell_id'],
      'encoding-type': 'dataframe',
    },
    'tables/table/obs/_index/.zarray': arrayMeta([3], '|S6'),
    'tables/table/obs/cell_id/.zarray': arrayMeta([3], '<i8'),
    'tables/table/obs/region/.zgroup': { zarr_format: 2 },
    'tables/table/obs/region/.zattrs': { 'encoding-type': 'categorical' },
    'tables/table/obs/region/codes/.zarray': arrayMeta([3], '|i1'),
    'tables/table/obs/region/categories/.zarray': arrayMeta([1], '|S5'),
    'tables/table/var/.zgroup': { zarr_format: 2 },
    'tables/table/var/.zattrs': { _index: '_index', 'encoding-type': 'dataframe' },
    'tables/table/var/_index/.zarray': arrayMeta([2], '|S4'),
    'tables/table/obsm/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zattrs': { 'encoding-type': 'csr_matrix', shape: [3, 2] },
    'tables/table/X/data/.zarray': arrayMeta([4], '<f4'),
    'tables/table/X/indices/.zarray': arrayMeta([4], '<i4'),
    'tables/table/X/indptr/.zarray': arrayMeta([4], '<i4'),
    ...(options.matrices === true
      ? {
          'tables/table/layers/.zgroup': { zarr_format: 2 },
          'tables/table/layers/.zattrs': { 'encoding-type': 'dict' },
          'tables/table/layers/counts/.zgroup': { zarr_format: 2 },
          'tables/table/layers/counts/.zattrs': {
            'encoding-type': 'csr_matrix',
            shape: [3, 2],
          },
          'tables/table/layers/counts/data/.zarray': arrayMeta([4], '<f4'),
          'tables/table/layers/counts/indices/.zarray': arrayMeta([4], '<i4'),
          'tables/table/layers/counts/indptr/.zarray': arrayMeta([4], '<i4'),
          'tables/table/raw/.zgroup': { zarr_format: 2 },
          'tables/table/raw/.zattrs': { 'encoding-type': 'raw' },
          'tables/table/raw/var/.zgroup': { zarr_format: 2 },
          'tables/table/raw/var/.zattrs': {
            _index: '_index',
            'encoding-type': 'dataframe',
          },
          'tables/table/raw/var/_index/.zarray': arrayMeta([3], '|S4'),
          'tables/table/raw/X/.zgroup': { zarr_format: 2 },
          'tables/table/raw/X/.zattrs': { 'encoding-type': 'csr_matrix', shape: [3, 3] },
          'tables/table/raw/X/data/.zarray': arrayMeta([4], '<f4'),
          'tables/table/raw/X/indices/.zarray': arrayMeta([4], '<i4'),
          'tables/table/raw/X/indptr/.zarray': arrayMeta([4], '<i4'),
        }
      : {}),
  }
  const encoder = new TextEncoder()

  return new Map<string, Uint8Array>([
    [
      '/zmetadata',
      encoder.encode(JSON.stringify({ zarr_consolidated_format: 1, metadata })),
    ],
    ['/tables/table/obs/_index/0', fixedStrings(['cell-a', 'cell-b', 'cell-c'], 6)],
    [
      '/tables/table/obs/cell_id/0',
      bytes(BigInt64Array.from(options.cellIds ?? [10n, 11n, 99n])),
    ],
    ['/tables/table/obs/region/codes/0', bytes(new Int8Array([0, 0, 0]))],
    ['/tables/table/obs/region/categories/0', fixedStrings(['cells'], 5)],
    ['/tables/table/var/_index/0', fixedStrings(['Actb', 'Gad1'], 4)],
    ['/tables/table/X/data/0', bytes(new Float32Array([1, 2, 3, 4]))],
    ['/tables/table/X/indices/0', bytes(new Int32Array([0, 1, 0, 1]))],
    ['/tables/table/X/indptr/0', bytes(new Int32Array([0, 1, 2, 4]))],
    ...(options.matrices === true
      ? ([
          [
            '/tables/table/layers/counts/data/0',
            bytes(new Float32Array([10, 20, 30, 40])),
          ],
          ['/tables/table/layers/counts/indices/0', bytes(new Int32Array([0, 1, 0, 1]))],
          ['/tables/table/layers/counts/indptr/0', bytes(new Int32Array([0, 1, 2, 4]))],
          ['/tables/table/raw/var/_index/0', fixedStrings(['Actb', 'Gad1', 'Sst'], 4)],
          ['/tables/table/raw/X/data/0', bytes(new Float32Array([1, 2, 3, 4]))],
          ['/tables/table/raw/X/indices/0', bytes(new Int32Array([0, 2, 0, 2]))],
          ['/tables/table/raw/X/indptr/0', bytes(new Int32Array([0, 1, 2, 4]))],
        ] as const)
      : []),
    ...(options.points === true
      ? SPATIALDATA_POINTS_FIXTURE_PARTS.map(
          (part) =>
            [
              `/points/transcripts/points.parquet/${part}`,
              spatialDataPointsFixtureBytes(part),
            ] as const,
        )
      : []),
  ])
}

// One shapes region of `rows` circles annotated by a table with an integer
// cell_id column and a single gene.
function longTableFixture(rows: number): ReadonlyMap<string, Uint8Array> {
  const metadata: Record<string, unknown> = {
    '.zgroup': { zarr_format: 2 },
    '.zattrs': { spatialdata_attrs: { version: '0.1' } },
    'shapes/.zgroup': { zarr_format: 2 },
    'shapes/cells/.zgroup': { zarr_format: 2 },
    'shapes/cells/.zattrs': {
      'encoding-type': 'ngff:shapes',
      coordinateTransformations: [
        { type: 'identity', input: XY, output: { name: 'global', axes: XY.axes } },
      ],
    },
    'tables/.zgroup': { zarr_format: 2 },
    'tables/table/.zgroup': { zarr_format: 2 },
    'tables/table/.zattrs': {
      'encoding-type': 'anndata',
      region: 'cells',
      instance_key: 'cell_id',
    },
    'tables/table/obs/.zgroup': { zarr_format: 2 },
    'tables/table/obs/.zattrs': {
      _index: '_index',
      'column-order': ['cell_id', 'barcode', 'batch'],
      'encoding-type': 'dataframe',
    },
    'tables/table/obs/_index/.zarray': arrayMeta([rows], '|S7'),
    'tables/table/obs/cell_id/.zarray': arrayMeta([rows], '<i8'),
    // Plain string columns: one value per cell, and two values in all.
    'tables/table/obs/barcode/.zarray': arrayMeta([rows], '|S7'),
    'tables/table/obs/batch/.zarray': arrayMeta([rows], '|S2'),
    'tables/table/var/.zgroup': { zarr_format: 2 },
    'tables/table/var/.zattrs': { _index: '_index', 'encoding-type': 'dataframe' },
    'tables/table/var/_index/.zarray': arrayMeta([1], '|S4'),
    'tables/table/obsm/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zattrs': { 'encoding-type': 'csr_matrix', shape: [rows, 1] },
    'tables/table/X/data/.zarray': arrayMeta([1], '<f4'),
    'tables/table/X/indices/.zarray': arrayMeta([1], '<i4'),
    'tables/table/X/indptr/.zarray': arrayMeta([rows + 1], '<i4'),
  }
  const indptr = new Int32Array(rows + 1)
  indptr[rows] = 1

  return new Map<string, Uint8Array>([
    [
      '/zmetadata',
      new TextEncoder().encode(JSON.stringify({ zarr_consolidated_format: 1, metadata })),
    ],
    [
      '/tables/table/obs/_index/0',
      fixedStrings(
        Array.from({ length: rows }, (_value, index) => `c${index.toString()}`),
        7,
      ),
    ],
    [
      '/tables/table/obs/cell_id/0',
      bytes(BigInt64Array.from({ length: rows }, (_value, index) => BigInt(index))),
    ],
    [
      '/tables/table/obs/barcode/0',
      fixedStrings(
        Array.from({ length: rows }, (_value, index) => `b${index.toString()}`),
        7,
      ),
    ],
    [
      '/tables/table/obs/batch/0',
      fixedStrings(
        Array.from({ length: rows }, (_value, index) => (index % 2 === 0 ? 'b1' : 'b2')),
        2,
      ),
    ],
    ['/tables/table/var/_index/0', fixedStrings(['Actb'], 4)],
    ['/tables/table/X/data/0', bytes(new Float32Array([1]))],
    ['/tables/table/X/indices/0', bytes(new Int32Array([0]))],
    ['/tables/table/X/indptr/0', bytes(indptr)],
  ])
}

// Labels raster (6 x 4 pixels in two 3-column chunks) annotated by a table
// whose instance key holds strings and whose `cell_labels` column holds the
// label ids. Label pixels are 2 global units. `timeLapse` gives the raster a
// `t` axis of 2 time points, one chunk each; at the second, label 2 is one
// pixel further left.
function labelsStoreFixture(
  options: {
    readonly nucleusBoundaries?: boolean
    // A shapes element of this name beside the labels, not annotated.
    readonly shapes?: string
    readonly timeLapse?: boolean
    // A `nucleus_labels` element beside `seg`: its 4 x 6 pixels, row by row,
    // in chunks of `chunkWidth` columns (the cells' are 3).
    readonly nucleusLabels?: {
      readonly pixels: readonly number[]
      readonly chunkWidth?: number
    }
  } = {},
): ReadonlyMap<string, Uint8Array> {
  const YX = { name: 'yx', axes: [{ name: 'y' }, { name: 'x' }] }
  const labelAxes =
    options.timeLapse === true ? [{ name: 't', type: 'time' }, ...YX.axes] : YX.axes
  const metadata: Record<string, unknown> = {
    '.zgroup': { zarr_format: 2 },
    '.zattrs': { spatialdata_attrs: { version: '0.1' } },
    ...Object.fromEntries(
      [
        ...(options.nucleusBoundaries === true ? ['nucleus_boundaries'] : []),
        ...(options.shapes === undefined ? [] : [options.shapes]),
      ].flatMap((name) => [
        ['shapes/.zgroup', { zarr_format: 2 }],
        [`shapes/${name}/.zgroup`, { zarr_format: 2 }],
        [
          `shapes/${name}/.zattrs`,
          {
            'encoding-type': 'ngff:shapes',
            coordinateTransformations: [
              { type: 'identity', input: XY, output: { name: 'global', axes: XY.axes } },
            ],
          },
        ],
      ]),
    ),
    'labels/.zgroup': { zarr_format: 2 },
    'labels/seg/.zgroup': { zarr_format: 2 },
    'labels/seg/.zattrs': {
      'image-label': { version: '0.4' },
      multiscales: [
        {
          axes: labelAxes,
          datasets: [
            {
              path: '0',
              coordinateTransformations: [
                { type: 'scale', scale: labelAxes.map(() => 1) },
              ],
            },
          ],
          coordinateTransformations: [
            {
              type: 'scale',
              scale: [2, 2],
              input: YX,
              output: { name: 'global', axes: YX.axes },
            },
          ],
        },
      ],
    },
    'labels/seg/0/.zarray':
      options.timeLapse === true
        ? { ...arrayMeta([2, 4, 6], '<i4'), chunks: [1, 4, 3] }
        : { ...arrayMeta([4, 6], '<i4'), chunks: [4, 3] },
    ...(options.nucleusLabels === undefined
      ? {}
      : {
          'labels/nucleus_labels/.zgroup': { zarr_format: 2 },
          'labels/nucleus_labels/.zattrs': {
            'image-label': { version: '0.4' },
            multiscales: [
              {
                axes: YX.axes,
                datasets: [
                  {
                    path: '0',
                    coordinateTransformations: [{ type: 'scale', scale: [1, 1] }],
                  },
                ],
                coordinateTransformations: [
                  {
                    type: 'scale',
                    scale: [2, 2],
                    input: YX,
                    output: { name: 'global', axes: YX.axes },
                  },
                ],
              },
            ],
          },
          'labels/nucleus_labels/0/.zarray': {
            ...arrayMeta([4, 6], '<i4'),
            chunks: [4, options.nucleusLabels.chunkWidth ?? 3],
          },
        }),
    'tables/.zgroup': { zarr_format: 2 },
    'tables/table/.zgroup': { zarr_format: 2 },
    'tables/table/.zattrs': {
      'encoding-type': 'anndata',
      region: 'seg',
      region_key: 'region',
      instance_key: 'cell_id',
    },
    'tables/table/obs/.zgroup': { zarr_format: 2 },
    'tables/table/obs/.zattrs': {
      _index: '_index',
      'column-order': ['region', 'cell_id', 'cell_labels'],
      'encoding-type': 'dataframe',
    },
    'tables/table/obs/_index/.zarray': arrayMeta([2], '|S6'),
    'tables/table/obs/cell_id/.zarray': arrayMeta([2], '|S2'),
    'tables/table/obs/cell_labels/.zarray': arrayMeta([2], '<i8'),
    'tables/table/obs/region/.zgroup': { zarr_format: 2 },
    'tables/table/obs/region/.zattrs': { 'encoding-type': 'categorical' },
    'tables/table/obs/region/codes/.zarray': arrayMeta([2], '|i1'),
    'tables/table/obs/region/categories/.zarray': arrayMeta([1], '|S3'),
    'tables/table/obsm/.zgroup': { zarr_format: 2 },
    'tables/table/obsm/spatial/.zarray': arrayMeta([2, 2], '<f8'),
    'tables/table/var/.zgroup': { zarr_format: 2 },
    'tables/table/var/.zattrs': { _index: '_index', 'encoding-type': 'dataframe' },
    'tables/table/var/_index/.zarray': arrayMeta([1], '|S4'),
    'tables/table/X/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zattrs': { 'encoding-type': 'csr_matrix', shape: [2, 1] },
    'tables/table/X/data/.zarray': arrayMeta([1], '<f4'),
    'tables/table/X/indices/.zarray': arrayMeta([1], '<i4'),
    'tables/table/X/indptr/.zarray': arrayMeta([3], '<i4'),
  }
  const encoder = new TextEncoder()
  // Full raster:
  //   1 1 1 | 1 0 0
  //   1 1 1 | 1 0 2
  //   0 0 0 | 0 0 2
  //   0 0 0 | 0 0 0
  const leftChunk = new Int32Array([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0])
  const rightChunk = new Int32Array([1, 0, 0, 1, 0, 2, 0, 0, 2, 0, 0, 0])
  // The second time point's right chunk, with label 2 a column left.
  const laterRightChunk = new Int32Array([1, 0, 0, 1, 2, 0, 0, 2, 0, 0, 0, 0])
  const labelChunks: [string, Uint8Array][] =
    options.timeLapse === true
      ? [
          ['/labels/seg/0/0.0.0', bytes(leftChunk)],
          ['/labels/seg/0/0.0.1', bytes(rightChunk)],
          ['/labels/seg/0/1.0.0', bytes(leftChunk)],
          ['/labels/seg/0/1.0.1', bytes(laterRightChunk)],
        ]
      : [
          ['/labels/seg/0/0.0', bytes(leftChunk)],
          ['/labels/seg/0/0.1', bytes(rightChunk)],
        ]

  const nucleusChunks: [string, Uint8Array][] = []

  if (options.nucleusLabels !== undefined) {
    const { pixels, chunkWidth = 3 } = options.nucleusLabels

    for (let column = 0; column * chunkWidth < 6; column += 1) {
      const chunk: number[] = []

      for (let row = 0; row < 4; row += 1) {
        for (let x = 0; x < chunkWidth; x += 1) {
          chunk.push(pixels[row * 6 + column * chunkWidth + x] ?? 0)
        }
      }

      nucleusChunks.push([
        `/labels/nucleus_labels/0/0.${column.toString()}`,
        bytes(new Int32Array(chunk)),
      ])
    }
  }

  return new Map<string, Uint8Array>([
    [
      '/zmetadata',
      encoder.encode(JSON.stringify({ zarr_consolidated_format: 1, metadata })),
    ],
    ...labelChunks,
    ...nucleusChunks,
    ['/tables/table/obs/_index/0', fixedStrings(['cell-a', 'cell-b'], 6)],
    ['/tables/table/obs/cell_id/0', fixedStrings(['aa', 'bb'], 2)],
    ['/tables/table/obs/cell_labels/0', bytes(new BigInt64Array([1n, 2n]))],
    ['/tables/table/obs/region/codes/0', bytes(new Int8Array([0, 0]))],
    ['/tables/table/obs/region/categories/0', fixedStrings(['seg'], 3)],
    // Label-pixel centroids.
    ['/tables/table/obsm/spatial/0.0', bytes(new Float64Array([2, 1, 5.5, 1.5]))],
    ['/tables/table/var/_index/0', fixedStrings(['Actb'], 4)],
    ['/tables/table/X/data/0', bytes(new Float32Array([1]))],
    ['/tables/table/X/indices/0', bytes(new Int32Array([0]))],
    ['/tables/table/X/indptr/0', bytes(new Int32Array([0, 1, 1]))],
  ])
}

// Two 4 x 4 labels elements, as spatialdata-io writes one per CosMx field of
// view, the second 100 units right of the first, annotated by one table. Each
// holds label 1 on the 2 x 2 block at x 1-2, y 1-2.
function fieldOfViewLabelsStoreFixture(): ReadonlyMap<string, Uint8Array> {
  const YX = { name: 'yx', axes: [{ name: 'y' }, { name: 'x' }] }
  const labelsElement = (translateX: number) => ({
    'image-label': { version: '0.4' },
    multiscales: [
      {
        axes: YX.axes,
        datasets: [
          { path: '0', coordinateTransformations: [{ type: 'scale', scale: [1, 1] }] },
        ],
        coordinateTransformations: [
          {
            type: 'translation',
            translation: [0, translateX],
            input: YX,
            output: { name: 'global', axes: YX.axes },
          },
        ],
      },
    ],
  })
  const metadata: Record<string, unknown> = {
    '.zgroup': { zarr_format: 2 },
    '.zattrs': { spatialdata_attrs: { version: '0.1' } },
    'labels/.zgroup': { zarr_format: 2 },
    'labels/fov1/.zgroup': { zarr_format: 2 },
    'labels/fov1/.zattrs': labelsElement(0),
    'labels/fov1/0/.zarray': arrayMeta([4, 4], '<i4'),
    'labels/fov2/.zgroup': { zarr_format: 2 },
    'labels/fov2/.zattrs': labelsElement(100),
    'labels/fov2/0/.zarray': arrayMeta([4, 4], '<i4'),
    'tables/.zgroup': { zarr_format: 2 },
    'tables/table/.zgroup': { zarr_format: 2 },
    'tables/table/.zattrs': {
      'encoding-type': 'anndata',
      region: ['fov1', 'fov2'],
      region_key: 'region',
      instance_key: 'cell_ID',
    },
    'tables/table/obs/.zgroup': { zarr_format: 2 },
    'tables/table/obs/.zattrs': {
      _index: '_index',
      'column-order': ['region', 'cell_ID'],
      'encoding-type': 'dataframe',
    },
    'tables/table/obs/_index/.zarray': arrayMeta([2], '|S6'),
    'tables/table/obs/cell_ID/.zarray': arrayMeta([2], '<i8'),
    'tables/table/obs/region/.zgroup': { zarr_format: 2 },
    'tables/table/obs/region/.zattrs': { 'encoding-type': 'categorical' },
    'tables/table/obs/region/codes/.zarray': arrayMeta([2], '|i1'),
    'tables/table/obs/region/categories/.zarray': arrayMeta([2], '|S4'),
    'tables/table/obsm/.zgroup': { zarr_format: 2 },
    'tables/table/obsm/spatial/.zarray': arrayMeta([2, 2], '<f8'),
    'tables/table/var/.zgroup': { zarr_format: 2 },
    'tables/table/var/.zattrs': { _index: '_index', 'encoding-type': 'dataframe' },
    'tables/table/var/_index/.zarray': arrayMeta([1], '|S4'),
    'tables/table/X/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zattrs': { 'encoding-type': 'csr_matrix', shape: [2, 1] },
    'tables/table/X/data/.zarray': arrayMeta([1], '<f4'),
    'tables/table/X/indices/.zarray': arrayMeta([1], '<i4'),
    'tables/table/X/indptr/.zarray': arrayMeta([3], '<i4'),
  }
  const raster = new Int32Array(16)

  for (const index of [5, 6, 9, 10]) {
    raster[index] = 1
  }

  return new Map<string, Uint8Array>([
    [
      '/zmetadata',
      new TextEncoder().encode(JSON.stringify({ zarr_consolidated_format: 1, metadata })),
    ],
    ['/labels/fov1/0/0.0', bytes(raster)],
    ['/labels/fov2/0/0.0', bytes(raster)],
    ['/tables/table/obs/_index/0', fixedStrings(['cell-a', 'cell-b'], 6)],
    ['/tables/table/obs/cell_ID/0', bytes(new BigInt64Array([1n, 1n]))],
    ['/tables/table/obs/region/codes/0', bytes(new Int8Array([0, 1]))],
    ['/tables/table/obs/region/categories/0', fixedStrings(['fov1', 'fov2'], 4)],
    // Label-pixel centroids of the block in each field of view.
    ['/tables/table/obsm/spatial/0.0', bytes(new Float64Array([2, 2, 2, 2]))],
    ['/tables/table/var/_index/0', fixedStrings(['Actb'], 4)],
    ['/tables/table/X/data/0', bytes(new Float32Array([1]))],
    ['/tables/table/X/indices/0', bytes(new Int32Array([0]))],
    ['/tables/table/X/indptr/0', bytes(new Int32Array([0, 1, 1]))],
  ])
}

function polygonRows(): readonly Record<string, unknown>[] {
  const square = (x: number) => [
    [
      [x, 0],
      [x + 1, 0],
      [x + 1, 1],
      [x, 1],
    ],
  ]

  return [
    { geometry: { type: 'Polygon', coordinates: square(0) }, id: 10n },
    { geometry: { type: 'Polygon', coordinates: square(2) }, id: 11n },
  ]
}

// A store whose only element is a table, placed by its obsm/spatial.
function tableOnlyStoreFixture(): ReadonlyMap<string, Uint8Array> {
  const metadata: Record<string, unknown> = {
    '.zgroup': { zarr_format: 2 },
    '.zattrs': { spatialdata_attrs: { version: '0.1' } },
    'tables/.zgroup': { zarr_format: 2 },
    'tables/table/.zgroup': { zarr_format: 2 },
    'tables/table/.zattrs': { 'encoding-type': 'anndata' },
    'tables/table/obs/.zgroup': { zarr_format: 2 },
    'tables/table/obs/.zattrs': {
      _index: '_index',
      'column-order': [],
      'encoding-type': 'dataframe',
    },
    'tables/table/obs/_index/.zarray': arrayMeta([3], '|S6'),
    'tables/table/var/.zgroup': { zarr_format: 2 },
    'tables/table/var/.zattrs': { _index: '_index', 'encoding-type': 'dataframe' },
    'tables/table/var/_index/.zarray': arrayMeta([1], '|S4'),
    'tables/table/obsm/.zgroup': { zarr_format: 2 },
    'tables/table/obsm/spatial/.zarray': arrayMeta([3, 2], '<f8'),
    'tables/table/X/.zgroup': { zarr_format: 2 },
    'tables/table/X/.zattrs': { 'encoding-type': 'csr_matrix', shape: [3, 1] },
    'tables/table/X/data/.zarray': arrayMeta([1], '<f4'),
    'tables/table/X/indices/.zarray': arrayMeta([1], '<i4'),
    'tables/table/X/indptr/.zarray': arrayMeta([4], '<i4'),
  }

  return new Map<string, Uint8Array>([
    [
      '/zmetadata',
      new TextEncoder().encode(JSON.stringify({ zarr_consolidated_format: 1, metadata })),
    ],
    ['/tables/table/obs/_index/0', fixedStrings(['cell-a', 'cell-b', 'cell-c'], 6)],
    ['/tables/table/var/_index/0', fixedStrings(['Actb'], 4)],
    ['/tables/table/obsm/spatial/0.0', bytes(new Float64Array([1, 2, 3, 4, 5, 6]))],
    ['/tables/table/X/data/0', bytes(new Float32Array([1]))],
    ['/tables/table/X/indices/0', bytes(new Int32Array([0]))],
    ['/tables/table/X/indptr/0', bytes(new Int32Array([0, 1, 1, 1]))],
  ])
}

function shapesReaderFixture(
  rowsByElement: Readonly<Record<string, readonly Record<string, unknown>[]>>,
): SpatialDataShapesReader {
  return vi.fn(async ({ url, affine }) => {
    const name = /\/shapes\/([^/]+)\/shapes\.parquet$/.exec(url)?.[1] ?? ''

    return shapesFromRows(
      rowsByElement[name] ?? [],
      {
        columns: ['geometry', 'radius', 'id'],
        geometryColumn: 'geometry',
        radiusColumn: 'radius',
        index: { kind: 'column', column: 'id' },
      },
      affine,
    )
  })
}

function imageOpenerFixture() {
  return vi.fn(async (request: SpatialDataImageRequest) => {
    const { scaleX, translateX, translateY, placement } = request.transform

    return {
      url: request.url,
      ...(placement === undefined ? {} : { placement }),
      units: {
        dataUnit: 'micrometer',
        imageUnit: 'pixel',
        micrometersPerPixel: micrometers(scaleX),
        origin: 'top-left',
        imageYAxis: 'down',
      },
      imageWidth: 100,
      imageHeight: 100,
      channels: [],
      tileBounds: () => ({
        minX: micrometers(translateX),
        maxX: micrometers(translateX + 1),
        minY: micrometers(translateY),
        maxY: micrometers(translateY + 1),
      }),
    } as unknown as ImagePyramidLoader
  })
}

// `absentKeyStatus` answers the store's check of what a missing key returns
// (createZarrFetchStore), `missingStatus` by default.
function inMemoryZarrFetcher(
  files: ReadonlyMap<string, Uint8Array>,
  options: { readonly missingStatus?: number; readonly absentKeyStatus?: number } = {},
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const path = url.pathname.replace(/^\/sample\.sdata\.zarr/, '')
    const body = files.get(path)
    // Object stores that deny listing answer missing keys with 403.
    const missingStatus = path.startsWith('/explorer-absent-key-check/')
      ? (options.absentKeyStatus ?? options.missingStatus ?? 403)
      : (options.missingStatus ?? 403)

    return body === undefined
      ? new Response(null, { status: missingStatus })
      : new Response(Uint8Array.from(body), { status: 200 })
  }) as unknown as typeof fetch
}

// The store without its table's obsm/spatial, as early spatialdata wrote a
// table annotating labels.
function withoutObsm(
  files: ReadonlyMap<string, Uint8Array>,
): ReadonlyMap<string, Uint8Array> {
  const consolidated = JSON.parse(new TextDecoder().decode(files.get('/zmetadata'))) as {
    metadata: Record<string, unknown>
  }
  const metadata = Object.fromEntries(
    Object.entries(consolidated.metadata).filter(
      ([key]) => !key.startsWith('tables/table/obsm/spatial'),
    ),
  )

  return new Map([
    ...withoutFiles(files, '/tables/table/obsm/spatial/0.0'),
    [
      '/zmetadata',
      new TextEncoder().encode(JSON.stringify({ ...consolidated, metadata })),
    ],
  ])
}

function withoutFiles(
  files: ReadonlyMap<string, Uint8Array>,
  ...paths: readonly string[]
): ReadonlyMap<string, Uint8Array> {
  return new Map(Array.from(files).filter(([path]) => !paths.includes(path)))
}

// The table as anndata 0.13 writes it under pandas 3: the obs and var indexes
// and the string instance key are nullable-string-array groups. cell-c's
// instance id is masked; unmasked, it would match shape 11.
function withNullableTableStrings(
  files: ReadonlyMap<string, Uint8Array>,
): ReadonlyMap<string, Uint8Array> {
  const consolidated = JSON.parse(new TextDecoder().decode(files.get('/zmetadata'))) as {
    metadata: Record<string, unknown>
  }
  const output = new Map(files)
  const arrays = {
    'tables/table/obs/_index': {
      values: ['cell-a', 'cell-b', 'cell-c'],
      mask: [0, 0, 0],
    },
    'tables/table/obs/cell_id': { values: ['10', '11', '11'], mask: [0, 0, 1] },
    'tables/table/var/_index': { values: ['Actb', 'Gad1'], mask: [0, 1] },
  }

  for (const [path, { values, mask }] of Object.entries(arrays)) {
    delete consolidated.metadata[`${path}/.zarray`]
    output.delete(`/${path}/0`)
    Object.assign(consolidated.metadata, {
      [`${path}/.zgroup`]: { zarr_format: 2 },
      [`${path}/.zattrs`]: {
        'encoding-type': 'nullable-string-array',
        'encoding-version': '0.1.0',
        'na-value': 'NaN',
      },
      [`${path}/values/.zarray`]: arrayMeta([values.length], '|S6'),
      [`${path}/mask/.zarray`]: arrayMeta([mask.length], '|b1'),
    })
    output.set(`/${path}/values/0`, fixedStrings(values, 6))
    output.set(`/${path}/mask/0`, Uint8Array.from(mask))
  }

  output.set('/zmetadata', new TextEncoder().encode(JSON.stringify(consolidated)))
  return output
}

// A spatialdata-io Xenium store: the morphology image in pixels of the
// coordinate system, and the run's pixel size (µm per pixel) in the table's
// uns/xenium.
function withXeniumPixelSize(
  files: ReadonlyMap<string, Uint8Array>,
  pixelSize: number,
  imageName = 'morphology_focus',
): ReadonlyMap<string, Uint8Array> {
  const consolidated = JSON.parse(new TextDecoder().decode(files.get('/zmetadata'))) as {
    metadata: Record<string, unknown>
  }
  Object.assign(consolidated.metadata, {
    [`images/${imageName}/.zgroup`]: { zarr_format: 2 },
    [`images/${imageName}/.zattrs`]: {
      multiscales: [
        {
          axes: CYX.axes,
          datasets: [{ path: '0' }],
          coordinateTransformations: [
            { type: 'identity', input: CYX, output: { name: 'global', axes: CYX.axes } },
          ],
        },
      ],
    },
    'tables/table/uns/.zgroup': { zarr_format: 2 },
    'tables/table/uns/xenium/.zgroup': { zarr_format: 2 },
    'tables/table/uns/xenium/pixel_size/.zarray': arrayMeta([], '<f8'),
    'tables/table/uns/xenium/pixel_size/.zattrs': { 'encoding-type': 'numeric-scalar' },
  })
  const output = new Map(files)
  output.set('/zmetadata', new TextEncoder().encode(JSON.stringify(consolidated)))
  output.set(
    '/tables/table/uns/xenium/pixel_size/0',
    bytes(new Float64Array([pixelSize])),
  )
  return output
}

// scanpy's rank_genes_groups result in uns: record arrays with one field per
// group, which zarr-python writes with a structured dtype.
function withRankGenesGroups(
  files: ReadonlyMap<string, Uint8Array>,
): ReadonlyMap<string, Uint8Array> {
  const consolidated = JSON.parse(new TextDecoder().decode(files.get('/zmetadata'))) as {
    metadata: Record<string, unknown>
  }
  Object.assign(consolidated.metadata, {
    'tables/table/uns/.zgroup': { zarr_format: 2 },
    'tables/table/uns/rank_genes_groups/.zgroup': { zarr_format: 2 },
    'tables/table/uns/rank_genes_groups/names/.zarray': {
      ...arrayMeta([2], '|S4'),
      dtype: [
        ['0', '<U9'],
        ['1', '<U9'],
      ],
    },
  })
  const output = new Map(files)
  output.set('/zmetadata', new TextEncoder().encode(JSON.stringify(consolidated)))
  return output
}

function arrayMeta(shape: readonly number[], dtype: string): Record<string, unknown> {
  return {
    zarr_format: 2,
    shape,
    chunks: shape,
    dtype,
    compressor: null,
    fill_value: null,
    order: 'C',
    filters: null,
  }
}

function bytes(value: ArrayBufferView): Uint8Array {
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

function fixedStrings(values: readonly string[], width: number): Uint8Array {
  const encoder = new TextEncoder()
  const output = new Uint8Array(values.length * width)

  values.forEach((value, index) => {
    output.set(encoder.encode(value).slice(0, width), index * width)
  })

  return output
}
