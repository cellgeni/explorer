import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EnrichmentResult } from '../neighbourhood/neighbourhoodEnrichment'
import { plotTestInput } from '../../test/plotFixtures'
import { heatmapModel } from './heatmap'
import { HeatmapFigure } from './HeatmapFigure'
import { neighbourhoodPlotModel } from './neighbourhoodPlot'
import { NeighbourhoodFigure } from './NeighbourhoodFigure'
import { SCREEN_LABEL_MAX_CHARS } from './plotModel'

// a11y-ui review ISS-125: long class names of one family are cut in the
// middle beside the tiles, as in the figures, so their ends tell them apart;
// CSS cut them all at the end, to the same text.
const LONG = (n: number) => `CD4-positive, alpha-beta memory T cell ${String(n)}`

function labels(container: HTMLElement, selector: string): string[] {
  return [...container.querySelectorAll(selector)].map((node) => node.textContent ?? '')
}

describe('class labels beside the tiles', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('cuts long heatmap row labels in the middle, keeping the end', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const model = heatmapModel({
      ...plotTestInput,
      scale: 'log1p',
      valueLabel: 'log1p(counts)',
    })
    const plot = {
      ...model,
      groups: model.groups.map((group, index) => ({ ...group, label: LONG(index + 1) })),
    }
    const { container } = render(<HeatmapFigure plot={plot} />)

    const shown = labels(container, '.plots-heatmap-groups .plots-heatmap-label')
    expect(shown).toHaveLength(plot.groups.length)
    expect(new Set(shown).size).toBe(shown.length)
    for (const [index, text] of shown.entries()) {
      expect(text.length).toBeLessThanOrEqual(24)
      expect(text.endsWith(`T cell ${String(index + 1)}`)).toBe(true)
    }
  })

  it('cuts both neighbourhood label lists in the middle, keeping the end', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const result: EnrichmentResult = {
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
    const plot = neighbourhoodPlotModel({
      groups: [
        { id: 'a', label: LONG(1), color: '#ff0000' },
        { id: 'b', label: LONG(2), color: '#0000ff' },
      ],
      setLabel: 'leiden',
      value: 'z-score',
      unit: 'µm',
      result,
    })
    const { container } = render(<NeighbourhoodFigure plot={plot} />)

    for (const selector of [
      '.plots-heatmap-genes li',
      '.plots-heatmap-groups .plots-heatmap-label',
    ]) {
      const shown = labels(container, selector)
      expect(shown, selector).toEqual([
        expect.stringMatching(/T cell 1$/),
        expect.stringMatching(/T cell 2$/),
      ])
      for (const text of shown) expect(text.length).toBeLessThanOrEqual(24)
    }
    // The classes across have the room down the side has, not the genes'
    // 16ch, which cut the kept end off again.
    expect(container.querySelector('.plots-heatmap-genes')?.classList).toContain(
      'plots-heatmap-classes',
    )
    const css = readFileSync(join(process.cwd(), 'src', 'styles', 'shell.css'), 'utf8')
    const room = /\.plots-heatmap-classes li \{\s*max-height: (\d+)ch;/.exec(css)?.[1]
    expect(Number(room)).toBeGreaterThanOrEqual(SCREEN_LABEL_MAX_CHARS + 8)
  })
})
