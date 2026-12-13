import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkedViewChannel } from '../../components/linkedView'
import type { MorphologyCanvasProps } from '../../components/MorphologyCanvas'
import { summarizeCellTranscriptZDistribution } from '../../data/cellTranscripts'
import { micrometers, type BBox } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage, MorphologyImageChannel } from '../../data/morphologyImage'
import type { DatasetCollectionEntry } from '../../datasets/datasetCollection'
import type { Affine2D } from '../../datasets/spatialDataTransforms'
import {
  previewBounds,
  type PreviewCells,
  type PreviewClasses,
} from './collectionPreviewData'
import type { CollectionPreviewStore, PreviewEntry } from './collectionPreviewStore'
import { LinkedSections, type LinkedSectionsColoring } from './LinkedSections'
import {
  LINKED,
  type PanelLink,
  type PanelPatch,
  type ResolvedPanel,
} from './linkedSectionsModel'
import type { PanelImage } from './panelImage'
import type { LinkedSectionsScreenshot } from './panelScreenshot'
import {
  ScreenshotRunner,
  type ScreenshotPanelSource,
} from '../screenshot/screenshotRunner'
import type { PanelBoundaryLoaders } from './panelBoundaries'
import type { PanelCellPick, PanelToolLoaders } from './panelTools'
import type { CellId } from '../../data/cellid'
import type { RoiGeneStats } from '../../data/roiGeneStats'
import type { RoiSelection } from '../../data/roiSelection'
import type { DatasetCell, Platform } from '../../datasets/spatialDataset'
import type { PanelImageLoaders } from './usePanelImage'
import type { StackTranscriptLoaders } from './useStackTranscripts'

interface DeckProps {
  readonly viewState?: { readonly target: readonly number[]; readonly zoom: number }
  readonly layers?: readonly {
    readonly id: string
    readonly props: {
      readonly radiusMaxPixels?: number
      readonly modelMatrix?: Float32Array | null
    }
  }[]
  readonly onError?: (error: Error) => void
  readonly onClick?: (info: unknown) => void
  readonly onHover?: (info: unknown) => void
}

// deck.gl has no WebGL, and the image canvas no 2D context, in jsdom: each
// render of either is recorded.
const rendered = vi.hoisted(() => ({
  decks: [] as DeckProps[],
  canvases: [] as unknown[],
}))

vi.mock('@deck.gl/react', () => ({
  DeckGL: (props: DeckProps) => {
    rendered.decks.push(props)
    return <div data-testid="deckgl" />
  },
}))

vi.mock('../../components/MorphologyCanvas', () => ({
  MorphologyCanvas: (props: unknown) => {
    rendered.canvases.push(props)
    return <div data-testid="image-canvas" />
  },
}))

const canvases = () => rendered.canvases as MorphologyCanvasProps[]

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

function fakeStore(url: string, entry: Partial<PreviewEntry>) {
  const built = { ...NO_ENTRY, ...entry }

  return {
    subscribe: () => () => undefined,
    getVersion: () => 0,
    valueRange: <T,>(track: T): T => track,
    setPanelSets: () => undefined,
    entry: (entryUrl: string) => (entryUrl === url ? built : NO_ENTRY),
  } as unknown as CollectionPreviewStore
}

const SECTION: DatasetCollectionEntry = {
  path: 's2.h5ad',
  url: 'https://example.test/s2.h5ad',
  name: 's2',
  coordinateSystem: 'block',
}

// A quarter of a turn (x' = -y, y' = x) and a shift of (1000, 0) µm.
const TURNED: Affine2D = { a: 0, b: -1, c: 1000, d: 1, e: 0, f: 0 }
const layerMatrix = (id: string) =>
  rendered.decks.at(-1)?.layers?.find((layer) => layer.id === id)?.props.modelMatrix

function cellsAt(overrides: Partial<PreviewCells> = {}): PreviewCells {
  const positions = new Float32Array([0, 0, 10, 10])
  const bounds = previewBounds(positions)
  if (bounds === null) throw new Error('Expected cells.')
  return { positions, cellIds: ['a', 'b'], bounds, ...overrides }
}

const COLORING: LinkedSectionsColoring = {
  genes: [],
  colorScale: 'plasma',
  scaleRange: { min: null, max: null },
  annotations: null,
  metadata: null,
}

const LOADER = { url: 'https://example.test/s2.ome.zarr' } as ImagePyramidLoader
const CHANNEL: MorphologyImageChannel = {
  info: {
    id: 'Channel:0',
    index: 0,
    name: 'DAPI',
    color: [255, 255, 255],
    contrast: { min: 0, max: 100 },
  },
  loader: LOADER,
}
const PYRAMID: PanelImage = {
  kind: 'pyramid',
  image: {
    url: LOADER.url,
    loader: LOADER,
    channels: [],
    channelLoaders: [CHANNEL],
  } as unknown as MorphologyImage,
  enabledChannelIds: undefined,
  autoContrast: false,
}
const FLAT: PanelImage = {
  kind: 'flat',
  image: {
    url: 'https://example.test/tissue.png',
    size: [200, 100],
    scaleFactor: 1,
    micrometersPerPixel: 1,
  },
}

function imageLoaders(image: PanelImage): PanelImageLoaders {
  return {
    loadPanelImage: vi.fn(async () => image),
    retainDataset: vi.fn(() => () => undefined),
    computeAutoChannelContrast: vi.fn(() => Promise.reject(new Error('No contrast'))),
  }
}

async function renderPanel(
  options: {
    readonly cells?: PreviewCells
    readonly image?: PanelImage
    readonly imageOpacity?: number
    readonly pointSizeFullViewScale?: number
    // Where a collection transform places the section in the open dataset's
    // coordinates.
    readonly placement?: Affine2D
    // Draws the section's cell boundaries, read by these loaders.
    readonly boundaryLoaders?: PanelBoundaryLoaders
    // More of the panel as the link names it, and what reads its transcripts.
    readonly panel?: Partial<ResolvedPanel>
    readonly transcriptLoaders?: StackTranscriptLoaders
    readonly genes?: readonly string[]
    readonly onPanelChange?: (panel: ResolvedPanel, patch: PanelPatch) => void
    // What the panel's selection, lens and clicked cell read.
    readonly toolLoaders?: PanelToolLoaders
    // The unit of the open dataset's lengths.
    readonly unitLabel?: string
    readonly screenshot?: LinkedSectionsScreenshot
  } = {},
) {
  rendered.decks.length = 0
  rendered.canvases.length = 0
  const { image, imageOpacity, pointSizeFullViewScale, placement, boundaryLoaders } =
    options

  render(
    <LinkedSections
      panels={[
        {
          entry: SECTION,
          panel: {
            url: SECTION.url,
            link: LINKED,
            ...(image === undefined ? {} : { image: 'cells' as const }),
            ...(boundaryLoaders === undefined ? {} : { boundaries: true }),
            ...options.panel,
          },
          ...(placement === undefined ? {} : { placement }),
        },
      ]}
      store={fakeStore(SECTION.url, { cells: options.cells ?? cellsAt() })}
      channel={new LinkedViewChannel()}
      coloring={
        options.genes === undefined ? COLORING : { ...COLORING, genes: options.genes }
      }
      cellPointScale={1}
      {...(options.transcriptLoaders === undefined
        ? {}
        : { transcriptLoaders: options.transcriptLoaders })}
      {...(options.onPanelChange === undefined
        ? {}
        : { onPanelChange: options.onPanelChange })}
      {...(pointSizeFullViewScale === undefined ? {} : { pointSizeFullViewScale })}
      {...(imageOpacity === undefined ? {} : { imageOpacity })}
      {...(image === undefined ? {} : { imageLoaders: imageLoaders(image) })}
      {...(boundaryLoaders === undefined ? {} : { boundaryLoaders })}
      {...(options.toolLoaders === undefined ? {} : { toolLoaders: options.toolLoaders })}
      {...(options.unitLabel === undefined ? {} : { unitLabel: options.unitLabel })}
      {...(options.screenshot === undefined ? {} : { screenshot: options.screenshot })}
      hoverTooltips
      onOpen={vi.fn()}
      onClose={vi.fn()}
      onLinkChange={vi.fn()}
      onViewReport={vi.fn()}
    />,
  )
  await act(async () => {})
}

// Chooses a tool from the panel's Tools menu.
function choosePanelTool(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Tools of s2' }))
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }))
}

function cellsLayerRadius(): number | undefined {
  const layers = rendered.decks.at(-1)?.layers ?? []
  return layers.find((layer) => layer.id === 'linked-section-cells')?.props
    .radiusMaxPixels
}

describe('a panel beside the main view', () => {
  it('sizes its points by its own platform, not the open dataset’s', async () => {
    // The open dataset says half size; the panel's cells say nothing (1).
    await renderPanel({ pointSizeFullViewScale: 0.5 })
    const own = cellsLayerRadius()
    expect(own).toBeGreaterThan(0)

    await renderPanel({ cells: cellsAt({ pointSizeFullViewScale: 0.5 }) })
    expect(cellsLayerRadius()).toBeCloseTo((own ?? 0) / 2)
  })

  it('draws its image channels at the main view’s Image opacity', async () => {
    await renderPanel({ image: PYRAMID, imageOpacity: 0.4 })

    const props = canvases().at(-1)
    expect(props?.channels?.map((channel) => channel.opacity)).toEqual([0.4])
    // The channels carry it, so the canvas does not apply it twice.
    expect(props?.opacity).toBe(1)
  })

  it('draws a flat image at the main view’s Image opacity', async () => {
    await renderPanel({ image: FLAT, imageOpacity: 0.4 })

    expect(canvases().at(-1)?.opacity).toBe(0.4)
  })

  it('draws its image fully opaque without the main view’s opacity', async () => {
    await renderPanel({ image: FLAT })

    expect(canvases().at(-1)?.opacity).toBe(1)
  })

  it('says when a tile of its image could not be read', async () => {
    await renderPanel({ image: PYRAMID })
    expect(screen.queryByText('Some of the image could not be read')).toBeNull()

    act(() => {
      canvases().at(-1)?.onTileError?.(new Error('Tile 3/4 returned HTTP 403'))
    })

    const status = screen.getByText('Some of the image could not be read')
    expect(status).toHaveAttribute('title', 'Tile 3/4 returned HTTP 403')
  })
})

describe('a section a collection transform places beside the open dataset', () => {
  it('draws its cells through the placement, in deck.gl’s coordinates', async () => {
    await renderPanel({ placement: TURNED })

    // Drawn at (x, -y): x' = 1000 - y and y' = x make deck.gl's y -x.
    expect([...(layerMatrix('linked-section-cells') ?? [])]).toEqual([
      0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1000, 0, 0, 1,
    ])
  })

  it('fits the section where the placement puts it', async () => {
    // The panel is linked and the main view has not published a view, so it
    // is fitted: cells from (0, 0) to (10, 10) are at x 990 to 1000 and y 0 to
    // 10 once placed, so centred on (995, -5).
    await renderPanel({ placement: TURNED })

    expect(rendered.decks.at(-1)?.viewState?.target).toEqual([995, -5, 0])
  })

  it('draws a section nothing moves as it is read', async () => {
    await renderPanel()

    expect(layerMatrix('linked-section-cells')).toBeNull()
    expect(rendered.decks.at(-1)?.viewState?.target).toEqual([5, -5, 0])
  })

  it('draws no image, and says why its button is off', async () => {
    await renderPanel({ image: PYRAMID, placement: TURNED })

    expect(canvases()).toHaveLength(0)
    expect(layerMatrix('linked-section-cells')).not.toBeNull()
    const reason =
      's2 is placed by its collection transform, which an image cannot follow, so it is not drawn'
    expect(screen.getByRole('button', { name: 'Show the image of s2' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Show the image of s2' })).toHaveAttribute(
      'title',
      reason,
    )
  })

  it('draws the image of a section nothing moves', async () => {
    await renderPanel({ image: PYRAMID })

    expect(canvases()).not.toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Show the image of s2' })).toBeEnabled()
  })
})

describe('a panel in a browser without WebGL 2', () => {
  it('says its cells cannot be drawn, its image still showing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      await renderPanel({ image: PYRAMID })

      act(() => {
        rendered.decks.at(-1)?.onError?.(new Error('Failed to create WebGL context'))
      })

      expect(
        screen.getByText(
          'The cells cannot be drawn: this browser gave the page no WebGL 2. Turn on hardware acceleration, or try another browser.',
        ),
      ).toBeInTheDocument()
      expect(canvases()).not.toHaveLength(0)
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('a panel from the keyboard', () => {
  async function renderView(
    link: PanelLink,
    options: { readonly cells?: PreviewCells | null; readonly main?: boolean } = {},
  ) {
    rendered.decks.length = 0
    const channel = new LinkedViewChannel()
    if (options.main !== false) {
      channel.publish({ target: [100, 50], zoom: 2 }, 'main')
    }
    const onViewReport = vi.fn()

    render(
      <LinkedSections
        panels={[{ entry: SECTION, panel: { url: SECTION.url, link } }]}
        store={fakeStore(SECTION.url, {
          cells: options.cells === null ? null : (options.cells ?? cellsAt()),
          ...(options.cells === null ? { unavailable: 'No cells to preview' } : {}),
        })}
        channel={channel}
        coloring={COLORING}
        cellPointScale={1}
        hoverTooltips
        onOpen={vi.fn()}
        onClose={vi.fn()}
        onLinkChange={vi.fn()}
        onViewReport={onViewReport}
      />,
    )
    await act(async () => {})

    return {
      channel,
      onViewReport,
      view: () => screen.getByRole('img', { name: 's2 view' }),
    }
  }

  const shownView = () => {
    const view = rendered.decks.at(-1)?.viewState
    return view === undefined
      ? null
      : { target: [view.target[0], view.target[1]], zoom: view.zoom }
  }
  // fireEvent says whether the key was left alone: false once it is handled.
  const press = (element: Element, key: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(element, { key, ...init })

  it('is a named Tab stop with a help line, the deck staying out of the way', async () => {
    const { view } = await renderView(LINKED)

    expect(view()).toHaveAttribute('tabindex', '0')
    expect(view()).toHaveAttribute(
      'aria-keyshortcuts',
      'ArrowUp ArrowDown ArrowLeft ArrowRight + - Home',
    )
    expect(view()).toHaveAccessibleDescription(
      'Use arrow keys to pan s2, plus or minus to zoom, and Home to fit it to the panel. The main view and the other linked panels move with it.',
    )
    expect(screen.getByTestId('deckgl').closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('says nothing of the other viewers when unlinked', async () => {
    const { view } = await renderView({
      linked: false,
      view: { target: [0, 0], zoom: 1 },
    })

    expect(view()).toHaveAccessibleDescription(
      'Use arrow keys to pan s2, plus or minus to zoom, and Home to fit it to the panel.',
    )
  })

  it('has no Tab stop where there is nothing to show', async () => {
    await renderView(LINKED, { cells: null })

    expect(screen.queryByRole('img', { name: 's2 view' })).toBeNull()
  })

  it('moves the main view and the others when linked', async () => {
    const { channel, view } = await renderView(LINKED)
    expect(shownView()).toEqual({ target: [100, 50], zoom: 2 })

    // A step is 64 px, 256 with Shift, at the panel's zoom.
    expect(press(view(), 'ArrowRight')).toBe(false)
    expect(channel.getView()).toEqual({ target: [116, 50], zoom: 2 })
    expect(shownView()).toEqual({ target: [116, 50], zoom: 2 })

    press(view(), 'ArrowUp', { shiftKey: true })
    expect(channel.getView()).toEqual({ target: [116, 114], zoom: 2 })

    press(view(), 'ArrowLeft')
    press(view(), 'ArrowDown')
    expect(channel.getView()).toEqual({ target: [100, 98], zoom: 2 })

    press(view(), '+')
    expect(channel.getView()).toMatchObject({ zoom: 3 })
    press(view(), '-')
    press(view(), '-')
    expect(channel.getView()).toMatchObject({ zoom: 1 })
  })

  it('keeps its offset from the main view as it moves it', async () => {
    const { channel, view } = await renderView({
      linked: true,
      offset: { x: 30, y: -10, zoom: 1 },
    })
    // The panel shows the main view's centre at its offset.
    expect(shownView()).toEqual({ target: [130, 40], zoom: 3 })

    press(view(), 'ArrowRight')
    // 64 px at zoom 3, and the main view 30 and 10 behind the panel's.
    expect(channel.getView()).toEqual({ target: [108, 50], zoom: 2 })
    expect(shownView()).toEqual({ target: [138, 40], zoom: 3 })
  })

  it('moves only itself when unlinked, and tells the address once it rests', async () => {
    vi.useFakeTimers()
    try {
      const link: PanelLink = { linked: false, view: { target: [0, 0], zoom: 1 } }
      const { channel, onViewReport, view } = await renderView(link)
      expect(shownView()).toEqual({ target: [0, 0], zoom: 1 })

      press(view(), 'ArrowLeft')
      press(view(), 'ArrowDown')
      press(view(), '=')
      expect(shownView()).toEqual({ target: [-32, -32], zoom: 2 })
      // Nothing reached the main view.
      expect(channel.getView()).toEqual({ target: [100, 50], zoom: 2 })

      await act(async () => {
        vi.advanceTimersByTime(250)
      })
      expect(onViewReport).toHaveBeenCalledTimes(1)
      expect(onViewReport).toHaveBeenCalledWith(link, { target: [-32, -32], zoom: 2 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('fits the section on Home, as the Fit button does', async () => {
    const link: PanelLink = { linked: false, view: { target: [500, 500], zoom: 1 } }
    const { view } = await renderView(link)
    expect(shownView()).toEqual({ target: [500, 500], zoom: 1 })

    expect(press(view(), 'Home')).toBe(false)
    // Two cells from (0, 0) to (10, 10): centred, deck y being the data's
    // negated.
    expect(shownView()?.target).toEqual([5, -5])
    expect(shownView()?.zoom).toBeGreaterThan(1)
  })

  it('moves the linked views to the fitted view on Home', async () => {
    const { channel, view } = await renderView(LINKED)

    press(view(), 'Home')
    expect(channel.getView()?.target).toEqual([5, -5])
  })

  it('leaves every other key to the page', async () => {
    const { channel, view } = await renderView(LINKED)
    const before = channel.getView()

    for (const [key, init] of [
      ['Escape', {}],
      ['Tab', {}],
      ['Enter', {}],
      ['p', {}],
      ['R', {}],
      ['f', {}],
      ['\\', {}],
      ['?', {}],
      ['ArrowLeft', { ctrlKey: true }],
      ['ArrowRight', { metaKey: true }],
      ['-', { altKey: true }],
    ] as const) {
      expect(press(view(), key, init), key).toBe(true)
    }

    expect(channel.getView()).toBe(before)
  })

  it('leaves the keys pressed inside it to deck.gl', async () => {
    const { channel } = await renderView(LINKED)
    const before = channel.getView()

    // deck.gl's own root, once clicked, has focus and moves the view itself.
    expect(press(screen.getByTestId('deckgl'), 'ArrowRight')).toBe(true)
    expect(channel.getView()).toBe(before)
  })
})

describe('a panel’s nuclei, transcripts, planes and Measure tool', () => {
  // A panel 400 × 300 px, so it reads for its view.
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(
          private readonly callback: (
            entries: readonly { readonly contentRect: DOMRectReadOnly }[],
          ) => void,
        ) {}
        observe() {
          this.callback([{ contentRect: { width: 400, height: 300 } as DOMRectReadOnly }])
        }
        disconnect() {}
      },
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const layerIds = () => (rendered.decks.at(-1)?.layers ?? []).map((layer) => layer.id)

  it('draws its nucleus outlines, read by the main view’s rules', async () => {
    const square = {
      id: 'cell-1',
      geometry: {
        kind: 'polygon' as const,
        rings: [
          [
            { x: micrometers(9), y: micrometers(19) },
            { x: micrometers(11), y: micrometers(19) },
            { x: micrometers(11), y: micrometers(21) },
          ],
        ],
      },
    }
    const boundaryLoaders: PanelBoundaryLoaders = {
      hasCellBoundaries: vi.fn(() => Promise.resolve(true)),
      loadBoundaryElements: vi.fn(() => Promise.resolve({ elements: [] })),
      retainDataset: vi.fn(() => () => undefined),
      hasNucleusBoundaries: vi.fn(() => Promise.resolve(true)),
      loadNucleusBoundaryElements: vi.fn(() => Promise.resolve({ elements: [square] })),
    }
    const onPanelChange = vi.fn()
    await renderPanel({ boundaryLoaders, panel: { nuclei: true }, onPanelChange })

    await waitFor(() => {
      expect(layerIds()).toContain('nucleus-segmentation-paths')
    })
    expect(boundaryLoaders.loadNucleusBoundaryElements).toHaveBeenCalledWith(
      SECTION.url,
      expect.anything(),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    // The Layers popover turns them off.
    fireEvent.click(screen.getByRole('button', { name: 'More layers of s2' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Nucleus boundaries' }))
    expect(onPanelChange).toHaveBeenCalledWith(expect.anything(), { nuclei: false })
  })

  it('draws the selected genes’ transcripts in its view', async () => {
    const transcriptLoaders: StackTranscriptLoaders = {
      transcriptSupport: vi.fn(() => Promise.resolve({ available: true as const })),
      loadTranscripts: vi.fn(() =>
        Promise.resolve({
          points: [
            {
              featureName: 'Gad1',
              position: { x: micrometers(10), y: micrometers(20) },
            },
          ] as never,
          hitPointLimit: false,
        }),
      ),
      retainDataset: vi.fn(() => () => undefined),
    }
    await renderPanel({
      transcriptLoaders,
      genes: ['Gad1'],
      panel: { transcripts: true },
    })

    await waitFor(() => {
      expect(layerIds()).toContain('linked-section-transcripts')
    })
    expect(transcriptLoaders.loadTranscripts).toHaveBeenCalledWith(
      SECTION.url,
      expect.anything(),
      expect.objectContaining({ featureNames: ['Gad1'] }),
    )
  })

  // The panel is fitted to the placed cells, centred on (995, 5); undone,
  // that is (5, 5) of the section, and a quarter turn reads 300 × 400 of it
  // for the panel's 400 × 300 px.
  const expectTurnedRead = (bbox: BBox | undefined) => {
    if (bbox === undefined) throw new Error('Expected a read.')
    expect((bbox.minX + bbox.maxX) / 2).toBeCloseTo(5)
    expect((bbox.minY + bbox.maxY) / 2).toBeCloseTo(5)
    expect((bbox.maxX - bbox.minX) / (bbox.maxY - bbox.minY)).toBeCloseTo(0.75)
  }

  it('reads a placed section’s outlines and nuclei in its own coordinates, and draws them through the placement', async () => {
    const around = (id: string) => ({
      id,
      geometry: {
        kind: 'polygon' as const,
        rings: [
          [
            { x: micrometers(-1), y: micrometers(-1) },
            { x: micrometers(1), y: micrometers(-1) },
            { x: micrometers(1), y: micrometers(1) },
          ],
        ],
      },
    })
    const boundaryLoaders: PanelBoundaryLoaders = {
      hasCellBoundaries: vi.fn(() => Promise.resolve(true)),
      loadBoundaryElements: vi.fn(() => Promise.resolve({ elements: [around('a')] })),
      retainDataset: vi.fn(() => () => undefined),
      hasNucleusBoundaries: vi.fn(() => Promise.resolve(true)),
      loadNucleusBoundaryElements: vi.fn(() =>
        Promise.resolve({ elements: [around('a')] }),
      ),
    }
    await renderPanel({ placement: TURNED, boundaryLoaders, panel: { nuclei: true } })

    await waitFor(() => {
      expect(layerIds()).toContain('cell-boundary-paths')
      expect(layerIds()).toContain('nucleus-segmentation-paths')
    })
    const placement = [...(layerMatrix('linked-section-cells') ?? [])]
    expect(placement).toHaveLength(16)
    expect([...(layerMatrix('cell-boundary-paths') ?? [])]).toEqual(placement)
    expect([...(layerMatrix('nucleus-segmentation-paths') ?? [])]).toEqual(placement)
    expectTurnedRead(vi.mocked(boundaryLoaders.loadBoundaryElements).mock.calls[0]?.[1])
    expectTurnedRead(
      vi.mocked(boundaryLoaders.loadNucleusBoundaryElements!).mock.calls[0]?.[1],
    )
    expect(
      screen.getByRole('button', { name: 'Show the cell boundaries of s2' }),
    ).toBeEnabled()
  })

  it('reads a placed section’s transcripts in its own coordinates, and draws them through the placement', async () => {
    const transcriptLoaders: StackTranscriptLoaders = {
      transcriptSupport: vi.fn(() => Promise.resolve({ available: true as const })),
      loadTranscripts: vi.fn(() =>
        Promise.resolve({
          points: [
            { featureName: 'Gad1', position: { x: micrometers(5), y: micrometers(5) } },
          ] as never,
          hitPointLimit: false,
        }),
      ),
      retainDataset: vi.fn(() => () => undefined),
    }
    await renderPanel({
      placement: TURNED,
      transcriptLoaders,
      genes: ['Gad1'],
      panel: { transcripts: true },
    })

    await waitFor(() => {
      expect(layerIds()).toContain('linked-section-transcripts')
    })
    expect([...(layerMatrix('linked-section-transcripts') ?? [])]).toEqual([
      ...(layerMatrix('linked-section-cells') ?? []),
    ])
    expectTurnedRead(vi.mocked(transcriptLoaders.loadTranscripts).mock.calls[0]?.[1])
  })

  it('names why it draws no transcripts without genes', async () => {
    const transcriptLoaders: StackTranscriptLoaders = {
      transcriptSupport: vi.fn(() => Promise.resolve({ available: true as const })),
      loadTranscripts: vi.fn(),
      retainDataset: vi.fn(() => () => undefined),
    }
    await renderPanel({ transcriptLoaders, panel: { transcripts: true } })

    expect(screen.getByText('Select genes to show their transcripts')).toBeInTheDocument()
    expect(transcriptLoaders.loadTranscripts).not.toHaveBeenCalled()
  })

  it('opens another plane of its image from its own Z plane control', async () => {
    const base = (PYRAMID as Extract<PanelImage, { readonly kind: 'pyramid' }>).image
    const planeLoader = { url: `${LOADER.url}#z=3` } as ImagePyramidLoader
    const opened = {
      ...base,
      loader: planeLoader,
      channelLoaders: [{ ...CHANNEL, loader: planeLoader }],
      zStack: { sizeZ: 5, zPlane: 3 },
    }
    const stack: PanelImage = {
      ...PYRAMID,
      image: {
        ...base,
        zStack: { sizeZ: 5, zPlane: 2 },
        openPlane: vi.fn(() => Promise.resolve(opened)),
      } as unknown as MorphologyImage,
    }
    const onPanelChange = vi.fn()
    await renderPanel({ image: stack, onPanelChange })

    fireEvent.click(screen.getByRole('button', { name: 'Channels of s2' }))
    fireEvent.change(screen.getByRole('slider', { name: 's2 Z plane' }), {
      target: { value: '3' },
    })
    expect(onPanelChange).toHaveBeenCalledWith(expect.anything(), { plane: { z: 3 } })

    // A link's plane opens that plane, and the canvas draws it.
    await renderPanel({ image: stack, panel: { plane: { z: 3 } } })
    await waitFor(() => {
      expect(canvases().at(-1)?.loader).toBe(planeLoader)
    })
    expect(stack.kind === 'pyramid' && stack.image.openPlane).toHaveBeenCalledWith(
      { z: 3 },
      expect.any(AbortSignal),
    )
  })

  it('measures a distance where it is dragged, while Measure is on', async () => {
    await renderPanel()
    const tools = screen.getByRole('button', { name: 'Tools of s2' })
    expect(document.querySelector('.measurement-draw-layer')).toBeNull()

    choosePanelTool('Measure')
    expect(tools).toHaveClass('is-active')
    const layer = document.querySelector('.measurement-draw-layer')
    if (layer === null) throw new Error('Expected the Measure layer.')
    fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(layer, { clientX: 200, clientY: 100, pointerId: 1 })

    expect(document.querySelector('.measurement-label')?.textContent).toMatch(/µm$/)

    // Off, the line goes.
    choosePanelTool('Pan')
    expect(tools).not.toHaveClass('is-active')
    expect(document.querySelector('.measurement-label')).toBeNull()
  })

  it('puts its finished Measure line in screenshots, until Measure is off', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    } as DOMRect)
    const runner = new ScreenshotRunner()
    let source: ScreenshotPanelSource = () => null
    vi.spyOn(runner, 'connectPanel').mockImplementation((shown) => {
      source = shown
      return () => {}
    })
    await renderPanel({
      screenshot: {
        runner,
        units: { unit: 'um', micrometersPerPixel: 1, label: 'µm' },
        coordinateSystem: null,
        maxConcurrentTileRequests: 4,
      },
    })
    const measurement = () => source()?.overlays.measurement

    choosePanelTool('Measure')
    const layer = document.querySelector('.measurement-draw-layer')
    if (layer === null) throw new Error('Expected the Measure layer.')
    fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 100, pointerId: 1 })
    // Not while it is being drawn.
    expect(measurement()).toBeNull()

    fireEvent.pointerUp(layer, { clientX: 200, clientY: 100, pointerId: 1 })
    expect(measurement()).toMatchObject({
      start: { x: 100, y: 100 },
      end: { x: 200, y: 100 },
      label: document.querySelector('.measurement-label')?.textContent,
    })

    choosePanelTool('Pan')
    expect(measurement()).toBeNull()
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore()
  })
})

describe('a panel coloured by an annotation set of its own', () => {
  const SETS = [
    { id: 'analysis:niche', label: 'Niche', groupingName: 'niche', groupCount: 2 },
    {
      id: 'analysis:cell-state',
      label: 'Cell state',
      groupingName: 'state',
      groupCount: 2,
    },
  ]
  // Cell a is a T cell, cell b a B cell.
  const STATES: PreviewClasses = {
    classes: [
      { id: 'state:T', label: 'Cell state: T', color: '#ff0000', cellCount: 40 },
      { id: 'state:B', label: 'Cell state: B', cellCount: 2 },
    ],
    classOf: new Int32Array([0, 1]),
    members: [new Uint32Array([0]), new Uint32Array([1])],
  }
  const COLORS = { 'state:T': '#ff0000', 'state:B': '#0000ff' }

  function ownSetStore(classes: PreviewClasses | null, error: string | null = null) {
    return {
      ...fakeStore(SECTION.url, { cells: cellsAt() }),
      setPanelSets: vi.fn(),
      panelClasses: vi.fn((url: string, groupId: string) =>
        url === SECTION.url && groupId === 'analysis:cell-state' ? classes : null,
      ),
      panelClassesError: vi.fn(() => error),
      setClassColors: vi.fn(() => COLORS),
      classColors: vi.fn(() => COLORS),
    } as unknown as CollectionPreviewStore & {
      readonly setPanelSets: ReturnType<typeof vi.fn>
    }
  }

  async function renderOwnSet(
    options: {
      readonly annotationSet?: string
      readonly classes?: PreviewClasses | null
      readonly error?: string
      readonly coloring?: LinkedSectionsColoring
      readonly onPanelChange?: (panel: ResolvedPanel, patch: PanelPatch) => void
    } = {},
  ) {
    rendered.decks.length = 0
    const store = ownSetStore(
      options.classes === undefined ? STATES : options.classes,
      options.error ?? null,
    )
    render(
      <LinkedSections
        panels={[
          {
            entry: SECTION,
            panel: {
              url: SECTION.url,
              link: LINKED,
              ...(options.annotationSet === undefined
                ? {}
                : { annotationSet: options.annotationSet }),
            },
          },
        ]}
        store={store}
        channel={new LinkedViewChannel()}
        coloring={options.coloring ?? COLORING}
        cellPointScale={1}
        annotationSets={SETS}
        {...(options.onPanelChange === undefined
          ? {}
          : { onPanelChange: options.onPanelChange })}
        hoverTooltips
        onOpen={vi.fn()}
        onClose={vi.fn()}
        onLinkChange={vi.fn()}
        onViewReport={vi.fn()}
      />,
    )
    await act(async () => {})
    return store
  }

  function cellColors(): number[][] {
    const layer = rendered.decks
      .at(-1)
      ?.layers?.find((item) => item.id === 'linked-section-cells') as
      | { props: { data: { attributes: { getFillColor?: { value: Uint8Array } } } } }
      | undefined
    const value = layer?.props.data.attributes.getFillColor?.value
    return value === undefined ? [] : [[...value.slice(0, 3)], [...value.slice(4, 7)]]
  }

  it('offers the main view’s sets, and asks the store for the one chosen', async () => {
    const onPanelChange = vi.fn()
    const store = await renderOwnSet({ onPanelChange })
    expect(store.setPanelSets).toHaveBeenLastCalledWith([])

    fireEvent.click(screen.getByRole('button', { name: 'Colour the cells of s2' }))
    const select = screen.getByLabelText('Colour cells by')
    expect(
      [...(select as HTMLSelectElement).options].map((option) => option.text),
    ).toEqual(['As the main view', 'Niche', 'Cell state'])
    fireEvent.change(select, { target: { value: 'analysis:cell-state' } })

    expect(onPanelChange).toHaveBeenCalledWith(expect.anything(), {
      annotationSet: 'analysis:cell-state',
    })
  })

  it('draws its cells in its set’s colours, with its legend and name', async () => {
    const store = await renderOwnSet({ annotationSet: 'analysis:cell-state' })

    expect(store.setPanelSets).toHaveBeenLastCalledWith([
      { url: SECTION.url, groupId: 'analysis:cell-state' },
    ])
    expect(cellColors()).toEqual([
      [255, 0, 0],
      [0, 0, 255],
    ])
    expect(document.querySelector('.viewer-tile-stat')?.textContent).toBe('Cell state')
    const legend = screen.getByRole('region', { name: 'Legend' })
    expect(legend.textContent).toContain('Cell state')
    // The set's name is not repeated on each class.
    const t = screen.getByRole('checkbox', { name: 'T, 40 cells' })
    expect(screen.getByRole('checkbox', { name: 'B, 2 cells' })).toBeTruthy()

    // A class hidden from the legend is drawn grey.
    fireEvent.click(t)
    await act(async () => {})
    expect((t as HTMLInputElement).checked).toBe(false)
    expect(cellColors()[0]).not.toEqual([255, 0, 0])
    expect(cellColors()[1]).toEqual([0, 0, 255])
  })

  it('colours as the main view while the main view shows the same set', async () => {
    await renderOwnSet({
      annotationSet: 'analysis:cell-state',
      coloring: {
        ...COLORING,
        annotations: {
          groupId: 'analysis:cell-state',
          label: 'Cell state',
          colors: COLORS,
          hiddenIds: new Set(),
        },
      },
    })

    expect(screen.queryByRole('region', { name: 'Legend' })).toBeNull()
    expect(document.querySelector('.viewer-tile-stat')).toBeNull()
  })

  it('says when its section has no such set, or it could not be read', async () => {
    await renderOwnSet({
      annotationSet: 'analysis:cell-state',
      classes: { classes: [], classOf: new Int32Array([-1, -1]), members: [] },
    })
    expect(document.querySelector('.linked-section-note')?.textContent).toBe(
      'No Cell state in s2',
    )
    expect(screen.queryByRole('region', { name: 'Legend' })).toBeNull()

    await renderOwnSet({
      annotationSet: 'analysis:cell-state',
      classes: null,
      error: 'HTTP 503',
    })
    expect(screen.getAllByText('Cell state could not be read')).not.toHaveLength(0)
  })
})

describe('a panel’s selection, Magic Lens and cell card', () => {
  // A panel 400 × 300 px, with its view and pointer layers.
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(
          private readonly callback: (
            entries: readonly { readonly contentRect: DOMRectReadOnly }[],
          ) => void,
        ) {}
        observe() {
          this.callback([{ contentRect: { width: 400, height: 300 } as DOMRectReadOnly }])
        }
        disconnect() {}
      },
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const STATS: RoiGeneStats = {
    genes: [
      {
        gene: 'CD3E',
        count: 12,
        detectedCells: 2,
        percentCells: 100,
        meanPerCell: 6,
        percentTotal: 60,
      },
      {
        gene: 'MS4A1',
        count: 8,
        detectedCells: 1,
        percentCells: 50,
        meanPerCell: 4,
        percentTotal: 40,
      },
    ],
    cellCount: 2,
    sampledCellCount: 2,
    totalCount: 20,
    hitCellLimit: false,
  }
  const CELLS: readonly DatasetCell[] = [
    { id: 'a' as CellId, position: { x: micrometers(0), y: micrometers(0) } },
    { id: 'b' as CellId, position: { x: micrometers(10), y: micrometers(10) } },
  ]

  function toolLoaders(platform: Platform = 'h5ad', unitLabel = 'µm') {
    return {
      platform: vi.fn(() => Promise.resolve(platform)),
      unitLabel: vi.fn(() => Promise.resolve(unitLabel)),
      loadRoiCells: vi.fn<PanelToolLoaders['loadRoiCells']>(() => Promise.resolve(CELLS)),
      loadRoiGeneStats: vi.fn(() => Promise.resolve(STATS)),
      loadCell: vi.fn((_url: string, pick: PanelCellPick) =>
        Promise.resolve({
          id: pick.id,
          position: [pick.position.x, -pick.position.y] as [number, number],
          radiusPixels: 0,
          fillColor: [0, 0, 0, 0] as [number, number, number, number],
          readMetadata: () => ({ leiden: '3' }),
        }),
      ),
    } satisfies PanelToolLoaders
  }

  function drag(from: [number, number], to: [number, number]) {
    const layer = document.querySelector('.roi-draw-layer.active')
    if (layer === null) throw new Error('Expected the selection layer.')
    fireEvent.pointerDown(layer, { button: 0, clientX: from[0], clientY: from[1] })
    fireEvent.pointerMove(layer, { clientX: to[0], clientY: to[1] })
    fireEvent.pointerUp(layer, { clientX: to[0], clientY: to[1] })
  }

  it('selects the cells in a box drawn in it, and shows their genes in a card', async () => {
    const loaders = toolLoaders()
    await renderPanel({ toolLoaders: loaders })

    choosePanelTool('Box selection')
    drag([100, 100], [300, 250])

    const card = await screen.findByRole('region', { name: 'Selection in s2' })
    expect(loaders.loadRoiCells).toHaveBeenCalledWith(
      SECTION.url,
      expect.objectContaining({ kind: 'box' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    await waitFor(() => {
      expect(card).toHaveTextContent('CD3E')
    })
    expect(card).toHaveTextContent(/2 cells · [\d,.]+ µm²/)
    // Drawn, the box returns the panel to Pan and stays outlined.
    expect(document.querySelector('.roi-draw-layer.active')).toBeNull()
    expect(document.querySelector('.linked-section-selection')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Clear the selection in s2' }))
    expect(screen.queryByRole('region', { name: 'Selection in s2' })).toBeNull()
    expect(document.querySelector('.linked-section-selection')).toBeNull()
  })

  it('gives its selection the main card’s Cells and Expression tabs, the lens read on request', async () => {
    const loaders = toolLoaders()
    await renderPanel({ toolLoaders: loaders })

    choosePanelTool('Box selection')
    drag([100, 100], [300, 250])
    const card = await screen.findByRole('region', { name: 'Selection in s2' })
    await waitFor(() => {
      expect(card).toHaveTextContent('CD3E')
    })

    fireEvent.click(within(card).getByRole('tab', { name: 'Cells' }))
    expect(within(card).getByLabelText('ROI summary')).toHaveTextContent('Cells2')

    // An H5AD section has a Magic Lens and no transcripts: its expression is
    // summarised, once asked, from every cell in the selection.
    expect(loaders.loadRoiCells).toHaveBeenCalledTimes(1)
    fireEvent.click(within(card).getByRole('tab', { name: 'Expression' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Summarise Expression' }))
    await waitFor(() => {
      expect(loaders.loadRoiCells).toHaveBeenCalledTimes(2)
    })
    expect(loaders.loadRoiCells.mock.calls[1]?.[1]).toEqual(
      loaders.loadRoiCells.mock.calls[0]?.[1],
    )
    const results = await within(card).findByRole('region', {
      name: 'Magic lens results',
    })
    expect(results).toHaveTextContent('ScopeROI')
    expect(results).toHaveTextContent('CD3E')

    // A new selection is not summarised until asked.
    choosePanelTool('Box selection')
    drag([120, 120], [280, 240])
    await waitFor(() => {
      expect(loaders.loadRoiCells).toHaveBeenCalledTimes(3)
    })
    const next = screen.getByRole('region', { name: 'Selection in s2' })
    expect(within(next).getByRole('tab', { selected: true })).toHaveTextContent(
      'Expression',
    )
    expect(
      within(next).getByRole('button', { name: 'Summarise Expression' }),
    ).toBeEnabled()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(loaders.loadRoiCells).toHaveBeenCalledTimes(3)
  })

  it('opens with the tool and selection its link names, and tells the link of its own', async () => {
    const loaders = toolLoaders()
    const onPanelChange = vi.fn()
    const selection: RoiSelection = {
      kind: 'box',
      bbox: {
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(5),
        maxY: micrometers(5),
      },
    }
    // Twice the size: the section's box is drawn at twice its size.
    await renderPanel({
      toolLoaders: loaders,
      onPanelChange,
      placement: { a: 2, b: 0, c: 0, d: 0, e: 2, f: 0 },
      panel: { selection, tool: 'measure' },
    })

    await screen.findByRole('region', { name: 'Selection in s2' })
    // Read in the section's coordinates, as the link names it.
    expect(loaders.loadRoiCells.mock.calls[0]?.[1]).toEqual(selection)
    expect(document.querySelector('.measurement-draw-layer')).not.toBeNull()
    // The link already names them: nothing to tell it.
    expect(onPanelChange).not.toHaveBeenCalled()

    // Clearing the selection and choosing Pan tells the link.
    fireEvent.click(screen.getByRole('button', { name: 'Clear the selection in s2' }))
    await waitFor(() => {
      expect(onPanelChange).toHaveBeenLastCalledWith(expect.anything(), {
        tool: 'measure',
        selection: null,
      })
    })
    choosePanelTool('Box selection')
    await waitFor(() => {
      expect(onPanelChange).toHaveBeenLastCalledWith(expect.anything(), {
        tool: 'box',
        selection: null,
      })
    })
    drag([100, 100], [300, 250])
    await waitFor(() => {
      expect(onPanelChange).toHaveBeenLastCalledWith(expect.anything(), {
        tool: null,
        selection: expect.objectContaining({ kind: 'box' }),
      })
    })
  })

  it('labels Measure in the section’s unit, or the open dataset’s over a moved section (plan 30)', async () => {
    const measure = () => {
      choosePanelTool('Measure')
      const layer = document.querySelector('.measurement-draw-layer')
      if (layer === null) throw new Error('Expected the Measure layer.')
      fireEvent.pointerDown(layer, {
        button: 0,
        clientX: 100,
        clientY: 100,
        pointerId: 1,
      })
      fireEvent.pointerUp(layer, { clientX: 200, clientY: 100, pointerId: 1 })
    }

    await renderPanel({ toolLoaders: toolLoaders('spatialdata', 'units') })
    measure()
    await waitFor(() => {
      expect(document.querySelector('.measurement-label')?.textContent).toMatch(/ units$/)
    })
    cleanup()

    // Moved into the open dataset's coordinates, it measures in their unit.
    await renderPanel({
      toolLoaders: toolLoaders('spatialdata', 'units'),
      placement: { a: 1, b: 0, c: 0, d: 1, e: 5, f: 0 },
    })
    measure()
    expect(document.querySelector('.measurement-label')?.textContent).toMatch(/µm$/)
  })

  it('gives a section without units its area in units² (plan 30)', async () => {
    const loaders = toolLoaders('spatialdata', 'units')
    await renderPanel({ toolLoaders: loaders })

    choosePanelTool('Box selection')
    drag([100, 100], [300, 250])

    const card = await screen.findByRole('region', { name: 'Selection in s2' })
    await waitFor(() => {
      expect(card).toHaveTextContent(/2 cells · [\d,.]+ units²/)
    })
    expect(loaders.unitLabel).toHaveBeenCalledWith(SECTION.url, expect.any(AbortSignal))
  })

  it('reads a selection drawn over a turned section in the section’s coordinates', async () => {
    const loaders = toolLoaders()
    // A quarter turn: a box drawn over it covers a turned box of the section.
    await renderPanel({
      toolLoaders: loaders,
      placement: { a: 0, b: -1, c: 0, d: 1, e: 0, f: 0 },
    })

    choosePanelTool('Lasso selection')
    const layer = document.querySelector('.roi-draw-layer.active')
    if (layer === null) throw new Error('Expected the selection layer.')
    fireEvent.pointerDown(layer, { button: 0, clientX: 100, clientY: 100 })
    for (const [x, y] of [
      [300, 100],
      [300, 250],
      [100, 250],
    ]) {
      fireEvent.pointerMove(layer, { clientX: x, clientY: y })
    }
    fireEvent.pointerUp(layer, { clientX: 100, clientY: 110 })

    await screen.findByRole('region', { name: 'Selection in s2' })
    // Read turned back (panelTools.test.ts checks the points), drawn as
    // drawn.
    const selection = loaders.loadRoiCells.mock.calls[0]?.[1] as RoiSelection | undefined
    expect(selection?.kind).toBe('lasso')
    expect(document.querySelector('.linked-section-selection')).not.toBeNull()
  })

  it('shows a clicked cell’s card, with its observations and genes', async () => {
    const loaders = toolLoaders()
    await renderPanel({ toolLoaders: loaders })

    act(() => {
      rendered.decks.at(-1)?.onClick?.({
        index: 1,
        layer: { id: 'linked-section-cells' },
        x: 200,
        y: 150,
      })
    })

    const card = await screen.findByRole('region', { name: 'Cell in s2' })
    expect(loaders.loadCell).toHaveBeenCalledWith(
      SECTION.url,
      { index: 1, id: 'b', position: { x: 10, y: 10 } },
      expect.any(AbortSignal),
    )
    await waitFor(() => {
      expect(card).toHaveTextContent('leiden')
    })
    expect(card).toHaveTextContent('CD3E')
    expect(document.querySelector('.viewer-selection-overlay')).not.toBeNull()

    // Escape clears it, as on the main view's canvas.
    fireEvent.keyDown(screen.getByRole('img', { name: 's2 view' }), { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Cell in s2' })).toBeNull()
  })

  it('gives a clicked cell’s card its outline’s shape, as the main view’s', async () => {
    const outline = {
      id: 'b',
      geometry: {
        kind: 'polygon' as const,
        rings: [
          [
            { x: micrometers(8), y: micrometers(8) },
            { x: micrometers(12), y: micrometers(8) },
            { x: micrometers(12), y: micrometers(12) },
            { x: micrometers(8), y: micrometers(12) },
          ],
        ],
      },
    }
    const boundaryLoaders: PanelBoundaryLoaders = {
      hasCellBoundaries: vi.fn(() => Promise.resolve(true)),
      loadBoundaryElements: vi.fn(() => Promise.resolve({ elements: [outline] })),
      retainDataset: vi.fn(() => () => undefined),
    }
    await renderPanel({ toolLoaders: toolLoaders('xenium'), boundaryLoaders })

    act(() => {
      rendered.decks.at(-1)?.onClick?.({
        index: 1,
        layer: { id: 'linked-section-cells' },
        x: 200,
        y: 150,
      })
    })

    const card = await screen.findByRole('region', { name: 'Cell in s2' })
    // The 4 µm square's perimeter, which only its outline gives.
    const perimeter = () =>
      within(card).getByText('Perimeter').nextElementSibling?.textContent ?? ''
    await waitFor(() => {
      expect(perimeter()).toMatch(/^16(\.0+)? µm$/)
    })
    expect(boundaryLoaders.loadBoundaryElements).toHaveBeenCalledWith(
      SECTION.url,
      expect.objectContaining({ minX: expect.any(Number) }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('gives a clicked Xenium cell’s card its z-axis histogram, inside its outline', async () => {
    const id = 'aaaadhgj-1'
    const ring = [
      { x: micrometers(8), y: micrometers(8) },
      { x: micrometers(12), y: micrometers(8) },
      { x: micrometers(12), y: micrometers(12) },
    ]
    const boundaryLoaders: PanelBoundaryLoaders = {
      hasCellBoundaries: vi.fn(() => Promise.resolve(true)),
      loadBoundaryElements: vi.fn(() =>
        Promise.resolve({
          elements: [{ id, geometry: { kind: 'polygon' as const, rings: [ring] } }],
        }),
      ),
      retainDataset: vi.fn(() => () => undefined),
    }
    const loadCellTranscriptDistribution = vi.fn(() =>
      Promise.resolve(
        summarizeCellTranscriptZDistribution([{ zLocation: 1 }, { zLocation: 3 }]),
      ),
    )
    await renderPanel({
      cells: cellsAt({ cellIds: ['aaaaaaaa-1', id] }),
      toolLoaders: { ...toolLoaders('xenium'), loadCellTranscriptDistribution },
      boundaryLoaders,
    })

    act(() => {
      rendered.decks.at(-1)?.onClick?.({
        index: 1,
        layer: { id: 'linked-section-cells' },
        x: 200,
        y: 150,
      })
    })

    const card = await screen.findByRole('region', { name: 'Cell in s2' })
    const histogram = within(card).getByLabelText('Cell transcript z-axis distribution')
    await waitFor(() => {
      expect(histogram).toHaveTextContent('2 z records')
    })
    expect(loadCellTranscriptDistribution).toHaveBeenCalledWith(
      SECTION.url,
      id,
      [],
      expect.objectContaining({ boundaryPolygon: ring }),
    )
  })

  it('summarises the cells under its Magic Lens, for a Xenium section', async () => {
    const loaders = toolLoaders('xenium')
    await renderPanel({ toolLoaders: loaders })

    choosePanelTool('Magic Lens')
    act(() => {
      rendered.decks.at(-1)?.onHover?.({ index: -1, coordinate: [5, -5], x: 200, y: 150 })
    })
    expect(document.querySelector('.viewer-magic-lens-circle')).not.toBeNull()

    await waitFor(() => {
      expect(document.querySelector('.viewer-magic-lens-hud')).toHaveTextContent(
        /2 cells/,
      )
    })
    expect(loaders.loadRoiCells).toHaveBeenCalledWith(
      SECTION.url,
      expect.objectContaining({ minX: -75, maxX: 85, minY: -75, maxY: 85 }),
      expect.objectContaining({ limit: expect.any(Number) }),
    )
    expect(document.querySelector('.viewer-magic-lens-hud')).toHaveTextContent('CD3E')
  })

  it('summarises the spots under its Magic Lens, for a Visium section', async () => {
    await renderPanel({ toolLoaders: toolLoaders('visium') })

    choosePanelTool('Magic Lens')
    act(() => {
      rendered.decks.at(-1)?.onHover?.({ index: -1, coordinate: [5, -5], x: 200, y: 150 })
    })

    await waitFor(() => {
      expect(document.querySelector('.viewer-magic-lens-hud')).toHaveTextContent(
        /2 spots/,
      )
    })
  })

  it('offers the Magic Lens only for the platforms the main view offers it on', async () => {
    await renderPanel({ toolLoaders: toolLoaders('visium-hd') })

    fireEvent.click(screen.getByRole('button', { name: 'Tools of s2' }))
    expect(screen.getByRole('button', { name: /^Magic Lens/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('button', { name: /^Magic Lens/ })).toHaveTextContent(
      'Bins pending',
    )
  })

  it('offers Measure alone without what reads its section', async () => {
    await renderPanel()

    fireEvent.click(screen.getByRole('button', { name: 'Tools of s2' }))
    expect(screen.getByRole('button', { name: /^Box selection/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    expect(screen.getByRole('button', { name: /^Measure/ })).toHaveAttribute(
      'aria-disabled',
      'false',
    )
  })
})
