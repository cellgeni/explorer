import {
  formatReadSize,
  PLOT_READ_MAX_BYTES,
  plotReadDecision,
} from '../features/plots/plotsPanelModel'
import { isGeneValuesError, type GeneValuesSource } from './geneValues'
import {
  joinGeneRowsToOverview,
  overviewGeneValues,
  type GeneRowJoin,
} from './geneRowJoin'
import { throwIfAborted } from '../utils/abort'

// A gene's value in every cell on the canvas, by overview row, for the
// Python console's `cells.gene` (plan 29). The matrix's rows are joined to
// the overview's once, by cell ID; each read then places the gene's stored
// values. A cell the matrix has with nothing stored is 0; a cell the matrix
// does not list is NaN. Reads keep to the Plots panel's budget.

export interface GeneRowReadOptions {
  // A matrix other than the one Plots reads (see `GeneValuesSource`).
  readonly layer?: string | undefined
  // Reads between the prompt size and the limit; Plots asks first.
  readonly allowLarge?: boolean
  readonly signal?: AbortSignal | undefined
}

// A read over the prompt size, which `allowLarge` allows.
export class GeneReadTooLarge extends Error {
  readonly bytes: number

  constructor(gene: string, layer: string | undefined, bytes: number) {
    super(
      `Reading ${gene}${layerPhrase(layer)} would read about ${formatReadSize(bytes)}. Call ${allowLargeCall(gene, layer)} to read it anyway.`,
    )
    this.name = 'GeneReadTooLarge'
    this.bytes = bytes
  }
}

// A read over the limit, which nothing allows.
export class GeneReadRefused extends Error {
  readonly bytes: number

  constructor(gene: string, layer: string | undefined, bytes: number) {
    super(
      `Reading ${gene}${layerPhrase(layer)} would read about ${formatReadSize(bytes)}, over the ${formatReadSize(PLOT_READ_MAX_BYTES)} limit Plots also keeps.`,
    )
    this.name = 'GeneReadRefused'
    this.bytes = bytes
  }
}

export class GeneRowReader {
  private readonly source: GeneValuesSource
  private readonly overviewIds: readonly string[]
  private joinPromise: Promise<GeneRowJoin> | null = null

  constructor(source: GeneValuesSource, overviewIds: readonly string[]) {
    this.source = source
    this.overviewIds = overviewIds
  }

  // One float32 per overview row.
  async read(gene: string, options: GeneRowReadOptions = {}): Promise<Float32Array> {
    const { layer, signal } = options
    const estimate = await this.source.estimateGeneValuesRead([gene], { layer })
    throwIfAborted(signal)

    if (estimate.kind === 'unavailable') throw new Error(estimate.reason)

    const decision = plotReadDecision(
      estimate.bytes,
      options.allowLarge === true ? Number.POSITIVE_INFINITY : 0,
    )

    if (decision === 'refuse') throw new GeneReadRefused(gene, layer, estimate.bytes)
    if (decision === 'ask') throw new GeneReadTooLarge(gene, layer, estimate.bytes)

    const [join, [read]] = await Promise.all([
      this.join(),
      this.source.geneValues([gene], { signal, layer }),
    ])
    throwIfAborted(signal)

    if (read === undefined) throw new Error(`${gene} was not read.`)
    if (isGeneValuesError(read)) throw new Error(read.error)

    return overviewGeneValues(join, read)
  }

  // The matrices besides the default the source offers; none for most.
  async layers(): Promise<readonly string[]> {
    return (await this.source.geneValuesLayers?.()) ?? []
  }

  private join(): Promise<GeneRowJoin> {
    if (this.joinPromise === null) {
      this.joinPromise = this.source
        .geneValuesRowIds()
        .then((rowIds) => joinGeneRowsToOverview(rowIds, this.overviewIds))
        .catch((error: unknown) => {
          this.joinPromise = null
          throw error
        })
    }

    return this.joinPromise
  }
}

function layerPhrase(layer: string | undefined): string {
  return layer === undefined ? '' : ` from layer "${layer}"`
}

// The console call that reads the gene anyway.
function allowLargeCall(gene: string, layer: string | undefined): string {
  const layerArg = layer === undefined ? '' : `, layer=${JSON.stringify(layer)}`
  return `cells.gene(${JSON.stringify(gene)}${layerArg}, allow_large=True)`
}
