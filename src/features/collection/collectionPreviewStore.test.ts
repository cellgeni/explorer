import { afterEach, describe, expect, it, vi } from 'vitest'
import { micrometers } from '../../data/coords'
import { setDatasetManifest } from '../../data/datasetFiles'
import { parseDatasetManifest } from '../../datasets/datasetManifest'
import {
  PreviewUnavailableError,
  type CollectionPreviewLoaders,
} from './collectionPreviewData'
import type {
  MainPreviewChannel,
  OpenedPreviewImage,
  PreviewImageChannel,
  PreviewImageInfo,
} from './collectionPreviewImage'
import { CollectionPreviewStore, type PreviewImageReader } from './collectionPreviewStore'

const URLS = [
  'https://example.test/a.zarr',
  'https://example.test/b.zarr',
  'https://example.test/c.zarr',
]
const [A, B, C] = URLS as [string, string, string]

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

// An AnnData-like dataset per URL whose reads wait until the test lets them
// finish.
function fakeDatasets() {
  const overviews = new Map<string, Deferred<unknown>>()
  const expressions: {
    url: string
    genes: readonly string[]
    signal?: AbortSignal
    done: Deferred<unknown>
  }[] = []
  const overviewCalls: string[] = []
  const annotationCalls: { url: string; groupId?: string }[] = []
  const trackCalls: { url: string; trackId: string }[] = []
  const loaders: CollectionPreviewLoaders = {
    detectSpatialDataset: vi.fn(async (baseUrl: string) => ({
      platform: 'h5ad' as const,
      baseUrl,
      h5adUrl: baseUrl,
      source: 'zarr' as const,
      checked: [],
    })),
    getSpatialDataset: vi.fn(async (url: string) => ({
      overview: () => {
        overviewCalls.push(url)
        const done = deferred<unknown>()
        overviews.set(url, done)
        return done.promise
      },
      geneExpression: (
        _bbox: unknown,
        genes: readonly string[],
        options: { readonly signal?: AbortSignal },
      ) => {
        const done = deferred<unknown>()
        expressions.push({
          url,
          genes,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          done,
        })
        return done.promise
      },
      annotations: async (options: { readonly groupId?: string }) => {
        annotationCalls.push({
          url,
          ...(options.groupId === undefined ? {} : { groupId: options.groupId }),
        })
        return [{ id: 'analysis:type:a', label: 'type: A', cellIds: ['c0'] }]
      },
      metadataTracks: async () => [{ id: 'h5ad:qv' }],
      metadataTrackValues: async (trackId: string) => {
        trackCalls.push({ url, trackId })
        return [{ cellId: 'c1', value: 30 }]
      },
    })) as unknown as CollectionPreviewLoaders['getSpatialDataset'],
    loadDatasetOverview: vi.fn(),
    loadGeneExpression: vi.fn(),
    loadAnnotations: vi.fn(),
  }

  return {
    loaders,
    overviewCalls,
    annotationCalls,
    trackCalls,
    expressions,
    finishOverview(url: string) {
      overviews.get(url)?.resolve([
        {
          cellId: 'c0',
          position: { x: micrometers(0), y: micrometers(0) },
          transcriptCount: 0,
        },
        {
          cellId: 'c1',
          position: { x: micrometers(4), y: micrometers(2) },
          transcriptCount: 0,
        },
      ])
    },
    // One cell per count.
    finishExpression(url: string, count: number | readonly number[]) {
      const counts = typeof count === 'number' ? [count] : count
      const call = expressions.find((entry) => entry.url === url)
      call?.done.resolve({
        genes: call.genes,
        maxCount: Math.max(...counts),
        elements: counts.map((cellCount, index) => ({
          id: `c${index}`,
          position: { x: micrometers(index), y: micrometers(0) },
          count: cellCount,
        })),
      })
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// An image of DAPI (on), CD45 (off, auto-contrasted) and KI67 (on), whose
// channels each read 2 bytes; a channel in `failing` fails.
function fakeImageReader() {
  const channelReads: string[] = []
  const failing = new Set<string>()
  const channel = (
    id: string,
    extra: Partial<PreviewImageChannel> = {},
  ): PreviewImageChannel => ({
    id,
    name: id.toUpperCase(),
    enabled: true,
    color: [255, 255, 255],
    window: { lo: 0, hi: 1000 },
    autoContrast: false,
    trueColor: false,
    alphaFromIntensity: true,
    ...extra,
  })
  const info: PreviewImageInfo = {
    width: 2,
    height: 1,
    channels: [
      channel('dapi'),
      channel('cd45', { enabled: false, autoContrast: true }),
      channel('ki67'),
    ],
  }
  const readImage = vi.fn<PreviewImageReader>(
    async (url): Promise<OpenedPreviewImage> => ({
      info,
      readChannel: async (id) => {
        channelReads.push(`${url} ${id}`)
        if (failing.has(id)) throw new Error('HTTP 500')
        return {
          raster: { kind: 'samples', values: new Uint8Array(2) },
          ...(id === 'cd45' ? { window: { lo: 1, hi: 2 } } : {}),
        }
      },
    }),
  )

  return { readImage, channelReads, failing }
}

function mainChannel(
  name: string,
  extra: Partial<MainPreviewChannel> = {},
): MainPreviewChannel {
  return {
    name,
    enabled: true,
    color: [255, 255, 255],
    window: { lo: 0, hi: 1000 },
    ...extra,
  }
}

// Each drawn channel's ID, colour and window.
function styles(url: string): readonly (readonly unknown[])[] {
  const image = store?.entry(url).image
  return image?.status === 'ready'
    ? image.styles.map(({ id, color, window }) => [id, color, window])
    : []
}

// Every URL is an image, without cells.
function imageLoaders(): CollectionPreviewLoaders {
  return {
    ...fakeDatasets().loaders,
    detectSpatialDataset: vi.fn(async (baseUrl: string) => ({
      platform: 'image' as const,
      baseUrl,
      imageUrl: baseUrl,
      checked: [],
    })),
  }
}

const MiB = 1024 * 1024

let store: CollectionPreviewStore | null = null

afterEach(() => {
  store?.stop()
  store = null
})

describe('CollectionPreviewStore', () => {
  it('reads previews in view, a few at a time, and not while paused', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore(URLS, fake.loaders, { concurrency: 2 })
    store.setPaused(true)
    store.start()
    for (const url of URLS) store.setVisible(url, true)
    await flush()
    expect(fake.overviewCalls).toEqual([])

    store.setPaused(false)
    await flush()
    expect(fake.overviewCalls).toEqual([A, B])
    expect(store.entry(A).loading).toBe(true)

    fake.finishOverview(A)
    await flush()
    expect(store.entry(A)).toMatchObject({ loading: false, scores: null })
    expect(store.entry(A).cells?.bounds).toEqual({ minX: 0, maxX: 4, minY: 0, maxY: 2 })
    expect(fake.overviewCalls).toEqual([A, B, C])
  })

  it('keeps a dataset retained while its preview reads it', async () => {
    const fake = fakeDatasets()
    const retained = new Map<string, number>()
    const retainDataset = vi.fn((url: string) => {
      retained.set(url, (retained.get(url) ?? 0) + 1)
      return () => retained.set(url, (retained.get(url) ?? 0) - 1)
    })
    store = new CollectionPreviewStore(URLS, { ...fake.loaders, retainDataset })
    store.start()
    store.setVisible(A, true)
    await flush()

    expect(fake.overviewCalls).toEqual([A])
    expect(retained.get(A)).toBe(1)

    fake.finishOverview(A)
    await flush()

    expect(store.entry(A).cells).not.toBeNull()
    expect(retained.get(A)).toBe(0)
  })

  it('reads the sections shown side by side first, in view or not', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore(URLS, fake.loaders, { concurrency: 1 })
    // A URL outside the collection is ignored.
    store.setLinked([C, 'https://example.test/other.zarr'])
    store.setVisible(A, true)
    store.start()
    await flush()
    expect(fake.overviewCalls).toEqual([C])

    fake.finishOverview(C)
    await flush()
    expect(fake.overviewCalls).toEqual([C, A])
    expect(store.entry(C).cells?.positions.length).toBe(4)

    // No longer side by side and not in view: not read again for new genes.
    fake.finishOverview(A)
    await flush()
    store.setLinked([])
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(fake.expressions.map((call) => call.url)).toEqual([A])
  })

  it('reads the previews out of view after those in view, when asked', async () => {
    const fake = fakeDatasets()
    const D = 'https://example.test/d.zarr'
    const E = 'https://example.test/e.zarr'
    store = new CollectionPreviewStore([A, B, C, D, E], fake.loaders, {
      concurrency: 4,
      backgroundConcurrency: 2,
    })
    store.setVisible(D, true)
    store.start()
    await flush()
    expect(fake.overviewCalls).toEqual([D])

    // The rest in order, two at a time.
    store.setReadAll(true)
    await flush()
    expect(fake.overviewCalls).toEqual([D, A, B])

    // One that comes into view takes a slot they leave.
    store.setVisible(E, true)
    await flush()
    expect(fake.overviewCalls).toEqual([D, A, B, E])

    fake.finishOverview(A)
    await flush()
    expect(fake.overviewCalls).toEqual([D, A, B, E, C])

    for (const url of [B, C, D, E]) fake.finishOverview(url)
    await flush()
    expect(store.entry(C).cells).not.toBeNull()

    // No longer asked: new genes are read for those in view only.
    store.setReadAll(false)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(fake.expressions.map((call) => call.url)).toEqual([D, E])
  })

  it('reads the genes for each preview', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore(URLS.slice(0, 2), fake.loaders)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    store.start()
    store.setVisible(A, true)
    store.setVisible(B, true)
    await flush()
    fake.finishOverview(A)
    fake.finishOverview(B)
    await flush()

    expect(fake.expressions.map((call) => [call.url, call.genes])).toEqual([
      [A, ['Aqp4']],
      [B, ['Aqp4']],
    ])
    fake.finishExpression(A, 3)
    fake.finishExpression(B, [...Array.from({ length: 199 }, () => 2), 50])
    await flush()

    expect(store.entry(A).scores?.maxScore).toBe(3)
    expect(store.entry(B).scores?.maxScore).toBe(50)
  })

  it('opens previews coloured by genes without their obs columns, and the open one with them', async () => {
    const fake = fakeDatasets()
    const skipsObsColumns = (url: string) =>
      vi
        .mocked(fake.loaders.getSpatialDataset)
        .mock.calls.filter(([called]) => called === url)
        .map(([, options]) => options?.skipObsColumns === true)
    store = new CollectionPreviewStore(URLS, fake.loaders)
    store.setOpenDataset(A)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    store.start()
    store.setVisible(A, true)
    store.setVisible(B, true)
    await flush()

    // The open dataset is read from the table the main view reads.
    expect(skipsObsColumns(A)).toEqual([false, false])
    expect(skipsObsColumns(B)).toEqual([true, true])

    // An annotation set is read from the obs columns, so its cells are too.
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:type' })
    store.setVisible(C, true)
    await flush()
    expect(skipsObsColumns(C)).toEqual([false, false])
  })

  it('follows the matrix the main view reads, and notes a dataset without it', async () => {
    const fake = fakeDatasets()
    const reads: { url: string; matrix: string | undefined }[] = []
    const loaders: CollectionPreviewLoaders = {
      ...fake.loaders,
      // A has /raw/X; B has /X alone.
      getSpatialDataset: vi.fn(async (url: string) => {
        const dataset = (await fake.loaders.getSpatialDataset(url)) as unknown as {
          geneExpression: (...args: unknown[]) => unknown
        }

        return {
          ...dataset,
          expressionMatrices: async () => (url === A ? ['/X', '/raw/X'] : ['/X']),
          geneExpression: (
            bbox: unknown,
            genes: readonly string[],
            options: { readonly matrix?: string },
          ) => {
            reads.push({ url, matrix: options.matrix })
            return dataset.geneExpression(bbox, genes, options)
          },
        }
      }) as unknown as CollectionPreviewLoaders['getSpatialDataset'],
    }
    store = new CollectionPreviewStore([A, B], loaders)
    store.setRequest({
      genes: ['Sst'],
      matrix: '/raw/X',
      scoreMode: 'sum',
      annotationGroupId: null,
    })
    store.start()
    store.setVisible(A, true)
    store.setVisible(B, true)
    await flush()
    fake.finishOverview(A)
    fake.finishOverview(B)
    await flush()

    // B is not read for its /X in place of the matrix asked for.
    expect(reads).toEqual([{ url: A, matrix: '/raw/X' }])
    fake.finishExpression(A, 3)
    await flush()

    expect(store.entry(A)).toMatchObject({ note: null, error: null })
    expect(store.entry(A).scores?.maxScore).toBe(3)
    expect(store.entry(B)).toMatchObject({
      scores: null,
      note: 'No /raw/X in this dataset',
      error: null,
      loading: false,
    })
    expect(store.entry(B).cells).not.toBe(null)

    // Back to /X: both are read for it, as another matrix is another read.
    fake.expressions.splice(0)
    store.setRequest({
      genes: ['Sst'],
      matrix: '/X',
      scoreMode: 'sum',
      annotationGroupId: null,
    })
    await flush()

    expect(reads.slice(1).sort((a, b) => a.url.localeCompare(b.url))).toEqual([
      { url: A, matrix: undefined },
      { url: B, matrix: undefined },
    ])
    expect(store.entry(B).note).toBe(null)
  })

  it('reads new genes without reading the cells again', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    store.start()
    store.setVisible(A, true)
    await flush()
    fake.finishOverview(A)
    await flush()

    const first = fake.expressions[0]
    store.setRequest({ genes: ['Gfap'], scoreMode: 'sum', annotationGroupId: null })
    expect(first?.signal?.aborted).toBe(true)
    // The old read ends before the next starts.
    fake.finishExpression(A, 5)
    await flush()

    expect(fake.expressions.map((call) => call.genes)).toEqual([['Aqp4'], ['Gfap']])
    expect(store.entry(A).scores).toBe(null)
    expect(fake.overviewCalls).toEqual([A])

    fake.expressions.splice(0, 1)
    fake.finishExpression(A, 2)
    await flush()
    expect(store.entry(A).scores?.maxScore).toBe(2)
  })

  it('reads the classes of an annotation set in place of the genes', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.setRequest({
      genes: ['Aqp4'],
      scoreMode: 'sum',
      annotationGroupId: 'analysis:type',
    })
    store.start()
    store.setVisible(A, true)
    await flush()
    fake.finishOverview(A)
    await flush()
    await flush()

    expect(fake.expressions).toEqual([])
    expect(fake.annotationCalls).toEqual([{ url: A, groupId: 'analysis:type' }])
    expect(store.entry(A).classes?.classes).toEqual([
      { id: 'analysis:type:a', label: 'type: A', cellCount: 1 },
    ])
    expect([...(store.entry(A).classes?.classOf ?? [])]).toEqual([0, -1])

    // Back to genes: the classes go, and the scores are read.
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(store.entry(A).classes).toBe(null)
    expect(fake.expressions.map((call) => call.genes)).toEqual([['Aqp4']])
  })

  it('reads the values of a metadata track in place of the genes', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.setRequest({
      genes: ['Aqp4'],
      scoreMode: 'sum',
      annotationGroupId: null,
      metadataTrackId: 'h5ad:qv',
    })
    store.start()
    store.setVisible(A, true)
    await flush()
    fake.finishOverview(A)
    await flush()
    await flush()

    expect(fake.expressions).toEqual([])
    expect(fake.trackCalls).toEqual([{ url: A, trackId: 'h5ad:qv' }])
    expect([...(store.entry(A).values?.values ?? [])]).toEqual([Number.NaN, 30])
    expect(store.entry(A).scores).toBe(null)

    // Back to genes: the values go, and the scores are read.
    store.setRequest({
      genes: ['Aqp4'],
      scoreMode: 'sum',
      annotationGroupId: null,
      metadataTrackId: null,
    })
    await flush()
    expect(store.entry(A).values).toBe(null)
    expect(fake.expressions.map((call) => call.genes)).toEqual([['Aqp4']])
  })

  it("takes the open dataset's values from the main view, not a read", async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A, B], fake.loaders)
    store.setRequest({
      genes: [],
      scoreMode: 'sum',
      annotationGroupId: null,
      metadataTrackId: 'h5ad:qv',
    })
    // The main view is still reading them.
    store.setOpenTrack({ url: A, trackId: 'h5ad:qv', values: null })
    store.start()
    store.setVisible(A, true)
    store.setVisible(B, true)
    await flush()
    fake.finishOverview(A)
    fake.finishOverview(B)
    await flush()
    await flush()

    // B, another dataset, is read; A waits for the main view.
    expect(fake.trackCalls).toEqual([{ url: B, trackId: 'h5ad:qv' }])
    expect(store.entry(A)).toMatchObject({ values: null, loading: true })

    const values = [
      { cellId: 'c0', value: 1 },
      { cellId: 'c1', value: 5 },
    ]
    store.setOpenTrack({ url: A, trackId: 'h5ad:qv', values })
    const entry = store.entry(A)
    expect(entry.loading).toBe(false)
    expect([...(entry.values?.values ?? [])]).toEqual([1, 5])
    // The same object while the values stay the same.
    store.setVisible(C, true)
    store.setOpenTrack({ url: A, trackId: 'h5ad:qv', values })
    expect(store.entry(A).values).toBe(entry.values)

    // Given no more, A reads the track itself.
    store.setOpenTrack(null)
    await flush()
    expect(fake.trackCalls).toEqual([
      { url: B, trackId: 'h5ad:qv' },
      { url: A, trackId: 'h5ad:qv' },
    ])
  })

  // Sections of a block each held one depth, so the open one's range (0 to
  // 0) coloured every section alike.
  it('runs the colours over the values of every preview read', async () => {
    const fake = fakeDatasets()
    const valuesByUrl: Record<string, readonly unknown[]> = {
      [B]: [{ cellId: 'c0', value: 60 }],
      [C]: [{ cellId: 'c1', value: 120 }],
    }
    const getSpatialDataset = vi.fn(async (url: string) => ({
      ...(await fake.loaders.getSpatialDataset(url)),
      metadataTrackValues: async () => valuesByUrl[url],
    })) as unknown as CollectionPreviewLoaders['getSpatialDataset']
    store = new CollectionPreviewStore(URLS, { ...fake.loaders, getSpatialDataset })
    store.setRequest({
      genes: [],
      scoreMode: 'sum',
      annotationGroupId: null,
      metadataTrackId: 'h5ad:qv',
    })
    store.setOpenTrack({
      url: A,
      trackId: 'h5ad:qv',
      values: [{ cellId: 'c0', value: 0 }],
    })
    const track = { id: 'h5ad:qv', label: 'z_um', min: 0, max: 0 }
    store.start()
    for (const url of URLS) store.setVisible(url, true)
    await flush()
    for (const url of URLS) fake.finishOverview(url)
    await flush()
    await flush()

    expect(store.valueRange(track)).toEqual({ ...track, min: 0, max: 120 })
    // The same object until a preview changes.
    expect(store.valueRange(track)).toBe(store.valueRange(track))
  })

  // A class the open dataset lacks took the next palette colour in each
  // section's own order, without the colour its dataset stores (EXP-223).
  it('gives each class one colour in every preview, its stored one first', async () => {
    const fake = fakeDatasets()
    const classesByUrl: Record<string, readonly unknown[]> = {
      [A]: [
        { id: 'type:T', label: 'T', cellIds: ['c0'] },
        { id: 'type:B', label: 'B', cellIds: ['c1'] },
      ],
      [B]: [
        { id: 'type:Tumour', label: 'Tumour', color: '#d62728', cellIds: ['c0'] },
        { id: 'type:Immune', label: 'Immune', cellIds: ['c1'] },
      ],
      [C]: [
        { id: 'type:Stroma', label: 'Stroma', cellIds: ['c0'] },
        { id: 'type:Immune', label: 'Immune', cellIds: ['c1'] },
      ],
    }
    const getSpatialDataset = vi.fn(async (url: string) => ({
      ...(await fake.loaders.getSpatialDataset(url)),
      annotations: async () => classesByUrl[url],
    })) as unknown as CollectionPreviewLoaders['getSpatialDataset']
    store = new CollectionPreviewStore(URLS, { ...fake.loaders, getSpatialDataset })
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'type' })
    store.start()
    for (const url of URLS) store.setVisible(url, true)
    await flush()
    for (const url of URLS) fake.finishOverview(url)
    await flush()
    await flush()

    expect(store.entry(B).classes?.classes[0]).toEqual({
      id: 'type:Tumour',
      label: 'Tumour',
      color: '#d62728',
      cellCount: 1,
    })
    // The open dataset (A) coloured its own classes.
    const main = { 'type:T': '#111111', 'type:B': '#222222' }
    const colors = store.classColors(main)
    expect(colors).toMatchObject({ ...main, 'type:Tumour': '#d62728' })
    const immune = colors['type:Immune']
    const stroma = colors['type:Stroma']
    expect(immune).toBeDefined()
    expect(stroma).toBeDefined()
    expect(new Set(Object.values(colors)).size).toBe(5)
    expect(store.classColors(main)).toBe(colors)
  })

  // A dataset switch commits before the next dataset's set loads, and asks
  // for neither genes nor a set meanwhile (EXP-224).
  it('keeps the classes of a set through a request for neither', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:type' })
    store.start()
    store.setVisible(A, true)
    await flush()
    fake.finishOverview(A)
    await flush()
    await flush()
    const classes = store.entry(A).classes
    expect(classes).not.toBe(null)

    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(store.entry(A).classes).toBe(null)

    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:type' })
    await flush()
    expect(store.entry(A).classes).toBe(classes)
    expect(fake.annotationCalls).toHaveLength(1)

    // Another set is read afresh.
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:other' })
    await flush()
    await flush()
    expect(fake.annotationCalls.map((call) => call.groupId)).toEqual([
      'analysis:type',
      'analysis:other',
    ])
  })

  // Plan 30-D10: niche in the main view, cell state in a panel.
  it("reads a panel's own set for its dataset alone, before the request", async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore(URLS, fake.loaders)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    store.setLinked([A, B])
    store.setPanelSets([
      { url: B, groupId: 'analysis:state' },
      // A URL outside the collection is ignored.
      { url: 'https://example.test/other.zarr', groupId: 'analysis:state' },
    ])
    store.start()
    await flush()
    fake.finishOverview(A)
    fake.finishOverview(B)
    await flush()
    await flush()

    expect(fake.annotationCalls).toEqual([{ url: B, groupId: 'analysis:state' }])
    const own = store.panelClasses(B, 'analysis:state')
    expect(own?.classes).toEqual([
      { id: 'analysis:type:a', label: 'type: A', cellCount: 1 },
    ])
    expect(store.panelClasses(A, 'analysis:state')).toBe(null)
    // The request's genes are read for both, and B's entry has no classes.
    expect(fake.expressions.map((call) => call.url).sort()).toEqual([A, B])
    expect(store.entry(B).classes).toBe(null)
    fake.finishExpression(A, 1)
    fake.finishExpression(B, 1)
    await flush()

    // A new request leaves the panel's set; the request's own set is read
    // for both.
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:niche' })
    await flush()
    await flush()
    expect(store.panelClasses(B, 'analysis:state')).toBe(own)
    expect(fake.annotationCalls.slice(1).map((call) => call.groupId)).toEqual([
      'analysis:niche',
      'analysis:niche',
    ])

    // Asked for in the main view too, the panel's read is not repeated.
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:state' })
    await flush()
    await flush()
    expect(store.entry(B).classes).toBe(own)
    expect(fake.annotationCalls.slice(3)).toEqual([{ url: A, groupId: 'analysis:state' }])
  })

  it("drops a panel's set no longer asked for, and colours it on its own", async () => {
    const fake = fakeDatasets()
    const getSpatialDataset = vi.fn(async (url: string) => ({
      ...(await fake.loaders.getSpatialDataset(url)),
      annotations: async () => [
        { id: 'state:T', label: 'T', color: '#d62728', cellIds: ['c0'] },
        { id: 'state:B', label: 'B', cellIds: ['c1'] },
      ],
    })) as unknown as CollectionPreviewLoaders['getSpatialDataset']
    store = new CollectionPreviewStore(URLS, { ...fake.loaders, getSpatialDataset })
    store.setLinked([A])
    store.setPanelSets([{ url: A, groupId: 'state' }])
    store.start()
    await flush()
    fake.finishOverview(A)
    await flush()
    await flush()

    const none = {}
    const colors = store.setClassColors('state', none)
    expect(colors['state:T']).toBe('#d62728')
    expect(colors['state:B']).toBeDefined()
    expect(store.setClassColors('state', none)).toBe(colors)
    // The request's set (none) has no colours of its own.
    expect(store.classColors(none)).toEqual({})

    store.setPanelSets([])
    expect(store.panelClasses(A, 'state')).toBe(null)
  })

  it("says why a panel's set could not be read, and reads it when asked again", async () => {
    const fake = fakeDatasets()
    let fail = true
    const getSpatialDataset = vi.fn(async (url: string) => ({
      ...(await fake.loaders.getSpatialDataset(url)),
      annotations: async () => {
        if (fail) throw new Error('HTTP 503')
        return [{ id: 'state:T', label: 'T', cellIds: ['c0'] }]
      },
    })) as unknown as CollectionPreviewLoaders['getSpatialDataset']
    store = new CollectionPreviewStore([A], { ...fake.loaders, getSpatialDataset })
    store.setLinked([A])
    store.setPanelSets([{ url: A, groupId: 'state' }])
    store.start()
    await flush()
    fake.finishOverview(A)
    await flush()
    await flush()

    expect(store.panelClassesError(A, 'state')).toBe('HTTP 503')
    // The preview itself is fine.
    expect(store.entry(A)).toMatchObject({ error: null, loading: false })
    expect(store.entry(A).cells).not.toBe(null)

    fail = false
    store.setPanelSets([])
    store.setPanelSets([{ url: A, groupId: 'state' }])
    await flush()
    await flush()
    expect(store.panelClassesError(A, 'state')).toBe(null)
    expect(store.panelClasses(A, 'state')?.classes).toHaveLength(1)
  })

  it('keeps the scores of the genes through a request for neither', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    store.start()
    store.setVisible(A, true)
    await flush()
    fake.finishOverview(A)
    await flush()
    fake.finishExpression(A, 3)
    await flush()
    const scores = store.entry(A).scores
    expect(scores).not.toBe(null)

    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(store.entry(A).scores).toBe(null)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(store.entry(A).scores).toBe(scores)
    expect(fake.expressions).toHaveLength(1)
  })

  it('keeps the cells when the genes change during their read', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.start()
    store.setVisible(A, true)
    await flush()

    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    fake.finishOverview(A)
    await flush()

    expect(store.entry(A).cells).not.toBe(null)
    expect(fake.overviewCalls).toEqual([A])
    expect(fake.expressions.map((call) => call.genes)).toEqual([['Aqp4']])
  })

  it('says why a dataset has no preview, without trying again', async () => {
    const loaders: CollectionPreviewLoaders = {
      ...fakeDatasets().loaders,
      detectSpatialDataset: vi.fn(async (baseUrl: string) => ({
        platform: 'image' as const,
        baseUrl,
        imageUrl: baseUrl,
        checked: [],
      })),
    }
    store = new CollectionPreviewStore([A], loaders)
    store.start()
    store.setVisible(A, true)
    await flush()

    expect(store.entry(A)).toMatchObject({
      unavailable: 'No cells to preview',
      // Without a picture reader, an image has no preview at all.
      image: null,
      loading: false,
    })

    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(loaders.detectSpatialDataset).toHaveBeenCalledTimes(1)
  })

  it('opens an image’s picture and reads the channels it shows, once', async () => {
    const loaders = imageLoaders()
    const images = fakeImageReader()
    const opened = deferred<void>()
    const readImage = vi.fn(async (url: string, signal: AbortSignal) => {
      await opened.promise
      return images.readImage(url, signal)
    })
    store = new CollectionPreviewStore([A], loaders, { readImage })
    store.start()
    store.setVisible(A, true)
    await flush()

    // The cells are known to be absent; the picture is read in their place.
    expect(store.entry(A)).toMatchObject({
      unavailable: 'No cells to preview',
      image: { status: 'pending' },
      loading: true,
    })

    opened.resolve()
    await flush()

    // The channels the image opens with; CD45 is off.
    const image = store.entry(A).image
    expect(image?.status === 'ready' && image.styles.map(({ id }) => id)).toEqual([
      'dapi',
      'ki67',
    ])
    expect(image?.status === 'ready' && [...image.picture.rasters.keys()]).toEqual([
      'dapi',
      'ki67',
    ])
    expect(images.channelReads).toEqual([`${A} dapi`, `${A} ki67`])
    expect(store.entry(A)).toMatchObject({ loading: false, error: null })

    store.setRequest({ genes: ['Gfap'], scoreMode: 'sum', annotationGroupId: null })
    store.setVisible(A, false)
    store.setVisible(A, true)
    await flush()
    expect(readImage).toHaveBeenCalledTimes(1)
    expect(images.channelReads).toHaveLength(2)
    expect(loaders.detectSpatialDataset).toHaveBeenCalledTimes(1)
  })

  it('shows the main view’s channels, reading those it lacks for pictures in view', async () => {
    const images = fakeImageReader()
    store = new CollectionPreviewStore([A, B], imageLoaders(), {
      readImage: images.readImage,
      concurrency: 1,
    })
    store.setReadAll(true)
    store.start()
    store.setVisible(A, true)
    await flush()
    await flush()
    expect(images.channelReads).toEqual([
      `${A} dapi`,
      `${A} ki67`,
      `${B} dapi`,
      `${B} ki67`,
    ])

    // CD45 on, KI67 off, DAPI in another colour.
    store.setImageChannels({
      main: [
        mainChannel('DAPI', { color: [0, 255, 255] }),
        mainChannel('CD45'),
        mainChannel('KI67', { enabled: false }),
      ],
      contrast: 'own',
    })
    await flush()

    // A, in view, reads CD45 with its own window; B waits to come into view.
    expect(images.channelReads.slice(4)).toEqual([`${A} cd45`])
    expect(styles(A)).toEqual([
      ['dapi', [0, 255, 255], { lo: 0, hi: 1000 }],
      ['cd45', [255, 255, 255], { lo: 1, hi: 2 }],
    ])
    expect(styles(B)).toEqual([
      ['dapi', [0, 255, 255], { lo: 0, hi: 1000 }],
      ['cd45', [255, 255, 255], null],
    ])

    store.setVisible(B, true)
    await flush()
    expect(images.channelReads.slice(4)).toEqual([`${A} cd45`, `${B} cd45`])
  })

  it('takes the main view’s windows with its contrast, or for the open dataset, reading nothing', async () => {
    const images = fakeImageReader()
    store = new CollectionPreviewStore([A, B], imageLoaders(), {
      readImage: images.readImage,
    })
    store.start()
    store.setVisible(A, true)
    store.setVisible(B, true)
    const main = [
      mainChannel('DAPI', { window: { lo: 5, hi: 50 } }),
      mainChannel('KI67', { window: { lo: 6, hi: 60 } }),
    ]
    store.setImageChannels({ main, contrast: 'own' })
    await flush()
    const reads = images.channelReads.length
    const before = store.entry(B).image

    store.setOpenDataset(A)
    // A is the main view's own; B keeps its windows.
    expect(styles(A).map(([id, , window]) => [id, window])).toEqual([
      ['dapi', { lo: 5, hi: 50 }],
      ['ki67', { lo: 6, hi: 60 }],
    ])
    expect(store.entry(B).image).toBe(before)

    store.setImageChannels({ main, contrast: 'main' })
    await flush()
    expect(styles(B).map(([id, , window]) => [id, window])).toEqual([
      ['dapi', { lo: 5, hi: 50 }],
      ['ki67', { lo: 6, hi: 60 }],
    ])
    expect(images.channelReads).toHaveLength(reads)

    // A channel the image does not have leaves its picture as it is.
    const after = store.entry(B).image
    store.setImageChannels({ main: [...main, mainChannel('CD99')], contrast: 'main' })
    expect(store.entry(B).image).toBe(after)
  })

  it('drops the channels of pictures out of view past its budget, and reads them in view', async () => {
    // Each picture's two channels hold 4 bytes; the budget holds one picture
    // and a half.
    const images = fakeImageReader()
    store = new CollectionPreviewStore([A, B, C], imageLoaders(), {
      readImage: images.readImage,
      pictureBudgetBytes: 6,
      concurrency: 1,
    })
    store.setReadAll(true)
    store.start()
    store.setVisible(A, true)
    await flush()
    await flush()
    await flush()

    // B, longest out of view, gave up its channels for C's; A is in view.
    const held = (url: string) => {
      const image = store?.entry(url).image
      return image?.status === 'ready' ? image.picture.rasters.size : -1
    }
    expect([held(A), held(B), held(C)]).toEqual([2, 0, 2])

    store.setVisible(B, true)
    await flush()
    expect(images.channelReads.slice(6)).toEqual([`${B} dapi`, `${B} ki67`])
    expect([held(A), held(B), held(C)]).toEqual([2, 2, 0])
  })

  it('stops reading a picture whose preview leaves the view', async () => {
    const signals: AbortSignal[] = []
    const readImage = vi.fn((_url: string, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<OpenedPreviewImage | null>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    })
    store = new CollectionPreviewStore([A], imageLoaders(), { readImage })
    store.start()
    store.setVisible(A, true)
    await flush()
    store.setVisible(A, false)
    await flush()

    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(store.entry(A)).toMatchObject({ image: { status: 'pending' }, loading: false })
  })

  it('says why an image has no picture, and reads a failed one again in view', async () => {
    const images = fakeImageReader()
    const readImage = vi.fn<PreviewImageReader>().mockImplementation(async (url) => {
      if (url === A) throw new PreviewUnavailableError({ reason: 'image-too-large' })
      throw new Error('HTTP 503')
    })
    store = new CollectionPreviewStore([A, B, C], imageLoaders(), { readImage })
    store.start()
    store.setVisible(A, true)
    store.setVisible(B, true)
    await flush()
    await flush()

    // The picture's reason; the cells' stays for the panels and the stack.
    expect(store.entry(A)).toMatchObject({
      unavailable: 'No cells to preview',
      image: {
        status: 'unavailable',
        reason: 'Image has no level small enough to preview, read when opened',
      },
      error: null,
    })
    expect(store.entry(B)).toMatchObject({
      image: { status: 'pending' },
      error: 'HTTP 503',
    })

    readImage.mockImplementation(async (url, signal) =>
      url === B ? null : images.readImage(url, signal),
    )
    store.setVisible(A, false)
    store.setVisible(B, false)
    store.setVisible(A, true)
    store.setVisible(B, true)
    await flush()
    await flush()

    // A refused picture is not tried again; a failed one is.
    expect(readImage.mock.calls.map(([url]) => url)).toEqual([A, B, B])
    expect(store.entry(B)).toMatchObject({
      image: { status: 'unavailable', reason: 'No image to preview' },
      error: null,
    })

    // A channel that fails is the entry's error, and is read again in view.
    images.failing.add('ki67')
    store.setVisible(C, true)
    await flush()
    await flush()
    expect(store.entry(C).error).toBe('HTTP 500')
    images.failing.clear()
    store.setVisible(C, false)
    store.setVisible(C, true)
    await flush()
    await flush()
    expect(store.entry(C).error).toBe(null)
    expect(images.channelReads.filter((read) => read.startsWith(C))).toEqual([
      `${C} dapi`,
      `${C} ki67`,
      `${C} ki67`,
    ])
  })

  it('reports a failed read, and tries again for other genes', async () => {
    const fake = fakeDatasets()
    const getSpatialDataset = vi
      .fn()
      .mockRejectedValueOnce(new Error('HTTP 500'))
      .mockImplementation(fake.loaders.getSpatialDataset)
    store = new CollectionPreviewStore([A], { ...fake.loaders, getSpatialDataset })
    store.start()
    store.setVisible(A, true)
    await flush()

    expect(store.entry(A).error).toBe('HTTP 500')

    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    expect(store.entry(A).error).toBe(null)
    expect(fake.overviewCalls).toEqual([A])
  })

  // A failure was kept until the genes, set or mode changed (EXP-242).
  it('reads a failed preview again when it comes back into view', async () => {
    const fake = fakeDatasets()
    let fail = true
    const getSpatialDataset = vi.fn(async (url: string) => {
      if (fail) throw new Error('HTTP 503')
      return fake.loaders.getSpatialDataset(url)
    }) as unknown as CollectionPreviewLoaders['getSpatialDataset']
    store = new CollectionPreviewStore([A], { ...fake.loaders, getSpatialDataset })
    store.start()
    store.setVisible(A, true)
    await flush()
    await flush()
    expect(store.entry(A).error).toContain('HTTP 503')

    fail = false
    store.setVisible(A, false)
    store.setVisible(A, true)
    expect(store.entry(A).error).toBe(null)
    await flush()
    fake.finishOverview(A)
    await flush()
    expect(store.entry(A).cells).not.toBe(null)
  })

  it('stops reading when stopped, and goes on after a start', async () => {
    const fake = fakeDatasets()
    store = new CollectionPreviewStore([A], fake.loaders)
    store.start()
    store.setVisible(A, true)
    await flush()

    store.stop()
    fake.finishOverview(A)
    await flush()
    expect(store.entry(A)).toMatchObject({ cells: null, loading: false, error: null })

    store.start()
    await flush()
    fake.finishOverview(A)
    await flush()
    expect(store.entry(A).cells).not.toBe(null)
  })

  describe('aborting reads', () => {
    // Detection that never answers, noting the signal it was given.
    function stalledDetection() {
      const signals = new Map<string, AbortSignal[]>()
      const loaders: CollectionPreviewLoaders = {
        ...fakeDatasets().loaders,
        detectSpatialDataset: vi.fn(
          (baseUrl: string, options?: { readonly signal?: AbortSignal }) => {
            const list = signals.get(baseUrl) ?? []
            if (options?.signal !== undefined) list.push(options.signal)
            signals.set(baseUrl, list)
            return new Promise(() => undefined)
          },
        ) as unknown as CollectionPreviewLoaders['detectSpatialDataset'],
      }

      return { loaders, signals }
    }

    it('aborts the detection of a preview when the store stops', async () => {
      const { loaders, signals } = stalledDetection()
      store = new CollectionPreviewStore(URLS, loaders)
      store.start()
      store.setVisible(A, true)
      await flush()

      expect(signals.get(A)?.map((signal) => signal.aborted)).toEqual([false])
      store.stop()
      await flush()
      expect(signals.get(A)?.map((signal) => signal.aborted)).toEqual([true])
    })

    it('aborts the read of a preview that leaves the view, and reads it again on return', async () => {
      const { loaders, signals } = stalledDetection()
      store = new CollectionPreviewStore(URLS, loaders)
      store.start()
      store.setVisible(A, true)
      await flush()

      store.setVisible(A, false)
      await flush()
      expect(signals.get(A)?.[0]?.aborted).toBe(true)
      expect(store.entry(A)).toMatchObject({ loading: false, error: null })

      store.setVisible(A, true)
      await flush()
      expect(signals.get(A)?.map((signal) => signal.aborted)).toEqual([true, false])
    })

    it('keeps reading a preview shown beside the main view, or read with the rest', async () => {
      const { loaders, signals } = stalledDetection()
      store = new CollectionPreviewStore(URLS, loaders)
      store.start()
      store.setLinked([A])
      store.setVisible(A, true)
      store.setReadAll(true)
      store.setVisible(B, true)
      await flush()

      store.setVisible(A, false)
      store.setVisible(B, false)
      await flush()
      expect(signals.get(A)?.map((signal) => signal.aborted)).toEqual([false])
      // Read with the rest, though out of view.
      expect(signals.get(B)?.map((signal) => signal.aborted)).toEqual([false])
    })

    it('does not abort the cells read when the request changes', async () => {
      const fake = fakeDatasets()
      store = new CollectionPreviewStore([A], fake.loaders)
      store.start()
      store.setVisible(A, true)
      await flush()

      store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
      await flush()
      fake.finishOverview(A)
      await flush()
      expect(fake.overviewCalls).toEqual([A])
      expect(store.entry(A).cells).not.toBe(null)
    })
  })

  it('draws the cells, with a note, when the genes of a large file cost too much', async () => {
    const fake = fakeDatasets()
    const dataset = (await fake.loaders.getSpatialDataset(A)) as unknown as Record<
      string,
      unknown
    >
    const loaders: CollectionPreviewLoaders = {
      ...fake.loaders,
      detectSpatialDataset: vi.fn(async (baseUrl: string) => ({
        platform: 'h5ad' as const,
        baseUrl,
        h5adUrl: baseUrl,
        checked: [],
      })) as unknown as CollectionPreviewLoaders['detectSpatialDataset'],
      fetchImpl: vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'HEAD'
          ? new Response(null, {
              headers: { 'content-length': String(200 * 1024 * 1024) },
            })
          : new Response(null, { status: 206 }),
      ) as unknown as typeof fetch,
      getSpatialDataset: vi.fn(async () => ({
        ...dataset,
        estimateGeneValuesRead: async () => ({ kind: 'read', bytes: 90 * 1024 * 1024 }),
      })) as unknown as CollectionPreviewLoaders['getSpatialDataset'],
    }
    store = new CollectionPreviewStore([A], loaders)
    store.start()
    store.setVisible(A, true)
    store.setRequest({ genes: ['Aqp4'], scoreMode: 'sum', annotationGroupId: null })
    await flush()
    fake.finishOverview(A)
    await flush()

    expect(store.entry(A)).toMatchObject({
      scores: null,
      note: 'Genes: 90 MiB to read, read when opened',
      error: null,
      loading: false,
    })
    expect(store.entry(A).cells).not.toBe(null)
    expect(fake.expressions).toEqual([])

    // It is not read again, and a request for classes leaves the note.
    store.setVisible(A, false)
    store.setVisible(A, true)
    await flush()
    expect(store.entry(A).note).not.toBe(null)
    store.setRequest({ genes: [], scoreMode: 'sum', annotationGroupId: 'analysis:type' })
    await flush()
    expect(store.entry(A)).toMatchObject({ note: null, error: null })
    expect(store.entry(A).classes).not.toBe(null)
  })

  it("reads the open dataset's genes whatever their size, in place of its note", async () => {
    // Xenium runs read from cell_feature_matrix.h5, which the main view keeps.
    for (const url of [A, B]) {
      setDatasetManifest(
        url,
        parseDatasetManifest(
          { version: 1, platform: 'xenium', files: { cellFeatureMatrix: null } },
          `${url}/explorer.json`,
        ),
      )
    }
    const estimateOfB = deferred<{ kind: 'read'; bytes: number }>()
    const estimateH5GeneRead = vi.fn(async (url: string) =>
      url.startsWith(B)
        ? estimateOfB.promise
        : { kind: 'read' as const, bytes: 39 * MiB },
    )
    const loadGeneExpression = vi.fn(async () => ({
      genes: ['MUC5B'],
      maxCount: 3,
      population: 'expressing' as const,
      elements: [
        { id: 'c0', position: { x: micrometers(0), y: micrometers(0) }, count: 3 },
      ],
    }))
    const loaders: CollectionPreviewLoaders = {
      detectSpatialDataset: vi.fn(async (baseUrl: string) => ({
        platform: 'xenium' as const,
        baseUrl,
        checked: [],
      })) as unknown as CollectionPreviewLoaders['detectSpatialDataset'],
      getSpatialDataset: vi.fn(),
      loadDatasetOverview: vi.fn(async () => [
        { cellId: 'c0', position: { x: micrometers(0), y: micrometers(0) } },
        { cellId: 'c1', position: { x: micrometers(4), y: micrometers(2) } },
      ]) as unknown as CollectionPreviewLoaders['loadDatasetOverview'],
      loadGeneExpression:
        loadGeneExpression as unknown as CollectionPreviewLoaders['loadGeneExpression'],
      loadAnnotations: vi.fn(),
      estimateH5GeneRead,
    }

    try {
      store = new CollectionPreviewStore([A, B], loaders)
      store.start()
      store.setVisible(A, true)
      store.setRequest({ genes: ['MUC5B'], scoreMode: 'sum', annotationGroupId: null })
      await vi.waitFor(() => {
        expect(store?.entry(A).note).toBe('Genes: 39 MiB to read, read when opened')
      })
      expect(loadGeneExpression).not.toHaveBeenCalled()

      // Opened in the main view, its genes are read without the estimate.
      store.setOpenDataset(A)
      expect(store.entry(A).note).toBe(null)
      await vi.waitFor(() => {
        expect(store?.entry(A).scores?.maxScore).toBe(3)
      })
      expect(estimateH5GeneRead).toHaveBeenCalledTimes(1)
      expect(loadGeneExpression).toHaveBeenCalledTimes(1)

      // A read still estimating when its dataset is opened is made again.
      store.setVisible(B, true)
      await vi.waitFor(() => {
        expect(estimateH5GeneRead).toHaveBeenCalledTimes(2)
      })
      store.setOpenDataset(B)
      estimateOfB.resolve({ kind: 'read', bytes: 79 * MiB })
      await vi.waitFor(() => {
        expect(store?.entry(B).scores?.maxScore).toBe(3)
      })
      expect(store.entry(B).note).toBe(null)
      expect(estimateH5GeneRead).toHaveBeenCalledTimes(2)
      // The dataset left keeps its scores.
      expect(store.entry(A).scores?.maxScore).toBe(3)
    } finally {
      setDatasetManifest(A, undefined)
      setDatasetManifest(B, undefined)
    }
  })
})
