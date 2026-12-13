import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectionEntryFor,
  collectionGroups,
  DatasetCollectionError,
  fetchDatasetCollection,
  MAX_COLLECTION_DATASETS,
  parseDatasetCollection,
} from './datasetCollection'
import {
  DatasetIsCollectionError,
  DatasetManifestError,
  parseDatasetManifest,
} from './datasetManifest'
import {
  displayAddress,
  forgetS3Sources,
  resolveS3Address,
  setActiveS3Settings,
} from '../utils/s3Address'

const COLLECTION_URL = 'https://example.test/studies/injury/collection.json'

afterEach(() => {
  forgetS3Sources()
})

function parse(json: unknown) {
  return parseDatasetCollection(json, COLLECTION_URL)
}

function parseError(json: unknown): string {
  try {
    parse(json)
  } catch (error) {
    expect(error).toBeInstanceOf(DatasetCollectionError)
    return (error as Error).message
  }

  throw new Error('Expected the collection to be rejected.')
}

describe('parseDatasetCollection', () => {
  it('resolves dataset paths against the collection folder', () => {
    const collection = parse({
      version: 1,
      name: 'Injury time course',
      datasets: [
        { dataset: 'sham-a/explorer.json', name: 'Sham A', group: 'Sham' },
        { dataset: './sham-b.zarr/', group: 'Sham' },
        { dataset: 'https://data.example.test/1dpi-a.h5ad', group: '1 dpi' },
      ],
    })

    expect(collection).toEqual({
      url: COLLECTION_URL,
      name: 'Injury time course',
      datasets: [
        {
          path: 'sham-a/explorer.json',
          url: 'https://example.test/studies/injury/sham-a/explorer.json',
          name: 'Sham A',
          group: 'Sham',
        },
        {
          path: 'sham-b.zarr',
          url: 'https://example.test/studies/injury/sham-b.zarr',
          group: 'Sham',
        },
        {
          path: 'https://data.example.test/1dpi-a.h5ad',
          url: 'https://data.example.test/1dpi-a.h5ad',
          group: '1 dpi',
        },
      ],
    })
  })

  it('resolves dataset paths against root', () => {
    const collection = parse({
      version: 1,
      root: 'https://bucket.example.test/SPCOX/',
      datasets: [{ dataset: 'SPCOX-Sham-A-anndata.zarr' }],
    })

    expect(collection.datasets[0]?.url).toBe(
      'https://bucket.example.test/SPCOX/SPCOX-Sham-A-anndata.zarr',
    )
  })

  it('keeps the source and the cross-dataset defaults', () => {
    const collection = parse({
      version: 1,
      description: 'Sections across six time points.',
      source: { repository: 'BioImage Archive', url: 'https://example.test/S-1' },
      datasets: [{ dataset: 'a.h5ad' }],
      defaults: {
        genes: [' Aqp4 '],
        colorCellsBy: 'gene-expression',
        geneColorScale: 'plasma',
        geneRange: [0, 25],
        cellPointScale: 12,
        imageRendering: 'translucent',
        annotationSet: ' Cell state ',
      },
    })

    expect(collection.description).toBe('Sections across six time points.')
    expect(collection.source).toEqual({
      repository: 'BioImage Archive',
      url: 'https://example.test/S-1',
    })
    expect(collection.defaults).toEqual({
      genes: ['Aqp4'],
      colorCellsBy: 'gene-expression',
      geneColorScale: 'plasma',
      geneRange: [0, 25],
      cellPointScale: 12,
      imageRendering: 'translucent',
      annotationSet: 'Cell state',
    })
  })

  it('rejects files that are not version 1 collections', () => {
    expect(parseError([])).toBe('collection.json: expected a JSON object.')
    expect(parseError({ datasets: [{ dataset: 'a' }] })).toBe(
      'collection.json: "version" is required; use 1.',
    )
    expect(parseError({ version: 2, datasets: [{ dataset: 'a' }] })).toBe(
      'collection.json: "version" 2 is not supported; this viewer reads version 1.',
    )
    expect(parseError({ version: 1, platform: 'xenium' })).toMatch(
      /this is a dataset manifest, not a collection; open it with dataset=/,
    )
  })

  it('reports unknown fields and bad entries by path', () => {
    expect(
      parseError({ version: 1, datasets: [{ dataset: 'a' }], reference: {} }),
    ).toMatch(/unknown field "reference"/)
    expect(parseError({ version: 1 })).toBe('collection.json: "datasets" is required.')
    expect(parseError({ version: 1, datasets: [] })).toBe(
      'collection.json: "datasets" must be a non-empty array.',
    )
    expect(parseError({ version: 1, datasets: ['a.h5ad'] })).toBe(
      'collection.json: "datasets[0]" must be an object.',
    )
    expect(parseError({ version: 1, datasets: [{ name: 'A' }] })).toBe(
      'collection.json: "datasets[0].dataset" is required.',
    )
    expect(parseError({ version: 1, datasets: [{ dataset: 'a', url: 'b' }] })).toMatch(
      /unknown field "datasets\[0\]\.url"/,
    )
    // A newer version is named before its unknown fields (EXP-215).
    expect(parseError({ version: 2, groupsFirst: true, datasets: [] })).toBe(
      'collection.json: "version" 2 is not supported; this viewer reads version 1.',
    )
    expect(parseError({ version: 1, datasets: [{ dataset: 'gs://bucket/a' }] })).toBe(
      'collection.json: "datasets[0].dataset" must be a relative path, an http(s) URL or an S3 address.',
    )
  })

  it('resolves entries as URLs, inside a root with a query (EXP-211, EXP-212)', () => {
    expect(
      parse({ version: 1, datasets: [{ dataset: './run:1/a.zarr' }] }).datasets[0]?.url,
    ).toBe('https://example.test/studies/injury/run:1/a.zarr')
    expect(
      parse({
        version: 1,
        root: 'https://bucket.example.test/study?token=abc',
        datasets: [{ dataset: 'a.zarr' }],
      }).datasets[0]?.url,
    ).toBe('https://bucket.example.test/study/a.zarr?token=abc')
    expect(
      parseError({ version: 1, datasets: [{ dataset: 'da\tta:text/plain,a' }] }),
    ).toBe(
      'collection.json: "datasets[0].dataset" must not contain control characters such as tabs or line breaks.',
    )
  })

  it('pairs an image with a dataset, resolved like the dataset', () => {
    const collection = parse({
      version: 1,
      root: 'https://bucket.example.test/SPCOX/',
      datasets: [
        {
          dataset: 'SPCOX-Sham-A-anndata.zarr',
          image: './SPCOX-Sham-A-raw.zarr/',
          labels: 'SPCOX-Sham-A-label.zarr',
          coordinates: 'image-pixels',
        },
        { dataset: 'b.h5ad', image: 'https://images.example.test/b.ome.tif' },
        { dataset: 'atlas.h5ad' },
      ],
    })

    expect(collection.datasets.map((entry) => entry.image)).toEqual([
      {
        path: 'SPCOX-Sham-A-raw.zarr',
        url: 'https://bucket.example.test/SPCOX/SPCOX-Sham-A-raw.zarr',
        coordinates: 'image-pixels',
        labels: {
          path: 'SPCOX-Sham-A-label.zarr',
          url: 'https://bucket.example.test/SPCOX/SPCOX-Sham-A-label.zarr',
        },
      },
      {
        path: 'https://images.example.test/b.ome.tif',
        url: 'https://images.example.test/b.ome.tif',
        coordinates: 'micrometers',
      },
      undefined,
    ])
  })

  it('lists custom image layers for a dataset, resolved like the dataset', () => {
    const collection = parse({
      version: 1,
      root: 'https://bucket.example.test/xenium/',
      datasets: [
        {
          dataset: 'run-7',
          customImages: [
            { url: 'run-7/post-xenium/he_registered.ome.tif' },
            { url: 'https://cdn.example.test/if.zarr', opacity: 0.6 },
          ],
        },
        { dataset: 'run-8', customImages: [] },
        { dataset: 'run-9' },
      ],
    })

    expect(collection.datasets.map((entry) => entry.customImages)).toEqual([
      [
        {
          path: 'run-7/post-xenium/he_registered.ome.tif',
          url: 'https://bucket.example.test/xenium/run-7/post-xenium/he_registered.ome.tif',
        },
        {
          path: 'https://cdn.example.test/if.zarr',
          url: 'https://cdn.example.test/if.zarr',
          opacity: 0.6,
        },
      ],
      [],
      undefined,
    ])
    expect(
      parseError({
        version: 1,
        datasets: [
          { dataset: 'a' },
          { dataset: 'b', customImages: [{ url: 'he.tif', opacity: -1 }] },
        ],
      }),
    ).toBe(
      'collection.json: "datasets[1].customImages[0].opacity" must be a number from 0 to 1.',
    )
    expect(
      parseError({ version: 1, datasets: [{ dataset: 'a', customImages: 'he.tif' }] }),
    ).toBe(
      'collection.json: "datasets[0].customImages" must be an array of objects with a "url".',
    )
  })

  it('rejects bad image entries', () => {
    expect(
      parseError({ version: 1, datasets: [{ dataset: 'a', image: 'gs://bucket/a' }] }),
    ).toBe(
      'collection.json: "datasets[0].image" must be a relative path, an http(s) URL or an S3 address.',
    )
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 'a', image: 'a.zarr', coordinates: 'pixels' }],
      }),
    ).toBe(
      'collection.json: "datasets[0].coordinates" must be one of "micrometers", "image-pixels".',
    )
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 'a', coordinates: 'image-pixels' }],
      }),
    ).toBe('collection.json: "datasets[0].coordinates" needs "datasets[0].image".')
    expect(
      parseError({
        version: 1,
        datasets: [
          { dataset: 'a', labels: 'a.parquet', labelsCoordinates: 'image-pixels' },
        ],
      }),
    ).toBe('collection.json: "datasets[0].labelsCoordinates" needs "datasets[0].image".')
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 'a', image: 'a.zarr', labelColumn: 'cell_labels' }],
      }),
    ).toBe('collection.json: "datasets[0].labelColumn" needs "datasets[0].labels".')
    expect(
      parse({
        version: 1,
        datasets: [
          {
            dataset: 'a',
            image: 'a.zarr',
            labels: 'a-label.zarr',
            labelColumn: ' cell_labels ',
          },
        ],
      }).datasets[0]?.image?.labelColumn,
    ).toBe('cell_labels')
  })

  it('takes labels without an image, in micrometres', () => {
    const collection = parse({
      version: 1,
      datasets: [
        { dataset: 'a.zarr', labels: 'outs/cell_boundaries.parquet' },
        {
          dataset: 'b.zarr',
          coordinates: 'micrometers',
          labels: 'b-labels.zarr',
          labelsCoordinates: 'micrometers',
          labelColumn: 'cell_labels',
        },
        { dataset: 'c.zarr', coordinates: 'micrometers' },
      ],
    })

    // No image: only the labels, with the cells in micrometres.
    expect(collection.datasets[0]?.image).toEqual({
      coordinates: 'micrometers',
      labels: {
        path: 'outs/cell_boundaries.parquet',
        url: 'https://example.test/studies/injury/outs/cell_boundaries.parquet',
      },
    })
    expect(collection.datasets[1]?.image).toEqual({
      coordinates: 'micrometers',
      labels: {
        path: 'b-labels.zarr',
        url: 'https://example.test/studies/injury/b-labels.zarr',
      },
      labelsCoordinates: 'micrometers',
      labelColumn: 'cell_labels',
    })
    expect(collection.datasets[0]?.image).not.toHaveProperty('url')
    // Naming the default coordinates alone attaches nothing.
    expect(collection.datasets[2]?.image).toBeUndefined()
  })

  it('takes polygon labels with their format and units', () => {
    const collection = parse({
      version: 1,
      datasets: [
        {
          dataset: 'a.zarr',
          image: 'a-raw.zarr',
          coordinates: 'image-pixels',
          labels: 'outs/cell_boundaries.parquet',
          labelsCoordinates: 'micrometers',
          labelColumn: 'cell_id',
        },
        {
          dataset: 'b.zarr',
          image: 'b-raw.zarr',
          labels: 'b-cells?download=1',
          labelsFormat: 'geojson',
        },
      ],
    })

    expect(collection.datasets.map((entry) => entry.image)).toMatchObject([
      {
        labels: { path: 'outs/cell_boundaries.parquet' },
        labelsCoordinates: 'micrometers',
        labelColumn: 'cell_id',
      },
      { labels: { path: 'b-cells?download=1' }, labelsFormat: 'geojson' },
    ])
    expect(collection.datasets[1]?.image).not.toHaveProperty('labelsCoordinates')

    const entryError = (entry: object) =>
      parseError({
        version: 1,
        datasets: [{ dataset: 'a', image: 'a.zarr', ...entry }],
      })
    expect(entryError({ labelsFormat: 'parquet' })).toBe(
      'collection.json: "datasets[0].labelsFormat" needs "datasets[0].labels".',
    )
    expect(entryError({ labelsCoordinates: 'micrometers' })).toBe(
      'collection.json: "datasets[0].labelsCoordinates" needs "datasets[0].labels".',
    )
    expect(entryError({ labels: 'a.parquet', labelsFormat: 'xenium' })).toBe(
      'collection.json: "datasets[0].labelsFormat" must be one of "label-tiff", "label-zarr", "label-npy", "geojson", "wkt", "parquet".',
    )
    expect(entryError({ labels: 'a.parquet', labelsCoordinates: 'pixels' })).toBe(
      'collection.json: "datasets[0].labelsCoordinates" must be one of "micrometers", "image-pixels".',
    )
  })

  it('rejects the same dataset listed twice', () => {
    expect(
      parseError({
        version: 1,
        datasets: [
          { dataset: 'https://example.test/studies/injury/a.zarr' },
          { dataset: 'a.zarr/' },
        ],
      }),
    ).toBe(
      'collection.json: "datasets[1].dataset" is the same dataset as "datasets[0].dataset".',
    )
  })

  it('keeps the coordinate system each registered section is in', () => {
    const collection = parse({
      version: 1,
      datasets: [
        { dataset: 's1.zarr', coordinateSystem: ' patient-1 ' },
        { dataset: 's2.zarr', coordinateSystem: 'patient-1' },
        { dataset: 'atlas.zarr' },
      ],
    })

    expect(collection.datasets.map((entry) => entry.coordinateSystem)).toEqual([
      'patient-1',
      'patient-1',
      undefined,
    ])
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 's1.zarr', coordinateSystem: '' }],
      }),
    ).toBe('collection.json: "datasets[0].coordinateSystem" must be a non-empty string.')
  })

  it("keeps the SpatialData coordinate system each store opens in, apart from the collection's", () => {
    const collection = parse({
      version: 1,
      datasets: [
        {
          dataset: 's1.zarr',
          coordinateSystem: 'block',
          storeCoordinateSystem: 'aligned',
        },
        { dataset: 's2.zarr' },
      ],
    })

    expect(collection.datasets.map((entry) => entry.storeCoordinateSystem)).toEqual([
      'aligned',
      undefined,
    ])
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 's1.zarr', storeCoordinateSystem: 3 }],
      }),
    ).toBe(
      'collection.json: "datasets[0].storeCoordinateSystem" must be a non-empty string.',
    )
  })

  it('keeps each serial section’s depth, and every section of a system has one or none does', () => {
    const collection = parse({
      version: 1,
      datasets: [
        { dataset: 's1.zarr', coordinateSystem: 'patient-1', z: 0 },
        { dataset: 's2.zarr', coordinateSystem: 'patient-1', z: 12.5 },
        { dataset: 'p2.zarr', coordinateSystem: 'patient-2' },
        { dataset: 'atlas.zarr' },
      ],
    })

    expect(collection.datasets.map((entry) => entry.z)).toEqual([
      0,
      12.5,
      undefined,
      undefined,
    ])
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 's1.zarr', coordinateSystem: 'patient-1', z: '10' }],
      }),
    ).toBe('collection.json: "datasets[0].z" must be a number.')
    expect(parseError({ version: 1, datasets: [{ dataset: 's1.zarr', z: 10 }] })).toBe(
      'collection.json: "datasets[0].z" needs "datasets[0].coordinateSystem": a depth places a section among the others registered to it.',
    )
    expect(
      parseError({
        version: 1,
        datasets: [
          { dataset: 's1.zarr', coordinateSystem: 'patient-1' },
          { dataset: 's2.zarr', coordinateSystem: 'patient-1', z: 10 },
          { dataset: 'p2.zarr', coordinateSystem: 'patient-2' },
        ],
      }),
    ).toBe(
      'collection.json: "datasets[0]" has no "z", but "datasets[1]" in coordinate system "patient-1" has one; give every section of a coordinate system a "z", or none.',
    )
  })

  describe('transform', () => {
    const entry = (transform: unknown) => ({
      version: 1,
      datasets: [
        { dataset: 's1.zarr', coordinateSystem: 'block', z: 0 },
        { dataset: 's2.zarr', coordinateSystem: 'block', z: 10, transform },
      ],
    })

    it('reads a 2 × 3 matrix as the affine from the section to its frame', () => {
      const collection = parse(
        entry([
          [0, -1, 500],
          [1, 0, -20.5],
        ]),
      )

      // x' = a x + b y + c, y' = d x + e y + f, as the SpatialData affine.
      expect(collection.datasets.map((dataset) => dataset.transform)).toEqual([
        undefined,
        { a: 0, b: -1, c: 500, d: 1, e: 0, f: -20.5 },
      ])
      // A flip is a negative determinant, and is kept.
      expect(
        parse(
          entry([
            [-1, 0, 0],
            [0, 1, 0],
          ]),
        ).datasets[1]?.transform,
      ).toEqual({ a: -1, b: 0, c: 0, d: 0, e: 1, f: 0 })
    })

    it('needs a coordinate system, as a depth does', () => {
      expect(
        parseError({
          version: 1,
          datasets: [
            {
              dataset: 's1.zarr',
              transform: [
                [1, 0, 0],
                [0, 1, 0],
              ],
            },
          ],
        }),
      ).toBe(
        'collection.json: "datasets[0].transform" needs "datasets[0].coordinateSystem": a transform places a section in the frame shared with the others registered to it.',
      )
    })

    it('leaves sections without one where they are read, with or without depths', () => {
      const collection = parse({
        version: 1,
        datasets: [
          { dataset: 's1.zarr', coordinateSystem: 'block' },
          {
            dataset: 's2.zarr',
            coordinateSystem: 'block',
            transform: [
              [1, 0, 30],
              [0, 1, 0],
            ],
          },
        ],
      })

      expect(collection.datasets[0]).not.toHaveProperty('transform')
      expect(collection.datasets[1]?.transform).toEqual({
        a: 1,
        b: 0,
        c: 30,
        d: 0,
        e: 1,
        f: 0,
      })
    })

    it('refuses what is not a matrix of two rows of three numbers', () => {
      const shape =
        'collection.json: "datasets[1].transform" must be a 2 × 3 matrix, [[a, b, tx], [c, d, ty]], where x\' = a·x + b·y + tx and y\' = c·x + d·y + ty in micrometres'

      expect(parseError(entry('rotate 90'))).toBe(`${shape}.`)
      expect(parseError(entry([1, 0, 0, 0, 1, 0]))).toBe(`${shape}.`)
      expect(parseError(entry([[1, 0, 0]]))).toBe(`${shape}.`)
      expect(
        parseError(
          entry([
            [1, 0],
            [0, 1],
          ]),
        ),
      ).toBe(`${shape}.`)
      // The last row of a 3 × 3 matrix, as SpatialData writes one.
      expect(
        parseError(
          entry([
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ]),
        ),
      ).toBe(`${shape}; leave out the last row, [0, 0, 1], of a 3 × 3 matrix.`)
      expect(
        parseError(
          entry([
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 2],
          ]),
        ),
      ).toBe(`${shape}.`)
      expect(
        parseError(
          entry([
            [1, 0, 0],
            [0, '1', 0],
          ]),
        ),
      ).toBe('collection.json: "datasets[1].transform[1][1]" must be a number.')
      expect(
        parseError(
          entry([
            [1, 0, null],
            [0, 1, 0],
          ]),
        ),
      ).toBe('collection.json: "datasets[1].transform[0][2]" must be a number.')
    })

    it('refuses numbers too large to be finite and a matrix with no inverse', () => {
      // JSON.parse reads 1e400 as Infinity.
      const huge = JSON.parse('[[1e400, 0, 0], [0, 1, 0]]') as unknown
      expect(parseError(entry(huge))).toBe(
        'collection.json: "datasets[1].transform[0][0]" must be a number.',
      )
      expect(
        parseError(
          entry([
            [1, 2, 0],
            [2, 4, 0],
          ]),
        ),
      ).toBe(
        'collection.json: "datasets[1].transform" flattens the section to a line or a point (its determinant is 0); a transform turns, flips, scales or shifts it.',
      )
      expect(
        parseError(
          entry([
            [0, 0, 5],
            [0, 0, 5],
          ]),
        ),
      ).toMatch(/flattens the section/)
    })
  })

  it('caps the number of datasets', () => {
    const datasets = Array.from({ length: MAX_COLLECTION_DATASETS + 1 }, (_, index) => ({
      dataset: `section-${index}.zarr`,
    }))

    expect(parseError({ version: 1, datasets })).toMatch(/a collection holds up to 500/)
  })

  it('takes only the defaults that apply across datasets', () => {
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 'a' }],
        defaults: { imageOpacity: 0.5 },
      }),
    ).toMatch(/unknown field "defaults\.imageOpacity"/)
    expect(
      parseError({
        version: 1,
        datasets: [{ dataset: 'a' }],
        defaults: { genes: 'Aqp4' },
      }),
    ).toBe('collection.json: "defaults.genes" must be an array of non-empty strings.')
  })
})

describe('parseDatasetCollection from S3', () => {
  const custom = { endpoint: 'https://s3.example.test' }

  it('resolves relative entries inside the bucket, and writes them as S3 addresses', () => {
    const { url } = resolveS3Address('s3://study/injury/collection.json', custom)
    const collection = parseDatasetCollection(
      {
        version: 1,
        datasets: [
          { dataset: 'sham a/explorer.json', image: 'images/sham a.ome.tif' },
          { dataset: '../../../shared/b.zarr/' },
          { dataset: 's3://other-bucket/c.h5ad' },
          { dataset: 'https://public.example.test/d.h5ad' },
        ],
      },
      url,
    )

    expect(collection.datasets.map((entry) => entry.url)).toEqual([
      'https://s3.example.test/study/injury/sham%20a/explorer.json',
      // Path style: `..` stops at the bucket, not at the endpoint. A path's
      // trailing slash is dropped, as for any host.
      'https://s3.example.test/study/shared/b.zarr',
      'https://s3.example.test/other-bucket/c.h5ad',
      'https://public.example.test/d.h5ad',
    ])
    expect(collection.datasets.map((entry) => displayAddress(entry.url))).toEqual([
      's3://study/injury/sham a/explorer.json',
      's3://study/shared/b.zarr',
      's3://other-bucket/c.h5ad',
      'https://public.example.test/d.h5ad',
    ])
    expect(collection.datasets[0]?.image?.url).toBe(
      'https://s3.example.test/study/injury/images/sham%20a.ome.tif',
    )
  })

  it('resolves entries against an S3 root', () => {
    const { url } = resolveS3Address('s3://study/injury/collection.json', custom)
    const collection = parseDatasetCollection(
      { version: 1, root: '/runs/', datasets: [{ dataset: 'a.h5ad' }] },
      url,
    )

    expect(displayAddress(collection.datasets[0]?.url ?? '')).toBe(
      's3://study/runs/a.h5ad',
    )
  })

  it('reads an S3 entry of an HTTPS collection with the link’s settings', () => {
    setActiveS3Settings({ endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' })

    expect(
      parse({ version: 1, datasets: [{ dataset: 's3://gbmspace/a.h5ad' }] }).datasets[0]
        ?.url,
    ).toBe('https://gbmspace.cog.sanger.ac.uk/a.h5ad')
  })

  it('reads its absolute S3 entries with its own s3 settings, and their manifests too', () => {
    setActiveS3Settings({ region: 'eu-west-2' })
    const collection = parse({
      version: 1,
      s3: { endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' },
      datasets: [
        { dataset: 's3://gbmspace/a/explorer.json', image: 's3://images/a.ome.tif' },
        { dataset: 'b.h5ad' },
      ],
    })

    expect(collection.s3).toEqual({
      endpoint: 'https://cog.sanger.ac.uk',
      style: 'virtual',
    })
    expect(collection.datasets.map((entry) => entry.url)).toEqual([
      'https://gbmspace.cog.sanger.ac.uk/a/explorer.json',
      'https://example.test/studies/injury/b.h5ad',
    ])
    expect(collection.datasets[0]?.image?.url).toBe(
      'https://images.cog.sanger.ac.uk/a.ome.tif',
    )
    // A manifest opened from the first entry reads its own S3 files with the
    // settings it was opened by.
    expect(
      parseDatasetManifest(
        { version: 1, platform: 'h5ad', files: { h5ad: 's3://other/a.h5ad' } },
        collection.datasets[0]?.url ?? '',
      ).files,
    ).toMatchObject({ h5ad: { url: 'https://other.cog.sanger.ac.uk/a.h5ad' } })
  })

  it('refuses a path an S3 folder cannot hold', () => {
    const { url } = resolveS3Address('s3://study/injury/collection.json', custom)

    expect(() =>
      parseDatasetCollection({ version: 1, datasets: [{ dataset: 'a.zarr?x=1' }] }, url),
    ).toThrow(/no query, fragment or host/)
  })
})

describe('parseDatasetManifest', () => {
  it('points a collection opened as a dataset at collection=', () => {
    const parseCollection = () =>
      parseDatasetManifest({ version: 1, datasets: [{ dataset: 'a' }] }, COLLECTION_URL)

    expect(parseCollection).toThrow(DatasetManifestError)
    expect(parseCollection).toThrow(
      /this is a dataset collection; open it with collection=/,
    )
    // The viewer opens it as a collection, from the URL the error carries.
    expect(parseCollection).toThrow(
      expect.objectContaining({
        name: 'DatasetManifestError',
        manifestUrl: COLLECTION_URL,
      }),
    )
    expect(parseCollection).toThrow(DatasetIsCollectionError)
  })
})

describe('collectionEntryFor', () => {
  const collection = parse({
    version: 1,
    datasets: [{ dataset: 'a.zarr' }, { dataset: 'b/explorer.json' }],
  })

  it('finds the entry a dataset URL names, ignoring trailing slashes', () => {
    expect(
      collectionEntryFor(collection, 'https://example.test/studies/injury/a.zarr/')?.path,
    ).toBe('a.zarr')
    expect(
      collectionEntryFor(
        collection,
        ' https://example.test/studies/injury/b/explorer.json',
      )?.path,
    ).toBe('b/explorer.json')
    expect(collectionEntryFor(collection, 'https://example.test/other.zarr')).toBe(
      undefined,
    )
    expect(collectionEntryFor(collection, null)).toBe(undefined)
  })
})

describe('collectionGroups', () => {
  it('groups entries in the order each group first appears', () => {
    const collection = parse({
      version: 1,
      datasets: [
        { dataset: 'reference.zarr' },
        { dataset: 'sham-a.zarr', group: 'Sham' },
        { dataset: '1dpi-a.zarr', group: '1 dpi' },
        { dataset: 'sham-b.zarr', group: 'Sham' },
        { dataset: 'extra-1.zarr' },
        { dataset: 'extra-2.zarr' },
      ],
    })

    expect(
      collectionGroups(collection).map((group) => [
        group.name,
        group.datasets.map((entry) => entry.path),
      ]),
    ).toEqual([
      [undefined, ['reference.zarr']],
      ['Sham', ['sham-a.zarr', 'sham-b.zarr']],
      ['1 dpi', ['1dpi-a.zarr']],
      [undefined, ['extra-1.zarr', 'extra-2.zarr']],
    ])
  })
})

describe('fetchDatasetCollection', () => {
  const valid = { version: 1, datasets: [{ dataset: 'a.zarr' }] }

  it('reads the collection without the HTTP cache', async () => {
    const fetchImpl = vi.fn(async () => Response.json(valid))

    const collection = await fetchDatasetCollection(COLLECTION_URL, { fetchImpl })

    expect(collection.datasets).toHaveLength(1)
    expect(fetchImpl).toHaveBeenCalledWith(
      COLLECTION_URL,
      expect.objectContaining({ cache: 'no-cache' }),
    )
  })

  it('says why an S3 address it was given cannot be read', async () => {
    setActiveS3Settings({ endpoint: 'http://s3.example.test' })
    const fetchImpl = vi.fn<typeof fetch>()

    await expect(
      fetchDatasetCollection('s3://study/collection.json', { fetchImpl }),
    ).rejects.toThrow(/not https/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads only a web address or a path on this site', async () => {
    const fetchImpl = vi.fn(async () => Response.json(valid))

    for (const url of [
      `data:application/json,${JSON.stringify(valid)}`,
      'blob:https://explorer.example/6f2c',
      'javascript:alert(1)',
      'file:///tmp/collection.json',
      'collection.json',
    ]) {
      const refused = fetchDatasetCollection(url, { fetchImpl })

      await expect(refused, url).rejects.toBeInstanceOf(DatasetCollectionError)
      await expect(refused, url).rejects.toThrow(
        /it is not a web address: it does not start with https:\/\/ or http:\/\//,
      )
    }

    // The message does not repeat what a data: address holds.
    await expect(
      fetchDatasetCollection(`data:application/json,${'x'.repeat(5000)}/tail`, {
        fetchImpl,
      }),
    ).rejects.toThrow(/^Collection: it is not a web address/)
    expect(fetchImpl).not.toHaveBeenCalled()

    for (const url of [COLLECTION_URL, 'http://example.test/collection.json']) {
      await expect(fetchDatasetCollection(url, { fetchImpl }), url).resolves.toBeDefined()
    }

    // A path on this site is read too, as it was; its entries cannot be
    // resolved against it, which the parse says, not this check.
    fetchImpl.mockClear()
    for (const url of ['/collections/collection.json', './collection.json']) {
      const read = await fetchDatasetCollection(url, { fetchImpl }).catch(
        (error: unknown) => error,
      )

      expect(String(read), url).not.toMatch(/not a web address/)
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('explains HTTP errors, unreadable files and invalid JSON', async () => {
    await expect(
      fetchDatasetCollection(COLLECTION_URL, {
        fetchImpl: async () => new Response('', { status: 404 }),
      }),
    ).rejects.toThrow('collection.json: the file answered HTTP 404.')
    await expect(
      fetchDatasetCollection(COLLECTION_URL, {
        fetchImpl: async () => {
          throw new TypeError('Failed to fetch')
        },
      }),
    ).rejects.toThrow(/could not be read\. Check the URL and that the host allows/)
    await expect(
      fetchDatasetCollection(COLLECTION_URL, {
        fetchImpl: async () => new Response('<html>'),
      }),
    ).rejects.toThrow('collection.json: the file is not JSON.')
  })

  it('gives up after the timeout', async () => {
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )

    await expect(
      fetchDatasetCollection(COLLECTION_URL, { fetchImpl, timeoutMs: 10 }),
    ).rejects.toThrow('collection.json: the file did not answer within 0.01 s.')
  })

  it('tells a body that stalls or breaks off from one that is not JSON (EXP-214)', async () => {
    // Headers at once, then part of the body; the rest never comes, or the
    // connection drops.
    const partialBody =
      (drop: boolean) => (_url: RequestInfo | URL, init?: RequestInit) =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode('{"version": 1, "datasets": ['),
                )
                if (drop) controller.error(new TypeError('network error'))
                init?.signal?.addEventListener('abort', () => {
                  controller.error(new DOMException('Aborted', 'AbortError'))
                })
              },
            }),
          ),
        )

    await expect(
      fetchDatasetCollection(COLLECTION_URL, {
        fetchImpl: partialBody(false),
        timeoutMs: 10,
      }),
    ).rejects.toThrow('collection.json: the file did not answer within 0.01 s.')
    await expect(
      fetchDatasetCollection(COLLECTION_URL, { fetchImpl: partialBody(true) }),
    ).rejects.toThrow('collection.json: the file broke off before it was read whole.')
  })

  it('does not start a read for a caller that has already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn()

    await expect(
      fetchDatasetCollection(COLLECTION_URL, { fetchImpl, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('passes a caller abort through unchanged', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )
    const pending = fetchDatasetCollection(COLLECTION_URL, {
      fetchImpl,
      signal: controller.signal,
    })
    controller.abort()

    await expect(pending).rejects.toThrow('Aborted')
  })
})
