import { describe, expect, it } from 'vitest'
import { transcriptFeatureColor } from '../../rendering/transcriptColors'
import {
  formatGeneSetsLink,
  parseGeneSetsLink,
  savedGeneSetId,
} from '../genes/geneControlsModel'
import {
  OTHER_TRANSCRIPT_GENES_COLOR,
  OTHER_TRANSCRIPT_GENES_ID,
  TRANSCRIPT_GENE_PALETTE,
  assignTranscriptGeneColors,
  countTranscriptsByGene,
  formatGeneSetColorsLink,
  genesInHiddenSets,
  hashedTranscriptGeneColor,
  hexToTranscriptColor,
  parseGeneSetColorsLink,
  transcriptGeneColor,
  transcriptGeneLegend,
  transcriptGeneSetGrouping,
  transcriptGeneSetLegend,
} from './transcriptGeneLegendModel'

describe('transcriptGeneLegendModel', () => {
  it('gives selected genes their own colours, others the old colour from the name', () => {
    const assigned = assignTranscriptGeneColors({}, ['GFAP', 'SNAP25'])

    expect(transcriptGeneColor('SNAP25', assigned, {})).toBe(TRANSCRIPT_GENE_PALETTE[1])
    expect(transcriptGeneColor('MBP', assigned, {})).toBe(
      hashedTranscriptGeneColor('MBP'),
    )
    expect(hexToTranscriptColor(hashedTranscriptGeneColor('MBP'))).toEqual(
      transcriptFeatureColor('MBP'),
    )
    expect(transcriptGeneColor('GFAP', assigned, { GFAP: '#123456' })).toBe('#123456')
  })

  // Both palettes were reordered for colour-vision deficiency (a11y-ui
  // review ISS-108); every slot still matches.
  it('gives a gene the same colour from its name in 2D and 3D', () => {
    const genes = Array.from({ length: 64 }, (_, index) => `GENE${index}`)

    expect(new Set(genes.map(hashedTranscriptGeneColor)).size).toBe(8)
    for (const gene of genes) {
      expect(hexToTranscriptColor(hashedTranscriptGeneColor(gene))).toEqual(
        transcriptFeatureColor(gene),
      )
    }
  })

  it('keeps a selected gene’s colour as genes are added and removed', () => {
    const first = assignTranscriptGeneColors({}, ['GFAP', 'SNAP25'])
    // AQP4 sorts first but takes the next free colour.
    const added = assignTranscriptGeneColors(first, ['AQP4', 'GFAP', 'SNAP25'])

    expect(added).toEqual({
      GFAP: TRANSCRIPT_GENE_PALETTE[0],
      SNAP25: TRANSCRIPT_GENE_PALETTE[1],
      AQP4: TRANSCRIPT_GENE_PALETTE[2],
    })

    // A removed gene's colour is free again.
    const removed = assignTranscriptGeneColors(added, ['AQP4', 'SNAP25'])
    expect(assignTranscriptGeneColors(removed, ['AQP4', 'MBP', 'SNAP25']).MBP).toBe(
      TRANSCRIPT_GENE_PALETTE[0],
    )
  })

  it('turns hex into a deck.gl colour', () => {
    expect(hexToTranscriptColor('#ff8000')).toEqual([255, 128, 0, 235])
    expect(hexToTranscriptColor('red')).toEqual([76, 211, 194, 235])
  })

  it('counts points per gene', () => {
    const counts = countTranscriptsByGene([
      { featureName: 'A' },
      { featureName: 'B' },
      { featureName: 'A' },
    ])
    expect([...counts]).toEqual([
      ['A', 2],
      ['B', 1],
    ])
  })

  it('lists the selected genes in order under Selected genes', () => {
    const legend = transcriptGeneLegend({
      assigned: assignTranscriptGeneColors({}, ['SNAP25', 'GFAP']),
      counts: new Map([['GFAP', 4]]),
      filterMode: 'selected',
      hiddenGenes: new Set(['SNAP25']),
      overrides: {},
      selectedGenes: ['SNAP25', 'GFAP'],
    })

    expect(legend).toEqual({
      items: [
        { gene: 'SNAP25', color: TRANSCRIPT_GENE_PALETTE[0], visible: false, count: 0 },
        { gene: 'GFAP', color: TRANSCRIPT_GENE_PALETTE[1], visible: true, count: 4 },
      ],
      moreCount: 0,
    })
  })

  it('lists the genes with most points under All features', () => {
    const legend = transcriptGeneLegend({
      assigned: {},
      counts: new Map([
        ['B', 2],
        ['A', 2],
        ['C', 9],
      ]),
      filterMode: 'all',
      hiddenGenes: new Set(),
      overrides: {},
      selectedGenes: [],
      limit: 2,
    })

    expect(legend.items.map((item) => item.gene)).toEqual(['C', 'A'])
    expect(legend.moreCount).toBe(1)
  })

  it('groups genes by the first saved set listing them, others in Other genes', () => {
    const grouping = transcriptGeneSetGrouping(
      [
        { id: 'gene-set:a', name: 'A', genes: ['GFAP', 'AQP4'] },
        { id: 'gene-set:b', name: 'B', genes: ['AQP4', 'SNAP25'] },
      ],
      { 'gene-set:b': '#123456' },
    )

    expect(grouping.groupOf('AQP4')).toMatchObject({ id: 'gene-set:a', label: 'A' })
    expect(grouping.groupOf('SNAP25')).toMatchObject({ color: '#123456', geneCount: 2 })
    expect(grouping.groupOf('MBP')).toMatchObject({
      id: OTHER_TRANSCRIPT_GENES_ID,
      color: OTHER_TRANSCRIPT_GENES_COLOR,
    })
    expect(grouping.groups.map((group) => [group.label, group.color])).toEqual([
      ['A', TRANSCRIPT_GENE_PALETTE[0]],
      ['B', '#123456'],
      ['Other genes', OTHER_TRANSCRIPT_GENES_COLOR],
    ])

    const counts = new Map([
      ['GFAP', 3],
      ['AQP4', 2],
      ['MBP', 1],
    ])
    const legend = transcriptGeneSetLegend({
      counts,
      grouping,
      hiddenSets: new Set(['gene-set:b']),
    })

    // Every set is listed, empty or not; Other genes only with points.
    expect(legend.items.map((item) => [item.gene, item.count, item.visible])).toEqual([
      ['A', 5, true],
      ['B', 0, false],
      ['Other genes', 1, true],
    ])
    expect(
      transcriptGeneSetLegend({
        counts: new Map([['GFAP', 1]]),
        grouping,
        hiddenSets: new Set(),
      }).items.map((item) => item.gene),
    ).toEqual(['A', 'B'])
    expect([...genesInHiddenSets(counts, grouping, new Set(['gene-set:a']))]).toEqual([
      'GFAP',
      'AQP4',
    ])
  })

  describe('geneSetColors= (plan 5.1, D1–D3)', () => {
    const geneSet = (name: string) => ({
      id: savedGeneSetId(name),
      name,
      genes: ['GFAP'],
    })
    const sets = [geneSet('A'), geneSet('B'), geneSet('C')]

    it('writes only the colours changed from those the sets’ places give', () => {
      expect(formatGeneSetColorsLink(sets, {})).toBeUndefined()
      expect(
        formatGeneSetColorsLink(sets, {
          // Picked, but the colour A has anyway.
          'gene-set:a': TRANSCRIPT_GENE_PALETTE[0],
          'gene-set:c': '#ABCDEF',
          'gene-set:b': '#123456',
          // Deleted, kept for Undo.
          'gene-set:gone': '#654321',
          [OTHER_TRANSCRIPT_GENES_ID]: OTHER_TRANSCRIPT_GENES_COLOR,
        }),
      ).toBe('B:123456,C:abcdef')
      // Other genes has no name; anything not #rrggbb is left out.
      expect(
        formatGeneSetColorsLink(sets, {
          'gene-set:a': 'red',
          [OTHER_TRANSCRIPT_GENES_ID]: '#000000',
        }),
      ).toBe(':000000')
    })

    it('keeps an edited colour with its set as sets are saved before it', () => {
      const colors = { 'gene-set:a': '#123456', 'gene-set:b': TRANSCRIPT_GENE_PALETTE[2] }

      expect(formatGeneSetColorsLink(sets.slice(0, 2), colors)).toBe(
        `A:123456,B:${TRANSCRIPT_GENE_PALETTE[2].slice(1)}`,
      )
      // A new set goes first: A keeps its colour, and B's is now the one its
      // place gives.
      expect(formatGeneSetColorsLink([geneSet('New'), ...sets.slice(0, 2)], colors)).toBe(
        'A:123456',
      )
    })

    it('escapes names as geneSets= does and reads them back in any case', () => {
      const named = [
        { ...geneSet('T cells; CD4|CD8, 50%: naive'), scoreMode: 'mean' as const },
        { ...geneSet('B'), scoreMode: 'sum' as const },
      ]
      const link = formatGeneSetColorsLink(named, {
        [savedGeneSetId('T cells; CD4|CD8, 50%: naive')]: '#ff0000',
        [OTHER_TRANSCRIPT_GENES_ID]: '#00ff00',
      })

      expect(link).toBe('T cells%3B CD4%7CCD8%2C 50%25: naive:ff0000,:00ff00')
      expect(
        parseGeneSetColorsLink(link, parseGeneSetsLink(formatGeneSetsLink(named))),
      ).toEqual({
        'gene-set:t cells; cd4|cd8, 50%: naive': '#ff0000',
        [OTHER_TRANSCRIPT_GENES_ID]: '#00ff00',
      })
      expect(parseGeneSetColorsLink('b:ABCDEF', named)).toEqual({
        'gene-set:b': '#abcdef',
      })
    })

    it('skips entries naming no saved set, without a colour, or repeated', () => {
      expect(parseGeneSetColorsLink(undefined, sets)).toEqual({})
      expect(
        parseGeneSetColorsLink(
          'A:123456,Gone:654321,B:12345,C,ff0000,:zzzzzz,a:abcdef, :00ff00 ,:0000ff',
          sets,
        ),
      ).toEqual({ 'gene-set:a': '#123456', [OTHER_TRANSCRIPT_GENES_ID]: '#00ff00' })
    })

    it('gives the sets the same colours after a round trip', () => {
      const colors = {
        'gene-set:b': '#123456',
        [OTHER_TRANSCRIPT_GENES_ID]: '#000000',
      }
      const restored = parseGeneSetColorsLink(formatGeneSetColorsLink(sets, colors), sets)

      expect(restored).toEqual(colors)
      expect(
        transcriptGeneSetGrouping(sets, restored).groups.map((group) => group.color),
      ).toEqual(
        transcriptGeneSetGrouping(sets, colors).groups.map((group) => group.color),
      )
    })
  })
})
