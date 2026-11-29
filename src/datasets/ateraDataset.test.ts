import { afterEach, describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { clearZipFolders, withZipFolders } from '../data/zipFolder'
import {
  array,
  categorical,
  group,
  json,
  storedZip,
  strings,
  typed,
  v2Array,
} from '../test/ateraFixtures'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { createSpatialDataset } from './datasetFactory'
import {
  AteraDataset,
  isAteraTableMetadataKey,
  zarrNodesFromMetadataKeys,
  type AteraZipStore,
} from './ateraDataset'
import type { ImagePyramidLoader } from '../data/imagePyramid'

const BASE_URL = 'https://example.test/atera'
const WHOLE_SLIDE: BBox = {
  minX: micrometers(0),
  minY: micrometers(0),
  maxX: micrometers(1000),
  maxY: micrometers(1000),
}

// Three cells, four features (three genes and a negative control probe).
//   cell 0 at (10, 10): GENEA 1, GENEC 2
//   cell 1 at (30, 10): GENEB 5
//   cell 2 at (200, 200): GENEA 3, NegControlProbe 4
const BARCODES = ['aaaaaaaa-1', 'aaaaaaab-1', 'aaaaaaac-1']

function matrixStore(): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>()
  group(entries, '', { 'encoding-type': 'anndata', 'encoding-version': '0.1.0' })
  group(entries, 'X', { 'encoding-type': 'csr_matrix', shape: [3, 4] })
  array(entries, 'X/indptr', '<i8', [0, 2, 3, 5])
  array(entries, 'X/indices', '<i8', [0, 2, 1, 0, 3])
  array(entries, 'X/data', '<i4', [1, 2, 5, 3, 4])
  group(entries, 'obs', {
    _index: 'barcode',
    'column-order': [
      'cell_id',
      'filtered',
      'leiden_res_1.0',
      'centroid_column',
      'centroid_row',
      'cell_area',
      'transcript_counts',
      'azimuth_broad',
    ],
    'encoding-type': 'dataframe',
  })
  strings(entries, 'obs/barcode', BARCODES)
  array(entries, 'obs/cell_id', '<i8', [4294967297, 4294967298, 4294967299])
  array(entries, 'obs/filtered', '|b1', [1, 1, 0])
  categorical(entries, 'obs/leiden_res_1.0', [0, 1, 0], ['0', '1'])
  array(entries, 'obs/centroid_column', '<f4', [10, 30, 200])
  array(entries, 'obs/centroid_row', '<f4', [10, 10, 200])
  array(entries, 'obs/cell_area', '<f4', [50, 60, 70])
  array(entries, 'obs/transcript_counts', '<i8', [3, 5, 7])
  // Atera stores category colours as 0xRRGGBBAA integers.
  categorical(entries, 'obs/azimuth_broad', [1, 0, 1], ['Endothelial cell', 'Fibroblast'])
  array(entries, 'obs/azimuth_broad/color', '<i4', [0x008456ff, 0x8e00f8ff])
  group(entries, 'obsm', { 'encoding-type': 'dict' })
  array(entries, 'obsm/X_umap', '<f4', [1, 2, 3, 4, 5, 6], [3, 2])
  group(entries, 'var', {
    _index: 'feature_id',
    'column-order': ['feature_name', 'feature_id', 'feature_type', 'de_c0_logfc'],
    'encoding-type': 'dataframe',
  })
  strings(entries, 'var/feature_id', ['ENSG1', 'ENSG2', 'ENSG3', 'NC1'])
  strings(entries, 'var/feature_name', ['GENEA', 'GENEB', 'GENEC', 'NegControlProbe_1'])
  categorical(
    entries,
    'var/feature_type',
    [0, 0, 0, 1],
    ['Gene Expression', 'Negative Control Probe'],
  )
  array(entries, 'var/de_c0_logfc', '<f4', [0, 0, 0, 0])
  return entries
}

// One column per matrix feature, unless `indptr` says otherwise.
function cscStore(indptr = [0, 2, 3, 4, 5]): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>()
  group(entries, '', { 'encoding-type': 'anndata' })
  group(entries, 'X', { 'encoding-type': 'csc_matrix', shape: [3, indptr.length - 1] })
  array(entries, 'X/indptr', '<i8', indptr)
  array(entries, 'X/indices', '<i8', [0, 2, 1, 0, 2])
  array(entries, 'X/data', '<i4', [1, 3, 5, 2, 4])
  return entries
}

function cellsStore(): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>()
  group(entries, '', {
    name: 'CellSegmentationDataset',
    segmentation_methods: ['Boundary stain', 'Interior stain'],
  })
  array(entries, 'bboxes', '<f4', [5, 5, 15, 15, 25, 5, 35, 15, 195, 195, 205, 205])
  // Column-chunked like the real file: one chunk per summary column.
  const summary = [
    [10, 30, 200],
    [10, 10, 200],
    [50, 60, 70],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [1, 2, 1],
  ]
  entries.set('cell_summary/.zarray', json(v2Array('<f8', [3, 8], [3, 1])))
  entries.set(
    'cell_summary/.zattrs',
    json({
      column_names: [
        'cell_centroid_x',
        'cell_centroid_y',
        'cell_area',
        'nucleus_centroid_x',
        'nucleus_centroid_y',
        'nucleus_area',
        'z_level',
        'nucleus_count',
      ],
    }),
  )
  summary.forEach((column, index) => {
    entries.set(`cell_summary/0.${index}`, typed('<f8', column))
  })
  array(entries, 'polygon_sets/1/method', '<u4', [0, 1, 0])
  const triangle = [0, 0, 255, 0, 255, 255]

  group(entries, 'gridded_polygon_sets/1', {
    grid_size: [500],
    grid_keys: [[[0, 0]]],
    grid_number_objects: [[3]],
  })
  array(entries, 'gridded_polygon_sets/1/0/0,0/cell_index', '<u4', [0, 1, 2])
  array(entries, 'gridded_polygon_sets/1/0/0,0/num_vertices', '<i4', [3, 3, 3])
  array(entries, 'gridded_polygon_sets/1/0/0,0/relative_vertices', '|u1', [
    ...triangle,
    ...triangle,
    ...triangle,
  ])
  // Cell 1 has two nuclei.
  group(entries, 'gridded_polygon_sets/0', {
    grid_size: [500],
    grid_keys: [[[0, 0]]],
    grid_number_objects: [[3]],
  })
  array(entries, 'gridded_polygon_sets/0/0/0,0/cell_index', '<u4', [0, 1, 1])
  array(entries, 'gridded_polygon_sets/0/0/0,0/num_vertices', '<i4', [3, 3, 3])
  array(entries, 'gridded_polygon_sets/0/0/0,0/relative_vertices', '|u1', [
    ...triangle,
    ...triangle,
    ...triangle,
  ])
  return entries
}

function createDataset(
  options: {
    // `null` serves no experiment.spatial.
    readonly experiment?: unknown
    readonly files?: ConstructorParameters<typeof AteraDataset>[0]['files']
    readonly absent?: ConstructorParameters<typeof AteraDataset>[0]['absent']
    readonly openImage?: ConstructorParameters<typeof AteraDataset>[0]['openImage']
    // Store reads under this prefix fail as a dropped connection while `on`.
    readonly failing?: { on: boolean; readonly prefix: string }
    // Keys under this prefix are not in the stores.
    readonly missingPrefix?: string
  } = {},
) {
  const stores = new Map<string, Map<string, Uint8Array>>([
    [`${BASE_URL}/cell_feature_matrix.zarr.zip`, matrixStore()],
    [`${BASE_URL}/matrices/csc.zarr.zip`, cscStore()],
    // Three columns for the matrix's four features.
    [`${BASE_URL}/matrices/csc-short.zarr.zip`, cscStore([0, 2, 3, 4])],
    [`${BASE_URL}/cells.zarr.zip`, cellsStore()],
  ])
  const requestedKeys: string[] = []
  const openZipStore = vi.fn(async (url: string): Promise<AteraZipStore> => {
    const entries = stores.get(url)

    if (entries === undefined) {
      throw new Error(`No fixture for ${url}`)
    }

    return {
      entryNames: [...entries.keys()],
      store: {
        get: async (key: string) => {
          requestedKeys.push(`${url.split('/').pop()}:${key}`)

          if (
            options.failing?.on === true &&
            key.replace(/^\//, '').startsWith(options.failing.prefix)
          ) {
            throw new TypeError('Failed to fetch')
          }

          if (
            options.missingPrefix !== undefined &&
            key.replace(/^\//, '').startsWith(options.missingPrefix)
          ) {
            return undefined
          }

          return entries.get(key.replace(/^\//, ''))
        },
      },
    }
  })
  const fetcher = vi.fn(async (input: RequestInfo | URL) =>
    String(input) === `${BASE_URL}/experiment.spatial` && options.experiment !== null
      ? Response.json(
          options.experiment ?? {
            pixel_size: 0.2125,
            images: { morphology_2d_filepath: 'morphology_2d/ch0000_dapi.ome.tif' },
            explorer_files: {
              cell_feature_viz_zarr_filepath: 'matrices/csc.zarr.zip',
            },
          },
        )
      : new Response(null, { status: 404 }),
  ) as unknown as typeof fetch
  const dataset = new AteraDataset({
    baseUrl: `${BASE_URL}/`,
    fetcher,
    openZipStore,
    ...(options.files === undefined ? {} : { files: options.files }),
    ...(options.absent === undefined ? {} : { absent: options.absent }),
    ...(options.openImage === undefined ? {} : { openImage: options.openImage }),
  })

  return { dataset, fetcher, openZipStore, requestedKeys }
}

describe('AteraDataset', () => {
  it('builds the overview from matrix obs and cells.zarr.zip details', async () => {
    const { dataset } = createDataset()

    const overview = await dataset.overview()

    expect(overview).toHaveLength(3)
    expect(overview[1]).toMatchObject({
      cellId: 'aaaaaaab-1',
      position: { x: 30, y: 10 },
      transcriptCount: 5,
      cellArea: 60,
      nucleusCount: 2,
      segmentationMethod: 'Interior stain',
    })
  })

  it('leaves out the cell details a run does not have', async () => {
    const withoutMethods = createDataset({
      missingPrefix: 'polygon_sets/1/method',
    }).dataset
    const withoutSummary = createDataset({ missingPrefix: 'cell_summary' }).dataset

    const methodless = (await withoutMethods.overview())[1]
    expect(methodless).toMatchObject({ nucleusCount: 2 })
    expect(methodless).not.toHaveProperty('segmentationMethod')
    const summaryless = (await withoutSummary.overview())[1]
    expect(summaryless).toMatchObject({ segmentationMethod: 'Interior stain' })
    expect(summaryless).not.toHaveProperty('nucleusCount')
  })

  it('builds the overview without details when cells.zarr.zip does not open', async () => {
    const { dataset } = createDataset({
      files: { cells: 'https://data.example.test/elsewhere/cells.zarr.zip' },
    })

    const overview = await dataset.overview()

    expect(overview[1]).toMatchObject({ cellId: 'aaaaaaab-1', transcriptCount: 5 })
    expect(overview[1]).not.toHaveProperty('nucleusCount')
  })

  // A zip lists every entry, so a failed read is not a missing array, and is
  // made again rather than leaving the details out for the session.
  it.each(['polygon_sets/1/method', 'cell_summary'])(
    'fails the overview on a failed read of %s, and reads it again',
    async (prefix) => {
      const failing = { on: true, prefix }
      const { dataset } = createDataset({ failing })

      await expect(dataset.overview()).rejects.toThrow('Failed to fetch')

      failing.on = false
      await expect(dataset.overview()).resolves.toContainEqual(
        expect.objectContaining({
          cellId: 'aaaaaaab-1',
          nucleusCount: 2,
          segmentationMethod: 'Interior stain',
        }),
      )
    },
  )

  it('opens only the matrix metadata the viewer reads', async () => {
    const { dataset, requestedKeys } = createDataset()

    await dataset.overview()

    expect(requestedKeys).toContain(
      'cell_feature_matrix.zarr.zip:/var/feature_name/.zarray',
    )
    expect(requestedKeys.some((key) => key.includes('de_c0_logfc'))).toBe(false)
  })

  it('offers gene features only and reads annotations, tracks, and embeddings', async () => {
    const { dataset } = createDataset()

    await expect(dataset.genePanel()).resolves.toEqual(['GENEA', 'GENEB', 'GENEC'])
    await expect(dataset.annotationGroups()).resolves.toEqual([
      expect.objectContaining({ label: 'leiden_res_1.0', groupCount: 2 }),
      expect.objectContaining({ label: 'azimuth_broad', groupCount: 2 }),
    ])
    // Azimuth classes keep the colours Atera stores; Leiden has none.
    const annotations = await dataset.annotations()
    expect(annotations.map((annotation) => [annotation.label, annotation.color])).toEqual(
      [
        ['leiden_res_1.0: 0', undefined],
        ['leiden_res_1.0: 1', undefined],
        ['azimuth_broad: Endothelial cell', '#008456'],
        ['azimuth_broad: Fibroblast', '#8e00f8'],
      ],
    )
    // Boolean columns are 0/1 tracks, as on the h5wasm backend.
    const tracks = await dataset.metadataTracks()
    expect(tracks.map((track) => [track.label, track.min, track.max])).toEqual([
      ['filtered', 0, 1],
      ['cell_area', 50, 70],
      ['transcript_counts', 3, 7],
    ])
    const embeddings = await dataset.embeddingOptions()
    expect(embeddings.map((embedding) => embedding.kind)).toEqual(['X_umap'])
  })

  it('sums selected genes from the CSC matrix located by experiment.spatial', async () => {
    const { dataset, openZipStore } = createDataset()

    const batch = await dataset.geneExpression(WHOLE_SLIDE, ['GENEA', 'GENEB'])

    expect(openZipStore).toHaveBeenCalledWith(`${BASE_URL}/matrices/csc.zarr.zip`)
    expect(batch.maxCount).toBe(5)
    expect(batch.elements.map((element) => [element.id, element.count])).toEqual([
      ['aaaaaaaa-1', 1],
      ['aaaaaaab-1', 5],
      ['aaaaaaac-1', 3],
    ])
    expect(batch.elements[2]).toMatchObject({ transcriptCount: 7, nucleusCount: 1 })
  })

  it('reads each gene in every cell for the Plots panel (plan 22-A)', async () => {
    const { dataset } = createDataset()

    await expect(dataset.geneValuesRowIds()).resolves.toEqual([
      'aaaaaaaa-1',
      'aaaaaaab-1',
      'aaaaaaac-1',
    ])
    // GENEA's two values, each with an 8-byte index and a 4-byte count.
    await expect(dataset.estimateGeneValuesRead(['GENEA', 'UNKNOWN'])).resolves.toEqual({
      kind: 'read',
      bytes: 24,
      detail: expect.stringContaining('by gene'),
    })
    const reads = await dataset.geneValues(['GENEA', 'UNKNOWN', 'NegControlProbe_1'])

    expect(
      reads.map((read) =>
        'error' in read ? read.error : [[...read.rows], [...read.values]],
      ),
    ).toEqual([
      [
        [0, 2],
        [1, 3],
      ],
      'UNKNOWN is not in the expression matrix.',
      [[2], [4]],
    ])
  })

  it('limits expression to the box and samples cells without expression', async () => {
    const { dataset } = createDataset()
    const box: BBox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(100),
      maxY: micrometers(100),
    }

    const batch = await dataset.geneExpression(box, ['GENEC'], { sampleStride: 2 })

    // Cell 0 expresses GENEC; cell 1 is the first zero cell, so it is kept.
    expect(batch.elements.map((element) => [element.id, element.count])).toEqual([
      ['aaaaaaaa-1', 2],
      ['aaaaaaab-1', 0],
    ])
    expect(batch.cellCount).toBe(2)
    // On the whole slide the sample leaves out the third cell, which a z-score
    // still counts.
    const slide = await dataset.geneExpression(WHOLE_SLIDE, ['GENEC'], {
      sampleStride: 2,
    })
    expect(slide.elements).toHaveLength(2)
    expect(slide.cellCount).toBe(3)
    await expect(dataset.geneExpression(box, ['UNKNOWN'])).resolves.toMatchObject({
      maxCount: 0,
    })
  })

  it('reads cell rows from the CSR matrix for cell details and ROI stats', async () => {
    const { dataset } = createDataset()

    const matrix = await dataset.matrix(['aaaaaaac-1'])

    expect(matrix.cells.get('aaaaaaac-1')).toEqual({
      geneNames: ['GENEA', 'NegControlProbe_1'],
      counts: [3, 4],
    })
  })

  it('reads the nucleus polygons again after a failed read, and keeps the cells', async () => {
    const failing = { on: true, prefix: 'gridded_polygon_sets/0/' }
    const { dataset } = createDataset({ failing })
    const box: BBox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(40),
      maxY: micrometers(40),
    }

    await expect(dataset.segmentationElements('cell', box)).resolves.toHaveLength(2)
    await expect(dataset.segmentationElements('nucleus', box)).rejects.toThrow(
      'Failed to fetch',
    )

    failing.on = false
    // Cell aaaaaaab-1 has two nuclei.
    await expect(dataset.segmentationElements('nucleus', box)).resolves.toHaveLength(3)
  })

  it('reports a failed read of the cell polygons as that, not as a missing set', async () => {
    const failing = { on: true, prefix: 'gridded_polygon_sets/1/' }
    const { dataset } = createDataset({ failing })
    const box: BBox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(40),
      maxY: micrometers(40),
    }

    await expect(dataset.segmentationElements('cell', box)).rejects.toThrow(
      'Failed to fetch',
    )
    failing.on = false
    await expect(dataset.segmentationElements('cell', box)).resolves.toHaveLength(2)
  })

  it('decodes cell and nucleus polygons with matrix barcodes as ids', async () => {
    const { dataset } = createDataset()
    const box: BBox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(40),
      maxY: micrometers(40),
    }

    const cells = await dataset.elements(box)
    const nuclei = await dataset.segmentationElements('nucleus', box)

    expect(cells.elements.map((element) => element.id)).toEqual([
      'aaaaaaaa-1',
      'aaaaaaab-1',
    ])
    expect(cells.elements[1]?.geometry).toEqual({
      kind: 'polygon',
      rings: [
        [
          { x: 25, y: 5 },
          { x: 35, y: 5 },
          { x: 35, y: 15 },
        ],
      ],
    })
    expect(nuclei.map((element) => element.id)).toEqual([
      'aaaaaaaa-1',
      'aaaaaaab-1',
      'aaaaaaab-1#nucleus-2',
    ])
    expect(nuclei.map((element) => element.metadata?.segmentation?.cellId)).toEqual([
      'aaaaaaaa-1',
      'aaaaaaab-1',
      'aaaaaaab-1',
    ])
    expect(cells.elements[0]?.metadata?.segmentation).toEqual({ kind: 'cell' })
  })

  it('adds counts and areas to ROI cells', async () => {
    const { dataset } = createDataset()

    const cells = await dataset.cells({
      kind: 'box',
      bbox: {
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(50),
        maxY: micrometers(50),
      },
    })

    expect(cells).toEqual([
      expect.objectContaining({
        id: 'aaaaaaaa-1',
        transcriptCount: 3,
        cellArea: 50,
        cellFeatureMatrixRow: 0,
      }),
      expect.objectContaining({ id: 'aaaaaaab-1', transcriptCount: 5 }),
    ])
  })

  it('reports Atera metadata with the experiment pixel size', async () => {
    const { dataset } = createDataset()

    const meta = await dataset.meta()

    expect(meta).toMatchObject({
      platform: 'atera',
      units: { micrometersPerPixel: 0.2125 },
      capabilities: { cellBoundaries: true },
      extent: { minX: 10, minY: 10, maxX: 200, maxY: 200 },
    })
    expect(meta.segmentations?.map((segmentation) => segmentation.kind)).toEqual([
      'cell',
      'nucleus',
    ])
    await expect(dataset.morphologyUrl()).resolves.toBe(
      `${BASE_URL}/morphology_2d/ch0000_dapi.ome.tif`,
    )
    // This experiment.spatial names no 3D stack.
    await expect(dataset.morphology3dUrl()).resolves.toBeNull()
  })

  it('lists a nucleus segmentation only when cells.zarr.zip holds one', async () => {
    const kinds = async (dataset: AteraDataset) =>
      (await dataset.meta()).segmentations?.map((segmentation) => segmentation.kind)
    const withoutNuclei = createDataset()
    const open = withoutNuclei.openZipStore.getMockImplementation()
    withoutNuclei.openZipStore.mockImplementation(async (url: string) => {
      const zip = await open!(url)
      return url.endsWith('/cells.zarr.zip')
        ? {
            ...zip,
            entryNames: zip.entryNames.filter(
              (name) => !name.startsWith('gridded_polygon_sets/0/'),
            ),
          }
        : zip
    })
    const unreadable = createDataset()
    const openReadable = unreadable.openZipStore.getMockImplementation()
    unreadable.openZipStore.mockImplementation(async (url: string) => {
      if (url.endsWith('/cells.zarr.zip')) throw new TypeError('Failed to fetch')
      return openReadable!(url)
    })

    await expect(kinds(withoutNuclei.dataset)).resolves.toEqual(['cell'])
    // Drawing them says why.
    await expect(kinds(unreadable.dataset)).resolves.toEqual(['cell', 'nucleus'])
  })

  it('opens cells.zarr.zip once for its entries and its polygons', async () => {
    const { dataset, openZipStore } = createDataset()
    const box: BBox = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(40),
      maxY: micrometers(40),
    }

    await dataset.meta()
    await dataset.segmentationElements('cell', box)

    expect(
      openZipStore.mock.calls.filter(([url]) => url.endsWith('/cells.zarr.zip')),
    ).toHaveLength(1)
  })

  it('locates the 3D DAPI stack from experiment.spatial', async () => {
    const { dataset } = createDataset({
      experiment: {
        images: {
          morphology_2d_filepath: 'morphology_2d/ch0000_dapi.ome.tif',
          morphology_3d_filepath: 'morphology_3d/ch0000_dapi_3d.ome.tif',
        },
      },
    })

    await expect(dataset.morphology3dUrl()).resolves.toBe(
      `${BASE_URL}/morphology_3d/ch0000_dapi_3d.ome.tif`,
    )
  })

  it('prefers manifest file locations over experiment.spatial', async () => {
    const { dataset } = createDataset({
      files: {
        morphology: 'https://images.example.test/he.ome.tif',
        morphology3d: 'https://images.example.test/dapi-3d.ome.tif',
      },
    })

    await expect(dataset.morphologyUrl()).resolves.toBe(
      'https://images.example.test/he.ome.tif',
    )
    await expect(dataset.morphology3dUrl()).resolves.toBe(
      'https://images.example.test/dapi-3d.ome.tif',
    )
    await expect(dataset.fileUrl('cells')).resolves.toBe(`${BASE_URL}/cells.zarr.zip`)
  })

  it('opens every morphology channel file with the manifest sidecar', async () => {
    const zchunkStoreUrl = 'https://sidecars.example.test/morphology_2d.zchunkstore'
    const loader = { url: 'image' } as unknown as ImagePyramidLoader
    const openImage = vi.fn(async () => loader)
    const { dataset } = createDataset({
      files: { morphologyZchunkstore: zchunkStoreUrl },
      openImage,
    })
    const signal = new AbortController().signal

    const image = await dataset.image()
    if (image?.kind !== 'pyramid' || image.openChannelLoader === undefined) {
      throw new Error('Expected a pyramid image with a channel opener.')
    }
    await image.openChannelLoader(`${BASE_URL}/morphology_2d/ch0001_18s.ome.tif`, signal)

    expect(openImage.mock.calls).toEqual([
      [
        `${BASE_URL}/morphology_2d/ch0000_dapi.ome.tif`,
        undefined,
        undefined,
        { zchunkStoreUrl },
      ],
      [
        `${BASE_URL}/morphology_2d/ch0001_18s.ome.tif`,
        signal,
        undefined,
        { zchunkStoreUrl },
      ],
    ])
  })

  it('opens the morphology image without a sidecar when the manifest names none', async () => {
    const loader = { url: 'image' } as unknown as ImagePyramidLoader
    const openImage = vi.fn(async () => loader)
    const { dataset } = createDataset({ openImage })

    await dataset.image()

    expect(openImage.mock.calls).toEqual([
      [`${BASE_URL}/morphology_2d/ch0000_dapi.ome.tif`, undefined, undefined, undefined],
    ])
  })

  it('uses standard names without refetching a missing experiment.spatial', async () => {
    const { dataset, fetcher } = createDataset({ experiment: null })

    await expect(dataset.fileUrl('cells')).resolves.toBe(`${BASE_URL}/cells.zarr.zip`)
    await expect(dataset.fileUrl('cscCellFeatureMatrix')).resolves.toBe(
      `${BASE_URL}/csc_cell_feature_matrix.zarr.zip`,
    )
    await dataset.fileUrl('transcripts')

    expect(fetcher).toHaveBeenCalledTimes(1)
    // A run hosted with a manifest only: nothing names an image, and the
    // default pixel size applies.
    await expect(dataset.morphologyUrl()).resolves.toBeNull()
    await expect(dataset.morphology3dUrl()).resolves.toBeNull()
    await expect(dataset.meta()).resolves.toMatchObject({
      platform: 'atera',
      units: { micrometersPerPixel: 0.2125 },
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('reads the images a manifest names without experiment.spatial', async () => {
    const { dataset } = createDataset({
      experiment: null,
      files: { morphology: 'https://images.example.test/he.ome.tif' },
    })

    await expect(dataset.morphologyUrl()).resolves.toBe(
      'https://images.example.test/he.ome.tif',
    )
    await expect(dataset.morphology3dUrl()).resolves.toBeNull()
  })

  it('does not read experiment.spatial when the manifest declares it absent', async () => {
    const { dataset, fetcher } = createDataset({ absent: ['experiment'] })

    // Its files are the standard names and it names no image.
    await expect(dataset.fileUrl('cells')).resolves.toBe(`${BASE_URL}/cells.zarr.zip`)
    await expect(dataset.morphologyUrl()).resolves.toBeNull()
    await expect(dataset.morphology3dUrl()).resolves.toBeNull()

    expect(fetcher).not.toHaveBeenCalled()
  })

  it('offers no image the manifest declares absent, whatever experiment.spatial names', async () => {
    const experiment = {
      images: {
        morphology_2d_filepath: 'morphology_2d/ch0000_dapi.ome.tif',
        morphology_3d_filepath: 'morphology_3d/ch0000_dapi_3d.ome.tif',
      },
    }
    const noImage = createDataset({ experiment, absent: ['morphology'] })
    const no3dImage = createDataset({ experiment, absent: ['morphology3d'] })

    await expect(noImage.dataset.morphologyUrl()).resolves.toBeNull()
    await expect(noImage.dataset.morphology3dUrl()).resolves.toBe(
      `${BASE_URL}/morphology_3d/ch0000_dapi_3d.ome.tif`,
    )
    await expect(no3dImage.dataset.morphology3dUrl()).resolves.toBeNull()
    await expect(no3dImage.dataset.morphologyUrl()).resolves.toBe(
      `${BASE_URL}/morphology_2d/ch0000_dapi.ome.tif`,
    )
  })

  it('reports a transcript file the manifest declares absent without opening its zip', async () => {
    const none = createDataset({ absent: ['transcripts', 'binnedTranscripts'] })

    await expect(none.dataset.transcriptCapabilities()).resolves.toEqual({
      rawParquet: false,
      nativeZarr: false,
      geneRanges: false,
      nativeZarrError:
        'The dataset manifest declares binned_transcripts.zarr.zip absent.',
      geneRangesError: 'The dataset manifest declares transcripts.zarr.zip absent.',
    })
    expect(none.openZipStore).not.toHaveBeenCalled()

    // The file still named is looked for, and only that one.
    const binnedOnly = createDataset({ absent: ['transcripts'] })
    const capabilities = await binnedOnly.dataset.transcriptCapabilities()

    expect(capabilities.geneRangesError).toBe(
      'The dataset manifest declares transcripts.zarr.zip absent.',
    )
    expect(capabilities.nativeZarrError).toBe(
      `No fixture for ${BASE_URL}/binned_transcripts.zarr.zip`,
    )
    expect(binnedOnly.openZipStore.mock.calls).toEqual([
      [`${BASE_URL}/binned_transcripts.zarr.zip`],
    ])
  })

  it('reads experiment.spatial again after a failed read', async () => {
    let failures = 1
    const fetcher = vi.fn(async () => {
      if (failures > 0) {
        failures -= 1
        throw new TypeError('Failed to fetch')
      }

      return Response.json({
        explorer_files: { cells_zarr_filepath: 'run_7/cells.zarr.zip' },
      })
    }) as unknown as typeof fetch
    const dataset = new AteraDataset({ baseUrl: BASE_URL, fetcher })

    // A network failure is not taken for a missing file, which would mean
    // standard names for the rest of the session.
    await expect(dataset.fileUrl('cells')).rejects.toThrow('Failed to fetch')
    await expect(dataset.fileUrl('cells')).resolves.toBe(
      `${BASE_URL}/run_7/cells.zarr.zip`,
    )
  })

  it('rejects a CSC matrix whose feature count differs from the matrix', async () => {
    const { dataset } = createDataset({
      experiment: {
        explorer_files: { cell_feature_viz_zarr_filepath: 'matrices/csc-short.zarr.zip' },
      },
    })

    await expect(dataset.geneExpression(WHOLE_SLIDE, ['GENEA'])).rejects.toThrow(
      'has 3 features; the cell-feature matrix has 4.',
    )
  })
})

describe('Atera run zipped whole', () => {
  afterEach(() => {
    clearZipFolders()
    vi.unstubAllGlobals()
  })

  it('opens the run from the zip, reading its files in place', async () => {
    const url = 'https://example.test/zips/run_outs.zip'
    const requests: ByteRangeRequest[] = []
    const fetcher = withZipFolders(
      byteRangeFetcher(
        new Map([
          [
            url,
            zipArchive([
              {
                name: 'run_outs/experiment.spatial',
                data: json({
                  pixel_size: 0.2125,
                  explorer_files: {
                    cell_feature_viz_zarr_filepath: 'matrices/csc.zarr.zip',
                  },
                }),
              },
              {
                name: 'run_outs/cell_feature_matrix.zarr.zip',
                data: storedZip(matrixStore()),
              },
              { name: 'run_outs/matrices/csc.zarr.zip', data: storedZip(cscStore()) },
              { name: 'run_outs/cells.zarr.zip', data: storedZip(cellsStore()) },
            ]),
          ],
        ]),
        requests,
      ),
    )
    // The zipped stores read through the page's fetch.
    vi.stubGlobal('fetch', fetcher)

    const dataset = await createSpatialDataset(url, { fetcher })

    expect(dataset).toBeInstanceOf(AteraDataset)
    const overview = await (dataset as AteraDataset).overview()

    expect(overview).toHaveLength(3)
    expect(overview[1]).toMatchObject({
      cellId: 'aaaaaaab-1',
      position: { x: 30, y: 10 },
      nucleusCount: 2,
    })
    await expect(
      (dataset as AteraDataset).geneExpression(WHOLE_SLIDE, ['GENEB']),
    ).resolves.toMatchObject({ maxCount: 5 })
    expect(new Set(requests.map((request) => request.url))).toEqual(new Set([url]))
  })
})

describe('Atera matrix metadata selection', () => {
  it('keeps X, obs, obsm, and the var columns the viewer reads', () => {
    expect(
      [
        '.zattrs',
        'X/indptr/.zarray',
        'obs/leiden_res_1.0/codes/.zarray',
        'obsm/X_umap/.zattrs',
        'var/.zattrs',
        'var/feature_name/.zarray',
        'var/feature_type/categories/.zarray',
        'var/de_leiden_res_1.0_c2_logfc/.zarray',
        'var/highly_variable/.zarray',
        'uns/.zgroup',
        'X/indptr/0',
      ].filter(isAteraTableMetadataKey),
    ).toEqual([
      '.zattrs',
      'X/indptr/.zarray',
      'obs/leiden_res_1.0/codes/.zarray',
      'obsm/X_umap/.zattrs',
      'var/.zattrs',
      'var/feature_name/.zarray',
      'var/feature_type/categories/.zarray',
    ])
  })

  it('lists arrays and groups from their metadata keys', () => {
    expect(
      zarrNodesFromMetadataKeys(['.zgroup', '.zattrs', 'obs/.zgroup', 'obs/x/.zarray']),
    ).toEqual([
      { path: '', kind: 'group' },
      { path: 'obs', kind: 'group' },
      { path: 'obs/x', kind: 'array' },
    ])
  })
})
