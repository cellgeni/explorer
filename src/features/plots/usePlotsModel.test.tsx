import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Annotation } from '../../data/annotation'
import type { GeneValuesSource } from '../../data/geneValues'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'
import type { CollectionPreviewLoaders } from '../collection/collectionPreviewData'
import { DATASETS_SET_ID } from './plotsPanelModel'
import { usePlotsModel, type PlotsModelInput } from './usePlotsModel'

const ROW_IDS = ['a', 'b', 'c', 'd']
const annotations: readonly Annotation<string>[] = [
  { id: 'analysis:cluster:a', label: 'cluster: A', cellIds: ['a', 'b'] },
  { id: 'analysis:cluster:b', label: 'cluster: B', cellIds: ['c', 'd'] },
]
const allClasses = annotations.map((annotation) => ({
  id: annotation.id,
  color: '#123456',
}))

// A scaled matrix: a negative value, so log1p is off.
const source: GeneValuesSource = {
  geneValuesRowIds: async () => ROW_IDS,
  estimateGeneValuesRead: async () => ({ kind: 'read', bytes: 0 }),
  geneValues: async (genes) =>
    genes.map((gene) => ({
      gene,
      rows: new Uint32Array([0, 2]),
      values: new Float32Array([-1.5, 2.5]),
    })),
}
const getSpatialDataset = (async () =>
  source) as unknown as PlotsModelInput['getSpatialDataset']
const selectedGenes = ['Actb']

function input(visibleClasses: PlotsModelInput['visibleClasses']): PlotsModelInput {
  return {
    open: true,
    plotKind: 'dot',
    onPlotKindChange: vi.fn(),
    available: true,
    datasetUrl: 'https://example.test/scaled.h5ad',
    datasetReady: true,
    platformLabel: 'H5AD',
    getSpatialDataset,
    annotations,
    visibleClasses,
    selection: null,
    savedSelections: [],
    loadSelectionCells: vi.fn(),
    datasetSets: [],
    loadSetAnnotations: vi.fn(),
    selectedGenes,
    colorScale: 'viridis',
    elementNoun: 'cells',
    appendDebugEvent: vi.fn(),
  }
}

describe('usePlotsModel', () => {
  it('says it is grouping, not that no gene could be read, while the groups change', async () => {
    const seen: { message: string | null; loading: boolean; log1pAvailable: boolean }[] =
      []
    const { result, rerender } = renderHook(
      (props: PlotsModelInput) => {
        const model = usePlotsModel(props)
        if (model.plot === null) {
          seen.push({
            message: model.message,
            loading: model.loading,
            log1pAvailable: model.log1pAvailable,
          })
        }
        return model
      },
      { initialProps: input(allClasses) },
    )
    await waitFor(() => {
      expect(result.current.plot).not.toBeNull()
    })
    seen.length = 0

    // Hide class B: the read gene is grouped anew in the worker.
    act(() => {
      rerender(input(allClasses.slice(0, 1)))
    })
    await waitFor(() => {
      expect(result.current.plot).not.toBeNull()
    })

    expect(seen.length).toBeGreaterThan(0)
    expect(seen).toEqual(
      seen.map(() => ({
        message: 'Grouping the cells…',
        loading: true,
        log1pAvailable: false,
      })),
    )
  })

  it('reads the chosen matrix and names its values by its path', async () => {
    const geneValues = vi.fn(source.geneValues)
    const raw = {
      ...source,
      geneValues,
    } satisfies GeneValuesSource
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: {
        ...input(allClasses),
        getSpatialDataset: (async () =>
          raw) as unknown as PlotsModelInput['getSpatialDataset'],
        expressionMatrix: '/raw/X',
        matrixLabel: '/raw/X',
      },
    })

    await waitFor(() => {
      expect(result.current.plot).not.toBeNull()
    })

    expect(geneValues).toHaveBeenCalledWith(['Actb'], {
      signal: expect.anything(),
      matrix: '/raw/X',
    })
    // Whole numbers would be called counts without a matrix to name.
    expect(result.current.plot).toMatchObject({
      kind: 'dot',
      model: { valueLabel: '/raw/X' },
    })
  })

  it('keeps calling the values counts or X where the table has one matrix', async () => {
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: input(allClasses),
    })

    await waitFor(() => {
      expect(result.current.plot).not.toBeNull()
    })

    expect(result.current.plot).toMatchObject({ kind: 'dot', model: { valueLabel: 'X' } })
  })

  it('orders the genes by the class where their mean is highest under Gene order › Diagonal', async () => {
    // Gad1 is highest in class B (rows c and d), Actb in class A (a and b).
    const markers: GeneValuesSource = {
      ...source,
      geneValues: async (genes) =>
        genes.map((gene) => ({
          gene,
          rows: gene === 'Gad1' ? new Uint32Array([2, 3]) : new Uint32Array([0, 1]),
          values: new Float32Array([3, 3]),
        })),
    }
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: {
        ...input(allClasses),
        getSpatialDataset: (async () =>
          markers) as unknown as PlotsModelInput['getSpatialDataset'],
        selectedGenes: ['Gad1', 'Actb'],
      },
    })
    const plottedGenes = () =>
      result.current.plot?.kind === 'dot'
        ? result.current.plot.model.genes.map(({ gene }) => gene)
        : []

    await waitFor(() => {
      expect(plottedGenes()).toEqual(['Gad1', 'Actb'])
    })
    act(() => {
      result.current.onGeneOrderChange('diagonal')
    })

    expect(result.current.geneOrder).toBe('diagonal')
    expect(plottedGenes()).toEqual(['Actb', 'Gad1'])
    expect(result.current.plot?.model.description).toMatch(
      /Genes are ordered by the group where their mean is highest\.$/,
    )
  })

  it('plots each dataset of the collection as a group under Group by › Datasets', async () => {
    // Two sections whose every cell holds Actb at its section's number.
    const section = (rows: number, value: number): GeneValuesSource => ({
      geneValuesRowIds: async () => Array.from({ length: rows }, (_, row) => `c${row}`),
      estimateGeneValuesRead: async () => ({ kind: 'read', bytes: 0 }),
      geneValues: async (genes) =>
        genes.map((gene) => ({
          gene,
          rows: Uint32Array.from({ length: rows }, (_, row) => row),
          values: new Float32Array(rows).fill(value),
        })),
    })
    const sections: Readonly<Record<string, GeneValuesSource>> = {
      'https://example.test/a.zarr': section(2, 1),
      'https://example.test/b.zarr': section(3, 3),
    }
    const mainDataset = vi.fn(getSpatialDataset)
    const collectionLoaders = {
      detectSpatialDataset: async () =>
        ({ platform: 'xenium' }) as unknown as SpatialDatasetDetection,
      getSpatialDataset: async (url: string) => sections[url],
      loadDatasetOverview: vi.fn(),
      loadGeneExpression: vi.fn(),
      loadAnnotations: vi.fn(),
    } as unknown as CollectionPreviewLoaders
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: {
        ...input(allClasses),
        getSpatialDataset: mainDataset as unknown as PlotsModelInput['getSpatialDataset'],
        collectionDatasets: [
          { url: 'https://example.test/a.zarr', label: 'A' },
          { url: 'https://example.test/b.zarr', label: 'B' },
        ],
        collectionLoaders,
        collectionFileStem: 'Study',
      },
    })

    act(() => {
      result.current.onSetChange(DATASETS_SET_ID)
    })
    await waitFor(() => {
      expect(result.current.status).toBe('1 gene across 2 datasets')
    })

    expect(result.current.plot).toMatchObject({
      kind: 'dot',
      model: {
        groups: [
          { label: 'A', kind: 'dataset' },
          { label: 'B', kind: 'dataset' },
        ],
        valueLabel: 'log1p(counts)',
        summary: 'Dot plot of Actb across 2 datasets',
      },
    })
    expect(
      result.current.plot?.kind === 'dot' ? result.current.plot.model.cells : [],
    ).toMatchObject([
      { groupIndex: 0, cells: 2, expressing: 2, mean: Math.log1p(1) },
      { groupIndex: 1, cells: 3, expressing: 3, mean: Math.log1p(3) },
    ])
    expect(result.current.notes).toEqual([])
  })

  it('shows exact values with no shuffles, and offers edges where cells have areas (33-D12, D13)', async () => {
    // Cells 1 apart with areas of discs 0.4 across: edges 0.6 apart.
    const cells = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ].map(([x = 0, y = 0], row) => ({
      id: ROW_IDS[row] ?? '',
      position: [x, y] as [number, number],
      radiusPixels: 1,
      fillColor: [0, 0, 0, 255] as [number, number, number, number],
      cellArea: Math.PI * 0.2 * 0.2,
    }))
    const onNeighbourhoodSettingsChange = vi.fn()
    const props: PlotsModelInput = {
      ...input(allClasses),
      plotKind: 'neighbourhood',
      cells,
      neighbourhoodUnit: 'µm',
      neighbourhoodLimits: {
        pairLimit: 100,
        maxPermutations: 200,
        shuffleWorkers: 1,
        shufflePairBudget: 0,
      },
      neighbourhoodSettings: {
        radius: 0.7,
        measure: 'edges',
        permutations: 0,
        value: 'z-score',
      },
      onNeighbourhoodSettingsChange,
    }
    const { result } = renderHook((current: PlotsModelInput) => usePlotsModel(current), {
      initialProps: props,
    })

    expect(result.current.neighbourhood).toMatchObject({
      measure: 'edges',
      edgesAvailable: true,
      permutations: 0,
    })
    await waitFor(() => {
      expect(result.current.plot?.kind).toBe('neighbourhood')
    })
    const plot = result.current.plot
    if (plot?.kind !== 'neighbourhood') throw new Error('No neighbourhood plot')
    // Edges 0.6 apart side by side and 1.01 across the diagonal: the four
    // sides pair at 0.7, the diagonals do not.
    expect(plot.model.result).toMatchObject({
      basis: 'exact',
      measure: 'edges',
      permutations: 0,
      pairs: 4,
    })
    expect(plot.model.summary).toContain('edges within 0.7 µm, exact values')

    act(() => {
      result.current.neighbourhood?.onMeasureChange('centres')
    })
    expect(onNeighbourhoodSettingsChange).toHaveBeenCalledWith({
      radius: 0.7,
      measure: 'centres',
      permutations: 0,
      value: 'z-score',
    })
  })

  it('finds which classes sit together under Plot › Neighbourhoods, reading no gene', async () => {
    const geneValues = vi.fn(source.geneValues)
    const cells = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ].map(([x = 0, y = 0], row) => ({
      id: ROW_IDS[row] ?? '',
      position: [x, y] as [number, number],
      radiusPixels: 1,
      fillColor: [0, 0, 0, 255] as [number, number, number, number],
    }))
    const props: PlotsModelInput = {
      ...input(allClasses),
      plotKind: 'neighbourhood',
      getSpatialDataset: (async () => ({
        ...source,
        geneValues,
      })) as unknown as PlotsModelInput['getSpatialDataset'],
      cells,
      neighbourhoodUnit: 'µm',
      neighbourhoodLimits: {
        pairLimit: 100,
        maxPermutations: 200,
        shuffleWorkers: 1,
        shufflePairBudget: 0,
      },
    }
    const { result, rerender } = renderHook(
      (current: PlotsModelInput) => usePlotsModel(current),
      { initialProps: props },
    )

    expect(result.current.neighbourhood).toMatchObject({
      unit: 'µm',
      radius: 20,
      permutations: 100,
      // None (exact), then the shuffles this device allows (33-D12).
      permutationOptions: [0, 100, 200],
      value: 'z-score',
      // These cells have no areas, so distances are from centres alone.
      measure: 'centres',
      edgesAvailable: false,
    })
    await waitFor(() => {
      expect(result.current.plot?.kind).toBe('neighbourhood')
    })
    const plot = result.current.plot
    if (plot?.kind !== 'neighbourhood') throw new Error('No neighbourhood plot')
    // Every cell is within 20 of every other: 6 pairs, 2 within each class.
    expect(Array.from(plot.model.result.observed)).toEqual([2, 4, 4, 2])
    expect(plot.model.groups.map((group) => group.label)).toEqual(['A', 'B'])
    // The exact values show first, then the shuffles' (33-D12).
    await waitFor(() => {
      expect(result.current.status).toBe('Neighbourhoods of 2 classes of cluster')
    })
    expect(geneValues).not.toHaveBeenCalled()

    // A radius no pair is within: every count is 0.
    act(() => {
      result.current.neighbourhood?.onRadiusChange(0.5)
    })
    await waitFor(() => {
      const next = result.current.plot
      expect(next?.kind === 'neighbourhood' && next.model.result.pairs).toBe(0)
    })

    // App keeps the settings for the link: the model shows its and tells
    // it of changes.
    const onNeighbourhoodSettingsChange = vi.fn()
    rerender({
      ...props,
      neighbourhoodSettings: {
        radius: 30,
        measure: 'centres',
        permutations: 200,
        value: 'log2-ratio',
      },
      onNeighbourhoodSettingsChange,
    })
    expect(result.current.neighbourhood).toMatchObject({
      radius: 30,
      permutations: 200,
      value: 'log2-ratio',
    })
    act(() => {
      result.current.neighbourhood?.onPermutationsChange(100)
    })
    expect(onNeighbourhoodSettingsChange).toHaveBeenCalledWith({
      radius: 30,
      measure: 'centres',
      permutations: 100,
      value: 'log2-ratio',
    })

    // App keeps Group by for the link too.
    const onGroupByChange = vi.fn()
    rerender({ ...props, groupBy: 'analysis:cluster', onGroupByChange })
    expect(result.current.setId).toBe('analysis:cluster')
    act(() => {
      result.current.onSetChange('selections')
    })
    expect(onGroupByChange).toHaveBeenCalledWith('selections')

    // Cells placed by an embedding have no neighbourhoods.
    rerender({ ...props, neighbourhoodUnit: null })
    expect(result.current.neighbourhood).toBeNull()
    expect(result.current.message).toBe(
      'Neighbourhoods need cells placed in space; these are placed by an embedding.',
    )
  })

  it('says when the pairs are over the device’s limit', async () => {
    const cells = ROW_IDS.map((id) => ({
      id,
      position: [0, 0] as [number, number],
      radiusPixels: 1,
      fillColor: [0, 0, 0, 255] as [number, number, number, number],
    }))
    const { result } = renderHook((props: PlotsModelInput) => usePlotsModel(props), {
      initialProps: {
        ...input(allClasses),
        plotKind: 'neighbourhood',
        cells,
        neighbourhoodUnit: 'µm',
        neighbourhoodLimits: {
          pairLimit: 5,
          maxPermutations: 1_000,
          shuffleWorkers: 1,
          shufflePairBudget: 0,
        },
      },
    })

    await waitFor(() => {
      expect(result.current.message).toBe(
        'Within 20 µm the cells make 6 neighbour pairs, over the 5 this device holds. Use a smaller radius.',
      )
    })
    expect(result.current.plot).toBeNull()
  })
})
