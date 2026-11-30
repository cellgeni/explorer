import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { LinkedViewChannel } from '../../components/linkedView'
import type { DatasetCollectionEntry } from '../../datasets/datasetCollection'
import { previewBounds, type PreviewCells } from './collectionPreviewData'
import type { CollectionPreviewStore, PreviewEntry } from './collectionPreviewStore'
import { LinkedSections, type LinkedSectionsColoring } from './LinkedSections'
import { LINKED } from './linkedSectionsModel'
import { SectionStackViewer } from './SectionStackViewer'
import { ScreenshotRunner } from '../screenshot/screenshotRunner'

interface DeckProps {
  readonly views?: { readonly id?: string }
  readonly onHover?: (info: unknown) => void
  readonly onClick?: (info: unknown) => void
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
  onClose = vi.fn(),
}: {
  readonly depths: readonly number[]
  readonly coloring?: LinkedSectionsColoring
  readonly entry?: Partial<PreviewEntry>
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
      expect(view?.overlays.legend).toEqual([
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
