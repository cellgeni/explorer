import { describe, expect, it } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { CosmxDataset } from './cosmxDataset'
import {
  COSMX_ROOT,
  LEGACY_RUN,
  cosmxFetcher,
  cosmxRunFiles,
} from '../test/cosmxFixtures'

const EVERYWHERE: BBox = {
  minX: micrometers(-1e6),
  minY: micrometers(-1e6),
  maxX: micrometers(1e6),
  maxY: micrometers(1e6),
}

function legacyDataset(
  options: { readonly micronsPerPixel?: number } = {},
): CosmxDataset {
  return new CosmxDataset({
    baseUrl: `${COSMX_ROOT}/run_exprMat_file.csv`,
    files: {
      exprMat: `${COSMX_ROOT}/run_exprMat_file.csv`,
      metadata: `${COSMX_ROOT}/run_metadata_file.csv`,
      polygons: `${COSMX_ROOT}/run-polygons.csv`,
      fovPositions: `${COSMX_ROOT}/run_fov_positions_file.csv`,
    },
    polygonsByteLength: LEGACY_RUN.polygons.length,
    ...options,
    fetcher: cosmxFetcher(cosmxRunFiles('run', LEGACY_RUN)),
  })
}

describe('CosmxDataset', () => {
  it('describes the run, scaled by the manifest pixel size', async () => {
    const dataset = legacyDataset({ micronsPerPixel: 0.5 })
    const meta = await dataset.meta()

    expect(meta).toMatchObject({
      platform: 'cosmx',
      units: { dataUnit: 'micrometer', micrometersPerPixel: 0.5 },
      capabilities: { cellBoundaries: true },
      segmentations: [{ id: 'cell', sourceKind: 'csv', path: 'run-polygons.csv' }],
    })
    await expect(dataset.genePanel()).resolves.toEqual(['GENE_A', 'GENE_B'])
    await expect(dataset.summary()).resolves.toEqual({
      cellCount: 3,
      geneCount: 2,
      fovCount: 2,
      negativeProbeColumns: 2,
      systemControlColumns: 0,
      countsOnlyCells: 0,
      metadataOnlyCells: 1,
      emptyColumns: [],
      pixelSize: { micronsPerPixel: 0.5, source: 'manifest' },
      polygons: { fileName: 'run-polygons.csv', byteLength: LEGACY_RUN.polygons.length },
    })
  })

  it('gives cells their transcript counts and areas', async () => {
    const dataset = legacyDataset({ micronsPerPixel: 0.5 })
    const points = await dataset.overview()

    expect(
      points.map((point) => [
        point.cellId,
        point.position.x,
        point.position.y,
        point.transcriptCount,
        point.cellArea,
      ]),
    ).toEqual([
      ['1_1', 55, -110, 3, 25],
      ['2_1', 65, -120, 2, 50],
      ['1_2', 505, -1010, 8, 100],
    ])

    const batch = await dataset.geneExpression(EVERYWHERE, ['GENE_B'])
    expect(
      batch.elements.map((element) => [
        element.id,
        element.count,
        element.transcriptCount,
      ]),
    ).toContainEqual(['1_2', 4, 8])
  })

  it('draws each table cell its outline, named as the table names it', async () => {
    const dataset = legacyDataset({ micronsPerPixel: 0.5 })
    const { elements } = await dataset.elements(EVERYWHERE)

    // Cell 9 of FOV 2 is in no table, so its outline is left out.
    expect(elements.map((element) => element.id)).toEqual(['1_1', '2_1', '1_2'])
    expect(elements[0]?.geometry).toMatchObject({
      kind: 'polygon',
      rings: [
        [
          { x: 50, y: -105 },
          { x: 60, y: -105 },
          { x: 60, y: -115 },
          { x: 50, y: -115 },
        ],
      ],
    })

    const near = await dataset.elements({
      minX: micrometers(0),
      minY: micrometers(-200),
      maxX: micrometers(100),
      maxY: micrometers(0),
    })
    expect(near.elements.map((element) => element.id)).toEqual(['1_1', '2_1'])
    // Cells still in view keep their elements.
    expect(near.elements[0]).toBe(elements[0])
  })

  it('reports an unknown pixel size and draws pixels as micrometres', async () => {
    const dataset = legacyDataset()

    await expect(dataset.summary()).resolves.toMatchObject({
      pixelSize: { micronsPerPixel: 1, source: 'unknown' },
    })
    await expect(dataset.meta()).resolves.toMatchObject({
      units: { micrometersPerPixel: 1 },
    })
    const [first] = await dataset.overview()
    expect(first?.position).toEqual({ x: 110, y: -220 })
  })
})
