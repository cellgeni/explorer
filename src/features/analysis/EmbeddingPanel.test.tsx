import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asCellId } from '../../data/cellid'
import type { AnalysisEmbedding } from '../../data/analysisEmbeddings'
import { EmbeddingPanel } from './EmbeddingPanel'

const embedding: AnalysisEmbedding = {
  kind: 'umap',
  label: 'UMAP',
  sourcePath: 'analysis/umap/projection.csv',
  points: [
    { id: asCellId('aaaaaaaa-1'), x: 0, y: 0 },
    { id: asCellId('bbbbbbbb-2'), x: 10, y: 10 },
  ],
}

interface MockCanvasContext extends CanvasRenderingContext2D {
  readonly fillStyles: string[]
}

function canvasContext(): MockCanvasContext {
  const fillStyles: string[] = []
  const context = {
    fillStyles,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  } as unknown as MockCanvasContext

  Object.defineProperty(context, 'fillStyle', {
    get: () => fillStyles[fillStyles.length - 1] ?? '',
    set: (value: string) => {
      fillStyles.push(value)
    },
  })

  return context
}

describe('EmbeddingPanel', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvasContext())
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 320,
      bottom: 190,
      width: 320,
      height: 190,
      toJSON: () => ({}),
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('redraws at its new size when resized', () => {
    let notify: ResizeObserverCallback = () => undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          notify = callback
        }
        observe() {}
        disconnect() {}
      },
    )
    const { container } = render(
      <EmbeddingPanel
        embedding={embedding}
        roiElementIds={[]}
        selectedElementId={null}
        onSelectElement={vi.fn()}
      />,
    )
    const canvas = container.querySelector('canvas')
    expect(canvas?.width).toBe(320)

    vi.mocked(HTMLCanvasElement.prototype.getBoundingClientRect).mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 480,
      bottom: 300,
      width: 480,
      height: 300,
      toJSON: () => ({}),
    })
    act(() => {
      notify(
        [{ contentRect: { width: 480, height: 300 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      )
    })

    expect([canvas?.width, canvas?.height]).toEqual([480, 300])
    vi.unstubAllGlobals()
  })

  it('shows an empty state when no embedding is loaded', () => {
    render(
      <EmbeddingPanel
        embedding={null}
        annotationStyles={[]}
        roiElementIds={[]}
        selectedElementId={null}
        onSelectElement={vi.fn()}
      />,
    )

    expect(screen.getByText('No embedding loaded')).toBeInTheDocument()
  })

  it('renders embedding summary and selects the nearest point from the canvas', () => {
    const onSelectCell = vi.fn()

    render(
      <EmbeddingPanel
        embedding={embedding}
        annotationStyles={[]}
        roiElementIds={['aaaaaaaa-1']}
        selectedElementId="bbbbbbbb-2"
        onSelectElement={onSelectCell}
      />,
    )

    expect(
      screen.getByRole('img', { name: 'UMAP embedding, 2 cells' }),
    ).toBeInTheDocument()
    expect(screen.getByText('ROI').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Selected').nextElementSibling).toHaveTextContent('1')

    fireEvent.pointerDown(screen.getByRole('img'), { clientX: 308, clientY: 12 })

    expect(onSelectCell).toHaveBeenCalledWith('bbbbbbbb-2')
  })

  // a11y-ui review ISS-060: the arrow keys move a crosshair and Enter picks
  // the point nearest it, within 16 px.
  it('selects the point nearest its crosshair on Enter', async () => {
    const onSelectCell = vi.fn()
    render(
      <EmbeddingPanel
        embedding={embedding}
        annotationStyles={[]}
        roiElementIds={[]}
        selectedElementId={null}
        onSelectElement={onSelectCell}
      />,
    )
    const plot = screen.getByRole('img', { name: 'UMAP embedding, 2 cells' })
    expect(plot).toHaveAttribute('tabindex', '0')
    expect(plot).toHaveAccessibleDescription(/^Arrow keys move the crosshair/)
    const announcer = () => document.getElementById('app-announcer')

    // At the centre, nothing is within reach.
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(onSelectCell).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(announcer()).toHaveTextContent(
        'No cell at the crosshair. Move it with the arrow keys.',
      )
    })

    // To 92.5 % across and 7.5 % down: 12 px from the point at the top right.
    for (let step = 0; step < 4; step += 1) {
      fireEvent.keyDown(plot, { key: 'ArrowRight', shiftKey: true })
      fireEvent.keyDown(plot, { key: 'ArrowUp', shiftKey: true })
    }
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.keyDown(plot, { key: 'ArrowUp' })
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(onSelectCell).toHaveBeenCalledWith('bbbbbbbb-2')
    await waitFor(() => {
      expect(announcer()).toHaveTextContent('Selected cell bbbbbbbb-2.')
    })
  })

  // a11y-ui review ISS-120: axis names, a key for the classes, and exports.
  it('names its axes, keys its classes and offers CSV and PNG', () => {
    render(
      <EmbeddingPanel
        embedding={embedding}
        annotationStyles={[
          {
            id: 'tumour',
            label: 'Tumour',
            cellIds: [asCellId('aaaaaaaa-1')],
            color: '#0072b2',
          },
        ]}
        roiElementIds={[]}
        selectedElementId={null}
        onSelectElement={vi.fn()}
      />,
    )
    expect(screen.getByText('UMAP 1')).toBeInTheDocument()
    expect(screen.getByText('UMAP 2')).toBeInTheDocument()
    const classes = screen.getByRole('list', { name: 'Embedding classes' })
    expect(classes).toHaveTextContent('Tumour')
    expect(classes).toHaveTextContent('In no shown class')
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Export PNG' })).toBeInTheDocument()
  })

  it('draws sampled embedding points with loaded annotation colors', () => {
    const context = canvasContext()
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(context)

    render(
      <EmbeddingPanel
        embedding={embedding}
        annotationStyles={[
          {
            id: 'annotation:t-cell',
            cellIds: [asCellId('aaaaaaaa-1')],
            color: '#123456',
          },
        ]}
        roiElementIds={[]}
        selectedElementId={null}
        onSelectElement={vi.fn()}
      />,
    )

    expect(context.fillStyles).toContain('rgba(18, 52, 86, 0.82)')
    expect(context.fillStyles).toContain('rgba(72, 68, 58, 0.34)')
  })

  it('labels Visium HD embedding points as bins', () => {
    render(
      <EmbeddingPanel
        embedding={embedding}
        annotationStyles={[]}
        roiElementIds={[]}
        selectedElementId={null}
        elementLabel="bins"
        onSelectElement={vi.fn()}
      />,
    )

    expect(
      screen.getByRole('img', { name: 'UMAP embedding, 2 bins' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Bins').nextElementSibling).toHaveTextContent('2')
  })
})
