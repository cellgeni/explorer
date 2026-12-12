import { describe, expect, it } from 'vitest'
import { micrometers } from '../../data/coords'
import type { ViewerLegendSection } from '../../components/viewerLegendTypes'
import type { OverviewViewState } from '../../rendering/deckLayerTypes'
import {
  cssGradientStops,
  estimateTextWidth,
  fitText,
  wrapText,
  screenshotOverlayPaint,
  screenshotOverlaySvg,
  screenshotMeasurement,
  screenshotSceneOverlaySvg,
  screenshotSelectionPaths,
  type ScreenshotInclude,
  type ScreenshotOverlayModels,
} from './screenshotOverlay'
import type { ScreenshotSnapshot } from './screenshotRun'
import type { ScreenshotScene } from './screenshotScene'

const frame = { width: 800, height: 600 }
const ALL: ScreenshotInclude = {
  scaleBar: true,
  legend: true,
  axes: true,
  selections: true,
  measurement: true,
  names: true,
}
const NONE: ScreenshotInclude = {
  scaleBar: false,
  legend: false,
  axes: false,
  selections: false,
  measurement: false,
  names: false,
}
const paint = screenshotOverlayPaint('canvas', null)
const measure = estimateTextWidth

const categories: ViewerLegendSection = {
  kind: 'categories',
  id: 'clusters',
  title: 'Clusters',
  items: [
    { id: 'a', label: 'Astrocytes', color: '#ff0000', count: 1200, visible: true },
    { id: 'b', label: 'Neurons <deep>', color: '#00ff00', count: 30, visible: true },
    { id: 'c', label: 'Hidden class', color: '#0000ff', count: 9, visible: false },
  ],
  moreCount: 4,
}
const expression: ViewerLegendSection = {
  kind: 'continuous',
  id: 'expression',
  title: 'SNAP25',
  detail: 'Counts per cell',
  gradient:
    'linear-gradient(90deg, rgba(0, 0, 4, 1) 0%, rgba(187, 55, 84, 1) 50%, #fcfdbf 100%)',
  min: '0',
  max: '12',
}
const models: ScreenshotOverlayModels = {
  scaleBar: { label: '50 µm', widthPixels: 80 },
  axes: {
    x: [{ position: 120, label: '1,000' }],
    y: [{ position: 300, label: '2,000' }],
    unitLabel: 'µm',
  },
  legend: [expression, categories],
  selections: [
    { d: 'M0 0L10 10Z', color: '#f0c84b', saved: false },
    { d: 'M5 5L20 20Z', color: '#58a6ff', saved: true },
  ],
}

describe('screenshot overlays (plan 27, task E)', () => {
  it('draws nothing when nothing is included', () => {
    expect(screenshotOverlaySvg(frame, models, NONE, paint, measure)).toBeNull()
  })

  it('draws the frame’s marks in CSS pixels', () => {
    const svg = screenshotOverlaySvg(frame, models, ALL, paint, measure) ?? ''

    expect(svg).toMatch(/^<svg [^>]*width="800" height="600" viewBox="0 0 800 600"/)
    expect(svg).toContain('>50 µm</text>')
    expect(svg).toContain('>1,000</text>')
    expect(svg).toContain('rotate(-90)')
    expect(svg).toContain('>SNAP25</text>')
    expect(svg).toContain('>Counts per cell</text>')
    expect(svg).toContain('<stop offset="0.5" stop-color="rgba(187, 55, 84, 1)"/>')
    expect(svg).toContain('>Astrocytes</text>')
    expect(svg).toContain('>1,200</text>')
  })

  it('leaves hidden classes out of the legend and counts the rest as more', () => {
    const svg = screenshotOverlaySvg(frame, models, ALL, paint, measure) ?? ''

    expect(svg).not.toContain('Hidden class')
    expect(svg).toContain('>+4 more</text>')
  })

  it('prints the Python layers as a list and a scale per ramp (plan 29-D8)', () => {
    const python: ViewerLegendSection = {
      kind: 'python',
      id: 'python',
      title: 'Python',
      noun: { singular: 'cell', plural: 'cells' },
      items: [
        {
          id: 'color:ROI picks',
          label: 'ROI picks',
          count: 4,
          swatch: { kind: 'color', color: '#ffa500' },
        },
        {
          id: 'color:Result',
          label: 'Result',
          count: 5,
          swatch: {
            kind: 'ramp',
            gradient: 'linear-gradient(90deg, #008000, #d9ecd9)',
            min: '0',
            max: '250',
          },
        },
      ],
    }
    const svg =
      screenshotOverlaySvg(frame, { ...models, legend: [python] }, ALL, paint, measure) ??
      ''

    expect(svg).toContain('>Python</text>')
    expect(svg).toContain('>ROI picks</text>')
    expect(svg).toContain('fill="#ffa500"')
    expect(svg).toContain('>Python: Result</text>')
    expect(svg).toContain('>5 cells</text>')
    expect(svg).toContain('>250</text>')
  })

  it('escapes text and colours', () => {
    const svg = screenshotOverlaySvg(frame, models, ALL, paint, measure) ?? ''

    expect(svg).toContain('Neurons &lt;deep&gt;')
    expect(svg).not.toContain('<deep>')
  })

  it('writes a label with characters XML forbids as markup an SVG parser reads', () => {
    const forbidden: ViewerLegendSection = {
      kind: 'categories',
      id: 'clusters',
      title: 'Clusters\u0002',
      items: [{ id: 'a', label: 'A\u0001B', color: '#ff0000', count: 3, visible: true }],
      moreCount: 0,
    }
    const svg =
      screenshotOverlaySvg(
        frame,
        { ...models, legend: [forbidden] },
        ALL,
        paint,
        measure,
      ) ?? ''
    const document = new DOMParser().parseFromString(svg, 'image/svg+xml')

    expect(document.querySelector('parsererror')).toBeNull()
    expect(svg).toContain('>A\uFFFDB</text>')
    expect(svg).toContain('>Clusters\uFFFD</text>')
    expect(document.querySelectorAll('text').length).toBeGreaterThan(2)
  })

  it('dashes saved selections and fills the active one', () => {
    const svg =
      screenshotOverlaySvg(
        frame,
        models,
        { ...NONE, selections: true },
        paint,
        measure,
      ) ?? ''

    expect(svg).toContain(
      '<path d="M5 5L20 20Z" fill="none" stroke="#58a6ff" stroke-width="1.5" stroke-dasharray="6 4"',
    )
    expect(svg).toContain(
      '<path d="M0 0L10 10Z" fill="#f0c84b" fill-opacity="0.15" stroke="#f0c84b"',
    )
  })

  it('puts the scale bar at the bottom right and the legend at the bottom left', () => {
    const scaleBar =
      screenshotOverlaySvg(frame, models, { ...NONE, scaleBar: true }, paint, measure) ??
      ''
    const legend =
      screenshotOverlaySvg(frame, models, { ...NONE, legend: true }, paint, measure) ?? ''
    const box = (svg: string) => {
      const match = /<rect x="([\d.]+)" y="([\d.]+)" width="(\d+)" height="(\d+)"/.exec(
        svg,
      )
      return match === null ? null : match.slice(1).map(Number)
    }
    const [barX, barY, barWidth, barHeight] = box(scaleBar) ?? []
    const [legendX, legendY, , legendHeight] = box(legend) ?? []

    // Boxes are drawn half a pixel in, so their 1 px borders are crisp.
    expect((barX ?? 0) + (barWidth ?? 0)).toBe(frame.width - 12.5)
    expect((barY ?? 0) + (barHeight ?? 0)).toBe(frame.height - 12.5)
    expect(legendX).toBe(12.5)
    expect((legendY ?? 0) + (legendHeight ?? 0)).toBe(frame.height - 12.5)
  })

  it('turns the boxes white with dark text on a white background (D8)', () => {
    const white = screenshotOverlayPaint('white', null)

    expect(white.background).toBe('#ffffff')
    expect(white.box).toBe('#ffffff')
    expect(white.text).not.toBe(paint.text)
    expect(screenshotOverlayPaint('transparent', null).background).toBeNull()
    expect(paint.background).toBe('#000')
  })

  it('reads the stops of the app’s gradients', () => {
    expect(
      cssGradientStops('linear-gradient(90deg, rgba(1, 2, 3, 0.5) 0%, #fff 100%)'),
    ).toEqual([
      { offset: 0, color: 'rgba(1, 2, 3, 0.5)' },
      { offset: 1, color: '#fff' },
    ])
    expect(cssGradientStops('linear-gradient(to right, red, green, blue)')).toEqual([
      { offset: 0, color: 'red' },
      { offset: 0.5, color: 'green' },
      { offset: 1, color: 'blue' },
    ])
  })

  // a11y-ui review ISS-131: a figure names every colour it uses, in more
  // columns where the frame is short.
  it('lists every shown class, in columns where the frame is short', () => {
    const many: ViewerLegendSection = {
      kind: 'categories',
      id: 'cell_type',
      title: 'cell_type',
      items: Array.from({ length: 15 }, (_, index) => ({
        id: `c${index.toString()}`,
        label: `Class ${index.toString()}`,
        color: '#336699',
        count: 100 + index,
        visible: true,
      })),
    }
    const tall =
      screenshotOverlaySvg(frame, { ...models, legend: [many] }, ALL, paint, measure) ??
      ''
    for (let index = 0; index < 15; index += 1) {
      expect(tall).toContain(`>Class ${index.toString()}</text>`)
    }
    expect(tall).not.toContain(' more</text>')

    // 200 px high: 12 rows do not fit, so the list runs on to the right.
    const short = { width: 800, height: 200 }
    const svg =
      screenshotOverlaySvg(short, { ...models, legend: [many] }, ALL, paint, measure) ??
      ''
    expect(svg).toContain('>Class 14</text>')
    expect(svg).not.toContain(' more</text>')
    const xs = [...svg.matchAll(/<text x="([\d.]+)"[^>]*>Class \d+<\/text>/g)].map(
      (match) => Number(match[1]),
    )
    expect(new Set(xs).size).toBeGreaterThan(1)
  })

  // a11y-ui review ISS-137: a long caption wraps rather than being cut, and
  // a printed note is drawn while a plain note is not.
  it('wraps a long caption and prints a note marked to print', () => {
    const font = '400 11px sans-serif'
    expect(
      wrapText('Each section up to its own 95th percentile', 120, font, measure),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/^Each section/)]))
    expect(
      wrapText('Each section up to its own 95th percentile', 120, font, measure).length,
    ).toBeGreaterThan(1)

    const svg =
      screenshotOverlaySvg(
        frame,
        {
          ...models,
          legend: [
            { kind: 'note', id: 'tip', text: 'Choose a gene in Cells.' },
            { kind: 'note', id: 'facts', text: '7 sections; depth ×32', printed: true },
          ],
        },
        ALL,
        paint,
        measure,
      ) ?? ''
    expect(svg).toContain('7 sections; depth ×32')
    expect(svg).not.toContain('Choose a gene')
  })

  it('cuts text to fit with an ellipsis', () => {
    const font = '400 10px sans-serif'

    expect(fitText('Astrocytes', 100, font, measure)).toBe('Astrocytes')
    expect(fitText('Oligodendrocyte precursors', 60, font, measure)).toBe('Oligodend…')
  })

  it('draws the Measure line, its ends and its length as the screen does', () => {
    const withLine: ScreenshotOverlayModels = {
      ...models,
      measurement: {
        start: { x: 100, y: 200 },
        end: { x: 300, y: 200 },
        label: '42.5 µm',
        labelAt: { x: 200, y: 192 },
      },
    }
    const svg =
      screenshotOverlaySvg(
        frame,
        withLine,
        { ...NONE, measurement: true },
        paint,
        measure,
      ) ?? ''

    // The dark line under it, then the line.
    expect(svg).toContain(
      '<line x1="100" y1="200" x2="300" y2="200" stroke="rgb(0 0 0 / 0.85)" stroke-width="4"',
    )
    expect(svg).toContain(
      '<line x1="100" y1="200" x2="300" y2="200" stroke="#25aca6" stroke-width="2"',
    )
    expect(svg.match(/<circle [^>]*r="3"/g)).toHaveLength(2)
    expect(svg).toContain('>42.5 µm</text>')
    // Its box sits above the midpoint, its bottom at the label's anchor.
    const [, , y, , height] =
      /<rect x="([\d.]+)" y="([\d.]+)" width="(\d+)" height="(\d+)"/
        .exec(svg)
        ?.map(Number) ?? []
    expect((y ?? 0) - 0.5 + (height ?? 0) + 1).toBe(192)

    expect(
      screenshotOverlaySvg(
        frame,
        withLine,
        { ...ALL, measurement: false },
        paint,
        measure,
      ),
    ).not.toContain('42.5 µm')
    expect(
      screenshotOverlaySvg(frame, models, { ...NONE, measurement: true }, paint, measure),
    ).toBeNull()
  })

  it('keeps the Measure line’s length inside the frame near an edge', () => {
    const svg =
      screenshotOverlaySvg(
        frame,
        {
          ...models,
          measurement: {
            start: { x: 0, y: 300 },
            end: { x: 10, y: 300 },
            label: '1,234.5 µm',
            labelAt: { x: 8, y: 292 },
          },
        },
        { ...NONE, measurement: true },
        paint,
        measure,
      ) ?? ''
    const [, x] = /<rect x="([\d.]+)"/.exec(svg)?.map(Number) ?? []

    expect(x).toBeGreaterThanOrEqual(4)
  })

  it('places a finished Measure line in the frame, and none without one', () => {
    const viewState: OverviewViewState = {
      target: [50, -50, 0],
      zoom: 1,
      minZoom: -10,
      maxZoom: 10,
    }
    const line = {
      start: { x: micrometers(40), y: micrometers(50) },
      end: { x: micrometers(60), y: micrometers(50) },
    }

    expect(
      screenshotMeasurement(line, viewState, { width: 100, height: 100 }, 'um', 1, 'µm'),
    ).toEqual({
      start: { x: 30, y: 50 },
      end: { x: 70, y: 50 },
      label: '20 µm',
      labelAt: { x: 50, y: 42 },
    })
    // In image pixels of 0.5 µm, as the main view's Measure reads them.
    expect(
      screenshotMeasurement(line, viewState, { width: 100, height: 100 }, 'px', 0.5, 'µm')
        ?.label,
    ).toBe('40 px')
    expect(
      screenshotMeasurement(null, viewState, { width: 100, height: 100 }, 'um', 1, 'µm'),
    ).toBeNull()
  })

  it('draws saved selections dashed and the card’s own as it is drawn', () => {
    const viewState: OverviewViewState = {
      target: [50, -50, 0],
      zoom: 0,
      minZoom: -10,
      maxZoom: 10,
    }
    const box = {
      kind: 'box' as const,
      bbox: {
        minX: micrometers(10),
        maxX: micrometers(20),
        minY: micrometers(10),
        maxY: micrometers(20),
      },
    }
    const paths = screenshotSelectionPaths(
      [
        { id: 'saved', color: '#58a6ff', active: false, selection: box },
        { id: 'active', color: '#f0c84b', active: true, selection: box },
      ],
      box,
      '#f0c84b',
      viewState,
      { width: 100, height: 100 },
    )

    expect(paths.map((path) => [path.color, path.saved])).toEqual([
      ['#58a6ff', true],
      ['#f0c84b', false],
    ])
    expect(paths[0]?.d).toBe('M 10.00 10.00 L 20.00 10.00 L 20.00 20.00 L 10.00 20.00 Z')
  })

  it('draws each viewer’s marks where it lies, cut to it, with its name', () => {
    const view = (overlays: ScreenshotOverlayModels) =>
      ({ overlays }) as unknown as ScreenshotSnapshot
    const scene: ScreenshotScene = {
      frame: { width: 801, height: 300 },
      views: [
        {
          snapshot: view(models),
          name: 'Main <A>',
          x: 0,
          y: 0,
          frame: { width: 400, height: 300 },
        },
        {
          snapshot: view({
            scaleBar: { label: '20 µm', widthPixels: 60 },
            axes: null,
            legend: [],
            selections: [],
          }),
          name: 'Beside',
          x: 401,
          y: 0,
          frame: { width: 400, height: 300 },
        },
      ],
      loadingNames: [],
      unscaledNames: [],
      viewChangedAt: 0,
    }
    const svg = screenshotSceneOverlaySvg(scene, ALL, paint, measure) ?? ''

    expect(svg).toMatch(/^<svg [^>]*width="801" height="300"/)
    expect(svg).toContain(
      '<svg x="0" y="0" width="400" height="300" viewBox="0 0 400 300" overflow="hidden">',
    )
    expect(svg).toContain(
      '<svg x="401" y="0" width="400" height="300" viewBox="0 0 400 300" overflow="hidden">',
    )
    expect(svg).toContain('>Main &lt;A&gt;</text>')
    expect(svg).toContain('>Beside</text>')
    expect(svg).toContain('>50 µm</text>')
    expect(svg).toContain('>20 µm</text>')
    // Gradient IDs stay apart between viewers.
    expect(svg).toContain('id="view-0-legend-gradient-0"')

    const unnamed = screenshotSceneOverlaySvg(
      scene,
      { ...ALL, names: false },
      paint,
      measure,
    )
    expect(unnamed).not.toContain('>Beside</text>')
  })

  it('draws the main view alone as before, without a name', () => {
    const snapshot = { overlays: models } as unknown as ScreenshotSnapshot
    const scene: ScreenshotScene = {
      frame,
      views: [{ snapshot, name: null, x: 0, y: 0, frame }],
      loadingNames: [],
      unscaledNames: [],
      viewChangedAt: 0,
    }

    expect(screenshotSceneOverlaySvg(scene, ALL, paint, measure)).toBe(
      screenshotOverlaySvg(frame, models, ALL, paint, measure),
    )
  })
})
