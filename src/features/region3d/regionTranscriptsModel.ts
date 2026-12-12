import type { Color, OrbitViewState } from '@deck.gl/core'
import { fittedVolumeViewState } from '../../components/volumeViewerModel'
import type { DataPoint } from '../../data/coords'
import { roiSelectionContains, type RoiSelection } from '../../data/roiSelection'
import type { TranscriptPoint } from '../../data/transcriptOverlay'
import type { SpatialElement } from '../../datasets/spatialDataset'
import { ANNOTATION_DEFAULT_PALETTE } from '../../rendering/annotationPalette'
import { normalizeLayerOpacity } from '../../rendering/layerOpacity'

// A selection's transcripts in 3D (plan 36): where they are drawn, their
// colours, the cells' outlines, and what the view says about them.
//
// The view is centred on the selection's box. A point at (x, y, z) in the
// dataset is drawn at (x - centre x, -(y - centre y), z - middle z): y runs
// down the screen as in 2D (the 3D views' frame, orbitAxesModel.ts), and the
// Depth control scales z about the middle of the transcripts' z range.

export type RegionColorBy = 'gene' | 'cell'

export interface RegionFrame {
  // The selection box's centre and size.
  readonly centerX: number
  readonly centerY: number
  readonly width: number
  readonly height: number
  // The transcripts' z range; 0 to 0 when none has a z.
  readonly zMin: number
  readonly zMax: number
}

export function regionFrame(
  selection: RoiSelection,
  points: readonly TranscriptPoint[],
): RegionFrame {
  const { minX, maxX, minY, maxY } = selection.bbox
  let zMin = Number.POSITIVE_INFINITY
  let zMax = Number.NEGATIVE_INFINITY

  for (const point of points) {
    const z = point.zLocation

    if (z !== undefined && Number.isFinite(z)) {
      zMin = Math.min(zMin, z)
      zMax = Math.max(zMax, z)
    }
  }

  return {
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    width: Math.abs(maxX - minX),
    height: Math.abs(maxY - minY),
    zMin: zMin <= zMax ? zMin : 0,
    zMax: zMin <= zMax ? zMax : 0,
  }
}

// Depth: powers of two from a quarter to 16 times, as the image's 3D view.
export const MIN_REGION_DEPTH_SCALE_LOG2 = -2
export const MAX_REGION_DEPTH_SCALE_LOG2 = 4
// The z span opens about a quarter as deep as the region is wide: a section
// is a few micrometres deep, so at true depth its transcripts lie flat.
const OPENING_DEPTH_FRACTION = 0.25

export function openingRegionDepthScaleLog2(frame: RegionFrame): number {
  const depth = frame.zMax - frame.zMin
  if (!(depth > 0)) return 0

  const wanted = (Math.max(frame.width, frame.height) * OPENING_DEPTH_FRACTION) / depth
  if (!(wanted > 1)) return 0

  return Math.min(MAX_REGION_DEPTH_SCALE_LOG2, Math.round(Math.log2(wanted)))
}

// The box the view fits at Depth ×1: x by y by z.
export function regionExtent(
  frame: RegionFrame,
  depthScale: number,
): readonly [number, number, number] {
  return [
    Math.max(frame.width, 1),
    Math.max(frame.height, 1),
    (frame.zMax - frame.zMin) * depthScale,
  ]
}

// The first view: tilted and fitted as the image's 3D view opens, in the
// part of the canvas right of `leftInset` pixels (the Selection card), so
// the region is not under the card.
export function fittedRegionViewState(
  extent: readonly [number, number, number],
  size: { readonly width: number; readonly height: number },
  leftInset: number,
): OrbitViewState {
  const inset = Math.max(0, Math.min(leftInset, size.width / 2))
  const fitted = fittedVolumeViewState(extent, {
    width: size.width - inset,
    height: size.height,
  })

  if (inset === 0) return fitted

  // The camera looks at a point left of the region's centre, which then
  // shows half the inset right of the canvas's. The screen's right is
  // (cos, 0, sin) of the orbit angle in the world (orbitAxesModel.ts).
  const shift = inset / 2 / 2 ** (fitted.zoom as number)
  const orbit = ((fitted.rotationOrbit ?? 0) * Math.PI) / 180

  return {
    ...fitted,
    target: [-shift * Math.cos(orbit), 0, -shift * Math.sin(orbit)],
  }
}

function middleZ(frame: RegionFrame): number {
  return (frame.zMin + frame.zMax) / 2
}

// The cells in view: each one a slot, with its transcripts counted.
export interface RegionCells {
  // Sorted, so that the same region colours its cells the same way each
  // time it is read.
  readonly ids: readonly string[]
  readonly slotById: ReadonlyMap<string, number>
  // Each transcript's cell slot, or -1 when it has no cell.
  readonly transcriptCell: Int32Array
  readonly transcriptCounts: Uint32Array
  readonly unassignedCount: number
}

// The cells the transcripts are assigned to, and those that only have an
// outline in view.
export function regionCells(
  points: readonly TranscriptPoint[],
  outlineIds: readonly string[] = [],
): RegionCells {
  const idSet = new Set<string>(outlineIds)

  for (const point of points) {
    if (point.cellId !== null) idSet.add(point.cellId)
  }

  const ids = [...idSet].sort()
  const slotById = new Map(ids.map((id, slot) => [id, slot]))
  const transcriptCell = new Int32Array(points.length)
  const transcriptCounts = new Uint32Array(ids.length)
  let unassignedCount = 0

  points.forEach((point, index) => {
    const slot = point.cellId === null ? undefined : slotById.get(point.cellId)

    if (slot === undefined) {
      transcriptCell[index] = -1
      unassignedCount += 1
    } else {
      transcriptCell[index] = slot
      transcriptCounts[slot] = (transcriptCounts[slot] ?? 0) + 1
    }
  })

  return { ids, slotById, transcriptCell, transcriptCounts, unassignedCount }
}

// Categorical colours for cells: the first twenty of the annotation palette
// (tab20), without its greys, which mark the unassigned transcripts.
export const REGION_CELL_PALETTE: readonly Color[] = ANNOTATION_DEFAULT_PALETTE.slice(
  0,
  20,
)
  .filter((hex) => hex !== '#7f7f7f' && hex !== '#c7c7c7')
  .map(hexColor)
export const UNASSIGNED_COLOR: Color = [150, 150, 150]
const GENE_MODE_OUTLINE_COLOR: Color = [210, 214, 220]

function hexColor(hex: string): Color {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

// The key to the cells' colours, most transcripts first, up to `limit`
// cells, so a colour can be read as a cell ID (a11y-ui review ISS-109).
export const REGION_CELL_KEY_LIMIT = 200

export interface RegionCellKey {
  readonly items: readonly {
    readonly id: string
    readonly color: Color
    readonly transcripts: number
  }[]
  // The cells left out past the limit.
  readonly more: number
}

export function regionCellKey(
  cells: RegionCells,
  cellPalette: Uint8Array,
  limit = REGION_CELL_KEY_LIMIT,
): RegionCellKey {
  const slots = cells.ids.map((_, slot) => slot)
  slots.sort(
    (a, b) =>
      (cells.transcriptCounts[b] ?? 0) - (cells.transcriptCounts[a] ?? 0) || a - b,
  )

  return {
    items: slots.slice(0, limit).map((slot) => ({
      id: cells.ids[slot] ?? '',
      color: REGION_CELL_PALETTE[cellPalette[slot] ?? 0] ?? UNASSIGNED_COLOR,
      transcripts: cells.transcriptCounts[slot] ?? 0,
    })),
    more: Math.max(0, slots.length - limit),
  }
}

// Each cell's colour, as palette indices: one that none of its neighbours
// has where the palette allows, starting from a place given by the cell's ID
// so that colours do not run in order across the region. Neighbours are
// cells whose boxes (their outline's, else their transcripts') come within
// `gap` of each other.
export function regionCellPaletteIndices(
  cells: RegionCells,
  boxes: Float64Array,
  paletteSize: number = REGION_CELL_PALETTE.length,
  gap = 2,
): Uint8Array {
  const count = cells.ids.length
  const indices = new Uint8Array(count)
  const neighbours = neighbourLists(boxes, count, gap)

  for (let slot = 0; slot < count; slot += 1) {
    const used = new Set<number>()

    for (const other of neighbours[slot] ?? []) {
      if (other < slot) used.add(indices[other] ?? 0)
    }

    const start = idHash(cells.ids[slot] ?? '') % paletteSize
    let chosen = start

    for (let step = 0; step < paletteSize; step += 1) {
      const candidate = (start + step) % paletteSize

      if (!used.has(candidate)) {
        chosen = candidate
        break
      }
    }

    indices[slot] = chosen
  }

  return indices
}

function idHash(id: string): number {
  let hash = 2166136261

  for (let index = 0; index < id.length; index += 1) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619) >>> 0
  }

  return hash
}

// The cells whose boxes come within `gap` of each other, by sweeping the
// boxes in order of their left edge.
function neighbourLists(
  boxes: Float64Array,
  count: number,
  gap: number,
): readonly number[][] {
  const lists: number[][] = Array.from({ length: count }, () => [])
  const order = Array.from({ length: count }, (_, slot) => slot)
    .filter((slot) => Number.isFinite(boxes[slot * 4] ?? Number.NaN))
    .sort((a, b) => (boxes[a * 4] ?? 0) - (boxes[b * 4] ?? 0))

  for (let i = 0; i < order.length; i += 1) {
    const a = order[i] ?? 0
    const aMaxX = (boxes[a * 4 + 2] ?? 0) + gap

    for (let j = i + 1; j < order.length; j += 1) {
      const b = order[j] ?? 0
      if ((boxes[b * 4] ?? 0) > aMaxX) break

      const apart =
        (boxes[b * 4 + 1] ?? 0) > (boxes[a * 4 + 3] ?? 0) + gap ||
        (boxes[a * 4 + 1] ?? 0) > (boxes[b * 4 + 3] ?? 0) + gap

      if (!apart) {
        lists[a]?.push(b)
        lists[b]?.push(a)
      }
    }
  }

  return lists
}

// Each cell's box as minX, minY, maxX, maxY: its outline's where it has one,
// else its transcripts'. A cell with neither is NaN.
export function regionCellBoxes(
  cells: RegionCells,
  points: readonly TranscriptPoint[],
  outlines: readonly RegionOutline[],
): Float64Array {
  const boxes = new Float64Array(cells.ids.length * 4).fill(Number.NaN)
  const outlined = new Uint8Array(cells.ids.length)

  for (const outline of outlines) {
    outlined[outline.cell] = 1
    extendBox(boxes, outline.cell, outline.ring)
  }

  points.forEach((point, index) => {
    const slot = cells.transcriptCell[index] ?? -1
    if (slot < 0 || outlined[slot] === 1) return
    extendBox(boxes, slot, [point.position])
  })

  return boxes
}

function extendBox(boxes: Float64Array, slot: number, ring: readonly DataPoint[]): void {
  for (const vertex of ring) {
    const at = slot * 4
    const minX = boxes[at] ?? Number.NaN

    if (Number.isNaN(minX)) {
      boxes[at] = vertex.x
      boxes[at + 1] = vertex.y
      boxes[at + 2] = vertex.x
      boxes[at + 3] = vertex.y
      continue
    }

    boxes[at] = Math.min(minX, vertex.x)
    boxes[at + 1] = Math.min(boxes[at + 1] ?? vertex.y, vertex.y)
    boxes[at + 2] = Math.max(boxes[at + 2] ?? vertex.x, vertex.x)
    boxes[at + 3] = Math.max(boxes[at + 3] ?? vertex.y, vertex.y)
  }
}

// A cell outline drawn in the view: its outer ring in the dataset's
// coordinates, and its cell's slot.
export interface RegionOutline {
  readonly cellId: string
  readonly cell: number
  readonly ring: readonly DataPoint[]
}

// The outer rings of the outlines read for the selection's box, for the cells
// that hold a transcript in view or whose outline lies in the selection.
export function regionOutlineRings(
  elements: readonly SpatialElement[],
  selection: RoiSelection,
  points: readonly TranscriptPoint[],
): readonly { readonly cellId: string; readonly ring: readonly DataPoint[] }[] {
  const assigned = new Set<string>()

  for (const point of points) {
    if (point.cellId !== null) assigned.add(point.cellId)
  }

  return elements.flatMap((element) => {
    if (element.geometry.kind !== 'polygon') return []
    if (element.metadata?.segmentation?.kind === 'nucleus') return []

    const ring = element.geometry.rings[0]
    if (ring === undefined || ring.length < 3) return []

    const cellId = String(element.id)
    const kept =
      assigned.has(cellId) ||
      ring.some((vertex) => roiSelectionContains(selection, vertex))

    return kept ? [{ cellId, ring }] : []
  })
}

// The outer rings of the nuclei read for the selection's box, for the cells in
// view: a nucleus whose source names no cell, or names one not in view, is
// left out.
export function regionNucleusRings(
  elements: readonly SpatialElement[],
  cells: RegionCells,
): readonly { readonly cellId: string; readonly ring: readonly DataPoint[] }[] {
  return elements.flatMap((element) => {
    const segmentation = element.metadata?.segmentation
    if (element.geometry.kind !== 'polygon' || segmentation?.kind !== 'nucleus') return []

    const cellId = segmentation.cellId
    const ring = element.geometry.rings[0]
    if (cellId === undefined || !cells.slotById.has(cellId)) return []
    if (ring === undefined || ring.length < 3) return []

    return [{ cellId, ring }]
  })
}

// The outlines with their cells' slots.
export function regionOutlines(
  rings: readonly { readonly cellId: string; readonly ring: readonly DataPoint[] }[],
  cells: RegionCells,
): readonly RegionOutline[] {
  return rings.flatMap(({ cellId, ring }) => {
    const cell = cells.slotById.get(cellId)
    return cell === undefined ? [] : [{ cellId, cell, ring }]
  })
}

// How the transcripts are coloured and which are drawn.
export interface RegionStyle {
  readonly colorBy: RegionColorBy
  // Palette index per cell slot (regionCellPaletteIndices).
  readonly cellPalette: Uint8Array
  // The 2D view's colour for a gene.
  readonly geneColor: (featureName: string) => Color
  // Genes hidden in the 2D view's legend.
  readonly hiddenGenes: ReadonlySet<string>
  readonly showUnassigned: boolean
  // The focused cell's slot, or null.
  readonly focus: number | null
  // The Transcripts section's opacity, 0 to 1.
  readonly opacity: number
}

// Points as binary layer data, at Depth ×1.
export interface RegionPoints {
  readonly length: number
  readonly positions: Float32Array
  readonly colors: Uint8Array
  // Each point's transcript, by index into the transcripts read.
  readonly index: Uint32Array
}

// The transcripts to draw: those of the focused cell (or every one shown,
// with no focus) in front, and the rest faintly behind them.
export interface RegionTranscriptLayers {
  readonly front: RegionPoints
  readonly faint: RegionPoints
}

// How faint the transcripts outside the focused cell are.
const FAINT_ALPHA = 0.12
// Unassigned transcripts are dimmer than the cells' in Cell colours.
const UNASSIGNED_ALPHA = 0.55

export function packRegionTranscripts(
  points: readonly TranscriptPoint[],
  cells: RegionCells,
  frame: RegionFrame,
  style: RegionStyle,
): RegionTranscriptLayers {
  const front: number[] = []
  const faint: number[] = []

  points.forEach((point, index) => {
    const cell = cells.transcriptCell[index] ?? -1

    if (style.hiddenGenes.has(point.featureName)) return
    if (cell < 0 && !style.showUnassigned) return

    if (style.focus === null || cell === style.focus) {
      front.push(index)
    } else {
      faint.push(index)
    }
  })

  return {
    front: packPoints(points, front, cells, frame, style, 1),
    faint: packPoints(points, faint, cells, frame, style, FAINT_ALPHA),
  }
}

function packPoints(
  points: readonly TranscriptPoint[],
  drawn: readonly number[],
  cells: RegionCells,
  frame: RegionFrame,
  style: RegionStyle,
  alphaScale: number,
): RegionPoints {
  const length = drawn.length
  const positions = new Float32Array(length * 3)
  const colors = new Uint8Array(length * 4)
  const index = Uint32Array.from(drawn)
  const opacity = normalizeLayerOpacity(style.opacity) * alphaScale
  const zMiddle = middleZ(frame)
  const geneColors = new Map<string, Color>()

  for (let at = 0; at < length; at += 1) {
    const pointIndex = drawn[at] ?? 0
    const point = points[pointIndex]
    if (point === undefined) continue

    const z = point.zLocation
    positions[at * 3] = point.position.x - frame.centerX
    positions[at * 3 + 1] = -(point.position.y - frame.centerY)
    positions[at * 3 + 2] = z !== undefined && Number.isFinite(z) ? z - zMiddle : 0

    const cell = cells.transcriptCell[pointIndex] ?? -1
    let color: Color
    let alpha = 255

    if (style.colorBy === 'cell') {
      color =
        cell < 0
          ? UNASSIGNED_COLOR
          : (REGION_CELL_PALETTE[style.cellPalette[cell] ?? 0] ?? UNASSIGNED_COLOR)
      if (cell < 0) alpha *= UNASSIGNED_ALPHA
    } else {
      let geneColor = geneColors.get(point.featureName)

      if (geneColor === undefined) {
        geneColor = style.geneColor(point.featureName)
        geneColors.set(point.featureName, geneColor)
      }

      color = geneColor
      alpha = color[3] ?? 255
    }

    colors[at * 4] = color[0] ?? 0
    colors[at * 4 + 1] = color[1] ?? 0
    colors[at * 4 + 2] = color[2] ?? 0
    colors[at * 4 + 3] = Math.round(alpha * opacity)
  }

  return { length, positions, colors, index }
}

// An outline as the view draws it: a closed path at one depth.
export interface RegionOutlinePath {
  // The outline's index in the outlines given.
  readonly outline: number
  readonly path: Float32Array
  readonly color: Color
}

const OUTLINE_ALPHA = 220
// The 2D view's nucleus outline colour (useViewerLayerData), in either
// colouring, so a nucleus is told from its cell as it is in 2D.
export const NUCLEUS_OUTLINE_COLOR: Color = [128, 188, 255]

// Each outline as rings at the bottom and the top of the transcripts' z
// range, so a cell reads as a column; one ring when the range is flat. In
// Cell colours each is its cell's colour, else light grey; with a cell
// focused the others are faint.
export function regionOutlinePaths(
  outlines: readonly RegionOutline[],
  frame: RegionFrame,
  style: Pick<RegionStyle, 'colorBy' | 'cellPalette' | 'focus'>,
): { readonly front: RegionOutlinePath[]; readonly faint: RegionOutlinePath[] } {
  return outlineColumns(outlines, frame, style.focus, (outline) =>
    style.colorBy === 'cell'
      ? (REGION_CELL_PALETTE[style.cellPalette[outline.cell] ?? 0] ?? UNASSIGNED_COLOR)
      : GENE_MODE_OUTLINE_COLOR,
  )
}

// Each nucleus as its cell's outline is drawn, a column over the
// transcripts' z range (the source's nuclei, like its cells, have no depth),
// in the nucleus colour; the nuclei of cells not focused are faint.
export function regionNucleusPaths(
  nuclei: readonly RegionOutline[],
  frame: RegionFrame,
  style: Pick<RegionStyle, 'focus'>,
): { readonly front: RegionOutlinePath[]; readonly faint: RegionOutlinePath[] } {
  return outlineColumns(nuclei, frame, style.focus, () => NUCLEUS_OUTLINE_COLOR)
}

function outlineColumns(
  outlines: readonly RegionOutline[],
  frame: RegionFrame,
  focus: number | null,
  colorOf: (outline: RegionOutline) => Color,
): { readonly front: RegionOutlinePath[]; readonly faint: RegionOutlinePath[] } {
  const zMiddle = middleZ(frame)
  const depths =
    frame.zMax > frame.zMin ? [frame.zMin - zMiddle, frame.zMax - zMiddle] : [0]
  const front: RegionOutlinePath[] = []
  const faint: RegionOutlinePath[] = []

  outlines.forEach((outline, index) => {
    const base = colorOf(outline)
    const focused = focus === null || focus === outline.cell
    const color: Color = [
      base[0] ?? 0,
      base[1] ?? 0,
      base[2] ?? 0,
      Math.round(OUTLINE_ALPHA * (focused ? 1 : FAINT_ALPHA * 2)),
    ]

    for (const depth of depths) {
      const path = closedRing(outline.ring, frame, depth)
      ;(focused ? front : faint).push({ outline: index, path, color })
    }
  })

  return { front, faint }
}

function closedRing(
  ring: readonly DataPoint[],
  frame: RegionFrame,
  depth: number,
): Float32Array {
  const first = ring[0]
  const last = ring[ring.length - 1]
  const closes =
    first !== undefined && last !== undefined && first.x === last.x && first.y === last.y
  const count = closes ? ring.length : ring.length + 1
  const path = new Float32Array(count * 3)

  for (let at = 0; at < count; at += 1) {
    const vertex = ring[at % ring.length]
    if (vertex === undefined) continue
    path[at * 3] = vertex.x - frame.centerX
    path[at * 3 + 1] = -(vertex.y - frame.centerY)
    path[at * 3 + 2] = depth
  }

  return path
}

// How many of a cell's transcripts in view its source marks as over its
// nucleus (overlaps_nucleus), or null when none of them carries the mark.
export function regionNucleusOverlapCount(
  points: readonly TranscriptPoint[],
  cells: RegionCells,
  cell: number,
): number | null {
  let marked = 0
  let overlapping = 0

  points.forEach((point, index) => {
    if (cells.transcriptCell[index] !== cell || point.overlapsNucleus === undefined) {
      return
    }
    marked += 1
    if (point.overlapsNucleus) overlapping += 1
  })

  return marked === 0 ? null : overlapping
}

// The genes drawn, most transcripts first, each with its colour.
export function regionGeneLegend(
  points: readonly TranscriptPoint[],
  style: Pick<RegionStyle, 'geneColor' | 'hiddenGenes'>,
): readonly { readonly name: string; readonly count: number; readonly color: Color }[] {
  const counts = new Map<string, number>()

  for (const point of points) {
    if (style.hiddenGenes.has(point.featureName)) continue
    counts.set(point.featureName, (counts.get(point.featureName) ?? 0) + 1)
  }

  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count, color: style.geneColor(name) }))
}

// The first status line once the transcripts are read: how many, at which
// QV, in how many cells (where their cells are known), over what depth.
export function regionSummaryText(
  points: readonly TranscriptPoint[],
  cells: RegionCells,
  frame: RegionFrame,
  minQv: number,
  options: { readonly cellsKnown?: boolean } = {},
): string {
  if (points.length === 0) {
    return `No transcripts at QV ≥ ${minQv.toLocaleString()} in the selection.`
  }

  const assignedCells = cells.transcriptCounts.reduce(
    (count, transcripts) => count + (transcripts > 0 ? 1 : 0),
    0,
  )
  const transcripts = plural(points.length, 'transcript', 'transcripts')
  const inCells = `in ${plural(assignedCells, 'cell', 'cells')}`
  const unassigned =
    cells.unassignedCount === 0
      ? ''
      : ` (${cells.unassignedCount.toLocaleString()} unassigned)`
  const depth =
    frame.zMax > frame.zMin
      ? `, z ${formatMicrometres(frame.zMin)} to ${formatMicrometres(frame.zMax)} µm`
      : ''

  return options.cellsKnown === false
    ? `${transcripts} at QV ≥ ${minQv.toLocaleString()}${depth}.`
    : `${transcripts} at QV ≥ ${minQv.toLocaleString()} ${inCells}${unassigned}${depth}.`
}

// Over the budget: where the read stopped, or, where the reader drew an even
// sample of the selection (Xenium), of how many.
export function regionLimitText(
  limit: number,
  sample?: { readonly regionCount?: number | undefined },
): string {
  if (sample === undefined) {
    return `Stopped at the Exact budget of ${limit.toLocaleString()} transcripts: draw a smaller region, or raise Exact budget in the Transcripts section.`
  }

  const of =
    sample.regionCount === undefined
      ? "the selection's transcripts"
      : `the selection's ${sample.regionCount.toLocaleString()} transcripts`
  return `An even sample of ${limit.toLocaleString()} of ${of}, the Exact budget: draw a smaller region, or raise Exact budget in the Transcripts section.`
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

export function formatMicrometres(value: number): string {
  const rounded = Number(value.toFixed(1))
  return (rounded === 0 ? 0 : rounded).toLocaleString()
}
