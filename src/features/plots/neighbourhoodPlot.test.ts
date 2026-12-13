import { describe, expect, it } from 'vitest'
import type { EnrichmentResult } from '../neighbourhood/neighbourhoodEnrichment'
import { exportPlotPaint } from './plotExport'
import {
  divergingColour,
  isDarkColour,
  neighbourhoodCellTitle,
  neighbourhoodCsv,
  neighbourhoodPlotModel,
  neighbourhoodSvg,
  neighbourhoodTable,
} from './neighbourhoodPlot'
import { svgMarkup } from './svgMarkup'

const RESULT: EnrichmentResult = {
  classCount: 2,
  observed: new Float64Array([10, 0, 0, 6]),
  expected: new Float64Array([4, 3, 3, 2]),
  deviation: new Float64Array([2, 1.5, 1.5, 0]),
  zScore: new Float64Array([3, -2, -2, Number.NaN]),
  classSizes: new Uint32Array([5, 4]),
  labelledCells: 9,
  repeatedCells: 0,
  basis: 'shuffles',
  permutations: 100,
  radius: 20,
  measure: 'centres',
  pairs: 8,
}
const GROUPS = [
  { id: 'a', label: 'T cells', color: '#ff0000' },
  { id: 'b', label: 'B cells', color: '#0000ff' },
]

function model(value: 'z-score' | 'log2-ratio') {
  return neighbourhoodPlotModel({
    groups: GROUPS,
    setLabel: 'leiden',
    value,
    unit: 'µm',
    result: RESULT,
  })
}

describe('neighbourhood matrix (plan 33-D5, D10)', () => {
  it('colours z-scores on a scale centred on 0, leaving blank what never varied', () => {
    const plot = model('z-score')

    expect(plot.range).toBe(3)
    expect(plot.cells.map((cell) => cell.position)).toEqual([1, -2 / 3, -2 / 3, null])
    expect(plot.summary).toBe(
      'Neighbourhood enrichment of 2 classes of leiden: cells with centres within 20 µm, 100 shuffles',
    )
    expect(neighbourhoodCellTitle(plot, plot.cells[1] ?? plot.cells[0]!)).toBe(
      'T cells next to B cells: 0 pairs seen, 3 expected; z-score -2, log2 ratio -2',
    )
  })

  it('says when the values are exact and the radius is between edges (33-D12, D13)', () => {
    const plot = neighbourhoodPlotModel({
      groups: GROUPS,
      setLabel: 'leiden',
      value: 'z-score',
      unit: 'µm',
      result: { ...RESULT, basis: 'exact', permutations: 0, measure: 'edges' },
    })

    expect(plot.summary).toBe(
      'Neighbourhood enrichment of 2 classes of leiden: cells with edges within 20 µm, exact values',
    )
    expect(plot.description).toContain('(edges within 20 µm)')
    expect(plot.description).toContain('worked out exactly from the class sizes')
    expect(plot.description).not.toContain('shuffles')
  })

  it('takes log2 of the pairs seen over those expected, one added to each', () => {
    const plot = model('log2-ratio')

    expect(plot.cells.map((cell) => cell.value)).toEqual([
      Math.log2(11 / 5),
      -2,
      -2,
      Math.log2(7 / 3),
    ])
    expect(plot.range).toBe(2)
    expect(plot.description).toMatch(/one pair added to each/)
  })

  it('writes the numbers as a table and as CSV', () => {
    const plot = model('z-score')

    expect(neighbourhoodTable(plot).rows[1]).toEqual({
      key: '0:1',
      group: 'T cells',
      values: ['B cells', '0', '3', '1.5', '-2', '-2'],
    })
    expect(neighbourhoodCsv(plot).split('\n').slice(0, 2)).toEqual([
      'set,class,neighbour_class,radius,unit,measured_from,permutations,cells,neighbour_cells,observed_pairs,expected_pairs,std_pairs,z_score,log2_ratio',
      `leiden,T cells,T cells,20,µm,centres,100,5,5,10,4,2,3,${String(Number(Math.log2(11 / 5).toPrecision(6)))}`,
    ])
    // No z-score where the shuffles never varied.
    expect(neighbourhoodCsv(plot).split('\n')[4]).toMatch(/,6,2,0,,/)
  })

  it('draws a tile per pair with a value, and a legend from -range to range', () => {
    const paint = exportPlotPaint({
      text: '#111111',
      muted: '#666666',
      rule: '#999999',
      background: '#ffffff',
      font: 'sans-serif',
    })
    const markup = svgMarkup(neighbourhoodSvg(model('z-score'), paint, 'n'))

    expect(markup.match(/<rect [^>]*fill="rgb/g)).toHaveLength(3)
    expect(markup).toContain(`fill="${divergingColour(1, false)}"`)
    expect(markup).toContain('>−3<')
    expect(markup).toContain('T cells next to B cells')
  })

  it('runs blue to a grey midpoint to red, the midpoint suiting the background', () => {
    expect(divergingColour(-1, false)).toBe('rgb(20, 50, 120)')
    expect(divergingColour(0, false)).toBe('rgb(240, 239, 236)')
    expect(divergingColour(1, true)).toBe('rgb(255, 195, 185)')
    expect(divergingColour(0, true)).toBe('rgb(56, 56, 53)')
    // The ends differ in lightness by 3:1 or more on either background, so
    // the sign reads in grey (ISS-126).
    const ends = (dark: boolean) =>
      [divergingColour(-1, dark), divergingColour(1, dark)].map(relativeLuminance)
    for (const dark of [false, true]) {
      const [low = 0, high = 0] = ends(dark)
      expect(
        (Math.max(low, high) + 0.05) / (Math.min(low, high) + 0.05),
      ).toBeGreaterThanOrEqual(3)
    }
    expect(isDarkColour('#161614')).toBe(true)
    expect(isDarkColour('#fcfcfb')).toBe(false)
    expect(isDarkColour('rgb(250, 250, 250)')).toBe(false)
  })
})

// WCAG relative luminance of an rgb() colour.
function relativeLuminance(colour: string): number {
  const [red = 0, green = 0, blue = 0] = (colour.match(/\d+/g) ?? []).map((value) => {
    const channel = Number(value) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}
