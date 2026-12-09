import { describe, expect, it } from 'vitest'
import { micrometers } from '../../data/coords'
import {
  EMPTY_GENE_EXPRESSION_SCALE_DOMAIN,
  expressionMatrixLabel,
  expressionMatrixOf,
  IDLE_GENE_EXPRESSION_STATE,
  IDLE_GENE_PANEL_STATE,
  defaultGeneSetName,
  filterGeneOptions,
  geneMatchedByAlias,
  geneSearchEmptyMessage,
  geneExpressionLoadFailed,
  geneExpressionLoadReady,
  geneExpressionLoadStarted,
  formatGeneExpressionTiming,
  formatGeneScaleValue,
  geneExpressionWaiting,
  genePanelLoadFailed,
  genePanelLoadReady,
  genePanelLoadStarted,
  genePanelMatricesListed,
  genePanelMatrixFailed,
  genePanelMatrixReady,
  genePanelMatrixStarted,
  genePanelMissingGenes,
  genePanelSearchColumnFailed,
  genePanelSearchColumnReady,
  genePanelSearchColumnStarted,
  geneSearchColumnLabel,
  geneExpressionModeLabel,
  geneExpressionBatchScaleKey,
  geneExpressionScaleDomainWith,
  geneExpressionScaleKeyFor,
  geneExpressionScaleSource,
  geneExpressionStatusCopy,
  genePanelStatusCopy,
  parseGeneExpressionColorScale,
  parseGeneExpressionDetailMode,
  roundGeneScaleValue,
  parseGeneExpressionScoreMode,
  formatGeneSetsLink,
  parseGeneSetSymbols,
  geneSetSymbolsNotice,
  matchGeneSetSymbols,
  unnamedGeneSetName,
  parseGeneSetsLink,
  rememberedGeneExpressionScale,
  savedGeneSetId,
  withGeneSetAt,
} from './geneControlsModel'

describe('geneControlsModel', () => {
  it('constructs gene panel transitions', () => {
    const error = { title: 'Unavailable' }

    expect(IDLE_GENE_PANEL_STATE).toEqual({ status: 'idle' })
    expect(genePanelLoadStarted('https://example.test/output')).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
    })
    expect(
      genePanelLoadReady('https://example.test/output', ['Gapdh', 'Actb', 'Gad1']),
    ).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      genes: ['Actb', 'Gad1', 'Gapdh'],
    })
    expect(
      genePanelLoadReady(
        'https://example.test/output',
        ['MYH7'],
        new Map([['MYH7', 'ENSG00000092054']]),
      ),
    ).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      genes: ['MYH7'],
      aliases: new Map([['MYH7', 'ENSG00000092054']]),
    })
    expect(genePanelLoadReady('https://example.test/output', ['A'], new Map())).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      genes: ['A'],
    })
    expect(genePanelLoadFailed('https://example.test/output', error)).toEqual({
      status: 'error',
      url: 'https://example.test/output',
      error,
    })
  })

  it('picks the var column the gene search matches besides the names', () => {
    const url = 'https://example.test/cellxgene.h5ad'
    const columns = [
      { key: '_index', index: true },
      { key: 'feature_biotype', index: false },
    ]
    const ready = genePanelLoadReady(
      url,
      ['MYH7'],
      new Map([['MYH7', 'ENSG00000092054']]),
      { columns, column: '_index' },
    )

    expect(ready).toMatchObject({ search: { columns, column: '_index' } })
    // A table without text columns has no picker.
    expect(
      genePanelLoadReady(url, ['MYH7'], new Map(), { columns: [], column: null }),
    ).not.toHaveProperty('search')

    // The old column is matched until the new one is read.
    const pending = genePanelSearchColumnStarted(ready, url, 'feature_biotype')
    expect(pending).toMatchObject({
      aliases: new Map([['MYH7', 'ENSG00000092054']]),
      search: { columns, column: '_index', pending: 'feature_biotype' },
    })
    expect(
      genePanelSearchColumnReady(
        pending,
        url,
        'feature_biotype',
        new Map([['MYH7', 'protein_coding']]),
      ),
    ).toEqual({
      status: 'ready',
      url,
      genes: ['MYH7'],
      aliases: new Map([['MYH7', 'protein_coding']]),
      search: { columns, column: 'feature_biotype' },
    })
    expect(
      genePanelSearchColumnFailed(pending, url, 'feature_biotype', 'Could not read'),
    ).toMatchObject({
      aliases: new Map([['MYH7', 'ENSG00000092054']]),
      search: { columns, column: '_index', error: 'Could not read' },
    })

    // None drops the aliases at once, and a later read of another column is
    // not applied.
    const none = genePanelSearchColumnStarted(pending, url, null)
    expect(none).toEqual({
      status: 'ready',
      url,
      genes: ['MYH7'],
      search: { columns, column: null },
    })
    expect(
      genePanelSearchColumnReady(none, url, 'feature_biotype', new Map([['MYH7', 'x']])),
    ).toBe(none)

    // Picking the column already matched clears a pending read and its error.
    expect(genePanelSearchColumnStarted(pending, url, '_index')).toMatchObject({
      search: { columns, column: '_index' },
    })
    expect(genePanelSearchColumnStarted(pending, url, '_index')).not.toHaveProperty(
      'search.pending',
    )

    // Another dataset's panel is left alone.
    expect(genePanelSearchColumnStarted(ready, 'https://example.test/other', null)).toBe(
      ready,
    )
    expect(geneSearchColumnLabel(columns[0]!)).toBe('Index')
    expect(geneSearchColumnLabel({ key: 'gene_ids', index: true })).toBe(
      'gene_ids (index)',
    )
    expect(geneSearchColumnLabel(columns[1]!)).toBe('feature_biotype')
  })

  it('offers the matrices of an AnnData table with more than one', () => {
    const url = 'https://example.test/matrices.h5ad'
    const options = ['/X', '/layers/counts', '/raw/X']

    // Nothing to choose between with /X alone, or without a list.
    expect(
      genePanelLoadReady(url, ['Actb'], undefined, undefined, ['/X']),
    ).not.toHaveProperty('matrices')
    expect(genePanelLoadReady(url, ['Actb'])).not.toHaveProperty('matrices')

    const ready = genePanelLoadReady(url, ['Actb'], undefined, undefined, options)
    expect(ready).toMatchObject({ matrices: { options, selected: '/X' } })
    expect(expressionMatrixOf(ready)).toBe('/X')
    expect(expressionMatrixLabel(ready)).toBe('/X')
    // The path is named only where there is a choice.
    expect(expressionMatrixLabel(genePanelLoadReady(url, ['Actb']))).toBeUndefined()
    expect(expressionMatrixOf(genePanelLoadStarted(url))).toBe('/X')
    expect(expressionMatrixOf(IDLE_GENE_PANEL_STATE)).toBe('/X')
  })

  it('adds the matrices once they are listed, to the panel they were listed for', () => {
    const url = 'https://example.test/matrices.h5ad'
    const columns = [{ key: 'gene_ids', index: true }]
    const ready = genePanelSearchColumnStarted(
      genePanelLoadReady(url, ['Actb'], new Map(), { columns, column: null }),
      url,
      'gene_ids',
    )

    // Whatever the panel has changed to since the load is kept.
    expect(genePanelMatricesListed(ready, url, ['/X', '/raw/X'])).toEqual({
      ...ready,
      matrices: { options: ['/X', '/raw/X'], selected: '/X' },
    })
    // Nothing to choose between, a late list for another panel, and a second.
    expect(genePanelMatricesListed(ready, url, ['/X'])).toBe(ready)
    expect(
      genePanelMatricesListed(ready, 'https://example.test/other', ['/X', '/raw/X']),
    ).toBe(ready)
    const listed = genePanelMatricesListed(ready, url, ['/X', '/raw/X'])
    expect(genePanelMatricesListed(listed, url, ['/X', '/layers/counts'])).toBe(listed)
    const loading = genePanelLoadStarted(url)
    expect(genePanelMatricesListed(loading, url, ['/X', '/raw/X'])).toBe(loading)
  })

  it("lists raw/X's genes in place of the table's, and goes back to them", () => {
    const url = 'https://example.test/matrices.h5ad'
    const columns = [{ key: 'gene_ids', index: true }]
    const aliases = new Map([['Gad1', 'ENSG1']])
    const options = ['/X', '/layers/counts', '/raw/X']
    const ready = genePanelLoadReady(
      url,
      ['Gad1', 'Actb'],
      aliases,
      { columns, column: 'gene_ids' },
      options,
    )

    // The matrix in use stays until the new one is read.
    const pending = genePanelMatrixStarted(ready, url, '/raw/X')
    expect(pending).toMatchObject({
      genes: ['Actb', 'Gad1'],
      matrices: { selected: '/X', pending: '/raw/X' },
    })
    expect(expressionMatrixOf(pending)).toBe('/X')

    const raw = genePanelMatrixReady(pending, url, '/raw/X', {
      genes: ['Sst', 'Gad1', 'Actb'],
      aliases: new Map([['Sst', 'ENSG2']]),
    })
    expect(raw).toMatchObject({
      status: 'ready',
      genes: ['Actb', 'Gad1', 'Sst'],
      aliases: new Map([['Sst', 'ENSG2']]),
      matrices: { selected: '/raw/X' },
    })
    expect(expressionMatrixOf(raw)).toBe('/raw/X')
    // raw/var has no var columns to search by.
    expect(raw).not.toHaveProperty('search')

    // A layer has the table's genes, aliases and search column again, whatever
    // the read says.
    const layer = genePanelMatrixReady(
      genePanelMatrixStarted(raw, url, '/layers/counts'),
      url,
      '/layers/counts',
      { genes: ['Sst'], aliases: new Map() },
    )
    expect(layer).toEqual({
      status: 'ready',
      url,
      genes: ['Actb', 'Gad1'],
      aliases,
      search: { columns, column: 'gene_ids' },
      matrices: { options, selected: '/layers/counts' },
    })

    // raw again: the table's are kept to go back to.
    expect(
      genePanelMatrixReady(genePanelMatrixStarted(layer, url, '/raw/X'), url, '/raw/X', {
        genes: ['Sst'],
        aliases: new Map(),
      }),
    ).toMatchObject({ genes: ['Sst'], matrices: { selected: '/raw/X' } })
  })

  it('keeps the matrix when a var column for the search is picked', () => {
    const url = 'https://example.test/matrices.h5ad'
    const columns = [{ key: 'gene_ids', index: true }]
    const ready = genePanelLoadReady(
      url,
      ['Actb'],
      new Map(),
      { columns, column: null },
      ['/X', '/raw/X'],
    )

    expect(genePanelSearchColumnStarted(ready, url, 'gene_ids')).toMatchObject({
      matrices: { selected: '/X' },
    })
    expect(genePanelSearchColumnStarted(ready, url, null)).toMatchObject({
      matrices: { selected: '/X' },
    })
  })

  it('says why a matrix could not be read, and ignores a read nobody waits for', () => {
    const url = 'https://example.test/matrices.h5ad'
    const ready = genePanelLoadReady(url, ['Actb'], undefined, undefined, [
      '/X',
      '/raw/X',
    ])
    const pending = genePanelMatrixStarted(ready, url, '/raw/X')
    const failed = genePanelMatrixFailed(pending, url, '/raw/X', 'Could not read /raw/X')

    expect(failed).toMatchObject({
      genes: ['Actb'],
      matrices: { selected: '/X', error: 'Could not read /raw/X' },
    })
    expect(failed).not.toHaveProperty('matrices.pending')
    // Picking again clears the error, and picking the one in use drops the read.
    expect(genePanelMatrixStarted(failed, url, '/raw/X')).not.toHaveProperty(
      'matrices.error',
    )
    const cleared = genePanelMatrixStarted(pending, url, '/X')
    expect(cleared).not.toHaveProperty('matrices.pending')

    // A late read, one for another dataset, or a matrix the table lacks.
    const read = { genes: ['Sst'], aliases: new Map<string, string>() }
    expect(genePanelMatrixReady(cleared, url, '/raw/X', read)).toBe(cleared)
    expect(genePanelMatrixFailed(cleared, url, '/raw/X', 'late')).toBe(cleared)
    expect(genePanelMatrixStarted(ready, 'https://example.test/other', '/raw/X')).toBe(
      ready,
    )
    expect(genePanelMatrixStarted(ready, url, '/layers/spliced')).toBe(ready)
  })

  it('lists the selected genes the matrix lacks', () => {
    const url = 'https://example.test/matrices.h5ad'
    const ready = genePanelLoadReady(url, ['Actb', 'Gad1'], undefined, undefined, [
      '/X',
      '/raw/X',
    ])

    expect(genePanelMissingGenes(ready, ['Actb', 'Sst'])).toEqual(['Sst'])
    expect(genePanelMissingGenes(ready, ['Actb'])).toEqual([])
    // Without a choice of matrices a gene is not offered unless the table has it.
    expect(
      genePanelMissingGenes(genePanelLoadReady(url, ['Actb']), ['Actb', 'Sst']),
    ).toEqual([])
    expect(genePanelMissingGenes(genePanelLoadStarted(url), ['Sst'])).toEqual([])
  })

  it('keeps the gene scale of each matrix apart', () => {
    expect(geneExpressionScaleSource('https://example.test/a.h5ad', '/X')).toBe(
      'https://example.test/a.h5ad',
    )
    expect(geneExpressionScaleSource('https://example.test/a.h5ad', '/raw/X')).not.toBe(
      geneExpressionScaleSource('https://example.test/a.h5ad', '/layers/counts'),
    )
  })

  it('constructs gene expression transitions', () => {
    const error = { title: 'Unavailable' }

    expect(IDLE_GENE_EXPRESSION_STATE).toEqual({ status: 'idle' })
    expect(geneExpressionWaiting('Zoom in')).toEqual({
      status: 'waiting',
      message: 'Zoom in',
    })
    expect(
      geneExpressionLoadStarted('https://example.test/output', ['Actb'], 'sampled', 100),
    ).toEqual({
      status: 'loading',
      url: 'https://example.test/output',
      genes: ['Actb'],
      mode: 'sampled',
      visibleCellCount: 100,
    })
    expect(
      geneExpressionLoadReady('https://example.test/output', ['Actb'], 'exact', 12, 100),
    ).toEqual({
      status: 'ready',
      url: 'https://example.test/output',
      genes: ['Actb'],
      mode: 'exact',
      cellCount: 12,
      visibleCellCount: 100,
    })
    expect(geneExpressionLoadFailed('https://example.test/output', error)).toEqual({
      status: 'error',
      url: 'https://example.test/output',
      error,
    })
  })

  it('formats panel and expression statuses', () => {
    expect(genePanelStatusCopy({ status: 'idle' })).toBe('Idle')
    expect(
      genePanelStatusCopy({
        status: 'ready',
        url: 'https://example.test/output',
        genes: ['Actb', 'Gad1'],
      }),
    ).toBe('2 genes')

    expect(
      geneExpressionStatusCopy({
        status: 'loading',
        url: 'https://example.test/output',
        genes: ['Actb'],
        mode: 'sampled',
        visibleCellCount: 100,
      }),
    ).toBe('Expression sample: Actb')
    expect(
      geneExpressionStatusCopy({
        status: 'ready',
        url: 'https://example.test/output',
        genes: ['Actb'],
        mode: 'overview-sampled',
        cellCount: 25,
        visibleCellCount: 1000,
      }),
    ).toBe('25 of 1,000 cells have Actb (overview)')
    expect(
      geneExpressionStatusCopy({
        status: 'ready',
        url: 'https://example.test/output',
        genes: ['Actb'],
        mode: 'sampled',
        cellCount: 25,
        visibleCellCount: 1000,
      }),
    ).toBe('25 of 1,000 cells in view have Actb (sample)')
    expect(
      geneExpressionStatusCopy({
        status: 'ready',
        url: 'https://example.test/output',
        genes: ['Actb'],
        mode: 'all-cells',
        cellCount: 25,
        visibleCellCount: 1000,
      }),
    ).toBe('25 of 1,000 cells have Actb')
    expect(
      geneExpressionStatusCopy({
        status: 'ready',
        url: 'https://example.test/output',
        genes: ['Actb', 'Cd3e'],
        mode: 'exact',
        cellCount: 25,
        visibleCellCount: 1000,
      }),
    ).toBe('25 cells in view have Actb or Cd3e')
    expect(
      geneExpressionStatusCopy({
        status: 'ready',
        url: 'https://example.test/output',
        genes: ['Actb', 'Cd3e', 'Cd8a'],
        mode: 'exact-region',
        cellCount: 1,
        visibleCellCount: 1000,
      }),
    ).toBe('1 cell in view has one of 3 genes')
    expect(
      geneExpressionStatusCopy(
        {
          status: 'ready',
          url: 'https://example.test/output',
          genes: ['Actb'],
          mode: 'all-cells',
          cellCount: 1,
          visibleCellCount: 370,
        },
        'spots',
      ),
    ).toBe('1 of 370 spots has Actb')
    expect(geneExpressionStatusCopy({ status: 'waiting', message: 'Zoom in' })).toBe(
      'Zoom in',
    )
    expect(
      geneExpressionStatusCopy({
        status: 'error',
        url: 'https://example.test/output',
        error: { title: 'Unavailable' },
      }),
    ).toBe('Expression failed - Unavailable')
  })

  it('formats modes, timings, scales, and parser values', () => {
    expect(geneExpressionModeLabel('exact')).toBe('Expression')
    expect(geneExpressionModeLabel('all-cells')).toBe('Expression all cells')
    expect(geneExpressionModeLabel('all-cells', 'bins')).toBe('Expression all bins')
    expect(
      formatGeneExpressionTiming({
        totalMs: 10.4,
        viewportCellsMs: 2.1,
        matrixReadMs: 3.7,
        scoreCellsMs: 4.4,
      }),
    ).toBe('total 10 ms, viewport 2 ms, matrix 4 ms, score 4 ms')
    expect(formatGeneExpressionTiming(undefined)).toBe('timing unavailable')
    expect(
      geneExpressionScaleKeyFor('https://example.test', 'mean', ['Actb', 'Gad1']),
    ).toBe('https://example.test::mean::Actb|Gad1')
    expect(parseGeneExpressionColorScale('viridis')).toBe('viridis')
    expect(parseGeneExpressionColorScale('rainbow')).toBeUndefined()
    expect(parseGeneExpressionScoreMode('z-score')).toBe('z-score')
    expect(parseGeneExpressionDetailMode('exact-region')).toBe('exact-region')
    expect(parseGeneExpressionDetailMode('all-cells')).toBe('all-cells')
    expect(formatGeneScaleValue(0)).toBe('0')
    expect(formatGeneScaleValue(4.123)).toBe('4.12')
  })

  it('writes small scale values to two significant digits, never "-0"', () => {
    // Fraction-normalised matrices hold scores near 0.001.
    expect(formatGeneScaleValue(0.0042)).toBe('0.0042')
    expect(formatGeneScaleValue(0.0123)).toBe('0.012')
    expect(formatGeneScaleValue(0.0007)).toBe('0.0007')
    expect(formatGeneScaleValue(-0.004)).toBe('-0.004')
    expect(formatGeneScaleValue(0.25)).toBe('0.25')
    expect(formatGeneScaleValue(12.34)).toBe('12.3')
    // The end fields show the same digits.
    expect(roundGeneScaleValue(0.0042)).toBe(0.0042)
    expect(roundGeneScaleValue(0.0123)).toBe(0.012)
    expect(roundGeneScaleValue(-0.004)).toBe(-0.004)
    expect(roundGeneScaleValue(4.123)).toBe(4.12)
    expect(roundGeneScaleValue(12.34)).toBe(12.3)
    expect(roundGeneScaleValue(Number.NaN)).toBe(0)
  })

  it('remembers one Gene scale top per Visium HD bin size', () => {
    const key = geneExpressionScaleKeyFor('https://example.test/hd', 'sum', ['Actb'])
    const bins = (binSizeMicrometers: number) => ({
      elements: [
        {
          id: 'bin',
          position: { x: micrometers(0), y: micrometers(0) },
          count: 1,
          binSizeMicrometers,
        },
      ],
    })
    const key16 = geneExpressionBatchScaleKey(key, bins(16))
    const key2 = geneExpressionBatchScaleKey(key, bins(2))
    expect(key16).not.toBe(key2)
    // Other platforms' batches keep the selection's key.
    expect(geneExpressionBatchScaleKey(key, { elements: [] })).toBe(key)

    // Zoomed out, a 2 µm selection reads 16 µm bins, which sum 64 2 µm bins.
    const zoomedOut = geneExpressionScaleDomainWith(
      EMPTY_GENE_EXPRESSION_SCALE_DOMAIN,
      key16,
      99,
      { top: 150, highest: 190 },
    )
    const zoomedIn = geneExpressionScaleDomainWith(zoomedOut, key2, 99, {
      top: 3,
      highest: 6,
    })
    expect(rememberedGeneExpressionScale(zoomedIn, key2, 99)).toMatchObject({
      top: 3,
      highest: 6,
    })
    // Zooming back out restores the 16 µm top.
    expect(rememberedGeneExpressionScale(zoomedIn, key16, 99)).toMatchObject({
      top: 150,
      highest: 190,
    })
    // A lower 16 µm batch read later does not lower it.
    const pannedOut = geneExpressionScaleDomainWith(zoomedIn, key16, 99, {
      top: 40,
      highest: 50,
    })
    expect(rememberedGeneExpressionScale(pannedOut, key16, 99).top).toBe(150)
    expect(rememberedGeneExpressionScale(pannedOut, key2, 99).top).toBe(3)
    // Other genes, or another percentile, start afresh.
    const otherGenes = geneExpressionScaleKeyFor('https://example.test/hd', 'sum', [
      'Gad1',
    ])
    const switched = geneExpressionScaleDomainWith(
      pannedOut,
      geneExpressionBatchScaleKey(otherGenes, bins(16)),
      99,
      { top: 9, highest: 9 },
    )
    expect(switched.otherBinSizes).toBeUndefined()
    expect(rememberedGeneExpressionScale(pannedOut, key16, 95)).toBe(
      EMPTY_GENE_EXPRESSION_SCALE_DOMAIN,
    )
  })

  it('filters gene options and parses saved gene-set symbols', () => {
    expect(filterGeneOptions(['Actb', 'Gad1', 'Gapdh'], 'ga', ['Gad1'])).toEqual([
      'Gapdh',
    ])
    expect(filterGeneOptions(['Actb', 'Gad1', 'Gapdh'], '', [], { limit: 2 })).toEqual([
      'Actb',
      'Gad1',
    ])
    expect(parseGeneSetSymbols('gad1, ACTB; missing actb', ['Actb', 'Gad1'])).toEqual([
      'Actb',
      'Gad1',
    ])
    expect(defaultGeneSetName([])).toBe('Selected genes')
  })

  it('lists the typed symbols that match no gene', () => {
    const match = matchGeneSetSymbols('gad1, Foo; ACTB foo BAR2', ['Actb', 'Gad1'])

    // Once each, as first typed, in typed order.
    expect(match).toEqual({ genes: ['Actb', 'Gad1'], unmatched: ['Foo', 'BAR2'] })
    expect(geneSetSymbolsNotice(match)).toBe(
      'Applied 2 genes. No gene in this dataset matches Foo or BAR2.',
    )
    expect(geneSetSymbolsNotice(matchGeneSetSymbols('Actb', ['Actb']))).toBeNull()
    expect(
      geneSetSymbolsNotice(matchGeneSetSymbols('x1 x2 x3 x4 x5 x6 x7 Actb', ['Actb'])),
    ).toBe(
      'Applied 1 gene. No gene in this dataset matches x1, x2, x3, x4, x5 and 2 more.',
    )
    expect(geneSetSymbolsNotice(matchGeneSetSymbols('nope', ['Actb']))).toBe(
      'No gene in this dataset matches nope. The selection is unchanged.',
    )
  })

  it('numbers an unnamed set whose default name a set of other genes has', () => {
    const saved = (genes: readonly string[]) => {
      const name = defaultGeneSetName(genes)
      return { id: savedGeneSetId(name), name, genes, scoreMode: 'sum' as const }
    }
    const proliferation = ['CCNB1', 'CDK1', 'MKI67', 'TOP2A']
    const other = ['CCNB1', 'CDK1', 'MKI67', 'PCNA']

    expect(unnamedGeneSetName(other, [])).toBe('CCNB1, CDK1, MKI67 +1')
    expect(unnamedGeneSetName(other, [saved(proliferation)])).toBe(
      'CCNB1, CDK1, MKI67 +1 (2)',
    )
    expect(
      unnamedGeneSetName(other, [
        saved(proliferation),
        {
          id: savedGeneSetId('CCNB1, CDK1, MKI67 +1 (2)'),
          name: 'CCNB1, CDK1, MKI67 +1 (2)',
          genes: ['CCNB1', 'CDK1', 'MKI67', 'AURKA'],
          scoreMode: 'sum',
        },
      ]),
    ).toBe('CCNB1, CDK1, MKI67 +1 (3)')
    // The same genes again take their set's name, and replace it.
    expect(unnamedGeneSetName(proliferation, [saved(proliferation)])).toBe(
      'CCNB1, CDK1, MKI67 +1',
    )
  })

  it('matches gene aliases in search and gene-set symbols', () => {
    const genes = ['MYH6', 'MYH7', 'NPPA']
    const aliases = new Map([
      ['MYH6', 'ENSG00000197616'],
      ['MYH7', 'ENSG00000092054'],
      ['NPPA', 'NPPB'],
    ])

    expect(filterGeneOptions(genes, 'ensg0000009', [], { aliases })).toEqual(['MYH7'])
    expect(filterGeneOptions(genes, 'ENSG', ['MYH6'], { aliases })).toEqual(['MYH7'])
    expect(filterGeneOptions(genes, 'ensg', [])).toEqual([])
    // A gene name wins over another gene's alias spelled the same way.
    expect(
      parseGeneSetSymbols(
        'ENSG00000092054 ensg00000197616 MYH7 nppb',
        [...genes, 'NPPB'],
        aliases,
      ),
    ).toEqual(['MYH6', 'MYH7', 'NPPB'])
    expect(defaultGeneSetName(['A', 'B', 'C', 'D'])).toBe('A, B, C +1')
  })

  it('ranks exact matches, then prefixes, alias prefixes and substrings', () => {
    const genes = ['NIPSNAP1', 'SNAP25', 'XSNAP', 'SNAP23', 'GAD1']
    const aliases = new Map([['GAD1', 'SNAPLIKE']])

    expect(filterGeneOptions(genes, 'snap', [], { aliases })).toEqual([
      'SNAP25',
      'SNAP23',
      'GAD1',
      'NIPSNAP1',
      'XSNAP',
    ])
    expect(filterGeneOptions(genes, 'snap25', [])).toEqual(['SNAP25'])
    expect(filterGeneOptions(genes, 'snaplike', [], { aliases })).toEqual(['GAD1'])
    expect(filterGeneOptions(genes, 'snap', ['SNAP25'], { limit: 2 })).toEqual([
      'SNAP23',
      'NIPSNAP1',
    ])
  })

  it('says when a search finds only genes that are already selected', () => {
    expect(geneSearchEmptyMessage('snap25', ['SNAP25'], { noun: 'genes' })).toBe(
      'SNAP25 is already selected',
    )
    expect(
      geneSearchEmptyMessage('snap', ['SNAP23', 'SNAP25', 'SNAP29', 'SNAP91'], {
        noun: 'genes',
      }),
    ).toBe('SNAP23, SNAP25, SNAP29 and 1 more are already selected')
    expect(geneSearchEmptyMessage('zzz', ['SNAP25'], { noun: 'features' })).toBe(
      'No matching features',
    )
    expect(geneSearchEmptyMessage('', [], { noun: 'genes' })).toBe('No matching genes')
  })

  it('says which empty case the list is in, given the panel (ISS-135)', () => {
    const empty = (search: string, selected: readonly string[], extra = {}) =>
      geneSearchEmptyMessage(search, selected, {
        noun: 'genes',
        optionCount: 2,
        ...extra,
      })

    expect(empty('', ['HAMP', 'TTN'])).toBe('All genes are selected')
    expect(empty('', [], { optionCount: 0 })).toBe('')
    expect(empty(' LEAP1 ', [])).toBe('No gene named LEAP1.')
    expect(empty('LEAP1', [], { searchColumn: null })).toBe(
      'No gene named LEAP1. Other names are found only in a column of the file: choose one under Also search.',
    )
    expect(empty('LEAP1', [], { searchColumn: 'gene_ids' })).toBe(
      'No gene named LEAP1, or with that gene_ids.',
    )
    expect(empty('hamp', ['HAMP'])).toBe('HAMP is already selected')
  })

  it('tells a match on the alias alone from one on the name (ISS-087)', () => {
    expect(geneMatchedByAlias('CYP3A4', 'ENSG00000160868', 'ENSG00000160868')).toBe(true)
    expect(geneMatchedByAlias('CYP3A4', 'cyp3', 'ENSG00000160868')).toBe(false)
    expect(geneMatchedByAlias('CYP3A4', 'ensg', undefined)).toBe(false)
    expect(geneMatchedByAlias('CYP3A4', ' ', 'ENSG00000160868')).toBe(false)
  })

  it('puts a removed gene set back at its place, unless it is back already', () => {
    const set = (id: string, name: string) => ({
      id,
      name,
      genes: ['Actb'],
      scoreMode: 'sum' as const,
    })
    const remaining = [set('a', 'First'), set('c', 'Third')]

    expect(
      withGeneSetAt(remaining, set('b', 'Second'), 1).map((geneSet) => geneSet.id),
    ).toEqual(['a', 'b', 'c'])
    expect(withGeneSetAt(remaining, set('b', 'Second'), 9).at(-1)?.id).toBe('b')
    // A set saved since under the same name wins.
    expect(withGeneSetAt(remaining, set('b', 'third'), 0)).toBe(remaining)
  })

  it('writes saved gene sets to the link and reads them back', () => {
    const sets = [
      {
        id: savedGeneSetId('Actb, Gad1'),
        name: 'Actb, Gad1',
        genes: ['Actb', 'Gad1'],
        scoreMode: 'mean' as const,
      },
      {
        id: savedGeneSetId('T|B; 100%'),
        name: 'T|B; 100%',
        genes: ['CD3E', 'MS4A1'],
        scoreMode: 'sum' as const,
      },
    ]
    const link = formatGeneSetsLink(sets)

    expect(link).toBe('Actb%2C Gad1|mean|Actb,Gad1;T%7CB%3B 100%25|sum|CD3E,MS4A1')
    expect(parseGeneSetsLink(link)).toEqual(sets)
    expect(formatGeneSetsLink([])).toBeUndefined()
    expect(parseGeneSetsLink(undefined)).toEqual([])
  })

  it('drops link gene sets without a name or genes, and repeated names', () => {
    expect(
      parseGeneSetsLink(
        'Markers|z-score|Actb;|sum|Gad1;Empty|sum|;markers|sum|Sst;Odd|nope|Vip',
      ),
    ).toEqual([
      { id: 'gene-set:markers', name: 'Markers', genes: ['Actb'], scoreMode: 'z-score' },
      // An unknown score reads as the default.
      { id: 'gene-set:odd', name: 'Odd', genes: ['Vip'], scoreMode: 'sum' },
    ])
  })
})
