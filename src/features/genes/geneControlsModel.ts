import type {
  GeneExpressionDetailMode,
  GeneExpressionLoadMode,
} from '../../data/geneExpressionLod'
import {
  DEFAULT_EXPRESSION_MATRIX,
  RAW_EXPRESSION_MATRIX,
} from '../../data/expressionMatrix'
import { escapeLinkPart, unescapeLinkPart } from '../../data/shareableState'
import type { GeneSearchColumn, GeneSearchColumns } from '../../datasets/h5adDataset'
import type {
  GeneExpressionBatch,
  GeneExpressionBatchTiming,
} from '../../datasets/spatialDataset'
import {
  DEFAULT_GENE_EXPRESSION_SCORE_MODE,
  isGeneExpressionColorScale,
  isGeneExpressionScoreMode,
  type GeneExpressionColorScale,
  type GeneExpressionScoreMode,
} from '../../rendering/deckLayers'
import { AUTO_GENE_SCALE_PERCENTILE } from './geneScaleRange'

const GENE_SET_SYMBOL_SPLIT_PATTERN = /[\s,;]+/

export type GenePanelState<ErrorType = unknown> =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly url: string }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly genes: readonly string[]
      // Another name each gene can be searched by, such as an H5AD gene's
      // Ensembl ID when it is listed by symbol.
      readonly aliases?: ReadonlyMap<string, string>
      // The var columns `aliases` can come from (AnnData tables with any).
      readonly search?: GeneSearchColumnState
      // The expression matrices of an AnnData table with more than one; the
      // genes above are those of the one selected.
      readonly matrices?: ExpressionMatrixState
    }
  | { readonly status: 'error'; readonly url: string; readonly error: ErrorType }

// `column` is the one `aliases` holds.
export interface GeneSearchColumnState extends GeneSearchColumns {
  // A column being read to replace it.
  readonly pending?: string
  // Why the last column picked could not be read.
  readonly error?: string
}

// The matrices an AnnData table's gene numbers can come from, by path (see
// expressionMatrix.ts), with the one they come from.
export interface ExpressionMatrixState {
  // /X first, then each layer and /raw/X.
  readonly options: readonly string[]
  readonly selected: string
  // A matrix being read to replace it.
  readonly pending?: string
  // Why the last matrix picked could not be read.
  readonly error?: string
  // The table's own genes, aliases and search columns while /raw/X, which has
  // genes of its own, is selected: what the other matrices go back to.
  readonly table?: TableGenes
}

interface TableGenes {
  readonly genes: readonly string[]
  readonly aliases?: ReadonlyMap<string, string>
  readonly search?: GeneSearchColumnState
}

export const IDLE_GENE_PANEL_STATE: GenePanelState<never> = { status: 'idle' }

export interface GeneExpressionLoadErrorSummary {
  readonly title: string
}

export type GeneExpressionState<
  ErrorType extends GeneExpressionLoadErrorSummary = GeneExpressionLoadErrorSummary,
> =
  | { readonly status: 'idle' }
  | { readonly status: 'waiting'; readonly message: string }
  | {
      readonly status: 'loading'
      readonly url: string
      readonly genes: readonly string[]
      readonly mode: GeneExpressionLoadMode
      readonly visibleCellCount: number
    }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly genes: readonly string[]
      readonly mode: GeneExpressionLoadMode
      readonly cellCount: number
      readonly visibleCellCount: number
    }
  | {
      readonly status: 'error'
      readonly url: string
      readonly error: ErrorType
    }

export interface SavedGeneSet {
  readonly id: string
  readonly name: string
  readonly genes: readonly string[]
  readonly scoreMode: GeneExpressionScoreMode
}

// What the Gene scale's top has seen for one dataset, score mode and gene
// selection (`key`) at one percentile: it keeps the highest, so the scale
// does not shrink as the view moves.
export interface GeneExpressionScaleDomain {
  readonly key: string
  readonly percentile: number
  // The highest top (that percentile) of the batches read.
  readonly top: number
  readonly highest: number
  // Visium HD: the same for the selection's other bin sizes, as a 16 µm bin
  // sums 64 2 µm ones. Zooming back to a size restores its top.
  readonly otherBinSizes?: readonly GeneExpressionScaleDomain[]
}

export const EMPTY_GENE_EXPRESSION_SCALE_DOMAIN: GeneExpressionScaleDomain = {
  key: '',
  percentile: AUTO_GENE_SCALE_PERCENTILE,
  top: 0,
  highest: 0,
}

export const IDLE_GENE_EXPRESSION_STATE: GeneExpressionState<never> = {
  status: 'idle',
}

export function genePanelLoadStarted(url: string): GenePanelState<never> {
  return { status: 'loading', url }
}

export function genePanelLoadReady(
  url: string,
  genes: readonly string[],
  aliases?: ReadonlyMap<string, string>,
  searchColumns?: GeneSearchColumns,
  // The table's matrices, /X first: the choice is offered when it has more
  // than one.
  matrices?: readonly string[],
): GenePanelState<never> {
  return {
    status: 'ready',
    url,
    genes: [...genes].sort((left, right) => left.localeCompare(right)),
    ...(aliases === undefined || aliases.size === 0 ? {} : { aliases }),
    ...(searchColumns === undefined || searchColumns.columns.length === 0
      ? {}
      : { search: searchColumns }),
    ...(matrices === undefined || matrices.length < 2
      ? {}
      : { matrices: { options: matrices, selected: DEFAULT_EXPRESSION_MATRIX } }),
  }
}

// The matrices of the table once they are listed, which the load does not wait
// for: the choice is offered when there is more than /X, and only for the panel
// they were listed for, once. States for another panel stay as they are.
export function genePanelMatricesListed<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  matrices: readonly string[],
): GenePanelState<ErrorType> {
  if (
    state.status !== 'ready' ||
    state.url !== url ||
    state.matrices !== undefined ||
    matrices.length < 2
  ) {
    return state
  }

  return {
    ...state,
    matrices: { options: matrices, selected: DEFAULT_EXPRESSION_MATRIX },
  }
}

// The matrix the gene colours, Plots, and cell and ROI gene numbers are read
// from: /X unless the table offers a choice and another is selected.
export function expressionMatrixOf<ErrorType>(state: GenePanelState<ErrorType>): string {
  return state.status === 'ready'
    ? (state.matrices?.selected ?? DEFAULT_EXPRESSION_MATRIX)
    : DEFAULT_EXPRESSION_MATRIX
}

// The matrix to name next to gene numbers: its path, when the table offers
// more than one, else nothing to tell apart.
export function expressionMatrixLabel<ErrorType>(
  state: GenePanelState<ErrorType>,
): string | undefined {
  return state.status === 'ready' ? state.matrices?.selected : undefined
}

// The selected genes the selected matrix does not have. Without a choice of
// matrices, none: a gene a table lacks is not offered to be selected.
export function genePanelMissingGenes<ErrorType>(
  state: GenePanelState<ErrorType>,
  selectedGenes: readonly string[],
): readonly string[] {
  if (state.status !== 'ready' || state.matrices === undefined) {
    return NO_GENES
  }

  const has = new Set(state.genes)
  const missing = selectedGenes.filter((gene) => !has.has(gene))

  return missing.length === 0 ? NO_GENES : missing
}

const NO_GENES: readonly string[] = []

// Picks the matrix the gene numbers are read from: the genes it has, and the
// numbers, change once it is read, and until then the last one stays. States
// for another panel stay as they are.
export function genePanelMatrixStarted<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  matrix: string,
): GenePanelState<ErrorType> {
  if (
    state.status !== 'ready' ||
    state.url !== url ||
    state.matrices === undefined ||
    !state.matrices.options.includes(matrix)
  ) {
    return state
  }

  const { options, selected, table } = state.matrices
  const matrices: ExpressionMatrixState =
    matrix === selected
      ? { options, selected, ...(table === undefined ? {} : { table }) }
      : { ...state.matrices, pending: matrix }

  return { ...state, matrices: withoutError(matrices, matrix !== selected) }
}

function withoutError(
  matrices: ExpressionMatrixState,
  keepPending: boolean,
): ExpressionMatrixState {
  const { options, selected, pending, table } = matrices

  return {
    options,
    selected,
    ...(keepPending && pending !== undefined ? { pending } : {}),
    ...(table === undefined ? {} : { table }),
  }
}

export function genePanelMatrixReady<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  matrix: string,
  read: ExpressionMatrixGenes,
): GenePanelState<ErrorType> {
  if (!isMatrixPending(state, url, matrix)) {
    return state
  }

  return genePanelWithMatrix(state, matrix, read)
}

export function genePanelMatrixFailed<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  matrix: string,
  error: string,
): GenePanelState<ErrorType> {
  if (!isMatrixPending(state, url, matrix)) {
    return state
  }

  return {
    ...state,
    matrices: { ...withoutError(state.matrices, false), error },
  }
}

// What a matrix's genes are, as the dataset gives them.
export interface ExpressionMatrixGenes {
  readonly genes: readonly string[]
  readonly aliases: ReadonlyMap<string, string>
}

// The panel with `matrix` selected and its genes listed. /X and a layer have
// the table's genes and the table's search columns; /raw/X has its own, which
// replace them until another matrix is selected.
export function genePanelWithMatrix<ErrorType>(
  state: GenePanelState<ErrorType>,
  matrix: string,
  read: ExpressionMatrixGenes,
): GenePanelState<ErrorType> {
  if (state.status !== 'ready' || state.matrices === undefined) {
    return state
  }

  const { options, table } = state.matrices

  if (matrix !== RAW_EXPRESSION_MATRIX) {
    const back = table ?? state
    const { search, aliases } = back

    return {
      status: 'ready',
      url: state.url,
      genes: back.genes,
      ...(aliases === undefined ? {} : { aliases }),
      ...(search === undefined ? {} : { search }),
      matrices: { options, selected: matrix },
    }
  }

  const kept: TableGenes = table ?? {
    genes: state.genes,
    ...(state.aliases === undefined ? {} : { aliases: state.aliases }),
    ...(state.search === undefined ? {} : { search: state.search }),
  }

  return {
    status: 'ready',
    url: state.url,
    genes: [...read.genes].sort((left, right) => left.localeCompare(right)),
    ...(read.aliases.size === 0 ? {} : { aliases: read.aliases }),
    matrices: { options, selected: matrix, table: kept },
  }
}

function isMatrixPending<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  matrix: string,
): state is ReadyGenePanelState & { readonly matrices: ExpressionMatrixState } {
  return (
    state.status === 'ready' && state.url === url && state.matrices?.pending === matrix
  )
}

// Picks the var column the search matches besides the names: null matches
// the names only, at once; a column is read first, and the search keeps
// matching the last one until then. States for another panel stay as they
// are.
export function genePanelSearchColumnStarted<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  column: string | null,
): GenePanelState<ErrorType> {
  if (state.status !== 'ready' || state.url !== url || state.search === undefined) {
    return state
  }

  const { columns } = state.search

  if (column === null) {
    return readyGenePanel(state, undefined, { columns, column: null })
  }

  return {
    ...state,
    search:
      column === state.search.column
        ? { columns, column }
        : { columns, column: state.search.column, pending: column },
  }
}

export function genePanelSearchColumnReady<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  column: string,
  aliases: ReadonlyMap<string, string>,
): GenePanelState<ErrorType> {
  if (!isSearchColumnPending(state, url, column)) {
    return state
  }

  return readyGenePanel(state, aliases, { columns: state.search.columns, column })
}

export function genePanelSearchColumnFailed<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  column: string,
  error: string,
): GenePanelState<ErrorType> {
  if (!isSearchColumnPending(state, url, column)) {
    return state
  }

  return {
    ...state,
    search: { columns: state.search.columns, column: state.search.column, error },
  }
}

type ReadyGenePanelState = Extract<GenePanelState<never>, { readonly status: 'ready' }>

// The panel with other aliases, from `search`'s column.
function readyGenePanel(
  state: ReadyGenePanelState,
  aliases: ReadonlyMap<string, string> | undefined,
  search: GeneSearchColumnState,
): ReadyGenePanelState {
  return {
    status: 'ready',
    url: state.url,
    genes: state.genes,
    ...(aliases === undefined || aliases.size === 0 ? {} : { aliases }),
    search,
    ...(state.matrices === undefined ? {} : { matrices: state.matrices }),
  }
}

function isSearchColumnPending<ErrorType>(
  state: GenePanelState<ErrorType>,
  url: string,
  column: string,
): state is ReadyGenePanelState & { readonly search: GeneSearchColumnState } {
  return state.status === 'ready' && state.url === url && state.search?.pending === column
}

// The var index by its key, unless it has the default one.
export function geneSearchColumnLabel(column: GeneSearchColumn): string {
  if (!column.index) return column.key
  return column.key === '_index' ? 'Index' : `${column.key} (index)`
}

export function genePanelLoadFailed<ErrorType>(
  url: string,
  error: ErrorType,
): GenePanelState<ErrorType> {
  return { status: 'error', url, error }
}

export function geneExpressionWaiting(message: string): GeneExpressionState<never> {
  return { status: 'waiting', message }
}

export function geneExpressionLoadStarted(
  url: string,
  genes: readonly string[],
  mode: GeneExpressionLoadMode,
  visibleCellCount: number,
): GeneExpressionState<never> {
  return { status: 'loading', url, genes, mode, visibleCellCount }
}

export function geneExpressionLoadReady(
  url: string,
  genes: readonly string[],
  mode: GeneExpressionLoadMode,
  cellCount: number,
  visibleCellCount: number,
): GeneExpressionState<never> {
  return { status: 'ready', url, genes, mode, cellCount, visibleCellCount }
}

export function geneExpressionLoadFailed<
  ErrorType extends GeneExpressionLoadErrorSummary,
>(url: string, error: ErrorType): GeneExpressionState<ErrorType> {
  return { status: 'error', url, error }
}

export function genePanelStatusCopy<ErrorType>(
  genePanelState: GenePanelState<ErrorType>,
): string {
  if (genePanelState.status === 'loading') {
    return 'Loading'
  }

  if (genePanelState.status === 'ready') {
    return `${genePanelState.genes.length.toLocaleString()} genes`
  }

  if (genePanelState.status === 'error') {
    return 'Unavailable'
  }

  return 'Idle'
}

export function geneExpressionStatusCopy<
  ErrorType extends GeneExpressionLoadErrorSummary,
>(
  geneExpressionState: GeneExpressionState<ErrorType>,
  // Plural: cells, spots or bins.
  elementNoun = 'cells',
): string {
  if (geneExpressionState.status === 'loading') {
    return `${geneExpressionModeLabel(geneExpressionState.mode, elementNoun)}: ${geneExpressionState.genes.join(', ')}`
  }

  // "25 of 1,000 cells have Actb": the read is named only when it is not
  // every cell, and no slide is named, since an AnnData has none (a11y-ui
  // review ISS-156).
  if (geneExpressionState.status === 'ready') {
    const { cellCount, visibleCellCount, mode } = geneExpressionState
    const count = cellCount.toLocaleString()
    const have = `${cellCount === 1 ? 'has' : 'have'} ${geneListPhrase(geneExpressionState.genes)}`
    const ofAll = `${count} of ${visibleCellCount.toLocaleString()} ${
      visibleCellCount === 1 ? singularNoun(elementNoun) : elementNoun
    }`

    if (mode === 'all-cells') return `${ofAll} ${have}`
    if (mode === 'overview-sampled') return `${ofAll} ${have} (overview)`
    if (mode === 'sampled') return `${ofAll} in view ${have} (sample)`

    // An exact read takes a margin around the view, so it has no total.
    const noun = cellCount === 1 ? singularNoun(elementNoun) : elementNoun
    return `${count} ${noun} in view ${have}`
  }

  if (geneExpressionState.status === 'waiting') {
    return geneExpressionState.message
  }

  if (geneExpressionState.status === 'error') {
    return `Expression failed - ${geneExpressionState.error.title}`
  }

  return 'Expression: none'
}

function singularNoun(elementNoun: string): string {
  return elementNoun.replace(/s$/, '')
}

// "Actb", "Actb or Cd3e", "one of 3 genes".
function geneListPhrase(genes: readonly string[]): string {
  if (genes.length <= 2) return genes.join(' or ')
  return `one of ${genes.length.toLocaleString()} genes`
}

export function geneExpressionModeLabel(
  mode: GeneExpressionLoadMode,
  // Plural: cells, spots or bins.
  elementNoun = 'cells',
): string {
  if (mode === 'overview-sampled') {
    return 'Expression overview'
  }

  if (mode === 'sampled') {
    return 'Expression sample'
  }

  if (mode === 'exact-region') {
    return 'Expression exact region'
  }

  if (mode === 'all-cells') {
    return `Expression all ${elementNoun}`
  }

  return 'Expression'
}

export function formatGeneExpressionTiming(
  timing: GeneExpressionBatchTiming | undefined,
): string {
  if (timing === undefined) {
    return 'timing unavailable'
  }

  const summary = [
    `total ${Math.round(timing.totalMs)} ms`,
    `viewport ${Math.round(timing.viewportCellsMs)} ms`,
    `matrix ${Math.round(timing.matrixReadMs)} ms`,
    `score ${Math.round(timing.scoreCellsMs)} ms`,
  ].join(', ')

  return timing.stageSummary === undefined
    ? summary
    : `${summary}; stages ${timing.stageSummary}`
}

export function isGeneExpressionDetailMode(
  value: string,
): value is GeneExpressionDetailMode {
  return value === 'auto' || value === 'exact-region' || value === 'all-cells'
}

// What the gene scale is kept for: the dataset, and its expression matrix
// unless /X, as one matrix's values are not another's.
export function geneExpressionScaleSource(datasetUrl: string, matrix: string): string {
  return matrix === DEFAULT_EXPRESSION_MATRIX ? datasetUrl : `${datasetUrl}::${matrix}`
}

export function geneExpressionScaleKeyFor(
  datasetUrl: string,
  scoreMode: GeneExpressionScoreMode,
  genes: readonly string[],
): string {
  return [datasetUrl, scoreMode, genes.join('|')].join('::')
}

const SCALE_KEY_BIN_SIZE = '::bin='

// The scale key of a batch: Visium HD bins add their size, as zoomed out a
// 2 µm or 8 µm selection reads 16 µm bins.
export function geneExpressionBatchScaleKey(
  key: string,
  batch: Pick<GeneExpressionBatch, 'elements'>,
): string {
  const binSize = batch.elements[0]?.binSizeMicrometers

  return binSize === undefined ? key : `${key}${SCALE_KEY_BIN_SIZE}${binSize.toString()}`
}

// What the scale has seen for a batch's key at a percentile, or nothing.
export function rememberedGeneExpressionScale(
  domain: GeneExpressionScaleDomain,
  key: string,
  percentile: number,
): GeneExpressionScaleDomain {
  return (
    [domain, ...(domain.otherBinSizes ?? [])].find(
      (seen) => seen.key === key && seen.percentile === percentile,
    ) ?? EMPTY_GENE_EXPRESSION_SCALE_DOMAIN
  )
}

// The domain once a batch with this spread has been read under `key`. It keeps
// what the selection's other bin sizes saw at the same percentile.
export function geneExpressionScaleDomainWith(
  domain: GeneExpressionScaleDomain,
  key: string,
  percentile: number,
  spread: { readonly top: number; readonly highest: number },
): GeneExpressionScaleDomain {
  const seen = rememberedGeneExpressionScale(domain, key, percentile)

  if (seen === domain && seen.top >= spread.top && seen.highest >= spread.highest) {
    return domain
  }

  const selection = key.split(SCALE_KEY_BIN_SIZE)[0]
  const otherBinSizes = [domain, ...(domain.otherBinSizes ?? [])]
    .filter(
      (other) =>
        other.key !== key &&
        other.percentile === percentile &&
        other.key.split(SCALE_KEY_BIN_SIZE)[0] === selection,
    )
    .map(({ key: otherKey, percentile: otherPercentile, top, highest }) => ({
      key: otherKey,
      percentile: otherPercentile,
      top,
      highest,
    }))

  return {
    key,
    percentile,
    top: Math.max(seen.top, spread.top),
    highest: Math.max(seen.highest, spread.highest),
    ...(otherBinSizes.length === 0 ? {} : { otherBinSizes }),
  }
}

export function parseGeneExpressionColorScale(
  value: string | undefined,
): GeneExpressionColorScale | undefined {
  return value !== undefined && isGeneExpressionColorScale(value) ? value : undefined
}

export function parseGeneExpressionScoreMode(
  value: string | undefined,
): GeneExpressionScoreMode | undefined {
  return value !== undefined && isGeneExpressionScoreMode(value) ? value : undefined
}

export function parseGeneExpressionDetailMode(
  value: string | undefined,
): GeneExpressionDetailMode | undefined {
  return value !== undefined && isGeneExpressionDetailMode(value) ? value : undefined
}

// Scale ends and labels: two significant digits below 1, so the scores of a
// fraction-normalised matrix (0.0042) do not read as 0, else two decimals
// below 10 and one above. Negative only for a range set below zero (z-scores),
// and never "-0".
export function formatGeneScaleValue(value: number): string {
  if (!Number.isFinite(value) || value === 0) {
    return '0'
  }

  return value.toLocaleString(undefined, geneScaleDigits(value))
}

// A scale end to the digits its label shows.
export function roundGeneScaleValue(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0
  if (Math.abs(value) < 1) return Number(value.toPrecision(2))

  const factor = Math.abs(value) < 10 ? 100 : 10
  return Math.round(value * factor) / factor
}

function geneScaleDigits(value: number): Intl.NumberFormatOptions {
  return Math.abs(value) < 1
    ? { maximumSignificantDigits: 2 }
    : { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1 }
}

// How well a gene matches a lower-case search: 0 exact (name or alias),
// 1 name prefix, 2 alias prefix, 3 name substring, 4 alias substring, or null.
function geneSearchRank(
  gene: string,
  normalizedSearch: string,
  alias: string | undefined,
): number | null {
  const name = gene.toLowerCase()
  const normalizedAlias = alias?.toLowerCase()

  if (name === normalizedSearch || normalizedAlias === normalizedSearch) return 0
  if (name.startsWith(normalizedSearch)) return 1
  if (normalizedAlias?.startsWith(normalizedSearch) === true) return 2
  if (name.includes(normalizedSearch)) return 3
  if (normalizedAlias?.includes(normalizedSearch) === true) return 4
  return null
}

// Genes that match the search and are not selected yet: exact matches first,
// then name prefixes, alias prefixes and substrings, each in panel order. An
// empty search lists every unselected gene in panel order.
export function filterGeneOptions(
  genes: readonly string[],
  search: string,
  selectedGenes: readonly string[],
  options: {
    readonly limit?: number
    readonly aliases?: ReadonlyMap<string, string> | undefined
  } = {},
): readonly string[] {
  const normalizedSearch = search.trim().toLowerCase()
  const selected = new Set(selectedGenes)
  const limit = options.limit ?? Infinity

  if (normalizedSearch.length === 0) {
    const matches: string[] = []

    for (const gene of genes) {
      if (matches.length >= limit) break
      if (!selected.has(gene)) matches.push(gene)
    }

    return matches
  }

  const ranked: { readonly gene: string; readonly rank: number }[] = []

  for (const gene of genes) {
    if (selected.has(gene)) continue
    const rank = geneSearchRank(gene, normalizedSearch, options.aliases?.get(gene))
    if (rank !== null) ranked.push({ gene, rank })
  }

  // Array sort is stable, so panel order holds within a rank.
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ gene }) => gene)
}

// What an empty search result says. The list leaves selected genes out, so a
// search for one of them says it is already selected.
// What the option list says when it lists nothing. With `optionCount`, the
// panel's genes selected or not, it says which empty case this is
// (a11y-ui review ISS-135): none to list, as before a panel loads (empty, so
// the line is hidden); every gene selected; or nothing found, and where the
// search looked. `searchColumn` is the Also search column, null for None, and
// undefined where the panel offers none.
export function geneSearchEmptyMessage(
  search: string,
  selectedGenes: readonly string[],
  options: {
    readonly noun: 'genes' | 'features'
    readonly aliases?: ReadonlyMap<string, string> | undefined
    readonly optionCount?: number | undefined
    readonly searchColumn?: string | null | undefined
  },
): string {
  const term = search.trim()
  const normalizedSearch = term.toLowerCase()
  const matches =
    normalizedSearch.length === 0
      ? []
      : selectedGenes.filter(
          (gene) =>
            geneSearchRank(gene, normalizedSearch, options.aliases?.get(gene)) !== null,
        )

  if (matches.length === 0) {
    const { optionCount } = options
    if (optionCount === undefined) return `No matching ${options.noun}`
    if (normalizedSearch.length === 0) {
      return optionCount > 0 && selectedGenes.length >= optionCount
        ? `All ${options.noun} are selected`
        : ''
    }

    const singular = options.noun === 'genes' ? 'gene' : 'feature'
    if (options.searchColumn === undefined) return `No ${singular} named ${term}.`
    return options.searchColumn === null
      ? `No ${singular} named ${term}. Other names are found only in a column of the file: choose one under Also search.`
      : `No ${singular} named ${term}, or with that ${options.searchColumn}.`
  }

  const names =
    matches.length <= 3
      ? matches.join(', ')
      : `${matches.slice(0, 3).join(', ')} and ${(matches.length - 3).toLocaleString()} more`

  return `${names} ${matches.length === 1 ? 'is' : 'are'} already selected`
}

// Whether the search found the gene by its alias alone, which the option
// then shows (a11y-ui review ISS-087).
export function geneMatchedByAlias(
  gene: string,
  search: string,
  alias: string | undefined,
): boolean {
  const normalizedSearch = search.trim().toLowerCase()
  return (
    alias !== undefined &&
    normalizedSearch.length > 0 &&
    !gene.toLowerCase().includes(normalizedSearch) &&
    alias.toLowerCase().includes(normalizedSearch)
  )
}

export function parseGeneSetSymbols(
  value: string,
  availableGenes: readonly string[],
  aliases?: ReadonlyMap<string, string>,
): readonly string[] {
  return matchGeneSetSymbols(value, availableGenes, aliases).genes
}

export interface GeneSetSymbolMatch {
  // The genes matched, sorted.
  readonly genes: readonly string[]
  // The symbols that match no gene, once each, as typed and in typed order.
  readonly unmatched: readonly string[]
}

export function matchGeneSetSymbols(
  value: string,
  availableGenes: readonly string[],
  aliases?: ReadonlyMap<string, string>,
): GeneSetSymbolMatch {
  if (value.trim().length === 0) {
    return { genes: [], unmatched: [] }
  }

  const availableGenesByNormalizedName = new Map<string, string>()

  for (const gene of availableGenes) {
    availableGenesByNormalizedName.set(gene.toLowerCase(), gene)
  }

  // Gene names win over an alias spelled the same way.
  for (const [gene, alias] of aliases ?? []) {
    const normalizedAlias = alias.toLowerCase()

    if (!availableGenesByNormalizedName.has(normalizedAlias)) {
      availableGenesByNormalizedName.set(normalizedAlias, gene)
    }
  }

  const selectedGenes = new Set<string>()
  const parsedGenes: string[] = []
  const unmatched = new Map<string, string>()

  for (const symbol of value.split(GENE_SET_SYMBOL_SPLIT_PATTERN)) {
    const trimmedSymbol = symbol.trim()
    const normalizedSymbol = trimmedSymbol.toLowerCase()

    if (normalizedSymbol.length === 0) {
      continue
    }

    const gene = availableGenesByNormalizedName.get(normalizedSymbol)

    if (gene === undefined) {
      if (!unmatched.has(normalizedSymbol)) unmatched.set(normalizedSymbol, trimmedSymbol)
      continue
    }

    if (selectedGenes.has(gene)) {
      continue
    }

    selectedGenes.add(gene)
    parsedGenes.push(gene)
  }

  return {
    genes: parsedGenes.sort((left, right) => left.localeCompare(right)),
    unmatched: [...unmatched.values()],
  }
}

const UNMATCHED_SYMBOLS_SHOWN = 5

// Under Apply Symbols when some symbols match no gene: which ones, the first
// few by name.
export function geneSetSymbolsNotice({
  genes,
  unmatched,
}: GeneSetSymbolMatch): string | null {
  if (unmatched.length === 0) return null

  const shown = unmatched.slice(0, UNMATCHED_SYMBOLS_SHOWN)
  const more = unmatched.length - shown.length
  const names =
    more === 0
      ? joinNames(shown)
      : `${shown.join(', ')} and ${more.toLocaleString()} more`
  const missing = `No gene in this dataset matches ${names}.`

  return genes.length === 0
    ? `${missing} The selection is unchanged.`
    : `Applied ${genes.length.toLocaleString()} ${genes.length === 1 ? 'gene' : 'genes'}. ${missing}`
}

function joinNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1] ?? ''}`
}

export function defaultGeneSetName(genes: readonly string[]): string {
  if (genes.length === 0) {
    return 'Selected genes'
  }

  if (genes.length <= 3) {
    return genes.join(', ')
  }

  return `${genes.slice(0, 3).join(', ')} +${genes.length - 3}`
}

// The name Save Set gives a set when none is typed: the default for its
// genes, numbered ("CCNB1, CDK1, MKI67 +1 (2)") where a saved set of other
// genes has it, since saving under a saved name replaces that set.
export function unnamedGeneSetName(
  genes: readonly string[],
  savedSets: readonly SavedGeneSet[],
): string {
  const base = defaultGeneSetName(genes)
  const wanted = new Set(genes)

  for (let number = 1; ; number += 1) {
    const name = number === 1 ? base : `${base} (${number.toLocaleString()})`
    const taken = savedSets.find((set) => set.id === savedGeneSetId(name))

    if (
      taken === undefined ||
      (taken.genes.length === wanted.size &&
        taken.genes.every((gene) => wanted.has(gene)))
    ) {
      return name
    }
  }
}

// A removed gene set put back at its old place (15.3-C). A set saved since
// under the same name, or the same set, wins.
export function withGeneSetAt(
  sets: readonly SavedGeneSet[],
  geneSet: SavedGeneSet,
  index: number,
): readonly SavedGeneSet[] {
  const name = geneSet.name.toLowerCase()
  if (sets.some((set) => set.id === geneSet.id || set.name.toLowerCase() === name)) {
    return sets
  }

  const at = Math.min(Math.max(index, 0), sets.length)
  return [...sets.slice(0, at), geneSet, ...sets.slice(at)]
}

// A saved set's ID: its name, which no other saved set has in any case,
// since saving under a saved name replaces that set.
export function savedGeneSetId(name: string): string {
  return `gene-set:${name.toLowerCase()}`
}

// `geneSets=`: the saved gene sets in their listed order, joined by `;`, each
// `name|score|genes` with the genes joined by `,`. `%`, `;`, `|` and `,`
// inside a name or gene are written as `%25`, `%3B`, `%7C` and `%2C`.
export function formatGeneSetsLink(sets: readonly SavedGeneSet[]): string | undefined {
  if (sets.length === 0) return undefined

  return sets
    .map((set) =>
      [
        escapeLinkPart(set.name),
        set.scoreMode,
        set.genes.map(escapeLinkPart).join(','),
      ].join('|'),
    )
    .join(';')
}

// The sets a link names. A set without a name or genes is dropped, as is a
// later one under a name already read; an unknown score reads as the default.
export function parseGeneSetsLink(value: string | undefined): readonly SavedGeneSet[] {
  if (value === undefined || value === '') return []

  const sets: SavedGeneSet[] = []
  const ids = new Set<string>()

  for (const part of value.split(';')) {
    const [rawName = '', rawScoreMode, rawGenes = ''] = part.split('|')
    const name = unescapeLinkPart(rawName).trim()
    const genes = rawGenes
      .split(',')
      .map((gene) => unescapeLinkPart(gene).trim())
      .filter((gene) => gene !== '')
    const id = savedGeneSetId(name)

    if (name === '' || genes.length === 0 || ids.has(id)) continue

    ids.add(id)
    sets.push({
      id,
      name,
      genes,
      scoreMode:
        parseGeneExpressionScoreMode(rawScoreMode) ?? DEFAULT_GENE_EXPRESSION_SCORE_MODE,
    })
  }

  return sets
}
