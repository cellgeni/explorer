import type {
  GridCellDatum,
  OverviewCellDatum,
  TranscriptAggregateDatum,
  TranscriptPointDatum,
} from '../rendering/deckLayerTypes'
import {
  gridCellAt,
  gridCellIndexAtPoint,
  gridCellTileIndex,
  isRenderLodGridCellColumns,
  type GridCellColumns,
} from '../rendering/gridCellColumns'
import {
  overviewCellIndicesNear,
  type OverviewCellIndex,
} from '../rendering/overviewCellIndex'

// Enter on the canvas (plan 15.5-D) opens what is at the centre
// of the view, which a crosshair marks while the canvas has keyboard focus,
// so a Cell or Bin card can be opened without a pointer.

// How far from the centre a cell may be, in screen pixels.
export const KEYBOARD_PICK_RADIUS_PIXELS = 24
// And a transcript point: a fifth of the crosshair, as points are dense.
export const KEYBOARD_TRANSCRIPT_RADIUS_PIXELS = 6

// The cell whose centre is nearest the point (data µm, y down), within
// reach (µm) or inside its own drawn radius.
export function nearestOverviewCell(
  index: OverviewCellIndex,
  cells: readonly OverviewCellDatum[],
  x: number,
  y: number,
  reach: number,
  // Cells not drawn, which Enter skips.
  hidden?: (cellIndex: number) => boolean,
): OverviewCellDatum | null {
  const radius = Math.max(reach, index.maxRadius)
  let nearest: OverviewCellDatum | null = null
  let nearestDistance = Infinity

  for (const cellIndex of overviewCellIndicesNear(index, x, y, radius)) {
    const cell = cells[cellIndex]
    if (cell === undefined || hidden?.(cellIndex) === true) continue

    const distance = Math.hypot(
      (index.xs[cellIndex] ?? 0) - x,
      (index.ys[cellIndex] ?? 0) - y,
    )
    const cellReach = Math.max(reach, cell.radiusMicrometers ?? 0)

    if (distance <= cellReach && distance < nearestDistance) {
      nearest = cell
      nearestDistance = distance
    }
  }

  return nearest
}

// The drawn bin that holds the point (data µm, y down). Coarse bins drawn
// while zoomed out are not bins a card can show.
export function gridCellAtPoint(
  gridCells: GridCellColumns,
  x: number,
  y: number,
): GridCellDatum | null {
  if (isRenderLodGridCellColumns(gridCells)) {
    return null
  }

  const index = gridCellIndexAtPoint(gridCellTileIndex(gridCells), x, y)

  return index < 0 ? null : gridCellAt(gridCells, index)
}

// Shift+Enter opens the transcript at the centre of the view, as a click on
// it does (a11y-ui review ISS-085): the nearest point within `reach` (deck
// µm), else the density square or gene marker drawn over the centre.
export function transcriptAtPoint(
  points: readonly TranscriptPointDatum[],
  bins: readonly TranscriptAggregateDatum[],
  x: number,
  deckY: number,
  reach: number,
):
  | { readonly transcript: TranscriptPointDatum }
  | { readonly aggregate: TranscriptAggregateDatum }
  | null {
  let nearest: TranscriptPointDatum | null = null
  let nearestDistance = reach

  for (const point of points) {
    const distance = Math.hypot(
      (point.position[0] ?? 0) - x,
      (point.position[1] ?? 0) - deckY,
    )
    if (distance <= nearestDistance) {
      nearest = point
      nearestDistance = distance
    }
  }
  if (nearest !== null) return { transcript: nearest }

  // The last drawn is on top.
  for (let index = bins.length - 1; index >= 0; index -= 1) {
    const bin = bins[index]
    if (bin === undefined) continue
    const dx = Math.abs((bin.position[0] ?? 0) - x)
    const dy = Math.abs((bin.position[1] ?? 0) - deckY)
    const inside =
      bin.glyphType === 'gene'
        ? Math.hypot(dx, dy) <= bin.radiusMicrometers
        : Math.max(dx, dy) <=
          Math.max(1, (bin.binSizeMicrometers ?? bin.radiusMicrometers * 2) / 2)
    if (inside) return { aggregate: bin }
  }

  return null
}
