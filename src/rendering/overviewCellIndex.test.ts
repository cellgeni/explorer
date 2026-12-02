import { describe, expect, it } from 'vitest'
import { micrometers, type BBox } from '../data/coords'
import { overviewCellsInBbox } from './cellAggregation'
import {
  countOverviewCellsInBbox,
  createOverviewCellIndex,
  overviewCellIndexFor,
  overviewCellIndicesInBbox,
  overviewCellIndicesNear,
} from './overviewCellIndex'
import type { OverviewCellDatum } from './deckLayerTypes'

function seededRandom(seed: number): () => number {
  let state = seed

  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 2 ** 32
    return state / 2 ** 32
  }
}

const random = seededRandom(7)
const cells: OverviewCellDatum[] = Array.from({ length: 5_000 }, (_value, index) => ({
  id: `cell-${index}`,
  position: [random() * 2_000, -random() * 1_000, 0],
  radiusPixels: 2,
  radiusMicrometers: 1 + random() * 6,
  fillColor: [0, 0, 0, 255],
}))

function bbox(minX: number, minY: number, maxX: number, maxY: number): BBox {
  return {
    minX: micrometers(minX),
    maxX: micrometers(maxX),
    minY: micrometers(minY),
    maxY: micrometers(maxY),
  }
}

describe('overview cell index', () => {
  const index = createOverviewCellIndex(cells)

  it.each([
    bbox(0, 0, 2_000, 1_000),
    bbox(120, 340, 760, 410),
    bbox(-50, -50, 10, 10),
    bbox(1_999, 999, 3_000, 2_000),
  ])('counts the cells in view exactly', (box) => {
    expect(countOverviewCellsInBbox(index, box)).toBe(
      overviewCellsInBbox(cells, box).length,
    )
  })

  it('finds every cell that could contain a point', () => {
    const x = (cells[123]?.position[0] ?? 0) + 0.5
    const y = -(cells[123]?.position[1] ?? 0) - 0.5
    const near = new Set(overviewCellIndicesNear(index, x, y))
    const containing = cells.flatMap((cell, cellIndex) => {
      const dx = (cell.position[0] ?? 0) - x
      const dy = -(cell.position[1] ?? 0) - y
      const radius = cell.radiusMicrometers ?? cell.radiusPixels
      return dx * dx + dy * dy <= radius * radius ? [cellIndex] : []
    })

    expect(containing.length).toBeGreaterThan(0)
    expect(containing.every((cellIndex) => near.has(cellIndex))).toBe(true)
  })

  // Both scans: a small box gathers its buckets' cells and sorts them; one
  // over most cells walks them in order.
  it.each([
    ['a small box', bbox(120, 340, 760, 410)],
    ['a box over every cell', bbox(-10, -10, 2_010, 1_010)],
    ['a box off the cells', bbox(-50, -50, -10, -10)],
  ])('lists the cells in %s in their order, edges included', (_name, box) => {
    const expected = cells.flatMap((cell, cellIndex) => {
      const x = cell.position[0] ?? 0
      const y = -(cell.position[1] ?? 0)
      return x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY
        ? [cellIndex]
        : []
    })

    expect([...overviewCellIndicesInBbox(index, box)]).toEqual(expected)
    expect([...overviewCellIndicesInBbox(index, box, { limit: 7 })]).toEqual(
      expected.slice(0, 7),
    )
  })

  it('includes a cell exactly on each edge of the box', () => {
    const x = cells[42]?.position[0] ?? 0
    const y = -(cells[42]?.position[1] ?? 0)

    for (const box of [bbox(x, y, x + 1, y + 1), bbox(x - 1, y - 1, x, y)]) {
      expect(overviewCellIndicesInBbox(index, box)).toContain(42)
    }
  })

  it.each([
    ['a small box', bbox(100, 100, 400, 300)],
    ['a box over every cell', bbox(-10, -10, 2_010, 1_010)],
  ])('keeps only the cells in %s that pass the test', (_name, box) => {
    const left = (x: number) => x < 1_000
    const expected = [...overviewCellIndicesInBbox(index, box)].filter((cellIndex) =>
      left(cells[cellIndex]?.position[0] ?? 0),
    )

    expect([...overviewCellIndicesInBbox(index, box, { contains: left })]).toEqual(
      expected,
    )
    expect([
      ...overviewCellIndicesInBbox(index, box, { contains: left, limit: 3 }),
    ]).toEqual(expected.slice(0, 3))
  })

  it('builds one index per cells array', () => {
    expect(overviewCellIndexFor(cells)).toBe(overviewCellIndexFor(cells))
    expect(overviewCellIndexFor([...cells])).not.toBe(overviewCellIndexFor(cells))
  })
})
