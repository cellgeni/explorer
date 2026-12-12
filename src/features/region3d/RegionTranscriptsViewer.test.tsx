import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Layer } from '@deck.gl/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CellId } from '../../data/cellid'
import { micrometers, type DataPoint } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import type {
  TranscriptPoint,
  TranscriptRegionResult,
} from '../../data/transcriptOverlay'
import type { ElementBatch, SpatialElement } from '../../datasets/spatialDataset'
import {
  REGION_FAINT_TRANSCRIPTS_LAYER_ID,
  REGION_NUCLEI_LAYER_ID,
  REGION_OUTLINES_LAYER_ID,
  REGION_TRANSCRIPTS_LAYER_ID,
} from './regionTranscriptsLayers'
import {
  RegionTranscriptsViewer,
  type RegionTranscriptsViewerProps,
} from './RegionTranscriptsViewer'
import type { RegionGeneRanking } from './regionTopGenes'
import type {
  TranscriptScan,
  TranscriptScanPointOptions,
  TranscriptScanState,
} from '../../data/transcriptScan'
import type { RegionReadRequest, RegionTranscriptLoaders } from './useRegionTranscripts'

interface DeckGlMockProps {
  readonly layers?: readonly Layer[]
  readonly viewState?: Readonly<Record<string, unknown>>
  readonly onClick?: (info: unknown) => void
  readonly onHover?: (info: unknown) => void
}

const deckGlMock = vi.hoisted(() => ({ props: {} as DeckGlMockProps }))

vi.mock('@deck.gl/react', () => ({
  DeckGL: (props: DeckGlMockProps) => {
    deckGlMock.props = props
    return <div className="deck-events-root" data-testid="deckgl" tabIndex={0} />
  },
}))

const SELECTION: RoiSelection = {
  kind: 'box',
  bbox: {
    minX: micrometers(0),
    minY: micrometers(0),
    maxX: micrometers(40),
    maxY: micrometers(40),
  },
}

function point(x: number, z: number, cellId: string | null, featureName = 'EPCAM') {
  return {
    id: `${x}:${z}`,
    cellId: cellId as CellId | null,
    featureName,
    fovName: 'F1',
    position: { x: micrometers(x), y: micrometers(10) },
    zLocation: z,
    qv: 30,
  } satisfies TranscriptPoint
}

function square(x: number): DataPoint[] {
  return [
    { x: micrometers(x), y: micrometers(5) },
    { x: micrometers(x + 8), y: micrometers(5) },
    { x: micrometers(x + 8), y: micrometers(15) },
    { x: micrometers(x), y: micrometers(15) },
  ]
}

const POINTS = [
  point(2, 10, 'cell-a'),
  point(4, 12, 'cell-a', 'KRT19'),
  point(12, 14, 'cell-b'),
  point(30, 16, null),
]
const OUTLINES: ElementBatch = {
  elements: [
    { id: 'cell-a' as CellId, geometry: { kind: 'polygon', rings: [square(0)] } },
    { id: 'cell-b' as CellId, geometry: { kind: 'polygon', rings: [square(10)] } },
  ],
}

function loaders(
  overrides: Partial<RegionTranscriptLoaders> = {},
): RegionTranscriptLoaders {
  return {
    loadTranscripts: vi.fn(() =>
      Promise.resolve<TranscriptRegionResult>({ points: POINTS, hitPointLimit: false }),
    ),
    loadOutlines: vi.fn(() => Promise.resolve(OUTLINES)),
    ...overrides,
  }
}

function request(overrides: Partial<RegionReadRequest> = {}): RegionReadRequest {
  return {
    url: 'https://example.org/run',
    selection: SELECTION,
    pointLimit: 100_000,
    minQv: 20,
    geneOnly: true,
    featureNames: [],
    boundaryCellLimit: 1_000,
    selectionCellCount: 2,
    ...overrides,
  }
}

const RANKED_GENES = Array.from({ length: 12 }, (_value, index) => `G${index + 1}`)
// 120 to 10 counts, of 1,500 in all: the top 10 hold 750.
const RANKING: RegionGeneRanking = {
  status: 'ready',
  genes: RANKED_GENES.map((gene, index) => ({ gene, count: 120 - index * 10 })),
  totalCount: 1_500,
  sampledCellCount: 2,
  cellCount: 2,
}

// A scan whose state the test sets, drawing one transcript.
function fakeScan(initial: Partial<TranscriptScanState> = {}) {
  let state: TranscriptScanState = {
    version: 0,
    running: false,
    phase: 'positions',
    complete: false,
    bytesDone: 0,
    bytesTotal: 2_570_000_000,
    tileCount: 1,
    keptCount: 0,
    overLimit: false,
    rowLimit: 1_000_000,
    elapsedMs: 0,
    error: null,
    ...initial,
  }
  const runs: AbortSignal[] = []
  const changes: (() => void)[] = []
  const fake = {
    runs,
    lastPointOptions: null as TranscriptScanPointOptions | null,
    update(next: Partial<TranscriptScanState>) {
      state = { ...state, ...next, version: state.version + 1 }
      for (const change of changes) change()
    },
    scan: {
      bytesTotal: state.bytesTotal,
      tileCount: 1,
      state: () => state,
      points: (options: TranscriptScanPointOptions) => {
        fake.lastPointOptions = options
        return [point(20, 18, 'cell-c', 'VIM')]
      },
      run: (signal: AbortSignal, onChange: () => void) => {
        runs.push(signal)
        changes.push(onChange)
        return new Promise<void>(() => {})
      },
    } satisfies TranscriptScan,
  }
  return fake
}

function props(
  overrides: Partial<RegionTranscriptsViewerProps> = {},
): RegionTranscriptsViewerProps {
  return {
    loaders: loaders(),
    request: request(),
    opacity: 1,
    pointSize: 2,
    hoverTooltips: true,
    unitLabel: 'µm',
    perGene: false,
    onClose: vi.fn(),
    ...overrides,
  }
}

async function renderViewer(overrides: Partial<RegionTranscriptsViewerProps> = {}) {
  const shown = props(overrides)
  const result = render(<RegionTranscriptsViewer {...shown} />)
  await act(async () => {
    await Promise.resolve()
  })
  return { ...result, props: shown }
}

function layerIds(): readonly string[] {
  return (deckGlMock.props.layers ?? []).map((layer) => layer.id)
}

function layer(id: string): Layer | undefined {
  return deckGlMock.props.layers?.find((candidate) => candidate.id === id)
}

afterEach(() => {
  cleanup()
})

describe('RegionTranscriptsViewer', () => {
  it('reads the selection’s transcripts and outlines and says what it drew', async () => {
    const shown = props()
    render(<RegionTranscriptsViewer {...shown} />)

    expect(screen.getByText("Reading the selection's transcripts…")).toBeTruthy()
    expect(screen.getByText('Reading cell outlines…')).toBeTruthy()

    await act(async () => {
      await Promise.resolve()
    })

    expect(
      screen.getByText(
        '4 transcripts at QV ≥ 20 in 2 cells (1 unassigned), z 10 to 16 µm.',
      ),
    ).toBeTruthy()
    expect(shown.loaders.loadTranscripts).toHaveBeenCalledWith(
      'https://example.org/run',
      SELECTION,
      expect.objectContaining({ pointLimit: 100_000, minQv: 20, featureNames: [] }),
    )
    // The outlines are read for the box and 10 µm around it.
    expect(shown.loaders.loadOutlines).toHaveBeenCalledWith(
      'https://example.org/run',
      { minX: -10, minY: -10, maxX: 50, maxY: 50 },
      expect.objectContaining({ cellLimit: 1_000 }),
    )
    expect(layerIds()).toEqual([REGION_OUTLINES_LAYER_ID, REGION_TRANSCRIPTS_LAYER_ID])
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 4 })
    // Two rings per outline.
    expect(layer(REGION_OUTLINES_LAYER_ID)?.props.data).toHaveLength(4)
  })

  it('says where the budget stopped it, and which genes a per-gene dataset read', async () => {
    await renderViewer({
      perGene: true,
      request: request({ featureNames: ['EPCAM', 'KRT19'] }),
      loaders: loaders({
        loadTranscripts: () => Promise.resolve({ points: POINTS, hitPointLimit: true }),
      }),
    })

    expect(
      screen.getByText(/Stopped at the Exact budget of 100,000 transcripts/),
    ).toBeTruthy()
    expect(
      screen.getByText(
        'The selected genes only, as this dataset stores transcripts by gene: EPCAM, KRT19.',
      ),
    ).toBeTruthy()
  })

  it('says when it shows an even sample of the selection over the budget', async () => {
    await renderViewer({
      loaders: loaders({
        loadTranscripts: () =>
          Promise.resolve({
            points: POINTS,
            hitPointLimit: true,
            sampled: true,
            regionCount: 412_345,
          }),
      }),
    })

    expect(
      screen.getByText(
        /An even sample of 100,000 of the selection's 412,345 transcripts/,
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/Stopped at the Exact budget/)).toBeNull()
  })

  it('shows a read error', async () => {
    await renderViewer({
      loaders: loaders({
        loadTranscripts: () =>
          Promise.reject(new Error('Select genes to see them in 3D.')),
      }),
    })

    expect(screen.getByText('Select genes to see them in 3D.').className).toContain(
      'viewport-message-error',
    )
  })

  it('reads no outlines over the Boundary limit, and says so', async () => {
    const shown = await renderViewer({
      request: request({ selectionCellCount: 1_500 }),
    })

    expect(shown.props.loaders.loadOutlines).not.toHaveBeenCalled()
    expect(
      screen.getByText(
        'Cell outlines are not drawn: the selection holds 1,500 cells, over the Boundary limit of 1,000. Draw a smaller region, or raise the limit in Settings.',
      ),
    ).toBeTruthy()
    expect(layerIds()).toEqual([REGION_TRANSCRIPTS_LAYER_ID])
  })

  it('keeps the transcripts read when the cell count arrives over the limit', async () => {
    const shown = await renderViewer({ request: request({ selectionCellCount: null }) })

    shown.rerender(
      <RegionTranscriptsViewer
        {...shown.props}
        request={request({ selectionCellCount: 1_500 })}
      />,
    )
    await act(async () => {
      await Promise.resolve()
    })

    expect(shown.props.loaders.loadTranscripts).toHaveBeenCalledTimes(1)
    expect(shown.props.loaders.loadOutlines).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/the selection holds 1,500 cells/)).toBeTruthy()
    expect(layerIds()).toEqual([REGION_TRANSCRIPTS_LAYER_ID])
  })

  it('offers no Boundaries where there are no outlines', async () => {
    await renderViewer({ loaders: loaders({ loadOutlines: null }) })

    expect(screen.queryByRole('switch', { name: 'Boundaries' })).toBeNull()
    expect(screen.queryByText(/cell outlines/i)).toBeNull()
  })

  it('turns the outlines and the unassigned transcripts off', async () => {
    await renderViewer()

    fireEvent.click(screen.getByRole('switch', { name: 'Boundaries' }))
    expect(layerIds()).toEqual([REGION_TRANSCRIPTS_LAYER_ID])

    fireEvent.click(screen.getByRole('switch', { name: 'Unassigned' }))
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 3 })
  })

  it('lists the genes drawn when coloured by gene', async () => {
    await renderViewer()

    expect(screen.getByText('A cell each')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Gene' }))

    expect(screen.getByText('EPCAM')).toBeTruthy()
    expect(screen.getByText('KRT19')).toBeTruthy()
    expect(screen.queryByText('A cell each')).toBeNull()
  })

  it('focuses the cell of a transcript clicked, and Escape shows every cell again', async () => {
    await renderViewer()

    act(() => {
      deckGlMock.props.onClick?.({
        layer: { id: REGION_TRANSCRIPTS_LAYER_ID },
        index: 2,
        x: 10,
        y: 10,
      })
    })

    expect(screen.getByText('Cell cell-b')).toBeTruthy()
    expect(screen.getByText(/1 transcript in view/)).toBeTruthy()
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 1 })
    expect(layer(REGION_FAINT_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({
      length: 3,
    })

    fireEvent.keyDown(screen.getByRole('img', { name: '3D selection canvas area' }), {
      key: 'Escape',
    })

    expect(screen.queryByText('Cell cell-b')).toBeNull()
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 4 })
  })

  it('opens the Cell card of a cell clicked, but not for unassigned transcripts or empty space', async () => {
    const onOpenCell = vi.fn()
    await renderViewer({ onOpenCell })

    expect(
      screen.getByText(
        'Click a transcript or outline to focus its cell and open its card',
      ),
    ).toBeTruthy()
    act(() => {
      deckGlMock.props.onClick?.({
        layer: { id: REGION_TRANSCRIPTS_LAYER_ID },
        index: 2,
        x: 10,
        y: 10,
      })
    })
    expect(onOpenCell).toHaveBeenCalledWith('cell-b')
    // The fourth transcript is in no cell.
    act(() => {
      deckGlMock.props.onClick?.({
        layer: { id: REGION_TRANSCRIPTS_LAYER_ID },
        index: 3,
        x: 10,
        y: 10,
      })
    })
    act(() => {
      deckGlMock.props.onClick?.({ layer: null, index: -1, x: 1, y: 1 })
    })
    expect(onOpenCell).toHaveBeenCalledTimes(1)
  })

  it('opens at the link’s camera and settings, and tells of changed ones once it rests', async () => {
    const onViewChange = vi.fn()
    await renderViewer({
      initialView: {
        camera: { target: [0, 0, 0], zoom: 3, rotationX: 15, rotationOrbit: 25 },
        settings: {
          colorBy: 'gene',
          depthScaleLog2: 1,
          topGeneCount: null,
          showBoundaries: true,
          showNuclei: false,
          showUnassigned: false,
          perspective: false,
        },
      },
      onViewChange,
    })

    expect(deckGlMock.props.viewState).toMatchObject({ zoom: 3, rotationOrbit: 25 })
    expect(screen.getByRole('button', { name: 'Gene' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('switch', { name: 'Unassigned' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: 'Perspective' })).not.toBeChecked()

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('switch', { name: 'Perspective' }))
      act(() => {
        vi.advanceTimersByTime(180)
      })
    } finally {
      vi.useRealTimers()
    }
    expect(onViewChange).toHaveBeenCalledTimes(1)
    expect(onViewChange.mock.calls[0]?.[0]).toMatchObject({
      camera: { zoom: 3, rotationOrbit: 25 },
      settings: {
        colorBy: 'gene',
        depthScaleLog2: 1,
        showUnassigned: false,
        perspective: true,
      },
    })
  })

  it('names each cell by its colour, and shows one in front from the list (ISS-109)', async () => {
    await renderViewer()

    const list = screen.getByRole('list', { name: 'Cells by colour' })
    const cellB = within(list).getByRole('button', { name: /cell-b/ })
    expect(cellB).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(cellB)

    expect(screen.getByText('Cell cell-b')).toBeTruthy()
    expect(cellB).toHaveAttribute('aria-pressed', 'true')
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 1 })
    fireEvent.click(cellB)
    expect(screen.queryByText('Cell cell-b')).toBeNull()
  })

  it('focuses a cell by its outline, and clicking empty space clears it', async () => {
    await renderViewer()
    const outlines = layer(REGION_OUTLINES_LAYER_ID)?.props.data as readonly {
      readonly outline: number
    }[]

    act(() => {
      deckGlMock.props.onClick?.({
        layer: { id: REGION_OUTLINES_LAYER_ID },
        index: 0,
        object: outlines[0],
        x: 1,
        y: 1,
      })
    })
    expect(screen.getByText('Cell cell-a')).toBeTruthy()

    act(() => {
      deckGlMock.props.onClick?.({ layer: null, index: -1, x: 1, y: 1 })
    })
    expect(screen.queryByText('Cell cell-a')).toBeNull()
  })

  it('shows the transcript tooltip on hover, and names a cell by its outline', async () => {
    await renderViewer()

    act(() => {
      deckGlMock.props.onHover?.({
        layer: { id: REGION_TRANSCRIPTS_LAYER_ID },
        index: 1,
        x: 5,
        y: 5,
      })
    })
    expect(screen.getByText('KRT19')).toBeTruthy()

    const outlines = layer(REGION_OUTLINES_LAYER_ID)?.props.data as readonly unknown[]
    act(() => {
      deckGlMock.props.onHover?.({
        layer: { id: REGION_OUTLINES_LAYER_ID },
        index: 2,
        object: outlines[2],
        x: 5,
        y: 5,
      })
    })
    expect(screen.getByText('Cell cell-b')).toBeTruthy()
  })

  it('draws the nuclei of the cells in view once asked, and names one’s cell on hover and click', async () => {
    const nucleus = (cell: string, x: number): SpatialElement => ({
      id: cell as CellId,
      geometry: {
        kind: 'polygon',
        rings: [square(x).map((p) => ({ ...p, x: micrometers(p.x + 2) }))],
      },
      metadata: { segmentation: { kind: 'nucleus', cellId: cell } },
    })
    const loadNucleusOutlines = vi.fn(() =>
      Promise.resolve([nucleus('cell-a', 0), nucleus('cell-z', 20)]),
    )
    const points = [
      { ...point(2, 10, 'cell-a'), overlapsNucleus: true },
      { ...point(4, 12, 'cell-a', 'KRT19'), overlapsNucleus: false },
      point(12, 14, 'cell-b'),
    ]
    const onViewChange = vi.fn()
    await renderViewer({
      loaders: loaders({
        loadTranscripts: vi.fn(() =>
          Promise.resolve<TranscriptRegionResult>({ points, hitPointLimit: false }),
        ),
        loadNucleusOutlines,
      }),
      hasNuclei: true,
      onViewChange,
    })

    // Off as the view opens, and read only once asked for.
    const nuclei = screen.getByRole('switch', { name: 'Nuclei' })
    expect(nuclei).not.toBeChecked()
    expect(loadNucleusOutlines).not.toHaveBeenCalled()
    expect(layerIds()).not.toContain(REGION_NUCLEI_LAYER_ID)

    fireEvent.click(nuclei)
    expect(screen.getByText('Reading nucleus outlines…')).toBeTruthy()
    await act(async () => {
      await Promise.resolve()
    })

    expect(loadNucleusOutlines).toHaveBeenCalledWith(
      'https://example.org/run',
      { minX: -10, minY: -10, maxX: 50, maxY: 50 },
      expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
    )
    expect(layerIds()).toEqual([
      REGION_OUTLINES_LAYER_ID,
      REGION_NUCLEI_LAYER_ID,
      REGION_TRANSCRIPTS_LAYER_ID,
    ])
    // cell-z is not in view: only cell-a's nucleus, as two rings.
    const paths = layer(REGION_NUCLEI_LAYER_ID)?.props.data as readonly unknown[]
    expect(paths).toHaveLength(2)

    act(() => {
      deckGlMock.props.onHover?.({
        layer: { id: REGION_NUCLEI_LAYER_ID },
        index: 0,
        object: paths[0],
        x: 5,
        y: 5,
      })
    })
    expect(screen.getByText('Nucleus of cell cell-a')).toBeTruthy()
    expect(screen.getByText('1 over the nucleus')).toBeTruthy()

    act(() => {
      deckGlMock.props.onClick?.({
        layer: { id: REGION_NUCLEI_LAYER_ID },
        index: 0,
        object: paths[0],
        x: 1,
        y: 1,
      })
    })
    expect(screen.getByText('Cell cell-a')).toBeTruthy()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    expect(onViewChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({ showNuclei: true }) as unknown,
      }),
    )
  })

  it('offers no Nuclei where the dataset has none', async () => {
    await renderViewer({
      loaders: loaders({ loadNucleusOutlines: vi.fn(() => Promise.resolve([])) }),
      hasNuclei: false,
    })

    expect(screen.queryByRole('switch', { name: 'Nuclei' })).toBeNull()
  })

  it('colours by gene and says why when the transcripts have no cells', async () => {
    const reason =
      "This run has no transcripts.parquet, so the transcripts come from transcripts.zarr.zip, which holds no cells: each one's cell is not known."
    const points = POINTS.map((transcript) => ({
      ...transcript,
      cellId: null,
      cellAssignment: 'unavailable' as const,
    }))
    await renderViewer({
      loaders: loaders({
        loadTranscripts: vi.fn(() =>
          Promise.resolve<TranscriptRegionResult>({
            points,
            hitPointLimit: false,
            cellsUnavailable: reason,
          }),
        ),
      }),
    })

    expect(screen.getByText('4 transcripts at QV ≥ 20, z 10 to 16 µm.')).toBeTruthy()
    expect(screen.getByText(`${reason} They are coloured by gene.`)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Gene' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Cell' })).toBeDisabled()
    const unassigned = screen.getByRole('switch', { name: 'Unassigned' })
    expect(unassigned).toBeChecked()
    expect(unassigned).toBeDisabled()
    // Every transcript drawn, none faint.
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 4 })
  })

  it('hides the tooltip on Escape until the pointer reaches another transcript', async () => {
    await renderViewer()
    const hover = (index: number) => {
      act(() => {
        deckGlMock.props.onHover?.({
          layer: { id: REGION_TRANSCRIPTS_LAYER_ID },
          index,
          x: 5,
          y: 5,
        })
      })
    }

    hover(1)
    expect(screen.getByText('KRT19')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText('KRT19')).toBeNull()
    hover(1)
    expect(screen.queryByText('KRT19')).toBeNull()
    hover(0)
    expect(screen.getByText('EPCAM')).toBeTruthy()
  })

  it('reads again when the selection changes, cancelling the read before', async () => {
    const signals: AbortSignal[] = []
    const shown = props({
      loaders: loaders({
        loadTranscripts: (_url, _selection, options) => {
          signals.push(options.signal)
          return new Promise(() => {})
        },
      }),
    })
    const { rerender } = render(<RegionTranscriptsViewer {...shown} />)

    rerender(
      <RegionTranscriptsViewer
        {...shown}
        request={request({
          selection: { kind: 'box', bbox: { ...SELECTION.bbox, maxX: micrometers(80) } },
        })}
      />,
    )

    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
  })

  it('offers a per-gene dataset with no gene selected its top genes, and reads none until asked', async () => {
    const shown = props({ perGene: true, geneRanking: { status: 'loading' } })
    const { rerender } = render(<RegionTranscriptsViewer {...shown} />)
    await act(async () => {
      await Promise.resolve()
    })

    expect(shown.loaders.loadTranscripts).not.toHaveBeenCalled()
    // The cells' outlines are drawn meanwhile.
    expect(shown.loaders.loadOutlines).toHaveBeenCalled()
    expect(
      screen.getByText(/No genes are selected\. .*Counting the selection's genes…/),
    ).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Show the top 10 genes' })
    expect((button as HTMLButtonElement).disabled).toBe(true)

    rerender(<RegionTranscriptsViewer {...shown} geneRanking={RANKING} />)
    expect(shown.loaders.loadTranscripts).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show the top 10 genes' }))
    await act(async () => {
      await Promise.resolve()
    })

    expect(shown.loaders.loadTranscripts).toHaveBeenCalledTimes(1)
    expect(shown.loaders.loadTranscripts).toHaveBeenCalledWith(
      'https://example.org/run',
      SELECTION,
      expect.objectContaining({ featureNames: RANKED_GENES.slice(0, 10) }),
    )
    expect(
      screen.getByText(
        "The 10 genes most abundant in the selection's 2 cells, with 50% of the transcripts assigned to them: G1, G2, G3 +7. Selecting genes shows those instead.",
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show the top 10 genes' })).toBeNull()

    fireEvent.change(screen.getByRole('combobox', { name: 'Top genes' }), {
      target: { value: '5' },
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(shown.loaders.loadTranscripts).toHaveBeenLastCalledWith(
      'https://example.org/run',
      SELECTION,
      expect.objectContaining({ featureNames: RANKED_GENES.slice(0, 5) }),
    )
  })

  it('shows the selected genes only once some are selected, top genes asked for or not', async () => {
    const shown = props({ perGene: true, geneRanking: RANKING })
    const { rerender } = render(<RegionTranscriptsViewer {...shown} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show the top 10 genes' }))
    await act(async () => {
      await Promise.resolve()
    })

    rerender(
      <RegionTranscriptsViewer
        {...shown}
        request={request({ featureNames: ['EPCAM', 'KRT19'] })}
      />,
    )
    await act(async () => {
      await Promise.resolve()
    })

    expect(shown.loaders.loadTranscripts).toHaveBeenLastCalledWith(
      'https://example.org/run',
      SELECTION,
      expect.objectContaining({ featureNames: ['EPCAM', 'KRT19'] }),
    )
    expect(screen.queryByRole('combobox', { name: 'Top genes' })).toBeNull()
    expect(screen.queryByText(/most abundant/)).toBeNull()
    expect(screen.getByText(/The selected genes only/)).toBeTruthy()
  })

  it('says when the selection has no genes to offer', async () => {
    await renderViewer({
      perGene: true,
      geneRanking: {
        status: 'unavailable',
        message: 'The selection could not be counted.',
      },
    })

    expect(
      screen.getByText(
        /so select genes to see their transcripts\. The selection could not be counted\./,
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Show the top/ })).toBeNull()
  })

  it('reads all genes after the top genes, shows progress, and cancels', async () => {
    const fake = fakeScan()
    const loadTranscripts = vi.fn(() =>
      Promise.resolve<TranscriptRegionResult>({ points: POINTS, hitPointLimit: false }),
    )
    const shown = props({
      perGene: true,
      geneRanking: RANKING,
      loaders: loaders({ loadTranscripts, openScan: () => Promise.resolve(fake.scan) }),
    })
    const { rerender } = render(<RegionTranscriptsViewer {...shown} />)
    await act(async () => {
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Read All Genes (2.57 GB)' }))
    // The top genes first.
    expect(fake.runs).toHaveLength(0)
    await act(async () => {
      await Promise.resolve()
    })
    expect(loadTranscripts).toHaveBeenCalledWith(
      'https://example.org/run',
      SELECTION,
      expect.objectContaining({ featureNames: RANKED_GENES.slice(0, 10) }),
    )
    expect(fake.runs).toHaveLength(1)

    // A refined ranking does not take bandwidth from the scan.
    const calls = loadTranscripts.mock.calls.length
    rerender(
      <RegionTranscriptsViewer
        {...shown}
        geneRanking={
          RANKING.status === 'ready'
            ? { ...RANKING, genes: [...RANKING.genes].reverse() }
            : RANKING
        }
      />,
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(loadTranscripts).toHaveBeenCalledTimes(calls)

    await act(async () => {
      fake.update({ running: true, bytesDone: 1_285_000_000, keptCount: 3 })
      // Updates are drawn at most once a second, on a timer.
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.getByText('Reading all genes: 50% of 2.57 GB')).toBeTruthy()
    // The scan's genes other than the top genes join the top genes'.
    expect(fake.lastPointOptions?.excludeGenes).toEqual(
      new Set(RANKED_GENES.slice(0, 10)),
    )
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 5 })

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(fake.runs[0]?.aborted).toBe(true)
    act(() => {
      fake.update({ running: false })
    })
    expect(
      screen.getByRole('button', { name: 'Continue Reading (1.29 GB)' }),
    ).toBeTruthy()
    expect(screen.getByText(/Reading all genes stopped at 50% of 2.57 GB/)).toBeTruthy()
  })

  it('draws the scan alone once every gene is read', async () => {
    const fake = fakeScan({
      complete: true,
      phase: null,
      bytesDone: 2_570_000_000,
      keptCount: 1,
      elapsedMs: 95_000,
    })
    const loadTranscripts = vi.fn(() =>
      Promise.resolve<TranscriptRegionResult>({ points: POINTS, hitPointLimit: false }),
    )
    await renderViewer({
      perGene: true,
      geneRanking: RANKING,
      loaders: loaders({ loadTranscripts, openScan: () => Promise.resolve(fake.scan) }),
    })

    expect(loadTranscripts).not.toHaveBeenCalled()
    expect(layer(REGION_TRANSCRIPTS_LAYER_ID)?.props.data).toMatchObject({ length: 1 })
    expect(
      screen.getByText('Every gene read: 2.57 GB from 1 tile in 1 min 35 s.'),
    ).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: /Read All Genes|Show the top/ }),
    ).toBeNull()
  })

  it('returns to 2D', async () => {
    const shown = await renderViewer()

    fireEvent.click(screen.getByRole('button', { name: '2D View' }))

    expect(shown.props.onClose).toHaveBeenCalled()
  })
})
