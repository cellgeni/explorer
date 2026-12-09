import { describe, expect, it } from 'vitest'
import type {
  OverviewCellDatum,
  TranscriptAggregateDatum,
  TranscriptPointDatum,
} from '../rendering/deckLayerTypes'
import { gridCellColumnsFixture } from '../test/gridCellColumnsFixture'
import { createOverviewCellIndex } from '../rendering/overviewCellIndex'
import {
  gridCellAtPoint,
  nearestOverviewCell,
  transcriptAtPoint,
} from './viewerKeyboardPick'

function cell(id: string, x: number, y: number, radius = 2): OverviewCellDatum {
  // Deck y is the data y negated.
  return {
    id,
    position: [x, -y, 0],
    radiusMicrometers: radius,
  } as unknown as OverviewCellDatum
}

describe('keyboard picking (15.5-D)', () => {
  const cells = [cell('a', 0, 0), cell('b', 10, 0), cell('c', 30, 30, 20)]
  const index = createOverviewCellIndex(cells)

  it('opens the cell nearest the centre within reach', () => {
    expect(nearestOverviewCell(index, cells, 4, 1, 6)?.id).toBe('a')
    expect(nearestOverviewCell(index, cells, 7, 0, 6)?.id).toBe('b')
    expect(nearestOverviewCell(index, cells, 5, 15, 6)).toBeNull()
  })

  it('opens a large cell whose disk holds the centre, beyond reach', () => {
    expect(nearestOverviewCell(index, cells, 42, 40, 1)?.id).toBe('c')
  })

  it('opens the bin that holds the centre', () => {
    const bins = gridCellColumnsFixture([
      { id: 'x', row: 0, col: 0 },
      { id: 'y', row: 0, col: 1 },
    ])

    expect(gridCellAtPoint(bins, 20, 8)?.id).toBe('y')
    expect(gridCellAtPoint(bins, 40, 8)).toBeNull()
    // Coarse bins drawn for finer ones are not opened.
    expect(
      gridCellAtPoint(
        gridCellColumnsFixture([{ id: 'lod', row: 0, col: 0 }], {
          renderLodSourceBinSizeMicrometers: 2,
        }),
        4,
        4,
      ),
    ).toBeNull()
  })
})

// a11y-ui review ISS-085: Shift+Enter opens the transcript at the centre.
describe('transcriptAtPoint', () => {
  const point = (id: string, x: number, deckY: number) =>
    ({ id, position: [x, deckY, 0] }) as unknown as TranscriptPointDatum
  const square = (id: string, x: number, deckY: number, size: number) =>
    ({
      id,
      position: [x, deckY, 0],
      binSizeMicrometers: size,
      radiusMicrometers: size / 2,
    }) as unknown as TranscriptAggregateDatum

  it('takes the nearest point within reach', () => {
    const points = [point('far', 5, 0), point('near', 1, 1)]
    expect(transcriptAtPoint(points, [], 0, 0, 3)).toEqual({ transcript: points[1] })
    expect(transcriptAtPoint(points, [], 20, 20, 3)).toBeNull()
  })

  it('takes the density square over the centre, the last drawn first', () => {
    const squares = [square('under', 0, 0, 20), square('over', 4, 0, 10)]
    expect(transcriptAtPoint([], squares, 2, 2, 1)).toEqual({ aggregate: squares[1] })
    expect(transcriptAtPoint([], squares, -8, 0, 1)).toEqual({ aggregate: squares[0] })
    expect(transcriptAtPoint([], squares, 30, 0, 1)).toBeNull()
  })
})
