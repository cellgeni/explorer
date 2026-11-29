import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compressors as parquetCompressors } from 'hyparquet-compressors'
import { micrometers } from '../data/coords'
import { gridCellCenter } from './spatialGrid'
import { parseVisiumHdFilteredMatrixBarcodes } from './visiumHdBarcodes'
import {
  VISIUM_HD_TISSUE_POSITION_COLUMNS,
  VisiumHdTissuePositionsDecodeError,
  coarsenVisiumHdBinnedOverview,
  createVisiumHdBinnedOverview,
  createVisiumHdBinnedOverviewFromSquareBarcodes,
  parseVisiumHdFeatureRows,
  parseVisiumHdScalefactors,
  parseVisiumHdTissuePositionColumns,
  parseVisiumHdTissuePositionRows,
  readVisiumHdBinnedOverview,
  readVisiumHdFeatureGenePanel,
  readVisiumHdScalefactors,
  readVisiumHdTissuePositions,
  visiumHdGridBasisFromFeatureSlice,
} from './visiumHdOverview'
import type { AsyncBuffer } from 'hyparquet'
import type {
  ByteRangeCacheKey,
  PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'
import type { VisiumFeatureSliceMetadata } from '../data/visiumFeatureSliceH5'
import type { SpatialGridBasis } from './spatialDataset'
import type { VisiumHdBinDescriptor, VisiumHdBinSizeMicrometers } from './visiumHdDataset'
import type {
  ReadVisiumHdBinnedOverviewOptions,
  VisiumHdParquetObjectReader,
  VisiumHdScalefactors,
  VisiumHdTissuePositions,
} from './visiumHdOverview'

type PositionsReader = NonNullable<
  ReadVisiumHdBinnedOverviewOptions['tissuePositionsReader']
>
type ScalefactorsReader = NonNullable<
  ReadVisiumHdBinnedOverviewOptions['scalefactorsReader']
>

// The overview module turns Space Ranger's per-tier files (tissue_positions,
// scalefactors_json.json, features.tsv.gz) into the grid the viewer draws.
// visiumHdDataset.test.ts reaches it through the dataset; these tests hold it
// to its own contracts: units, in-tissue filtering, bin sizes, and the errors
// a malformed or missing input gets.

const BASE_URL = 'https://example.test/visium'

// 0.25 µm per full-resolution pixel makes a 16 µm bin 64 px wide, 8 µm bins 32
// px and 2 µm bins 8 px, so expected positions are exact.
const MICRONS_PER_PIXEL = 0.25

const scalefactors: VisiumHdScalefactors = {
  micronsPerPixel: MICRONS_PER_PIXEL,
  tissueHiresScale: 0.0625,
  tissueLowresScale: 0.00625,
}

function bin(size: VisiumHdBinSizeMicrometers): VisiumHdBinDescriptor {
  const outputPath = `binned_outputs/square_${String(size).padStart(3, '0')}um`

  return {
    binSizeMicrometers: size,
    outputPath,
    tissuePositionsPath: `${outputPath}/spatial/tissue_positions.parquet`,
    scalefactorsPath: `${outputPath}/spatial/scalefactors_json.json`,
    filteredMatrixH5Path: `${outputPath}/filtered_feature_bc_matrix.h5`,
  }
}

function positionRow(
  barcode: unknown,
  inTissue: unknown,
  arrayRow: unknown,
  arrayCol: unknown,
  fullresRow: unknown,
  fullresCol: unknown,
): Record<string, unknown> {
  return {
    barcode,
    in_tissue: inTissue,
    array_row: arrayRow,
    array_col: arrayCol,
    pxl_row_in_fullres: fullresRow,
    pxl_col_in_fullres: fullresCol,
  }
}

// A row of Space Ranger's tissue_positions.parquet with every value valid,
// for tests that corrupt one.
const VALID_ROW = positionRow('s_016um_00001_00002-1', 1, 1, 2, 1064, 2128)

// 16 µm bins on a lattice 64 px (16 µm) apart, bin (0, 0) at pixel
// (row 1000, col 2000), so at (x 500 µm, y 250 µm). Pixel rows are y and pixel
// columns are x. Bins in `outOfTissue` columns are off the tissue.
function latticeRows(
  rowCount: number,
  colCount: number,
  outOfTissue: (row: number, col: number) => boolean = () => false,
): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = []

  for (let row = 0; row < rowCount; row += 1) {
    for (let col = 0; col < colCount; col += 1) {
      rows.push(
        positionRow(
          `s_016um_${String(row).padStart(5, '0')}_${String(col).padStart(5, '0')}-1`,
          outOfTissue(row, col) ? 0 : 1,
          row,
          col,
          1000 + 64 * row,
          2000 + 64 * col,
        ),
      )
    }
  }

  return rows
}

type Pair = readonly [number, number]

function expectBasis(
  basis: SpatialGridBasis,
  expected: { origin: Pair; rowStep: Pair; colStep: Pair },
): void {
  expect([basis.origin.x, basis.origin.y]).toEqual(
    expected.origin.map((value) => expect.closeTo(value, 6)),
  )
  expect([basis.rowStep.x, basis.rowStep.y]).toEqual(
    expected.rowStep.map((value) => expect.closeTo(value, 6)),
  )
  expect([basis.colStep.x, basis.colStep.y]).toEqual(
    expected.colStep.map((value) => expect.closeTo(value, 6)),
  )
}

function barcodeColumns(barcodes: readonly string[]) {
  return parseVisiumHdFilteredMatrixBarcodes(barcodes.join('\n'))
}

const POSITIONS_FIXTURE = new Uint8Array(
  readFileSync(
    join(process.cwd(), 'src/test/fixtures/visium-hd/tissue_positions.parquet'),
  ),
)

function bufferOf(bytes: Uint8Array): AsyncBuffer {
  return {
    byteLength: bytes.byteLength,
    slice: (start, end) => bytes.slice(start, end).buffer,
  }
}

interface ServedRequest {
  readonly method: string
  readonly range: string | null
}

// Serves the files by path with HEAD and Range, as a static bucket does, and
// notes every request. The ETag follows how a bucket names a file's version.
function serveFiles(
  files: Readonly<Record<string, Uint8Array | string>>,
  requests: ServedRequest[] = [],
  etag = '"file-v1"',
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const file = files[new URL(request.url).pathname]
    requests.push({
      method: request.method,
      range: request.headers.get('Range'),
    })

    if (file === undefined) {
      return new Response(null, { status: 404 })
    }

    const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file

    if (request.method === 'HEAD') {
      return new Response(null, {
        headers: { 'Content-Length': String(bytes.byteLength), ETag: etag },
      })
    }

    const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('Range') ?? '')

    if (match === null) {
      return new Response(bytes.slice(), { headers: { ETag: etag } })
    }

    const start = Number(match[1])
    const end = Math.min(Number(match[2]), bytes.byteLength - 1)
    return new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${bytes.byteLength}`,
        ETag: etag,
      },
    })
  }) as typeof fetch
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseVisiumHdScalefactors', () => {
  it('keeps only the three required scale factors when the optional fields are absent', () => {
    expect(
      parseVisiumHdScalefactors({
        microns_per_pixel: 0.2213,
        tissue_hires_scalef: 0.0759,
        tissue_lowres_scalef: 0.0228,
      }),
    ).toStrictEqual({
      micronsPerPixel: 0.2213,
      tissueHiresScale: 0.0759,
      tissueLowresScale: 0.0228,
    })
  })

  it('treats null optional fields as absent', () => {
    expect(
      parseVisiumHdScalefactors({
        microns_per_pixel: 0.2213,
        tissue_hires_scalef: 0.0759,
        tissue_lowres_scalef: 0.0228,
        bin_size_um: null,
        spot_diameter_fullres: null,
        regist_target_img_scalef: null,
      }),
    ).toStrictEqual({
      micronsPerPixel: 0.2213,
      tissueHiresScale: 0.0759,
      tissueLowresScale: 0.0228,
    })
  })

  it('reads the registration scale from either key, preferring the Space Ranger one', () => {
    const required = {
      microns_per_pixel: 0.2213,
      tissue_hires_scalef: 0.0759,
      tissue_lowres_scalef: 0.0228,
    }

    expect(
      parseVisiumHdScalefactors({ ...required, registration_target_image_scale: 0.2 })
        .registrationTargetImageScale,
    ).toBe(0.2)
    expect(
      parseVisiumHdScalefactors({
        ...required,
        regist_target_img_scalef: 0.1,
        registration_target_image_scale: 0.2,
      }).registrationTargetImageScale,
    ).toBe(0.1)
  })

  it.each([null, 'scalefactors', 42, undefined, []])(
    'refuses %p, which is not an object',
    (value) => {
      expect(() => parseVisiumHdScalefactors(value)).toThrow(
        'Expected Visium HD scalefactors JSON to be an object.',
      )
    },
  )

  it.each(['microns_per_pixel', 'tissue_hires_scalef', 'tissue_lowres_scalef'])(
    'refuses a missing, non-numeric or non-positive %s, which every position is placed with',
    (key) => {
      const complete = {
        microns_per_pixel: 0.2213,
        tissue_hires_scalef: 0.0759,
        tissue_lowres_scalef: 0.0228,
      }
      const message = `Expected Visium HD scalefactors ${key} to be a positive number.`

      // Zero would collapse the grid onto the origin; a negative scale would
      // mirror it.
      for (const bad of [
        undefined,
        null,
        '0.2213',
        Number.NaN,
        Number.POSITIVE_INFINITY,
        0,
        -0.2213,
      ]) {
        expect(() => parseVisiumHdScalefactors({ ...complete, [key]: bad })).toThrow(
          message,
        )
      }
    },
  )

  it.each([
    'bin_size_um',
    'spot_diameter_fullres',
    'tissue_hires_image_width',
    'tissue_hires_image_height',
    'tissue_lowres_image_width',
    'tissue_lowres_image_height',
    'regist_target_img_scalef',
    'registration_target_image_scale',
  ])('refuses a %s that is present but not a finite number', (key) => {
    const complete = {
      microns_per_pixel: 0.2213,
      tissue_hires_scalef: 0.0759,
      tissue_lowres_scalef: 0.0228,
    }
    const message = `Expected Visium HD scalefactors ${key} to be a finite number.`

    expect(() => parseVisiumHdScalefactors({ ...complete, [key]: '16' })).toThrow(message)
    expect(() => parseVisiumHdScalefactors({ ...complete, [key]: Number.NaN })).toThrow(
      message,
    )
  })
})

describe('readVisiumHdScalefactors', () => {
  const url = `${BASE_URL}/binned_outputs/square_016um/spatial/scalefactors_json.json`
  const json = {
    microns_per_pixel: 0.2213,
    tissue_hires_scalef: 0.0759,
    tissue_lowres_scalef: 0.0228,
    bin_size_um: 16,
  }

  it('requests the file with GET and parses it', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(json))

    await expect(readVisiumHdScalefactors(url, { fetcher })).resolves.toEqual({
      micronsPerPixel: 0.2213,
      tissueHiresScale: 0.0759,
      tissueLowresScale: 0.0228,
      binSizeMicrometers: 16,
    })
    expect(fetcher).toHaveBeenCalledWith(url, { method: 'GET' })
    expect(fetcher.mock.calls[0]?.[1]).not.toHaveProperty('signal')
  })

  it('passes the abort signal to the request', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(json))
    const { signal } = new AbortController()

    await readVisiumHdScalefactors(url, { fetcher, signal })

    expect(fetcher).toHaveBeenCalledWith(url, { method: 'GET', signal })
  })

  it('uses the global fetch when no fetcher is given', async () => {
    const globalFetch = vi.fn(async () => Response.json(json))
    vi.stubGlobal('fetch', globalFetch)

    await expect(readVisiumHdScalefactors(url)).resolves.toMatchObject({
      micronsPerPixel: 0.2213,
    })
    expect(globalFetch).toHaveBeenCalledOnce()
  })

  it.each([403, 404, 500])('names the file and the HTTP %i status', async (status) => {
    const fetcher = vi.fn(async () => new Response(null, { status }))

    await expect(readVisiumHdScalefactors(url, { fetcher })).rejects.toThrow(
      `Unable to read Visium HD scalefactors at ${url}: HTTP ${status}`,
    )
  })

  it('refuses a body that is not JSON, or JSON that is not an object', async () => {
    await expect(
      readVisiumHdScalefactors(url, { fetcher: async () => new Response('<html>') }),
    ).rejects.toThrow(SyntaxError)
    await expect(
      readVisiumHdScalefactors(url, { fetcher: async () => Response.json(null) }),
    ).rejects.toThrow('Expected Visium HD scalefactors JSON to be an object.')
  })
})

describe('parseVisiumHdFeatureRows', () => {
  it('lists each gene once, sorted, from features.tsv rows as Space Ranger writes them', () => {
    expect(
      parseVisiumHdFeatureRows(
        [
          'ENSMUSG00000051951\tXkr4\tGene Expression',
          'ENSMUSG00000025902\tSox17\tGene Expression',
          'ENSMUSG00000025902\tSox17\tGene Expression',
          'ENSMUSG00000033845\tMrpl15\tGene Expression',
        ].join('\n'),
      ),
    ).toEqual(['Mrpl15', 'Sox17', 'Xkr4'])
  })

  it('skips comments and blank lines and reads CRLF line endings', () => {
    expect(
      parseVisiumHdFeatureRows(
        [
          '# features exported by Space Ranger',
          '',
          '   ',
          'ENSG1\tGad1\tGene Expression\r',
          'ENSG2\tActb\tGene Expression\r',
        ].join('\r\n'),
      ),
    ).toEqual(['Actb', 'Gad1'])
  })

  it('reads the name from the first column of a one-column list and counts a row without a feature type as a gene', () => {
    expect(parseVisiumHdFeatureRows('Gad1\nActb\n')).toEqual(['Actb', 'Gad1'])
    expect(parseVisiumHdFeatureRows('ENSG1\tGad1\n')).toEqual(['Gad1'])
  })

  it('drops features that are not genes', () => {
    expect(
      parseVisiumHdFeatureRows(
        [
          'ENSG1\tActb\tGene Expression',
          'ENSG2\tCD3\tAntibody Capture',
          'ENSG3\tNegControlProbe_00012\tGene Expression',
          'ENSG4\tNegControlCodeword_0501\tGene Expression',
          'ENSG5\tBLANK_0042\tGene Expression',
          'ENSG6\tTotal transcripts\tGene Expression',
          'ENSG7\tGad1\tgene',
        ].join('\n'),
      ),
    ).toEqual(['Actb', 'Gad1'])
  })

  it('returns an empty panel for an empty file', () => {
    expect(parseVisiumHdFeatureRows('')).toEqual([])
  })
})

describe('readVisiumHdFeatureGenePanel', () => {
  const featuresUrl = `${BASE_URL}/binned_outputs/square_016um/filtered_feature_bc_matrix/features.tsv.gz`
  const tsv = 'ENSG1\tGad1\tGene Expression\nENSG2\tActb\tGene Expression\n'

  it('inflates a gzipped features.tsv.gz and ignores trailing slashes on the base URL', async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array(gzipSync(tsv))))

    await expect(
      readVisiumHdFeatureGenePanel(`${BASE_URL}//`, bin(16), { fetcher }),
    ).resolves.toEqual(['Actb', 'Gad1'])
    expect(fetcher).toHaveBeenCalledWith(featuresUrl)
  })

  it('passes the abort signal to the request', async () => {
    const fetcher = vi.fn(async () => new Response(tsv))
    const { signal } = new AbortController()

    await readVisiumHdFeatureGenePanel(BASE_URL, bin(8), { fetcher, signal })

    expect(fetcher).toHaveBeenCalledWith(
      `${BASE_URL}/binned_outputs/square_008um/filtered_feature_bc_matrix/features.tsv.gz`,
      { signal },
    )
  })

  it('uses the global fetch when no fetcher is given', async () => {
    const globalFetch = vi.fn(async () => new Response(tsv))
    vi.stubGlobal('fetch', globalFetch)

    await expect(readVisiumHdFeatureGenePanel(BASE_URL, bin(16))).resolves.toEqual([
      'Actb',
      'Gad1',
    ])
    expect(globalFetch).toHaveBeenCalledWith(featuresUrl)
  })

  it('names the file and the HTTP status when it cannot be loaded', async () => {
    await expect(
      readVisiumHdFeatureGenePanel(BASE_URL, bin(16), {
        fetcher: async () => new Response(null, { status: 403 }),
      }),
    ).rejects.toThrow('Unable to load Visium HD features.tsv.gz: HTTP 403.')
  })
})

describe('parseVisiumHdTissuePositionRows', () => {
  it('reads Space Ranger positions into columns: pixel rows, array rows and columns, in-tissue flags', () => {
    const positions = parseVisiumHdTissuePositionRows([
      positionRow('s_016um_00000_00000-1', 1, 0, 0, 1000.5, 2000.25),
      positionRow('s_016um_00000_00001-1', 0, 0, 1, 1000.75, 2064.5),
    ])

    expect(positions.ids).toEqual(['s_016um_00000_00000-1', 's_016um_00000_00001-1'])
    expect(positions.inTissue).toEqual(Uint8Array.of(1, 0))
    expect(positions.arrayRows).toEqual(Int32Array.of(0, 0))
    expect(positions.arrayCols).toEqual(Int32Array.of(0, 1))
    expect(positions.fullresRows).toEqual(Float64Array.of(1000.5, 1000.75))
    expect(positions.fullresCols).toEqual(Float64Array.of(2000.25, 2064.5))
  })

  it('reads an empty file as no positions', () => {
    const positions = parseVisiumHdTissuePositionRows([])

    expect(positions.ids).toEqual([])
    expect(positions.inTissue).toHaveLength(0)
  })

  it('accepts in_tissue as a boolean, a number or a bigint, as writers type it', () => {
    const flags = [true, false, 1, 0, 1n, 0n]
    const positions = parseVisiumHdTissuePositionRows(
      flags.map((flag, index) =>
        positionRow(`bin-${index}`, flag, index, index, index * 64, index * 64),
      ),
    )

    expect(Array.from(positions.inTissue)).toEqual([1, 0, 1, 0, 1, 0])
  })

  it('accepts bigint integers and pixels, as an int64 Parquet column decodes', () => {
    const positions = parseVisiumHdTissuePositionRows([
      positionRow('bin-0', 1n, 7n, 9n, 4096n, 8192n),
    ])

    expect(positions.arrayRows[0]).toBe(7)
    expect(positions.arrayCols[0]).toBe(9)
    expect(positions.fullresRows[0]).toBe(4096)
    expect(positions.fullresCols[0]).toBe(8192)
  })

  it.each([2, -1, 0.5, '1', 'true', null, undefined, 2n, Number.NaN])(
    'refuses in_tissue %p, which is not 0 or 1',
    (flag) => {
      expect(() =>
        parseVisiumHdTissuePositionRows([{ ...VALID_ROW, in_tissue: flag }]),
      ).toThrow('Expected tissue_positions.parquet in_tissue to be 0 or 1.')
    },
  )

  it.each([1, null, undefined, 12n])(
    'refuses barcode %p, which is not a string',
    (barcode) => {
      expect(() => parseVisiumHdTissuePositionRows([{ ...VALID_ROW, barcode }])).toThrow(
        'Expected tissue_positions.parquet barcode to be a string.',
      )
    },
  )

  it.each(['array_row', 'array_col'])('refuses a fractional or non-numeric %s', (key) => {
    expect(() => parseVisiumHdTissuePositionRows([{ ...VALID_ROW, [key]: 1.5 }])).toThrow(
      `Expected tissue_positions.parquet ${key} to be an integer.`,
    )

    for (const bad of ['3', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        parseVisiumHdTissuePositionRows([{ ...VALID_ROW, [key]: bad }]),
      ).toThrow(`Expected tissue_positions.parquet ${key} to be numeric.`)
    }
  })

  it.each(['pxl_row_in_fullres', 'pxl_col_in_fullres'])(
    'refuses a non-finite or non-numeric %s',
    (key) => {
      for (const bad of ['2000', null, undefined, Number.NaN, Number.NEGATIVE_INFINITY]) {
        expect(() =>
          parseVisiumHdTissuePositionRows([{ ...VALID_ROW, [key]: bad }]),
        ).toThrow(`Expected tissue_positions.parquet ${key} to be numeric.`)
      }
    },
  )

  it('names the row that is missing from a sparse list', () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [VALID_ROW, , VALID_ROW] as unknown as Record<string, unknown>[]

    expect(() => parseVisiumHdTissuePositionRows(sparse)).toThrow(
      'Missing Visium HD tissue position row 1.',
    )
  })
})

describe('parseVisiumHdTissuePositionColumns', () => {
  it('reads the same positions as the row parser from decoded Parquet columns', () => {
    const rows = latticeRows(2, 3, (_row, col) => col === 2)
    const columns = Object.fromEntries(
      VISIUM_HD_TISSUE_POSITION_COLUMNS.map((name) => [
        name,
        rows.map((row) => row[name]),
      ]),
    )

    expect(parseVisiumHdTissuePositionColumns(columns)).toEqual(
      parseVisiumHdTissuePositionRows(rows),
    )
  })

  it('reads typed-array and bigint columns, as hyparquet decodes int64 and double', () => {
    const positions = parseVisiumHdTissuePositionColumns({
      barcode: ['s_016um_00000_00000-1', 's_016um_00001_00000-1'],
      in_tissue: BigInt64Array.of(1n, 0n),
      array_row: BigInt64Array.of(0n, 1n),
      array_col: Int32Array.of(0, 0),
      pxl_row_in_fullres: Float64Array.of(1000.5, 1064.75),
      pxl_col_in_fullres: Float64Array.of(2000.25, 2000.5),
    })

    expect(Array.from(positions.inTissue)).toEqual([1, 0])
    expect(Array.from(positions.arrayRows)).toEqual([0, 1])
    expect(Array.from(positions.fullresRows)).toEqual([1000.5, 1064.75])
    expect(Array.from(positions.fullresCols)).toEqual([2000.25, 2000.5])
  })

  it('refuses a file without a barcode column, rather than reading no bins', () => {
    expect(() =>
      parseVisiumHdTissuePositionColumns({
        in_tissue: [1],
        array_row: [0],
        array_col: [0],
        pxl_row_in_fullres: [1000],
        pxl_col_in_fullres: [2000],
      }),
    ).toThrow('Expected tissue_positions.parquet to have a barcode column.')
  })

  it('refuses a barcode that is not a string', () => {
    expect(() =>
      parseVisiumHdTissuePositionColumns({
        barcode: ['s_016um_00000_00000-1', 7],
        in_tissue: [1, 1],
        array_row: [0, 1],
        array_col: [0, 0],
        pxl_row_in_fullres: [1000, 1064],
        pxl_col_in_fullres: [2000, 2000],
      }),
    ).toThrow('Expected tissue_positions.parquet barcode to be a string.')
  })

  it('refuses a file whose columns are missing or shorter than its barcodes', () => {
    // readParquetColumns leaves out columns the file lacks.
    expect(() =>
      parseVisiumHdTissuePositionColumns({
        barcode: ['s_016um_00000_00000-1'],
        array_row: [0],
        array_col: [0],
        pxl_row_in_fullres: [1000],
        pxl_col_in_fullres: [2000],
      }),
    ).toThrow('Expected tissue_positions.parquet in_tissue to be 0 or 1.')
    expect(() =>
      parseVisiumHdTissuePositionColumns({
        barcode: ['bin-0', 'bin-1'],
        in_tissue: [1, 1],
        array_row: [0, 1],
        array_col: [0, 0],
        pxl_row_in_fullres: [1000],
        pxl_col_in_fullres: [2000, 2000],
      }),
    ).toThrow('Expected tissue_positions.parquet pxl_row_in_fullres to be numeric.')
  })

  it('refuses the same malformed values as the row parser', () => {
    const columns = (overrides: Record<string, unknown[]>) => ({
      barcode: ['bin-0'],
      in_tissue: [1],
      array_row: [0],
      array_col: [0],
      pxl_row_in_fullres: [1000],
      pxl_col_in_fullres: [2000],
      ...overrides,
    })

    expect(() => parseVisiumHdTissuePositionColumns(columns({ in_tissue: [2] }))).toThrow(
      'Expected tissue_positions.parquet in_tissue to be 0 or 1.',
    )
    expect(() =>
      parseVisiumHdTissuePositionColumns(columns({ array_col: [0.5] })),
    ).toThrow('Expected tissue_positions.parquet array_col to be an integer.')
    expect(() =>
      parseVisiumHdTissuePositionColumns(columns({ pxl_col_in_fullres: [Number.NaN] })),
    ).toThrow('Expected tissue_positions.parquet pxl_col_in_fullres to be numeric.')
  })
})

describe('readVisiumHdTissuePositions', () => {
  const POSITIONS_URL = `${BASE_URL}/binned_outputs/square_016um/spatial/tissue_positions.parquet`
  const POSITIONS_PATH = new URL(POSITIONS_URL).pathname

  // The fixture is the 6 × 5 grid of 16 µm bins from make_fixtures.py: pixel
  // row 100.5 + 64.25 row + 0.5 col, pixel column 200.25 + 64.5 col - 0.25
  // row, and the last column out of tissue.
  function expectFixturePositions(positions: VisiumHdTissuePositions): void {
    expect(positions.ids).toHaveLength(30)
    expect(positions.ids[0]).toBe('s_016um_00000_00000-1')
    expect(positions.ids[29]).toBe('s_016um_00005_00004-1')
    expect(positions.inTissue.reduce((sum, flag) => sum + flag, 0)).toBe(24)
    expect(positions.inTissue[3]).toBe(1)
    expect(positions.inTissue[4]).toBe(0)
    // Bin (row 1, col 1) is the sixth row of the file.
    expect(positions.arrayRows[6]).toBe(1)
    expect(positions.arrayCols[6]).toBe(1)
    expect(positions.fullresRows[6]).toBe(165.25)
    expect(positions.fullresCols[6]).toBe(264.5)
  }

  it('requires either a url or a file', async () => {
    await expect(readVisiumHdTissuePositions({})).rejects.toThrow(
      'readVisiumHdTissuePositions requires either url or file.',
    )
  })

  it('decodes a Parquet file given as a buffer, loading the compressors it needs', async () => {
    const loadCompressors = vi.fn(async () => parquetCompressors)

    expectFixturePositions(
      await readVisiumHdTissuePositions({
        file: bufferOf(POSITIONS_FIXTURE),
        loadCompressors,
      }),
    )
    expect(loadCompressors).toHaveBeenCalledOnce()
  })

  it('does not load compressors when they are given', async () => {
    const loadCompressors = vi.fn(async () => parquetCompressors)

    await readVisiumHdTissuePositions({
      file: bufferOf(POSITIONS_FIXTURE),
      compressors: parquetCompressors,
      loadCompressors,
    })

    expect(loadCompressors).not.toHaveBeenCalled()
  })

  it('loads the default compressors when none are given', async () => {
    expectFixturePositions(
      await readVisiumHdTissuePositions({ file: bufferOf(POSITIONS_FIXTURE) }),
    )
  })

  it('stops after the row limit', async () => {
    const positions = await readVisiumHdTissuePositions({
      file: bufferOf(POSITIONS_FIXTURE),
      limit: 7,
    })

    expect(positions.ids).toHaveLength(7)
    expect(positions.ids[6]).toBe('s_016um_00001_00001-1')
    expect(positions.arrayRows).toHaveLength(7)
    expect(positions.fullresCols).toHaveLength(7)
  })

  it('reads a file by URL with ranged requests, asking its size with a HEAD', async () => {
    const requests: ServedRequest[] = []

    const positions = await readVisiumHdTissuePositions({
      url: POSITIONS_URL,
      fetcher: serveFiles({ [POSITIONS_PATH]: POSITIONS_FIXTURE }, requests),
      byteRangeCache: null,
    })

    expectFixturePositions(positions)
    expect(requests.filter((request) => request.method === 'HEAD')).toHaveLength(1)
    expect(requests.some((request) => request.range !== null)).toBe(true)
  })

  it("sends no HEAD when detection's size is given", async () => {
    const requests: ServedRequest[] = []

    expectFixturePositions(
      await readVisiumHdTissuePositions({
        url: POSITIONS_URL,
        head: { byteLength: POSITIONS_FIXTURE.byteLength, validator: '"head-v1"' },
        fetcher: serveFiles({ [POSITIONS_PATH]: POSITIONS_FIXTURE }, requests),
        byteRangeCache: null,
      }),
    )
    expect(requests.map((request) => request.method)).not.toContain('HEAD')
  })

  it.each([
    ['the size HEAD', undefined],
    ['the first ranged read', { byteLength: POSITIONS_FIXTURE.byteLength }],
  ])('stops %s when the abort signal fires', async (_label, head) => {
    const controller = new AbortController()
    const fetcher = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason)
          })
        }),
    )
    const read = readVisiumHdTissuePositions({
      url: POSITIONS_URL,
      ...(head === undefined ? {} : { head }),
      signal: controller.signal,
      fetcher,
      byteRangeCache: null,
    })

    await vi.waitFor(() => {
      expect(fetcher).toHaveBeenCalled()
    })
    controller.abort(new DOMException('Cancelled', 'AbortError'))

    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
  })

  it("versions cached footer ranges by detection's validator, else by the HEAD reply's", async () => {
    const versionsWith = async (
      head: { byteLength: number; validator?: string } | undefined,
    ) => {
      const keys: ByteRangeCacheKey[] = []
      const byteRangeCache: PersistentByteRangeCache = {
        read: async () => null,
        write: async (key) => {
          keys.push(key)
        },
      }

      await readVisiumHdTissuePositions({
        url: POSITIONS_URL,
        ...(head === undefined ? {} : { head }),
        fetcher: serveFiles({ [POSITIONS_PATH]: POSITIONS_FIXTURE }, [], '"bucket-etag"'),
        byteRangeCache,
      })

      return [...new Set(keys.map((key) => key.version))]
    }
    const size = POSITIONS_FIXTURE.byteLength

    await expect(
      versionsWith({ byteLength: size, validator: '"head-etag"' }),
    ).resolves.toEqual([`${size} "head-etag"`])
    await expect(versionsWith(undefined)).resolves.toEqual([`${size} "bucket-etag"`])
  })

  it('reports a file that is not there with the HTTP status', async () => {
    await expect(
      readVisiumHdTissuePositions({
        url: POSITIONS_URL,
        fetcher: serveFiles({}),
        byteRangeCache: null,
      }),
    ).rejects.toThrow(/404/)
  })

  it('reads through the shared byte-range cache when none is given', async () => {
    expectFixturePositions(
      await readVisiumHdTissuePositions({
        url: POSITIONS_URL,
        fetcher: serveFiles({ [POSITIONS_PATH]: POSITIONS_FIXTURE }),
      }),
    )
  })

  // hyparquet throws these when a data page ends early, and no other Parquet
  // read message says so. Pages are cut to `keep` bytes after the footer.
  function truncatedPages(keep: number): AsyncBuffer {
    let reads = 0

    return {
      byteLength: POSITIONS_FIXTURE.byteLength,
      slice: (start, end) => {
        reads += 1
        // The first read is the footer, which the column read starts from.
        return reads === 1
          ? POSITIONS_FIXTURE.slice(start, end).buffer
          : POSITIONS_FIXTURE.slice(start, start + keep).buffer
      },
    }
  }

  it.each([
    [4, /Offset is outside the bounds of the DataView/],
    [16, /Invalid typed array length: 86/],
  ])(
    'explains a file whose pages are cut short (%i bytes) as a decode failure of tissue_positions.parquet',
    async (keep, reason) => {
      const failure = await readVisiumHdTissuePositions({
        file: truncatedPages(keep),
        compressors: parquetCompressors,
      }).catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(VisiumHdTissuePositionsDecodeError)
      expect((failure as Error).name).toBe('ParquetDecodeError')
      expect((failure as Error).message).toMatch(
        /^Unable to decode tissue_positions\.parquet while reading columns \(barcode, in_tissue, array_row, array_col, pxl_row_in_fullres, pxl_col_in_fullres\)\. The file was reachable, but the browser Parquet reader failed on the provided tissue_positions\.parquet file: /,
      )
      expect((failure as Error).message).toMatch(reason)
    },
  )

  it('leaves other Parquet failures as they are', async () => {
    // 8 bytes cut the footer's Thrift struct, which is a different failure.
    const failure = await readVisiumHdTissuePositions({
      file: truncatedPages(8),
      compressors: parquetCompressors,
    }).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(VisiumHdTissuePositionsDecodeError)
    expect((failure as Error).message).toBe('thrift struct ended without STOP')
  })

  describe('with a row reader', () => {
    const file = bufferOf(POSITIONS_FIXTURE)

    it('hands the reader the columns, the compressors and the row limit', async () => {
      const readObjects = vi.fn<VisiumHdParquetObjectReader>(async () => [VALID_ROW])

      const positions = await readVisiumHdTissuePositions({
        file,
        readObjects,
        compressors: parquetCompressors,
        limit: 12,
      })

      expect(readObjects).toHaveBeenCalledWith({
        file,
        columns: VISIUM_HD_TISSUE_POSITION_COLUMNS,
        rowFormat: 'object',
        compressors: parquetCompressors,
        rowEnd: 12,
      })
      expect(positions.ids).toEqual(['s_016um_00001_00002-1'])
      expect(positions.fullresRows[0]).toBe(1064)
    })

    it('omits the row limit when there is none', async () => {
      const readObjects = vi.fn<VisiumHdParquetObjectReader>(async () => [VALID_ROW])

      await readVisiumHdTissuePositions({
        file,
        readObjects,
        compressors: parquetCompressors,
      })

      expect(readObjects.mock.calls[0]?.[0]).not.toHaveProperty('rowEnd')
    })

    it('refuses rows that fail validation, naming the column', async () => {
      await expect(
        readVisiumHdTissuePositions({
          file,
          compressors: parquetCompressors,
          readObjects: async () => [{ ...VALID_ROW, in_tissue: 3 }],
        }),
      ).rejects.toThrow('Expected tissue_positions.parquet in_tissue to be 0 or 1.')
    })

    it.each([
      ['Offset is outside the bounds of the DataView'],
      ['Invalid typed array length: 4096'],
    ])(
      'names the file and the columns when the reader fails with "%s"',
      async (reason) => {
        const failure = await readVisiumHdTissuePositions({
          url: POSITIONS_URL,
          file,
          compressors: parquetCompressors,
          readObjects: async () => {
            throw new RangeError(reason)
          },
        }).catch((error: unknown) => error)

        expect(failure).toBeInstanceOf(VisiumHdTissuePositionsDecodeError)
        expect((failure as Error).message).toBe(
          `Unable to decode tissue_positions.parquet while reading columns (${VISIUM_HD_TISSUE_POSITION_COLUMNS.join(', ')}). The file was reachable, but the browser Parquet reader failed on tissue_positions.parquet at ${POSITIONS_URL}: ${reason}.`,
        )
      },
    )

    it('says "the provided file" when it was not read from a URL', async () => {
      await expect(
        readVisiumHdTissuePositions({
          file,
          compressors: parquetCompressors,
          readObjects: async () => {
            throw new RangeError('Invalid typed array length: 8')
          },
        }),
      ).rejects.toThrow(
        'the browser Parquet reader failed on the provided tissue_positions.parquet file: Invalid typed array length: 8.',
      )
    })

    it('reports a failure that is not an Error by its text', async () => {
      await expect(
        readVisiumHdTissuePositions({
          file,
          compressors: parquetCompressors,
          readObjects: async () => {
            throw 'Offset is outside the bounds of the DataView'
          },
        }),
      ).rejects.toThrow(
        'failed on the provided tissue_positions.parquet file: Offset is outside the bounds of the DataView.',
      )
    })

    it('rethrows any other failure unchanged', async () => {
      const failure = new Error('network down')

      await expect(
        readVisiumHdTissuePositions({
          file,
          compressors: parquetCompressors,
          readObjects: async () => {
            throw failure
          },
        }),
      ).rejects.toBe(failure)
    })
  })
})

describe('createVisiumHdBinnedOverview', () => {
  const bin16 = bin(16)

  it('places each bin at its pixel position times micronsPerPixel, pixel columns being x and pixel rows y', () => {
    const positions = parseVisiumHdTissuePositionRows(latticeRows(3, 4))

    const overview = createVisiumHdBinnedOverview(bin16, positions, scalefactors)

    // Bin (0, 0) is at pixel (row 1000, col 2000): 500 µm across, 250 µm down.
    expectBasis(overview.grid.basis, {
      origin: [2000 * MICRONS_PER_PIXEL, 1000 * MICRONS_PER_PIXEL],
      rowStep: [0, 16],
      colStep: [16, 0],
    })
    expect(gridCellCenter(overview.grid.basis, 2, 3)).toEqual({
      x: expect.closeTo(548, 6),
      y: expect.closeTo(282, 6),
    })
  })

  it("scales the same pixels by the dataset's own micronsPerPixel", () => {
    const positions = parseVisiumHdTissuePositionRows(latticeRows(3, 4))

    const overview = createVisiumHdBinnedOverview(bin16, positions, {
      ...scalefactors,
      micronsPerPixel: 0.2213,
    })

    // The lattice pitch is 64 px, so the bin pitch is 64 × 0.2213 µm.
    expectBasis(overview.grid.basis, {
      origin: [2000 * 0.2213, 1000 * 0.2213],
      rowStep: [0, 64 * 0.2213],
      colStep: [64 * 0.2213, 0],
    })
  })

  it('keeps the dataset scalefactors, with both tissue image scales and sizes, as read', () => {
    const full: VisiumHdScalefactors = {
      ...scalefactors,
      binSizeMicrometers: 16,
      spotDiameterFullres: 64,
      tissueHiresImageWidth: 6000,
      tissueHiresImageHeight: 5143,
      tissueLowresImageWidth: 600,
      tissueLowresImageHeight: 514,
    }

    const overview = createVisiumHdBinnedOverview(
      bin16,
      parseVisiumHdTissuePositionRows(latticeRows(2, 2)),
      full,
    )

    expect(overview.scalefactors).toBe(full)
  })

  it('keeps only in-tissue bins unless asked for the rest', () => {
    // The last column is off the tissue.
    const positions = parseVisiumHdTissuePositionRows(
      latticeRows(3, 4, (_row, col) => col === 3),
    )

    const tissueOnly = createVisiumHdBinnedOverview(bin16, positions, scalefactors)
    const everything = createVisiumHdBinnedOverview(bin16, positions, scalefactors, {
      includeOutOfTissue: true,
    })
    const explicitDefault = createVisiumHdBinnedOverview(bin16, positions, scalefactors, {
      includeOutOfTissue: false,
    })

    expect(tissueOnly.gridCells.ids).toHaveLength(9)
    expect(tissueOnly.gridCells.ids).not.toContain('s_016um_00000_00003-1')
    expect(Array.from(tissueOnly.inTissue)).toEqual(new Array<number>(9).fill(1))
    expect(tissueOnly.grid.bounds).toEqual({ minRow: 0, maxRow: 2, minCol: 0, maxCol: 2 })
    expect(explicitDefault.gridCells.ids).toEqual(tissueOnly.gridCells.ids)

    expect(everything.gridCells.ids).toHaveLength(12)
    expect(everything.grid.bounds).toEqual({ minRow: 0, maxRow: 2, minCol: 0, maxCol: 3 })
    expect(Array.from(everything.inTissue)).toEqual([1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0])
    // Row, column and pixel values stay aligned with their bins.
    expect(everything.gridCells.ids[7]).toBe('s_016um_00001_00003-1')
    expect(everything.gridCells.rows[7]).toBe(1)
    expect(everything.gridCells.cols[7]).toBe(3)
    expect(everything.fullresRows[7]).toBe(1064)
    expect(everything.fullresCols[7]).toBe(2192)
  })

  it('refuses a slide with nothing in tissue, or with no positions at all', () => {
    const message = 'No Visium HD tissue positions were retained for the binned overview.'

    expect(() =>
      createVisiumHdBinnedOverview(
        bin16,
        parseVisiumHdTissuePositionRows(latticeRows(2, 2, () => true)),
        scalefactors,
      ),
    ).toThrow(message)
    expect(() =>
      createVisiumHdBinnedOverview(
        bin16,
        parseVisiumHdTissuePositionRows([]),
        scalefactors,
        { includeOutOfTissue: true },
      ),
    ).toThrow(message)
  })

  it('does not fit a basis through fewer than three bins, but places a single bin on a given one', () => {
    const two = parseVisiumHdTissuePositionRows(latticeRows(1, 2))
    const one = parseVisiumHdTissuePositionRows(latticeRows(1, 1))
    const basis: SpatialGridBasis = {
      origin: { x: micrometers(500), y: micrometers(250) },
      rowStep: { x: micrometers(0), y: micrometers(16) },
      colStep: { x: micrometers(16), y: micrometers(0) },
    }

    expect(() => createVisiumHdBinnedOverview(bin16, two, scalefactors)).toThrow(
      'At least three grid samples are required to fit a basis.',
    )

    const overview = createVisiumHdBinnedOverview(bin16, one, scalefactors, { basis })

    expect(overview.grid.basis).toBe(basis)
    expect(overview.gridCells.ids).toEqual(['s_016um_00000_00000-1'])
    expect(overview.grid.bounds).toEqual({ minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 })
  })

  it('uses a given basis instead of fitting one, and skips the sample-count check', () => {
    // These pixels fit no lattice: the given basis must be what is used.
    const positions = parseVisiumHdTissuePositionRows([
      positionRow('a', 1, 0, 0, 10, 10),
      positionRow('b', 1, 0, 1, 500, 20),
      positionRow('c', 1, 1, 0, 30, 900),
    ])
    const basis: SpatialGridBasis = {
      origin: { x: micrometers(1), y: micrometers(2) },
      rowStep: { x: micrometers(0), y: micrometers(8) },
      colStep: { x: micrometers(8), y: micrometers(0) },
    }

    const overview = createVisiumHdBinnedOverview(bin16, positions, scalefactors, {
      basis,
      maxBasisFitSamples: 1,
    })

    expect(overview.grid.basis).toBe(basis)
  })

  it.each([0, 2, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses maxBasisFitSamples %f, which cannot fit a basis',
    (maxBasisFitSamples) => {
      expect(() =>
        createVisiumHdBinnedOverview(
          bin16,
          parseVisiumHdTissuePositionRows(latticeRows(3, 3)),
          scalefactors,
          { maxBasisFitSamples },
        ),
      ).toThrow(new RangeError('Visium HD basis fitting needs at least three samples.'))
    },
  )

  it('fits the basis from a bounded sample of bins, always keeping the first three', () => {
    // Bin 100 of a 20 × 20 lattice is the one outlier, far from its place.
    const rows = latticeRows(20, 20)
    rows[100] = { ...rows[100], pxl_row_in_fullres: 90_000 }
    const positions = parseVisiumHdTissuePositionRows(rows)
    const exact = {
      origin: [500, 250] as const,
      rowStep: [0, 16] as const,
      colStep: [16, 0] as const,
    }

    // Every ceil(400 / 9) = 45th bin is fitted, which skips bin 100.
    const sampled = createVisiumHdBinnedOverview(bin16, positions, scalefactors, {
      maxBasisFitSamples: 9,
    })
    const all = createVisiumHdBinnedOverview(bin16, positions, scalefactors)

    expectBasis(sampled.grid.basis, exact)
    expect(all.grid.basis.origin.y).not.toBeCloseTo(250, 0)
    // The grid still holds every bin.
    expect(sampled.gridCells.ids).toHaveLength(400)

    // Four bins and three samples is a stride of two, but bins 0, 1 and 2 are
    // all kept: with the stride alone only two would be, too few to fit.
    const four = latticeRows(2, 2)
    four[3] = { ...four[3], pxl_row_in_fullres: 90_000 }
    expectBasis(
      createVisiumHdBinnedOverview(
        bin16,
        parseVisiumHdTissuePositionRows(four),
        scalefactors,
        { maxBasisFitSamples: 3 },
      ).grid.basis,
      exact,
    )
  })

  it.each([2, 8, 16] as const)(
    'names the %i µm grid and gives the source paths of its tier',
    (size) => {
      const tier = bin(size)
      const label = String(size).padStart(3, '0')

      const overview = createVisiumHdBinnedOverview(
        tier,
        parseVisiumHdTissuePositionRows(latticeRows(2, 2)),
        scalefactors,
      )

      expect(overview.binSizeMicrometers).toBe(size)
      expect(overview.grid.id).toBe(`visium-hd-square-${label}um`)
      expect(overview.grid.binSizeMicrometers).toBe(micrometers(size))
      expect(overview.gridCells.gridId).toBe(overview.grid.id)
      expect(overview.gridCells.kind).toBe('grid-cells')
      expect(overview.sourcePaths).toEqual({
        tissuePositions: `binned_outputs/square_${label}um/spatial/tissue_positions.parquet`,
        scalefactors: `binned_outputs/square_${label}um/spatial/scalefactors_json.json`,
        tissueHiresImage: `binned_outputs/square_${label}um/spatial/tissue_hires_image.png`,
        tissueLowresImage: `binned_outputs/square_${label}um/spatial/tissue_lowres_image.png`,
        filteredMatrixH5: `binned_outputs/square_${label}um/filtered_feature_bc_matrix.h5`,
        filteredMatrixBarcodes: `binned_outputs/square_${label}um/filtered_feature_bc_matrix/barcodes.tsv.gz`,
      })
    },
  )
})

describe('createVisiumHdBinnedOverviewFromSquareBarcodes', () => {
  const bin2 = bin(2)
  const basis2: SpatialGridBasis = {
    origin: { x: micrometers(500), y: micrometers(250) },
    rowStep: { x: micrometers(0), y: micrometers(2) },
    colStep: { x: micrometers(2), y: micrometers(0) },
  }

  it('refuses an empty barcode list', () => {
    expect(() =>
      createVisiumHdBinnedOverviewFromSquareBarcodes(
        bin2,
        {
          binSizeMicrometers: 2,
          ids: [],
          rows: new Int32Array(0),
          cols: new Int32Array(0),
        },
        scalefactors,
        basis2,
      ),
    ).toThrow(
      'No Visium HD filtered matrix barcodes were available for the binned overview.',
    )
  })

  it.each([
    [8, 2],
    [16, 8],
  ] as const)('refuses %i µm barcodes for a %i µm tier', (barcodeSize, tierSize) => {
    const barcodes = {
      binSizeMicrometers: barcodeSize,
      ids: [`s_${String(barcodeSize).padStart(3, '0')}um_00001_00002-1`],
      rows: Int32Array.of(1),
      cols: Int32Array.of(2),
    }

    expect(() =>
      createVisiumHdBinnedOverviewFromSquareBarcodes(
        bin(tierSize),
        barcodes,
        scalefactors,
        basis2,
      ),
    ).toThrow(`Expected ${tierSize} µm barcodes, received ${barcodeSize} µm.`)
  })

  it('gives each bin the pixel position of its centre, dividing micrometres by micronsPerPixel', () => {
    const overview = createVisiumHdBinnedOverviewFromSquareBarcodes(
      bin2,
      barcodeColumns([
        's_002um_00000_00000-1',
        's_002um_00010_00020-1',
        's_002um_00003_00001-1',
      ]),
      scalefactors,
      basis2,
    )

    // Bin (10, 20) is centred at x 500 + 2 × 20 = 540 µm, y 250 + 2 × 10 = 270
    // µm: pixel column 2160, pixel row 1080 at 0.25 µm per pixel. Bin (3, 1)
    // is at x 502 µm, y 256 µm: pixel column 2008, pixel row 1024.
    expect(Array.from(overview.fullresCols)).toEqual([2000, 2160, 2008])
    expect(Array.from(overview.fullresRows)).toEqual([1000, 1080, 1024])
    expect(overview.grid.basis).toBe(basis2)
    expect(overview.grid.bounds).toEqual({ minRow: 0, maxRow: 10, minCol: 0, maxCol: 20 })
    expect(Array.from(overview.gridCells.rows)).toEqual([0, 10, 3])
    expect(Array.from(overview.gridCells.cols)).toEqual([0, 20, 1])
  })

  it('inverts the pixel placement of createVisiumHdBinnedOverview for a skewed basis and another scale', () => {
    const skewed: SpatialGridBasis = {
      origin: { x: micrometers(113.7), y: micrometers(61.3) },
      rowStep: { x: micrometers(0.1), y: micrometers(2) },
      colStep: { x: micrometers(2), y: micrometers(-0.05) },
    }
    const factors = { ...scalefactors, micronsPerPixel: 0.2213 }
    const overview = createVisiumHdBinnedOverviewFromSquareBarcodes(
      bin2,
      barcodeColumns(['s_002um_00004_00007-1', 's_002um_00123_00456-1']),
      factors,
      skewed,
    )

    for (const [index, [row, col]] of [
      [4, 7],
      [123, 456],
    ].entries()) {
      const center = gridCellCenter(skewed, row ?? 0, col ?? 0)

      expect((overview.fullresCols[index] ?? 0) * 0.2213).toBeCloseTo(center.x, 9)
      expect((overview.fullresRows[index] ?? 0) * 0.2213).toBeCloseTo(center.y, 9)
    }
  })

  it('marks every bin in tissue, since filtered barcodes are the bins under tissue', () => {
    const overview = createVisiumHdBinnedOverviewFromSquareBarcodes(
      bin2,
      barcodeColumns(['s_002um_00000_00000-1', 's_002um_00000_00001-1']),
      scalefactors,
      basis2,
    )

    expect(Array.from(overview.inTissue)).toEqual([1, 1])
    expect(overview.grid.id).toBe('visium-hd-square-002um')
    expect(overview.sourcePaths.tissueHiresImage).toBe(
      'binned_outputs/square_002um/spatial/tissue_hires_image.png',
    )
    expect(overview.sourcePaths.tissueLowresImage).toBe(
      'binned_outputs/square_002um/spatial/tissue_lowres_image.png',
    )
  })
})

describe('visiumHdGridBasisFromFeatureSlice', () => {
  // Spots 2 µm apart: pixel col = 8 col + 100, pixel row = 8 row + 50, which is
  // x = 2 col + 25 µm, y = 2 row + 12.5 µm at 0.25 µm per pixel.
  const metadata: VisiumFeatureSliceMetadata = {
    nrows: 100,
    ncols: 200,
    spotPitchMicrometers: 2,
    spotToFullresTransform: [8, 0, 100, 0, 8, 50, 0, 0, 1],
  }

  it('gives no basis for a file without a spot transform', () => {
    const withoutTransform: VisiumFeatureSliceMetadata = {
      nrows: metadata.nrows,
      ncols: metadata.ncols,
      spotPitchMicrometers: metadata.spotPitchMicrometers,
    }

    expect(
      visiumHdGridBasisFromFeatureSlice(withoutTransform, scalefactors, 2),
    ).toBeNull()
  })

  it('places 2 µm bins on the spot lattice', () => {
    const basis = visiumHdGridBasisFromFeatureSlice(metadata, scalefactors, 2)

    expect(basis).not.toBeNull()
    expectBasis(basis as SpatialGridBasis, {
      origin: [25, 12.5],
      rowStep: [0, 2],
      colStep: [2, 0],
    })
  })

  it.each([
    [8, [28, 15.5], 8],
    [16, [32, 19.5], 16],
  ] as const)(
    'centres a %i µm bin on the block of 2 µm spots that nests in it',
    (size, origin, step) => {
      const basis = visiumHdGridBasisFromFeatureSlice(metadata, scalefactors, size)

      // Spots 0..3 (8 µm) or 0..7 (16 µm) are centred at 25 + 3 µm or 25 + 7 µm.
      expectBasis(basis as SpatialGridBasis, {
        origin,
        rowStep: [0, step],
        colStep: [step, 0],
      })
    },
  )

  it('follows a transform that rotates and skews, from spot (col, row) to pixel (col, row)', () => {
    const basis = visiumHdGridBasisFromFeatureSlice(
      {
        ...metadata,
        spotToFullresTransform: [8, 0.4, 100, -0.2, 8, 50, 0, 0, 1],
      },
      scalefactors,
      2,
    )

    // pixel col = 8 col + 0.4 row + 100; pixel row = -0.2 col + 8 row + 50.
    expectBasis(basis as SpatialGridBasis, {
      origin: [25, 12.5],
      rowStep: [0.1, 2],
      colStep: [2, -0.05],
    })
  })

  it('divides by the projective weight', () => {
    const basis = visiumHdGridBasisFromFeatureSlice(
      { ...metadata, spotToFullresTransform: [16, 0, 200, 0, 16, 100, 0, 0, 2] },
      scalefactors,
      2,
    )

    // Every pixel is halved by w = 2, so this is the transform above.
    expectBasis(basis as SpatialGridBasis, {
      origin: [25, 12.5],
      rowStep: [0, 2],
      colStep: [2, 0],
    })
  })

  it('converts pixels to micrometres with micronsPerPixel', () => {
    const basis = visiumHdGridBasisFromFeatureSlice(
      metadata,
      { micronsPerPixel: 0.125 },
      2,
    )

    // The same pixels at half the scale: x = col + 12.5 µm, y = row + 6.25 µm.
    expectBasis(basis as SpatialGridBasis, {
      origin: [12.5, 6.25],
      rowStep: [0, 1],
      colStep: [1, 0],
    })
  })

  it('fits an affine basis to a slightly projective transform, within a fraction of a spot', () => {
    const basis = visiumHdGridBasisFromFeatureSlice(
      { ...metadata, spotToFullresTransform: [8, 0, 100, 0, 8, 50, 1e-5, 0, 1] },
      scalefactors,
      2,
    ) as SpatialGridBasis

    // The middle spot (row 50, col 100) is at x 225 µm × 1 / (1 + 1e-3).
    const middle = gridCellCenter(basis, 50, 100)

    expect(middle.x).toBeCloseTo(225 / 1.001, 0)
    expect(middle.y).toBeCloseTo(112.5 / 1.001, 0)
  })

  it('refuses bin sizes that are not a whole number of spot pitches', () => {
    expect(() =>
      visiumHdGridBasisFromFeatureSlice(
        { ...metadata, spotPitchMicrometers: 3 },
        scalefactors,
        8,
      ),
    ).toThrow(RangeError)
    expect(() =>
      visiumHdGridBasisFromFeatureSlice(
        { ...metadata, spotPitchMicrometers: 8 },
        scalefactors,
        2,
      ),
    ).toThrow(/Nested grid scale factor must be a positive integer, received 0\.25\./)
  })
})

describe('coarsenVisiumHdBinnedOverview', () => {
  const basis2: SpatialGridBasis = {
    origin: { x: micrometers(100), y: micrometers(40) },
    rowStep: { x: micrometers(0), y: micrometers(2) },
    colStep: { x: micrometers(2), y: micrometers(0) },
  }

  function twoMicrometerOverview() {
    return createVisiumHdBinnedOverviewFromSquareBarcodes(
      bin(2),
      barcodeColumns([
        's_002um_00000_00000-1',
        's_002um_00001_00001-1',
        's_002um_00003_00002-1',
        's_002um_00004_00000-1',
        's_002um_00007_00007-1',
        's_002um_00008_00009-1',
      ]),
      scalefactors,
      basis2,
    )
  }

  it('groups 2 µm bins into the 8 µm bins that hold them, named as Space Ranger names them', () => {
    const source = twoMicrometerOverview()

    const coarse = coarsenVisiumHdBinnedOverview(source, 8)

    expect(coarse.binSizeMicrometers).toBe(8)
    expect(coarse.grid.id).toBe('visium-hd-square-008um')
    expect(coarse.grid.binSizeMicrometers).toBe(micrometers(8))
    expect(coarse.gridCells.gridId).toBe('visium-hd-square-008um')
    // Rows 0-3 by columns 0-3 hold the first three 2 µm bins, rows 4-7 hold
    // (4, 0) and (7, 7) apart, and (8, 9) is in coarse bin (2, 2).
    expect(coarse.gridCells.ids).toEqual([
      's_008um_00000_00000-1',
      's_008um_00001_00000-1',
      's_008um_00001_00001-1',
      's_008um_00002_00002-1',
    ])
    expect(Array.from(coarse.gridCells.rows)).toEqual([0, 1, 1, 2])
    expect(Array.from(coarse.gridCells.cols)).toEqual([0, 0, 1, 2])
    expect(coarse.grid.bounds).toEqual({ minRow: 0, maxRow: 2, minCol: 0, maxCol: 2 })
    expect(Array.from(coarse.inTissue)).toEqual([1, 1, 1, 1])
    expect(coarse.scalefactors).toBe(source.scalefactors)
    expect(coarse.sourcePaths).toBe(source.sourcePaths)
  })

  it('centres each coarse bin on the block of finer bins it holds, in pixels', () => {
    const coarse = coarsenVisiumHdBinnedOverview(twoMicrometerOverview(), 8)

    // 2 µm bins 0..3 are centred 100, 102, 104, 106 µm across: coarse bin (0, 0)
    // is at 103 µm, and each coarse step is 8 µm.
    expectBasis(coarse.grid.basis, {
      origin: [103, 43],
      rowStep: [0, 8],
      colStep: [8, 0],
    })
    // Coarse bin (1, 1) is at x 111 µm, y 51 µm: pixel column 444, row 204.
    expect(coarse.fullresCols[2]).toBeCloseTo(444, 9)
    expect(coarse.fullresRows[2]).toBeCloseTo(204, 9)
    expect(coarse.fullresCols[0]).toBeCloseTo(412, 9)
    expect(coarse.fullresRows[0]).toBeCloseTo(172, 9)
  })

  it('coarsens to 16 µm, and from an 8 µm overview', () => {
    const fromTwo = coarsenVisiumHdBinnedOverview(twoMicrometerOverview(), 16)

    // (0, 0)..(7, 7) fall in coarse bin (0, 0); (8, 9) is in (1, 1).
    expect(fromTwo.gridCells.ids).toEqual([
      's_016um_00000_00000-1',
      's_016um_00001_00001-1',
    ])
    expect(fromTwo.grid.bounds).toEqual({ minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 })

    const fromEight = coarsenVisiumHdBinnedOverview(
      coarsenVisiumHdBinnedOverview(twoMicrometerOverview(), 8),
      16,
    )

    expect(fromEight.gridCells.ids).toEqual(fromTwo.gridCells.ids)
    expectBasis(fromEight.grid.basis, {
      origin: [fromTwo.grid.basis.origin.x, fromTwo.grid.basis.origin.y],
      rowStep: [0, 16],
      colStep: [16, 0],
    })
  })

  it('refuses to coarsen to a finer bin size than the overview has', () => {
    const eight = coarsenVisiumHdBinnedOverview(twoMicrometerOverview(), 8)

    expect(() => coarsenVisiumHdBinnedOverview(eight, 2)).toThrow(
      /Nested grid scale factor must be a positive integer, received 0\.25\./,
    )
  })
})

describe('readVisiumHdBinnedOverview', () => {
  const POSITIONS_PATH =
    '/visium/binned_outputs/square_016um/spatial/tissue_positions.parquet'
  const SCALEFACTORS_PATH =
    '/visium/binned_outputs/square_016um/spatial/scalefactors_json.json'
  const POSITIONS_URL = `${BASE_URL}/binned_outputs/square_016um/spatial/tissue_positions.parquet`
  const SCALEFACTORS_URL = `${BASE_URL}/binned_outputs/square_016um/spatial/scalefactors_json.json`
  const SCALEFACTORS_JSON = JSON.stringify({
    spot_diameter_fullres: 64,
    bin_size_um: 16,
    microns_per_pixel: MICRONS_PER_PIXEL,
    regist_target_img_scalef: 0.0625,
    tissue_hires_scalef: 0.0625,
    tissue_lowres_scalef: 0.00625,
  })

  function files() {
    return {
      [POSITIONS_PATH]: POSITIONS_FIXTURE,
      [SCALEFACTORS_PATH]: SCALEFACTORS_JSON,
    }
  }

  it('reads a tier from its files into an overview in micrometres', async () => {
    const requests: ServedRequest[] = []

    const overview = await readVisiumHdBinnedOverview({
      baseUrl: `${BASE_URL}/`,
      bin: bin(16),
      fetcher: serveFiles(files(), requests),
      byteRangeCache: null,
    })

    // 24 of the fixture's 30 bins are in tissue.
    expect(overview.gridCells.ids).toHaveLength(24)
    expect(overview.gridCells.ids).not.toContain('s_016um_00000_00004-1')
    expect(overview.grid.bounds).toEqual({ minRow: 0, maxRow: 5, minCol: 0, maxCol: 3 })
    // pixel row 100.5 + 64.25 row + 0.5 col, pixel column 200.25 + 64.5 col -
    // 0.25 row, at 0.25 µm per pixel.
    expectBasis(overview.grid.basis, {
      origin: [50.0625, 25.125],
      rowStep: [-0.0625, 16.0625],
      colStep: [16.125, 0.125],
    })
    expect(overview.scalefactors).toEqual({
      micronsPerPixel: MICRONS_PER_PIXEL,
      tissueHiresScale: 0.0625,
      tissueLowresScale: 0.00625,
      binSizeMicrometers: 16,
      spotDiameterFullres: 64,
      registrationTargetImageScale: 0.0625,
    })
    expect(requests.map((request) => request.method)).toContain('HEAD')
  })

  it("keeps out-of-tissue bins when asked, and uses detection's size to skip the HEAD", async () => {
    const requests: ServedRequest[] = []

    const overview = await readVisiumHdBinnedOverview({
      baseUrl: BASE_URL,
      bin: {
        ...bin(16),
        tissuePositionsHead: {
          byteLength: POSITIONS_FIXTURE.byteLength,
          validator: '"v1"',
        },
      },
      includeOutOfTissue: true,
      fetcher: serveFiles(files(), requests),
      byteRangeCache: null,
    })

    expect(overview.gridCells.ids).toHaveLength(30)
    expect(overview.grid.bounds?.maxCol).toBe(4)
    expect(Array.from(overview.inTissue).filter((flag) => flag === 0)).toHaveLength(6)
    expect(requests.map((request) => request.method)).not.toContain('HEAD')
  })

  it('fails with the scalefactors HTTP status when that file is missing', async () => {
    await expect(
      readVisiumHdBinnedOverview({
        baseUrl: BASE_URL,
        bin: bin(16),
        fetcher: serveFiles({ [POSITIONS_PATH]: POSITIONS_FIXTURE }),
        byteRangeCache: null,
      }),
    ).rejects.toThrow(
      `Unable to read Visium HD scalefactors at ${SCALEFACTORS_URL}: HTTP 404`,
    )
  })

  describe('with readers', () => {
    const positions = parseVisiumHdTissuePositionRows(latticeRows(3, 3))

    it("hands each reader the tier's file URL and the options it was given", async () => {
      const tissuePositionsReader = vi.fn<PositionsReader>(async () => positions)
      const scalefactorsReader = vi.fn<ScalefactorsReader>(async () => scalefactors)
      const fetcher = vi.fn<typeof fetch>()
      const readObjects = vi.fn<VisiumHdParquetObjectReader>(async () => [])
      const loadCompressors = vi.fn(async () => parquetCompressors)
      const { signal } = new AbortController()
      const head = { byteLength: 5337, validator: '"v1"' }

      await readVisiumHdBinnedOverview({
        baseUrl: `${BASE_URL}//`,
        bin: { ...bin(16), tissuePositionsHead: head },
        fetcher,
        readObjects,
        loadCompressors,
        byteRangeCache: null,
        signal,
        tissuePositionsReader,
        scalefactorsReader,
      })

      expect(tissuePositionsReader).toHaveBeenCalledWith({
        url: POSITIONS_URL,
        head,
        fetcher,
        readObjects,
        loadCompressors,
        byteRangeCache: null,
        signal,
      })
      expect(scalefactorsReader).toHaveBeenCalledWith(SCALEFACTORS_URL, {
        fetcher,
        signal,
      })
    })

    it('hands the readers nothing it was not given', async () => {
      const tissuePositionsReader = vi.fn<PositionsReader>(async () => positions)
      const scalefactorsReader = vi.fn<ScalefactorsReader>(async () => scalefactors)

      await readVisiumHdBinnedOverview({
        baseUrl: BASE_URL,
        bin: bin(16),
        tissuePositionsReader,
        scalefactorsReader,
      })

      expect(Object.keys(tissuePositionsReader.mock.calls[0]?.[0] ?? {})).toEqual(['url'])
      expect(Object.keys(scalefactorsReader.mock.calls[0]?.[1] ?? {})).toEqual([])
    })

    it('resolves a path that is an absolute URL as it is, as a manifest may relocate a file', async () => {
      const tissuePositionsReader = vi.fn<PositionsReader>(async () => positions)

      await readVisiumHdBinnedOverview({
        baseUrl: BASE_URL,
        bin: {
          ...bin(16),
          tissuePositionsPath:
            'https://files.example.test/other/tissue_positions.parquet',
        },
        tissuePositionsReader,
        scalefactorsReader: async () => scalefactors,
      })

      expect(tissuePositionsReader).toHaveBeenCalledWith({
        url: 'https://files.example.test/other/tissue_positions.parquet',
      })
    })

    it('uses a basis given as a promise, and the fit options', async () => {
      const basis: SpatialGridBasis = {
        origin: { x: micrometers(7), y: micrometers(9) },
        rowStep: { x: micrometers(0), y: micrometers(16) },
        colStep: { x: micrometers(16), y: micrometers(0) },
      }
      const options = {
        baseUrl: BASE_URL,
        bin: bin(16),
        tissuePositionsReader: async () => positions,
        scalefactorsReader: async () => scalefactors,
      }

      const given = await readVisiumHdBinnedOverview({
        ...options,
        basis: Promise.resolve(basis),
      })

      expect(given.grid.basis).toBe(basis)
      // Without a basis, the sample limit applies: two samples cannot fit one.
      await expect(
        readVisiumHdBinnedOverview({ ...options, maxBasisFitSamples: 2 }),
      ).rejects.toThrow('Visium HD basis fitting needs at least three samples.')
    })

    it("passes a reader's failure on", async () => {
      await expect(
        readVisiumHdBinnedOverview({
          baseUrl: BASE_URL,
          bin: bin(16),
          tissuePositionsReader: async () => positions,
          scalefactorsReader: async () => {
            throw new Error('scalefactors are gone')
          },
        }),
      ).rejects.toThrow('scalefactors are gone')
    })
  })
})
