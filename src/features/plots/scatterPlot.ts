import { formatCsv } from '../../utils/csv'
import type { CellQueryCondition } from '../query/cellQuery'
import { geneColumnId } from '../query/cellQueryModel'
import {
  formatCellCount,
  formatPercent,
  formatPlotNumber,
  shortenedLabelsSentence,
  truncateLabel,
  type PlotPaint,
  type PlotTable,
} from './plotModel'
import type {
  PlotGate,
  PlotGateCount,
  PlotScatterRange,
  PlotScatterResult,
} from './plotScatter'
import type { PlotScale } from './plotStats'
import type { PlotGroup } from './plotsPanelModel'
import { svgNode, type SvgChild, type SvgNode } from './svgMarkup'

// Gene against gene in the panel and in files (plan 35-D6 to D8, D11): the
// worker's bins as one image, the axes, a legend of the classes, and the
// gate's box. The bins are 2 px squares of a 280 px plot; the image is drawn
// at twice that, so a PNG export at twice the size stays sharp.

export const SCATTER_PLOT_SIZE = 280
export const SCATTER_BIN_PIXELS = 2
export const SCATTER_BINS = SCATTER_PLOT_SIZE / SCATTER_BIN_PIXELS
const IMAGE_SCALE = 2
// Grey for cells in no class shown, as the canvas fades them.
export const SCATTER_OTHER_COLOUR = '#8a8a8a'

const PAD = 12
const CHAR_WIDTH = 6.4
const SMALL_CHAR_WIDTH = 5.6
const LEGEND_ROW = 16
const SWATCH = 10
const LEGEND_LABEL_MAX_CHARS = 28
const SCATTER_CAPTION =
  "Squares: bins of cells in their classes' mean colour, more opaque with more cells."
// Fewer cells than this, and each bin is drawn half a pixel wider all round,
// so sparse points are easier to see.
const SMALL_SCATTER_CELLS = 100_000
// The opacity of a square of one cell; the fullest square is opaque.
export const BIN_MIN_OPACITY = 0.6
// Counts sit on a lattice of whole numbers, a few bins far apart: with
// fewer bins filled than these, each is drawn 6 or 4 px across.
const LATTICE_BINS = 400
const SPARSE_BINS = 2_000
const TICK_COUNT = 5

export interface ScatterPlotGroup {
  readonly label: string
  readonly color: string
  readonly cells: number
  readonly meanX: number | null
  readonly meanY: number | null
  // Cells inside the gate; null without one.
  readonly gated: number | null
  readonly other: boolean
}

export interface ScatterPlotModel {
  readonly xGene: string
  readonly yGene: string
  readonly scale: PlotScale
  // The stored values' name ("counts", "X"), and on the scale
  // ("log1p(counts)").
  readonly storedLabel: string
  readonly valueLabel: string
  readonly setLabel: string | null
  readonly xRange: PlotScatterRange
  readonly yRange: PlotScatterRange
  readonly cells: number
  // The classes, then the cells in none, each with its cells.
  readonly groups: readonly ScatterPlotGroup[]
  readonly gate: PlotGate | null
  readonly gateCells: number | null
  // The bins drawn, as a PNG data URL for the exports, as an SVG file holds
  // its image; null where no canvas can draw them.
  readonly image: string | null
  // The same PNG as a blob: URL, for the panel. The build's Content Security
  // Policy refuses data: images: its img-src has blob: but not data:.
  readonly screenImage: string | null
  // Where the plot area sits in the SVG.
  readonly area: {
    readonly left: number
    readonly top: number
    readonly size: number
  }
  readonly summary: string
  readonly description: string
}

export function scatterPlotModel({
  result,
  classes,
  storedLabel,
  setLabel,
  gate,
  gateCount,
  picture,
}: {
  readonly result: PlotScatterResult
  readonly classes: readonly Pick<PlotGroup, 'label' | 'color'>[]
  readonly storedLabel: string
  readonly setLabel: string | null
  readonly gate: PlotGate | null
  readonly gateCount: PlotGateCount | null
  readonly picture: ScatterPicture | null
}): ScatterPlotModel {
  const valueLabel = result.scale === 'log1p' ? `log1p(${storedLabel})` : storedLabel
  const groups = [
    ...classes.map((group, index) => ({ ...group, index, other: false })),
    {
      label: 'No class',
      color: SCATTER_OTHER_COLOUR,
      index: classes.length,
      other: true,
    },
  ].flatMap(({ label, color, index, other }): ScatterPlotGroup[] => {
    const sums = result.groups[index]
    const cells = sums?.cells ?? 0
    // The cells in no class are listed when there are any.
    if (other && cells === 0) return []
    return [
      {
        label,
        color,
        cells,
        meanX: cells === 0 ? null : (sums?.sumX ?? 0) / cells,
        meanY: cells === 0 ? null : (sums?.sumY ?? 0) / cells,
        gated: gateCount === null ? null : (gateCount.groups[index] ?? 0),
        other,
      },
    ]
  })
  const left = PAD + 16 + tickLabelWidth(result.yRange) + 8
  const classText =
    classes.length === 0
      ? ''
      : `, coloured by ${classes.length.toLocaleString()} ${classes.length === 1 ? 'class' : 'classes'}${setLabel === null ? '' : ` of ${setLabel}`}`

  return {
    xGene: result.x,
    yGene: result.y,
    scale: result.scale,
    storedLabel,
    valueLabel,
    setLabel,
    xRange: result.xRange,
    yRange: result.yRange,
    cells: result.cells,
    groups,
    gate,
    gateCells: gateCount?.cells ?? null,
    image: picture?.image ?? null,
    screenImage: picture?.screenImage ?? null,
    area: { left, top: PAD + 4, size: SCATTER_PLOT_SIZE },
    summary: `Scatter of ${result.y} against ${result.x}`,
    description: `${formatCellCount(result.cells)}, ${valueLabel}${classText}. Each square is a bin of cells in the mean colour of their classes, more opaque with more cells.${gateCount === null ? '' : ` ${gateSentence(gateCount.cells, result.cells)}`}${shortenedLabelsSentence(
      groups.map((group) => group.label),
      LEGEND_LABEL_MAX_CHARS,
    )}`,
  }
}

// "1,234 of 56,789 cells in the gate (2.2%).".
export function gateSentence(gated: number, total: number, noun = 'cells'): string {
  const share = total === 0 ? 0 : (gated / total) * 100
  return `${gated.toLocaleString()} of ${total.toLocaleString()} ${noun} in the gate (${formatPercent(share)}).`
}

function tickLabelWidth(range: PlotScatterRange): number {
  const labels = scatterTicks(range).map(formatPlotNumber)
  return Math.max(1, ...labels.map((label) => label.length)) * SMALL_CHAR_WIDTH
}

// Up to about five round values within the range.
export function scatterTicks(range: PlotScatterRange): readonly number[] {
  const span = range.high - range.low
  if (!(span > 0)) return [range.low]
  const rough = span / TICK_COUNT
  const power = 10 ** Math.floor(Math.log10(rough))
  const step =
    [1, 2, 5, 10]
      .map((factor) => factor * power)
      .find((candidate) => candidate >= rough) ?? 10 * power
  const ticks: number[] = []
  for (let tick = Math.ceil(range.low / step) * step; tick <= range.high + step * 1e-9;) {
    // Rounded to the step, so 0.30000000000000004 reads 0.3.
    ticks.push(Number(tick.toPrecision(12)))
    tick += step
  }
  return ticks
}

// A value on the scale to its place along the plot, 0 to 1.
function share(value: number, range: PlotScatterRange): number {
  return (value - range.low) / (range.high - range.low)
}

export function scaledValue(stored: number, scale: PlotScale): number {
  return scale === 'log1p' ? Math.log1p(stored) : stored
}

export function storedValue(scaled: number, scale: PlotScale): number {
  return scale === 'log1p' ? Math.expm1(scaled) : scaled
}

// The gate's box in the plot area's pixels, clamped to it; open sides at
// its edges.
export function gateBox(
  model: Pick<ScatterPlotModel, 'gate' | 'scale' | 'xRange' | 'yRange' | 'area'>,
): {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
} | null {
  const { gate, area } = model
  if (gate === null) return null
  const along = (stored: number, range: PlotScatterRange) =>
    Math.min(
      1,
      Math.max(
        0,
        stored === -Infinity
          ? 0
          : stored === Infinity
            ? 1
            : share(scaledValue(stored, model.scale), range),
      ),
    )
  const x0 = along(gate.xMin, model.xRange) * area.size
  const x1 = along(gate.xMax, model.xRange) * area.size
  const y0 = (1 - along(gate.yMax, model.yRange)) * area.size
  const y1 = (1 - along(gate.yMin, model.yRange)) * area.size
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
}

// A box dragged over the plot area, in its pixels, as a gate on the stored
// values. A side at or past the area's edge is left open (35-D8).
export function gateFromBox(
  model: Pick<ScatterPlotModel, 'scale' | 'xRange' | 'yRange' | 'area'>,
  box: {
    readonly x0: number
    readonly y0: number
    readonly x1: number
    readonly y1: number
  },
): PlotGate {
  const { size } = model.area
  const edge = 2
  const left = Math.min(box.x0, box.x1)
  const right = Math.max(box.x0, box.x1)
  const top = Math.min(box.y0, box.y1)
  const bottom = Math.max(box.y0, box.y1)
  const xAt = (pixel: number) =>
    storedValue(
      model.xRange.low + (pixel / size) * (model.xRange.high - model.xRange.low),
      model.scale,
    )
  const yAt = (pixel: number) =>
    storedValue(
      model.yRange.low + (1 - pixel / size) * (model.yRange.high - model.yRange.low),
      model.scale,
    )
  return {
    xMin: left <= edge ? -Infinity : roundBound(xAt(left)),
    xMax: right >= size - edge ? Infinity : roundBound(xAt(right)),
    yMin: bottom >= size - edge ? -Infinity : roundBound(yAt(bottom)),
    yMax: top <= edge ? Infinity : roundBound(yAt(top)),
  }
}

// A gate with every side open holds every cell: no gate.
export function isOpenGate(gate: PlotGate): boolean {
  return (
    gate.xMin === -Infinity &&
    gate.xMax === Infinity &&
    gate.yMin === -Infinity &&
    gate.yMax === Infinity
  )
}

// The gate as Cell Query conditions on the two genes (35-D9): between both
// bounds, or at least or at most where a side is open; none on a gene whose
// sides are both open.
export function gateConditions(
  gate: PlotGate,
  xGene: string,
  yGene: string,
): readonly CellQueryCondition[] {
  const condition = (gene: string, min: number, max: number): CellQueryCondition[] => {
    const columnId = geneColumnId(gene)
    if (min === -Infinity && max === Infinity) return []
    if (min === -Infinity) {
      return [{ kind: 'number', columnId, operator: 'at-most', min, max }]
    }
    if (max === Infinity) {
      return [{ kind: 'number', columnId, operator: 'at-least', min, max }]
    }
    return [{ kind: 'number', columnId, operator: 'between', min, max }]
  }
  return [
    ...condition(xGene, gate.xMin, gate.xMax),
    ...condition(yGene, gate.yMin, gate.yMax),
  ]
}

// Three significant digits: a drag places a bound no finer than a pixel.
function roundBound(value: number): number {
  return Number(value.toPrecision(3))
}

export function scatterSvg(
  model: ScatterPlotModel,
  paint: PlotPaint,
  idPrefix: string,
): SvgNode {
  const { left, top, size } = model.area
  const right = left + size
  const bottom = top + size
  const legendLeft = right + 20
  const legendLabels = model.groups.map((group) =>
    truncateLabel(group.label, LEGEND_LABEL_MAX_CHARS),
  )
  const legendWidth =
    SWATCH + 6 + Math.max(4, ...legendLabels.map((label) => label.length)) * CHAR_WIDTH
  const legendTitle = model.setLabel ?? 'Classes'
  const legendBottom = top + 14 + model.groups.length * LEGEND_ROW
  const xTitle = `${model.xGene}, ${model.valueLabel}`
  const yTitle = `${model.yGene}, ${model.valueLabel}`
  const captionTop = Math.max(bottom + 46, legendBottom + 12)
  const width = Math.ceil(
    Math.max(
      legendLeft + Math.max(legendWidth, legendTitle.length * CHAR_WIDTH) + PAD,
      left + xTitle.length * CHAR_WIDTH + PAD,
      PAD * 2 + SCATTER_CAPTION.length * SMALL_CHAR_WIDTH,
    ),
  )
  const height = Math.ceil(captionTop + PAD)
  const titleId = `${idPrefix}-title`
  const descId = `${idPrefix}-desc`
  const xAt = (value: number) => left + share(value, model.xRange) * size
  const yAt = (value: number) => bottom - share(value, model.yRange) * size
  const box = gateBox(model)

  const axes: SvgChild[] = [
    svgNode('line', { ...paint.axis, x1: left - 3, x2: left - 3, y1: top, y2: bottom }),
    svgNode('line', {
      ...paint.axis,
      x1: left,
      x2: right,
      y1: bottom + 3,
      y2: bottom + 3,
    }),
    ...scatterTicks(model.xRange).map((tick) =>
      svgNode(
        'text',
        {
          ...paint.muted,
          x: xAt(tick),
          y: bottom + 15,
          'text-anchor': 'middle',
          'font-size': 11,
        },
        [formatPlotNumber(tick)],
      ),
    ),
    ...scatterTicks(model.yRange).map((tick) =>
      svgNode(
        'text',
        {
          ...paint.muted,
          x: left - 6,
          y: yAt(tick) + 3,
          'text-anchor': 'end',
          'font-size': 11,
        },
        [formatPlotNumber(tick)],
      ),
    ),
    svgNode(
      'text',
      { ...paint.text, x: left + size / 2, y: bottom + 32, 'text-anchor': 'middle' },
      [xTitle],
    ),
    svgNode(
      'text',
      {
        ...paint.text,
        transform: `translate(${PAD + 8} ${top + size / 2}) rotate(-90)`,
        'text-anchor': 'middle',
      },
      [yTitle],
    ),
  ]

  const legend: SvgChild[] = [
    svgNode('text', { ...paint.text, x: legendLeft, y: top + 4 }, [legendTitle]),
    ...model.groups.map((group, index) => {
      const rowTop = top + 12 + index * LEGEND_ROW
      return svgNode('g', {}, [
        svgNode('title', {}, [`${group.label}: ${formatCellCount(group.cells)}`]),
        svgNode('rect', {
          x: legendLeft,
          y: rowTop,
          width: SWATCH,
          height: SWATCH,
          rx: 2,
          fill: group.color,
        }),
        svgNode('text', { ...paint.text, x: legendLeft + SWATCH + 6, y: rowTop + 9 }, [
          legendLabels[index] ?? '',
        ]),
      ])
    }),
  ]

  return svgNode(
    'svg',
    {
      ...paint.root,
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-labelledby': `${titleId} ${descId}`,
      'font-size': 11,
    },
    [
      svgNode('title', { id: titleId }, [model.summary]),
      svgNode('desc', { id: descId }, [model.description]),
      ...(paint.background === null
        ? []
        : [svgNode('rect', { x: 0, y: 0, width, height, fill: paint.background })]),
      ...(model.image === null
        ? []
        : [
            svgNode('image', {
              href: model.image,
              x: left,
              y: top,
              width: size,
              height: size,
              preserveAspectRatio: 'none',
            }),
          ]),
      svgNode('g', {}, axes),
      ...(box === null
        ? []
        : [
            svgNode('rect', {
              ...paint.outlineCasing,
              x: left + box.x,
              y: top + box.y,
              width: box.width,
              height: box.height,
              'stroke-width': 3.5,
            }),
            svgNode('rect', {
              ...paint.outline,
              x: left + box.x,
              y: top + box.y,
              width: box.width,
              height: box.height,
              'stroke-width': 1.5,
            }),
          ]),
      svgNode('g', {}, legend),
      svgNode('text', { ...paint.muted, x: PAD, y: captionTop, 'font-size': 11 }, [
        SCATTER_CAPTION,
      ]),
    ],
  )
}

// The bins drawn once, in two forms (useScatterPicture).
export interface ScatterPicture {
  // A PNG data URL, for the exports.
  readonly image: string
  // The same PNG as a blob: URL, for the panel.
  readonly screenImage: string
}

// The bins on a canvas twice the plot's size, the bottom row last; null
// where no canvas can draw.
export function scatterCanvas(result: PlotScatterResult): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const binPixels = SCATTER_BIN_PIXELS * IMAGE_SCALE
  const canvas = document.createElement('canvas')
  let context: CanvasRenderingContext2D | null
  try {
    canvas.width = result.columns * binPixels
    canvas.height = result.rows * binPixels
    context = canvas.getContext('2d')
  } catch {
    return null
  }
  if (context === null) return null

  let filled = 0
  for (const count of result.counts) if (count > 0) filled += 1
  // In the image's pixels, twice the plot's.
  const grow =
    filled <= LATTICE_BINS
      ? 4
      : filled <= SPARSE_BINS
        ? 2
        : result.cells < SMALL_SCATTER_CELLS
          ? 1
          : 0
  const maxLog = Math.log1p(result.maxCount)
  for (let binRow = 0; binRow < result.rows; binRow += 1) {
    for (let column = 0; column < result.columns; column += 1) {
      const bin = binRow * result.columns + column
      const count = result.counts[bin] ?? 0
      if (count === 0) continue
      // A square of one cell at 60 % opacity, so that faint squares still
      // read on the panel (a11y-ui review ISS-123: 2.0 to 5.8:1 for the
      // default classes on the dark panel, where 30 % gave 1.3 to 2.3).
      const alpha = BIN_MIN_OPACITY + ((1 - BIN_MIN_OPACITY) * Math.log1p(count)) / maxLog
      const red = result.colours[bin * 3] ?? 0
      const green = result.colours[bin * 3 + 1] ?? 0
      const blue = result.colours[bin * 3 + 2] ?? 0
      context.fillStyle = `rgba(${red.toString()}, ${green.toString()}, ${blue.toString()}, ${alpha.toFixed(3)})`
      context.fillRect(
        column * binPixels - grow,
        (result.rows - 1 - binRow) * binPixels - grow,
        binPixels + 2 * grow,
        binPixels + 2 * grow,
      )
    }
  }
  return canvas
}

// A class colour, `#rrggbb`, as 0xRRGGBB; grey when it is not one.
export function colourNumber(colour: string): number {
  const hex = colour.trim().replace(/^#/, '')
  return /^[\da-f]{6}$/i.test(hex) ? Number.parseInt(hex, 16) : 0x8a8a8a
}

// The plot's numbers (35-D11): each class's cells, their means on the scale
// and how many are in the gate.
export function scatterTable(model: ScatterPlotModel): PlotTable {
  const gated = model.gate !== null
  return {
    caption: `${model.summary}: each group's cells and means, ${model.valueLabel}`,
    columns: [
      'Cells',
      `Mean ${model.xGene}`,
      `Mean ${model.yGene}`,
      ...(gated ? ['In the gate'] : []),
    ],
    rows: [
      ...model.groups.map((group, index) => ({
        key: `${index}:${group.label}`,
        group: group.label,
        values: [
          group.cells.toLocaleString(),
          group.meanX === null ? '' : formatPlotNumber(group.meanX),
          group.meanY === null ? '' : formatPlotNumber(group.meanY),
          ...(gated ? [(group.gated ?? 0).toLocaleString()] : []),
        ],
      })),
      {
        key: 'all',
        group: 'All cells',
        values: [
          model.cells.toLocaleString(),
          '',
          '',
          ...(gated ? [(model.gateCells ?? 0).toLocaleString()] : []),
        ],
      },
    ],
  }
}

export function scatterCsv(model: ScatterPlotModel): string {
  const gated = model.gate !== null
  const number = (value: number | null) =>
    value === null ? '' : String(Number(value.toPrecision(6)))
  const bound = (value: number | undefined) =>
    value === undefined || !Number.isFinite(value) ? '' : String(value)
  const rows: string[][] = [
    [
      'set',
      'group',
      'values',
      'cells',
      `mean_${model.xGene}`,
      `mean_${model.yGene}`,
      ...(gated
        ? [
            'cells_in_gate',
            `gate_${model.xGene}_min`,
            `gate_${model.xGene}_max`,
            `gate_${model.yGene}_min`,
            `gate_${model.yGene}_max`,
          ]
        : []),
    ],
  ]
  const gateBounds = [
    bound(model.gate?.xMin),
    bound(model.gate?.xMax),
    bound(model.gate?.yMin),
    bound(model.gate?.yMax),
  ]
  for (const group of model.groups) {
    rows.push([
      group.other ? '' : (model.setLabel ?? ''),
      group.label,
      model.valueLabel,
      String(group.cells),
      number(group.meanX),
      number(group.meanY),
      ...(gated ? [String(group.gated ?? 0), ...gateBounds] : []),
    ])
  }
  return `${formatCsv(rows)}\n`
}
