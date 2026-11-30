import { describe, expect, it } from 'vitest'
import type { CellBoundaryDatum, OverviewCellDatum } from '../rendering/deckLayers'
import { cellForDeckCoordinate } from './viewerPicking'

type Ring = [number, number, number][]

// A closed square ring in deck coordinates (y negated).
function square(x: number, y: number, size: number): Ring {
  return [
    [x, -y, 0],
    [x + size, -y, 0],
    [x + size, -(y + size), 0],
    [x, -(y + size), 0],
    [x, -y, 0],
  ]
}

function outline(id: string, parts: readonly Ring[][]): CellBoundaryDatum {
  return {
    id,
    polygon: parts[0]?.[0] ?? [],
    ...(parts.length > 1 || (parts[0]?.length ?? 0) > 1 ? { parts } : {}),
    fillColor: [0, 0, 0, 0],
    lineColor: [0, 0, 0, 0],
  }
}

function cellAt(id: string, x: number, y: number): OverviewCellDatum {
  return { id, position: [x, -y, 0], radiusPixels: 1, fillColor: [0, 0, 0, 0] }
}

describe('cellForDeckCoordinate', () => {
  // A tissue outline: 10 × 10 with a 4 × 4 hole, and a 2 × 2 part beside it.
  const tissue = outline('tissue', [
    [square(0, 0, 10), square(3, 3, 4)],
    [square(20, 0, 2)],
  ])
  const plain = outline('plain', [[square(50, 0, 10)]])
  const cells = [cellAt('tissue', 5, 5), cellAt('plain', 55, 5), cellAt('inside', 5, 5)]
  const cellById = new Map(cells.map((cell) => [cell.id, cell]))
  const find = (x: number, y: number, boundaries = [tissue, plain]) =>
    cellForDeckCoordinate([x, -y, 0], boundaries, [], cellById)?.id ?? null

  it('finds the cell whose outline holds the point', () => {
    expect(find(1, 1)).toBe('tissue')
    expect(find(55, 5)).toBe('plain')
    expect(find(30, 5)).toBeNull()
  })

  it('does not find a cell through its hole', () => {
    expect(find(5, 5)).toBeNull()
    expect(find(2, 5)).toBe('tissue')
    expect(find(8, 5)).toBe('tissue')
  })

  it('finds a cell by any of its parts', () => {
    expect(find(21, 1)).toBe('tissue')
    expect(find(25, 1)).toBeNull()
  })

  it('finds the cell drawn in the hole of another', () => {
    const inside = outline('inside', [[square(4, 4, 2)]])

    expect(find(5, 5, [tissue, inside])).toBe('inside')
    expect(find(1, 1, [tissue, inside])).toBe('tissue')
  })
})
