import { micrometers } from '../data/coords'
import type { DataPoint } from '../data/coords'
import type { RoiSelection } from '../data/roiSelection'
import type { OverviewViewState } from '../rendering/deckLayers'
import type { CssViewportSize } from '../rendering/morphologyCanvas'
import { roiBboxToScreenRect, roiSelectionFromBox } from './viewerRoiInteraction'

// What a handle on the card's selection does: move the whole outline, or
// move one or two of a box's edges.
export type RoiHandle =
  | { readonly kind: 'move' }
  | {
      readonly kind: 'resize'
      readonly x: 'min' | 'max' | null
      readonly y: 'min' | 'max' | null
    }

export type RoiEdit = 'move' | 'resize'

export interface RoiHandleModel {
  readonly id: string
  readonly handle: RoiHandle
  // Screen px in the viewer.
  readonly x: number
  readonly y: number
  readonly cursor: string
  readonly title: string
  // The move grip and a box's top left and bottom right corners are Tab
  // stops whose arrow keys move them (a11y-ui review ISS-061); the other
  // handles, which do nothing those cannot, are for the pointer only.
  readonly label: string | null
}

// How far an arrow key moves a handle, in screen px; with Shift, further.
export const ROI_HANDLE_KEY_STEP_PX = 8
export const ROI_HANDLE_SHIFT_KEY_STEP_PX = 40

// A box side shorter than this on screen has no handle at its middle, so its
// corners stay easy to take.
export const ROI_EDGE_HANDLE_MIN_PX = 48

const CORNERS = [
  { x: 'min', y: 'min' },
  { x: 'max', y: 'min' },
  { x: 'max', y: 'max' },
  { x: 'min', y: 'max' },
] as const
const EDGES = [
  { x: null, y: 'min' },
  { x: 'max', y: null },
  { x: null, y: 'max' },
  { x: 'min', y: null },
] as const

// The handles, in screen px: a move grip at the middle of the outline's
// bounds, and on a box a handle at each corner and at the middle of each
// side long enough for one. The screen's x and y grow with the data's, so a
// box's min corner is its top left.
export function roiEditHandles(
  selection: RoiSelection,
  viewState: OverviewViewState,
  viewport: CssViewportSize,
): readonly RoiHandleModel[] {
  const rect = roiBboxToScreenRect(selection.bbox, viewState, viewport)
  if (rect === null) return []

  const at = (side: 'min' | 'max' | null, start: number, length: number) =>
    side === 'min' ? start : side === 'max' ? start + length : start + length / 2
  const move: RoiHandleModel = {
    id: 'move',
    handle: { kind: 'move' },
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    cursor: 'move',
    title: 'Drag to move the selection, or press the arrow keys',
    label: 'Move the selection',
  }

  if (selection.kind === 'lasso') return [move]

  const resize = (x: 'min' | 'max' | null, y: 'min' | 'max' | null): RoiHandleModel => ({
    id: `${x ?? 'mid'}-${y ?? 'mid'}`,
    handle: { kind: 'resize', x, y },
    x: at(x, rect.left, rect.width),
    y: at(y, rect.top, rect.height),
    cursor:
      x === null
        ? 'ns-resize'
        : y === null
          ? 'ew-resize'
          : x === y
            ? 'nwse-resize'
            : 'nesw-resize',
    ...(x === 'min' && y === 'min'
      ? {
          title: 'Drag to resize the selection, or press the arrow keys',
          label: 'Resize the selection from its top left corner',
        }
      : x === 'max' && y === 'max'
        ? {
            title: 'Drag to resize the selection, or press the arrow keys',
            label: 'Resize the selection from its bottom right corner',
          }
        : { title: 'Drag to resize the selection', label: null }),
  })

  return [
    move,
    ...EDGES.filter((edge) =>
      edge.x === null
        ? rect.width >= ROI_EDGE_HANDLE_MIN_PX
        : rect.height >= ROI_EDGE_HANDLE_MIN_PX,
    ).map((edge) => resize(edge.x, edge.y)),
    ...CORNERS.map((corner) => resize(corner.x, corner.y)),
  ]
}

// The outline after dragging a handle from `start` to `current` (data µm).
// A box edge dragged past the opposite one turns the box over. Null while the
// box is under 1 µm × 1 µm, which a drawn one cannot be either.
export function editRoiSelection(
  original: RoiSelection,
  handle: RoiHandle,
  start: DataPoint,
  current: DataPoint,
): RoiSelection | null {
  const deltaX = current.x - start.x
  const deltaY = current.y - start.y
  const { minX, minY, maxX, maxY } = original.bbox

  if (handle.kind === 'move') {
    const bbox = {
      minX: micrometers(minX + deltaX),
      minY: micrometers(minY + deltaY),
      maxX: micrometers(maxX + deltaX),
      maxY: micrometers(maxY + deltaY),
    }

    return original.kind === 'box'
      ? { kind: 'box', bbox }
      : {
          kind: 'lasso',
          bbox,
          points: original.points.map((point) => ({
            x: micrometers(point.x + deltaX),
            y: micrometers(point.y + deltaY),
          })),
        }
  }

  // Only a box has resize handles.
  if (original.kind !== 'box') return null

  return roiSelectionFromBox(
    {
      x: micrometers(handle.x === 'min' ? minX + deltaX : minX),
      y: micrometers(handle.y === 'min' ? minY + deltaY : minY),
    },
    {
      x: micrometers(handle.x === 'max' ? maxX + deltaX : maxX),
      y: micrometers(handle.y === 'max' ? maxY + deltaY : maxY),
    },
  )
}
