import type { GeneValues } from '../../data/geneValues'
import type { PlotScale } from './plotStats'

// Gene against gene (plan 35-D6 to D8), worked out where the gene values
// are: in the plot worker, or on this thread without one. Every cell of the
// matrix is a point, a cell with no stored value at 0. Points are counted
// into a grid of bins, each bin taking the mean colour of its cells' first
// classes, so a million cells draw as a few thousand squares and no class
// hides another by being drawn last. The gate is a box on the genes' stored
// values, bounds included, as Cell Query's conditions are.

export interface PlotGate {
  // Stored values; an open side is -Infinity or Infinity.
  readonly xMin: number
  readonly xMax: number
  readonly yMin: number
  readonly yMax: number
}

export interface PlotScatterRequest {
  readonly x: string
  readonly y: string
  readonly scale: PlotScale
  // Bins across and down.
  readonly columns: number
  readonly rows: number
  // Each class's colour as 0xRRGGBB, by class index, and the colour of
  // cells in no class.
  readonly classColours: readonly number[]
  readonly otherColour: number
}

export interface PlotScatterRange {
  readonly low: number
  readonly high: number
}

// Cells of a group: a class, or the cells in none.
export interface PlotScatterGroup {
  readonly cells: number
  // Sums on the scale, for means.
  readonly sumX: number
  readonly sumY: number
}

export interface PlotScatterResult {
  readonly x: string
  readonly y: string
  readonly scale: PlotScale
  readonly columns: number
  readonly rows: number
  // The axes on the scale: each gene's lowest to highest value, 0 among
  // them where a cell stores nothing.
  readonly xRange: PlotScatterRange
  readonly yRange: PlotScatterRange
  // Cells per bin, the bottom row first, and each bin's mean colour as RGB.
  readonly counts: Uint32Array
  readonly colours: Uint8Array
  readonly maxCount: number
  // Cells plotted, and those left out for a value that is NaN, infinite, or
  // -1 or less on the log1p scale.
  readonly cells: number
  readonly nonFinite: number
  // Each class by index, then the cells in no class. A cell in several
  // classes counts in each.
  readonly groups: readonly PlotScatterGroup[]
}

export interface PlotGateRequest {
  readonly x: string
  readonly y: string
  readonly gate: PlotGate
}

export interface PlotGateCount {
  readonly cells: number
  // As the scatter's groups: each class, then the cells in none.
  readonly groups: readonly number[]
}

// Each matrix row's class codes: the first, NO_CLASS for none, and further
// classes of rows in several.
export interface PlotScatterClasses {
  readonly codes: Uint16Array
  readonly extraClasses: ReadonlyMap<number, readonly number[]>
  readonly classCount: number
}

export const PLOT_SCATTER_NO_CLASS = 0xffff

// A gene's value in every row: stored values, 0 elsewhere.
function denseValues(values: GeneValues, rowCount: number): Float32Array {
  const dense = new Float32Array(rowCount)
  values.rows.forEach((row, index) => {
    if (row < rowCount) dense[row] = values.values[index] ?? 0
  })
  return dense
}

export function plotScatter(
  xValues: GeneValues,
  yValues: GeneValues,
  rowCount: number,
  classes: PlotScatterClasses,
  request: PlotScatterRequest,
): PlotScatterResult {
  const columns = Math.max(1, Math.floor(request.columns))
  const rows = Math.max(1, Math.floor(request.rows))
  const transform = request.scale === 'log1p' ? Math.log1p : (value: number) => value
  const xs = denseValues(xValues, rowCount)
  const ys = denseValues(yValues, rowCount)
  const scaledX = new Float32Array(rowCount)
  const scaledY = new Float32Array(rowCount)
  const kept = new Uint8Array(rowCount)
  let xLow = Infinity
  let xHigh = -Infinity
  let yLow = Infinity
  let yHigh = -Infinity
  let nonFinite = 0

  for (let row = 0; row < rowCount; row += 1) {
    const x = transform(xs[row] ?? 0)
    const y = transform(ys[row] ?? 0)
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      nonFinite += 1
      continue
    }
    kept[row] = 1
    scaledX[row] = x
    scaledY[row] = y
    if (x < xLow) xLow = x
    if (x > xHigh) xHigh = x
    if (y < yLow) yLow = y
    if (y > yHigh) yHigh = y
  }

  const xRange = axisRange(xLow, xHigh)
  const yRange = axisRange(yLow, yHigh)
  const counts = new Uint32Array(columns * rows)
  const sums = new Float64Array(columns * rows * 3)
  const groupCount = classes.classCount + 1
  const groupCells = new Float64Array(groupCount)
  const groupSumX = new Float64Array(groupCount)
  const groupSumY = new Float64Array(groupCount)
  const colourOf = (code: number) =>
    code === PLOT_SCATTER_NO_CLASS
      ? request.otherColour
      : (request.classColours[code] ?? request.otherColour)
  const xSpan = xRange.high - xRange.low
  const ySpan = yRange.high - yRange.low
  const hasExtra = classes.extraClasses.size > 0
  let cells = 0

  for (let row = 0; row < rowCount; row += 1) {
    if (kept[row] === 0) continue
    cells += 1
    const x = scaledX[row] ?? 0
    const y = scaledY[row] ?? 0
    const column = Math.min(columns - 1, Math.floor(((x - xRange.low) / xSpan) * columns))
    const binRow = Math.min(rows - 1, Math.floor(((y - yRange.low) / ySpan) * rows))
    const bin = binRow * columns + column
    const code = classes.codes[row] ?? PLOT_SCATTER_NO_CLASS
    const colour = colourOf(code)
    counts[bin] = (counts[bin] ?? 0) + 1
    sums[bin * 3] = (sums[bin * 3] ?? 0) + ((colour >> 16) & 0xff)
    sums[bin * 3 + 1] = (sums[bin * 3 + 1] ?? 0) + ((colour >> 8) & 0xff)
    sums[bin * 3 + 2] = (sums[bin * 3 + 2] ?? 0) + (colour & 0xff)

    const first = code === PLOT_SCATTER_NO_CLASS ? classes.classCount : code
    groupCells[first] = (groupCells[first] ?? 0) + 1
    groupSumX[first] = (groupSumX[first] ?? 0) + x
    groupSumY[first] = (groupSumY[first] ?? 0) + y
    if (!hasExtra) continue
    for (const group of classes.extraClasses.get(row) ?? []) {
      groupCells[group] = (groupCells[group] ?? 0) + 1
      groupSumX[group] = (groupSumX[group] ?? 0) + x
      groupSumY[group] = (groupSumY[group] ?? 0) + y
    }
  }

  const colours = new Uint8Array(columns * rows * 3)
  let maxCount = 0
  counts.forEach((count, bin) => {
    if (count === 0) return
    if (count > maxCount) maxCount = count
    for (let channel = 0; channel < 3; channel += 1) {
      colours[bin * 3 + channel] = Math.round((sums[bin * 3 + channel] ?? 0) / count)
    }
  })

  return {
    x: request.x,
    y: request.y,
    scale: request.scale,
    columns,
    rows,
    xRange,
    yRange,
    counts,
    colours,
    maxCount,
    cells,
    nonFinite,
    groups: Array.from({ length: groupCount }, (_, index) => ({
      cells: groupCells[index] ?? 0,
      sumX: groupSumX[index] ?? 0,
      sumY: groupSumY[index] ?? 0,
    })),
  }
}

// A gene's range, widened by a half either side when every cell has one
// value, so the points sit in the middle.
function axisRange(low: number, high: number): PlotScatterRange {
  if (!Number.isFinite(low)) return { low: 0, high: 1 }
  return high > low ? { low, high } : { low: low - 0.5, high: high + 0.5 }
}

// Calls `visit` with each row inside the gate, its stored values compared
// with the bounds, which they include. A value that is NaN is in no gate.
function forEachGatedRow(
  xValues: GeneValues,
  yValues: GeneValues,
  rowCount: number,
  gate: PlotGate,
  visit: (row: number) => void,
): void {
  const xs = denseValues(xValues, rowCount)
  const ys = denseValues(yValues, rowCount)
  for (let row = 0; row < rowCount; row += 1) {
    const x = xs[row] ?? 0
    const y = ys[row] ?? 0
    if (x >= gate.xMin && x <= gate.xMax && y >= gate.yMin && y <= gate.yMax) visit(row)
  }
}

export function plotGateCount(
  xValues: GeneValues,
  yValues: GeneValues,
  rowCount: number,
  classes: PlotScatterClasses,
  gate: PlotGate,
): PlotGateCount {
  const groups = new Array<number>(classes.classCount + 1).fill(0)
  let cells = 0
  forEachGatedRow(xValues, yValues, rowCount, gate, (row) => {
    cells += 1
    const code = classes.codes[row] ?? PLOT_SCATTER_NO_CLASS
    const group = code === PLOT_SCATTER_NO_CLASS ? classes.classCount : code
    groups[group] = (groups[group] ?? 0) + 1
    for (const extra of classes.extraClasses.get(row) ?? []) {
      groups[extra] = (groups[extra] ?? 0) + 1
    }
  })
  return { cells, groups }
}

// The rows inside the gate, in row order.
export function plotGateRows(
  xValues: GeneValues,
  yValues: GeneValues,
  rowCount: number,
  gate: PlotGate,
): Uint32Array {
  const rows: number[] = []
  forEachGatedRow(xValues, yValues, rowCount, gate, (row) => {
    rows.push(row)
  })
  return Uint32Array.from(rows)
}
