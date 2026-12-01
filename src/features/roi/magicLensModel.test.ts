import { describe, expect, it } from 'vitest'
import { asCellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import type { RoiGeneStats } from '../../data/roiGeneStats'
import type { RoiSelectionInput } from '../../data/roiSelection'
import {
  IDLE_MAGIC_LENS_STATE,
  MAGIC_LENS_GENE_STATS_LIMIT,
  filterCellsForCircle,
  formatMagicLensRadius,
  magicLensRadiusScale,
  magicLensFailed,
  magicLensLoadStarted,
  magicLensReady,
  magicLensDetailQueryKey,
  magicLensElementLabel,
  magicLensPrimaryMetricLabel,
  magicLensScopeLabel,
  magicLensStatusCopy,
  normalizeMagicLensRadius,
  parseMagicLensScope,
  resolveMagicLensSelection,
  summarizeMagicLensCells,
  summarizeMagicLensExpressionBins,
  summarizeMagicLensExpressionProfile,
} from './magicLensModel'
import type { DatasetCell } from '../../datasets/spatialDataset'

const cells: readonly DatasetCell[] = [
  {
    id: asCellId('aaaaaaaa-1'),
    position: { x: micrometers(0), y: micrometers(0) },
    transcriptCount: 10,
  },
  {
    id: asCellId('bbbbbbbb-2'),
    position: { x: micrometers(20), y: micrometers(0) },
    transcriptCount: 5,
  },
]

const stats: RoiGeneStats = {
  genes: [
    {
      gene: 'Actb',
      count: 7,
      detectedCells: 1,
      percentCells: 50,
      meanPerCell: 7,
      percentTotal: 70,
    },
    {
      gene: 'Gad1',
      count: 3,
      detectedCells: 1,
      percentCells: 50,
      meanPerCell: 3,
      percentTotal: 30,
    },
  ],
  cellCount: 2,
  sampledCellCount: 2,
  totalCount: 10,
  hitCellLimit: false,
}

describe('magicLensModel', () => {
  it('constructs Magic Lens load transitions', () => {
    const summary = summarizeMagicLensCells(cells, stats, [], {})
    const error = { title: 'Unavailable' }

    expect(IDLE_MAGIC_LENS_STATE).toEqual({ status: 'idle' })
    expect(magicLensLoadStarted('https://example.test/output', 'cursor')).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
      scope: 'cursor',
    })
    expect(magicLensReady('https://example.test/output', 'viewport', summary)).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      scope: 'viewport',
      summary,
    })
    expect(magicLensFailed('https://example.test/output', 'roi', error)).toEqual({
      status: 'error',
      url: 'https://example.test/output',
      scope: 'roi',
      error,
    })
  })

  it('resolves scope labels and selections', () => {
    const roiSelection: RoiSelectionInput = {
      minX: micrometers(1),
      minY: micrometers(2),
      maxX: micrometers(3),
      maxY: micrometers(4),
    }

    expect(magicLensScopeLabel('cursor')).toBe('Cursor')
    expect(magicLensScopeLabel('viewport')).toBe('Viewport')
    expect(magicLensScopeLabel('roi')).toBe('ROI')
    expect(parseMagicLensScope('cursor')).toBe('cursor')
    expect(parseMagicLensScope('viewport')).toBe('viewport')
    expect(parseMagicLensScope('roi')).toBe('roi')
    expect(parseMagicLensScope('bad')).toBeNull()
    expect(resolveMagicLensSelection('roi', null, roiSelection)).toBe(roiSelection)
    expect(
      resolveMagicLensSelection('cursor', { bbox: roiSelection }, roiSelection),
    ).toBeNull()
    expect(resolveMagicLensSelection('viewport', { bbox: roiSelection }, null)).toBe(
      roiSelection,
    )
  })

  it('summarizes cells and filters circular selections', () => {
    expect(summarizeMagicLensCells(cells, stats, ['actb'], { hitLimit: true })).toEqual({
      transcriptCount: 15,
      cellCount: 2,
      geneCount: 2,
      selectedGeneTranscriptCount: 7,
      topGenes: [
        { gene: 'Actb', count: 7, percentTotal: 70, selected: true },
        { gene: 'Gad1', count: 3, percentTotal: 30, selected: false },
      ],
      hitLimit: true,
    })
    expect(
      filterCellsForCircle(cells, {
        center: { x: micrometers(0), y: micrometers(0) },
        radiusMicrometers: 10,
      }),
    ).toEqual([cells[0]])
  })

  it('summarizes AnnData cells without transcript counts by their own name', () => {
    const spots = cells.map(({ id, position }) => ({ id, position }))
    const summary = summarizeMagicLensCells(spots, stats, ['actb'], {
      elementPlural: 'spots',
    })

    expect(summary).not.toHaveProperty('transcriptCount')
    expect(summary).toMatchObject({
      elementPlural: 'spots',
      cellCount: 2,
      geneCount: 2,
      selectedGeneTranscriptCount: 7,
    })
    expect(magicLensElementLabel(summary)).toBe('Spots')
    expect(
      magicLensStatusCopy(
        { status: 'ready', url: 'https://example.test/a.h5ad', scope: 'cursor', summary },
        'cursor',
        'ready',
        true,
        true,
      ),
    ).toBe('2 spots')
    // Genes cut at the lens's gene limit are marked as more.
    const manyGenes: RoiGeneStats = {
      ...stats,
      genes: Array.from({ length: MAGIC_LENS_GENE_STATS_LIMIT }, (_, index) => ({
        gene: `G${index}`,
        count: 1,
        detectedCells: 1,
        percentCells: 50,
        meanPerCell: 1,
        percentTotal: 0.01,
      })),
    }
    expect(summarizeMagicLensCells(spots, manyGenes, [], {})).toMatchObject({
      geneCount: MAGIC_LENS_GENE_STATS_LIMIT,
      hitGeneLimit: true,
    })
    expect(summary).not.toHaveProperty('hitGeneLimit')
    // Cells are not named again.
    expect(
      summarizeMagicLensCells(spots, stats, [], { elementPlural: 'cells' }),
    ).not.toHaveProperty('elementPlural')
  })

  it('sizes the lens by the embedding over coordinates without a length unit', () => {
    expect(magicLensRadiusScale(null)).toBe(1)
    expect(formatMagicLensRadius(80, 1, false)).toBe('80 µm')
    // A UMAP 20 wide and 15 high: steps are thousandths of 20.
    const umap = {
      minX: micrometers(-5),
      maxX: micrometers(15),
      minY: micrometers(0),
      maxY: micrometers(15),
    }
    const scale = magicLensRadiusScale(umap)
    expect(scale).toBeCloseTo(0.02)
    expect(80 * scale).toBeCloseTo(1.6)
    expect(formatMagicLensRadius(80, scale, true)).toBe('1.6 units')
    expect(formatMagicLensRadius(10, scale, true)).toBe('0.2 units')
    // A single point has no extent to size by.
    expect(
      magicLensRadiusScale({
        minX: micrometers(1),
        maxX: micrometers(1),
        minY: micrometers(1),
        maxY: micrometers(1),
      }),
    ).toBe(1)
  })

  it('formats status, query keys, and normalized controls', () => {
    expect(
      magicLensStatusCopy(
        {
          status: 'ready',
          url: 'https://example.test/output',
          scope: 'cursor',
          summary: summarizeMagicLensCells(cells, stats, [], {}),
        },
        'cursor',
        'ready',
        true,
        true,
      ),
    ).toBe('15 transcripts')
    expect(magicLensStatusCopy({ status: 'idle' }, 'cursor', 'ready', true, false)).toBe(
      'Lens off',
    )
    expect(magicLensStatusCopy({ status: 'idle' }, 'roi', 'ready', false, true)).toBe(
      'ROI required',
    )
    expect(
      magicLensDetailQueryKey(
        {
          center: { x: micrometers(9), y: micrometers(17) },
          radiusMicrometers: 44.4,
        },
        ['Gad1', 'actb'],
      ),
    ).toBe('4:8:44.4:actb,gad1')
    // A 10 µm lens moved 3.8 µm is scanned again.
    const key = (x: number) =>
      magicLensDetailQueryKey(
        { center: { x: micrometers(x), y: micrometers(0) }, radiusMicrometers: 10 },
        [],
      )
    expect(key(1.9)).not.toBe(key(-1.9))
    expect(key(1.9)).toBe(key(2.1))
    // A lens over a UMAP a fraction of a unit wide moves and resizes too.
    const umapKey = (x: number, radius: number) =>
      magicLensDetailQueryKey(
        { center: { x: micrometers(x), y: micrometers(0) }, radiusMicrometers: radius },
        [],
      )
    expect(umapKey(0, 0.4)).not.toBe(umapKey(0.05, 0.4))
    expect(umapKey(0, 0.4)).not.toBe(umapKey(0, 0.5))
    expect(normalizeMagicLensRadius(Number.NaN)).toBe(80)
    expect(normalizeMagicLensRadius(1_000)).toBe(500)
  })

  it('summarizes Visium HD expression bins with expression labels', () => {
    const summary = summarizeMagicLensExpressionBins(
      3,
      {
        elements: [
          {
            id: 'BC-1',
            position: { x: micrometers(0), y: micrometers(0) },
            count: 6,
          },
          {
            id: 'BC-2',
            position: { x: micrometers(1), y: micrometers(1) },
            count: 2,
          },
        ],
        genes: ['A2M', 'GAD1'],
        geneCounts: [
          { gene: 'A2M', count: 6 },
          { gene: 'GAD1', count: 2 },
        ],
      },
      ['A2M'],
      { hitLimit: true },
    )

    expect(summary).toMatchObject({
      kind: 'expression',
      transcriptCount: 8,
      cellCount: 3,
      geneCount: 2,
      selectedGeneTranscriptCount: 6,
      hitLimit: true,
    })
    expect(summary.topGenes).toEqual([
      { gene: 'A2M', count: 6, percentTotal: 75, selected: true },
      { gene: 'GAD1', count: 2, percentTotal: 25, selected: false },
    ])
    expect(magicLensPrimaryMetricLabel(summary)).toBe('UMIs')
    expect(magicLensElementLabel(summary)).toBe('Bins')
    expect(
      magicLensStatusCopy(
        {
          status: 'ready',
          url: 'https://example.test/visium',
          scope: 'viewport',
          summary,
        },
        'viewport',
        'ready',
        true,
        false,
      ),
    ).toBe('8 UMIs')
  })

  it('summarizes Visium HD all-gene expression profiles for magic lens areas', () => {
    const summary = summarizeMagicLensExpressionProfile(
      2,
      {
        totalCount: 12,
        hitGeneLimit: true,
        genes: [
          { gene: 'A2M', count: 7, percentTotal: 58.333 },
          { gene: 'GAD1', count: 5, percentTotal: 41.667 },
        ],
      },
      [],
      {},
    )

    expect(summary).toMatchObject({
      kind: 'expression',
      transcriptCount: 12,
      cellCount: 2,
      geneCount: 2,
      selectedGeneTranscriptCount: 0,
      hitLimit: true,
    })
    expect(summary.topGenes).toEqual([
      { gene: 'A2M', count: 7, percentTotal: 58.333, selected: false },
      { gene: 'GAD1', count: 5, percentTotal: 41.667, selected: false },
    ])
  })
})
