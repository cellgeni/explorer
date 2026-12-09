import { describe, expect, it } from 'vitest'
import { exportPlotPaint } from './plotExport'
import type { PlotScatterResult } from './plotScatter'
import { svgMarkup } from './svgMarkup'
import {
  gateBox,
  gateConditions,
  gateFromBox,
  gateSentence,
  isOpenGate,
  scatterCsv,
  scatterPlotModel,
  scatterSvg,
  scatterTable,
  scatterTicks,
} from './scatterPlot'

function result(overrides: Partial<PlotScatterResult> = {}): PlotScatterResult {
  return {
    x: 'CD3E',
    y: 'CD8A',
    scale: 'stored',
    columns: 2,
    rows: 2,
    xRange: { low: 0, high: 10 },
    yRange: { low: 0, high: 20 },
    counts: new Uint32Array(4),
    colours: new Uint8Array(12),
    maxCount: 0,
    cells: 6,
    nonFinite: 0,
    groups: [
      { cells: 4, sumX: 8, sumY: 4 },
      { cells: 2, sumX: 20, sumY: 30 },
      { cells: 0, sumX: 0, sumY: 0 },
    ],
    ...overrides,
  }
}

const CLASSES = [
  { label: 'T cells', color: '#ff0000' },
  { label: 'B cells', color: '#0000ff' },
]

describe('gene against gene model (plan 35-D6, D11)', () => {
  it('lists each class with its means, and the cells in no class only when there are some', () => {
    const model = scatterPlotModel({
      result: result(),
      classes: CLASSES,
      storedLabel: 'counts',
      setLabel: 'leiden',
      gate: null,
      gateCount: null,
      picture: null,
    })
    expect(model.groups.map((group) => [group.label, group.cells, group.meanX])).toEqual([
      ['T cells', 4, 2],
      ['B cells', 2, 10],
    ])
    expect(model.summary).toBe('Scatter of CD8A against CD3E')
    expect(model.valueLabel).toBe('counts')

    const withOthers = scatterPlotModel({
      result: result({
        groups: [
          { cells: 4, sumX: 8, sumY: 4 },
          { cells: 0, sumX: 0, sumY: 0 },
          { cells: 2, sumX: 2, sumY: 2 },
        ],
        scale: 'log1p',
      }),
      classes: CLASSES,
      storedLabel: 'counts',
      setLabel: 'leiden',
      gate: { xMin: 2, xMax: Infinity, yMin: -Infinity, yMax: Infinity },
      gateCount: { cells: 3, groups: [2, 0, 1] },
      picture: null,
    })
    expect(withOthers.valueLabel).toBe('log1p(counts)')
    expect(withOthers.groups.map((group) => [group.label, group.gated])).toEqual([
      ['T cells', 2],
      ['B cells', 0],
      ['No class', 1],
    ])
    expect(
      scatterTable(withOthers).rows.map((row) => [row.group, ...row.values]),
    ).toEqual([
      ['T cells', '4', '2', '1', '2'],
      ['B cells', '0', '', '', '0'],
      ['No class', '2', '1', '1', '1'],
      ['All cells', '6', '', '', '3'],
    ])
    // The gate's box is a light dash over a dark casing, in an export too
    // (a11y-ui review ISS-124).
    const svg = svgMarkup(
      scatterSvg(
        withOthers,
        exportPlotPaint({
          text: '#f0ede5',
          muted: '#a39e91',
          rule: '#6e6b62',
          background: '#161614',
          font: 'sans-serif',
        }),
        'test',
      ),
    )
    expect(svg).toMatch(/<rect fill="none" stroke="#161614"[^>]*stroke-width="3.5"/)
    expect(svg).toMatch(
      /<rect fill="none" stroke="#f0ede5" stroke-dasharray="4 3"[^>]*stroke-width="1.5"/,
    )
    expect(scatterCsv(withOthers).split('\n').slice(0, 2)).toEqual([
      'set,group,values,cells,mean_CD3E,mean_CD8A,cells_in_gate,gate_CD3E_min,gate_CD3E_max,gate_CD8A_min,gate_CD8A_max',
      'leiden,T cells,log1p(counts),4,2,1,2,2,,,',
    ])
  })

  it('turns a dragged box into a gate on stored values, and back', () => {
    const model = {
      scale: 'log1p' as const,
      xRange: { low: 0, high: Math.log1p(99) },
      yRange: { low: 0, high: Math.log1p(9) },
      area: { left: 50, top: 10, size: 280 },
    }
    // From halfway across to the right edge, the lower half up: open right.
    const gate = gateFromBox(model, { x0: 140, y0: 280, x1: 280, y1: 140 })
    expect(gate.xMin).toBe(9)
    expect(gate.xMax).toBe(Infinity)
    expect(gate.yMin).toBe(-Infinity)
    // Halfway up log1p(0..9) is sqrt(10) - 1, to three digits.
    expect(gate.yMax).toBe(2.16)

    const box = gateBox({ ...model, gate })
    expect(box?.x).toBeCloseTo(140, 0)
    expect(box?.width).toBeCloseTo(140, 0)
    expect(box?.y).toBeCloseTo(140, 0)
    expect(box?.height).toBeCloseTo(140, 0)
  })

  it('writes the gate as Cell Query conditions, none for a gene left open', () => {
    expect(
      gateConditions({ xMin: 2, xMax: Infinity, yMin: 1, yMax: 5 }, 'CD3E', 'CD8A'),
    ).toEqual([
      {
        kind: 'number',
        columnId: 'gene:CD3E',
        operator: 'at-least',
        min: 2,
        max: Infinity,
      },
      { kind: 'number', columnId: 'gene:CD8A', operator: 'between', min: 1, max: 5 },
    ])
    expect(
      gateConditions(
        { xMin: -Infinity, xMax: Infinity, yMin: -Infinity, yMax: 3 },
        'CD3E',
        'CD8A',
      ),
    ).toEqual([
      {
        kind: 'number',
        columnId: 'gene:CD8A',
        operator: 'at-most',
        min: -Infinity,
        max: 3,
      },
    ])
    expect(
      isOpenGate({ xMin: -Infinity, xMax: Infinity, yMin: -Infinity, yMax: Infinity }),
    ).toBe(true)
  })

  it('places round ticks in the range and says how many cells are gated', () => {
    expect(scatterTicks({ low: 0, high: 10 })).toEqual([0, 2, 4, 6, 8, 10])
    expect(scatterTicks({ low: -1.2, high: 3.4 })).toEqual([-1, 0, 1, 2, 3])
    expect(scatterTicks({ low: 0, high: 0.3 })).toEqual([0, 0.1, 0.2, 0.3])
    expect(gateSentence(2_131, 1_414_155)).toBe(
      '2,131 of 1,414,155 cells in the gate (0.2%).',
    )
  })
})
