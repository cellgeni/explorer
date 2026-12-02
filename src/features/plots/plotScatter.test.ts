import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { GeneValues } from '../../data/geneValues'
import {
  PLOT_SCATTER_NO_CLASS,
  plotGateCount,
  plotGateRows,
  plotScatter,
  type PlotGate,
  type PlotScatterClasses,
} from './plotScatter'

function gene(name: string, dense: readonly number[]): GeneValues {
  const rows: number[] = []
  const values: number[] = []
  dense.forEach((value, row) => {
    if (value !== 0) {
      rows.push(row)
      values.push(value)
    }
  })
  return { gene: name, rows: Uint32Array.from(rows), values: Float32Array.from(values) }
}

function classes(
  first: readonly (number | null)[],
  extra: ReadonlyMap<number, readonly number[]> = new Map(),
  classCount = 2,
): PlotScatterClasses {
  return {
    codes: Uint16Array.from(first, (code) => code ?? PLOT_SCATTER_NO_CLASS),
    extraClasses: extra,
    classCount,
  }
}

const REQUEST = {
  x: 'A',
  y: 'B',
  scale: 'stored',
  columns: 4,
  rows: 4,
  classColours: [0xff0000, 0x0000ff],
  otherColour: 0x808080,
} as const

describe('gene against gene (plan 35-D6, D7)', () => {
  it('bins every cell, zeros included, in the mean colour of its classes', () => {
    // Cells: (0,0) class 0, (0,0) class 1, (4,4) class 0, (4,0) no class.
    const result = plotScatter(
      gene('A', [0, 0, 4, 4]),
      gene('B', [0, 0, 4, 0]),
      4,
      classes([0, 1, 0, null]),
      REQUEST,
    )

    expect(result.xRange).toEqual({ low: 0, high: 4 })
    expect(result.yRange).toEqual({ low: 0, high: 4 })
    expect(result.cells).toBe(4)
    // The bottom-left bin holds two cells, red and blue: purple.
    expect(result.counts[0]).toBe(2)
    expect([...result.colours.slice(0, 3)]).toEqual([128, 0, 128])
    // The highest values land in the last bins.
    expect(result.counts[15]).toBe(1)
    expect([...result.colours.slice(45, 48)]).toEqual([255, 0, 0])
    expect(result.counts[3]).toBe(1)
    expect([...result.colours.slice(9, 12)]).toEqual([128, 128, 128])
    expect(result.maxCount).toBe(2)
    expect(result.groups).toEqual([
      { cells: 2, sumX: 4, sumY: 4 },
      { cells: 1, sumX: 0, sumY: 0 },
      { cells: 1, sumX: 4, sumY: 0 },
    ])
  })

  it('counts a cell in every class it is in, coloured by the first', () => {
    const result = plotScatter(
      gene('A', [1, 2]),
      gene('B', [1, 2]),
      2,
      classes([0, null], new Map([[0, [1]]])),
      REQUEST,
    )
    expect(result.groups.map((group) => group.cells)).toEqual([1, 1, 1])
    expect([...result.colours.slice(0, 3)]).toEqual([255, 0, 0])
  })

  it('plots log1p, leaving out what it cannot place, and widens a single value', () => {
    const result = plotScatter(
      gene('A', [Math.E - 1, Number.NaN, 0]),
      gene('B', [0, 0, 0]),
      3,
      classes([null, null, null], new Map(), 0),
      { ...REQUEST, scale: 'log1p', classColours: [] },
    )
    expect(result.nonFinite).toBe(1)
    expect(result.cells).toBe(2)
    expect(result.xRange.low).toBe(0)
    expect(result.xRange.high).toBeCloseTo(1)
    expect(result.yRange).toEqual({ low: -0.5, high: 0.5 })
  })
})

describe('gates (plan 35-D8)', () => {
  const gate = (xMin: number, xMax: number, yMin: number, yMax: number): PlotGate => ({
    xMin,
    xMax,
    yMin,
    yMax,
  })

  it('counts the cells inside, bounds included, open sides unbounded', () => {
    const x = gene('A', [0, 1, 2, 3])
    const y = gene('B', [5, 0, 2, 9])
    const grouped = classes([0, 1, null, 0])

    expect(plotGateCount(x, y, 4, grouped, gate(1, 3, 0, 2))).toEqual({
      cells: 2,
      groups: [0, 1, 1],
    })
    expect(Array.from(plotGateRows(x, y, 4, gate(2, Infinity, 2, Infinity)))).toEqual([
      2, 3,
    ])
    expect(
      plotGateCount(x, y, 4, grouped, gate(-Infinity, 0, -Infinity, Infinity)),
    ).toEqual({ cells: 1, groups: [1, 0, 0] })
  })

  it('matches a plain filter over the stored values', () => {
    const cell = fc.record({
      x: fc.integer({ min: 0, max: 6 }),
      y: fc.integer({ min: 0, max: 6 }),
    })
    const bound = fc.oneof(fc.integer({ min: 0, max: 6 }), fc.constant(Infinity))
    fc.assert(
      fc.property(
        fc.array(cell, { maxLength: 40 }),
        bound,
        bound,
        bound,
        bound,
        (cells, a, b, c, d) => {
          const box = gate(
            a === Infinity ? -Infinity : a,
            b,
            c === Infinity ? -Infinity : c,
            d,
          )
          const xs = gene(
            'A',
            cells.map((point) => point.x),
          )
          const ys = gene(
            'B',
            cells.map((point) => point.y),
          )
          const expected = cells.flatMap((point, row) =>
            point.x >= box.xMin &&
            point.x <= box.xMax &&
            point.y >= box.yMin &&
            point.y <= box.yMax
              ? [row]
              : [],
          )
          expect(Array.from(plotGateRows(xs, ys, cells.length, box))).toEqual(expected)
          expect(
            plotGateCount(
              xs,
              ys,
              cells.length,
              classes(
                cells.map(() => null),
                new Map(),
                0,
              ),
              box,
            ).cells,
          ).toBe(expected.length)
        },
      ),
    )
  })
})
