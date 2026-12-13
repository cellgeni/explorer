import type { Color } from '@deck.gl/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkedViewChannel } from '../../components/linkedView'
import { imagePixels, micrometers } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { DatasetCollectionEntry } from '../../datasets/datasetCollection'
import type { SpatialElement } from '../../datasets/spatialDataset'
import { previewBounds, type PreviewCells } from './collectionPreviewData'
import type { CollectionPreviewStore, PreviewEntry } from './collectionPreviewStore'
import { LinkedSections, type LinkedSectionsColoring } from './LinkedSections'
import { LINKED } from './linkedSectionsModel'
import { SectionStackViewer } from './SectionStackViewer'
import { ScreenshotRunner } from '../screenshot/screenshotRunner'
import type { PanelBoundaryLoaders } from './panelBoundaries'
import { DEFAULT_STACK_IMAGE_OPACITY } from './stackImageModel'
import type { PanelImage } from './panelImage'
import type { PanelImageLoaders } from './usePanelImage'
import type { StackTranscriptLoaders } from './useStackTranscripts'

interface DeckProps {
  readonly views?: { readonly id?: string }
  readonly onHover?: (info: unknown) => void
  readonly onClick?: (info: unknown) => void
  readonly onInteractionStateChange?: (state: {
    readonly isDragging?: boolean
    readonly isRotating?: boolean
    readonly inTransition?: boolean
  }) => void
  readonly viewState?: {
    readonly target?: readonly number[]
    readonly zoom?: number
    readonly rotationX?: number
    readonly rotationOrbit?: number
  }
  readonly onViewStateChange?: (change: { readonly viewState: unknown }) => void
  readonly layers?: readonly {
    readonly id: string
    readonly props: { readonly modelMatrix?: Float32Array }
  }[]
  readonly onError?: (error: Error) => void
}

// deck.gl has no WebGL in jsdom: each render of a DeckGL is recorded.
const deck = vi.hoisted(() => ({
  renders: [] as { readonly viewId: string; readonly props: DeckProps }[],
}))

const texture = vi.hoisted(() => ({ compose: vi.fn() }))

// A section's image is composed on a canvas, which jsdom has none of.
vi.mock('./stackImageTexture', () => ({ composeStackImage: texture.compose }))

vi.mock('@deck.gl/react', () => ({
  DeckGL: (props: DeckProps) => {
    deck.renders.push({ viewId: props.views?.id ?? '', props })
    return <div data-testid="deckgl" />
  },
}))

const NO_ENTRY: PreviewEntry = {
  cells: null,
  scores: null,
  classes: null,
  values: null,
  loading: false,
  unavailable: null,
  image: null,
  note: null,
  error: null,
}

// A store that hands out the same entry objects, and never changes.
function fakeStore(entries: Readonly<Record<string, Partial<PreviewEntry>>>) {
  const built = new Map<string, PreviewEntry>()

  return {
    subscribe: () => () => undefined,
    getVersion: () => 0,
    valueRange: <T,>(track: T): T => track,
    setPanelSets: () => undefined,
    entry: (url: string): PreviewEntry => {
      let entry = built.get(url)
      if (entry === undefined) {
        entry = { ...NO_ENTRY, ...entries[url] }
        built.set(url, entry)
      }
      return entry
    },
  } as unknown as CollectionPreviewStore
}

function entryFor(name: string): DatasetCollectionEntry {
  return {
    path: `${name}.h5ad`,
    url: `https://example.test/${name}.h5ad`,
    name,
    coordinateSystem: 'block',
  }
}

function cellsAt(
  points: readonly (readonly [number, number])[],
  depths: readonly number[],
): PreviewCells {
  const positions = new Float32Array(points.flat())
  const bounds = previewBounds(positions)
  if (bounds === null) throw new Error('Expected cells.')
  return {
    positions,
    cellIds: points.map((_point, index) => `cell-${index}`),
    bounds,
    depths: {
      values: Float32Array.from(depths),
      min: Math.min(...depths),
      max: Math.max(...depths),
    },
  }
}

const COLORING: LinkedSectionsColoring = {
  genes: [],
  colorScale: 'plasma',
  scaleRange: { min: null, max: null },
  annotations: null,
  metadata: null,
}
const SECTION = entryFor('s1')

function CellView({
  depths,
  coloring = COLORING,
  entry = {},
  cellColors = null,
  onClose = vi.fn(),
}: {
  readonly depths: readonly number[]
  readonly coloring?: LinkedSectionsColoring
  readonly entry?: Partial<PreviewEntry>
  readonly cellColors?: ReadonlyMap<string, Color> | null
  readonly onClose?: () => void
}) {
  const cells = cellsAt(
    [
      [0, 0],
      [100, 50],
      [200, 80],
    ].slice(0, depths.length) as [number, number][],
    depths,
  )
  return (
    <SectionStackViewer
      mode="cells"
      sections={[{ entry: SECTION, z: 0 }]}
      store={fakeStore({ [SECTION.url]: { cells, ...entry } })}
      coloring={coloring}
      cellColors={cellColors}
      cellPointScale={1}
      hoverTooltips
      onClose={onClose}
    />
  )
}

describe('SectionStackViewer with a transform per section', () => {
  const first = entryFor('s1')
  // Shifted 1000 µm along x into the shared frame.
  const shifted: DatasetCollectionEntry = {
    ...entryFor('s2'),
    transform: { a: 1, b: 0, c: 1000, d: 0, e: 1, f: 0 },
  }
  const cells = cellsAt(
    [
      [0, 0],
      [100, 50],
    ],
    [0, 0],
  )

  function renderStack(
    sections: readonly { entry: DatasetCollectionEntry; z: number }[],
  ) {
    deck.renders.length = 0
    render(
      <SectionStackViewer
        sections={sections}
        store={fakeStore({
          [first.url]: { cells },
          [shifted.url]: { cells },
        })}
        coloring={COLORING}
        cellPointScale={1}
        hoverTooltips
        onClose={vi.fn()}
      />,
    )
    const stack = deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)
    const layer = (id: string) => stack?.props.layers?.find((item) => item.id === id)

    return { stack: stack?.props, layer }
  }

  it('draws each section through its transform, about the placed stack’s centre', () => {
    const { layer } = renderStack([
      { entry: first, z: 0 },
      { entry: shifted, z: 10 },
    ])
    // The sections' cells span x 0 to 100 and 1000 to 1100 once placed, and y
    // 0 to 50: centred on (550, 25), drawn at (x, -y). Ten micrometres of
    // depth on 1,100 wide open stretched ×32.
    const at = (id: string) => [...(layer(id)?.props.modelMatrix ?? [])].slice(12, 15)

    expect(at('section-stack-0-cells')).toEqual([-550, 25, -160])
    expect(at('section-stack-1-cells')).toEqual([450, 25, 160])
  })

  it('fits the camera to the placed stack, not to its sections as read', () => {
    const { stack } = renderStack([
      { entry: first, z: 0 },
      { entry: shifted, z: 10 },
    ])
    const { stack: unplaced } = renderStack([
      { entry: first, z: 0 },
      { entry: entryFor('s2'), z: 10 },
    ])

    // The frame is 1100 µm wide placed, and 100 µm without the shift, so the
    // camera is further back.
    expect(stack?.viewState?.zoom).toBeLessThan(unplaced?.viewState?.zoom ?? 0)
  })

  it('opens a section clicked at its own coordinates, not the frame’s', () => {
    const onOpenSection = vi.fn()
    deck.renders.length = 0
    render(
      <SectionStackViewer
        sections={[
          { entry: first, z: 0 },
          { entry: shifted, z: 10 },
        ]}
        store={fakeStore({ [first.url]: { cells }, [shifted.url]: { cells } })}
        coloring={COLORING}
        cellPointScale={1}
        hoverTooltips
        onOpenSection={onOpenSection}
        onClose={vi.fn()}
      />,
    )
    const stack = deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)

    act(() => {
      stack?.props.onClick?.({ index: 1, layer: { id: 'section-stack-1-cells' } })
    })

    // The section opens alone, where the cell is in its own dataset.
    expect(onOpenSection).toHaveBeenCalledWith({ entry: shifted, z: 10 }, [100, 50])
  })
})

describe('SectionStackViewer', () => {
  it('colours the open dataset’s cells as the main view does under Cell area and Distinct (plan 24, 43)', () => {
    render(
      <CellView
        depths={[0, 5, 10]}
        cellColors={
          new Map([
            ['cell-0', [200, 10, 10, 255]],
            ['cell-2', [10, 10, 200, 255]],
          ])
        }
      />,
    )
    const layers =
      deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)?.props
        .layers ?? []

    // cell-1 has no colour of its own, so is drawn plain among them.
    expect(layers.map((layer) => layer.id)).toEqual(['section-stack-0-colors'])
  })

  // A new view state on each render redrew every cell on each hover
  // (EXP-247).
  it('gives deck.gl the same props while hovering before the first drag', () => {
    deck.renders.length = 0
    render(<CellView depths={[0, 5, 10]} />)
    const stackRenders = () =>
      deck.renders.filter(({ viewId }) => viewId === 'section-stack')
    const before = stackRenders().length
    const first = stackRenders().at(-1)?.props

    for (const x of [20, 21, 22]) {
      act(() => {
        first?.onHover?.({ index: 1, x, y: 10, layer: { id: 'section-stack-0-cells' } })
      })
    }

    expect(screen.getByText(/z 5 µm/)).toBeInTheDocument()
    expect(stackRenders()).toHaveLength(before)
  })

  it('hides the hover tip on Escape until the pointer reaches another cell', () => {
    deck.renders.length = 0
    render(<CellView depths={[0, 5, 10]} />)
    const hover = (index: number) => {
      act(() => {
        deck.renders
          .filter(({ viewId }) => viewId === 'section-stack')
          .at(-1)
          ?.props.onHover?.({
            index,
            x: 20,
            y: 10,
            layer: { id: 'section-stack-0-cells' },
          })
      })
    }

    hover(1)
    expect(screen.getByText(/z 5 µm/)).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText(/z 5 µm/)).toBeNull()
    // The same cell keeps it hidden; another shows its own.
    hover(1)
    expect(screen.queryByText(/z 5 µm/)).toBeNull()
    hover(2)
    expect(screen.getByText(/z 10 µm/)).toBeInTheDocument()
  })

  it('moves from the keyboard on its named canvas, and Home resets it (EXP-319)', () => {
    deck.renders.length = 0
    render(<CellView depths={[0, 5, 10]} />)
    const canvas = screen.getByRole('img', { name: '3D cells canvas area' })
    const shown = () =>
      deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)?.props

    expect(canvas).toHaveAttribute('tabindex', '0')
    expect(canvas).toHaveAccessibleDescription(
      'Shift+arrows rotate · Arrows pan · + and − zoom · X, Y, Z look along an axis · Home resets',
    )
    const fitted = shown()?.viewState
    act(() => {
      shown()?.onViewStateChange?.({ viewState: { ...fitted, rotationOrbit: 90 } })
    })
    expect(shown()?.viewState?.rotationOrbit).toBe(90)
    fireEvent.keyDown(canvas, { key: 'Home', code: 'Home' })
    expect(shown()?.viewState).toEqual(fitted)
  })

  it('turns to look along an axis it is clicked on', () => {
    deck.renders.length = 0
    const { container } = render(<CellView depths={[0, 5, 10]} />)
    const shown = () =>
      deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)?.props

    fireEvent.click(container.querySelector('.orbit-axis-y')!)

    // Side on, z up.
    expect(shown()?.viewState).toMatchObject({ rotationX: -90, rotationOrbit: 0 })
  })

  it('colours the cells by a metadata track, with its range beside them', () => {
    deck.renders.length = 0
    const metadata = { id: 'h5ad:qv', label: 'qv', min: 7.5, max: 40 }
    render(
      <CellView
        depths={[0, 5, 10]}
        coloring={{ ...COLORING, genes: ['Aqp4'], metadata }}
        entry={{
          values: {
            values: Float64Array.of(7.5, Number.NaN, 40),
            count: 2,
            min: 7.5,
            max: 40,
          },
        }}
      />,
    )
    const layers = deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)
      ?.props.layers

    expect(layers?.map(({ id }) => id)).toEqual([
      'section-stack-0-values',
      'section-stack-0-context',
    ])
    const scale = screen.getByTitle(/qv from its lowest to its highest value/)
    expect(scale).toHaveTextContent('qv7.540')
    // The track, not the genes, colours the cells.
    expect(screen.queryByText('Aqp4')).toBeNull()
    expect(screen.getByRole('switch', { name: 'Other cells' })).toHaveAttribute(
      'title',
      expect.stringContaining('without a value of qv'),
    )
  })

  it('says the colours are being read while the track is', () => {
    render(
      <CellView
        depths={[0, 5]}
        coloring={{
          ...COLORING,
          metadata: { id: 'h5ad:qv', label: 'qv', min: 0, max: 1 },
        }}
        entry={{ loading: true }}
      />,
    )

    expect(screen.getByText('Reading colours')).toBeInTheDocument()
  })

  it('says why the cells are not drawn when the browser gives no WebGL 2', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    deck.renders.length = 0

    try {
      render(<CellView depths={[0, 5, 10]} />)

      act(() => {
        deck.renders
          .filter(({ viewId }) => viewId === 'section-stack')
          .at(-1)
          ?.props.onError?.(new Error('Failed to create WebGL context'))
      })

      expect(screen.getByText(/^The cells cannot be drawn/)).toHaveTextContent(
        'The cells cannot be drawn: this browser gave the page no WebGL 2.',
      )
    } finally {
      consoleError.mockRestore()
    }
  })

  // (-0.04).toFixed(1) is "-0.0", written "-0" (EXP-248).
  it('writes a z range starting just below zero from 0', () => {
    render(<CellView depths={[-0.04, 780]} />)

    expect(screen.getByText(/ cells, z /)).toHaveTextContent('2 cells, z 0 to 780 µm')
  })

  // Focus fell to the page when 2D View removed itself (EXP-249).
  it('hands focus back to the control that opened it on 2D View', async () => {
    function Host() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button
            type="button"
            title="Open the 3D view"
            onClick={() => {
              setOpen(true)
            }}
          >
            3D
          </button>
          {open ? (
            <CellView
              depths={[0, 5]}
              onClose={() => {
                setOpen(false)
              }}
            />
          ) : null}
        </>
      )
    }

    render(<Host />)
    const opener = screen.getByRole('button', { name: '3D' })
    opener.focus()
    fireEvent.click(opener)
    const back = screen.getByRole('button', { name: '2D View' })
    back.focus()
    fireEvent.click(back)
    await act(async () => {})

    expect(document.activeElement).toBe(opener)
  })
})

describe('SectionStackViewer section range, link and opening', () => {
  const sections = [0, 10, 20].map((z, index) => ({ entry: entryFor(`s${index}`), z }))
  const store = fakeStore(
    Object.fromEntries(
      sections.map((section, index) => [
        section.entry.url,
        {
          cells: cellsAt(
            [
              [index * 10, 0],
              [index * 10 + 5, 40],
            ],
            [0, 0],
          ),
        },
      ]),
    ),
  )
  const shown = () =>
    deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)?.props

  function Stack(props: Partial<Parameters<typeof SectionStackViewer>[0]>) {
    return (
      <SectionStackViewer
        sections={sections}
        store={store}
        coloring={COLORING}
        cellPointScale={1}
        hoverTooltips
        onClose={vi.fn()}
        {...props}
      />
    )
  }

  it('shows a range of sections, and tells the link once it rests', () => {
    vi.useFakeTimers()
    try {
      deck.renders.length = 0
      const onViewChange = vi.fn()
      render(<Stack onViewChange={onViewChange} />)

      expect(screen.getByText('3 sections, z 0 to 20 µm')).toBeInTheDocument()
      fireEvent.change(screen.getByRole('slider', { name: 'First section' }), {
        target: { value: '2' },
      })

      expect(shown()?.layers?.map(({ id }) => id)).toEqual([
        'section-stack-1-cells',
        'section-stack-2-cells',
      ])
      expect(screen.getByText('Sections 2–3 of 3, z 10 to 20 µm')).toBeInTheDocument()
      // The last moves with the first past it.
      fireEvent.change(screen.getByRole('slider', { name: 'First section' }), {
        target: { value: '3' },
      })
      expect(screen.getByRole('slider', { name: 'Last section' })).toHaveValue('3')
      expect(onViewChange).not.toHaveBeenCalled()

      act(() => {
        vi.advanceTimersByTime(180)
      })
      expect(onViewChange).toHaveBeenCalledTimes(1)
      expect(onViewChange).toHaveBeenLastCalledWith({
        camera: null,
        depthScaleLog2: null,
        range: { minZ: 20, maxZ: 20 },
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens at the camera, Depth and range it is given', () => {
    deck.renders.length = 0
    const onViewChange = vi.fn()
    render(
      <Stack
        initialView={{
          camera: { target: [1, 2, 3], zoom: -2, rotationX: 10, rotationOrbit: 20 },
          depthScaleLog2: 2,
          range: { minZ: 0, maxZ: 10 },
        }}
        onViewChange={onViewChange}
      />,
    )

    expect(shown()?.viewState).toEqual({
      target: [1, 2, 3],
      zoom: -2,
      rotationX: 10,
      rotationOrbit: 20,
    })
    expect(screen.getByRole('slider', { name: 'Depth' })).toHaveAttribute(
      'aria-valuetext',
      '×4',
    )
    expect(shown()?.layers?.map(({ id }) => id)).toEqual([
      'section-stack-0-cells',
      'section-stack-1-cells',
    ])
  })

  it('opens the section clicked at the point clicked', () => {
    deck.renders.length = 0
    const onOpenSection = vi.fn()
    render(<Stack onOpenSection={onOpenSection} />)
    const layers = shown()?.layers ?? []

    act(() => {
      shown()?.onClick?.({ layer: layers[2], index: 1, x: 0, y: 0 })
    })
    expect(onOpenSection).toHaveBeenCalledWith(sections[2], [25, 40])
    expect(
      screen.getByRole('img', { name: '3D section stack canvas area' }).parentElement,
    ).toHaveTextContent('Click a section to open it')

    // Without a handler, or over nothing, a click opens nothing.
    act(() => {
      shown()?.onClick?.({ layer: null, index: -1, x: 0, y: 0 })
    })
    expect(onOpenSection).toHaveBeenCalledTimes(1)
  })
})

describe('SectionStackViewer screenshots (plan 27)', () => {
  const placed = () =>
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 400,
      height: 300,
      right: 400,
      bottom: 300,
      toJSON: () => ({}),
    } as DOMRect)

  it('takes the cells in 3D in the main view’s place, with their legend', () => {
    const rect = placed()
    const runner = new ScreenshotRunner()
    const cells = cellsAt(
      [
        [0, 0],
        [100, 50],
      ],
      [0, 10],
    )
    const track = { id: 'age', label: 'Age', min: 2, max: 9 }

    try {
      render(
        <SectionStackViewer
          mode="cells"
          sections={[{ entry: SECTION, z: 0 }]}
          store={fakeStore({
            [SECTION.url]: {
              cells,
              values: { values: Float64Array.from([2, 9]), count: 2, min: 2, max: 9 },
            },
          })}
          coloring={{ ...COLORING, metadata: track }}
          cellPointScale={1}
          hoverTooltips
          screenshot={runner}
          onClose={vi.fn()}
        />,
      )
      const shown = runner.preview()?.views[0]?.snapshot
      const view = shown !== undefined && 'orbit' in shown ? shown : null

      expect(view).toMatchObject({
        label: '3D cells',
        covers: 'main',
        description: expect.stringMatching(/^3D cells, 2 cells, z 0 to 10 µm, depth ×/),
      })
      expect(view?.orbit.view.id).toBe('section-stack')
      // What the view shows, printed first (a11y-ui review ISS-137).
      expect(view?.overlays.legend).toEqual([
        {
          kind: 'note',
          id: 'stack:facts',
          text: expect.stringMatching(
            /^2 cells, z 0 to 10 µm; depth ×\S+ \(×1 is their true depth\)$/,
          ),
          printed: true,
        },
        expect.objectContaining({ kind: 'continuous', title: 'Age', min: '2', max: '9' }),
      ])
      expect(view?.layers().length).toBeGreaterThan(0)
    } finally {
      rect.mockRestore()
    }
  })

  it('takes the section stack over every viewer', () => {
    const rect = placed()
    const runner = new ScreenshotRunner()
    const second = entryFor('s2')

    try {
      render(
        <SectionStackViewer
          sections={[
            { entry: SECTION, z: 0 },
            { entry: second, z: 10 },
          ]}
          store={fakeStore({
            [SECTION.url]: { cells: cellsAt([[0, 0]], [0]) },
            [second.url]: { cells: cellsAt([[5, 5]], [0]) },
          })}
          coloring={COLORING}
          cellPointScale={1}
          hoverTooltips
          screenshot={runner}
          onClose={vi.fn()}
        />,
      )

      expect(runner.preview()?.views[0]?.snapshot).toMatchObject({
        label: '3D section stack',
        covers: 'all',
        description: expect.stringMatching(
          /^3D section stack, 2 sections, z 0 to 10 µm, depth ×/,
        ),
      })
    } finally {
      rect.mockRestore()
    }
  })
})

describe('LinkedSections', () => {
  it('hands focus back to the control that opened a panel when it closes', async () => {
    const entry = entryFor('s2')

    function Host() {
      const [shown, setShown] = useState<readonly DatasetCollectionEntry[]>([])
      return (
        <>
          <button
            type="button"
            title="Show s2 beside the main view"
            onClick={() => {
              setShown([entry])
            }}
          >
            Show s2 beside
          </button>
          <LinkedSections
            panels={shown.map((shownEntry) => ({
              entry: shownEntry,
              panel: { url: shownEntry.url, link: LINKED },
            }))}
            store={fakeStore({
              [entry.url]: {
                cells: cellsAt(
                  [
                    [0, 0],
                    [10, 10],
                  ],
                  [0, 0],
                ),
              },
            })}
            channel={new LinkedViewChannel()}
            coloring={COLORING}
            cellPointScale={1}
            pointSizeFullViewScale={1}
            hoverTooltips
            onOpen={vi.fn()}
            onClose={() => {
              setShown([])
            }}
            onLinkChange={vi.fn()}
            onViewReport={vi.fn()}
          />
        </>
      )
    }

    render(<Host />)
    const opener = screen.getByRole('button', { name: 'Show s2 beside' })
    opener.focus()
    fireEvent.click(opener)
    const close = screen.getByRole('button', { name: 'Close s2' })
    close.focus()
    fireEvent.click(close)
    await act(async () => {})

    expect(document.activeElement).toBe(opener)
  })
})

describe('SectionStackViewer images, boundaries and transcripts', () => {
  // Three sections 10 µm apart, each of two cells, 20 µm across.
  const sections = [0, 10, 20].map((z, index) => ({ entry: entryFor(`s${index}`), z }))
  const near = fakeStore(
    Object.fromEntries(
      sections.map((section, index) => [
        section.entry.url,
        {
          cells: cellsAt(
            [
              [index * 2, 0],
              [index * 2 + 5, 20],
            ],
            [0, 0],
          ),
        },
      ]),
    ),
  )
  // The same, but 20 mm across, so that the fitted view is a long way out.
  const wide = fakeStore(
    Object.fromEntries(
      sections.map((section, index) => [
        section.entry.url,
        {
          cells: cellsAt(
            [
              [index, 0],
              [20_000 + index, 20_000],
            ],
            [0, 0],
          ),
        },
      ]),
    ),
  )
  const shown = () =>
    deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)?.props
  const layerIds = () => (shown()?.layers ?? []).map(({ id }) => id)
  const layerProps = (id: string) =>
    (
      (shown()?.layers ?? []).find((layer) => layer.id === id) as unknown as
        { readonly props: Record<string, unknown> } | undefined
    )?.props

  // 8192 × 4096 pixels of 0.5 µm, halved twice: 33.5, 8.4 and 2.1 megapixels.
  function pyramidImage(): PanelImage {
    const perPixel = (level: number) => 0.5 * 2 ** level
    const loader = {
      url: 'https://example.test/image',
      numLevels: 3,
      imageWidth: imagePixels(8192),
      imageHeight: imagePixels(4096),
      units: { micrometersPerPixel: micrometers(0.5) },
      tileBounds: (level: number) => ({
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(Math.min(4096, 512 * perPixel(level))),
        maxY: micrometers(Math.min(2048, 512 * perPixel(level))),
      }),
      tileSourceSize: (level: number) => ({
        width: imagePixels(Math.min(512, Math.ceil(8192 / 2 ** level))),
        height: imagePixels(Math.min(512, Math.ceil(4096 / 2 ** level))),
      }),
    } as unknown as ImagePyramidLoader
    const info = {
      id: 'Channel:0',
      index: 0,
      name: 'DAPI',
      color: [0, 0, 255] as const,
      contrast: { min: 0, max: 1000 },
    }

    return {
      kind: 'pyramid',
      image: {
        url: 'https://example.test/image',
        loader,
        channels: [info],
        channelLoaders: [{ info, loader }],
      } as unknown as MorphologyImage,
      enabledChannelIds: undefined,
      autoContrast: false,
    }
  }

  function imageLoaders(): PanelImageLoaders {
    return {
      loadPanelImage: vi.fn(() => Promise.resolve(pyramidImage())),
      retainDataset: vi.fn(() => () => {}),
      computeAutoChannelContrast: vi.fn(),
    }
  }

  // A square outline of a cell.
  const square = (id: string, x: number, y: number): SpatialElement => ({
    id,
    geometry: {
      kind: 'polygon',
      rings: [
        [
          { x: micrometers(x - 2), y: micrometers(y - 2) },
          { x: micrometers(x + 2), y: micrometers(y - 2) },
          { x: micrometers(x + 2), y: micrometers(y + 2) },
          { x: micrometers(x - 2), y: micrometers(y + 2) },
        ],
      ],
    },
  })

  function boundaryLoaders(): PanelBoundaryLoaders {
    return {
      hasCellBoundaries: vi.fn(() => Promise.resolve(true)),
      loadBoundaryElements: vi.fn((url: string) => {
        const index = Number(/s(\d)/.exec(url)?.[1] ?? 0)
        return Promise.resolve({
          elements: [square('cell-0', index * 2, 0), square('cell-1', index * 2 + 5, 20)],
        })
      }),
      retainDataset: vi.fn(() => () => {}),
    }
  }

  // Section s1 is of a platform with none.
  function transcriptLoaders(): StackTranscriptLoaders {
    return {
      transcriptSupport: vi.fn((url: string) =>
        Promise.resolve(
          url.includes('s1')
            ? {
                available: false as const,
                reason: 'SpatialData datasets have no transcripts to read',
              }
            : { available: true as const },
        ),
      ),
      loadTranscripts: vi.fn(() =>
        Promise.resolve({
          points: [
            {
              id: 't0',
              cellId: null,
              featureName: 'Aqp4',
              fovName: null,
              position: { x: micrometers(1), y: micrometers(2) },
              qv: 30,
            },
          ],
          hitPointLimit: false,
        }),
      ),
      retainDataset: vi.fn(() => () => {}),
    }
  }

  function Stack(props: Partial<Parameters<typeof SectionStackViewer>[0]>) {
    return (
      <SectionStackViewer
        sections={sections}
        store={near}
        coloring={COLORING}
        cellPointScale={1}
        hoverTooltips
        onClose={vi.fn()}
        {...props}
      />
    )
  }

  beforeEach(() => {
    texture.compose.mockReset()
    texture.compose.mockImplementation(
      (_source: unknown, _extent: unknown, level: unknown) =>
        Promise.resolve({
          image: {},
          bounds: [0, -2048, 4096, 0],
          level,
        }),
    )
  })

  it('offers each only with the loaders to read it', () => {
    const { rerender } = render(<Stack />)

    for (const name of ['Images', 'Boundaries', 'Transcripts']) {
      expect(screen.queryByRole('switch', { name })).toBeNull()
    }

    rerender(
      <Stack
        imageLoaders={imageLoaders()}
        boundaryLoaders={boundaryLoaders()}
        transcriptLoaders={transcriptLoaders()}
      />,
    )

    // Each off, so a stack of large sections reads nothing more until asked.
    for (const name of ['Images', 'Boundaries', 'Transcripts']) {
      expect(screen.getByRole('switch', { name })).toHaveAttribute(
        'aria-checked',
        'false',
      )
    }
    expect(screen.queryByRole('slider', { name: 'Image opacity' })).toBeNull()
  })

  it('offers none of them for the cells of one dataset in 3D', () => {
    render(
      <Stack
        mode="cells"
        sections={[sections[0]!]}
        imageLoaders={imageLoaders()}
        boundaryLoaders={boundaryLoaders()}
        transcriptLoaders={transcriptLoaders()}
      />,
    )

    for (const name of ['Images', 'Boundaries', 'Transcripts']) {
      expect(screen.queryByRole('switch', { name })).toBeNull()
    }
  })

  it('draws each section’s image as a plane in its place, from a level the sections share', async () => {
    const loaders = imageLoaders()
    deck.renders.length = 0
    render(<Stack imageLoaders={loaders} />)

    expect(layerIds()).toEqual([
      'section-stack-0-cells',
      'section-stack-1-cells',
      'section-stack-2-cells',
    ])
    expect(loaders.loadPanelImage).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('switch', { name: 'Images' }))
    await waitFor(() => {
      expect(layerIds().filter((id) => id.endsWith('-image'))).toHaveLength(3)
    })

    // The planes under the cells, each by its section's matrix.
    expect(layerIds().slice(0, 3)).toEqual([
      'section-stack-0-image',
      'section-stack-1-image',
      'section-stack-2-image',
    ])
    for (const index of [0, 1, 2]) {
      expect(layerProps(`section-stack-${index.toString()}-image`)?.modelMatrix).toBe(
        layerProps(`section-stack-${index.toString()}-cells`)?.modelMatrix,
      )
    }
    // Three images of 33.5, 8.4 and 2.1 megapixels share 16: 5.3 each, so
    // 2048 × 1024 (the coarsest) for each.
    expect(texture.compose).toHaveBeenCalledTimes(3)
    for (const [, , level] of texture.compose.mock.calls as [
      unknown,
      unknown,
      { level: number },
    ][]) {
      expect(level.level).toBe(2)
    }
    expect(
      screen.getByText('Images drawn at up to 2,048 × 1,024 pixels each'),
    ).toBeInTheDocument()
  })

  it('draws the planes at the Image opacity, and takes them away when turned off', async () => {
    deck.renders.length = 0
    render(<Stack imageLoaders={imageLoaders()} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Images' }))
    await waitFor(() => {
      expect(layerIds()).toContain('section-stack-0-image')
    })

    const opacity = screen.getByRole('slider', { name: 'Image opacity' })
    // Translucent at first, so the planes behind show through.
    expect(layerProps('section-stack-0-image')?.opacity).toBe(DEFAULT_STACK_IMAGE_OPACITY)
    expect(opacity).toHaveAttribute('aria-valuetext', '60%')
    fireEvent.change(opacity, { target: { value: '0.25' } })
    expect(screen.getByText('25%')).toBeInTheDocument()
    expect(layerProps('section-stack-1-image')?.opacity).toBe(0.25)

    fireEvent.click(screen.getByRole('switch', { name: 'Images' }))
    expect(layerIds().some((id) => id.endsWith('-image'))).toBe(false)
    expect(screen.queryByRole('slider', { name: 'Image opacity' })).toBeNull()
  })

  it('says which sections have no image', async () => {
    const loaders = imageLoaders()
    vi.mocked(loaders.loadPanelImage).mockImplementation((url: string) =>
      Promise.resolve(url.includes('s1') ? null : pyramidImage()),
    )
    render(<Stack imageLoaders={loaders} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Images' }))

    expect(await screen.findByText('No image to show: s1')).toBeInTheDocument()
    await waitFor(() => {
      expect(layerIds().filter((id) => id.endsWith('-image'))).toHaveLength(2)
    })
  })

  it('reads the images of the sections shown only', async () => {
    const loaders = imageLoaders()
    render(<Stack imageLoaders={loaders} />)
    fireEvent.change(screen.getByRole('slider', { name: 'First section' }), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Images' }))

    await waitFor(() => {
      expect(layerIds().filter((id) => id.endsWith('-image'))).toHaveLength(2)
    })

    const urls = vi.mocked(loaders.loadPanelImage).mock.calls.map(([url]) => url)
    expect(urls.sort()).toEqual([sections[1]!.entry.url, sections[2]!.entry.url])
  })

  it('outlines the cells in view, within the Boundary limit its sections share', async () => {
    const loaders = boundaryLoaders()
    render(<Stack boundaryLoaders={loaders} boundaryCellLimit={30} />)

    fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))
    await waitFor(() => {
      expect(layerIds().filter((id) => id.includes('-outlines-'))).toHaveLength(3)
    })

    // Over each section's cells, in its place.
    expect(layerProps('section-stack-1-outlines-cell-boundary-paths')?.modelMatrix).toBe(
      layerProps('section-stack-1-cells')?.modelMatrix,
    )
    // 30 cells over the 3 sections shown: 10 each.
    expect(loaders.loadBoundaryElements).toHaveBeenCalledTimes(3)
    for (const [, box, options] of vi.mocked(loaders.loadBoundaryElements).mock.calls) {
      expect(options?.cellLimit).toBe(10)
      expect(box.maxX).toBeGreaterThan(box.minX)
    }

    fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))
    expect(layerIds().some((id) => id.includes('-outlines-'))).toBe(false)
  })

  it('draws a section a transform turns with its image and outlines turned too', async () => {
    // A quarter turn: x' = −y, y' = x. Unlike a panel beside the open dataset,
    // whose image is off for a moved section, the stack draws it through the
    // transform, as it draws the cells and outlines.
    const turned = {
      ...sections[1]!.entry,
      transform: { a: 0, b: -1, c: 0, d: 1, e: 0, f: 0 },
    }
    render(
      <Stack
        sections={[sections[0]!, { entry: turned, z: 10 }, sections[2]!]}
        imageLoaders={imageLoaders()}
        boundaryLoaders={boundaryLoaders()}
      />,
    )
    fireEvent.click(screen.getByRole('switch', { name: 'Images' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))
    await waitFor(() => {
      expect(layerIds()).toContain('section-stack-1-image')
      expect(layerIds()).toContain('section-stack-1-outlines-cell-boundary-paths')
    })

    const turn = (id: string) => [...(layerProps(id)?.modelMatrix as Float32Array)]
    const cells = turn('section-stack-1-cells')
    // The 2 × 2 part turns (x' = −y, y' = x, with deck.gl's y negated).
    expect(cells.slice(0, 6)).toEqual([0, -1, 0, 0, 1, 0])
    expect(turn('section-stack-1-image')).toEqual(cells)
    expect(turn('section-stack-1-outlines-cell-boundary-paths')).toEqual(cells)
    // A section without one stays as read.
    expect(turn('section-stack-0-image').slice(0, 6)).toEqual([1, 0, 0, 0, 0, 1])
    expect(turn('section-stack-0-outlines-cell-boundary-paths').slice(0, 6)).toEqual([
      1, 0, 0, 0, 0, 1,
    ])
  })

  it('shares the Boundary limit among the sections still shown', async () => {
    const loaders = boundaryLoaders()
    render(<Stack boundaryLoaders={loaders} boundaryCellLimit={30} />)
    fireEvent.change(screen.getByRole('slider', { name: 'First section' }), {
      target: { value: '2' },
    })

    fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))
    await waitFor(() => {
      expect(loaders.loadBoundaryElements).toHaveBeenCalledTimes(2)
    })

    // 30 over 2 sections: 15 each.
    for (const [, , options] of vi.mocked(loaders.loadBoundaryElements).mock.calls) {
      expect(options?.cellLimit).toBe(15)
    }
  })

  it('says to zoom in where too many cells are in view for its share', async () => {
    const loaders = boundaryLoaders()
    render(<Stack store={wide} boundaryLoaders={loaders} boundaryCellLimit={3} />)

    fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))

    // Two cells in view of each section, over a limit of 1 each, at a zoom
    // far out enough for the limit to count.
    expect(
      await screen.findByText(
        /^Cell outlines are not drawn for s0, s1, s2: too many cells/,
      ),
    ).toHaveTextContent(
      'the Boundary limit of 3 cells is shared by the 3 sections shown, 1 each',
    )
    expect(loaders.loadBoundaryElements).not.toHaveBeenCalled()
  })

  it('draws the selected genes’ transcripts over the sections that have them, and says which have none', async () => {
    const loaders = transcriptLoaders()
    render(
      <Stack
        transcriptLoaders={loaders}
        transcriptPointLimit={90}
        coloring={{ ...COLORING, genes: ['Aqp4'] }}
      />,
    )

    fireEvent.click(screen.getByRole('switch', { name: 'Transcripts' }))
    await waitFor(() => {
      expect(layerIds().filter((id) => id.endsWith('-transcripts'))).toHaveLength(2)
    })

    expect(layerIds()).toContain('section-stack-0-transcripts')
    expect(layerIds()).not.toContain('section-stack-1-transcripts')
    // The gene drawn, in its colour.
    expect(screen.getByTitle(/^The genes whose transcripts are drawn/)).toHaveTextContent(
      'Aqp4',
    )
    expect(layerProps('section-stack-2-transcripts')?.modelMatrix).toBe(
      layerProps('section-stack-2-cells')?.modelMatrix,
    )
    expect(
      screen.getByText(
        'No transcripts to show for s1: SpatialData datasets have no transcripts to read',
      ),
    ).toBeInTheDocument()
    // The genes selected, and each section's share of 90 points.
    expect(loaders.loadTranscripts).toHaveBeenCalledTimes(2)
    for (const [, , options] of vi.mocked(loaders.loadTranscripts).mock.calls) {
      expect(options.featureNames).toEqual(['Aqp4'])
      expect(options.pointLimit).toBe(30)
    }
  })

  it('asks for genes before it reads transcripts', async () => {
    const loaders = transcriptLoaders()
    render(<Stack transcriptLoaders={loaders} />)

    fireEvent.click(screen.getByRole('switch', { name: 'Transcripts' }))

    expect(
      await screen.findByText('Select genes to show their transcripts'),
    ).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(loaders.loadTranscripts).not.toHaveBeenCalled()
  })

  it('draws what a screenshot of the stack draws, with the planes and outlines', async () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 400,
        height: 300,
        right: 400,
        bottom: 300,
        toJSON: () => ({}),
      } as DOMRect)
    const runner = new ScreenshotRunner()

    try {
      render(
        <Stack
          screenshot={runner}
          imageLoaders={imageLoaders()}
          boundaryLoaders={boundaryLoaders()}
        />,
      )
      fireEvent.click(screen.getByRole('switch', { name: 'Images' }))
      fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))
      await waitFor(() => {
        expect(layerIds().some((id) => id.includes('-outlines-'))).toBe(true)
        expect(layerIds().some((id) => id.endsWith('-image'))).toBe(true)
      })

      const snapshot = runner.preview()?.views[0]?.snapshot
      const view = snapshot !== undefined && 'orbit' in snapshot ? snapshot : null
      const ids = (view?.layers() ?? []).map((layer) => (layer as { id: string }).id)

      expect(ids).toContain('section-stack-0-image')
      expect(ids).toContain('section-stack-0-outlines-cell-boundary-paths')
    } finally {
      rect.mockRestore()
    }
  })
})

// A stack of a million cells blends them as the faint tissue at every frame,
// which is most of a frame (0.1 s a frame for 1.9 million cells on an M3), so
// one that heavy leaves them out while the camera moves.
describe('SectionStackViewer while the camera moves', () => {
  function cellsOf(count: number): PreviewCells {
    const positions = new Float32Array(count * 2)
    for (let index = 0; index < count; index += 1) {
      positions[index * 2] = index % 1000
      positions[index * 2 + 1] = Math.floor(index / 1000)
    }
    const bounds = previewBounds(positions)
    if (bounds === null) throw new Error('Expected cells.')
    return {
      positions,
      cellIds: Array.from({ length: count }, (_c, i) => `c${i}`),
      bounds,
    }
  }
  // Scores for the first two cells only: the rest are the faint outline.
  function scoresOf(cells: PreviewCells) {
    return {
      positions: cells.positions.slice(0, 4),
      scores: Float32Array.of(3, 5),
      ids: ['c0', 'c1'],
      maxScore: 5,
    }
  }
  const stackRender = () =>
    deck.renders.filter(({ viewId }) => viewId === 'section-stack').at(-1)?.props
  const contextVisible = () =>
    (
      stackRender()?.layers?.find(({ id }) => id.endsWith('-context')) as unknown as {
        readonly props: { readonly visible: boolean }
      }
    ).props.visible

  function renderStack(cellCount: number) {
    deck.renders.length = 0
    const sections = [0, 10].map((z, index) => ({ entry: entryFor(`m${index}`), z }))
    const cells = cellsOf(cellCount)
    render(
      <SectionStackViewer
        sections={sections}
        store={fakeStore(
          Object.fromEntries(
            sections.map(({ entry }) => [entry.url, { cells, scores: scoresOf(cells) }]),
          ),
        )}
        coloring={{ ...COLORING, genes: ['Aqp4'] }}
        cellPointScale={1}
        hoverTooltips
        onClose={vi.fn()}
      />,
    )
  }

  it('leaves out the faint cells of a heavy stack while it moves, and draws them at rest', () => {
    // Two sections of 130,001 cells: over 250,000 drawn as the outline.
    renderStack(130_001)

    expect(contextVisible()).toBe(true)
    act(() => {
      stackRender()?.onInteractionStateChange?.({ isDragging: true, isRotating: true })
    })
    expect(contextVisible()).toBe(false)
    // The solid cells stay.
    expect(
      stackRender()?.layers?.filter(({ id }) => id.endsWith('-scored')),
    ).toHaveLength(2)

    // A transition (looking along an axis) is movement too.
    act(() => {
      stackRender()?.onInteractionStateChange?.({ inTransition: true })
    })
    expect(contextVisible()).toBe(false)
    act(() => {
      stackRender()?.onInteractionStateChange?.({})
    })
    expect(contextVisible()).toBe(true)
  })

  it('draws every cell while a lighter stack moves', () => {
    renderStack(1_000)

    act(() => {
      stackRender()?.onInteractionStateChange?.({ isDragging: true, isRotating: true })
    })

    expect(contextVisible()).toBe(true)
  })
})
