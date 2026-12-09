import { describe, expect, it } from 'vitest'
import { micrometers, type DataPoint } from '../data/coords'
import type { RoiSelection } from '../data/roiSelection'
import type { OverviewViewState } from '../rendering/deckLayers'
import { editRoiSelection, roiEditHandles, type RoiHandle } from './viewerRoiEditing'

function point(x: number, y: number): DataPoint {
  return { x: micrometers(x), y: micrometers(y) }
}

function box(minX: number, minY: number, maxX: number, maxY: number): RoiSelection {
  return {
    kind: 'box',
    bbox: {
      minX: micrometers(minX),
      minY: micrometers(minY),
      maxX: micrometers(maxX),
      maxY: micrometers(maxY),
    },
  }
}

const LASSO: RoiSelection = {
  kind: 'lasso',
  bbox: box(0, 0, 20, 10).bbox,
  points: [point(0, 0), point(20, 0), point(10, 10)],
}

// 1 screen px per µm, with data (0, 0) at screen (100, 50).
const VIEW_STATE: OverviewViewState = {
  target: [0, 0, 0],
  zoom: 0,
  minZoom: -10,
  maxZoom: 10,
}
const VIEWPORT = { width: 200, height: 100 }

function resize(x: 'min' | 'max' | null, y: 'min' | 'max' | null): RoiHandle {
  return { kind: 'resize', x, y }
}

describe('roiEditHandles', () => {
  it('puts a move grip in the middle, a handle at each corner, and one mid-side on long sides', () => {
    // 100 px wide and 40 px tall: the left and right sides are too short.
    const handles = roiEditHandles(box(0, 0, 100, 40), VIEW_STATE, VIEWPORT)

    expect(handles.map(({ id, x, y, cursor }) => ({ id, x, y, cursor }))).toEqual([
      { id: 'move', x: 150, y: 70, cursor: 'move' },
      { id: 'mid-min', x: 150, y: 50, cursor: 'ns-resize' },
      { id: 'mid-max', x: 150, y: 90, cursor: 'ns-resize' },
      { id: 'min-min', x: 100, y: 50, cursor: 'nwse-resize' },
      { id: 'max-min', x: 200, y: 50, cursor: 'nesw-resize' },
      { id: 'max-max', x: 200, y: 90, cursor: 'nwse-resize' },
      { id: 'min-max', x: 100, y: 90, cursor: 'nesw-resize' },
    ])
    expect(handles[1]?.handle).toEqual(resize(null, 'min'))
  })

  it('gives every side a handle once it is long enough', () => {
    const ids = roiEditHandles(box(0, 0, 60, 60), VIEW_STATE, VIEWPORT).map(
      (handle) => handle.id,
    )

    expect(ids).toEqual([
      'move',
      'mid-min',
      'max-mid',
      'mid-max',
      'min-mid',
      'min-min',
      'max-min',
      'max-max',
      'min-max',
    ])
  })

  it('gives a lasso only the move grip, at the middle of its bounds', () => {
    expect(roiEditHandles(LASSO, VIEW_STATE, VIEWPORT)).toEqual([
      {
        id: 'move',
        handle: { kind: 'move' },
        x: 110,
        y: 55,
        cursor: 'move',
        title: 'Drag to move the selection, or press the arrow keys',
        label: 'Move the selection',
      },
    ])
  })

  // a11y-ui review ISS-061: the grip and the top left and bottom right
  // corners are Tab stops; the other handles are for the pointer.
  it('names the handles the keyboard reaches', () => {
    const labelled = roiEditHandles(box(0, 0, 20, 10), VIEW_STATE, VIEWPORT)
      .filter((handle) => handle.label !== null)
      .map((handle) => [handle.id, handle.label])
    expect(labelled).toEqual([
      ['move', 'Move the selection'],
      ['min-min', 'Resize the selection from its top left corner'],
      ['max-max', 'Resize the selection from its bottom right corner'],
    ])
  })
})

describe('editRoiSelection', () => {
  it('moves a box by the drag', () => {
    expect(
      editRoiSelection(box(0, 0, 10, 10), { kind: 'move' }, point(5, 5), point(8, 1)),
    ).toEqual(box(3, -4, 13, 6))
  })

  it('moves every lasso point and its bounds by the drag', () => {
    expect(editRoiSelection(LASSO, { kind: 'move' }, point(0, 0), point(5, -2))).toEqual({
      kind: 'lasso',
      bbox: box(5, -2, 25, 8).bbox,
      points: [point(5, -2), point(25, -2), point(15, 8)],
    })
  })

  it('moves only the dragged corner or side, by the drag rather than to the pointer', () => {
    const original = box(0, 0, 10, 10)

    expect(
      editRoiSelection(original, resize('max', 'max'), point(9, 9), point(14, 12)),
    ).toEqual(box(0, 0, 15, 13))
    expect(
      editRoiSelection(original, resize(null, 'min'), point(4, 1), point(40, 3)),
    ).toEqual(box(0, 2, 10, 10))
  })

  it('turns a box over when a side is dragged past the opposite one', () => {
    expect(
      editRoiSelection(box(0, 0, 10, 10), resize('min', null), point(0, 5), point(15, 5)),
    ).toEqual(box(10, 0, 15, 10))
  })

  it('gives no box under 1 µm on a side, and does not resize a lasso', () => {
    expect(
      editRoiSelection(
        box(0, 0, 10, 10),
        resize('max', null),
        point(10, 0),
        point(0.5, 0),
      ),
    ).toBeNull()
    expect(
      editRoiSelection(LASSO, resize('max', 'max'), point(0, 0), point(5, 5)),
    ).toBeNull()
  })
})
