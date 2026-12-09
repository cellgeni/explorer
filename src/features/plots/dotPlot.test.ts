import { describe, expect, it } from 'vitest'
import {
  plotGeneStatsFor,
  plotTestInput as input,
  testExportPaint as exportPaint,
} from '../../test/plotFixtures'
import { dotPlotModel, dotPlotSvg, dotRadius, meansPlotTable } from './dotPlot'
import { heatmapModel, heatmapRowHeight, heatmapSvg } from './heatmap'
import { documentPlotPaint, plotFileName, plotStatsCsv } from './plotExport'
import {
  formatCellCount,
  formatPercent,
  PANEL_PLOT_PAINT,
  truncateLabel,
} from './plotModel'
import { svgDocument, svgMarkup, svgNode } from './svgMarkup'

function parse(markup: string): Document {
  return new DOMParser().parseFromString(markup, 'image/svg+xml')
}

describe('dot plot (plan 22-E)', () => {
  it('takes means with zeros counted and colours them on one range', () => {
    const model = dotPlotModel(input)
    const actbRoi = model.cells.find(
      (cell) => cell.geneIndex === 0 && cell.groupIndex === 0,
    )

    expect(actbRoi).toMatchObject({ percent: 50, mean: 2, intensity: 1 })
    expect(model.colourRange).toEqual({ low: 0, high: 2 })
    // Genes still reading have no dots; empty groups have no share.
    expect(model.cells.some((cell) => cell.geneIndex === 2)).toBe(false)
    expect(model.cells.find((cell) => cell.groupIndex === 2)?.percent).toBeNull()
    expect(model.summary).toBe(
      'Dot plot of Actb, Gad1 and Gapdh across 3 groups of cluster',
    )
  })

  it('scales each gene from its lowest to highest mean when asked', () => {
    const model = dotPlotModel({ ...input, colour: 'per-gene' })
    const gad1 = model.cells.filter((cell) => cell.geneIndex === 1 && cell.mean !== null)

    expect(model.colourRange).toBeNull()
    expect(gad1.map((cell) => cell.intensity)).toEqual([0, 1])
  })

  it('scales a gene expressed in every group from its lowest mean, not 0', () => {
    // Class A holds rows 0–1, class B rows 2–3.
    const rows = ['a1', 'a2', 'b1', 'b2']
    const groups = { selection: null, classes: [rows.slice(0, 2), rows.slice(2)] }
    const model = dotPlotModel({
      ...input,
      colour: 'per-gene',
      scale: 'stored',
      groups: input.groups.slice(1),
      genes: [
        // Means 5 and 6.
        {
          gene: 'Actb',
          stats: plotGeneStatsFor('Actb', rows, groups, [
            [0, 5],
            [1, 5],
            [2, 6],
            [3, 6],
          ]),
        },
        // One mean everywhere.
        {
          gene: 'Gapdh',
          stats: plotGeneStatsFor('Gapdh', rows, groups, [
            [0, 8],
            [1, 8],
            [2, 8],
            [3, 8],
          ]),
        },
      ],
    })
    const intensities = (geneIndex: number) =>
      model.cells
        .filter((cell) => cell.geneIndex === geneIndex)
        .map((cell) => cell.intensity)

    expect(intensities(0)).toEqual([0, 1])
    expect(intensities(1)).toEqual([0, 0])
  })

  it('never rounds a share above 0 to 0%, or one below 100 to 100%', () => {
    expect(formatPercent(0.01)).toBe('<0.1%')
    expect(formatPercent(99.99)).toBe('>99.9%')
    expect([0, 0.05, 50, 99.9, 100].map(formatPercent)).toEqual([
      '0%',
      '0.1%',
      '50%',
      '99.9%',
      '100%',
    ])
    expect(formatCellCount(1)).toBe('1 cell')
    expect(formatCellCount(1_000)).toBe('1,000 cells')
  })

  it('draws a dot per group and gene with cells expressing, each with a title', () => {
    const svg = dotPlotSvg(dotPlotModel(input), PANEL_PLOT_PAINT, 'test')
    const document = parse(
      svgMarkup({ ...svg, attrs: { ...svg.attrs, xmlns: 'http://www.w3.org/2000/svg' } }),
    )
    const root = document.documentElement
    // Two genes read, by two groups with cells; Gad1 in ROI 1 has none.
    const dots = root.querySelectorAll('g > circle[r]:not([fill-opacity])')

    expect(root.getAttribute('role')).toBe('img')
    expect(root.getAttribute('aria-labelledby')).toBe('test-title test-desc')
    expect(dots).toHaveLength(3)
    expect(
      [...root.querySelectorAll('title')].map((title) => title.textContent),
    ).toContain('ROI 1, Actb: 4 cells, 50% expressing, mean counts 2')
    expect(root.querySelector('line.plot-rule')).not.toBeNull()
    expect(root.textContent).toContain('B & <C>')
  })

  it('writes a file with colours and the font inlined', () => {
    const markup = svgDocument(dotPlotSvg(dotPlotModel(input), exportPaint, 'dot-plot'))
    const root = parse(markup).documentElement

    expect(markup.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(root.querySelector('parsererror')).toBeNull()
    expect(root.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg')
    expect(root.getAttribute('font-family')).toBe('Avenir Next, sans-serif')
    expect(root.querySelector('[class]')).toBeNull()
    expect(root.querySelector('rect')?.getAttribute('fill')).toBe('#ffffff')
    expect(root.querySelectorAll('linearGradient stop')).toHaveLength(5)
  })

  it('sizes dots by area and cuts long labels', () => {
    expect(dotRadius(100)).toBeCloseTo(4 * dotRadius(6.25))
    expect(dotRadius(0)).toBe(0)
    // Cut in the middle, at spaces where near, so the end that tells a
    // family of names apart stays (ISS-125).
    expect(truncateLabel('Normal Epithelium', 8)).toBe('Norm…ium')
    expect(truncateLabel('CD4-positive, alpha-beta memory T cell 1', 24)).toBe(
      'CD4-positive…T cell 1',
    )
    expect(truncateLabel('CD4-positive, alpha-beta memory T cell 2', 24)).not.toBe(
      truncateLabel('CD4-positive, alpha-beta memory T cell 1', 24),
    )
    expect(truncateLabel('Short', 24)).toBe('Short')
  })

  it('names the labels it shortened in its description (ISS-125)', () => {
    const long = 'CD4-positive, alpha-beta memory T cell 1'
    const model = dotPlotModel({
      ...input,
      groups: input.groups.map((group, index) =>
        index === 0 ? { ...group, label: long } : group,
      ),
    })
    expect(model.description).toContain(`Labels shortened in the figure: ${long}.`)
    expect(dotPlotModel(input).description).not.toContain('Labels shortened')
  })
})

describe('heatmap (plan 22-G)', () => {
  it('colours each group mean, and writes a tile for each group with cells', () => {
    const model = heatmapModel(input)
    const root = parse(
      svgDocument(heatmapSvg(model, exportPaint, 'heatmap')),
    ).documentElement
    // A tile per gene read and group with cells: two genes by two groups.
    // Swatches are the groups' hex colours; tiles are the palette's.
    const tiles = root.querySelectorAll('rect[fill^="rgb"]')

    expect(model.summary).toBe(
      'Heatmap of Actb, Gad1 and Gapdh across 3 groups of cluster',
    )
    expect(
      model.cells.find((cell) => cell.geneIndex === 0 && cell.groupIndex === 0),
    ).toMatchObject({
      mean: 2,
      intensity: 1,
    })
    expect(root.querySelector('parsererror')).toBeNull()
    expect(tiles).toHaveLength(4)
    // No size legend: only the colour bar.
    expect(root.querySelectorAll('circle')).toHaveLength(0)
    expect(root.querySelectorAll('linearGradient')).toHaveLength(1)
    expect(meansPlotTable(model).rows).toHaveLength(6)
  })

  it('makes rows shorter past the dot plot’s classes', () => {
    expect(heatmapRowHeight(61)).toBe(22)
    expect(heatmapRowHeight(500)).toBe(12)
  })
})

describe('plot exports (plan 22-H)', () => {
  it('writes each group and gene on the plot’s scale, with quartiles', () => {
    const csv = plotStatsCsv({
      setLabel: 'cluster',
      groups: input.groups,
      genes: input.genes,
      scale: 'stored',
      valueLabel: 'counts',
    })

    expect(csv.split('\n').slice(0, 3)).toEqual([
      'set,group,group_kind,gene,values,cells,cells_expressing,percent_expressing,mean,median,q1,q3,min,max,median_expressing,q1_expressing,q3_expressing',
      ',ROI 1,selection,Actb,counts,4,2,50,2,2,0,4,0,4,4,4,4',
      'cluster,A,class,Actb,counts,10,5,50,1,1,0,2,0,2,2,2,2',
    ])
    expect(csv).toContain('cluster,B & <C>,class,Actb,counts,0,0,,,,,,,,,,')
    expect(csv).not.toContain('Gapdh')
  })

  it('writes log1p numbers when the plot shows log1p', () => {
    const csv = plotStatsCsv({
      setLabel: 'cluster',
      groups: input.groups,
      genes: input.genes,
      scale: 'log1p',
      valueLabel: 'log1p(counts)',
    })

    expect(csv.split('\n')[1]).toBe(
      ',ROI 1,selection,Actb,log1p(counts),4,2,50,0.804719,0.804719,0,1.60944,0,1.60944,1.60944,1.60944,1.60944',
    )
  })

  it('names files after the dataset, plot and set', () => {
    expect(
      plotFileName(
        'https://example.test/data/heart.h5ad',
        'dot-plot',
        'Cell type',
        'svg',
      ),
    ).toBe('heart-dot-plot-cell-type.svg')
    expect(plotFileName('https://example.test/run/', 'violin', null, 'png')).toBe(
      'run-violin.png',
    )
  })

  it('names files from the decoded file name, keeping versions and any script', () => {
    expect(
      plotFileName(
        'https://example.test/data/Brain%20section%201.h5ad',
        'dot-plot',
        'Cell type',
        'svg',
      ),
    ).toBe('brain-section-1-dot-plot-cell-type.svg')
    expect(
      plotFileName('https://example.test/atlas.v2.h5ad', 'violin', null, 'csv'),
    ).toBe('atlas-v2-violin.csv')
    expect(
      plotFileName('https://example.test/run.sdata.zarr.zip', 'heatmap', 'Leiden', 'png'),
    ).toBe('run-heatmap-leiden.png')
    expect(
      plotFileName('https://example.test/%E8%82%BA.h5ad', 'dot-plot', '细胞类型', 'svg'),
    ).toBe('肺-dot-plot-细胞类型.svg')
    expect(plotFileName('https://example.test/data/x.h5ad', 'violin', '***', 'csv')).toBe(
      'x-violin-set.csv',
    )
  })

  it('writes a file that parses when a name holds a character XML does not allow', () => {
    const svg = dotPlotSvg(
      dotPlotModel({
        ...input,
        groups: input.groups.map((group, index) =>
          index === 1 ? { ...group, label: 'A\u000B\u0000\uFFFE' } : group,
        ),
      }),
      PANEL_PLOT_PAINT,
      'test',
    )
    const document = parse(svgDocument(svg))

    expect(document.querySelector('parsererror')).toBeNull()
    expect(document.documentElement.textContent).toContain('A\uFFFD\uFFFD\uFFFD')
  })

  // a11y-ui review ISS-094: the exports' background.
  it('writes a white or a transparent file with dark text', () => {
    const svg = (background: 'dark' | 'white' | 'transparent') =>
      parse(
        svgDocument(
          dotPlotSvg(dotPlotModel(input), documentPlotPaint(background), 'dot-plot'),
        ),
      )
    const firstRect = (document: Document) =>
      document.documentElement.querySelector(':scope > rect')?.getAttribute('fill')
    const textFill = (document: Document) =>
      document.querySelector('text')?.getAttribute('fill')

    expect(firstRect(svg('white'))).toBe('#ffffff')
    expect(textFill(svg('white'))).toBe('#1b1a17')
    expect(firstRect(svg('transparent'))).toBeUndefined()
    expect(textFill(svg('transparent'))).toBe('#1b1a17')
    expect(documentPlotPaint('transparent')).toMatchObject({
      background: null,
      dark: false,
    })
    expect(documentPlotPaint('dark').dark).toBe(true)
  })

  // a11y-ui review ISS-129: editors that predate SVG 2 read xlink:href.
  it('writes an image link as href and xlink:href', () => {
    const markup = svgDocument(
      svgNode('svg', {}, [svgNode('g', {}, [svgNode('image', { href: 'data:x' })])]),
    )
    expect(markup).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"')
    expect(markup).toContain('<image href="data:x" xlink:href="data:x"')
    expect(parse(markup).querySelector('parsererror')).toBeNull()
  })
})
