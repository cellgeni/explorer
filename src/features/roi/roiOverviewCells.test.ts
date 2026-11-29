import { describe, expect, it } from 'vitest'
import { micrometers, type BBox } from '../../data/coords'
import { roiCellsStoppedAtLimit } from '../../data/roiCells'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import { overviewRoiCellsInBbox } from './roiOverviewCells'

// Overview cells as overviewCellsToLayerData makes them: y drawn as -y.
function cell(
  id: string,
  x: number,
  y: number,
  extra: Partial<OverviewCellDatum> = {},
): OverviewCellDatum {
  return {
    id,
    position: [x, -y, 0],
    radiusPixels: 1,
    fillColor: [0, 0, 0, 255],
    transcriptCount: 10,
    ...extra,
  }
}

const bbox: BBox = {
  minX: micrometers(0),
  maxX: micrometers(10),
  minY: micrometers(0),
  maxY: micrometers(10),
}

describe('overviewRoiCellsInBbox', () => {
  it('lists the cells inside, edges included, in overview order with their rows', () => {
    const cells = [
      cell('a', 5, 5, { cellArea: 30 }),
      cell('outside', 11, 5),
      cell('edge', 10, 0, { transcriptCount: 3 }),
      cell('no-area', 0, 10),
    ]

    expect(overviewRoiCellsInBbox(cells, bbox, 10)).toEqual([
      {
        id: 'a',
        position: { x: 5, y: 5 },
        transcriptCount: 10,
        cellArea: 30,
        cellFeatureMatrixRow: 0,
      },
      {
        id: 'edge',
        position: { x: 10, y: 0 },
        transcriptCount: 3,
        cellFeatureMatrixRow: 2,
      },
      {
        id: 'no-area',
        position: { x: 0, y: 10 },
        transcriptCount: 10,
        cellFeatureMatrixRow: 3,
      },
    ])
  })

  it('keeps the first cells up to the limit and marks that more were inside', () => {
    const cells = [cell('a', 1, 1), cell('b', 2, 2), cell('c', 3, 3)]

    const within = overviewRoiCellsInBbox(cells, bbox, 2)

    expect(within?.map((found) => found.id)).toEqual(['a', 'b'])
    expect(within !== null && roiCellsStoppedAtLimit(within)).toBe(true)
    expect(roiCellsStoppedAtLimit(overviewRoiCellsInBbox(cells, bbox, 3) ?? [])).toBe(
      false,
    )
  })

  it('gives nothing for an overview without cell IDs, which only the file has', () => {
    const cells = [cell('overview-cell-0', 1, 1), cell('overview-cell-1', 2, 2)]

    expect(overviewRoiCellsInBbox(cells, bbox, 10)).toBeNull()
  })
})
