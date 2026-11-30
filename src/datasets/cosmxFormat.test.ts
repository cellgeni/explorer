import { describe, expect, it } from 'vitest'
import { cosmxFileFromName, cosmxFileName } from './cosmxFiles'
import { readCosmxPolygons, readCosmxTable } from './cosmxTableReader'
import {
  ATOMX_RUN,
  COSMX_ROOT,
  LEGACY_RUN,
  PROTEIN_EXPR_MAT,
  cosmxFetcher,
} from '../test/cosmxFixtures'

const files = {
  exprMat: `${COSMX_ROOT}/run_exprMat_file.csv`,
  metadata: `${COSMX_ROOT}/run_metadata_file.csv`,
  fovPositions: `${COSMX_ROOT}/run_fov_positions_file.csv`,
}

function runFetcher(
  run: {
    readonly exprMat: string
    readonly metadata: string
    readonly fovPositions?: string
  },
  gzip: readonly string[] = [],
): typeof fetch {
  return cosmxFetcher(
    {
      'run_exprMat_file.csv': run.exprMat,
      'run_metadata_file.csv': run.metadata,
      ...(run.fovPositions === undefined
        ? {}
        : { 'run_fov_positions_file.csv': run.fovPositions }),
    },
    { gzip },
  )
}

function obsColumn(
  table: Awaited<ReturnType<typeof readCosmxTable>>,
  name: string,
): unknown {
  const column = table.obs.find((entry) => entry.name === name)

  if (column === undefined) {
    return undefined
  }

  return column.kind === 'categorical'
    ? Array.from(
        column.codes as ArrayLike<number>,
        (code) => column.categories[code] ?? null,
      )
    : column.kind === 'numeric'
      ? Array.from(column.values as ArrayLike<number>)
      : column.values
}

describe('CosMx file names', () => {
  it('reads the run prefix and role from a flat file name', () => {
    expect(cosmxFileFromName('Run5654_399G0_32G77_exprMat_file.csv')).toEqual({
      prefix: 'Run5654_399G0_32G77',
      role: 'exprMat',
      gzip: false,
    })
    expect(cosmxFileFromName('YKKY0222_20240228-polygons.csv.gz')).toEqual({
      prefix: 'YKKY0222_20240228',
      role: 'polygons',
      gzip: true,
    })
    expect(cosmxFileFromName('bgs4_tx_file.csv.gz')).toMatchObject({
      prefix: 'bgs4',
      role: 'transcripts',
    })
    expect(cosmxFileFromName('_metadata_file.csv')).toBeNull()
    expect(cosmxFileFromName('cell_metadata.csv')).toBeNull()
    expect(cosmxFileName('bgs4', 'fovPositions', true)).toBe(
      'bgs4_fov_positions_file.csv.gz',
    )
  })
})

describe('readCosmxTable', () => {
  it('joins a legacy run by FOV and cell, leaving out unassigned transcripts', async () => {
    const table = await readCosmxTable({
      files,
      micronsPerPixel: 0.5,
      fetcher: runFetcher(LEGACY_RUN),
    })

    // Count-matrix order; named <cell_ID>_<fov> as Seurat and spatialdata-io
    // name legacy cells.
    expect(table.ids).toEqual(['1_1', '2_1', '1_2'])
    expect(table.genes).toEqual(['GENE_A', 'GENE_B'])
    expect(Array.from(table.indptr)).toEqual([0, 1, 2, 4])
    expect(Array.from(table.indices)).toEqual([1, 0, 0, 1])
    expect(Array.from(table.data)).toEqual([3, 2, 4, 4])
    // Global pixels times the pixel size, y negated.
    expect(Array.from(table.spatial)).toEqual([55, -110, 65, -120, 505, -1010])
    expect(table.pixelSize).toEqual({ micronsPerPixel: 0.5, source: 'manifest' })
    expect(table).toMatchObject({
      fovCount: 2,
      negativeProbeColumns: 2,
      systemControlColumns: 0,
      countsOnlyCells: 0,
      metadataOnlyCells: 1,
    })

    expect(obsColumn(table, 'fov')).toEqual(['1', '1', '2'])
    expect(obsColumn(table, 'Mean.DAPI')).toEqual([30, Number.NaN, 50])
    expect(obsColumn(table, 'total_counts')).toEqual([3, 2, 8])
    expect(obsColumn(table, 'nCount_negprobes')).toEqual([1, 0, 1])
    expect(table.obs.map((column) => column.name)).not.toContain('CenterX_global_px')
    expect(table.obs.map((column) => column.name)).not.toContain('cell_ID')
    expect(Array.from(table.transcriptCounts ?? [])).toEqual([3, 2, 8])
    // Area in pixels times the pixel size squared.
    expect(Array.from(table.cellAreas ?? [])).toEqual([25, 50, 100])
  })

  it('shows pixels as micrometres when the legacy FOV positions give no size', async () => {
    const table = await readCosmxTable({ files, fetcher: runFetcher(LEGACY_RUN) })

    expect(table.pixelSize).toEqual({ micronsPerPixel: 1, source: 'unknown' })
    expect(Array.from(table.spatial.subarray(0, 2))).toEqual([110, -220])
  })

  it('reads an AtoMx 1.3+ run, its names and its pixel size, gzipped', async () => {
    const table = await readCosmxTable({
      files,
      fetcher: runFetcher(ATOMX_RUN, [
        'run_exprMat_file.csv',
        'run_fov_positions_file.csv',
      ]),
    })

    expect(table.ids).toEqual(['c_1_1_1', 'c_1_1_2'])
    expect(table.genes).toEqual(['GENE_A', 'GENE_B', 'GENE_C'])
    expect(table.pixelSize.source).toBe('fov-positions')
    expect(table.pixelSize.micronsPerPixel).toBeCloseTo(0.12029, 4)
    expect(table.negativeProbeColumns).toBe(1)
    expect(table.systemControlColumns).toBe(2)
    expect(obsColumn(table, 'RNA_nbclust_0a1b_1_clusters')).toEqual([
      'T cell',
      'Fibroblast, lining',
    ])
    expect(obsColumn(table, 'assay_type')).toEqual(['RNA', 'RNA'])
    // The metadata's own control counts are kept.
    expect(obsColumn(table, 'nCount_negprobes')).toEqual([0, 1])
    expect(obsColumn(table, 'nCount_falsecode')).toEqual([2, 0])
    expect(table.obs.map((column) => column.name)).not.toContain('cell')
    // nCount_RNA and Area.um2 as written.
    expect(Array.from(table.transcriptCounts ?? [])).toEqual([3, 5])
    expect(Array.from(table.cellAreas ?? [])).toEqual([43.9, 127.2])
  })

  it('gives a protein run no transcript counts', async () => {
    const table = await readCosmxTable({
      files,
      micronsPerPixel: 0.12028,
      fetcher: runFetcher({
        exprMat: PROTEIN_EXPR_MAT,
        metadata:
          'fov,cell_ID,CenterX_global_px,CenterY_global_px\n1,1,10,10\n1,2,20,20\n',
      }),
    })

    expect(table.genes).toEqual(['CD3', 'CD45', 'Ms IgG1'])
    expect(Array.from(table.data)).toEqual([12.5, 300.25, 0.5, 41.75, 1.25])
    expect(table.transcriptCounts).toBeNull()
  })

  it('refuses tables with no cells in common', async () => {
    await expect(
      readCosmxTable({
        files,
        fetcher: runFetcher({
          ...LEGACY_RUN,
          metadata: LEGACY_RUN.metadata
            .replaceAll('"1",', '"7",')
            .replaceAll('"2",1,', '"8",1,'),
        }),
      }),
    ).rejects.toThrow("None of the count matrix's cells are in run_metadata_file.csv")
  })
})

describe('readCosmxPolygons', () => {
  it('reads one outline per cell, scaled with y negated', async () => {
    const shapes = await readCosmxPolygons({
      url: `${COSMX_ROOT}/run-polygons.csv`,
      micronsPerPixel: 0.5,
      fetcher: cosmxFetcher({ 'run-polygons.csv': LEGACY_RUN.polygons }),
    })

    // Named by FOV and cell (fov * 2^24 + cell_ID).
    expect(shapes.ids).toEqual(
      [
        [1, 1],
        [1, 2],
        [2, 1],
        [2, 9],
      ].map(([fov, cell]) => String((fov ?? 0) * 2 ** 24 + (cell ?? 0))),
    )
    expect(Array.from(shapes.bounds.subarray(0, 4))).toEqual([50, -115, 60, -105])
    expect(shapes.areas[0]).toBe(100)
  })
})
