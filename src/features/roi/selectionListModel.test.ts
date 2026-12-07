import { describe, expect, it } from 'vitest'
import { micrometers, scaledImagePixelFrame } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import { geometricAnnotationsToGeoJson } from '../annotations/geometricAnnotationModel'
import {
  EMPTY_SELECTION_LIST,
  SELECTION_PALETTE,
  activateSelection,
  addSelection,
  findSelectionByGeometry,
  recolorSelection,
  removeSelection,
  renameSelection,
  reshapeSelection,
  restoreSelection,
  selectionDatasetKey,
  selectionDisplayName,
  selectionListFor,
  selectionOutlines,
  selectionsAsGeometricAnnotations,
  setSelectionVisible,
  type SelectionListState,
} from './selectionListModel'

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
  bbox: box(0, 0, 10, 10).bbox,
  points: [
    { x: micrometers(0), y: micrometers(0) },
    { x: micrometers(10), y: micrometers(0) },
    { x: micrometers(10), y: micrometers(10) },
  ],
}

function listWith(...selections: RoiSelection[]): SelectionListState {
  return selections.reduce(
    (state, selection) => addSelection(state, selection).state,
    selectionListFor(EMPTY_SELECTION_LIST, 'https://example.test/a'),
  )
}

describe('selectionListModel', () => {
  it('adds numbered selections in palette order and makes the new one active', () => {
    const state = listWith(box(0, 0, 1, 1), box(2, 2, 3, 3))

    expect(state.selections.map((selection) => selection.name)).toEqual([
      'ROI 1',
      'ROI 2',
    ])
    expect(state.selections.map((selection) => selection.id)).toEqual([
      'selection-1',
      'selection-2',
    ])
    expect(state.selections.map((selection) => selection.color)).toEqual([
      SELECTION_PALETTE[0],
      SELECTION_PALETTE[1],
    ])
    expect(state.selections.every((selection) => selection.visible)).toBe(true)
    expect(state.activeId).toBe('selection-2')
    expect(state.nextNumber).toBe(3)
  })

  it('takes a given name, such as a link’s Shared ROI', () => {
    const { added } = addSelection(listWith(), box(0, 0, 1, 1), 'Shared ROI')

    expect(added.name).toBe('Shared ROI')
    expect(added.id).toBe('selection-1')
  })

  it('starts empty for another dataset and keeps the list for its own', () => {
    const state = listWith(box(0, 0, 1, 1))

    expect(selectionListFor(state, 'https://example.test/a')).toBe(state)
    expect(selectionListFor(state, 'https://example.test/b')).toEqual({
      ...EMPTY_SELECTION_LIST,
      datasetKey: 'https://example.test/b',
    })
  })

  it('renames, recolours and hides one selection, and keeps unchanged states', () => {
    const state = listWith(box(0, 0, 1, 1), box(2, 2, 3, 3))
    const renamed = renameSelection(state, 'selection-1', 'Cortex')
    const recolored = recolorSelection(renamed, 'selection-2', '#123456')
    const hidden = setSelectionVisible(recolored, 'selection-1', false)

    expect(hidden.selections).toMatchObject([
      { name: 'Cortex', visible: false },
      { name: 'ROI 2', color: '#123456', visible: true },
    ])
    expect(renameSelection(hidden, 'selection-1', 'Cortex')).toBe(hidden)
    expect(setSelectionVisible(hidden, 'missing', true)).toBe(hidden)
  })

  it('gives one selection a new outline and keeps its id, name, colour and order', () => {
    const state = renameSelection(
      listWith(box(0, 0, 1, 1), box(2, 2, 3, 3)),
      'selection-1',
      'Cortex',
    )
    const first = state.selections[0]
    const reshaped = reshapeSelection(state, 'selection-1', LASSO)

    expect(reshaped.selections[0]).toEqual({ ...first, selection: LASSO })
    expect(reshaped.selections[1]).toBe(state.selections[1])
    expect(reshaped.activeId).toBe(state.activeId)
    expect(reshaped.nextNumber).toBe(state.nextNumber)
    expect(reshapeSelection(reshaped, 'selection-1', LASSO)).toBe(reshaped)
    expect(reshapeSelection(reshaped, 'missing', LASSO)).toBe(reshaped)
  })

  it('shows a blank name as Selection', () => {
    expect(selectionDisplayName({ name: '  ' })).toBe('Selection')
    expect(selectionDisplayName({ name: ' Cortex ' })).toBe('Cortex')
  })

  it('activates only listed selections, or none', () => {
    const state = listWith(box(0, 0, 1, 1), box(2, 2, 3, 3))

    expect(activateSelection(state, 'selection-1').activeId).toBe('selection-1')
    expect(activateSelection(state, null).activeId).toBeNull()
    expect(activateSelection(state, 'missing')).toBe(state)
  })

  it('gives a new selection a colour no other selection in the list has', () => {
    const state = listWith(box(0, 0, 1, 1), box(2, 2, 3, 3), box(4, 4, 5, 5))
    const { state: removedState } = removeSelection(state, 'selection-1')
    const added = addSelection(removedState, box(6, 6, 7, 7)).added

    // ROI 3 has the third colour; the fourth selection takes the first, freed.
    expect(added.color).toBe(SELECTION_PALETTE[0])
    expect(
      new Set([...removedState.selections, added].map((selection) => selection.color))
        .size,
    ).toBe(3)

    // With all 8 colours taken they repeat in turn.
    const full = listWith(
      ...Array.from({ length: 9 }, (_, index) => box(index, 0, index + 1, 1)),
    )
    expect(full.selections[8]?.color).toBe(SELECTION_PALETTE[0])
  })

  it('removes a selection and puts it back at its index', () => {
    const state = listWith(box(0, 0, 1, 1), box(2, 2, 3, 3), box(4, 4, 5, 5))
    const { state: removedState, removed } = removeSelection(state, 'selection-2')

    expect(removed).toMatchObject({ index: 1, wasActive: false })
    expect(removedState.selections.map((selection) => selection.id)).toEqual([
      'selection-1',
      'selection-3',
    ])
    expect(removedState.activeId).toBe('selection-3')

    if (removed === null) throw new Error('Expected a removed selection.')
    const restored = restoreSelection(removedState, removed)
    expect(restored.selections.map((selection) => selection.id)).toEqual([
      'selection-1',
      'selection-2',
      'selection-3',
    ])
    expect(restoreSelection(restored, removed)).toBe(restored)
  })

  it('clears the active id when the active selection is removed', () => {
    const state = listWith(box(0, 0, 1, 1))
    const { state: next, removed } = removeSelection(state, 'selection-1')

    expect(removed?.wasActive).toBe(true)
    expect(next.activeId).toBeNull()
    expect(removeSelection(next, 'selection-1').removed).toBeNull()
  })

  it('keeps selections drawn after a removal when it is undone', () => {
    const state = listWith(box(0, 0, 1, 1), box(2, 2, 3, 3))
    const { state: removedState, removed } = removeSelection(state, 'selection-2')
    if (removed === null) throw new Error('Expected a removed selection.')
    const drawn = addSelection(
      removeSelection(removedState, 'selection-1').state,
      box(6, 6, 7, 7),
    ).state

    expect(
      restoreSelection(drawn, removed).selections.map((selection) => selection.id),
    ).toEqual(['selection-3', 'selection-2'])
  })

  it('outlines visible selections and the active one even when hidden', () => {
    const state = setSelectionVisible(
      setSelectionVisible(
        listWith(box(0, 0, 1, 1), box(2, 2, 3, 3), box(4, 4, 5, 5)),
        'selection-1',
        false,
      ),
      'selection-3',
      false,
    )

    expect(
      selectionOutlines(state.selections, 'selection-3', true).map((outline) => [
        outline.id,
        outline.active,
      ]),
    ).toEqual([
      ['selection-2', false],
      ['selection-3', true],
    ])
    expect(
      selectionOutlines(state.selections, 'selection-3', false).map(
        (outline) => outline.id,
      ),
    ).toEqual(['selection-3'])
  })

  it('finds a saved selection by its outline', () => {
    const state = listWith(box(0, 0, 1, 1), LASSO)

    expect(findSelectionByGeometry(state.selections, box(0, 0, 1, 1))?.id).toBe(
      'selection-1',
    )
    expect(
      findSelectionByGeometry(state.selections, { ...LASSO, points: [...LASSO.points] })
        ?.id,
    ).toBe('selection-2')
    expect(findSelectionByGeometry(state.selections, box(0, 0, 1, 2))).toBeUndefined()
    expect(
      findSelectionByGeometry(state.selections, {
        ...LASSO,
        points: LASSO.points.slice(0, 2),
      }),
    ).toBeUndefined()
  })

  it('matches outlines within the link’s rounding', () => {
    const state = listWith(box(0.0004, 0, 1, 1))

    expect(findSelectionByGeometry(state.selections, box(0, 0, 1, 1))?.id).toBe(
      'selection-1',
    )
    expect(findSelectionByGeometry(state.selections, box(0.01, 0, 1, 1))).toBeUndefined()
  })

  it('exports selections as shapes with their names, colours and visibility', () => {
    const state = setSelectionVisible(
      renameSelection(listWith(box(0, 0, 4, 2), LASSO), 'selection-1', '  '),
      'selection-2',
      false,
    )
    const { features } = JSON.parse(
      geometricAnnotationsToGeoJson(selectionsAsGeometricAnnotations(state.selections), {
        coordinateUnit: 'pixel',
        pixelFrame: scaledImagePixelFrame(0.5),
      }),
    ) as {
      readonly features: readonly {
        readonly properties: Record<string, unknown>
        readonly geometry: { readonly coordinates: readonly unknown[] }
      }[]
    }

    expect(
      features.map(({ properties: { name, color, visible } }) => ({
        name,
        color,
        visible,
      })),
    ).toEqual([
      // A blank name goes out as the card shows it.
      { name: 'Selection', color: [240, 200, 75], visible: true },
      { name: 'ROI 2', color: [75, 214, 240], visible: false },
    ])
    // In the image's pixels, as QuPath reads them.
    expect(features[0]?.geometry.coordinates).toEqual([
      [
        [0, 0],
        [8, 0],
        [8, 4],
        [0, 4],
        [0, 0],
      ],
    ])
    expect(features[1]?.geometry.coordinates).toEqual([
      [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 0],
      ],
    ])
  })

  it('keys selections by dataset and frame', () => {
    expect(selectionDatasetKey(null)).toBeNull()
    expect(selectionDatasetKey('https://example.test/a')).toBe('https://example.test/a')
    expect(
      selectionDatasetKey('https://example.test/a', {
        visiumLibrary: 'lib1',
        spatialDataFrame: 'global@1',
      }),
    ).toBe('https://example.test/a#library=lib1&frame=global@1')
  })
})
