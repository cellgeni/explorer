import { describe, expect, it, vi } from 'vitest'
import type { GeneValuesRead, GeneValuesReadEstimate } from '../../data/geneValues'
import type { SpatialDatasetDetection } from '../../datasets/datasetFactory'
import type { CollectionPreviewLoaders } from '../collection/collectionPreviewData'
import { CollectionPlotsReader, type CollectionPlotsRequest } from './collectionPlots'
import { plotGroupMean, type PlotGroupStats } from './plotStats'

const MIB = 1024 * 1024

interface FakeDataset {
  readonly platform?: string
  readonly rows?: number
  // Each gene's stored values by row; a gene not listed is not in the matrix.
  readonly genes?: Readonly<Record<string, readonly (readonly [number, number])[]>>
  readonly bytes?: number
  readonly matrices?: readonly string[]
  readonly fail?: string
  readonly noGeneValues?: boolean
}

function fakeLoaders(datasets: Readonly<Record<string, FakeDataset>>) {
  const reads: { url: string; genes: readonly string[]; matrix?: string }[] = []
  const opened: string[] = []
  let retained = 0
  let failures = new Map(
    Object.entries(datasets).flatMap(([url, dataset]) =>
      dataset.fail === undefined ? [] : [[url, dataset.fail] as const],
    ),
  )

  const datasetFor = (url: string) => {
    const dataset = datasets[url]
    if (dataset === undefined) throw new Error(`No dataset ${url}`)
    return dataset
  }

  const loaders = {
    detectSpatialDataset: vi.fn((url: string) =>
      Promise.resolve({
        platform: datasetFor(url).platform ?? 'xenium',
      } as unknown as SpatialDatasetDetection),
    ),
    getSpatialDataset: vi.fn((url: string) => {
      opened.push(url)
      const dataset = datasetFor(url)
      if (dataset.noGeneValues === true) return Promise.resolve({})

      return Promise.resolve({
        geneValuesRowIds: () =>
          Promise.resolve(
            Array.from({ length: dataset.rows ?? 4 }, (_, row) => `c${row}`),
          ),
        estimateGeneValuesRead: (): Promise<GeneValuesReadEstimate> =>
          Promise.resolve({ kind: 'read', bytes: dataset.bytes ?? 0 }),
        geneValues: (
          genes: readonly string[],
          options: { readonly matrix?: string } = {},
        ): Promise<readonly GeneValuesRead[]> => {
          reads.push({
            url,
            genes,
            ...(options.matrix === undefined ? {} : { matrix: options.matrix }),
          })
          const failure = failures.get(url)
          if (failure !== undefined) return Promise.reject(new Error(failure))

          return Promise.resolve(
            genes.map((gene) => {
              const entries = dataset.genes?.[gene]
              return entries === undefined
                ? { gene, error: `${gene} is not in /X.` }
                : {
                    gene,
                    rows: new Uint32Array(entries.map(([row]) => row)),
                    values: new Float32Array(entries.map(([, value]) => value)),
                  }
            }),
          )
        },
        ...(dataset.matrices === undefined
          ? {}
          : { expressionMatrices: () => Promise.resolve(dataset.matrices) }),
      })
    }),
    loadDatasetOverview: vi.fn(),
    loadGeneExpression: vi.fn(),
    loadAnnotations: vi.fn(),
    retainDataset: vi.fn(() => {
      retained += 1
      return () => {
        retained -= 1
      }
    }),
  } as unknown as CollectionPreviewLoaders

  return {
    loaders,
    reads,
    opened,
    retained: () => retained,
    clearFailures: () => {
      failures = new Map()
    },
  }
}

function request(
  urls: readonly string[],
  genes: readonly string[],
  extra: Partial<CollectionPlotsRequest> = {},
): CollectionPlotsRequest {
  return { urls, genes, matrix: '/X', openUrl: null, ...extra }
}

// Until no dataset is waiting or reading.
async function settled(reader: CollectionPlotsReader) {
  await vi.waitFor(() => {
    const states = [...reader.getSnapshot().datasets.values()]
    expect(
      states.some((state) => state.status === 'waiting' || state.status === 'reading'),
    ).toBe(false)
  })
  return reader.getSnapshot()
}

function groupsOf(stats: { readonly groups: readonly PlotGroupStats[] } | undefined) {
  return (stats?.groups ?? []).map((group) => ({
    cells: group.cells,
    expressing: group.expressing,
    mean: plotGroupMean(group, 'stored'),
  }))
}

describe('CollectionPlotsReader (Group by › Datasets)', () => {
  it('reads each dataset once, one group per dataset in the request’s order', async () => {
    const fake = fakeLoaders({
      a: {
        rows: 4,
        genes: {
          Actb: [
            [0, 2],
            [1, 4],
          ],
          Gad1: [[3, 1]],
        },
      },
      b: { rows: 2, genes: { Actb: [[1, 3]], Gad1: [] } },
    })
    const reader = new CollectionPlotsReader(fake.loaders)

    reader.setRequest(request(['b', 'a'], ['Actb', 'Gad1']))
    const snapshot = await settled(reader)

    expect(snapshot.plotted).toEqual(['b', 'a'])
    expect(groupsOf(snapshot.stats.get('Actb'))).toEqual([
      { cells: 2, expressing: 1, mean: 1.5 },
      { cells: 4, expressing: 2, mean: 1.5 },
    ])
    expect(groupsOf(snapshot.stats.get('Gad1'))).toEqual([
      { cells: 2, expressing: 0, mean: 0 },
      { cells: 4, expressing: 1, mean: 0.25 },
    ])
    expect(fake.reads).toEqual([
      { url: 'b', genes: ['Actb', 'Gad1'] },
      { url: 'a', genes: ['Actb', 'Gad1'] },
    ])
    expect(fake.retained()).toBe(0)
  })

  it('reads only the genes a dataset lacks, and nothing when going back', async () => {
    const fake = fakeLoaders({
      a: { genes: { Actb: [[0, 1]], Gad1: [[1, 2]] } },
      b: { genes: { Actb: [[2, 1]], Gad1: [[3, 2]] } },
    })
    const reader = new CollectionPlotsReader(fake.loaders)

    reader.setRequest(request(['a', 'b'], ['Actb']))
    await settled(reader)
    reader.setRequest(request(['a', 'b'], ['Actb', 'Gad1']))
    await settled(reader)
    reader.stop()
    reader.setRequest(request(['a', 'b'], ['Gad1', 'Actb']))
    const snapshot = await settled(reader)

    expect(fake.reads).toEqual([
      { url: 'a', genes: ['Actb'] },
      { url: 'b', genes: ['Actb'] },
      { url: 'a', genes: ['Gad1'] },
      { url: 'b', genes: ['Gad1'] },
    ])
    expect([...snapshot.stats.keys()]).toEqual(['Gad1', 'Actb'])
  })

  it('waits for Read over the prompt size, and does not ask again for as much', async () => {
    const fake = fakeLoaders({
      small: { genes: { Actb: [[0, 1]], Gad1: [] } },
      large: { bytes: 40 * MIB, genes: { Actb: [[0, 1]], Gad1: [] } },
      huge: { bytes: 300 * MIB, genes: { Actb: [[0, 1]] } },
    })
    const reader = new CollectionPlotsReader(fake.loaders)

    reader.setRequest(request(['small', 'large', 'huge'], ['Actb']))
    let snapshot = await settled(reader)

    expect(snapshot.datasets.get('large')).toEqual({
      status: 'confirm',
      bytes: 40 * MIB,
      detail: null,
    })
    expect(snapshot.datasets.get('huge')).toMatchObject({ status: 'too-large' })
    expect(snapshot.plotted).toEqual(['small'])

    reader.confirm()
    snapshot = await settled(reader)
    expect(snapshot.plotted).toEqual(['small', 'large'])
    expect(snapshot.datasets.get('huge')).toMatchObject({ status: 'too-large' })

    reader.setRequest(request(['small', 'large', 'huge'], ['Actb', 'Gad1']))
    snapshot = await settled(reader)
    expect(snapshot.datasets.get('large')).toEqual({ status: 'ready' })
    expect(fake.reads.filter(({ url }) => url === 'large')).toHaveLength(2)
  })

  it('says why a dataset is not plotted, without opening an image', async () => {
    const fake = fakeLoaders({
      image: { platform: 'image' },
      bins: { platform: 'visium-hd' },
      table: { noGeneValues: true },
      xenium: { genes: { Actb: [[0, 1]] } },
      layered: { matrices: ['/X', '/raw/X'], genes: { Actb: [[0, 5]] } },
    })
    const reader = new CollectionPlotsReader(fake.loaders)

    reader.setRequest(
      request(['image', 'bins', 'table', 'xenium', 'layered'], ['Actb'], {
        matrix: '/raw/X',
      }),
    )
    const snapshot = await settled(reader)

    expect(Object.fromEntries(snapshot.datasets)).toEqual({
      image: { status: 'unavailable', reason: 'No cells to plot.' },
      bins: { status: 'unavailable', reason: 'No cells to plot.' },
      table: { status: 'unavailable', reason: 'No expression matrix to read by gene.' },
      xenium: { status: 'unavailable', reason: 'No /raw/X in this dataset.' },
      layered: { status: 'ready' },
    })
    expect(fake.opened).not.toContain('image')
    expect(fake.opened).not.toContain('bins')
    expect(fake.reads).toEqual([{ url: 'layered', genes: ['Actb'], matrix: '/raw/X' }])
  })

  it('keeps a gene a dataset lacks as its error, and plots the dataset', async () => {
    const fake = fakeLoaders({
      a: { genes: { Actb: [[0, 1]] } },
      b: { genes: { Actb: [[0, 1]], Sst: [[1, 1]] } },
    })
    const reader = new CollectionPlotsReader(fake.loaders)

    reader.setRequest(request(['a', 'b'], ['Actb', 'Sst']))
    const snapshot = await settled(reader)

    expect(snapshot.plotted).toEqual(['a', 'b'])
    expect(snapshot.geneErrors.get('a')).toEqual(new Map([['Sst', 'Sst is not in /X.']]))
    expect(groupsOf(snapshot.stats.get('Sst'))).toEqual([
      { cells: 0, expressing: 0, mean: null },
      { cells: 4, expressing: 1, mean: 0.25 },
    ])
  })

  it('reads a failed dataset again on Try again', async () => {
    const fake = fakeLoaders({
      a: { genes: { Actb: [[0, 1]] } },
      b: { genes: { Actb: [[0, 1]] }, fail: 'Network down' },
    })
    const reader = new CollectionPlotsReader(fake.loaders)

    reader.setRequest(request(['a', 'b'], ['Actb']))
    let snapshot = await settled(reader)
    expect(snapshot.datasets.get('b')).toEqual({
      status: 'error',
      message: 'Network down',
    })
    expect(snapshot.plotted).toEqual(['a'])

    fake.clearFailures()
    reader.retry()
    snapshot = await settled(reader)
    expect(snapshot.plotted).toEqual(['a', 'b'])
    expect(fake.reads.filter(({ url }) => url === 'a')).toHaveLength(1)
  })

  it('cancels the reads in flight, and reads them on Try again', async () => {
    let release: () => void = () => {}
    const fake = fakeLoaders({ a: { genes: { Actb: [[0, 1]] } } })
    const getSpatialDataset = fake.loaders.getSpatialDataset
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const loaders: CollectionPreviewLoaders = {
      ...fake.loaders,
      getSpatialDataset: async (url, options) => {
        await blocked
        return getSpatialDataset(url, options)
      },
    }
    const reader = new CollectionPlotsReader(loaders)

    reader.setRequest(request(['a'], ['Actb']))
    await vi.waitFor(() => {
      expect(reader.getSnapshot().datasets.get('a')).toEqual({ status: 'reading' })
    })
    reader.cancel()
    release()

    expect(reader.getSnapshot().datasets.get('a')).toEqual({ status: 'cancelled' })
    await vi.waitFor(() => {
      expect(fake.retained()).toBe(0)
    })
    expect(fake.reads).toEqual([])

    reader.retry()
    const snapshot = await settled(reader)
    expect(snapshot.plotted).toEqual(['a'])
  })

  it('logs each run of reads that read genes', async () => {
    const fake = fakeLoaders({
      a: { genes: { Actb: [[0, 1]] } },
      b: { genes: { Actb: [[0, 1]] } },
    })
    const reader = new CollectionPlotsReader(fake.loaders)
    const log = vi.fn()
    reader.setLog(log)

    reader.setRequest(request(['a', 'b'], ['Actb']))
    await settled(reader)

    await vi.waitFor(() => {
      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(/^Plots: read Actb in 2 datasets in \d+ ms$/),
      )
    })
  })
})
