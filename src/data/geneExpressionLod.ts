import { micrometers } from './coords'
import type { BBox } from './coords'
import { DEFAULT_EXPRESSION_MATRIX } from './expressionMatrix'
import { VISIUM_HD_2UM_EXACT_GRID_ZOOM_MIN } from './visiumHdGridLod'
import type { VisiumHdBinSizeMicrometers } from '../datasets/visiumHdDataset'

export const GENE_EXPRESSION_EXACT_REGION_CELL_LIMIT = 50_000
export const GENE_EXPRESSION_EXACT_CELL_LIMIT = GENE_EXPRESSION_EXACT_REGION_CELL_LIMIT
export const GENE_EXPRESSION_SAMPLE_CELL_LIMIT = 15_000
export const GENE_EXPRESSION_OVERVIEW_SAMPLE_CELL_LIMIT = 15_000
export const GENE_EXPRESSION_SAMPLE_BBOX_PADDING_RATIO = 0.2
// Exact reads cover the view plus up to this fraction of its width and height
// on each side, so short pans and a wider viewer stay inside the cells read.
// Dense views get less, so the box holds about GENE_EXPRESSION_EXACT_CELL_LIMIT
// cells.
export const GENE_EXPRESSION_EXACT_BBOX_PADDING_RATIO = 0.25
export const GENE_EXPRESSION_OVERVIEW_ZOOM_MAX = -1.25
export const GENE_EXPRESSION_OVERVIEW_VISIBLE_CELL_MIN = 100_000
// Auto loads every cell up to this many. Larger datasets fall back to
// viewport and sampled requests.
export const GENE_EXPRESSION_AUTO_ALL_CELLS_LIMIT = 500_000
export const VISIUM_HD_GENE_EXPRESSION_8UM_LOD_ZOOM_MAX =
  GENE_EXPRESSION_OVERVIEW_ZOOM_MAX
export const VISIUM_HD_GENE_EXPRESSION_2UM_EXACT_ZOOM_MIN =
  VISIUM_HD_2UM_EXACT_GRID_ZOOM_MIN

export type GeneExpressionLoadMode =
  'exact' | 'sampled' | 'overview-sampled' | 'exact-region' | 'all-cells'
export type GeneExpressionDetailMode = 'auto' | 'exact-region' | 'all-cells'

// The cells a z-score compares a cell with: every cell when expression is read
// for the whole slide, otherwise those read for the view. Cells without
// expression count as 0 in both.
export function geneExpressionZScoreCells(mode: GeneExpressionLoadMode): 'all' | 'view' {
  return mode === 'all-cells' || mode === 'overview-sampled' ? 'all' : 'view'
}

export interface GeneExpressionViewportDetail {
  readonly bbox: BBox
  readonly visibleCellCount: number
  readonly viewState: {
    readonly target: readonly [number, number, number]
    readonly zoom: number
  }
}

export type GeneExpressionLodPlan =
  | {
      readonly kind: 'request'
      readonly mode: GeneExpressionLoadMode
      readonly bbox: BBox
      readonly cellLimit: number
      readonly sampleStride: number
      readonly sourceCellCount: number
      readonly visiumHdBinSizeMicrometers?: VisiumHdBinSizeMicrometers
    }
  | {
      readonly kind: 'waiting'
      readonly message: string
    }

export function planGeneExpressionLod(
  detail: GeneExpressionViewportDetail,
  options: {
    readonly detailMode: GeneExpressionDetailMode
    readonly slideBbox: BBox | null
    readonly totalCellCount: number
    readonly visiumHdBinSizeMicrometers?: VisiumHdBinSizeMicrometers
  },
): GeneExpressionLodPlan {
  // Zoomed out, Visium HD reads the coarser bins the map draws whatever the
  // detail mode, so each square is coloured by its own bins.
  const visiumHdBinSizeMicrometers =
    options.visiumHdBinSizeMicrometers === undefined
      ? undefined
      : visiumHdGeneExpressionLodBinSize(
          options.visiumHdBinSizeMicrometers,
          detail.viewState.zoom,
        )

  if (options.detailMode === 'all-cells') {
    return allCellsPlan(detail, {
      slideBbox: options.slideBbox,
      totalCellCount: options.totalCellCount,
      ...(visiumHdBinSizeMicrometers === undefined ? {} : { visiumHdBinSizeMicrometers }),
    })
  }

  if (
    options.detailMode === 'exact-region' &&
    detail.visibleCellCount <= GENE_EXPRESSION_EXACT_REGION_CELL_LIMIT
  ) {
    return {
      kind: 'request',
      mode: 'exact-region',
      bbox: paddedExactBbox(detail),
      // The box bounds the read, so its margin is never cut short.
      cellLimit: Math.max(1, options.totalCellCount),
      sampleStride: 1,
      sourceCellCount: detail.visibleCellCount,
      ...(visiumHdBinSizeMicrometers === undefined ? {} : { visiumHdBinSizeMicrometers }),
    }
  }

  if (options.visiumHdBinSizeMicrometers !== undefined) {
    return planVisiumHdGeneExpressionLod(
      detail,
      options,
      options.visiumHdBinSizeMicrometers,
    )
  }

  if (
    options.detailMode === 'auto' &&
    options.slideBbox !== null &&
    options.totalCellCount <= GENE_EXPRESSION_AUTO_ALL_CELLS_LIMIT
  ) {
    return allCellsPlan(detail, options)
  }

  // Sampled requests read every cell in the box but keep only every
  // `sampleStride`-th cell without expression, so no expressing cell is lost.
  if (
    options.slideBbox !== null &&
    options.totalCellCount > GENE_EXPRESSION_SAMPLE_CELL_LIMIT &&
    (detail.viewState.zoom <= GENE_EXPRESSION_OVERVIEW_ZOOM_MAX ||
      detail.visibleCellCount > GENE_EXPRESSION_OVERVIEW_VISIBLE_CELL_MIN)
  ) {
    return {
      kind: 'request',
      mode: 'overview-sampled',
      bbox: options.slideBbox,
      cellLimit: Math.max(1, options.totalCellCount),
      sampleStride: Math.max(
        1,
        Math.ceil(options.totalCellCount / GENE_EXPRESSION_OVERVIEW_SAMPLE_CELL_LIMIT),
      ),
      sourceCellCount: options.totalCellCount,
    }
  }

  if (detail.visibleCellCount <= GENE_EXPRESSION_EXACT_CELL_LIMIT) {
    return {
      kind: 'request',
      mode: 'exact',
      bbox: paddedExactBbox(detail),
      cellLimit: Math.max(1, options.totalCellCount),
      sampleStride: 1,
      sourceCellCount: detail.visibleCellCount,
    }
  }

  return {
    kind: 'request',
    mode: 'sampled',
    bbox: padBbox(detail.bbox, GENE_EXPRESSION_SAMPLE_BBOX_PADDING_RATIO),
    cellLimit: Math.max(1, options.totalCellCount),
    sampleStride: Math.max(
      1,
      Math.ceil(detail.visibleCellCount / GENE_EXPRESSION_SAMPLE_CELL_LIMIT),
    ),
    sourceCellCount: detail.visibleCellCount,
  }
}

function allCellsPlan(
  detail: GeneExpressionViewportDetail,
  options: {
    readonly slideBbox: BBox | null
    readonly totalCellCount: number
    readonly visiumHdBinSizeMicrometers?: VisiumHdBinSizeMicrometers
  },
): GeneExpressionLodPlan {
  const sourceCellCount =
    options.slideBbox === null ? detail.visibleCellCount : options.totalCellCount

  return {
    kind: 'request',
    mode: 'all-cells',
    bbox: options.slideBbox ?? detail.bbox,
    cellLimit: Math.max(1, sourceCellCount),
    sampleStride: 1,
    sourceCellCount,
    ...(options.visiumHdBinSizeMicrometers === undefined
      ? {}
      : { visiumHdBinSizeMicrometers: options.visiumHdBinSizeMicrometers }),
  }
}

// `matrix` is the AnnData expression matrix the genes are read from, when not
// /X: another matrix's values are not the same read.
export function geneExpressionRequestKey(
  baseUrl: string,
  detail: GeneExpressionViewportDetail,
  plan: Extract<GeneExpressionLodPlan, { readonly kind: 'request' }>,
  genes: readonly string[],
  matrix: string = DEFAULT_EXPRESSION_MATRIX,
): string {
  const visiumBinKey =
    plan.visiumHdBinSizeMicrometers === undefined
      ? 'bin-default'
      : `${plan.visiumHdBinSizeMicrometers}um`
  const matrixKey = matrix === DEFAULT_EXPRESSION_MATRIX ? [] : [matrix]

  if (plan.mode === 'overview-sampled' || plan.mode === 'all-cells') {
    return [
      baseUrl.replace(/\/+$/, ''),
      visiumBinKey,
      plan.mode,
      bboxKey(plan.bbox, 1),
      plan.cellLimit,
      plan.sampleStride,
      genes.join('|'),
      ...matrixKey,
    ].join(':')
  }

  // Viewport reads leave the view's position out: a pan reads again only when
  // it leaves the box read (geneExpressionReadCovers).
  const zoomBucket = plan.mode === 'sampled' ? 0.25 : 0.001
  const roundedZoom =
    Math.round(Math.round(detail.viewState.zoom / zoomBucket) * zoomBucket * 1000) / 1000

  return [
    baseUrl.replace(/\/+$/, ''),
    visiumBinKey,
    roundedZoom,
    plan.mode,
    plan.cellLimit,
    plan.sampleStride,
    genes.join('|'),
    ...matrixKey,
  ].join(':')
}

// The box an expression read covered, under its request key.
export interface GeneExpressionReadArea {
  readonly key: string
  readonly bbox: BBox
}

// True when the read made under `key` still serves the view: a whole-slide
// read whatever the view, a viewport read while its box holds the whole view.
export function geneExpressionReadCovers(
  read: GeneExpressionReadArea | null,
  key: string,
  plan: Extract<GeneExpressionLodPlan, { readonly kind: 'request' }>,
  view: BBox,
): boolean {
  if (read === null || read.key !== key) {
    return false
  }

  if (plan.mode === 'all-cells' || plan.mode === 'overview-sampled') {
    return true
  }

  return (
    read.bbox.minX <= view.minX &&
    read.bbox.maxX >= view.maxX &&
    read.bbox.minY <= view.minY &&
    read.bbox.maxY >= view.maxY
  )
}

export function geneExpressionWaitingKey(
  baseUrl: string,
  detail: GeneExpressionViewportDetail,
  genes: readonly string[],
  detailMode: GeneExpressionDetailMode,
): string {
  const [targetX = 0, targetY = 0] = detail.viewState.target

  return [
    baseUrl.replace(/\/+$/, ''),
    'waiting',
    detailMode,
    Math.round(targetX / 500) * 500,
    Math.round(targetY / 500) * 500,
    Math.round(detail.viewState.zoom * 100) / 100,
    detail.visibleCellCount,
    genes.join('|'),
  ].join(':')
}

function planVisiumHdGeneExpressionLod(
  detail: GeneExpressionViewportDetail,
  options: {
    readonly detailMode: GeneExpressionDetailMode
    readonly slideBbox: BBox | null
    readonly totalCellCount: number
  },
  activeBinSizeMicrometers: VisiumHdBinSizeMicrometers,
): GeneExpressionLodPlan {
  const lodBinSizeMicrometers = visiumHdGeneExpressionLodBinSize(
    activeBinSizeMicrometers,
    detail.viewState.zoom,
  )
  const useSlideBbox =
    options.slideBbox !== null &&
    detail.viewState.zoom <= GENE_EXPRESSION_OVERVIEW_ZOOM_MAX
  const sourceCellCount = useSlideBbox ? options.totalCellCount : detail.visibleCellCount
  const requestBbox =
    useSlideBbox && options.slideBbox !== null
      ? options.slideBbox
      : paddedExactBbox(detail)
  const mode: GeneExpressionLoadMode = useSlideBbox
    ? 'all-cells'
    : options.detailMode === 'exact-region'
      ? 'exact-region'
      : 'exact'

  return {
    kind: 'request',
    mode,
    bbox: requestBbox,
    cellLimit: Math.max(1, options.totalCellCount, sourceCellCount),
    sampleStride: 1,
    sourceCellCount,
    visiumHdBinSizeMicrometers: lodBinSizeMicrometers,
  }
}

function visiumHdGeneExpressionLodBinSize(
  activeBinSizeMicrometers: VisiumHdBinSizeMicrometers,
  zoom: number,
): VisiumHdBinSizeMicrometers {
  if (activeBinSizeMicrometers === 2) {
    return zoom >= VISIUM_HD_GENE_EXPRESSION_2UM_EXACT_ZOOM_MIN ? 2 : 16
  }

  if (
    activeBinSizeMicrometers === 8 &&
    zoom <= VISIUM_HD_GENE_EXPRESSION_8UM_LOD_ZOOM_MAX
  ) {
    return 16
  }

  return activeBinSizeMicrometers
}

// The view's box with the exact-read margin, which shrinks as the view fills
// up towards the exact limit (as the boundary layer's does).
function paddedExactBbox(detail: GeneExpressionViewportDetail): BBox {
  const areaHeadroom =
    detail.visibleCellCount > 0
      ? GENE_EXPRESSION_EXACT_CELL_LIMIT / detail.visibleCellCount
      : Infinity
  const ratio = Math.max(
    0,
    Math.min(
      GENE_EXPRESSION_EXACT_BBOX_PADDING_RATIO,
      (Math.sqrt(Math.max(1, areaHeadroom)) - 1) / 2,
    ),
  )

  return ratio === 0 ? detail.bbox : padBbox(detail.bbox, ratio)
}

function padBbox(bbox: BBox, ratio: number): BBox {
  const paddingX = (bbox.maxX - bbox.minX) * ratio
  const paddingY = (bbox.maxY - bbox.minY) * ratio

  return {
    minX: micrometers(bbox.minX - paddingX),
    maxX: micrometers(bbox.maxX + paddingX),
    minY: micrometers(bbox.minY - paddingY),
    maxY: micrometers(bbox.maxY + paddingY),
  }
}

function bboxKey(bbox: BBox, precision: number): string {
  return [
    roundTo(bbox.minX, precision),
    roundTo(bbox.maxX, precision),
    roundTo(bbox.minY, precision),
    roundTo(bbox.maxY, precision),
  ].join(',')
}

function roundTo(value: number, precision: number): number {
  return Math.round(value / precision) * precision
}
