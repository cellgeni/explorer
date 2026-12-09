import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { plotTestInput } from '../../test/plotFixtures'
import { testPlotsModel } from '../../test/sectionModels'
import { dotPlotModel } from './dotPlot'
import { heatmapModel } from './heatmap'
import { svgNode } from './svgMarkup'
import { SvgTree } from './SvgTree'
import { PlotsPanel } from './PlotsPanel'
import type { PlotScatterResult } from './plotScatter'
import type { PlotView } from './plotViews'
import { scatterPlotModel } from './scatterPlot'
import { violinPlotModel } from './violinPlot'

const input = { ...plotTestInput, scale: 'log1p' as const, valueLabel: 'log1p(counts)' }
const plot: PlotView = { kind: 'dot', model: dotPlotModel(input) }
const setOptions = [
  { id: 'analysis:cluster', label: 'cluster', classCount: 2, kind: 'loaded' as const },
]

describe('PlotsPanel (plan 22-D to 22-G)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('says what is missing in place of the plot', () => {
    render(<PlotsPanel plots={testPlotsModel()} />)

    expect(screen.getByText('Select genes in Cells › Genes to plot them.')).toBeVisible()
    expect(screen.getByRole('combobox', { name: 'Group by' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Export SVG' })).toBeDisabled()
  })

  it('draws the dot plot as a labelled image, and its numbers as a table', () => {
    const plots = testPlotsModel({
      message: null,
      plot,
      setOptions,
      setId: 'analysis:cluster',
      notes: ['1 hidden class left out.'],
    })
    const { rerender } = render(<PlotsPanel plots={plots} />)

    expect(
      screen.getByRole('img', {
        name: /Dot plot of Actb, Gad1 and Gapdh across 3 groups of cluster/,
      }),
    ).toBeVisible()
    expect(screen.getByText('1 hidden class left out.')).toBeVisible()
    fireEvent.click(screen.getByRole('switch', { name: 'Show numbers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    expect(plots.onShowNumbersChange).toHaveBeenCalledWith(true)
    expect(plots.onExportCsv).toHaveBeenCalledTimes(1)

    rerender(<PlotsPanel plots={{ ...plots, showNumbers: true }} />)
    const table = screen.getByRole('table', { name: /Dot plot of Actb/ })
    expect(
      within(table)
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual([
      'GroupGeneCells% expressingMean log1p(counts)',
      'ROI 1 (selection)Actb450%0.805',
      'AActb1050%0.549',
      'B & <C>Actb0––',
      'ROI 1 (selection)Gad140%0',
      'AGad11010%0.0693',
      'B & <C>Gad10––',
    ])
  })

  it('changes the set, scale, colour and gene order, and turns log1p off for scaled values', () => {
    const plots = testPlotsModel({
      setOptions: [
        { id: 'analysis:cluster', label: 'cluster', classCount: 3, kind: 'loaded' },
        {
          id: 'loaded-annotations',
          label: 'Loaded annotations',
          classCount: 1,
          kind: 'loaded',
        },
      ],
      setId: 'analysis:cluster',
      scale: 'stored',
      log1pAvailable: false,
    })
    render(<PlotsPanel plots={plots} />)

    fireEvent.change(screen.getByRole('combobox', { name: 'Group by' }), {
      target: { value: 'loaded-annotations' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Colour' }), {
      target: { value: 'per-gene' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Gene order' }), {
      target: { value: 'diagonal' },
    })

    expect(plots.onSetChange).toHaveBeenCalledWith('loaded-annotations')
    expect(plots.onColourChange).toHaveBeenCalledWith('per-gene')
    expect(plots.onGeneOrderChange).toHaveBeenCalledWith('diagonal')
    expect(screen.getByRole('option', { name: 'log1p' })).toBeDisabled()
    // Each term is defined beside its label (a11y-ui review ISS-149).
    for (const term of ['Scale', 'Colour', 'Gene order']) {
      expect(
        screen.getByRole('button', { name: `About ${term}` }),
      ).toHaveAccessibleDescription(/\S/)
    }
  })

  it('offers Cancel while reading and Try again after', () => {
    const reading = testPlotsModel({
      reading: true,
      message: 'Reading the selected genes…',
    })
    const { rerender } = render(<PlotsPanel plots={reading} />)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(reading.onCancel).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()

    const failed = testPlotsModel({ canRetry: true, geneErrors: ['Vim failed.'] })
    rerender(<PlotsPanel plots={failed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(failed.onRetry).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Vim failed.')).toBeVisible()
  })

  it('offers Read for a large read, titled with its size', () => {
    const plots = testPlotsModel({
      message:
        'Reading Gad1 reads about 180 MiB of the matrix, uncompressed. Read to go ahead.',
      confirmReadTitle: 'Read Gad1: about 180 MiB of the matrix',
    })
    render(<PlotsPanel plots={plots} />)

    expect(screen.getByText(/reads about 180 MiB/)).toBeVisible()
    const read = screen.getByRole('button', { name: 'Read' })
    expect(read).toHaveAttribute('title', 'Read Gad1: about 180 MiB of the matrix')
    fireEvent.click(read)
    expect(plots.onConfirmRead).toHaveBeenCalledTimes(1)
  })

  it('switches plots, with Include zeros for the violin in place of Colour', () => {
    const plots = testPlotsModel({
      message: null,
      plotKind: 'violin',
      plot: { kind: 'violin', model: violinPlotModel({ ...input, includeZeros: true }) },
      setOptions,
      setId: 'analysis:cluster',
    })
    render(<PlotsPanel plots={plots} />)

    expect(screen.getByRole('img', { name: /^Violin plot of Actb/ })).toBeVisible()
    expect(screen.queryByRole('combobox', { name: 'Colour' })).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Include zeros' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Plot' }), {
      target: { value: 'heatmap' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Export PNG' }))
    // a11y-ui review ISS-094, ISS-129: the files' background and PNG size.
    fireEvent.change(screen.getByRole('combobox', { name: 'Background' }), {
      target: { value: 'white' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'PNG size' }), {
      target: { value: '8' },
    })

    expect(plots.onIncludeZerosChange).toHaveBeenCalledWith(false)
    expect(plots.onPlotKindChange).toHaveBeenCalledWith('heatmap')
    expect(plots.onExportPng).toHaveBeenCalledTimes(1)
    expect(plots.onExportBackgroundChange).toHaveBeenCalledWith('white')
    expect(plots.onPngScaleChange).toHaveBeenCalledWith(8)
    expect(screen.getByRole('button', { name: 'Export PNG' })).toHaveAttribute(
      'title',
      'Download the plot as a PNG image, at 2× its size and 300 dpi',
    )
  })

  it('draws the heatmap on a canvas with text labels, and says what a tile holds', () => {
    const fillRect = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      setLineDash: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
    } as DOMRect)
    render(
      <PlotsPanel
        plots={testPlotsModel({
          message: null,
          plotKind: 'heatmap',
          plot: { kind: 'heatmap', model: heatmapModel(input) },
          setOptions,
          setId: 'analysis:cluster',
        })}
      />,
    )

    const image = screen.getByRole('img', { name: /^Heatmap of Actb/ })
    // Two genes read by the two groups with cells.
    expect(fillRect).toHaveBeenCalledTimes(4)
    expect(screen.getByText('B & <C>')).toBeInTheDocument()
    expect(screen.getByText('Mean log1p(counts)')).toBeInTheDocument()

    // The second gene's column, the first group's row.
    const canvas = image.querySelector('canvas') as HTMLCanvasElement
    fireEvent.pointerMove(canvas, { clientX: 30, clientY: 5 })
    expect(
      screen.getByText('ROI 1, Gad1: 4 cells, 0% expressing, mean log1p(counts) 0'),
    ).toBeInTheDocument()
    fireEvent.pointerLeave(canvas)
    expect(screen.queryByText(/^ROI 1, Gad1:/)).toBeNull()

    // a11y-ui review ISS-119: Escape hides the tip, and only the tip; it stays
    // hidden on that tile and comes back on another.
    const outside = vi.fn()
    document.body.addEventListener('keydown', outside)
    fireEvent.pointerMove(canvas, { clientX: 30, clientY: 5 })
    fireEvent.keyDown(canvas, { key: 'Escape' })
    expect(screen.queryByText(/^ROI 1, Gad1:/)).toBeNull()
    expect(outside).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPrevented: true }),
    )
    fireEvent.pointerMove(canvas, { clientX: 31, clientY: 6 })
    expect(screen.queryByText(/^ROI 1, Gad1:/)).toBeNull()
    fireEvent.pointerMove(canvas, { clientX: 5, clientY: 5 })
    expect(screen.getByText(/^ROI 1, Actb:/)).toBeInTheDocument()
    document.body.removeEventListener('keydown', outside)

    // a11y-ui review ISS-128: the image says what its colours mean, and the
    // plot box where the table is.
    expect(image).toHaveAccessibleDescription(/^Colour: mean log1p\(counts\), from /)
    expect(screen.getByRole('group', { name: 'Plot' })).toHaveAccessibleDescription(
      'Show numbers lists the numbers behind every mark as a table.',
    )
  })

  // a11y-ui review ISS-128: the marks of an SVG figure are not in the
  // accessibility tree, only its title and description.
  it('hides the marks of an SVG figure from the accessibility tree', () => {
    const { container } = render(
      <SvgTree
        node={svgNode('svg', { role: 'img', 'aria-labelledby': 't' }, [
          svgNode('title', { id: 't' }, ['A plot']),
          svgNode('g', {}, [
            svgNode('circle', { r: 2 }, [svgNode('title', {}, ['A mark'])]),
          ]),
        ])}
      />,
    )
    expect(container.querySelector('svg > g')).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelector('svg > title')).not.toHaveAttribute('aria-hidden')
  })
})

describe('Gene vs gene gate', () => {
  const scatter: PlotScatterResult = {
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
    groups: [{ cells: 6, sumX: 8, sumY: 4 }],
  }

  it('says when a side is typed past the other, and marks both fields', () => {
    const gate = { xMin: 8, xMax: 2, yMin: -Infinity, yMax: Infinity }
    render(
      <PlotsPanel
        plots={testPlotsModel({
          plotKind: 'scatter',
          plot: {
            kind: 'scatter',
            model: scatterPlotModel({
              result: scatter,
              classes: [{ label: 'T cells', color: '#ff0000' }],
              storedLabel: 'counts',
              setLabel: 'leiden',
              gate,
              gateCount: { cells: 0, groups: [0] },
              picture: null,
            }),
          },
          scatter: {
            noun: 'cells',
            genes: ['CD3E', 'CD8A'],
            xGene: 'CD3E',
            yGene: 'CD8A',
            onXGeneChange: () => undefined,
            onYGeneChange: () => undefined,
            storedLabel: 'counts',
            axisLabel: 'counts',
            gate,
            onGateChange: () => undefined,
            gateSummary: '0 of 6 cells in the gate (0%).',
            gateName: '',
            gatePlaceholder: 'Gate 1',
            onGateNameChange: () => undefined,
            canSaveGate: false,
            savingGate: false,
            onSaveGate: () => undefined,
            onQueryGate: null,
          },
        })}
      />,
    )
    const message = 'CD3E from is above CD3E to, so no cell can be in the gate.'

    // Kept, so the sides can be set in either order, but the gate line says
    // so and both fields point to it (a11y-ui review ISS-069).
    expect(screen.getByText(message)).toHaveAttribute('role', 'status')
    for (const name of ['CD3E from', 'CD3E to']) {
      const field = screen.getByRole('spinbutton', { name })
      expect(field).toHaveAttribute('aria-invalid', 'true')
      expect(field).toHaveAccessibleDescription(message)
    }
    expect(screen.getByRole('spinbutton', { name: 'CD8A from' })).not.toHaveAttribute(
      'aria-invalid',
    )
  })
})
