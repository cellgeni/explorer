import type { ViewerLegendSection } from '../../components/viewerLegendTypes'
import { describe, expect, it } from 'vitest'
import {
  GEOJSON_SHAPES_LEGEND_ID,
  TRANSCRIPT_GENE_LEGEND_ID,
  geneListLabel,
  transcriptDensityDetail,
  viewerLegendSections,
  type ViewerLegendInput,
} from './viewerLegendModel'

function input(overrides: Partial<ViewerLegendInput> = {}): ViewerLegendInput {
  return {
    colorMode: 'transcript-count',
    genes: {
      names: [],
      scoreMode: 'sum',
      colorScale: 'plasma',
      scaleMax: 0,
      status: 'ready',
    },
    annotations: null,
    metadataTrack: null,
    cellAreaMax: null,
    transcripts: { density: null, pointColorMode: null },
    ...overrides,
  }
}

describe('viewerLegendSections', () => {
  // a11y-ui review ISS-112: imported shapes by name and colour.
  it('lists the GeoJSON shapes by class, with their counts and visibility', () => {
    const [section] = viewerLegendSections(
      input({
        shapes: [
          { id: 'shapes:a', label: 'Tumour', color: '#c81e1e', count: 2, visible: true },
          { id: 'shapes:b', label: 'Stroma', color: '#1e1ec8', count: 1, visible: false },
        ],
      }),
    )
    expect(section).toMatchObject({
      kind: 'categories',
      id: GEOJSON_SHAPES_LEGEND_ID,
      title: 'GeoJSON shapes',
      noun: { singular: 'shape', plural: 'shapes' },
      items: [
        { id: 'shapes:a', label: 'Tumour', color: '#c81e1e', count: 2, visible: true },
        { id: 'shapes:b', label: 'Stroma', color: '#1e1ec8', count: 1, visible: false },
      ],
    })
    expect(viewerLegendSections(input({ shapes: [] }))).toEqual([])
  })

  it('shows nothing for the plain transcript count view', () => {
    expect(viewerLegendSections(input())).toEqual([])
  })

  it('ends the scale with + where higher scores get the top colour (ISS-138)', () => {
    const genes = { ...input().genes, names: ['CYP3A4'], scaleMax: 181 }
    const max = (overrides: Partial<ViewerLegendInput['genes']>) =>
      viewerLegendSections(
        input({ colorMode: 'gene-expression', genes: { ...genes, ...overrides } }),
      )[0]
    expect(max({ highest: 629 })).toMatchObject({ max: '181+' })
    expect(max({ highest: 181 })).toMatchObject({ max: '181' })
    expect(max({})).toMatchObject({ max: '181' })
    expect(max({ highest: 629, status: 'loading' })).toMatchObject({ max: '181' })
  })

  it('says what to choose when no cell has a transcript count (ISS-147)', () => {
    expect(viewerLegendSections(input({ hasTranscriptCounts: false }))).toEqual([
      {
        kind: 'note',
        id: 'cells-no-transcript-counts',
        text: 'This file has no transcript counts. Choose a gene or an annotation set in Cells.',
      },
    ])
    expect(
      viewerLegendSections(input({ hasTranscriptCounts: false, cellsVisible: false })),
    ).toEqual([])
  })

  it('names the genes and how they combine', () => {
    const genes = { ...input().genes, scaleMax: 11, names: ['SNAP25'] }
    expect(viewerLegendSections(input({ colorMode: 'gene-expression', genes }))).toEqual([
      expect.objectContaining({
        kind: 'continuous',
        title: 'SNAP25',
        detail: 'Expression per cell',
        min: '0',
        max: '11',
      }),
    ])

    const [combined] = viewerLegendSections(
      input({
        colorMode: 'gene-expression',
        genes: { ...genes, names: ['A', 'B', 'C', 'D'], scoreMode: 'mean' },
      }),
    )
    expect(combined).toMatchObject({
      title: 'A, B, C +1',
      detail: 'Mean of 4 genes per cell',
    })
  })

  it('names the cells a z-score compares with', () => {
    const genes = { ...input().genes, names: ['A', 'B'], scoreMode: 'z-score' as const }
    const detail = (
      zScoreCells?: 'all' | 'view',
      cellNoun?: ViewerLegendInput['cellNoun'],
    ) => {
      const [section] = viewerLegendSections(
        input({
          colorMode: 'gene-expression',
          ...(cellNoun === undefined ? {} : { cellNoun }),
          genes: { ...genes, ...(zScoreCells === undefined ? {} : { zScoreCells }) },
        }),
      )
      return section?.kind === 'continuous' ? section.detail : undefined
    }

    expect(detail('all')).toBe('Mean z-score of 2 genes per cell, relative to all cells')
    expect(detail('view', { singular: 'spot', plural: 'spots' })).toBe(
      'Mean z-score of 2 genes per spot, relative to spots in view',
    )
    expect(detail()).toBe('Mean z-score of 2 genes per cell')
  })

  it('names the matrix the values come from, where the table offers a choice', () => {
    const genes = { ...input().genes, scaleMax: 4, names: ['Sst'], matrix: '/raw/X' }
    const detail = (names: readonly string[]) => {
      const [section] = viewerLegendSections(
        input({
          colorMode: 'gene-expression',
          genes: { ...genes, names },
        }),
      )
      return section?.kind === 'continuous' ? section.detail : undefined
    }

    expect(detail(['Sst'])).toBe('Expression per cell from /raw/X')
    expect(detail(['Sst', 'Gad1'])).toBe('Sum of 2 genes per cell from /raw/X')
  })

  it('counts the non-finite values the colour skips', () => {
    const genes = { ...input().genes, scaleMax: 2, names: ['N'], nonFiniteCount: 1 }
    const [single] = viewerLegendSections(input({ colorMode: 'gene-expression', genes }))
    expect(single).toMatchObject({
      detail: 'Expression per cell; 1 non-finite value skipped',
    })

    const [combined] = viewerLegendSections(
      input({
        colorMode: 'gene-expression',
        genes: { ...genes, names: ['N', 'M'], scoreMode: 'mean', nonFiniteCount: 3 },
      }),
    )
    expect(combined).toMatchObject({
      detail: 'Mean of 2 genes per cell; 3 non-finite values skipped',
    })
  })

  it('counts the metadata values drawn as no value', () => {
    const section = (nonFiniteCount: number) =>
      viewerLegendSections(
        input({
          colorMode: 'metadata',
          metadataTrack: { label: 'doublet score', min: 0, max: 1, nonFiniteCount },
        }),
      )[0]

    expect(section(0)).not.toHaveProperty('detail')
    expect(section(1)).toMatchObject({ detail: '1 non-finite value skipped' })
    expect(section(1_200)).toMatchObject({ detail: '1,200 non-finite values skipped' })
  })

  it('says when expression is loading, or cannot be shown', () => {
    const genes = { ...input().genes, names: ['SNAP25'] }
    const sections = (status: ViewerLegendInput['genes']['status']) =>
      viewerLegendSections(
        input({ colorMode: 'gene-expression', genes: { ...genes, status } }),
      )

    expect(sections('loading')).toEqual([
      expect.objectContaining({ detail: 'Loading expression' }),
    ])
    expect(sections('unavailable')).toEqual([
      expect.objectContaining({ detail: 'Expression unavailable' }),
    ])
  })

  it('leaves out the cell colour while the cells are hidden', () => {
    const genes = { ...input().genes, scaleMax: 11, names: ['SNAP25'] }

    expect(
      viewerLegendSections(
        input({ cellsVisible: false, colorMode: 'gene-expression', genes }),
      ),
    ).toEqual([])
  })

  it('lists categories without the set prefix and with their visibility', () => {
    const [section] = viewerLegendSections(
      input({
        colorMode: 'annotations',
        annotations: {
          setLabel: 'graphclust',
          items: [
            { id: 'a', label: 'graphclust: Cluster 1', color: '#ff0000', count: 10 },
            { id: 'b', label: 'graphclust: Cluster 2', color: '#00ff00', count: 5 },
          ],
          hiddenIds: new Set(['b']),
        },
      }),
    )

    expect(section).toEqual({
      kind: 'categories',
      id: 'cells',
      title: 'graphclust',
      items: [
        { id: 'a', label: 'Cluster 1', color: '#ff0000', count: 10, visible: true },
        { id: 'b', label: 'Cluster 2', color: '#00ff00', count: 5, visible: false },
      ],
      noun: { singular: 'cell', plural: 'cells' },
      showOnly: true,
    })
  })

  it('counts spots on Visium (15.5-E)', () => {
    const spot = { singular: 'spot', plural: 'spots' }
    const genes = { ...input().genes, scaleMax: 85, names: ['ACTB'] }
    const annotations = {
      setLabel: null,
      items: [{ id: 'a', label: 'Fibrosis', color: '#ff0000', count: 131 }],
      hiddenIds: new Set<string>(),
    }

    expect(
      viewerLegendSections(
        input({ cellNoun: spot, colorMode: 'gene-expression', genes }),
      ),
    ).toEqual([expect.objectContaining({ detail: 'Expression per spot' })])
    expect(
      viewerLegendSections(
        input({ cellNoun: spot, colorMode: 'annotations', annotations }),
      ),
    ).toEqual([expect.objectContaining({ noun: spot })])
  })

  it('shows metadata and area ranges, and transcript density after the cells', () => {
    const sections = viewerLegendSections(
      input({
        colorMode: 'metadata',
        metadataTrack: { label: 'pseudotime', min: 0.1, max: 0.9 },
        transcripts: {
          density: {
            colorScale: 'thermal',
            labels: ['0', '12', '24'],
            content: {
              source: 'native-zarr',
              featureNames: ['SNAP25'],
              binSizeMicrometers: 40,
            },
          },
          pointColorMode: null,
        },
      }),
    )

    expect(sections.map(sectionTitle)).toEqual(['pseudotime', 'Transcript density'])
    expect(sections[0]).toMatchObject({ min: '0.1', max: '0.9' })
    expect(sections[1]).toMatchObject({
      min: '0',
      max: '24',
      detail: 'SNAP25 transcripts per 40 µm bin',
    })
    expect(
      viewerLegendSections(input({ colorMode: 'cell-area', cellAreaMax: 412.5 }))[0],
    ).toMatchObject({ title: 'Cell area', max: '412.5' })
  })

  it('shows no cell scale for Distinct colours, which only tell neighbours apart', () => {
    expect(viewerLegendSections(input({ colorMode: 'distinct' }))).toEqual([])
  })

  it('shows a quality scale for points coloured by QV', () => {
    expect(
      viewerLegendSections(
        input({ transcripts: { density: null, pointColorMode: 'quality' } }),
      ),
    ).toEqual([expect.objectContaining({ title: 'Transcript quality (QV)', max: '40+' })])
  })

  it('lists the transcript genes with their colours when points are coloured by gene', () => {
    expect(
      viewerLegendSections(
        input({
          transcripts: {
            density: null,
            pointColorMode: 'feature',
            genes: {
              items: [
                { gene: 'SNAP25', color: '#4cd3c2', visible: true, count: 12 },
                { gene: 'GFAP', color: '#f8c550', visible: false, count: 3 },
              ],
              moreCount: 4,
            },
          },
        }),
      ),
    ).toEqual([
      {
        kind: 'categories',
        id: TRANSCRIPT_GENE_LEGEND_ID,
        title: 'Transcripts',
        items: [
          { id: 'SNAP25', label: 'SNAP25', color: '#4cd3c2', count: 12, visible: true },
          { id: 'GFAP', label: 'GFAP', color: '#f8c550', count: 3, visible: false },
        ],
        noun: { singular: 'transcript', plural: 'transcripts' },
        moreCount: 4,
        moreWhere: 'Transcripts',
      },
    ])
  })

  it('lists gene sets by their IDs when transcripts are coloured by gene set', () => {
    const [section] = viewerLegendSections(
      input({
        transcripts: {
          density: null,
          pointColorMode: 'gene-set',
          genes: {
            items: [
              {
                gene: 'Astrocytes',
                color: '#4cd3c2',
                visible: true,
                count: 12,
                geneSet: { id: 'gene-set:astrocytes', geneCount: 2 },
              },
            ],
            moreCount: 0,
            bySet: true,
          },
        },
      }),
    )

    expect(section).toMatchObject({
      title: 'Transcripts by gene set',
      items: [{ id: 'gene-set:astrocytes', label: 'Astrocytes', count: 12 }],
    })
  })

  it('says what the transcript density counts and per what size of bin', () => {
    const content = { source: 'native-zarr', binSizeMicrometers: 40 } as const

    expect(transcriptDensityDetail({ ...content, featureNames: [] })).toBe(
      'All transcripts per 40 µm bin',
    )
    expect(
      transcriptDensityDetail({ ...content, featureNames: ['SNAP25', 'AQP4'] }),
    ).toBe('SNAP25 and AQP4 transcripts per 40 µm bin')
    expect(
      transcriptDensityDetail({ ...content, featureNames: ['A', 'B', 'C', 'D'] }),
    ).toBe('Transcripts of 4 selected genes per 40 µm bin')
    expect(
      transcriptDensityDetail({
        source: 'cell-summary',
        featureNames: [],
        binSizeMicrometers: 412.3,
      }),
    ).toBe('Transcripts in cells per 412 µm bin')
    expect(
      transcriptDensityDetail({
        source: 'native-zarr',
        featureNames: [],
        binSizeMicrometers: undefined,
      }),
    ).toBe('All transcripts per bin')
    // A SpatialData store without length units.
    expect(
      transcriptDensityDetail(
        { ...content, binSizeMicrometers: 1024, featureNames: [] },
        'units',
      ),
    ).toBe('All transcripts per 1,024 units bin')
  })

  it('shortens long gene lists', () => {
    expect(geneListLabel(['A'])).toBe('A')
    expect(geneListLabel(['A', 'B', 'C'])).toBe('A, B, C')
    expect(geneListLabel(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C +2')
  })

  it('puts a category list after the scales', () => {
    const sections = viewerLegendSections(
      input({
        colorMode: 'annotations',
        annotations: {
          setLabel: null,
          items: [{ id: 'a', label: 'T cells', color: '#ff0000', count: 3 }],
          hiddenIds: new Set(),
        },
        transcripts: {
          density: {
            colorScale: 'thermal',
            labels: ['0', '1', '2'],
            content: { source: 'native-zarr', featureNames: [], binSizeMicrometers: 160 },
          },
          pointColorMode: null,
        },
      }),
    )

    expect(sections.map(sectionTitle)).toEqual(['Transcript density', 'Annotations'])
  })
})

function sectionTitle(section: ViewerLegendSection): string {
  return section.kind === 'note' ? section.text : section.title
}
