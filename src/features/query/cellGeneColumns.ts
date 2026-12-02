import { DEFAULT_EXPRESSION_MATRIX } from '../../data/expressionMatrix'
import {
  isGeneValuesError,
  type GeneValues,
  type GeneValuesRowIds,
  type GeneValuesSource,
} from '../../data/geneValues'
import { plotGenesPhrase, plotReadDecision } from '../plots/plotsPanelModel'

// Cell Query's gene columns (plan 35-D2, D3): each gene's stored values by
// matrix row, read once for the dataset and the matrix, and the matrix's
// cell IDs, which the query worker joins to the cells. Genes needed
// together are read together, so a CSR table is scanned once for them. A
// read over the Plots panel's prompt size waits for Read, which allows reads
// of that size for the dataset; one over its limit is refused. Another
// dataset or matrix starts empty and stops the reads in flight.

export type GeneSourceOpener = (url: string) => Promise<GeneValuesSource | null>

export type GeneColumnLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly values: GeneValues }
  // Waits for Read, or is over the limit; `bytes` is the read's estimate.
  | { readonly status: 'ask'; readonly bytes: number; readonly detail: string | null }
  | {
      readonly status: 'refused'
      readonly bytes: number
      readonly detail: string | null
    }
  | { readonly status: 'error'; readonly message: string }

export type GeneRowsLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly rowIds: GeneValuesRowIds }
  | { readonly status: 'error'; readonly message: string }

export interface GeneColumnSnapshot {
  readonly url: string | null
  readonly matrix: string
  // Null until the first gene is read.
  readonly rows: GeneRowsLoad | null
  readonly genes: ReadonlyMap<string, GeneColumnLoad>
}

export interface GeneColumnLoaders {
  readonly openSource: GeneSourceOpener | null
  readonly log: (message: string) => void
}

export const EMPTY_GENE_COLUMNS: GeneColumnSnapshot = {
  url: null,
  matrix: DEFAULT_EXPRESSION_MATRIX,
  rows: null,
  genes: new Map(),
}

export class GeneColumnLoads {
  #url: string | null = null
  #matrix = DEFAULT_EXPRESSION_MATRIX
  #controller = new AbortController()
  #source: Promise<GeneValuesSource> | null = null
  #rows: GeneRowsLoad | null = null
  readonly #genes = new Map<string, GeneColumnLoad>()
  // The largest read Read has allowed for the dataset (35-D3).
  #approvedBytes = 0
  #snapshot: GeneColumnSnapshot = EMPTY_GENE_COLUMNS

  constructor(
    private readonly loaders: () => GeneColumnLoaders,
    private readonly onChange: () => void,
  ) {}

  snapshot(): GeneColumnSnapshot {
    return this.#snapshot
  }

  // Tells only when reads are forgotten, as the other reads do.
  setDataset(url: string | null, matrix: string = DEFAULT_EXPRESSION_MATRIX): void {
    if (url === this.#url && matrix === this.#matrix) return
    this.#controller.abort()
    this.#controller = new AbortController()
    const forgotten = this.#genes.size > 0 || this.#rows !== null
    this.#url = url
    this.#matrix = matrix
    this.#source = null
    this.#rows = null
    this.#genes.clear()
    this.#approvedBytes = 0
    if (forgotten) this.#changed()
    else this.#snapshot = { ...EMPTY_GENE_COLUMNS, url, matrix }
  }

  // Failed reads nothing needs any more are forgotten, so needing them
  // again reads them again; a refused read stays, as it would be again.
  retain(genes: readonly string[]): void {
    const needed = new Set(genes)
    let dropped = false
    for (const [gene, load] of this.#genes) {
      if (load.status === 'error' && !needed.has(gene)) {
        this.#genes.delete(gene)
        dropped = true
      }
    }
    if (this.#rows?.status === 'error' && genes.length === 0) {
      this.#rows = null
      dropped = true
    }
    if (dropped) this.#changed()
  }

  // Reads the genes not read, being read, waiting or refused, in one read.
  start(genes: readonly string[]): void {
    const url = this.#url
    if (url === null) return
    const batch = [...new Set(genes)].filter((gene) => !this.#genes.has(gene))
    if (batch.length === 0) return
    for (const gene of batch) this.#genes.set(gene, { status: 'loading' })
    this.#changed()
    void this.#read(url, batch, this.#controller.signal)
  }

  // Allows the reads waiting for Read, at their size, and starts them.
  approve(): void {
    const asked = [...this.#genes].filter(([, load]) => load.status === 'ask')
    if (asked.length === 0) return
    for (const [gene, load] of asked) {
      if (load.status === 'ask') {
        this.#approvedBytes = Math.max(this.#approvedBytes, load.bytes)
      }
      this.#genes.delete(gene)
    }
    this.start(asked.map(([gene]) => gene))
  }

  async #read(url: string, genes: readonly string[], signal: AbortSignal): Promise<void> {
    const { log } = this.loaders()
    const settle = (load: GeneColumnLoad) => {
      if (signal.aborted) return
      for (const gene of genes) this.#genes.set(gene, load)
      this.#changed()
    }
    const matrixOptions =
      this.#matrix === DEFAULT_EXPRESSION_MATRIX ? {} : { matrix: this.#matrix }

    try {
      const source = await this.#openSource(url)
      const estimate = await source.estimateGeneValuesRead(genes, matrixOptions)
      if (signal.aborted) return
      if (estimate.kind === 'unavailable') {
        settle({ status: 'error', message: estimate.reason })
        return
      }
      const decision = plotReadDecision(estimate.bytes, this.#approvedBytes)
      if (decision !== 'read') {
        const detail = estimate.detail ?? null
        settle(
          decision === 'ask'
            ? { status: 'ask', bytes: estimate.bytes, detail }
            : { status: 'refused', bytes: estimate.bytes, detail },
        )
        return
      }

      this.#readRows(source, signal)
      log(`Cell query: reading ${plotGenesPhrase(genes)}`)
      const startedAt = performance.now()
      const reads = await source.geneValues(genes, { signal, ...matrixOptions })
      if (signal.aborted) return
      reads.forEach((read, index) => {
        const gene = genes[index] ?? read.gene
        this.#genes.set(
          gene,
          isGeneValuesError(read)
            ? { status: 'error', message: read.error }
            : { status: 'ready', values: read },
        )
      })
      this.#changed()
      log(
        `Cell query: read ${plotGenesPhrase(genes)} in ${Math.round(performance.now() - startedAt).toLocaleString()} ms`,
      )
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      settle({ status: 'error', message })
      log(`Cell query: reading ${plotGenesPhrase(genes)} failed: ${message}`)
    }
  }

  // The matrix's cell IDs, read once with the first gene.
  #readRows(source: GeneValuesSource, signal: AbortSignal): void {
    if (this.#rows !== null && this.#rows.status !== 'error') return
    this.#rows = { status: 'loading' }
    this.#changed()
    source.geneValuesRowIds().then(
      (rowIds) => {
        if (signal.aborted) return
        this.#rows = { status: 'ready', rowIds }
        this.#changed()
      },
      (error: unknown) => {
        if (signal.aborted) return
        this.#rows = {
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }
        this.#changed()
      },
    )
  }

  #openSource(url: string): Promise<GeneValuesSource> {
    if (this.#source === null) {
      const { openSource } = this.loaders()
      const opened = openSource === null ? Promise.resolve(null) : openSource(url)
      const source = opened.then((value) => {
        if (value === null) {
          throw new Error('The dataset has no expression matrix to read by gene.')
        }
        return value
      })
      // A failed open is tried again by the next read.
      source.catch(() => {
        if (this.#source === source) this.#source = null
      })
      this.#source = source
    }
    return this.#source
  }

  #changed(): void {
    this.#snapshot = {
      url: this.#url,
      matrix: this.#matrix,
      rows: this.#rows,
      genes: new Map(this.#genes),
    }
    this.onChange()
  }
}
