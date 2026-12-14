import { sameDatasetUrl } from '../../datasets/datasetCollection'
import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import {
  geneValuesRowIdAt,
  isGeneValuesError,
  isGeneValuesSource,
  type GeneValuesSource,
} from '../../data/geneValues'
import { isAbortError, throwIfAborted } from '../../utils/abort'
import { mapWithConcurrency } from '../../utils/mapWithConcurrency'
import {
  previewDatasetOptions,
  PreviewUnavailableError,
  type CollectionPreviewLoaders,
} from '../collection/collectionPreviewData'
import {
  PLOT_GENE_CACHE_BYTES,
  plotGroupValues,
  plotGroupValuesBytes,
  plotStatsOfGroupValues,
  type PlotGeneStats,
  type PlotGroupValues,
} from './plotStats'
import { formatElapsed, readTimestamp } from '../app-shell/appRuntimeModel'
import { plotGenesPhrase, plotReadDecision } from './plotsPanelModel'

// Group by › Datasets: the selected genes in each dataset of a collection,
// every cell of a dataset one group. A dataset is opened as its preview
// opens it, so a file its preview would not download whole is not
// downloaded whole here either, and the open dataset as the main view opened
// it. Each dataset's read keeps to the panel's budget (22-D7) on its own, and
// one Read allows every dataset waiting for it. A dataset's values of a gene
// are kept as its sorted stored values, so changing the plot, the scale or
// the datasets shown reads nothing again.

export interface CollectionPlotsRequest {
  // The datasets to plot, in the plot's order.
  readonly urls: readonly string[]
  readonly genes: readonly string[]
  // The AnnData matrix the genes are read from, by path; /X by default.
  readonly matrix: string
  // The dataset the main view has open, read as the main view opened it.
  readonly openUrl: string | null
}

export type CollectionPlotsDatasetState =
  | { readonly status: 'waiting' }
  | { readonly status: 'reading' }
  | { readonly status: 'ready' }
  | { readonly status: 'cancelled' }
  // A read over the prompt size waits for Read; one over the limit is not
  // made (22-D7).
  | { readonly status: 'confirm'; readonly bytes: number; readonly detail: string | null }
  | {
      readonly status: 'too-large'
      readonly bytes: number
      readonly detail: string | null
    }
  // Nothing in the dataset can be plotted: no matrix to read by gene, no
  // such matrix, or a file a preview would not read.
  | { readonly status: 'unavailable'; readonly reason: string }
  | { readonly status: 'error'; readonly message: string }

export interface CollectionPlotsSnapshot {
  // Each requested dataset's state, by URL.
  readonly datasets: ReadonlyMap<string, CollectionPlotsDatasetState>
  // The datasets with a gene read, in the request's order: the plot's
  // groups. A gene not read yet in one of them leaves its place blank.
  readonly plotted: readonly string[]
  // Each gene's numbers, one group per plotted dataset.
  readonly stats: ReadonlyMap<string, PlotGeneStats>
  // Why a dataset could not read a gene, by URL and gene.
  readonly geneErrors: ReadonlyMap<string, ReadonlyMap<string, string>>
}

export const EMPTY_COLLECTION_PLOTS: CollectionPlotsSnapshot = {
  datasets: new Map(),
  plotted: [],
  stats: new Map(),
  geneErrors: new Map(),
}

// Datasets read at once, leaving the host's connections to the main view
// and the previews.
const COLLECTION_PLOTS_CONCURRENCY = 2

interface OpenedDataset {
  readonly options: Awaited<ReturnType<typeof previewDatasetOptions>>
  rowCount: number | null
}

interface DatasetEntry {
  readonly url: string
  readonly matrix: string
  opened: OpenedDataset | null
  // Why nothing in the dataset can be plotted, once found.
  unavailable: string | null
  readonly values: Map<string, PlotGroupValues>
  readonly geneErrors: Map<string, string>
  // The largest read Read has allowed, and the read waiting for it.
  approvedBytes: number
  state: CollectionPlotsDatasetState
}

export class CollectionPlotsReader {
  private readonly loaders: CollectionPreviewLoaders
  private readonly maxBytes: number
  private readonly concurrency: number
  private log: ((message: string) => void) | undefined
  private readonly entries = new Map<string, DatasetEntry>()
  private request: CollectionPlotsRequest | null = null
  private run: AbortController | null = null
  private readonly listeners = new Set<() => void>()
  private snapshot: CollectionPlotsSnapshot = EMPTY_COLLECTION_PLOTS
  private dirty = false
  // Each gene's numbers, kept while its datasets' values are the same.
  private readonly statsCache = new Map<
    string,
    { readonly key: readonly (PlotGroupValues | null)[]; readonly stats: PlotGeneStats }
  >()

  constructor(
    loaders: CollectionPreviewLoaders,
    options: {
      readonly maxBytes?: number
      readonly concurrency?: number
    } = {},
  ) {
    this.loaders = loaders
    this.maxBytes = options.maxBytes ?? PLOT_GENE_CACHE_BYTES
    this.concurrency = options.concurrency ?? COLLECTION_PLOTS_CONCURRENCY
  }

  // Told of each run of reads that read genes, for the Log.
  setLog(log: ((message: string) => void) | undefined): void {
    this.log = log
  }

  // Reads what the request lacks, stopping the reads of the last one. Null
  // stops reading and keeps what was read.
  setRequest(request: CollectionPlotsRequest | null): void {
    if (sameRequest(this.request, request)) return
    this.request = request
    this.start()
  }

  // Allows the reads waiting for Read, and makes them.
  confirm(): void {
    for (const entry of this.requestEntries()) {
      if (entry.state.status !== 'confirm') continue
      entry.approvedBytes = Math.max(entry.approvedBytes, entry.state.bytes)
      entry.state = { status: 'waiting' }
    }
    this.start()
  }

  cancel(): void {
    this.abortRun()
    for (const entry of this.requestEntries()) {
      if (entry.state.status === 'reading' || entry.state.status === 'waiting') {
        entry.state = { status: 'cancelled' }
      }
    }
    this.changed()
  }

  // Reads again what failed or was cancelled, and the genes a dataset could
  // not read.
  retry(): void {
    for (const entry of this.requestEntries()) {
      entry.geneErrors.clear()
      if (entry.state.status === 'error' || entry.state.status === 'cancelled') {
        entry.opened = null
        entry.state = { status: 'waiting' }
      }
    }
    this.start()
  }

  // Stops reading and drops the request, keeping what was read.
  stop(): void {
    this.abortRun()
    this.request = null
    this.changed()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): CollectionPlotsSnapshot => {
    if (this.dirty) {
      this.dirty = false
      this.snapshot = this.makeSnapshot()
    }
    return this.snapshot
  }

  private abortRun(): void {
    this.run?.abort()
    this.run = null
  }

  private start(): void {
    this.abortRun()
    const request = this.request

    if (request === null || request.genes.length === 0) {
      this.changed()
      return
    }

    const run = new AbortController()
    this.run = run
    const entries = request.urls.map((url) => this.entry(url, request.matrix))

    // A read waiting for Read is sized again for the genes asked for now.
    for (const entry of entries) {
      entry.state =
        entry.unavailable !== null
          ? { status: 'unavailable', reason: entry.unavailable }
          : this.missingGenes(entry, request).length > 0
            ? { status: 'waiting' }
            : { status: 'ready' }
    }
    this.evict(request)
    this.changed()

    const startedAt = readTimestamp()
    void mapWithConcurrency(entries, this.concurrency, (entry) =>
      this.read(entry, request, run),
    )
      .then((reads) => {
        const read = reads.filter(Boolean).length
        if (this.run !== run || read === 0) return
        this.log?.(
          `Plots: read ${plotGenesPhrase(request.genes)} in ${read.toLocaleString()} ${read === 1 ? 'dataset' : 'datasets'} in ${formatElapsed(startedAt)}`,
        )
      })
      .finally(() => {
        if (this.run === run) this.run = null
      })
  }

  // Whether the dataset's genes were read.
  private async read(
    entry: DatasetEntry,
    request: CollectionPlotsRequest,
    run: AbortController,
  ): Promise<boolean> {
    if (run.signal.aborted || entry.state.status !== 'waiting') return false

    const genes = this.missingGenes(entry, request)
    const { signal } = run
    const current = () => this.run === run && !signal.aborted
    const setState = (state: CollectionPlotsDatasetState) => {
      if (!current()) return
      entry.state = state
      this.changed()
    }
    // The datasets read stay open until their reads end, however many
    // others are opened meanwhile.
    const release = this.loaders.retainDataset?.(entry.url)
    setState({ status: 'reading' })

    try {
      const opened = await this.open(entry, request, signal)
      if (opened === null) return false
      const { dataset, rowCount, matrixOptions } = opened

      const estimate = await dataset.estimateGeneValuesRead(genes, matrixOptions)
      throwIfAborted(signal)

      if (estimate.kind === 'unavailable') {
        entry.unavailable = estimate.reason
        setState({ status: 'unavailable', reason: estimate.reason })
        return false
      }

      const decision = plotReadDecision(estimate.bytes, entry.approvedBytes)
      if (decision !== 'read') {
        const detail = estimate.detail ?? null
        setState(
          decision === 'ask'
            ? { status: 'confirm', bytes: estimate.bytes, detail }
            : { status: 'too-large', bytes: estimate.bytes, detail },
        )
        return false
      }

      const reads = await dataset.geneValues(genes, { signal, ...matrixOptions })
      throwIfAborted(signal)

      for (const read of reads) {
        if (isGeneValuesError(read)) {
          entry.geneErrors.set(read.gene, read.error)
        } else {
          entry.values.set(read.gene, plotGroupValues(read, rowCount))
        }
      }
      this.evict(request)
      setState({ status: 'ready' })
      return true
    } catch (error) {
      if (!isAbortError(error) && current()) {
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      }
      return false
    } finally {
      release?.()
    }
  }

  // The dataset with its row count and the options that read the request's
  // matrix, or null when nothing in it can be plotted.
  private async open(
    entry: DatasetEntry,
    request: CollectionPlotsRequest,
    signal: AbortSignal,
  ): Promise<{
    readonly dataset: GeneValuesSource
    readonly rowCount: number
    readonly matrixOptions: { readonly matrix?: string }
  } | null> {
    const unavailable = (reason: string) => {
      entry.unavailable = reason
      if (this.run?.signal === signal && !signal.aborted) {
        entry.state = { status: 'unavailable', reason }
        this.changed()
      }
      return null
    }

    let opened = entry.opened

    if (opened === null) {
      // Images and Visium HD bins have no cells to plot, as they have no
      // preview; they are not opened to find out.
      const detection = await this.loaders.detectSpatialDataset(entry.url, { signal })
      throwIfAborted(signal)
      if (detection.platform === 'image' || detection.platform === 'visium-hd') {
        return unavailable('No cells to plot.')
      }

      try {
        const options = await previewDatasetOptions(entry.url, this.loaders, signal, {
          open: request.openUrl !== null && sameDatasetUrl(entry.url, request.openUrl),
          detection,
        })
        opened = { options, rowCount: null }
        entry.opened = opened
      } catch (error) {
        if (error instanceof PreviewUnavailableError) {
          return unavailable(collectionPlotUnavailableReason(error))
        }
        throw error
      }
    }

    // Asked for on each read rather than kept, so a dataset the cache has
    // disposed is opened again (datasetCache.ts).
    const dataset: unknown = await this.loaders.getSpatialDataset(entry.url, {
      ...opened.options,
      signal,
    })
    throwIfAborted(signal)

    if (!isGeneValuesSource(dataset)) {
      return unavailable('No expression matrix to read by gene.')
    }

    const matrixOptions = await matrixOptionsFor(dataset, request.matrix, signal)
    if (matrixOptions === null) {
      return unavailable(`No ${request.matrix} in this dataset.`)
    }

    opened.rowCount ??= geneValuesRowIdAt(await dataset.geneValuesRowIds()).count
    throwIfAborted(signal)

    return { dataset, rowCount: opened.rowCount, matrixOptions }
  }

  private entry(url: string, matrix: string): DatasetEntry {
    const key = `${url}\u0000${matrix}`
    let entry = this.entries.get(key)

    if (entry === undefined) {
      entry = {
        url,
        matrix,
        opened: null,
        unavailable: null,
        values: new Map(),
        geneErrors: new Map(),
        approvedBytes: 0,
        state: { status: 'waiting' },
      }
      this.entries.set(key, entry)
    }

    return entry
  }

  private requestEntries(): readonly DatasetEntry[] {
    const request = this.request
    return request === null
      ? []
      : request.urls.map((url) => this.entry(url, request.matrix))
  }

  private missingGenes(
    entry: DatasetEntry,
    request: CollectionPlotsRequest,
  ): readonly string[] {
    return request.genes.filter(
      (gene) => !entry.values.has(gene) && !entry.geneErrors.has(gene),
    )
  }

  // Drops the values the request does not plot, oldest datasets first, while
  // they take more than the cache size. What the request plots is kept
  // whatever its size.
  private evict(request: CollectionPlotsRequest): void {
    const wanted = new Set(request.genes)
    const shown = new Set(request.urls.map((url) => `${url}\u0000${request.matrix}`))
    let bytes = 0

    for (const entry of this.entries.values()) {
      for (const values of entry.values.values()) bytes += plotGroupValuesBytes(values)
    }

    for (const [key, entry] of this.entries) {
      if (bytes <= this.maxBytes) return
      for (const [gene, values] of entry.values) {
        if (shown.has(key) && wanted.has(gene)) continue
        entry.values.delete(gene)
        bytes -= plotGroupValuesBytes(values)
      }
    }
  }

  private changed(): void {
    this.dirty = true
    for (const listener of this.listeners) listener()
  }

  private makeSnapshot(): CollectionPlotsSnapshot {
    const request = this.request
    if (request === null) return EMPTY_COLLECTION_PLOTS

    const entries = request.urls.map((url) => this.entry(url, request.matrix))
    const plotted = entries.filter((entry) =>
      request.genes.some((gene) => entry.values.has(gene) || entry.geneErrors.has(gene)),
    )
    const stats = new Map<string, PlotGeneStats>()

    for (const gene of request.genes) {
      const groups = plotted.map((entry) => entry.values.get(gene) ?? null)
      if (groups.every((group) => group === null)) continue

      const cached = this.statsCache.get(gene)
      if (cached !== undefined && sameItems(cached.key, groups)) {
        stats.set(gene, cached.stats)
        continue
      }

      const geneStats = plotStatsOfGroupValues(gene, groups)
      this.statsCache.set(gene, { key: groups, stats: geneStats })
      stats.set(gene, geneStats)
    }
    for (const gene of this.statsCache.keys()) {
      if (!stats.has(gene)) this.statsCache.delete(gene)
    }

    return {
      datasets: new Map(entries.map((entry) => [entry.url, entry.state])),
      plotted: plotted.map((entry) => entry.url),
      stats,
      geneErrors: new Map(
        plotted.flatMap((entry) => {
          const errors = request.genes.flatMap((gene) => {
            const error = entry.geneErrors.get(gene)
            return error === undefined ? [] : [[gene, error] as const]
          })
          return errors.length === 0 ? [] : [[entry.url, new Map(errors)] as const]
        }),
      ),
    }
  }
}

// The options that read the request's matrix: none for /X. Null for a
// dataset without that matrix, which is not read from /X instead, as its
// values would be of another kind than the others'.
async function matrixOptionsFor(
  dataset: GeneValuesSource,
  matrix: string,
  signal: AbortSignal,
): Promise<{ readonly matrix?: string } | null> {
  if (matrix === DEFAULT_EXPRESSION_MATRIX) return {}

  const listed = dataset as {
    expressionMatrices?: (options: {
      readonly signal?: AbortSignal
    }) => Promise<readonly string[]>
  }
  const matrices = await listed.expressionMatrices?.({ signal })
  throwIfAborted(signal)

  return matrices?.includes(matrix) === true ? { matrix } : null
}

function collectionPlotUnavailableReason(error: PreviewUnavailableError): string {
  const { unavailable } = error
  switch (unavailable.reason) {
    // An image's picture is a preview's alone; an image has no cells.
    case 'no-cells':
    case 'image-too-large':
      return 'No cells to plot.'
    case 'too-large':
      return `${Math.round(unavailable.byteLength / (1024 * 1024)).toLocaleString()} MiB file, read only when the dataset is opened.`
    case 'no-range':
      return 'Large file whose host does not answer range requests, read only when the dataset is opened.'
  }
}

function sameRequest(
  a: CollectionPlotsRequest | null,
  b: CollectionPlotsRequest | null,
): boolean {
  if (a === null || b === null) return a === b
  return (
    a.matrix === b.matrix &&
    a.openUrl === b.openUrl &&
    sameItems(a.urls, b.urls) &&
    sameItems(a.genes, b.genes)
  )
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index])
}
