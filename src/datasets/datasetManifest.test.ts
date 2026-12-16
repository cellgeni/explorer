import { afterEach, describe, expect, it } from 'vitest'
import {
  DatasetManifestError,
  isDatasetManifestUrl,
  looksLikeDatasetManifest,
  manifestFileAbsent,
  manifestImageAttachment,
  manifestSegmentationSource,
  manifestZchunkStoreUrl,
  parseDatasetManifest,
} from './datasetManifest'
import {
  displayAddress,
  forgetS3Sources,
  resolveS3Address,
  setActiveS3Settings,
} from '../utils/s3Address'

const MANIFEST_URL = 'https://example.test/runs/sample-1/explorer.json'

function parse(json: unknown) {
  return parseDatasetManifest(json, MANIFEST_URL)
}

function parseError(json: unknown): string {
  try {
    parse(json)
  } catch (error) {
    expect(error).toBeInstanceOf(DatasetManifestError)
    return (error as Error).message
  }

  throw new Error('Expected the manifest to be rejected.')
}

afterEach(() => {
  forgetS3Sources()
})

describe('parseDatasetManifest from S3', () => {
  const sanger = { endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' } as const

  it('resolves files inside the bucket, and absolute S3 files with its settings', () => {
    const { url } = resolveS3Address('s3://gbmspace/run 1/explorer.json', sanger)
    const manifest = parseDatasetManifest(
      {
        version: 1,
        platform: 'xenium',
        files: {
          cells: 'cells+v2.parquet',
          transcripts: '../../shared/transcripts.parquet',
          morphology: 's3://images/he.ome.tif',
          analysis: 'https://public.example.test/analysis.zarr.zip',
        },
        defaults: { customImages: [{ url: 'post/he.ome.tif' }] },
      },
      url,
    )

    expect(manifest.rootUrl).toBe('https://gbmspace.cog.sanger.ac.uk/run%201')
    expect(manifest.files).toMatchObject({
      cells: { url: 'https://gbmspace.cog.sanger.ac.uk/run%201/cells%2Bv2.parquet' },
      transcripts: {
        url: 'https://gbmspace.cog.sanger.ac.uk/shared/transcripts.parquet',
      },
      morphology: { url: 'https://images.cog.sanger.ac.uk/he.ome.tif' },
      analysis: { url: 'https://public.example.test/analysis.zarr.zip' },
    })
    // A layer the link writes is written as its S3 address.
    expect(displayAddress(manifest.defaults?.customImages?.[0]?.url ?? '')).toBe(
      's3://gbmspace/run 1/post/he.ome.tif',
    )
  })

  it('resolves a root inside the bucket', () => {
    const { url } = resolveS3Address('s3://bucket/manifests/a/explorer.json', {
      endpoint: 'https://s3.example.test',
    })
    const manifest = parseDatasetManifest(
      { version: 1, platform: 'h5ad', root: '/data/', files: { h5ad: 'a.h5ad' } },
      url,
    )

    expect(manifest.files).toMatchObject({
      h5ad: { url: 'https://s3.example.test/bucket/data/a.h5ad' },
    })
  })

  it('reads its absolute S3 files with its own s3 settings, before any other', () => {
    setActiveS3Settings({ region: 'eu-west-2' })
    const own = {
      version: 1,
      platform: 'xenium',
      s3: { endpoint: 'https://cog.sanger.ac.uk/', style: 'virtual' },
      root: 's3://gbmspace/run/',
      files: { cells: 'cells.parquet', morphology: 's3://images/he.ome.tif' },
      defaults: { customImages: [{ url: 's3://images/post.ome.tif' }] },
    }
    const fromHttps = parse(own)

    expect(fromHttps.s3).toEqual({
      endpoint: 'https://cog.sanger.ac.uk',
      style: 'virtual',
    })
    expect(fromHttps.rootUrl).toBe('https://gbmspace.cog.sanger.ac.uk/run')
    expect(fromHttps.files).toMatchObject({
      cells: { url: 'https://gbmspace.cog.sanger.ac.uk/run/cells.parquet' },
      morphology: { url: 'https://images.cog.sanger.ac.uk/he.ome.tif' },
    })
    expect(fromHttps.defaults?.customImages?.[0]?.url).toBe(
      'https://images.cog.sanger.ac.uk/post.ome.tif',
    )

    // Opened by an S3 address read with other settings, its relative files
    // stay where it was read, and its absolute ones take its own.
    const { url } = resolveS3Address('s3://bucket/a/explorer.json', {
      endpoint: 'https://s3.example.test',
    })
    const fromS3 = parseDatasetManifest({ ...own, root: undefined }, url)

    expect(fromS3.files).toMatchObject({
      cells: { url: 'https://s3.example.test/bucket/a/cells.parquet' },
      morphology: { url: 'https://images.cog.sanger.ac.uk/he.ome.tif' },
    })
  })

  it('refuses s3 settings a link would refuse', () => {
    const manifest = (s3: unknown) => ({
      version: 1,
      platform: 'h5ad',
      s3,
      files: { h5ad: 'a.h5ad' },
    })

    expect(parseError(manifest('https://cog.sanger.ac.uk'))).toContain(
      '"s3" must be an object.',
    )
    expect(parseError(manifest({ endpoint: 'http://s3.example.test' }))).toContain(
      '"s3": The S3 endpoint http://s3.example.test is not https.',
    )
    expect(parseError(manifest({ style: 'Virtual' }))).toContain(
      '"s3.style" must be "virtual" or "path".',
    )
    expect(parseError(manifest({ bucket: 'gbmspace' }))).toContain('s3.bucket')
  })

  it('reads an S3 file of an HTTPS manifest with the link’s settings', () => {
    setActiveS3Settings({ region: 'eu-west-2' })

    expect(
      parse({ version: 1, platform: 'h5ad', files: { h5ad: 's3://bucket/a.h5ad' } })
        .files,
    ).toMatchObject({
      h5ad: { url: 'https://bucket.s3.eu-west-2.amazonaws.com/a.h5ad' },
    })
  })
})

describe('parseDatasetManifest', () => {
  it('resolves Xenium file paths against the manifest folder', () => {
    const manifest = parse({
      version: 1,
      platform: 'xenium',
      name: 'Sample 1',
      files: {
        cells: 'processed/cells_v2.parquet',
        transcripts: './transcripts.parquet',
        morphology: 'https://images.example.test/sample-1/he.ome.tif',
      },
    })

    expect(manifest).toMatchObject({
      platform: 'xenium',
      name: 'Sample 1',
      url: MANIFEST_URL,
      rootUrl: 'https://example.test/runs/sample-1',
      files: {
        cells: {
          path: 'processed/cells_v2.parquet',
          url: 'https://example.test/runs/sample-1/processed/cells_v2.parquet',
        },
        transcripts: {
          path: 'transcripts.parquet',
          url: 'https://example.test/runs/sample-1/transcripts.parquet',
        },
        morphology: {
          path: 'https://images.example.test/sample-1/he.ome.tif',
          url: 'https://images.example.test/sample-1/he.ome.tif',
        },
      },
    })
  })

  it('resolves paths against root when one is given', () => {
    const manifest = parse({
      version: 1,
      platform: 'xenium',
      root: '../shared/output-XETG',
      files: { cells: 'cells.parquet' },
    })

    expect(manifest.rootUrl).toBe('https://example.test/runs/shared/output-XETG')
    expect(manifest.platform === 'xenium' && manifest.files.cells?.url).toBe(
      'https://example.test/runs/shared/output-XETG/cells.parquet',
    )
  })

  it('resolves Atera files under their own roles', () => {
    const manifest = parse({
      version: 1,
      platform: 'atera',
      files: {
        cscCellFeatureMatrix: 'matrices/csc.zarr.zip',
        morphology: 'morphology_2d/ch0002_18s.ome.tif',
      },
    })

    expect(manifest).toMatchObject({
      platform: 'atera',
      files: {
        cscCellFeatureMatrix: {
          path: 'matrices/csc.zarr.zip',
          url: 'https://example.test/runs/sample-1/matrices/csc.zarr.zip',
        },
        morphology: {
          url: 'https://example.test/runs/sample-1/morphology_2d/ch0002_18s.ome.tif',
        },
      },
    })
    expect(
      parseError({ version: 1, platform: 'atera', files: { analysis: 'a' } }),
    ).toContain('files.analysis')
    expect(
      parseError({ version: 1, platform: 'atera', options: { binSize: 8 } }),
    ).toContain('options')
  })

  it('resolves renamed standard Visium files, such as GEO supplementary files', () => {
    const manifest = parse({
      version: 1,
      platform: 'visium',
      root: 'https://ftp.example.test/geo/GSM1/suppl/',
      files: {
        tissuePositions: 'GSM1_tissue_positions_list.csv.gz',
        scalefactors: 'GSM1_scalefactors_json.json.gz',
        filteredMatrix: 'GSM1_matrix.mtx_s1.mtx.gz',
        filteredMatrixBarcodes: 'GSM1_barcodes.tsv_s1.tsv.gz',
        filteredMatrixFeatures: 'GSM1_features.tsv_s1.tsv.gz',
        hiresImage: 'https://images.example.test/GSM1_hires.png',
        fullresImage: 'GSM1_image.ome.tif',
        clusters: 'GSM1_clusters.csv',
      },
    })

    expect(manifest).toMatchObject({
      platform: 'visium',
      rootUrl: 'https://ftp.example.test/geo/GSM1/suppl',
      files: {
        tissuePositions: {
          path: 'GSM1_tissue_positions_list.csv.gz',
          url: 'https://ftp.example.test/geo/GSM1/suppl/GSM1_tissue_positions_list.csv.gz',
        },
        filteredMatrixBarcodes: {
          url: 'https://ftp.example.test/geo/GSM1/suppl/GSM1_barcodes.tsv_s1.tsv.gz',
        },
        hiresImage: { url: 'https://images.example.test/GSM1_hires.png' },
        fullresImage: {
          url: 'https://ftp.example.test/geo/GSM1/suppl/GSM1_image.ome.tif',
        },
        clusters: { url: 'https://ftp.example.test/geo/GSM1/suppl/GSM1_clusters.csv' },
      },
    })
    expect(parseError({ version: 1, platform: 'visium', files: { bins: [] } })).toContain(
      'files.bins',
    )
    expect(
      parseError({ version: 1, platform: 'visium', options: { image: 'hires' } }),
    ).toContain('options')
  })

  it('resolves renamed MERSCOPE files, such as GEO prefixed or vpt outputs', () => {
    const manifest = parse({
      version: 1,
      platform: 'merscope',
      root: 'https://ftp.example.test/geo/GSM9/suppl/',
      files: {
        cellByGene: 'GSM9_EFE_r1_cell_by_gene.csv.gz',
        cellMetadata: 'GSM9_EFE_r1_cell_metadata.csv.gz',
        cellBoundaries: 'GSM9_EFE_r1_cell_boundaries.parquet.gz',
        detectedTranscripts: 'GSM9_EFE_r1_detected_transcripts.csv.gz',
      },
    })

    expect(manifest).toMatchObject({
      platform: 'merscope',
      files: {
        cellByGene: {
          path: 'GSM9_EFE_r1_cell_by_gene.csv.gz',
          url: 'https://ftp.example.test/geo/GSM9/suppl/GSM9_EFE_r1_cell_by_gene.csv.gz',
        },
        cellBoundaries: {
          url: 'https://ftp.example.test/geo/GSM9/suppl/GSM9_EFE_r1_cell_boundaries.parquet.gz',
        },
        detectedTranscripts: {
          url: 'https://ftp.example.test/geo/GSM9/suppl/GSM9_EFE_r1_detected_transcripts.csv.gz',
        },
      },
    })
    expect(
      parseError({
        version: 1,
        platform: 'merscope',
        files: { transcripts: 'detected_transcripts.csv' },
      }),
    ).toContain('files.transcripts')
    expect(
      parseError({ version: 1, platform: 'merscope', options: { zIndex: 3 } }),
    ).toContain('options')
  })

  it('reads a CosMx run: its two tables, other files, and pixel size', () => {
    const manifest = parse({
      version: 1,
      platform: 'cosmx',
      root: 'https://ftp.example.test/S-BSST1483/Files',
      files: {
        exprMat: 'Run5654_exprMat_file.csv',
        metadata: 'Run5654_metadata_file.csv',
        polygons: null,
      },
      options: { micronsPerPixel: 0.168 },
    })

    expect(manifest).toMatchObject({
      platform: 'cosmx',
      files: {
        exprMat: {
          path: 'Run5654_exprMat_file.csv',
          url: 'https://ftp.example.test/S-BSST1483/Files/Run5654_exprMat_file.csv',
        },
      },
      absent: ['polygons'],
      options: { micronsPerPixel: 0.168 },
    })
    expect(
      parseError({
        version: 1,
        platform: 'cosmx',
        files: { exprMat: 'Run5654_exprMat_file.csv' },
      }),
    ).toContain('"files.metadata" is required for platform "cosmx"')
    expect(
      parseError({
        version: 1,
        platform: 'cosmx',
        files: { exprMat: 'a_exprMat_file.csv', metadata: null },
      }),
    ).toContain('"files.metadata" must be a non-empty string.')
    expect(
      parseError({
        version: 1,
        platform: 'cosmx',
        files: {
          exprMat: 'a_exprMat_file.csv',
          metadata: 'a_metadata_file.csv',
          transcripts: 'a_tx_file.csv',
        },
      }),
    ).toContain('files.transcripts')
    expect(
      parseError({
        version: 1,
        platform: 'cosmx',
        files: { exprMat: 'a_exprMat_file.csv', metadata: 'a_metadata_file.csv' },
        options: { micronsPerPixel: 0 },
      }),
    ).toContain('"options.micronsPerPixel" must be a positive number.')
  })

  it('reads the segmentation an image manifest names', () => {
    expect(
      manifestSegmentationSource(
        parse({
          version: 1,
          platform: 'image',
          files: { image: 'slide.ndpi', segmentation: 'cp_masks.tif' },
        }),
      ),
    ).toEqual({
      url: 'https://example.test/runs/sample-1/cp_masks.tif',
      format: 'label-tiff',
      coordinates: 'pixels',
    })
    expect(
      manifestSegmentationSource(
        parse({
          version: 1,
          platform: 'image',
          files: { image: 'slide.ndpi', segmentation: 'https://x.test/get?id=3' },
          options: {
            segmentationFormat: 'parquet',
            segmentationCoordinates: 'micrometers',
          },
        }),
      ),
    ).toEqual({
      url: 'https://x.test/get?id=3',
      format: 'parquet',
      coordinates: 'micrometers',
    })
    expect(
      manifestSegmentationSource(
        parse({ version: 1, platform: 'image', files: { image: 'slide.ndpi' } }),
      ),
    ).toBeUndefined()
  })

  it('rejects segmentation options it cannot use', () => {
    expect(
      parseError({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ndpi', segmentation: 'cells.bin' },
      }),
    ).toContain('set "options.segmentationFormat"')
    expect(
      parseError({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ndpi', segmentation: 'cells.bin' },
        options: { segmentationFormat: 'svg' },
      }),
    ).toContain('"options.segmentationFormat" must be one of')
    expect(
      parseError({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ndpi' },
        options: { segmentationCoordinates: 'micrometers' },
      }),
    ).toContain('need "files.segmentation"')
    expect(
      parseError({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ndpi', segmentation: 'cells.wkt' },
        options: { segmentationCoordinates: 'mm' },
      }),
    ).toContain('"pixels" or "micrometers"')
  })

  it('resolves a .zchunkstore sidecar for the TIFF image', () => {
    const xenium = parse({
      version: 1,
      platform: 'xenium',
      files: { morphologyZchunkstore: 'sidecars/morphology_focus.zchunkstore' },
    })
    const atera = parse({
      version: 1,
      platform: 'atera',
      files: { morphologyZchunkstore: 'https://cdn.example.test/atera.zchunkstore' },
    })
    const image = parse({
      version: 1,
      platform: 'image',
      files: { image: 'he.ome.tif', zchunkstore: 'he.zchunkstore' },
    })

    expect(manifestZchunkStoreUrl(xenium)).toBe(
      'https://example.test/runs/sample-1/sidecars/morphology_focus.zchunkstore',
    )
    expect(manifestZchunkStoreUrl(atera)).toBe(
      'https://cdn.example.test/atera.zchunkstore',
    )
    expect(manifestZchunkStoreUrl(image)).toBe(
      'https://example.test/runs/sample-1/he.zchunkstore',
    )
    expect(
      manifestZchunkStoreUrl(
        parse({ version: 1, platform: 'image', files: { image: 'he.ome.tif' } }),
      ),
    ).toBeUndefined()
    expect(manifestZchunkStoreUrl(undefined)).toBeUndefined()
    expect(
      parseError({
        version: 1,
        platform: 'image',
        files: { image: 'he.ome.zarr', zchunkstore: 'he.zchunkstore' },
      }),
    ).toContain('"files.zchunkstore" is only for TIFF images')
    expect(
      parseError({
        version: 1,
        platform: 'h5ad',
        files: { h5ad: 'a.h5ad', zchunkstore: 'a.zchunkstore' },
      }),
    ).toContain('files.zchunkstore')
  })

  it('pairs an H5AD table with an image and labels', () => {
    const manifest = parse({
      version: 1,
      platform: 'h5ad',
      root: 'https://bucket.example.test/SPCOX/',
      files: {
        h5ad: 'SPCOX-Sham-A-anndata.zarr',
        image: 'SPCOX-Sham-A-raw.zarr/',
        labels: 'SPCOX-Sham-A-label.zarr',
      },
      options: { coordinates: 'image-pixels', labelColumn: 'cell_labels' },
    })

    expect(manifest).toMatchObject({
      files: {
        h5ad: { url: 'https://bucket.example.test/SPCOX/SPCOX-Sham-A-anndata.zarr' },
        image: { path: 'SPCOX-Sham-A-raw.zarr' },
      },
      options: { coordinates: 'image-pixels', labelColumn: 'cell_labels' },
    })
    expect(manifestImageAttachment(manifest)).toEqual({
      path: 'SPCOX-Sham-A-raw.zarr',
      url: 'https://bucket.example.test/SPCOX/SPCOX-Sham-A-raw.zarr',
      coordinates: 'image-pixels',
      labels: {
        path: 'SPCOX-Sham-A-label.zarr',
        url: 'https://bucket.example.test/SPCOX/SPCOX-Sham-A-label.zarr',
      },
      labelColumn: 'cell_labels',
    })
    expect(
      manifestImageAttachment(
        parse({
          version: 1,
          platform: 'h5ad',
          files: { h5ad: 'a.h5ad', image: 'a.ome.tif' },
        }),
      ),
    ).toMatchObject({ coordinates: 'micrometers' })
    // Labels without an image: polygons in micrometres, or a mask that places
    // itself.
    const labelsOnly = parse({
      version: 1,
      platform: 'h5ad',
      files: { h5ad: 'a.h5ad', labels: 'outs/cell_boundaries.parquet' },
      options: { coordinates: 'micrometers', labelColumn: 'cell_id' },
    })
    expect(labelsOnly.files).toEqual({
      h5ad: expect.objectContaining({ path: 'a.h5ad' }),
      labels: expect.objectContaining({ path: 'outs/cell_boundaries.parquet' }),
    })
    expect(labelsOnly).toHaveProperty('options', {
      coordinates: 'micrometers',
      labelColumn: 'cell_id',
    })
    const labelsAttachment = manifestImageAttachment(labelsOnly)
    expect(labelsAttachment).toMatchObject({
      coordinates: 'micrometers',
      labels: { path: 'outs/cell_boundaries.parquet' },
      labelColumn: 'cell_id',
    })
    expect(labelsAttachment).not.toHaveProperty('url')
    expect(labelsAttachment).not.toHaveProperty('path')
    // Polygons, with their format and units.
    const polygons = parse({
      version: 1,
      platform: 'h5ad',
      files: { h5ad: 'a.h5ad', image: 'a.ome.tif', labels: 'cells' },
      options: { labelsFormat: 'parquet', labelsCoordinates: 'micrometers' },
    })
    expect(polygons).toHaveProperty('options', {
      labelsFormat: 'parquet',
      labelsCoordinates: 'micrometers',
    })
    expect(manifestImageAttachment(polygons)).toMatchObject({
      labels: { path: 'cells' },
      labelsFormat: 'parquet',
      labelsCoordinates: 'micrometers',
    })
    expect(
      manifestImageAttachment(
        parse({ version: 1, platform: 'h5ad', files: { h5ad: 'a.h5ad' } }),
      ),
    ).toBeUndefined()

    const h5ad = (files: object, options?: object) =>
      parseError({
        version: 1,
        platform: 'h5ad',
        files: { h5ad: 'a.h5ad', ...files },
        ...(options === undefined ? {} : { options }),
      })
    expect(h5ad({}, { coordinates: 'image-pixels' })).toBe(
      'explorer.json: "options.coordinates" needs "files.image".',
    )
    expect(h5ad({ labels: 'a.parquet' }, { labelsCoordinates: 'image-pixels' })).toBe(
      'explorer.json: "options.labelsCoordinates" needs "files.image".',
    )
    expect(h5ad({ image: 'a.zarr' }, { coordinates: 'pixels' })).toBe(
      'explorer.json: "options.coordinates" must be one of "micrometers", "image-pixels".',
    )
    expect(h5ad({ image: 'a.zarr' }, { labelColumn: 'cell_labels' })).toBe(
      'explorer.json: "options.labelColumn" needs "files.labels".',
    )
    expect(h5ad({ image: 'a.zarr' }, { labelsFormat: 'parquet' })).toBe(
      'explorer.json: "options.labelsFormat" needs "files.labels".',
    )
    expect(
      h5ad({ image: 'a.zarr', labels: 'a.parquet' }, { labelsCoordinates: 'pixels' }),
    ).toBe(
      'explorer.json: "options.labelsCoordinates" must be one of "micrometers", "image-pixels".',
    )
    expect(h5ad({ image: 'a.zarr' }, { table: 'x' })).toContain(
      'unknown field "options.table"',
    )
  })

  it('names the obsm key that holds an H5AD table’s coordinates', () => {
    expect(
      parse({
        version: 1,
        platform: 'h5ad',
        files: { h5ad: 'a.h5ad' },
        options: { coordinateKey: 'spatial_aligned' },
      }),
    ).toHaveProperty('options', { coordinateKey: 'spatial_aligned' })
    expect(
      parseError({
        version: 1,
        platform: 'h5ad',
        files: { h5ad: 'a.h5ad' },
        options: { coordinateKey: ' ' },
      }),
    ).toBe('explorer.json: "options.coordinateKey" must be a non-empty string.')
  })

  it('accepts a manifest without files for platforms with standard names', () => {
    expect(parse({ version: 1, platform: 'xenium' })).toMatchObject({
      platform: 'xenium',
      files: {},
    })
  })

  it('requires a supported version and platform', () => {
    expect(parseError({ platform: 'xenium' })).toBe(
      'explorer.json: "version" is required; use 1.',
    )
    expect(parseError({ version: 2, platform: 'xenium' })).toContain(
      '"version" 2 is not supported',
    )
    expect(parseError({ version: 1, platform: 'merfish' })).toContain(
      '"platform" must be one of "xenium", "atera", "visium", "visium-hd", "merscope", "cosmx", "h5ad", "spatialdata", "image"',
    )
    expect(parseError([])).toBe('explorer.json: expected a JSON object.')
  })

  it('names unknown fields and lists the expected ones', () => {
    const message = parseError({
      version: 1,
      platform: 'xenium',
      files: { cell: 'cells.parquet' },
    })

    expect(message).toContain('unknown field "files.cell"')
    expect(message).toContain('cells, cellBoundaries, nucleusBoundaries, transcripts')
    expect(parseError({ version: 1, platform: 'xenium', colour: 'red' })).toContain(
      'unknown field "colour"',
    )
  })

  it('declares optional files absent with null', () => {
    const xenium = parse({
      version: 1,
      platform: 'xenium',
      files: { nucleusBoundaries: null, morphologyZchunkstore: null, cells: 'c.parquet' },
    })
    expect(xenium).toMatchObject({
      files: { cells: { path: 'c.parquet' } },
      absent: ['nucleusBoundaries', 'morphologyZchunkstore'],
    })
    expect(xenium.platform === 'xenium' && 'nucleusBoundaries' in xenium.files).toBe(
      false,
    )
    expect(manifestFileAbsent(xenium, 'nucleusBoundaries')).toBe(true)
    expect(manifestFileAbsent(xenium, 'cellBoundaries')).toBe(false)

    expect(
      parse({ version: 1, platform: 'atera', files: { morphology3d: null } }),
    ).toMatchObject({ absent: ['morphology3d'] })
    expect(
      parse({ version: 1, platform: 'visium', files: { lowresImage: null, pca: null } }),
    ).toMatchObject({ absent: ['lowresImage', 'pca'] })
    expect(
      parse({
        version: 1,
        platform: 'merscope',
        files: { detectedTranscripts: null, vzg: null },
      }),
    ).toMatchObject({ absent: ['detectedTranscripts', 'vzg'] })
    // Nothing declared, nothing recorded.
    expect(parse({ version: 1, platform: 'xenium' })).not.toHaveProperty('absent')
    // No segmented outputs: none are looked for, as with an empty object.
    expect(
      parse({ version: 1, platform: 'visium-hd', files: { segmentedOutputs: null } }),
    ).toMatchObject({ segmentedOutputs: {} })
  })

  it('keeps null off the files a dataset needs', () => {
    expect(parseError({ version: 1, platform: 'xenium', files: { cells: null } })).toBe(
      'explorer.json: "files.cells" cannot be null: platform "xenium" needs it. Leave it out to use the standard name.',
    )
    expect(
      parseError({ version: 1, platform: 'visium', files: { scalefactors: null } }),
    ).toContain('"files.scalefactors" cannot be null')
    expect(
      parseError({
        version: 1,
        platform: 'xenium',
        files: { cellFeatureMatrix: null, cellFeatureMatrixH5: null },
      }),
    ).toContain(
      '"files.cellFeatureMatrix" and "files.cellFeatureMatrixH5" cannot both be null',
    )
    expect(
      parseError({
        version: 1,
        platform: 'xenium',
        files: { genePanel: null, transcriptsZarr: null, cellFeatureMatrixH5: null },
      }),
    ).toContain(
      '"files.genePanel", "files.transcriptsZarr" and "files.cellFeatureMatrixH5" cannot all be null',
    )
  })

  // A deposit of the Parquet files, the H5 matrix and the image, as on BIA.
  it('reads a Xenium run from cell_feature_matrix.h5 alone', () => {
    expect(
      parse({
        version: 1,
        platform: 'xenium',
        files: {
          genePanel: null,
          transcriptsZarr: null,
          cellFeatureMatrix: null,
          cellFeatureMatrixH5: 'run_cell_feature_matrix.h5',
        },
      }),
    ).toMatchObject({
      absent: ['genePanel', 'transcriptsZarr', 'cellFeatureMatrix'],
    })
  })

  it('names a newer version before its unknown fields (EXP-215)', () => {
    expect(
      parseError({ version: 2, platform: 'xenium', projections: { umap: 'umap.csv' } }),
    ).toContain('"version" 2 is not supported; this viewer reads version 1.')
  })

  it('rejects non-string and non-http paths', () => {
    expect(
      parseError({ version: 1, platform: 'xenium', files: { cells: 42 } }),
    ).toContain('"files.cells" must be a non-empty string')
    expect(
      parseError({
        version: 1,
        platform: 'xenium',
        files: { cells: 'gs://bucket/cells.parquet' },
      }),
    ).toContain('"files.cells" must be a relative path, an http(s) URL or an S3 address')
    expect(
      parseError({
        version: 1,
        platform: 'xenium',
        files: { cells: 's3://bucket/cells.parquet?partNumber=2' },
      }),
    ).toContain(
      '"files.cells": s3://bucket/cells.parquet?partNumber=2 has a query or fragment other than one versionId',
    )
  })

  it('checks paths as URLs, not as text (EXP-211)', () => {
    const xenium = (cells: string) => ({
      version: 1,
      platform: 'xenium',
      files: { cells },
    })
    const cellsUrl = (cells: string) => {
      const manifest = parse(xenium(cells))
      return manifest.platform === 'xenium' ? manifest.files.cells?.url : undefined
    }

    // Without its "./", "run:1" would read as a scheme.
    expect(cellsUrl('./run:1/cells.parquet')).toBe(
      'https://example.test/runs/sample-1/run:1/cells.parquet',
    )
    // The URL parser drops tabs and line breaks, which would make these
    // data: and javascript: URLs.
    for (const cells of ['da\tta:text/plain,a', 'java\nscript:alert(1)', 'a\u0001b']) {
      expect(parseError(xenium(cells))).toContain(
        '"files.cells" must not contain control characters',
      )
    }
    for (const cells of [
      'https://exa mple.test/cells.parquet',
      '//host:abc/cells.parquet',
    ]) {
      expect(parseError(xenium(cells))).toContain(
        '"files.cells" is not a valid URL or path',
      )
    }
    expect(
      parseError({ version: 1, platform: 'xenium', root: 'https://exa mple.test/run' }),
    ).toContain('"root" is not a valid URL or path')
  })

  it('resolves files inside a root with a query, keeping the query (EXP-212)', () => {
    const manifest = parse({
      version: 1,
      platform: 'xenium',
      root: 'https://other.test/bucket/run-7?token=abc',
      files: { cells: 'cells.parquet', transcripts: 'https://cdn.test/t.parquet' },
    })

    expect(manifest.platform === 'xenium' && manifest.files).toMatchObject({
      cells: { url: 'https://other.test/bucket/run-7/cells.parquet?token=abc' },
      transcripts: { url: 'https://cdn.test/t.parquet' },
    })
  })

  // Detection reads explorer.json with the folder's query, as for every
  // file; the manifest's folder dropped it (EXP-235).
  it('keeps the query of a manifest read with one on the files it resolves', () => {
    const signedManifestUrl =
      'https://acct.blob.core.windows.net/c/xenium/explorer.json?sv=2024&sig=abc'
    const inFolder = parseDatasetManifest(
      { version: 1, platform: 'xenium', files: { cells: 'cells.parquet' } },
      signedManifestUrl,
    )
    const underRoot = parseDatasetManifest(
      { version: 1, platform: 'xenium', root: 'outs', files: { cells: 'cells.parquet' } },
      signedManifestUrl,
    )

    expect(inFolder.rootUrl).toBe(
      'https://acct.blob.core.windows.net/c/xenium?sv=2024&sig=abc',
    )
    expect(inFolder.platform === 'xenium' && inFolder.files.cells?.url).toBe(
      'https://acct.blob.core.windows.net/c/xenium/cells.parquet?sv=2024&sig=abc',
    )
    expect(underRoot.platform === 'xenium' && underRoot.files.cells?.url).toBe(
      'https://acct.blob.core.windows.net/c/xenium/outs/cells.parquet?sv=2024&sig=abc',
    )
  })

  it('requires the source file for single-file platforms', () => {
    expect(parseError({ version: 1, platform: 'h5ad' })).toContain(
      '"files.h5ad" is required for platform "h5ad"',
    )
    expect(parseError({ version: 1, platform: 'spatialdata', files: {} })).toContain(
      '"files.store" is required',
    )
    expect(
      parse({ version: 1, platform: 'image', files: { image: 'he.ome.tif' } }),
    ).toMatchObject({
      platform: 'image',
      files: { image: { url: 'https://example.test/runs/sample-1/he.ome.tif' } },
    })
  })

  it('reads SpatialData options and rejects options elsewhere', () => {
    expect(
      parse({
        version: 1,
        platform: 'spatialdata',
        files: { store: 'sample.zarr' },
        options: {
          table: 'table_nuclei',
          coordinateSystem: 'global',
          image: 'he',
          micrometersPerUnit: 0.2125,
          cellShapes: 'cell_shapes_expanded',
        },
      }),
    ).toMatchObject({
      files: { store: { url: 'https://example.test/runs/sample-1/sample.zarr' } },
      options: {
        table: 'table_nuclei',
        coordinateSystem: 'global',
        image: 'he',
        micrometersPerUnit: 0.2125,
        cellShapes: 'cell_shapes_expanded',
      },
    })
    expect(
      parseError({
        version: 1,
        platform: 'spatialdata',
        files: { store: 'sample.zarr' },
        options: { micrometersPerUnit: 0 },
      }),
    ).toContain('"options.micrometersPerUnit" must be a positive number')
    expect(
      parseError({ version: 1, platform: 'xenium', options: { binSize: 8 } }),
    ).toContain('"options" is not used for platform "xenium"')
  })

  it('reads Visium HD bins, segmented outputs, and the starting bin size', () => {
    const manifest = parse({
      version: 1,
      platform: 'visium-hd',
      files: {
        bins: [
          { size: 16, path: 'bins/016' },
          { size: 8, path: 'bins/008', filteredMatrix: 'matrices/008.h5' },
        ],
        featureSlice: 'slices/feature_slice.h5',
        segmentedOutputs: { cellSegmentations: 'cells.geojson' },
      },
      options: { binSize: 8 },
    })

    expect(manifest).toMatchObject({
      platform: 'visium-hd',
      bins: [
        { size: 16, path: 'bins/016' },
        { size: 8, path: 'bins/008', filteredMatrix: 'matrices/008.h5' },
      ],
      files: { featureSlice: { path: 'slices/feature_slice.h5' } },
      segmentedOutputs: { cellSegmentations: 'cells.geojson' },
      options: { binSize: 8 },
    })
  })

  it('validates Visium HD bins', () => {
    const visium = (files: unknown, options?: unknown) =>
      parseError({ version: 1, platform: 'visium-hd', files, options })

    expect(visium({ bins: [] })).toContain('"files.bins" must be a non-empty array')
    expect(visium({ bins: [{ size: 4, path: 'x' }] })).toContain(
      '"files.bins[0].size" must be one of 2, 8, 16',
    )
    expect(visium({ bins: [{ size: 8 }] })).toContain('"files.bins[0].path" is required')
    expect(
      visium({
        bins: [
          { size: 8, path: 'a' },
          { size: 8, path: 'b' },
        ],
      }),
    ).toContain('lists the 8 µm bin more than once')
    expect(visium({ bins: [{ size: 8, path: 'a' }] }, { binSize: 16 })).toContain(
      '"options.binSize" 16 is not one of the listed bins',
    )
    expect(visium({ segmentedOutputs: { cells: 'x.geojson' } })).toContain(
      'unknown field "files.segmentedOutputs.cells"',
    )
  })

  it('reads display defaults and checks their types', () => {
    expect(
      parse({
        version: 1,
        platform: 'xenium',
        defaults: {
          genes: [' EPCAM ', 'PTPRC'],
          colorCellsBy: 'cell-area',
          cellBoundaries: false,
          imageOpacity: 0.6,
          cellPointScale: 4,
          channels: ['DAPI'],
          transcripts: true,
          provisionalContrast: true,
          geneRange: [null, 40],
          imageView: '3d',
          imageRendering: ' translucent ',
          cellView: '3d',
          annotationSet: 'Cell type',
          view: { center: [1200, 850.5], zoom: -1.5 },
        },
      }).defaults,
    ).toEqual({
      annotationSet: 'Cell type',
      view: { center: [1200, 850.5], zoom: -1.5 },
      genes: ['EPCAM', 'PTPRC'],
      colorCellsBy: 'cell-area',
      cellBoundaries: false,
      imageOpacity: 0.6,
      cellPointScale: 4,
      channels: ['DAPI'],
      transcripts: true,
      provisionalContrast: true,
      geneRange: [null, 40],
      imageView: '3d',
      imageRendering: 'translucent',
      cellView: '3d',
    })

    const defaults = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', defaults: value })

    expect(defaults({ genes: 'EPCAM' })).toContain(
      '"defaults.genes" must be an array of non-empty strings',
    )
    expect(defaults({ imageOpacity: 1.5 })).toContain(
      '"defaults.imageOpacity" must be a number from 0 to 1',
    )
    expect(defaults({ cellPointScale: 0 })).toContain(
      '"defaults.cellPointScale" must be a number above 0',
    )
    expect(defaults({ cellBoundaries: 'yes' })).toContain(
      '"defaults.cellBoundaries" must be true or false',
    )
    expect(defaults({ provisionalContrast: 1 })).toContain(
      '"defaults.provisionalContrast" must be true or false',
    )
    expect(defaults({ imageView: true })).toContain(
      '"defaults.imageView" must be a non-empty string',
    )
    expect(defaults({ view: [0, 0, 1] })).toContain(
      '"defaults.view" must be an object with "center" and "zoom"',
    )
    expect(defaults({ view: { center: [0], zoom: 1 } })).toContain(
      '"defaults.view.center" must be [x, y], two finite numbers',
    )
    expect(defaults({ view: { center: [0, 0] } })).toContain(
      '"defaults.view.zoom" must be a finite number',
    )
    expect(defaults({ view: { center: [0, 0], zoom: 1, rotation: 0 } })).toContain(
      'unknown field "defaults.view.rotation"',
    )
    for (const geneRange of [
      [10, 2],
      [5, 5],
      [0],
      [0, 10, 20],
      '0,10',
      [0, '10'],
      [0, 'p0'],
      [0, 'p101'],
      [0, 'P95'],
      ['p5', 10],
      // The Auto bottom is 0.
      [null, 0],
      [null, -3],
    ]) {
      expect(defaults({ geneRange })).toContain(
        '"defaults.geneRange" must be [min, max]: numbers, or null for an Auto end, with max above min (above 0 when min is null). max may also be a percentile',
      )
    }
    expect(
      parse({ version: 1, platform: 'xenium', defaults: { geneRange: [null, 'p95'] } })
        .defaults,
    ).toEqual({ geneRange: [null, 'p95'] })
    expect(defaults({ zoom: 2 })).toContain('unknown field "defaults.zoom"')
  })

  it('reads custom image layers, resolving their paths like files', () => {
    expect(
      parse({
        version: 1,
        platform: 'xenium',
        root: 'https://data.example.test/run-7/',
        defaults: {
          customImages: [
            { url: 'post-xenium/he_registered.ome.tif' },
            { url: ' https://cdn.example.test/if.zarr ', opacity: 0.6 },
          ],
        },
      }).defaults,
    ).toEqual({
      customImages: [
        {
          path: 'post-xenium/he_registered.ome.tif',
          url: 'https://data.example.test/run-7/post-xenium/he_registered.ome.tif',
        },
        {
          path: 'https://cdn.example.test/if.zarr',
          url: 'https://cdn.example.test/if.zarr',
          opacity: 0.6,
        },
      ],
    })
    // Without a root, paths are the manifest folder's.
    expect(
      parse({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ome.tif' },
        defaults: { customImages: [{ url: 'he.ome.tif' }] },
      }).defaults?.customImages?.[0]?.url,
    ).toBe('https://example.test/runs/sample-1/he.ome.tif')

    const customImages = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', defaults: { customImages: value } })

    expect(customImages('he.ome.tif')).toContain(
      '"defaults.customImages" must be an array of objects with a "url"',
    )
    expect(customImages(['he.ome.tif'])).toContain(
      '"defaults.customImages[0]" must be an object with a "url"',
    )
    expect(customImages([{ opacity: 0.5 }])).toContain(
      '"defaults.customImages[0].url" is required',
    )
    expect(customImages([{ url: 'gs://bucket/he.ome.tif' }])).toContain(
      '"defaults.customImages[0].url" must be a relative path, an http(s) URL or an S3 address',
    )
    expect(customImages([{ url: 'he.ome.tif', opacity: 2 }])).toContain(
      '"defaults.customImages[0].opacity" must be a number from 0 to 1',
    )
    expect(customImages([{ url: 'he.ome.tif', name: 'H&E' }])).toContain(
      'unknown field "defaults.customImages[0].name"',
    )
    expect(
      customImages([
        { url: 'he.ome.tif' },
        { url: 'https://example.test/runs/sample-1/he.ome.tif' },
      ]),
    ).toContain('"defaults.customImages[1].url" names an image an earlier entry names')
  })

  it('reads channel colours and contrast windows by channel name or ID', () => {
    expect(
      parse({
        version: 1,
        platform: 'xenium',
        defaults: {
          channelSettings: {
            ' DAPI ': { color: '#5890ff', contrast: [0, 828] },
            'Channel:2': { color: ' F0C84B ' },
            '18S': { contrast: [-1.5, 423] },
          },
        },
      }).defaults,
    ).toEqual({
      channelSettings: {
        DAPI: { color: [88, 144, 255], contrast: [0, 828] },
        'Channel:2': { color: [240, 200, 75] },
        '18S': { contrast: [-1.5, 423] },
      },
    })

    const settings = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', defaults: { channelSettings: value } })

    expect(settings(['DAPI'])).toContain('"defaults.channelSettings" must be an object')
    expect(settings({ ' ': {} })).toContain('names a channel with a blank name')
    expect(settings({ DAPI: {}, dapi: {} })).toContain(
      'names the channel "dapi" more than once',
    )
    expect(settings({ DAPI: '#5890FF' })).toContain(
      '"defaults.channelSettings.DAPI" must be an object',
    )
    expect(settings({ DAPI: { colour: '#5890FF' } })).toContain(
      'unknown field "defaults.channelSettings.DAPI.colour"',
    )
    for (const color of ['blue', '#5890F', '#5890FFFF', 5_820_671]) {
      expect(settings({ DAPI: { color } })).toContain(
        '"defaults.channelSettings.DAPI.color" must be a hex colour',
      )
    }
    for (const contrast of [[828, 0], [5, 5], [0], [0, '828'], [0, null], '0,828']) {
      expect(settings({ DAPI: { contrast } })).toContain(
        '"defaults.channelSettings.DAPI.contrast" must be [min, max]',
      )
    }
  })

  it('reads channel sets in their order, by channel name or ID', () => {
    expect(
      parse({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ome.tif' },
        defaults: {
          channelSets: {
            ' Tissue structure ': ['DAPI', ' PanCK '],
            Immune: ['CD3', 'Channel:4'],
          },
        },
      }).defaults,
    ).toEqual({
      channelSets: [
        { name: 'Tissue structure', channels: ['DAPI', 'PanCK'] },
        { name: 'Immune', channels: ['CD3', 'Channel:4'] },
      ],
    })

    const sets = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', defaults: { channelSets: value } })

    expect(sets([['DAPI']])).toContain('"defaults.channelSets" must be an object')
    expect(sets({ ' ': ['DAPI'] })).toContain('names a set with a blank name')
    expect(sets({ Immune: ['CD3'], immune: ['CD8'] })).toContain(
      'names the set "immune" more than once',
    )
    for (const channels of ['CD3', [], ['CD3', ''], ['CD3', 4], { CD3: true }]) {
      expect(sets({ Immune: channels })).toContain(
        '"defaults.channelSets.Immune" must be a list of channel names or IDs',
      )
    }
  })

  it('reads Segment Region’s settings, channels by name or ID', () => {
    expect(
      parse({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ome.tif' },
        defaults: {
          segment: {
            inputs: [
              { channels: [' DAPI '] },
              { channels: ['CD20', 'CD3'], merge: 'sum' },
            ],
            level: 1,
            diameter: 30,
            normalisation: { DAPI: [120, 3011.5] },
            flowThreshold: 0.6,
            cellprobThreshold: -1,
            minSize: 20,
            niter: 300,
          },
        },
      }).defaults,
    ).toEqual({
      segment: {
        inputs: [{ channels: ['DAPI'] }, { channels: ['CD20', 'CD3'], merge: 'sum' }],
        level: 1,
        diameter: 30,
        normalisation: { DAPI: [120, 3011.5] },
        flowThreshold: 0.6,
        cellprobThreshold: -1,
        minSize: 20,
        niter: 300,
      },
    })

    const segment = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', defaults: { segment: value } })

    expect(segment(['DAPI'])).toContain('"defaults.segment" must be an object')
    expect(segment({ channels: ['DAPI'] })).toContain('defaults.segment.channels')
    for (const inputs of [[], 'DAPI', [1, 2, 3, 4].map(() => ({ channels: ['DAPI'] }))]) {
      expect(segment({ inputs })).toContain(
        '"defaults.segment.inputs" must be a list of one to three inputs',
      )
    }
    expect(segment({ inputs: [{ channels: [] }] })).toContain(
      '"defaults.segment.inputs[0].channels" must be a list of channel names or IDs',
    )
    expect(segment({ inputs: [{ channels: ['A'], merge: 'mean' }] })).toContain(
      '"defaults.segment.inputs[0].merge" must be "max" or "sum"',
    )
    expect(segment({ level: 0.5 })).toContain('"defaults.segment.level" must be')
    expect(segment({ diameter: 0 })).toContain('"defaults.segment.diameter" must be')
    expect(segment({ cellprobThreshold: 7 })).toContain(
      '"defaults.segment.cellprobThreshold" must be a number from -6 to 6',
    )
    expect(segment({ niter: 0 })).toContain('"defaults.segment.niter" must be')
    expect(segment({ normalisation: { DAPI: [1] } })).toContain(
      '"defaults.segment.normalisation.DAPI" must be [low, high]',
    )
  })

  // plan 46, D13.
  it('reads StarDist as the Segment Region model, with its thresholds', () => {
    expect(
      parse({
        version: 1,
        platform: 'image',
        files: { image: 'slide.ome.tif' },
        defaults: {
          segment: {
            model: 'stardist',
            inputs: [{ channels: ['DAPI'] }],
            probThreshold: 0.6,
            nmsThreshold: 0.4,
          },
        },
      }).defaults,
    ).toEqual({
      segment: {
        model: 'stardist',
        inputs: [{ channels: ['DAPI'] }],
        probThreshold: 0.6,
        nmsThreshold: 0.4,
      },
    })

    const segment = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', defaults: { segment: value } })

    expect(segment({ model: 'mesmer' })).toContain('"defaults.segment.model" must be')
    expect(segment({ probThreshold: 0.05 })).toContain(
      '"defaults.segment.probThreshold" must be a number from 0.1 to 0.99',
    )
    expect(segment({ nmsThreshold: 1 })).toContain(
      '"defaults.segment.nmsThreshold" must be a number from 0.01 to 0.99',
    )
  })

  it('reads where the data comes from and checks the source fields', () => {
    expect(
      parse({
        version: 1,
        platform: 'h5ad',
        description: ' Mouse embryo at E9.0 ',
        source: {
          repository: 'CELLxGENE',
          accession: ' fe70db78 ',
          url: 'https://cellxgene.cziscience.com/collections/d74b6979',
          license: 'CC BY 4.0',
        },
        files: { h5ad: 'embryo.h5ad' },
      }),
    ).toMatchObject({
      description: 'Mouse embryo at E9.0',
      source: {
        repository: 'CELLxGENE',
        accession: 'fe70db78',
        url: 'https://cellxgene.cziscience.com/collections/d74b6979',
        license: 'CC BY 4.0',
      },
    })

    const source = (value: unknown) =>
      parseError({ version: 1, platform: 'xenium', source: value })

    expect(source('BioImage Archive')).toContain('"source" must be an object')
    expect(source({ repo: 'BIA' })).toContain('unknown field "source.repo"')
    expect(source({ citation: '' })).toContain(
      '"source.citation" must be a non-empty string',
    )
    expect(source({ url: 'ftp://ftp.ebi.ac.uk/biostudies' })).toContain(
      '"source.url" must be an http(s) URL',
    )
  })
})

describe('dataset manifest URLs', () => {
  it('treats .json URLs other than Zarr metadata as manifests', () => {
    expect(isDatasetManifestUrl('https://example.test/sample/explorer.json')).toBe(true)
    expect(isDatasetManifestUrl('https://example.test/manifests/run-7.json?v=2')).toBe(
      true,
    )
    expect(isDatasetManifestUrl('https://example.test/sample.zarr/zarr.json')).toBe(false)
    expect(isDatasetManifestUrl('https://example.test/sample.zarr/.zattrs')).toBe(false)
    expect(isDatasetManifestUrl('https://example.test/sample')).toBe(false)
  })

  it('only treats probed JSON objects with a platform or version as manifests', () => {
    expect(looksLikeDatasetManifest({})).toBe(false)
    expect(looksLikeDatasetManifest([])).toBe(false)
    expect(looksLikeDatasetManifest('<html>')).toBe(false)
    expect(looksLikeDatasetManifest({ platform: 'xenium' })).toBe(true)
    expect(looksLikeDatasetManifest({ version: 1 })).toBe(true)
  })
})
