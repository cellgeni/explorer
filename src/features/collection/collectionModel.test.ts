import { describe, expect, it } from 'vitest'
import {
  collectionContrastForLink,
  collectionContrastFromLink,
  collectionEntryLabel,
  collectionFirstOpening,
  collectionOrderForLink,
  collectionOrderFromLink,
  collectionPreviewSizeForLink,
  collectionPreviewSizeFromLink,
  collectionSwitchOpening,
  collectionViewForLink,
  collectionViewFromLink,
  COLLECTION_PREVIEW_READING_KEY,
  orderedByMeanExpression,
  readAllCollectionPreviews,
  writeReadAllCollectionPreviews,
} from './collectionModel'

describe('collectionEntryLabel', () => {
  it('uses the name, or the last meaningful part of the path', () => {
    expect(
      collectionEntryLabel({
        path: 'a.zarr',
        url: 'https://x.test/a.zarr',
        name: 'Sham A',
      }),
    ).toBe('Sham A')
    expect(
      collectionEntryLabel({
        path: 'runs/sham-b/outs',
        url: 'https://x.test/runs/sham-b/outs',
      }),
    ).toBe('sham-b')
  })
})

describe('collectionViewFromLink', () => {
  it('reads the grid and names only, and the row otherwise', () => {
    expect(collectionViewFromLink({ collectionView: 'grid' })).toBe('grid')
    expect(collectionViewFromLink({ collectionView: 'names' })).toBe('names')
    expect(collectionViewFromLink({ collectionView: 'carousel' })).toBe('row')
    expect(collectionViewFromLink({})).toBe('row')
  })

  it('leaves the row, the default, out of the link', () => {
    expect(collectionViewForLink('row')).toBeUndefined()
    expect(collectionViewForLink('grid')).toBe('grid')
    expect(collectionViewForLink('names')).toBe('names')
  })
})

describe('collectionOrderFromLink', () => {
  it('reads the order from the link, the collection order without one', () => {
    expect(collectionOrderFromLink({ collectionOrder: 'expression' })).toBe('expression')
    expect(collectionOrderFromLink({ collectionOrder: 'collection' })).toBe('collection')
    expect(collectionOrderFromLink({ collectionOrder: 'alphabetical' })).toBe(
      'collection',
    )
    expect(collectionOrderFromLink({})).toBe('collection')
  })

  it('leaves the collection order out of the link', () => {
    expect(collectionOrderForLink('collection')).toBeUndefined()
    expect(collectionOrderForLink('expression')).toBe('expression')
  })
})

describe('collectionContrastFromLink', () => {
  it('reads whether the previews of images take the main view’s windows', () => {
    expect(collectionContrastFromLink({ collectionContrast: 'main' })).toBe('main')
    expect(collectionContrastFromLink({ collectionContrast: 'shared' })).toBe('own')
    expect(collectionContrastFromLink({})).toBe('own')
  })

  it('leaves each image’s own windows out of the link', () => {
    expect(collectionContrastForLink('own')).toBeUndefined()
    expect(collectionContrastForLink('main')).toBe('main')
  })
})

describe('orderedByMeanExpression', () => {
  const means: Record<string, number | undefined> = {
    a: 1,
    b: 5,
    c: undefined,
    d: 3,
    e: undefined,
    f: 5,
    g: 0,
    h: -2,
  }
  const order = (entries: readonly string[]) =>
    orderedByMeanExpression(entries, (entry) => means[entry])

  it('puts the highest mean first, and entries without one last in their order', () => {
    expect(order(['a', 'b', 'c', 'd', 'e'])).toEqual(['b', 'd', 'a', 'c', 'e'])
    expect(order(['e', 'c', 'a'])).toEqual(['a', 'e', 'c'])
  })

  it('keeps the order given for equal means, and ranks 0 and below as means', () => {
    expect(order(['f', 'b'])).toEqual(['f', 'b'])
    expect(order(['b', 'f'])).toEqual(['b', 'f'])
    expect(order(['c', 'h', 'g', 'a'])).toEqual(['a', 'g', 'h', 'c'])
  })

  it('leaves the entries it is given as they were', () => {
    const entries = ['a', 'b']
    expect(order(entries)).toEqual(['b', 'a'])
    expect(entries).toEqual(['a', 'b'])
    expect(order([])).toEqual([])
  })
})

describe('collectionPreviewSizeFromLink', () => {
  it("reads the grid's preview width within the slider's range", () => {
    expect(collectionPreviewSizeFromLink({ collectionPreviewSize: 320 })).toBe(320)
    expect(collectionPreviewSizeFromLink({ collectionPreviewSize: 20 })).toBe(100)
    expect(collectionPreviewSizeFromLink({ collectionPreviewSize: 5000 })).toBe(600)
    expect(collectionPreviewSizeFromLink({})).toBe(150)
  })

  it('leaves the default width out of the link', () => {
    expect(collectionPreviewSizeForLink(150)).toBeUndefined()
    expect(collectionPreviewSizeForLink(320)).toBe(320)
  })
})

describe('readAllCollectionPreviews', () => {
  it('keeps the choice in storage, every preview by default', () => {
    const items = new Map<string, string>()
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        items.set(key, value)
      },
    }
    expect(readAllCollectionPreviews(storage)).toBe(true)

    writeReadAllCollectionPreviews(false, storage)
    expect(items.get(COLLECTION_PREVIEW_READING_KEY)).toBe('in-view')
    expect(readAllCollectionPreviews(storage)).toBe(false)

    writeReadAllCollectionPreviews(true, storage)
    expect(readAllCollectionPreviews(storage)).toBe(true)
  })

  it('reads every preview when storage is missing or refuses', () => {
    const refusing = {
      getItem: (): string | null => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(readAllCollectionPreviews(null)).toBe(true)
    expect(readAllCollectionPreviews(refusing)).toBe(true)
    expect(() => {
      writeReadAllCollectionPreviews(false, refusing)
    }).not.toThrow()
  })
})

describe('collectionFirstOpening', () => {
  it('restores the defaults as a version 2 link, with genes colouring cells', () => {
    expect(
      collectionFirstOpening({
        genes: ['Aqp4'],
        geneColorScale: 'magma',
        geneRange: [0, 25],
      }),
    ).toEqual({
      linkState: {
        linkVersion: 2,
        selectedGenes: ['Aqp4'],
        geneExpressionColorScale: 'magma',
        geneExpressionScaleRange: '0,25',
        observationColorMode: 'gene-expression',
      },
      ignored: [],
    })
    expect(collectionFirstOpening(undefined)).toEqual({
      linkState: { linkVersion: 2 },
      ignored: [],
    })
  })

  // A link's groups= is an ID; the set is named by its ID or name, so it
  // goes apart from the link state.
  it('opens the annotation set apart from the link, colouring by it without genes', () => {
    expect(collectionFirstOpening({ annotationSet: 'Cell state' })).toEqual({
      linkState: { linkVersion: 2, observationColorMode: 'annotations' },
      annotationSet: 'Cell state',
      ignored: [],
    })
    expect(collectionFirstOpening({ genes: ['AQP4'], annotationSet: 'Niche' })).toEqual({
      linkState: {
        linkVersion: 2,
        selectedGenes: ['AQP4'],
        observationColorMode: 'gene-expression',
      },
      annotationSet: 'Niche',
      ignored: [],
    })
  })

  it('drops values the controls do not have', () => {
    expect(collectionFirstOpening({ colorCellsBy: 'cluster' })).toEqual({
      linkState: { linkVersion: 2 },
      ignored: ['defaults.colorCellsBy "cluster" is not a known value'],
    })
  })
})

const NOTHING_LOADED = {
  annotationGroupId: null,
  hiddenAnnotationIds: [],
  hiddenAnnotationSetIds: [],
  annotationColors: {},
  cellMetadataTrackId: null,
} as const

describe('collectionSwitchOpening', () => {
  it('keeps the genes and how cells are coloured', () => {
    expect(
      collectionSwitchOpening({
        ...NOTHING_LOADED,
        selectedGenes: ['Aqp4', 'Gfap'],
        observationColorMode: 'gene-expression',
        geneExpressionScoreMode: 'mean',
      }).linkState,
    ).toEqual({
      linkVersion: 2,
      selectedGenes: ['Aqp4', 'Gfap'],
      observationColorMode: 'gene-expression',
      geneExpressionScoreMode: 'mean',
    })
  })

  it('keeps the expression matrix the genes are read from, unless it is /X', () => {
    const open = (expressionMatrix: string) =>
      collectionSwitchOpening({
        ...NOTHING_LOADED,
        selectedGenes: ['Sst'],
        expressionMatrix,
        observationColorMode: 'gene-expression',
        geneExpressionScoreMode: 'sum',
      }).linkState

    expect(open('/raw/X')).toEqual({
      linkVersion: 2,
      selectedGenes: ['Sst'],
      expressionMatrix: '/raw/X',
      observationColorMode: 'gene-expression',
      geneExpressionScoreMode: 'sum',
    })
    expect(open('/X')).not.toHaveProperty('expressionMatrix')
  })

  it('keeps the annotation set, its hidden classes and colours, whether it is hidden, and the metadata column', () => {
    expect(
      collectionSwitchOpening({
        selectedGenes: [],
        observationColorMode: 'annotations',
        geneExpressionScoreMode: 'sum',
        annotationGroupId: 'analysis:coarse_celltype',
        hiddenAnnotationIds: ['analysis:coarse_celltype:astrocytes'],
        hiddenAnnotationSetIds: ['analysis:coarse_celltype'],
        annotationColors: { 'analysis:coarse_celltype:neurons': '#123456' },
        cellMetadataTrackId: 'h5ad:cell_area',
      }),
    ).toEqual({
      linkState: {
        linkVersion: 2,
        selectedGenes: [],
        observationColorMode: 'annotations',
        geneExpressionScoreMode: 'sum',
        annotationGroupIds: ['analysis:coarse_celltype'],
        hiddenAnnotationIds: ['analysis:coarse_celltype:astrocytes'],
        hiddenAnnotationSetIds: ['analysis:coarse_celltype'],
        cellMetadataTrackId: 'h5ad:cell_area',
      },
      annotationColors: { 'analysis:coarse_celltype:neurons': '#123456' },
      ignored: [],
    })
  })
})
