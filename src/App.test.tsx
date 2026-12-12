import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  App,
  type AnalysisEmbeddingsLoader,
  type AnnotationGroupLoader,
  type AnnotationLoader,
  type BoundaryElementsLoader,
  type CellTranscriptDistributionLoader,
  type CustomMorphologyLayerLoader,
  type DatasetDiagnosticsRunner,
  type DatasetOverviewLoader,
  type DatasetWarmupLoader,
  type GeneExpressionLoader,
  type GenePanelLoader,
  type RoiCellsLoader,
  type RoiGeneStatsLoader,
  type RegionTranscriptsLoader,
  type RoiTranscriptsLoader,
  type TranscriptAggregateLoader,
  type TranscriptCapabilitiesLoader,
  type TranscriptViewportLoader,
} from './App'
import { intToCellId } from './data/cellid'
import { imagePixels, micrometers } from './data/coords'
import { NO_ANNOTATION_GROUP_ID } from './data/datasetAnnotations'
import { warmDatasetForRoi } from './data/datasetWarmup'
import { DEMO_DATASET_URL, initialViewerState, useViewerStore } from './store/viewerStore'
import type { SpatialElement } from './datasets/spatialDataset'
import type { MorphologyImage } from './data/morphologyImage'
import type { TiffPyramidLoader } from './tiff/loader'
import { DatasetIsCollectionError } from './datasets/datasetManifest'
import {
  decodeShapesLink,
  encodeShapesLink,
} from './features/annotations/geometricAnnotationLink'
import { geometricAnnotationFromRoiSelection } from './features/annotations/geometricAnnotationModel'
import type { SpatialDatasetDetector } from './features/app-shell/appDependencies'
import { parseDatasetCollection } from './datasets/datasetCollection'
import { xeniumOverviewCellsForSelection } from './datasets/xeniumDatasetReaders'
import {
  appTestDependencies,
  appViewportRectFixture,
  createSpatialDatasetLoaderMock,
  createVisiumHdDatasetMock,
  createVisiumHdDetectorMock,
  deferredPromise,
  installAppViewportFixture,
  offlineFetch,
  openControls,
  pendingPromise,
  visiumHdBinFixture,
  visiumHdDetectionFixture,
  visiumHdMetaFixture,
  visiumOverviewFixture,
  type AppTestDependencyProps,
} from './test/appTestHarness'
import type { Annotation } from './data/annotation'
import { TRANSCRIPT_GENE_PALETTE } from './features/transcripts/transcriptGeneLegendModel'

vi.mock('@deck.gl/react', () => ({
  DeckGL: ({
    layers = [],
    onClick,
  }: {
    readonly layers?: readonly unknown[]
    readonly onClick?: (info: {
      readonly layer?: { readonly id: string }
      readonly object?: unknown
      readonly x: number
      readonly y: number
    }) => void
  }) => (
    <div data-testid="deckgl">
      {layers.map((layer) => {
        const candidate = layer as {
          readonly id?: string
          readonly props?: {
            readonly id?: string
            readonly data?: readonly unknown[]
            // Packed layers keep their objects here for picking.
            readonly cells?: readonly unknown[]
            // Or build the picked one (grid bins).
            readonly pickObject?: ((index: number) => unknown) | null
          }
        }
        const id = candidate.id ?? candidate.props?.id ?? 'unknown-layer'
        const data = candidate.props?.cells ?? candidate.props?.data ?? []
        const pickObject = candidate.props?.pickObject
        const clickObject =
          typeof pickObject === 'function'
            ? pickObject(0)
            : Array.isArray(data)
              ? data[0]
              : undefined

        return (
          <div
            key={id}
            data-testid={`deck-layer-${id}`}
            data-count={String(data.length)}
            onClick={() => {
              onClick?.({ layer: { id }, object: clickObject, x: 0, y: 0 })
            }}
          />
        )
      })}
    </div>
  ),
}))

vi.mock('./datasets/datasetFactory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./datasets/datasetFactory')>()

  return {
    ...actual,
    detectSpatialDataset: vi.fn(async (baseUrl: string) => ({
      platform: 'xenium' as const,
      baseUrl: baseUrl.replace(/\/+$/, ''),
      checked: [],
    })),
  }
})

vi.mock('./data/datasetAnnotations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./data/datasetAnnotations')>()

  return {
    ...actual,
    loadDatasetAnnotationGroups: vi.fn(async () => []),
  }
})

vi.mock('./data/datasetWarmup', () => ({
  warmDatasetForRoi: vi.fn(async () => undefined),
}))

// A shape's name, leaving out Segment Region's list of regions.
const SHAPE_NAME_TEXT = { ignore: 'script, style, option' }

function TestApp(props: AppTestDependencyProps) {
  return <App dependencies={appTestDependencies(props)} />
}

describe('App', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/')
    // The start screen keeps the examples for the session (15.3-A).
    window.sessionStorage.clear()
    // The address box starts empty (15.3-A); most tests load the demo as if
    // its address had been typed in.
    useViewerStore.setState({ ...initialViewerState, datasetUrl: DEMO_DATASET_URL })
    vi.mocked(warmDatasetForRoi).mockClear()
    // Never the network; a loader a test leaves alone fails at once.
    vi.stubGlobal('fetch', offlineFetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    // Reads a test leaves running carry on past this hook (a clicked cell's
    // card is still detecting the dataset), so they stay offline too.
    vi.stubGlobal('fetch', offlineFetch)
  })

  // About 1.4 s alone, but over 5 s on CI's runner beside other test files:
  // the file's first render, and many role queries over the whole shell.
  it('renders the shell with each control in its place', () => {
    useViewerStore.setState(initialViewerState)
    render(<TestApp />)

    expect(screen.queryByText('Xenium Explorer')).not.toBeInTheDocument()
    expect(screen.getByRole('toolbar', { name: 'Tools' })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Layers' })).toBeInTheDocument()

    openControls('open-dataset')
    const datasetInput = screen.getByLabelText('Dataset or image URL')
    expect(datasetInput).toBeInstanceOf(HTMLInputElement)
    if (datasetInput instanceof HTMLInputElement) {
      expect(datasetInput.value).toBe('')
    }
    expect(screen.getByRole('button', { name: 'Load Dataset' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Morphology image' })).toBeChecked()

    openControls('diagnostics')
    const drawer = screen.getByRole('dialog', { name: 'Dataset info' })
    expect(
      within(drawer).getByRole('button', { name: 'Download diagnostics' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Download Diagnostics')).not.toBeInTheDocument()
    const boundaryLimitInput = within(drawer).getByRole('spinbutton', {
      name: 'Boundary limit',
    })
    expect(boundaryLimitInput).toHaveValue(100_000)
    expect(boundaryLimitInput).toHaveAttribute('max', '250000')
    expect(
      within(drawer).getByRole('checkbox', { name: 'Simplify outlines' }),
    ).toBeChecked()
    // The deck.gl layer and budget lines appear only with ?debug=1.
    expect(within(drawer).queryByText(/deck\.gl/)).not.toBeInTheDocument()
    expect(within(drawer).queryByText(/^Budget/)).not.toBeInTheDocument()

    openControls('image')
    expect(screen.getByRole('slider', { name: 'Dataset image opacity' })).toHaveValue(
      '100',
    )
    expect(screen.getByLabelText('Custom image URL')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Load Layer' })).toBeDisabled()
    openControls('cell-appearance')
    expect(screen.getByRole('slider', { name: 'Cell fill opacity' })).toHaveValue('50')
    expect(screen.getByRole('slider', { name: 'Cell boundary opacity' })).toHaveValue(
      '50',
    )

    openControls('settings')
    const coordinateUnitGroup = screen.getByRole('group', {
      name: 'Mouse coordinates',
    })
    expect(
      within(coordinateUnitGroup).getByRole('button', { name: 'µm' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      within(coordinateUnitGroup).getByRole('button', { name: 'px' }),
    ).toHaveAttribute('aria-pressed', 'false')

    expect(screen.queryByRole('button', { name: 'Measure options' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )

    openControls('genes')
    expect(screen.getByLabelText('Gene selection')).toBeDisabled()
    expect(screen.getByLabelText('Gene set symbols')).toBeDisabled()
    expect(screen.queryByRole('combobox', { name: 'Combine genes' })).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Gene scale' })).toHaveValue('plasma')
    expect(screen.getByRole('combobox', { name: 'Expression detail' })).toHaveValue(
      'auto',
    )
    openControls('color-by')
    expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
      'transcript-count',
    )

    openControls('transcripts')
    expect(screen.getByRole('checkbox', { name: 'Show transcripts' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Detail' })).toHaveValue('auto')
    expect(screen.getByRole('meter', { name: 'Exact points' })).toHaveAttribute(
      'aria-valuemax',
      '100000',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit Max' }))
    const transcriptExactBudgetInput = screen.getByRole('spinbutton', {
      name: 'Exact budget',
    })
    expect(transcriptExactBudgetInput).toHaveValue(100_000)
    expect(transcriptExactBudgetInput).toHaveAttribute('max', '1000000')
    expect(screen.getByRole('combobox', { name: 'Feature filter' })).toHaveValue('all')
    expect(screen.getByLabelText('Feature search')).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Density color' })).toHaveValue('thermal')
    expect(screen.getByRole('combobox', { name: 'Point color' })).toHaveValue('feature')
    expect(screen.getByRole('spinbutton', { name: 'Min QV' })).toHaveValue(20)
    expect(screen.getByRole('checkbox', { name: 'Gene-only calls' })).toBeChecked()
    expect(screen.getByRole('slider', { name: 'Transcript opacity' })).toHaveValue('85')
    expect(screen.getByRole('slider', { name: 'Point size' })).toHaveValue('2')

    // Magic Lens: the tool, and its popover without Min QV (F21).
    expect(screen.getByRole('button', { name: 'Magic Lens' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    openControls('magic-lens')
    const lens = screen.getByRole('dialog', { name: 'Magic Lens options' })
    expect(within(lens).getByRole('slider', { name: 'Radius' })).toHaveValue('80')
    expect(within(lens).getByRole('button', { name: 'Summarise View' })).toBeDisabled()
    expect(within(lens).queryByRole('spinbutton', { name: 'Min QV' })).toBeNull()

    openControls('clusters')
    expect(screen.getByRole('combobox', { name: 'Annotation set' })).toHaveValue('all')
    expect(screen.getByRole('combobox', { name: 'Annotation set' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Load Annotations' })).toBeDisabled()

    openControls('embedding')
    const embedding = screen.getByRole('region', { name: 'Embedding' })
    expect(
      within(embedding).getByRole('combobox', { name: 'Embedding view' }),
    ).toBeDisabled()
    expect(
      within(embedding).getByRole('button', { name: 'Load Embeddings' }),
    ).toBeDisabled()

    // Cards appear with what they show.
    expect(screen.queryByRole('region', { name: 'Cell' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  }, 15_000)

  it('leaves windows a Visium HD dataset lacks out of its link (EXP-277)', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(visiumUrl)}&panel=cells%2Cplots%2Cquery`,
    )
    const viewport = installAppViewportFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview: visiumOverviewFixture(),
      overrides: {
        matrix: vi.fn(async () => ({
          geneNames: ['A2M', 'GAD1'],
          cells: new Map([['BC-1', { geneNames: ['A2M', 'GAD1'], counts: [7, 2] }]]),
        })),
      },
    })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )

      await waitFor(
        () => {
          expect(document.querySelector('.shell-summary')?.textContent).toMatch(
            /^Visium HD ·/,
          )
        },
        { timeout: 8_000 },
      )
      // Rewritten for the open dataset: a rewritten link has cellBounds.
      await waitFor(
        () => {
          expect(window.location.hash).toContain('cellBounds=')
        },
        { timeout: 8_000 },
      )
      // Only the default section was open, so panel= is left out.
      expect(new URLSearchParams(window.location.hash.slice(1)).get('panel')).toBeNull()
    } finally {
      viewport.restore()
    }
  })

  it('hides transcript controls, Plots and Query for Visium HD datasets', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(
      null,
      '',
      `/#dataset=${encodeURIComponent(visiumUrl)}&tab=transcripts`,
    )
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const matrix = vi.fn(async () => ({
      geneNames: ['A2M', 'GAD1'],
      cells: new Map([
        ['BC-1', { geneNames: ['A2M', 'GAD1'], counts: [7, 2] }],
        ['BC-2', { geneNames: ['GAD1'], counts: [3] }],
      ]),
    }))
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: { matrix },
    })
    const getSpatialDataset = createSpatialDatasetLoaderMock(visiumDataset)

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
        />,
      )

      // tab=transcripts opens the Transcripts section, until the dataset has
      // none.
      expect(screen.getByRole('button', { name: /^Transcripts/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      )

      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      await waitFor(() => {
        expect(detectSpatialDataset).toHaveBeenCalled()
        expect(visiumDataset.readBinnedOverview).toHaveBeenCalled()
      })
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)

      await waitFor(() => {
        expect(
          screen.queryByRole('button', { name: /^Transcripts/ }),
        ).not.toBeInTheDocument()
      })
      expect(screen.getByRole('button', { name: /^Bins/ })).toBeInTheDocument()
      expect(
        screen.queryByRole('checkbox', { name: 'Show transcripts' }),
      ).not.toBeInTheDocument()
      // Plots and Cell Query read cells, which bins are not (EXP-030).
      expect(screen.queryByRole('button', { name: 'Plots' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Query' })).not.toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('loads an image-only source and enables GeoJSON shape annotations', async () => {
    const imageUrl = 'https://example.test/images/sample.ome.tif'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(imageUrl)}`)
    const viewport = installAppViewportFixture()
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:geometric-annotations')
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    const downloadClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const loader = imageOnlyTiffLoaderFixture(imageUrl)
    const imageDataset = {
      meta: vi.fn(async () => ({
        platform: 'image' as const,
        units: loader.units,
        extent: {
          minX: micrometers(0),
          maxX: micrometers(80),
          minY: micrometers(0),
          maxY: micrometers(40),
        },
        capabilities: {
          cellBoundaries: false,
        },
        channels: loader.channels,
      })),
      image: vi.fn(async () => ({ kind: 'pyramid' as const, loader })),
    }
    const computeAutoChannelContrast = vi.fn(async () => ({
      min: 0,
      max: 255,
      histogram: {
        bins: Array.from({ length: 32 }, () => 1),
        maxCount: 1,
        min: 0,
        max: 255,
        sampleCount: 32,
      },
    }))
    const detectSpatialDataset = vi.fn(async () => ({
      platform: 'image' as const,
      baseUrl: imageUrl,
      imageUrl,
      checked: [],
    }))
    const getSpatialDataset = createSpatialDatasetLoaderMock(imageDataset)
    const loadDatasetOverview: ReturnType<typeof vi.fn<DatasetOverviewLoader>> = vi.fn(
      async () => {
        throw new Error('Image-only loading must not request overview cells.')
      },
    )

    try {
      render(
        <TestApp
          computeAutoChannelContrast={computeAutoChannelContrast}
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
          loadDatasetOverview={loadDatasetOverview}
        />,
      )

      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      await waitFor(() => {
        expect(imageDataset.image).toHaveBeenCalledTimes(1)
      })
      // The image layout replaces the default one (with cells, transcripts and
      // Magic Lens) once the image has opened, after image() resolves; only it
      // has a Segmentation section.
      await screen.findByTitle('Show Segmentation')
      expect(imageDataset.meta).toHaveBeenCalled()
      expect(loadDatasetOverview).not.toHaveBeenCalled()
      expect(screen.queryByText('Please load a dataset')).not.toBeInTheDocument()
      // An image has no cells, transcripts or Magic Lens; a segmentation can
      // be imported onto it.
      const layers = screen.getByRole('complementary', { name: 'Layers' })
      expect(
        within(layers)
          .getAllByRole('heading', { level: 3 })
          .map((heading) => heading.firstChild?.firstChild?.textContent),
      ).toEqual(['Image', 'Segmentation', 'Annotations'])
      expect(screen.queryByRole('button', { name: 'Magic Lens' })).toBeNull()

      openControls('image')
      // The channels arrive after image() resolves.
      await waitFor(() => {
        expect(screen.getByRole('checkbox', { name: 'DAPI' })).toBeChecked()
      })
      expect(screen.getByRole('checkbox', { name: 'Marker' })).toBeChecked()
      expect(screen.getByLabelText('DAPI color')).toHaveValue('#5890ff')
      expect(screen.queryByRole('slider', { name: 'Cell fill opacity' })).toBeNull()
      expect(screen.queryByRole('slider', { name: 'Cell boundary opacity' })).toBeNull()
      expect(screen.queryByLabelText('Cell boundaries')).toBeNull()

      // Box draws a GeoJSON shape, named in the New shape card.
      expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
        'aria-disabled',
        'false',
      )
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
      expect(screen.getByRole('region', { name: 'New shape' })).toBeInTheDocument()
      expect(screen.getByLabelText('Shape name')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Export Cells' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Stop drawing' }))
      expect(screen.getByRole('button', { name: 'Pan' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      openControls('shapes')
      expect(screen.getByRole('heading', { name: 'GeoJSON shapes' })).toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: 'Annotation set' })).toBeNull()

      // A failed import says why, and the next good import clears it.
      fireEvent.change(screen.getByLabelText('Import GeoJSON'), {
        target: {
          files: [
            new File(
              [
                JSON.stringify({
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'LineString', coordinates: [] },
                }),
              ],
              'line.geojson',
              { type: 'application/geo+json' },
            ),
          ],
        },
      })
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'line.geojson has no Polygon or MultiPolygon shapes. Skipped 1 line.',
      )

      fireEvent.change(screen.getByLabelText('Import GeoJSON'), {
        target: {
          files: [
            new File(
              [
                JSON.stringify({
                  type: 'Feature',
                  properties: { label: 'Image region' },
                  geometry: {
                    type: 'Polygon',
                    coordinates: [
                      [
                        [10, 10],
                        [20, 10],
                        [20, 20],
                        [10, 10],
                      ],
                    ],
                  },
                }),
              ],
              'region.geojson',
              { type: 'application/geo+json' },
            ),
          ],
        },
      })

      // In the Annotations list and the legend (a11y-ui review ISS-112).
      expect(await screen.findAllByText('Image region', SHAPE_NAME_TEXT)).toHaveLength(2)
      expect(screen.queryByText(/line\.geojson has no/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Export GeoJSON' })).toBeEnabled()
      expect(screen.getByTestId('deck-layer-geometric-annotations')).toHaveAttribute(
        'data-count',
        '1',
      )

      fireEvent.click(screen.getByRole('button', { name: 'Export GeoJSON' }))

      expect(downloadClickSpy).toHaveBeenCalledTimes(1)
      // Named after the dataset, as the other exports are.
      expect(downloadClickSpy.mock.contexts[0]).toHaveProperty(
        'download',
        'sample-geometric-annotations.geojson',
      )
      const blob = createObjectUrlSpy.mock.calls[0]?.[0]
      expect(blob).toBeInstanceOf(Blob)

      // An image's shapes go out in its pixels, as QuPath reads them.
      expect(screen.getByLabelText('Shape coordinates')).toHaveValue('pixel')
      if (blob instanceof Blob) {
        await expect(blob.text()).resolves.toContain('"coordinate_unit": "pixel"')
      }

      fireEvent.change(screen.getByLabelText('Shape coordinates'), {
        target: { value: 'micrometer' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Export GeoJSON' }))
      const micrometreBlob = createObjectUrlSpy.mock.calls[1]?.[0]
      expect(micrometreBlob).toBeInstanceOf(Blob)
      if (micrometreBlob instanceof Blob) {
        await expect(micrometreBlob.text()).resolves.toContain(
          '"coordinate_unit": "micrometer"',
        )
      }
    } finally {
      viewport.restore()
      createObjectUrlSpy.mockRestore()
      revokeObjectUrlSpy.mockRestore()
      downloadClickSpy.mockRestore()
    }
  })

  describe('shapes in the link', () => {
    const imageUrl = 'https://example.test/images/sample.ome.tif'
    const shapesInHash = () =>
      new URLSearchParams(window.location.hash.slice(1)).get('shapes')
    const box = (id: string, label: string, minX: number, maxX: number) => ({
      ...geometricAnnotationFromRoiSelection({
        id,
        label,
        color: '#abcdef',
        selection: {
          kind: 'box',
          bbox: {
            minX: micrometers(minX),
            minY: micrometers(5),
            maxX: micrometers(maxX),
            maxY: micrometers(15),
          },
        },
      }),
      objectId: `00000000-0000-4000-8000-0000000000${label.length}${id.length}`,
    })

    async function openLinkWithShapes(value: string) {
      window.history.replaceState(
        null,
        '',
        `/#xv=2&dataset=${encodeURIComponent(imageUrl)}&shapes=${value}`,
      )
      render(<TestApp {...imageOnlyAppProps(imageUrl)} />)
      await screen.findByTitle('Show Segmentation')
      openControls('shapes')
    }

    it('opens the link’s shapes with the image, keeps the link as it was, and writes a drawn one', async () => {
      const viewport = installAppViewportFixture()
      const hidden = { ...box('a', 'Tumour edge', 10, 30), visible: false }
      const value = await encodeShapesLink([hidden, box('b', 'Stroma', 40, 60)])
      if (value.status !== 'ready') throw new Error('Expected shapes for the link.')

      try {
        await openLinkWithShapes(value.value)

        // They come back with their name, colour and visibility.
        // In the Annotations list and the legend (a11y-ui review ISS-112).
        expect(await screen.findAllByText('Tumour edge', SHAPE_NAME_TEXT)).toHaveLength(2)
        expect(screen.getAllByText('Stroma', SHAPE_NAME_TEXT)).toHaveLength(2)
        expect(screen.getByLabelText('Tumour edge visible')).not.toBeChecked()
        expect(screen.getByLabelText('Stroma visible')).toBeChecked()
        expect(screen.getByLabelText('Stroma color')).toHaveValue('#abcdef')
        // Only the visible one is drawn.
        expect(screen.getByTestId('deck-layer-geometric-annotations')).toHaveAttribute(
          'data-count',
          '1',
        )
        // The address keeps the link's shapes the same while they are opened.
        await waitFor(() => {
          expect(window.location.hash).toContain('cellBounds=')
        })
        expect(shapesInHash()).toBe(value.value)

        // A drawn shape joins them in the link, after its own debounce.
        fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
        const roiLayer = document.querySelector('.roi-draw-layer')
        if (!(roiLayer instanceof HTMLElement)) {
          throw new Error('Expected ROI draw layer.')
        }
        fireEvent.pointerDown(roiLayer, { clientX: 100, clientY: 100, pointerId: 1 })
        fireEvent.pointerMove(roiLayer, { clientX: 200, clientY: 150, pointerId: 1 })
        fireEvent.pointerUp(roiLayer, { clientX: 200, clientY: 150, pointerId: 1 })

        expect(await screen.findAllByText('ROI 1', SHAPE_NAME_TEXT)).toHaveLength(2)
        await waitFor(() => {
          expect(shapesInHash()).not.toBe(value.value)
        })
        const { shapes, message } = await decodeShapesLink(shapesInHash() ?? '')
        expect(message).toBeNull()
        expect(shapes.map((shape) => shape.label).sort()).toEqual([
          'ROI 1',
          'Stroma',
          'Tumour edge',
        ])
        expect(shapes.find((shape) => shape.label === 'Tumour edge')?.visible).toBe(false)

        // Removing every shape takes the parameter out.
        fireEvent.click(screen.getByRole('button', { name: 'Clear GeoJSON' }))
        await waitFor(() => {
          expect(shapesInHash()).toBeNull()
        })
      } finally {
        viewport.restore()
      }
    })

    it('says so, and opens without shapes, when the link’s value is not shapes', async () => {
      const viewport = installAppViewportFixture()

      try {
        await openLinkWithShapes('not-shapes')

        expect(await screen.findByRole('alert')).toHaveTextContent(
          'The shapes in this link could not be read, so none were added.',
        )
        expect(screen.getByRole('button', { name: 'Export GeoJSON' })).toBeDisabled()
        // The value is not kept in the address.
        await waitFor(() => {
          expect(window.location.hash).toContain('cellBounds=')
        })
        expect(shapesInHash()).toBeNull()
      } finally {
        viewport.restore()
      }
    })

    it('says that shapes too large for the link are left out of it, not dropping them', async () => {
      const viewport = installAppViewportFixture()
      let state = 3
      const next = () => (state = (state * 1_103_515_245 + 12_345) % 2_147_483_648)
      const ring = Array.from({ length: 4_000 }, () => [
        (next() % 100_000) / 10,
        (next() % 100_000) / 10,
      ])
      window.history.replaceState(
        null,
        '',
        `/#xv=2&dataset=${encodeURIComponent(imageUrl)}`,
      )

      try {
        render(<TestApp {...imageOnlyAppProps(imageUrl)} />)
        await screen.findByTitle('Show Segmentation')
        openControls('shapes')
        fireEvent.change(screen.getByLabelText('Import GeoJSON'), {
          target: {
            files: [
              new File(
                [
                  JSON.stringify({
                    type: 'Feature',
                    properties: { label: 'Crowded', coordinate_unit: 'micrometer' },
                    geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
                  }),
                ],
                'crowded.geojson',
                { type: 'application/geo+json' },
              ),
            ],
          },
        })

        // The shape stays in the list; the link says it is not in the link.
        expect(await screen.findAllByText('Crowded', SHAPE_NAME_TEXT)).toHaveLength(2)
        expect(
          await screen.findByText(
            'The shape is too large for the link; export it as GeoJSON.',
          ),
        ).toBeInTheDocument()
        await waitFor(() => {
          expect(window.location.hash).toContain('cellBounds=')
        })
        expect(shapesInHash()).toBeNull()
      } finally {
        viewport.restore()
      }
    })
  })

  // The 16 µm projection stayed on screen for the 8 µm bins, and points on
  // it selected nothing (EXP-253).
  it('drops a Visium HD tier projection when the bin size changes', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(visiumUrl)}&view=20,10,0,4`,
    )
    const viewport = installAppViewportFixture()
    const sixteen = visiumOverviewFixture()
    const eight = {
      ...sixteen,
      binSizeMicrometers: 8 as const,
      grid: { ...sixteen.grid, id: 'grid-8um', binSizeMicrometers: micrometers(8) },
      gridCells: { ...sixteen.gridCells, gridId: 'grid-8um', ids: ['BC8-1', 'BC8-2'] },
    }
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({
        baseUrl: visiumUrl,
        bins: [
          visiumHdBinFixture(),
          visiumHdBinFixture({
            binSizeMicrometers: 8,
            outputPath: 'binned_outputs/square_008um',
            tissuePositionsPath:
              'binned_outputs/square_008um/spatial/tissue_positions.parquet',
            scalefactorsPath:
              'binned_outputs/square_008um/spatial/scalefactors_json.json',
            filteredMatrixH5Path:
              'binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
          }),
        ],
      }),
    )
    const readBinnedOverview = vi.fn(async (binSize?: number) =>
      binSize === 8 ? eight : sixteen,
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview: sixteen,
      overrides: {
        readBinnedOverview,
        genePanel: vi.fn(async () => ['A2M']),
        matrix: vi.fn(async () => ({ geneNames: ['A2M'], cells: new Map() })),
      },
    })
    const loadAnalysisEmbeddings: ReturnType<typeof vi.fn<AnalysisEmbeddingsLoader>> =
      vi.fn(async () => [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath: 'binned_outputs/square_016um/analysis/umap/projection.csv',
          points: [
            { id: 'BC-1', x: 0, y: 0 },
            { id: 'BC-2', x: 10, y: 10 },
          ],
        },
      ])

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
          loadAnalysisEmbeddings={loadAnalysisEmbeddings}
        />,
      )
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)

      openControls('embedding')
      fireEvent.click(screen.getByTitle('Load embeddings'))
      expect(await screen.findByText('UMAP: 2 bins')).toBeInTheDocument()

      openControls('spot-options')
      const bins = screen.getByRole('region', { name: 'Visium HD dataset' })
      fireEvent.click(within(bins).getByRole('button', { name: '8 µm' }))
      await waitFor(() => {
        expect(readBinnedOverview).toHaveBeenLastCalledWith(8)
      })
      expect(await within(bins).findByText(/at 8 µm/)).toBeInTheDocument()

      expect(screen.queryByText('UMAP: 2 bins')).toBeNull()
      expect(screen.queryByRole('img', { name: 'UMAP embedding, 2 bins' })).toBeNull()
    } finally {
      viewport.restore()
    }
  })

  it('draws a Visium HD ROI, exports barcodes, and links barcode embeddings', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:visium-roi-barcodes')
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    const downloadClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const matrix = vi.fn(async () => ({
      geneNames: ['A2M', 'GAD1'],
      cells: new Map([
        ['BC-1', { geneNames: ['A2M', 'GAD1'], counts: [7, 2] }],
        ['BC-2', { geneNames: ['GAD1'], counts: [3] }],
      ]),
    }))
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: { matrix },
    })
    const getSpatialDataset = createSpatialDatasetLoaderMock(visiumDataset)
    const loadAnalysisEmbeddings: ReturnType<typeof vi.fn<AnalysisEmbeddingsLoader>> =
      vi.fn(async () => [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath:
            'binned_outputs/square_016um/analysis/umap/gene_expression_2_components/projection.csv',
          points: [
            { id: 'BC-1', x: 0, y: 0 },
            { id: 'BC-2', x: 10, y: 10 },
          ],
        },
      ])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [])
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => {
        throw new Error('Visium HD ROI drawing must not request top ROI genes.')
      },
    )

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
          loadAnalysisEmbeddings={loadAnalysisEmbeddings}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      await waitFor(() => {
        expect(detectSpatialDataset).toHaveBeenCalled()
        expect(visiumDataset.readBinnedOverview).toHaveBeenCalled()
      })
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 4, clientY: 4, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 316, clientY: 186, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 316, clientY: 186, pointerId: 1 })

      const selectionCard = await screen.findByRole('region', { name: 'ROI 1' })
      const roiGeneDistribution = await within(selectionCard).findByLabelText(
        'ROI gene distribution',
      )
      expect(roiGeneDistribution).toHaveTextContent('ROI genes')
      expect(roiGeneDistribution).toHaveTextContent('A2M')
      expect(roiGeneDistribution).toHaveTextContent('GAD1')
      expect(screen.queryByText('Top genes in selection')).toBeNull()
      fireEvent.click(within(selectionCard).getByRole('tab', { name: 'Bins' }))
      const summary = within(selectionCard).getByLabelText('ROI summary')
      expect(summary).toHaveTextContent('Bins')
      expect(summary).toHaveTextContent('2')
      expect(summary).toHaveTextContent('16 µm')
      expect(screen.getByRole('button', { name: 'Export Barcodes' })).toBeEnabled()
      expect(screen.queryByRole('button', { name: 'Export Cells' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Export Transcripts' })).toBeNull()
      expect(loadRoiCells).not.toHaveBeenCalled()
      expect(loadRoiGeneStats).not.toHaveBeenCalled()
      expect(matrix).toHaveBeenCalledWith(
        ['BC-1', 'BC-2'],
        16,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )

      fireEvent.click(screen.getByRole('button', { name: 'Export Barcodes' }))

      expect(downloadClickSpy).toHaveBeenCalled()
      const blob = createObjectUrlSpy.mock.calls[0]?.[0]
      expect(blob).toBeInstanceOf(Blob)

      if (blob instanceof Blob) {
        await expect(blob.text()).resolves.toContain('BC-1')
        await expect(blob.text()).resolves.toContain('BC-2')
      }

      openControls('embedding')
      fireEvent.click(screen.getByRole('button', { name: 'Load Embeddings' }))

      await waitFor(() => {
        expect(loadAnalysisEmbeddings).toHaveBeenCalledWith(
          visiumUrl,
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
            visiumHdBinSizeMicrometers: 16,
          }),
        )
      })
      expect(await screen.findByText('UMAP: 2 linked')).toBeInTheDocument()
      expect(
        screen.getByRole('img', { name: 'UMAP embedding, 2 bins' }),
      ).toBeInTheDocument()

      fireEvent.pointerDown(screen.getByRole('img', { name: 'UMAP embedding, 2 bins' }), {
        clientX: 12,
        clientY: 178,
      })

      expect(await screen.findByText('Selected bin')).toBeInTheDocument()
      expect(screen.getByText('BC-1')).toBeInTheDocument()
    } finally {
      viewport.restore()
      createObjectUrlSpy.mockRestore()
      revokeObjectUrlSpy.mockRestore()
      downloadClickSpy.mockRestore()
    }
  })

  it('reopens a link’s Visium HD bin card (15.5-B)', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(visiumUrl)}&card=bin%3ABC-2`,
    )
    const viewport = installAppViewportFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({ overview: visiumOverviewFixture() })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )

      const card = await screen.findByRole('region', { name: 'Bin' })
      expect(card).toHaveTextContent('BC-2')
      await waitFor(() => {
        expect(window.location.hash).toContain('card=bin%3ABC-2')
      })
    } finally {
      viewport.restore()
    }
  })

  it('keeps a Visium HD dataset open when another bin size fails to load', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    // Zoomed in far enough that 2 µm bins are read as 2 µm, not as a 16 µm view.
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(visiumUrl)}&view=20,10,0,4`,
    )
    const viewport = installAppViewportFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({
        baseUrl: visiumUrl,
        bins: [
          visiumHdBinFixture(),
          visiumHdBinFixture({
            binSizeMicrometers: 2,
            outputPath: 'binned_outputs/square_002um',
            tissuePositionsPath:
              'binned_outputs/square_002um/spatial/tissue_positions.parquet',
            scalefactorsPath:
              'binned_outputs/square_002um/spatial/scalefactors_json.json',
            filteredMatrixH5Path:
              'binned_outputs/square_002um/filtered_feature_bc_matrix.h5',
          }),
        ],
      }),
    )
    const overview = visiumOverviewFixture()
    let failTwoMicrometerBins = true
    const readBinnedOverview = vi.fn(async (binSize?: number) => {
      if (binSize === 2 && failTwoMicrometerBins) {
        throw new Error('HTTP 503 for square_002um/spatial/tissue_positions.parquet')
      }
      return binSize === 2 ? twoMicrometerOverview(overview) : overview
    })
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: {
        readBinnedOverview,
        genePanel: vi.fn(async () => ['A2M']),
        matrix: vi.fn(async () => ({ geneNames: ['A2M'], cells: new Map() })),
      },
    })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)
      // Summarise View waits for the viewer's first view report, which
      // carries the zoom that picks the tier to read.
      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )

      openControls('spot-options')
      const bins = screen.getByRole('region', { name: 'Visium HD dataset' })
      fireEvent.click(within(bins).getByRole('button', { name: '2 µm' }))

      await waitFor(() => {
        expect(within(bins).getByText(/HTTP 503/)).toBeInTheDocument()
      })
      expect(readBinnedOverview).toHaveBeenLastCalledWith(2)
      // The 16 µm bins stay open and drawn; only the bin control and the
      // diagnostics report the failed tier.
      expect(
        screen.queryByRole('region', { name: 'Open a dataset' }),
      ).not.toBeInTheDocument()
      expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
        'data-count',
        '2',
      )
      expect(within(bins).getByRole('button', { name: '2 µm' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      openControls('diagnostics')
      expect(screen.getByRole('status', { name: 'Fallback notices' })).toHaveTextContent(
        '2 µm bins could not be loaded, so the app kept the 16 µm bins already drawn.',
      )
      expect(screen.getByText(/Visium HD 2 µm bins failed/)).toBeInTheDocument()
      expect(screen.queryByRole('alert', { name: 'Load issues' })).toBeNull()

      // Clicking the failed size again retries it.
      failTwoMicrometerBins = false
      openControls('spot-options')
      fireEvent.click(
        within(screen.getByRole('region', { name: 'Visium HD dataset' })).getByRole(
          'button',
          { name: '2 µm' },
        ),
      )
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
          'data-count',
          '3',
        )
      })
      expect(
        screen.getByRole('region', { name: 'Visium HD dataset' }),
      ).not.toHaveTextContent('HTTP 503')
    } finally {
      viewport.restore()
    }
  })

  it('reads the drawn Visium HD bins after another bin size fails to load', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({
        baseUrl: visiumUrl,
        bins: [
          visiumHdBinFixture(),
          visiumHdBinFixture({
            binSizeMicrometers: 8,
            outputPath: 'binned_outputs/square_008um',
            tissuePositionsPath:
              'binned_outputs/square_008um/spatial/tissue_positions.parquet',
            scalefactorsPath:
              'binned_outputs/square_008um/spatial/scalefactors_json.json',
            filteredMatrixH5Path:
              'binned_outputs/square_008um/filtered_feature_bc_matrix.h5',
          }),
        ],
      }),
    )
    const overview = visiumOverviewFixture()
    const readBinnedOverview = vi.fn(async (binSize?: number) => {
      if (binSize === 8) {
        throw new Error('HTTP 503 for square_008um/spatial/tissue_positions.parquet')
      }
      return overview
    })
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: {
        readBinnedOverview,
        genePanel: vi.fn(async () => ['A2M']),
        matrix: vi.fn(async () => ({
          geneNames: ['A2M'],
          cells: new Map([['BC-1', { geneNames: ['A2M'], counts: [7] }]]),
        })),
        // Each tier answers with its own bin IDs.
        geneExpression: vi.fn(
          async (
            _bbox: unknown,
            _genes: readonly string[],
            options: { readonly binSizeMicrometers?: number } = {},
          ) => ({
            elements: [
              {
                id: options.binSizeMicrometers === 16 ? 'BC-1' : 'BC-8-1',
                position: { x: micrometers(10), y: micrometers(5) },
                count: 7,
              },
            ],
            genes: ['A2M'],
            maxCount: 7,
          }),
        ),
      },
    })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)
      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )

      openControls('spot-options')
      const bins = screen.getByRole('region', { name: 'Visium HD dataset' })
      fireEvent.click(within(bins).getByRole('button', { name: '8 µm' }))
      await waitFor(() => {
        expect(within(bins).getByText(/HTTP 503/)).toBeInTheDocument()
      })
      expect(within(bins).getByRole('button', { name: '8 µm' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
        'data-count',
        '2',
      )

      // 8 µm stays selected, but the 16 µm bins are drawn, so the reads
      // follow them: Magic Lens, the Bin card and selected-gene expression.
      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Summarise View' }))
      await waitFor(() => {
        expect(visiumDataset.matrix).toHaveBeenCalledWith(
          ['BC-1', 'BC-2'],
          expect.any(Number),
          expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
        )
      })
      expect(visiumDataset.matrix).toHaveBeenLastCalledWith(
        ['BC-1', 'BC-2'],
        16,
        expect.anything(),
      )

      openControls('cell-card')
      fireEvent.click(screen.getByTestId('deck-layer-spatial-grid-cells'))
      await waitFor(() => {
        expect(visiumDataset.matrix).toHaveBeenCalledWith(
          ['BC-1'],
          expect.any(Number),
          expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
        )
      })
      expect(visiumDataset.matrix).toHaveBeenLastCalledWith(
        ['BC-1'],
        16,
        expect.anything(),
      )

      openControls('genes')
      fireEvent.click(
        await within(screen.getByRole('region', { name: /^Bins/ })).findByRole('button', {
          name: 'A2M',
        }),
      )
      await waitFor(() => {
        expect(visiumDataset.geneExpression).toHaveBeenCalled()
      })
      for (const [, , options] of visiumDataset.geneExpression.mock.calls) {
        expect(options?.binSizeMicrometers).toBe(16)
      }
      // The selected 16 µm bin gets its expression score.
      openControls('cell-card')
      await waitFor(() => {
        expect(
          within(screen.getByRole('region', { name: 'Bin' })).getByText('Score')
            .nextElementSibling,
        ).toHaveTextContent('7')
      })
    } finally {
      viewport.restore()
    }
  })

  it('scans Visium HD viewport bins with selected-gene magic lens expression', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: {
        genePanel: vi.fn(async () => ['A2M', 'GAD1']),
        matrix: vi.fn(async () => ({
          geneNames: ['A2M', 'GAD1'],
          cells: new Map([
            [
              'BC-1',
              {
                geneNames: ['A2M', 'GAD1'],
                counts: [7, 2],
              },
            ],
            [
              'BC-2',
              {
                geneNames: ['GAD1'],
                counts: [3],
              },
            ],
          ]),
        })),
        geneExpression: vi.fn(async () => ({
          elements: [
            {
              id: 'BC-1',
              position: { x: micrometers(10), y: micrometers(5) },
              count: 7,
              cellArea: 256,
            },
          ],
          genes: ['A2M'],
          geneCounts: [{ gene: 'A2M', count: 7 }],
          maxCount: 7,
        })),
      },
    })
    const getSpatialDataset = createSpatialDatasetLoaderMock(visiumDataset)
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [])

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
          loadRoiCells={loadRoiCells}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)

      // The Magic Lens tool is the cursor lens; Summarise View in its
      // popover scans the whole view (D14).
      const lensTool = screen.getByRole('button', { name: 'Magic Lens' })
      await waitFor(() => {
        expect(lensTool).toHaveAttribute('aria-disabled', 'false')
      })
      fireEvent.click(lensTool)
      expect(lensTool).toHaveAttribute('aria-pressed', 'true')
      openControls('magic-lens')
      expect(screen.queryByRole('spinbutton', { name: 'Min QV' })).toBeNull()
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Summarise View' }))
      expect(lensTool).toHaveAttribute('aria-pressed', 'false')

      await waitFor(() => {
        expect(visiumDataset.matrix).toHaveBeenCalledWith(
          ['BC-1', 'BC-2'],
          16,
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })

      const allGeneResults = await screen.findByLabelText('Magic lens results')
      expect(allGeneResults).toHaveTextContent('UMIs')
      expect(allGeneResults).toHaveTextContent('12')
      expect(allGeneResults).toHaveTextContent('Bins')
      expect(allGeneResults).toHaveTextContent('2')
      expect(screen.getByLabelText('Magic lens gene distribution')).toHaveTextContent(
        'A2M',
      )
      expect(screen.getByLabelText('Magic lens gene distribution')).toHaveTextContent(
        'GAD1',
      )

      openControls('genes')
      fireEvent.click(
        await within(screen.getByRole('region', { name: /^Bins/ })).findByRole('button', {
          name: 'A2M',
        }),
      )

      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Summarise View' }))

      await waitFor(() => {
        expect(visiumDataset.geneExpression).toHaveBeenCalledWith(
          expect.objectContaining({
            minX: expect.any(Number) as number,
            maxX: expect.any(Number) as number,
            minY: expect.any(Number) as number,
            maxY: expect.any(Number) as number,
          }),
          ['A2M'],
          expect.objectContaining({
            binSizeMicrometers: 16,
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      expect(loadRoiCells).not.toHaveBeenCalled()

      const results = await screen.findByLabelText('Magic lens results')
      expect(results).toHaveTextContent('UMIs')
      expect(results).toHaveTextContent('7')
      expect(results).toHaveTextContent('Bins')
      expect(results).toHaveTextContent('2')
      expect(results).toHaveTextContent('Selected')
      expect(screen.getByLabelText('Magic lens gene distribution')).toHaveTextContent(
        'A2M',
      )
    } finally {
      viewport.restore()
    }
  })

  it('updates selected Visium HD bin info when selected-gene expression loads', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: {
        genePanel: vi.fn(async () => ['Actb']),
        geneExpression: vi.fn(async () => ({
          elements: [
            {
              id: 'BC-1',
              position: { x: micrometers(10), y: micrometers(5) },
              count: 7,
            },
          ],
          genes: ['Actb'],
          maxCount: 7,
        })),
        matrix: vi.fn(async () => ({
          geneNames: ['Actb', 'Gad1'],
          cells: new Map([
            [
              'BC-1',
              {
                geneNames: ['Actb', 'Gad1'],
                counts: [9, 3],
              },
            ],
          ]),
        })),
      },
    })
    const getSpatialDataset = createSpatialDatasetLoaderMock(visiumDataset)

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      await waitFor(() => {
        expect(visiumDataset.readBinnedOverview).toHaveBeenCalled()
      })
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
          'data-count',
          '2',
        )
      })

      openControls('cell-card')
      fireEvent.click(screen.getByTestId('deck-layer-spatial-grid-cells'))

      const initialBinInfo = screen.getByRole('region', { name: 'Bin' })
      expect(within(initialBinInfo).getByText('BC-1')).toBeInTheDocument()
      expect(
        within(initialBinInfo).getByText('Select a gene or gene set to load expression.'),
      ).toBeInTheDocument()

      await waitFor(() => {
        expect(visiumDataset.matrix).toHaveBeenCalledWith(
          ['BC-1'],
          16,
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      await waitFor(() => {
        expect(within(initialBinInfo).getByText('12 counts')).toBeInTheDocument()
      })
      expect(
        within(initialBinInfo).getByRole('button', { name: 'Refresh Bin GEX' }),
      ).toBeInTheDocument()
      expect(within(initialBinInfo).getAllByText('Selected bin').length).toBeGreaterThan(
        0,
      )
      expect(within(initialBinInfo).getByText('Actb')).toBeInTheDocument()
      expect(within(initialBinInfo).getByText('Gad1')).toBeInTheDocument()

      openControls('genes')
      expect(await screen.findByText(/ · 1 gene$/)).toBeInTheDocument()
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))

      await waitFor(() => {
        expect(visiumDataset.geneExpression).toHaveBeenCalled()
      })

      openControls('cell-card')
      const updatedBinInfo = screen.getByRole('region', { name: 'Bin' })
      await waitFor(() => {
        expect(within(updatedBinInfo).getByText('Loaded')).toBeInTheDocument()
      })
      expect(within(updatedBinInfo).getAllByText('Actb').length).toBeGreaterThan(0)
      expect(within(updatedBinInfo).getByText('7')).toBeInTheDocument()
      expect(
        within(updatedBinInfo).queryByText('No expression loaded'),
      ).not.toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('scores the selected Visium HD bin when bins are coloured by something else', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: {
        genePanel: vi.fn(async () => ['A2M']),
        matrix: vi.fn(async () => ({
          geneNames: ['A2M'],
          cells: new Map([['BC-1', { geneNames: ['A2M'], counts: [7] }]]),
        })),
        // Only the 16 µm tier answers with the drawn bin's ID.
        geneExpression: vi.fn(
          async (
            _bbox: unknown,
            _genes: readonly string[],
            options: { readonly binSizeMicrometers?: number } = {},
          ) => ({
            elements: [
              {
                id: options.binSizeMicrometers === 16 ? 'BC-1' : 'BC-8-1',
                position: { x: micrometers(10), y: micrometers(5) },
                count: 7,
              },
            ],
            genes: ['A2M'],
            maxCount: 7,
          }),
        ),
      },
    })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)
      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )

      openControls('cell-card')
      fireEvent.click(screen.getByTestId('deck-layer-spatial-grid-cells'))
      openControls('genes')
      fireEvent.click(
        await within(screen.getByRole('region', { name: /^Bins/ })).findByRole('button', {
          name: 'A2M',
        }),
      )
      openControls('cell-card')
      const score = () =>
        within(screen.getByRole('region', { name: 'Bin' })).getByText('Score')
          .nextElementSibling
      await waitFor(() => {
        expect(score()).toHaveTextContent('7')
      })

      // The bins lose their expression colours, but the card keeps the score.
      openControls('color-by')
      fireEvent.change(screen.getByRole('combobox', { name: 'Cell color' }), {
        target: { value: 'transcript-count' },
      })
      expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
        'transcript-count',
      )
      openControls('cell-card')
      expect(score()).toHaveTextContent('7')
    } finally {
      viewport.restore()
    }
  })

  // The Visium HD batch lists only bins that express a selected gene. The
  // selected bin, styled with the 0 of a bin missing from it, made the card's
  // score hook update during every render until React gave up (EXP-221).
  it('scores 0 a selected Visium HD bin the expression batch does not list', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      overrides: {
        genePanel: vi.fn(async () => ['A2M']),
        matrix: vi.fn(async () => ({
          geneNames: ['A2M'],
          cells: new Map([['BC-1', { geneNames: ['A2M'], counts: [0] }]]),
        })),
        // The clicked bin is BC-1; only BC-2 expresses the gene.
        geneExpression: vi.fn(async () => ({
          elements: [
            {
              id: 'BC-2',
              position: { x: micrometers(20), y: micrometers(5) },
              count: 7,
            },
          ],
          genes: ['A2M'],
          maxCount: 7,
        })),
      },
    })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)

      openControls('cell-card')
      fireEvent.click(screen.getByTestId('deck-layer-spatial-grid-cells'))
      openControls('genes')
      fireEvent.click(
        await within(screen.getByRole('region', { name: /^Bins/ })).findByRole('button', {
          name: 'A2M',
        }),
      )
      await waitFor(() => {
        expect(visiumDataset.geneExpression).toHaveBeenCalled()
      })
      openControls('cell-card')
      await waitFor(
        () => {
          expect(
            within(screen.getByRole('region', { name: 'Bin' })).getByText('Score')
              .nextElementSibling,
          ).toHaveTextContent('0')
        },
        { timeout: 3_000 },
      )
    } finally {
      viewport.restore()
    }
  })

  // A segmented cell's card read "no expression value matched this cell" for
  // every cell: expression comes by bins, and the projection onto cells was
  // computed and never read (EXP-254).
  it("scores a Visium HD segmented cell by its share of its bins' counts", async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(visiumUrl)}&genes=Actb&cellBounds=1`,
    )
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({
        baseUrl: visiumUrl,
        segmentedOutputs: {
          cellSegmentationsGeojsonPath: 'segmented_outputs/cell_segmentations.geojson',
        },
      }),
    )
    const cell = {
      id: 'cellid_000000001-1',
      geometry: {
        kind: 'polygon' as const,
        rings: [
          [
            { x: micrometers(0), y: micrometers(0) },
            { x: micrometers(10), y: micrometers(0) },
            { x: micrometers(10), y: micrometers(10) },
          ],
        ],
      },
    }
    // BC-1 holds 8 Actb counts over 4 barcodes; the cell holds 2 of them, so
    // its score is 8 × 2/4 = 4.
    const barcodeMappingAssignments = vi.fn(async () =>
      ['a', 'b', 'c', 'd'].map((barcode, index) => ({
        binId: 'BC-1',
        square002um: `s_002um_${barcode}`,
        cellId: index < 2 ? 'cellid_000000001-1' : null,
        inCell: index < 2,
        inNucleus: false,
      })),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      meta: visiumHdMetaFixture(overview, {
        capabilities: { cellBoundaries: true },
        segmentations: [
          {
            id: 'visium-hd-cell-segmentations',
            kind: 'cell' as const,
            label: 'Cell segmentations',
            sourceKind: 'geojson' as const,
            path: 'segmented_outputs/cell_segmentations.geojson',
          },
        ],
      }),
      overrides: {
        elements: vi.fn(async () => ({ elements: [cell] })),
        barcodeMappingAssignments,
        genePanel: vi.fn(async () => ['Actb']),
        geneExpression: vi.fn(async () => ({
          elements: [
            { id: 'BC-1', position: { x: micrometers(5), y: micrometers(5) }, count: 8 },
          ],
          genes: ['Actb'],
          maxCount: 8,
        })),
      },
    })

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(visiumDataset)}
        />,
      )
      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)
      await waitFor(() => {
        expect(barcodeMappingAssignments).toHaveBeenCalled()
      })
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-cell-boundary-hit-areas')).toHaveAttribute(
          'data-count',
          '1',
        )
      })
      fireEvent.click(screen.getByTestId('deck-layer-cell-boundary-hit-areas'))
      openControls('cell-card')

      const card = screen.getByRole('region', { name: 'Cell' })
      await waitFor(() => {
        expect(within(card).getByText('Score').nextElementSibling).toHaveTextContent(
          /^4$/,
        )
      })
      expect(within(card).queryByText(/no expression value matched/)).toBeNull()
    } finally {
      viewport.restore()
    }
  })

  it('offers no Nucleus boundaries for a Visium HD run without a nucleus segmentation (C4)', async () => {
    const visiumUrl = 'https://example.test/visium-hd-bins-only'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({ baseUrl: visiumUrl }),
    )
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      meta: visiumHdMetaFixture(overview),
    })
    const getSpatialDataset = createSpatialDatasetLoaderMock(visiumDataset)

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)
      openControls('cell-appearance')
      expect(screen.getByLabelText('Cell boundaries')).toBeInTheDocument()
      await waitFor(() => {
        expect(screen.queryByLabelText('Nucleus boundaries')).toBeNull()
      })
    } finally {
      viewport.restore()
    }
  })

  it('loads Visium HD segmented boundaries through the active spatial dataset', async () => {
    const visiumUrl = 'https://example.test/visium-hd'
    window.history.replaceState(null, '', `/#dataset=${encodeURIComponent(visiumUrl)}`)
    const viewport = installAppViewportFixture()
    const overview = visiumOverviewFixture()
    const detectSpatialDataset = createVisiumHdDetectorMock(
      visiumHdDetectionFixture({
        baseUrl: visiumUrl,
        segmentedOutputs: {
          cellSegmentationsGeojsonPath: 'segmented_outputs/cell_segmentations.geojson',
          nucleusInstanceMaskTiffPath: 'segmented_outputs/nucleus_instance_mask.tiff',
        },
      }),
    )
    const cellBoundaryBatch: { readonly elements: readonly SpatialElement[] } = {
      elements: [
        {
          id: 'cellid_000000001-1',
          geometry: {
            kind: 'polygon' as const,
            rings: [
              [
                { x: micrometers(0), y: micrometers(0) },
                { x: micrometers(10), y: micrometers(0) },
                { x: micrometers(10), y: micrometers(10) },
              ],
            ],
          },
        },
      ],
    }
    const cellBoundaryDeferred = deferredPromise<{
      readonly elements: readonly SpatialElement[]
    }>()
    const visiumDataset = createVisiumHdDatasetMock({
      overview,
      meta: visiumHdMetaFixture(overview, {
        capabilities: {
          cellBoundaries: true,
        },
        segmentations: [
          {
            id: 'visium-hd-cell-segmentations',
            kind: 'cell' as const,
            label: 'Cell segmentations',
            sourceKind: 'geojson' as const,
            path: 'segmented_outputs/cell_segmentations.geojson',
          },
          {
            id: 'visium-hd-nucleus-instance-mask',
            kind: 'nucleus' as const,
            label: 'Nucleus instance mask',
            sourceKind: 'tiff' as const,
            path: 'segmented_outputs/nucleus_instance_mask.tiff',
          },
        ],
      }),
      overrides: {
        elements: vi.fn(() => cellBoundaryDeferred.promise),
        barcodeMappingsForCell: vi.fn(async () => [
          {
            square002um: 's_002um_000001_000002-1',
            square008um: 's_008um_000000_000000-1',
            square016um: 'BC-1',
            cellId: 'cellid_000000001-1',
            inNucleus: false,
            inCell: true,
          },
        ]),
        matrix: vi.fn(async () => ({
          geneNames: ['Actb', 'Gad1'],
          cells: new Map([
            [
              'BC-1',
              {
                geneNames: ['Actb', 'Gad1'],
                counts: [8, 4],
              },
            ],
          ]),
        })),
        segmentationElements: vi.fn(async () => [
          {
            id: 'nucleus_000000001',
            geometry: {
              kind: 'polygon' as const,
              rings: [
                [
                  { x: micrometers(1), y: micrometers(1) },
                  { x: micrometers(4), y: micrometers(1) },
                  { x: micrometers(4), y: micrometers(4) },
                ],
              ],
            },
          },
        ]),
      },
    })
    const getSpatialDataset = createSpatialDatasetLoaderMock(visiumDataset)
    const loadBoundaryElements: ReturnType<typeof vi.fn<BoundaryElementsLoader>> = vi.fn(
      async () => ({ elements: [] }),
    )

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
          loadBoundaryElements={loadBoundaryElements}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('diagnostics')
      await screen.findAllByText(/Visium HD ready/)
      // The dataset is made from the load's detection, not probed again.
      expect(getSpatialDataset).toHaveBeenCalledWith(visiumUrl, {
        onH5adLoadProgress: expect.any(Function),
        detection: await detectSpatialDataset.mock.results[0]?.value,
        signal: expect.any(AbortSignal),
      })
      expect(visiumDataset.elements).not.toHaveBeenCalled()
      expect(visiumDataset.segmentationElements).not.toHaveBeenCalled()
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
          'data-count',
          '2',
        )
        expect(screen.queryByTestId('deck-layer-cell-boundary-hit-areas')).toBeNull()
        expect(
          screen.queryByTestId('deck-layer-nucleus-segmentation-polygons'),
        ).toBeNull()
      })
      openControls('cell-appearance')
      expect(screen.getByLabelText('Cell boundaries')).not.toBeChecked()
      expect(screen.getByLabelText('Nucleus boundaries')).not.toBeChecked()

      fireEvent.click(screen.getByLabelText('Cell boundaries'))
      await waitFor(() => {
        expect(visiumDataset.elements).toHaveBeenCalledWith(
          expect.objectContaining({
            minX: expect.any(Number) as number,
            maxX: expect.any(Number) as number,
            minY: expect.any(Number) as number,
            maxY: expect.any(Number) as number,
          }),
        )
      })
      await act(async () => {
        cellBoundaryDeferred.resolve(cellBoundaryBatch)
        await cellBoundaryDeferred.promise
      })
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
          'data-count',
          '2',
        )
        expect(screen.getByTestId('deck-layer-cell-boundary-hit-areas')).toHaveAttribute(
          'data-count',
          '1',
        )
        expect(
          screen.queryByTestId('deck-layer-nucleus-segmentation-polygons'),
        ).toBeNull()
      })

      fireEvent.click(screen.getByLabelText('Nucleus boundaries'))
      await waitFor(() => {
        expect(visiumDataset.segmentationElements).toHaveBeenCalledWith(
          'nucleus',
          expect.objectContaining({
            minX: expect.any(Number) as number,
            maxX: expect.any(Number) as number,
            minY: expect.any(Number) as number,
            maxY: expect.any(Number) as number,
          }),
        )
        expect(
          screen.getByTestId('deck-layer-nucleus-segmentation-polygons'),
        ).toHaveAttribute('data-count', '1')
      })

      fireEvent.click(screen.getByLabelText('Cell boundaries'))
      await waitFor(() => {
        expect(screen.queryByTestId('deck-layer-cell-boundary-hit-areas')).toBeNull()
        expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
          'data-count',
          '2',
        )
        expect(
          screen.getByTestId('deck-layer-nucleus-segmentation-polygons'),
        ).toHaveAttribute('data-count', '1')
      })

      fireEvent.click(screen.getByLabelText('Cell boundaries'))
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-spatial-grid-cells')).toHaveAttribute(
          'data-count',
          '2',
        )
        expect(screen.getByTestId('deck-layer-cell-boundary-hit-areas')).toHaveAttribute(
          'data-count',
          '1',
        )
      })
      fireEvent.click(screen.getByTestId('deck-layer-cell-boundary-hit-areas'))
      openControls('cell-card')

      expect(screen.getByRole('heading', { name: 'Cell' })).toBeInTheDocument()
      expect(screen.getByText('Selected cell')).toBeInTheDocument()
      expect(screen.getByText('cellid_000000001-1')).toBeInTheDocument()
      const selectedCellInfo = screen.getByRole('region', { name: 'Cell' })

      fireEvent.click(
        within(selectedCellInfo).getByRole('button', { name: 'Load Cell GEX' }),
      )

      await waitFor(() => {
        expect(visiumDataset.barcodeMappingsForCell).toHaveBeenCalledWith(
          'cellid_000000001-1',
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      await waitFor(() => {
        expect(visiumDataset.matrix).toHaveBeenCalledWith(
          ['BC-1'],
          16,
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      await waitFor(() => {
        expect(within(selectedCellInfo).getByText('12 counts')).toBeInTheDocument()
      })
      expect(within(selectedCellInfo).getByText('Actb')).toBeInTheDocument()
      expect(within(selectedCellInfo).getByText('Gad1')).toBeInTheDocument()
      expect(loadBoundaryElements).not.toHaveBeenCalled()
    } finally {
      viewport.restore()
    }
  })

  it('lets the user configure image and cell layer opacity', () => {
    render(<TestApp />)
    openControls('image')

    const imageOpacityInput = screen.getByRole('slider', {
      name: 'Dataset image opacity',
    })
    openControls('cell-appearance')
    const cellFillOpacityInput = screen.getByRole('slider', {
      name: 'Cell fill opacity',
    })
    const cellBoundaryOpacityInput = screen.getByRole('slider', {
      name: 'Cell boundary opacity',
    })

    expect(cellFillOpacityInput).toHaveValue('50')

    fireEvent.change(imageOpacityInput, { target: { value: '45' } })
    fireEvent.change(cellFillOpacityInput, { target: { value: '70' } })
    fireEvent.change(cellBoundaryOpacityInput, { target: { value: '35' } })

    expect(imageOpacityInput).toHaveValue('45')
    expect(cellFillOpacityInput).toHaveValue('70')
    expect(cellBoundaryOpacityInput).toHaveValue('35')
  })

  it('loads a custom morphology layer from a URL', async () => {
    const loadDatasetOverview: ReturnType<typeof vi.fn<DatasetOverviewLoader>> = vi.fn(
      async () => [
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ],
    )
    const baseLoader = {} as TiffPyramidLoader
    const customLoader = {} as TiffPyramidLoader
    const customChannel = {
      id: 'Channel:0',
      index: 0,
      name: 'Custom DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
    }
    const loadCustomMorphologyLayer: ReturnType<
      typeof vi.fn<CustomMorphologyLayerLoader>
    > = vi.fn(async (url) => ({
      url,
      loader: customLoader,
      channels: [customChannel],
      channelLoaders: [{ info: customChannel, loader: customLoader }],
    }))
    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={vi.fn(async () => [])}
        loadMorphologyImage={vi.fn(async () => ({
          url: 'https://example.test/xenium/morphology_focus_0000.ome.tif',
          loader: baseLoader,
          channels: [],
          channelLoaders: [],
        }))}
        loadCustomMorphologyLayer={loadCustomMorphologyLayer}
      />,
    )

    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    openControls('image')

    await waitFor(() => {
      expect(screen.getByLabelText('Custom image URL')).toBeEnabled()
    })

    fireEvent.change(screen.getByLabelText('Custom image URL'), {
      target: { value: 'https://example.test/layers/remote.ome.tif' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Layer' }))

    expect(
      await screen.findByRole('checkbox', { name: 'remote.ome.tif / Custom DAPI' }),
    ).toBeChecked()
    fireEvent.change(screen.getByRole('slider', { name: 'remote.ome.tif opacity' }), {
      target: { value: '35' },
    })
    expect(loadCustomMorphologyLayer).toHaveBeenCalledWith(
      'https://example.test/layers/remote.ome.tif',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    await waitFor(() => {
      expect(window.location.hash).toContain(
        'customImageUrl=https%3A%2F%2Fexample.test%2Flayers%2Fremote.ome.tif',
      )
    })
    await waitFor(() => {
      expect(window.location.hash).toContain('customImageOpacity=0.35')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Remove remote.ome.tif' }))

    expect(
      screen.queryByRole('checkbox', { name: 'remote.ome.tif / Custom DAPI' }),
    ).not.toBeInTheDocument()
    await waitFor(() => {
      expect(window.location.hash).not.toContain('customImageUrl=')
    })
    expect(window.location.hash).not.toContain('customImageOpacity=')
  })

  it('records compact debug activity entries', () => {
    render(<TestApp />)

    openControls('diagnostics')
    const activityLog = screen.getByLabelText('Activity log')

    expect(within(activityLog).getByText('Idle')).toBeInTheDocument()

    openControls('image')
    fireEvent.change(screen.getByRole('slider', { name: 'Dataset image opacity' }), {
      target: { value: '45' },
    })
    openControls('settings')
    const coordinateUnitGroup = screen.getByRole('group', {
      name: 'Mouse coordinates',
    })
    fireEvent.click(within(coordinateUnitGroup).getByRole('button', { name: 'px' }))

    openControls('diagnostics')
    expect(
      within(activityLog).getByText('Dataset image opacity: 45%'),
    ).toBeInTheDocument()
    expect(within(activityLog).getByText('Mouse coordinates: px')).toBeInTheDocument()

    fireEvent.click(within(activityLog).getByRole('button', { name: 'Clear' }))

    expect(within(activityLog).getByText('Idle')).toBeInTheDocument()
  })

  it('collapses and expands the layer panel', () => {
    render(<TestApp />)

    const panel = screen.getByRole('complementary', { name: 'Layers' })
    const hideButton = within(panel).getByRole('button', { name: 'Layers panel' })
    expect(hideButton).toHaveAttribute('aria-expanded', 'true')
    expect(within(panel).getByRole('button', { name: /^Cells/ })).toBeVisible()

    fireEvent.click(hideButton)

    expect(within(panel).getByRole('button', { name: 'Layers panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(within(panel).queryByRole('button', { name: /^Cells/ })).toBeNull()

    fireEvent.keyDown(document.body, { key: '\\' })

    expect(within(panel).getByRole('button', { name: /^Cells/ })).toBeVisible()
  })

  it('shares the loaded dataset and annotation set, leaving defaults out', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1',
    )
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:0', label: 'graphclust', groupingName: 'g', groupCount: 1 },
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 1 },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1:0', label: 'kmeans 3: Cluster 1', cellIds: [cellId] },
      ],
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    // The link's annotation set loads with the dataset.
    await waitFor(() => {
      expect(loadAnnotations).toHaveBeenCalledWith(
        'https://example.test/xenium',
        expect.objectContaining({ groupId: 'analysis:1' }),
      )
    })
    openControls('clusters')
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Annotation set' })).toHaveValue(
        'analysis:1',
      )
    })

    // Typing another address does not change the link until it loads.
    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: 'https://example.test/other' },
    })
    // Xenium turns nucleus outlines off once the dataset is ready.
    await waitFor(() => {
      expect(window.location.hash).toContain('nucleusBounds=0')
    })
    // The link left out cellColor, so cells keep the default colour mode
    // when its set loads.
    expect(window.location.hash).not.toContain('cellColor=')
    expect(window.location.hash).toMatch(/^#xv=2&/)
    expect(window.location.hash).toContain('dataset=https%3A%2F%2Fexample.test%2Fxenium')
    expect(window.location.hash).toContain('groups=analysis%3A1')
    // Boundary toggles are always written: their default depends on the
    // platform.
    expect(window.location.hash).toContain('cellBounds=1&nucleusBounds=0')
    expect(window.location.hash).not.toContain('tab=')
    expect(window.location.hash.length).toBeLessThan(200)
  })

  it('keeps a link’s sets to its own dataset, and colours by them only when the link is hand-written', async () => {
    window.history.replaceState(
      null,
      '',
      '/?dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1',
    )
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 1 },
      ],
    )
    // The second dataset's set never finishes loading.
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async (url: string) =>
        url === 'https://example.test/xenium'
          ? [{ id: 'analysis:1:0', label: 'kmeans 3: Cluster 1', cellIds: [cellId] }]
          : new Promise<never>(() => {}),
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    // No version and no cellColor=: the set colours cells, as choosing it
    // would.
    await waitFor(() => {
      expect(window.location.hash).toContain('cellColor=annotations')
    })
    expect(window.location.hash).toContain('groups=analysis%3A1')

    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: 'https://example.test/other' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await waitFor(() => {
      expect(window.location.hash).toContain('dataset=https%3A%2F%2Fexample.test%2Fother')
    })
    // The first link's set is not the other dataset's.
    expect(window.location.hash).not.toContain('groups=')
  })

  it('keeps the classes a link hides once its set loads', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1&hiddenClasses=analysis%3A1%3A0%2Canalysis%3A9%3A9',
    )
    const cellA = intToCellId(1, 1)
    const cellB = intToCellId(2, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: cellA,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
      {
        cellId: cellB,
        position: { x: micrometers(30), y: micrometers(40) },
        transcriptCount: 12,
      },
    ])
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 2 },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1:0', label: 'kmeans 3: Cluster 1', cellIds: [cellA] },
        { id: 'analysis:1:1', label: 'kmeans 3: Cluster 2', cellIds: [cellB] },
      ],
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    await waitFor(() => {
      expect(loadAnnotations).toHaveBeenCalledWith(
        'https://example.test/xenium',
        expect.objectContaining({ groupId: 'analysis:1' }),
      )
    })
    openControls('clusters')
    // Loading the set does not show the class again.
    await waitFor(() => {
      expect(screen.getByLabelText('kmeans 3: Cluster 1 visible')).not.toBeChecked()
    })
    expect(screen.getByLabelText('kmeans 3: Cluster 2 visible')).toBeChecked()
    // The link keeps the class and drops the one the set does not have.
    await waitFor(() => {
      expect(window.location.hash).toContain('hiddenClasses=analysis%3A1%3A0')
      expect(window.location.hash).not.toContain('analysis%3A9')
    })

    fireEvent.click(screen.getByLabelText('kmeans 3: Cluster 1 visible'))
    await waitFor(() => {
      expect(window.location.hash).not.toContain('hiddenClasses=')
    })
  })

  it('carries class colours changed from the set’s own in the link', async () => {
    // Class 0 takes class 1's own colour, which must not move class 1.
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1&classColors=analysis%3A1%3A0%3Aff7f0e%2Canalysis%3A9%3A9%3A123456',
    )
    const cellA = intToCellId(1, 1)
    const cellB = intToCellId(2, 1)
    const annotations = deferredPromise<Awaited<ReturnType<AnnotationLoader>>>()
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 2 },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      () => annotations.promise,
    )
    const classColors = () =>
      new URLSearchParams(window.location.hash.slice(1)).get('classColors')

    render(
      <TestApp
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: cellA,
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
          {
            cellId: cellB,
            position: { x: micrometers(30), y: micrometers(40) },
            transcriptCount: 12,
          },
        ])}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    // While the set loads, the link keeps the colours it was opened with.
    await waitFor(() => {
      expect(loadAnnotations).toHaveBeenCalled()
    })
    await waitFor(() => {
      expect(window.location.hash).toContain('groups=analysis%3A1')
    })
    expect(classColors()).toBe('analysis:1:0:ff7f0e,analysis:9:9:123456')

    annotations.resolve([
      { id: 'analysis:1:0', label: 'kmeans 3: Cluster 1', cellIds: [cellA] },
      { id: 'analysis:1:1', label: 'kmeans 3: Cluster 2', cellIds: [cellB] },
    ])
    openControls('clusters')
    // The link's colour for its class; the other keeps the colour it opens
    // with, and the link's colour for a class the set lacks is dropped.
    await waitFor(() => {
      expect(screen.getByLabelText('kmeans 3: Cluster 1 color')).toHaveValue('#ff7f0e')
    })
    expect(screen.getByLabelText('kmeans 3: Cluster 2 color')).toHaveValue('#e69f00')
    await waitFor(() => {
      expect(classColors()).toBe('analysis:1:0:ff7f0e')
    })

    // A colour changed is written; one set back to the one it opens with is
    // left out.
    fireEvent.change(screen.getByLabelText('kmeans 3: Cluster 2 color'), {
      target: { value: '#ABCDEF' },
    })
    await waitFor(() => {
      expect(classColors()).toBe('analysis:1:0:ff7f0e,analysis:1:1:abcdef')
    })
    fireEvent.change(screen.getByLabelText('kmeans 3: Cluster 1 color'), {
      target: { value: '#0072b2' },
    })
    await waitFor(() => {
      expect(classColors()).toBe('analysis:1:1:abcdef')
    })
    fireEvent.change(screen.getByLabelText('kmeans 3: Cluster 2 color'), {
      target: { value: '#e69f00' },
    })
    await waitFor(() => {
      expect(classColors()).toBeNull()
    })
  })

  it('writes a set with most classes hidden by the classes shown, and reads it back', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1&shownClasses=analysis%3A1%3A1',
    )
    const cells = [1, 2, 3].map((index) => intToCellId(index, 1))
    const loadDatasetOverview = vi.fn(async () =>
      cells.map((cellId, index) => ({
        cellId,
        position: { x: micrometers(10 * index), y: micrometers(20) },
        transcriptCount: 8,
      })),
    )
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 3 },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(async () =>
      cells.map((cellId, index) => ({
        id: `analysis:1:${index}`,
        label: `kmeans 3: Cluster ${index + 1}`,
        cellIds: [cellId],
      })),
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    // A label query walks the whole page for each labelled control, so one
    // rerun on every change during the load slows the load past the wait.
    // Wait for the set's read and its rows by cheaper queries first.
    await waitFor(() => {
      expect(loadAnnotations).toHaveBeenCalled()
    })
    openControls('clusters')
    await screen.findByTitle(/^kmeans 3: Cluster 3 visible/)
    await waitFor(() => {
      expect(screen.getByLabelText('kmeans 3: Cluster 1 visible')).not.toBeChecked()
    })
    expect(screen.getByLabelText('kmeans 3: Cluster 2 visible')).toBeChecked()
    expect(screen.getByLabelText('kmeans 3: Cluster 3 visible')).not.toBeChecked()
    await waitFor(() => {
      expect(window.location.hash).toContain('shownClasses=analysis%3A1%3A1')
    })
    expect(window.location.hash).not.toContain('hiddenClasses=')

    // Showing a second class leaves one hidden, which is listed as hidden.
    fireEvent.click(screen.getByLabelText('kmeans 3: Cluster 1 visible'))
    await waitFor(() => {
      expect(window.location.hash).toContain('hiddenClasses=analysis%3A1%3A2')
    })
    expect(window.location.hash).not.toContain('shownClasses=')
  })

  it('keeps a set a link hides hidden once it loads', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1&hiddenSets=analysis%3Akmeans-3%2Canalysis%3Aother',
    )
    const cellA = intToCellId(1, 1)
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 1 },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1:0', label: 'kmeans 3: Cluster 1', cellIds: [cellA] },
      ],
    )

    render(
      <TestApp
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: cellA,
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
        ])}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    openControls('clusters')
    const eye = await screen.findByRole('button', { name: 'kmeans 3 visible' })
    expect(eye).toHaveAttribute('aria-pressed', 'false')
    // The link keeps the set and drops the one that did not load.
    await waitFor(() => {
      expect(window.location.hash).toContain('hiddenSets=analysis%3Akmeans-3')
      expect(window.location.hash).not.toContain('analysis%3Aother')
    })

    fireEvent.click(eye)
    await waitFor(() => {
      expect(window.location.hash).not.toContain('hiddenSets=')
    })
    fireEvent.click(eye)
    await waitFor(() => {
      expect(window.location.hash).toContain('hiddenSets=analysis%3Akmeans-3')
    })
  })

  it('keeps a link’s imported labels when its set loads after them', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&groups=analysis%3A1&annotationUrl=https%3A%2F%2Fexample.test%2Fannotations%2Fmanual.csv',
    )
    const cellA = intToCellId(1, 1)
    const cellB = intToCellId(2, 1)
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        { id: 'analysis:1', label: 'kmeans 3', groupingName: 'k', groupCount: 1 },
      ],
    )
    // The set loads only when the test says, after the import could finish.
    let finishSetLoad = () => {}
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      () =>
        new Promise((resolve) => {
          finishSetLoad = () => {
            resolve([
              { id: 'analysis:1:0', label: 'kmeans 3: Cluster 1', cellIds: [cellA] },
            ])
          }
        }),
    )
    const annotationUrl = 'https://example.test/annotations/manual.csv'
    const fetchAnnotations = vi.fn(async (input: RequestInfo | URL) =>
      String(input) === annotationUrl
        ? new Response(`cell_id,label\n${cellB},Manual annotation`)
        : offlineFetch(input),
    )
    vi.stubGlobal('fetch', fetchAnnotations)

    render(
      <TestApp
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: cellA,
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
          {
            cellId: cellB,
            position: { x: micrometers(30), y: micrometers(40) },
            transcriptCount: 12,
          },
        ])}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )

    await waitFor(() => {
      expect(loadAnnotations).toHaveBeenCalled()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    act(() => {
      finishSetLoad()
    })

    openControls('clusters')
    expect(await screen.findByLabelText('kmeans 3: Cluster 1 visible')).toBeChecked()
    expect(await screen.findAllByText('Manual annotation')).not.toHaveLength(0)
    expect(
      fetchAnnotations.mock.calls.filter(([input]) => String(input) === annotationUrl),
    ).toHaveLength(1)
  })

  it('imports a link’s labels only into the link’s dataset', async () => {
    const datasetA = 'https://example.test/xenium-a'
    const datasetB = 'https://example.test/xenium-b'
    const annotationUrl = 'https://example.test/annotations/manual.csv'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(datasetA)}&annotationUrl=${encodeURIComponent(annotationUrl)}`,
    )
    const fetchAnnotations = vi.fn(async (input: RequestInfo | URL) =>
      String(input) === annotationUrl
        ? new Response(`cell_id,label\n${intToCellId(1, 1)},Manual annotation`)
        : offlineFetch(input),
    )
    vi.stubGlobal('fetch', fetchAnnotations)

    // The link's dataset cannot be read; another one is opened instead.
    render(
      <TestApp
        detectSpatialDataset={vi.fn(async (baseUrl: string) => {
          if (baseUrl === datasetA) throw new Error(`Cannot read ${baseUrl}`)
          return { platform: 'xenium' as const, baseUrl, checked: [] }
        })}
        loadAnnotationGroups={vi.fn(async () => [])}
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: intToCellId(1, 1),
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
        ])}
      />,
    )
    await screen.findByRole('heading', { name: 'Open a dataset' })
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: datasetB },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await screen.findByTestId('deckgl')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })

    expect(
      fetchAnnotations.mock.calls.filter(([input]) => String(input) === annotationUrl),
    ).toHaveLength(0)
    expect(
      new URLSearchParams(window.location.hash.slice(1)).get('annotationUrl'),
    ).toBeNull()
  })

  it('loads a link’s custom image layers only onto the link’s dataset', async () => {
    const datasetA = 'https://example.test/xenium-a'
    const datasetB = 'https://example.test/xenium-b'
    const layer1 = 'https://example.test/layers/he-1.ome.tif'
    const layer2 = 'https://example.test/layers/he-2.ome.tif'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(datasetA)}&customImageUrl=${encodeURIComponent(layer1)}&customImageUrl=${encodeURIComponent(layer2)}`,
    )
    const loader = {} as TiffPyramidLoader
    const channel = {
      id: 'Channel:0',
      index: 0,
      name: 'H&E',
      color: [255, 255, 255] as const,
      contrast: { min: 0, max: 255 },
    }
    const firstLayer = deferredPromise<void>()
    const loadCustomMorphologyLayer: ReturnType<
      typeof vi.fn<CustomMorphologyLayerLoader>
    > = vi.fn(async (url) => {
      if (url === layer1) await firstLayer.promise
      return {
        url,
        loader,
        channels: [channel],
        channelLoaders: [{ info: channel, loader }],
      }
    })

    render(
      <TestApp
        detectSpatialDataset={vi.fn(async (baseUrl: string) => ({
          platform: 'xenium' as const,
          baseUrl,
          checked: [],
        }))}
        loadAnnotationGroups={vi.fn(async () => [])}
        loadCustomMorphologyLayer={loadCustomMorphologyLayer}
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: intToCellId(1, 1),
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
        ])}
      />,
    )
    await waitFor(() => {
      expect(loadCustomMorphologyLayer).toHaveBeenCalledWith(layer1, expect.anything())
    })

    // Another dataset opens while the first layer reads.
    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: datasetB },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await waitFor(() => {
      expect(new URLSearchParams(window.location.hash.slice(1)).get('dataset')).toBe(
        datasetB,
      )
    })
    await act(async () => {
      firstLayer.resolve()
      await new Promise((resolve) => setTimeout(resolve, 300))
    })

    expect(loadCustomMorphologyLayer.mock.calls.map(([url]) => url)).toEqual([layer1])
  })

  it('drops a selected outline when another dataset opens', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const datasetA = 'https://example.test/xenium-a'
    const datasetB = 'https://example.test/xenium-b'
    useViewerStore.setState({ ...initialViewerState, datasetUrl: datasetA })
    // An outline whose cell is not an overview point (a segmentation).
    const loadBoundaryElements: ReturnType<typeof vi.fn<BoundaryElementsLoader>> = vi.fn(
      async (baseUrl: string) => ({
        elements:
          baseUrl === datasetA
            ? [
                {
                  id: 'outline-only-a',
                  geometry: {
                    kind: 'polygon' as const,
                    rings: [
                      [
                        { x: micrometers(-2), y: micrometers(-2) },
                        { x: micrometers(2), y: micrometers(-2) },
                        { x: micrometers(2), y: micrometers(2) },
                        { x: micrometers(-2), y: micrometers(2) },
                      ],
                    ],
                  },
                },
              ]
            : [],
      }),
    )

    try {
      render(
        <TestApp
          detectSpatialDataset={vi.fn(async (baseUrl: string) => ({
            platform: 'xenium' as const,
            baseUrl,
            checked: [],
          }))}
          loadAnnotationGroups={vi.fn(async () => [])}
          loadBoundaryElements={loadBoundaryElements}
          loadDatasetOverview={vi.fn(async () => [
            {
              cellId: intToCellId(1, 1),
              position: { x: micrometers(0), y: micrometers(0) },
              transcriptCount: 8,
            },
          ])}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      const hitAreas = await screen.findByTestId('deck-layer-cell-boundary-hit-areas')
      await waitFor(() => {
        expect(hitAreas).toHaveAttribute('data-count', '1')
      })
      fireEvent.click(hitAreas)
      await waitFor(() => {
        expect(new URLSearchParams(window.location.hash.slice(1)).get('card')).toBe(
          'boundary:outline-only-a',
        )
      })

      openControls('open-dataset')
      fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
        target: { value: datasetB },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
      await waitFor(() => {
        expect(new URLSearchParams(window.location.hash.slice(1)).get('dataset')).toBe(
          datasetB,
        )
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300))
      })

      expect(new URLSearchParams(window.location.hash.slice(1)).get('card')).toBeNull()
      expect(document.querySelector('.viewer-selection-overlay')).toBeNull()
    } finally {
      viewport.restore()
    }
  })

  it('shares the chosen transcript filter, not All features shown without genes', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({ rawParquet: true, nativeZarr: false }))
    const props = { loadDatasetOverview, loadGenePanel, loadTranscriptCapabilities }

    const { unmount } = render(<TestApp {...props} />)
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    openControls('transcripts')
    expect(screen.getByRole('combobox', { name: 'Feature filter' })).toHaveValue('all')

    await waitFor(() => {
      expect(window.location.hash).toMatch(/panel=[^&]*transcripts/)
    })
    expect(window.location.hash).toContain('dataset=')
    expect(window.location.hash).not.toContain('txFilter')
    unmount()

    // Reopening that link and selecting a gene filters to it, as in a fresh
    // session.
    render(<TestApp {...props} />)
    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    openControls('genes')
    fireEvent.change(await screen.findByLabelText('Gene selection'), {
      target: { value: 'gad' },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Gad1' }))
    openControls('transcripts')
    expect(screen.getByRole('combobox', { name: 'Feature filter' })).toHaveValue(
      'selected',
    )
  })

  it('restores dataset controls from a shareable hash', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=1&dataset=https%3A%2F%2Fexample.test%2Fxenium&annotationUrl=https%3A%2F%2Fexample.test%2Fannotations%2Fmanual.csv&customImageUrl=https%3A%2F%2Fexample.test%2Flayers%2Fhe.ome.tif&customImageOpacity=0.35&tab=genes&genes=Actb%2CGad1&scale=viridis&coord=px&imgOpacity=0.45&cellFill=0.7&cellBoundary=0.35&channels=Channel%3A1&lensScope=cursor&lens=1&lensRadius=120&lensQv=18',
    )
    const dapiChannel = {
      id: 'Channel:0',
      index: 0,
      name: 'DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'morphology_focus_0000.ome.tif',
    }
    const boundaryChannel = {
      id: 'Channel:1',
      index: 1,
      name: 'Boundary',
      color: [32, 166, 122] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'morphology_focus_0001.ome.tif',
    }
    const dapiLoader = {} as TiffPyramidLoader
    const boundaryLoader = {} as TiffPyramidLoader
    const customLoader = {} as TiffPyramidLoader
    const customChannel = {
      id: 'Channel:0',
      index: 0,
      name: 'H&E',
      color: [255, 255, 255] as const,
      contrast: { min: 0, max: 255 },
    }
    const loadDatasetOverview: ReturnType<typeof vi.fn<DatasetOverviewLoader>> = vi.fn(
      async () => [
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ],
    )
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])
    const loadMorphologyImage = vi.fn(async () => ({
      url: 'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
      loader: dapiLoader,
      channels: [dapiChannel, boundaryChannel],
      channelLoaders: [
        { info: dapiChannel, loader: dapiLoader },
        { info: boundaryChannel, loader: boundaryLoader },
      ],
    }))
    const loadCustomMorphologyLayer: ReturnType<
      typeof vi.fn<CustomMorphologyLayerLoader>
    > = vi.fn(async (url) => ({
      url,
      loader: customLoader,
      channels: [customChannel],
      channelLoaders: [{ info: customChannel, loader: customLoader }],
    }))
    const computeAutoChannelContrast = vi.fn(async () => ({
      min: 0,
      max: 1,
      histogram: {
        bins: Array.from({ length: 32 }, () => 1),
        maxCount: 1,
        min: 0,
        max: 1,
        sampleCount: 32,
      },
    }))
    const fetchAnnotations = vi.fn(
      async () => new Response(`cell_id,label\n${intToCellId(1, 1)},Manual annotation`),
    )
    vi.stubGlobal('fetch', fetchAnnotations)

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        loadMorphologyImage={loadMorphologyImage}
        loadCustomMorphologyLayer={loadCustomMorphologyLayer}
        computeAutoChannelContrast={computeAutoChannelContrast}
      />,
    )

    // tab=genes opens Cells, which holds the genes.
    expect(screen.getByRole('button', { name: /^Cells/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('combobox', { name: 'Gene scale' })).toHaveValue('viridis')
    expect(screen.getByRole('button', { name: 'Remove Actb' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove Gad1' })).toBeInTheDocument()

    await waitFor(() => {
      openControls('open-dataset')
      expect(screen.getByLabelText('Dataset or image URL')).toHaveValue(
        'https://example.test/xenium',
      )
    })
    expect(loadDatasetOverview).toHaveBeenCalledWith(
      'https://example.test/xenium',
      expect.objectContaining({
        includeCellIds: true,
        limit: null,
        signal: expect.any(AbortSignal) as AbortSignal,
      }),
    )

    openControls('image')
    expect(screen.getByRole('slider', { name: 'Dataset image opacity' })).toHaveValue(
      '45',
    )
    openControls('cell-appearance')
    expect(screen.getByRole('slider', { name: 'Cell fill opacity' })).toHaveValue('70')
    expect(screen.getByRole('slider', { name: 'Cell boundary opacity' })).toHaveValue(
      '35',
    )
    openControls('image')
    expect(await screen.findByRole('checkbox', { name: 'DAPI' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Boundary' })).toBeChecked()
    expect(
      await screen.findByRole('checkbox', { name: 'he.ome.tif / H&E' }),
    ).toBeChecked()
    expect(screen.getByRole('slider', { name: 'he.ome.tif opacity' })).toHaveValue('35')
    expect(loadCustomMorphologyLayer).toHaveBeenCalledWith(
      'https://example.test/layers/he.ome.tif',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    // lens=1 turns the Magic Lens tool on; Min QV is hidden (F21).
    expect(screen.getByRole('button', { name: 'Magic Lens' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    openControls('magic-lens')
    expect(screen.getByRole('slider', { name: 'Radius' })).toHaveValue('120')

    openControls('clusters')
    expect(screen.getByLabelText('Annotation URL')).toHaveValue(
      'https://example.test/annotations/manual.csv',
    )
    await waitFor(() => {
      expect(fetchAnnotations).toHaveBeenCalledWith(
        'https://example.test/annotations/manual.csv',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    })
    expect(await screen.findAllByText('Manual annotation')).not.toHaveLength(0)
  })

  it('auto-loads a dataset URL from the query string without waiting for a click', async () => {
    const queryDatasetUrl = 'https://example.test/query-xenium'
    window.history.replaceState(
      null,
      '',
      `/?dataset=${encodeURIComponent(queryDatasetUrl)}`,
    )
    const loadDatasetOverview: ReturnType<typeof vi.fn<DatasetOverviewLoader>> = vi.fn(
      async () => [
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ],
    )
    const loadGenePanel = vi.fn(async () => [])
    const loadMorphologyImage = vi.fn(async () => ({
      url: `${queryDatasetUrl}/morphology_focus/morphology_focus_0000.ome.tif`,
      loader: {} as TiffPyramidLoader,
      channels: [],
      channelLoaders: [],
    }))

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        loadMorphologyImage={loadMorphologyImage}
      />,
    )

    await waitFor(() => {
      expect(loadDatasetOverview).toHaveBeenCalledWith(
        queryDatasetUrl,
        expect.objectContaining({
          includeCellIds: true,
          limit: null,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    openControls('open-dataset')
    expect(screen.getByLabelText('Dataset or image URL')).toHaveValue(queryDatasetUrl)

    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: 'https://example.test/typed' },
    })

    expect(loadDatasetOverview).toHaveBeenCalledTimes(1)
  })

  it('opens a collection that a dataset link names as a collection, in place', async () => {
    const collectionUrl = 'https://example.test/study/collection.json'
    const firstUrl = 'https://example.test/study/run-a'
    window.history.replaceState(
      null,
      '',
      `/?dataset=${encodeURIComponent(collectionUrl)}`,
    )
    const historyLength = window.history.length
    const detectSpatialDataset = vi.fn<SpatialDatasetDetector>(async (baseUrl) => {
      if (baseUrl === collectionUrl) throw new DatasetIsCollectionError(collectionUrl)
      return { platform: 'xenium', baseUrl, checked: [] }
    })
    const loadCollection = vi.fn(async (url: string) =>
      parseDatasetCollection(
        {
          version: 1,
          name: 'Study',
          datasets: [
            { dataset: 'run-a', name: 'Run A' },
            { dataset: 'run-b', name: 'Run B' },
          ],
        },
        url,
      ),
    )
    const loadDatasetOverview = vi.fn<DatasetOverviewLoader>(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])

    render(
      <TestApp
        detectSpatialDataset={detectSpatialDataset}
        loadCollection={loadCollection}
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={vi.fn(async () => [])}
      />,
    )

    // The page stays: the collection is read and its first dataset opens.
    const bar = await screen.findByRole('navigation', { name: 'Collection' })
    await waitFor(() => {
      expect(within(bar).getByRole('button', { name: 'Run A' })).toHaveAttribute(
        'aria-current',
        'true',
      )
    })
    expect(loadCollection).toHaveBeenCalledExactlyOnceWith(
      collectionUrl,
      expect.anything(),
    )
    expect(useViewerStore.getState().datasetUrl).toBe(firstUrl)
    expect(screen.queryByText(/this is a dataset collection/)).not.toBeInTheDocument()

    // The address names the collection and its dataset, in place of the link
    // that named the collection as a dataset, so Back does not lead here
    // again.
    await waitFor(() => {
      expect(new URLSearchParams(window.location.hash.slice(1)).get('dataset')).toBe(
        firstUrl,
      )
    })
    const hash = new URLSearchParams(window.location.hash.slice(1))
    expect(hash.get('collection')).toBe(collectionUrl)
    expect(window.location.search).toBe('')
    expect(window.history.length).toBe(historyLength)
  })

  it('starts query-string auto-load once after the StrictMode probe settles', async () => {
    const queryDatasetUrl = 'https://example.test/strict-xenium'
    window.history.replaceState(
      null,
      '',
      `/?dataset=${encodeURIComponent(queryDatasetUrl)}`,
    )
    const loadDatasetOverview: ReturnType<typeof vi.fn<DatasetOverviewLoader>> = vi.fn(
      async () => [
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ],
    )
    const loadGenePanel = vi.fn(async () => [])
    const loadMorphologyImage = vi.fn(async () => ({
      url: `${queryDatasetUrl}/morphology_focus/morphology_focus_0000.ome.tif`,
      loader: {} as TiffPyramidLoader,
      channels: [],
      channelLoaders: [],
    }))

    render(
      <StrictMode>
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadMorphologyImage={loadMorphologyImage}
        />
      </StrictMode>,
    )

    await waitFor(() => {
      expect(loadDatasetOverview).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    openControls('open-dataset')
    expect(screen.getByRole('button', { name: 'Load Dataset' })).toBeInTheDocument()
  })

  it('runs dataset diagnostics and summarizes the report', async () => {
    const runDatasetDiagnostics: ReturnType<typeof vi.fn<DatasetDiagnosticsRunner>> =
      vi.fn(async (baseUrl) => ({
        baseUrl,
        platform: 'xenium',
        startedAt: '2026-06-04T00:00:00.000Z',
        completedAt: '2026-06-04T00:00:01.000Z',
        checks: [
          {
            id: 'cells-parquet',
            label: 'Overview cells',
            url: `${baseUrl}/cells.parquet`,
            required: true,
            status: 'pass',
            message: 'Byte-range readable',
            durationMs: 1,
          },
        ],
      }))

    render(<TestApp runDatasetDiagnostics={runDatasetDiagnostics} />)

    openControls('diagnostics')
    fireEvent.click(screen.getByRole('button', { name: 'Diagnose Dataset' }))

    expect(await screen.findByText('All checks passed')).toBeInTheDocument()
    expect(screen.getByText('Overview cells')).toBeInTheDocument()
    expect(runDatasetDiagnostics).toHaveBeenCalledWith(
      expect.stringContaining('/public/xenium/'),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('says a dataset was not found, with the files checked, and offers diagnostics', async () => {
    const detectSpatialDataset = vi.fn(async (baseUrl: string) => ({
      platform: 'unknown' as const,
      baseUrl,
      checked: [
        {
          path: 'experiment.xenium',
          url: `${baseUrl}/experiment.xenium`,
          ok: false,
          status: 404,
        },
        {
          path: 'cells.zarr.zip',
          url: `${baseUrl}/cells.zarr.zip`,
          ok: false,
          status: 404,
        },
      ],
    }))
    const runDatasetDiagnostics: ReturnType<typeof vi.fn<DatasetDiagnosticsRunner>> =
      vi.fn(() => pendingPromise<Awaited<ReturnType<DatasetDiagnosticsRunner>>>())

    render(
      <TestApp
        detectSpatialDataset={detectSpatialDataset}
        runDatasetDiagnostics={runDatasetDiagnostics}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('diagnostics')
    const issues = await screen.findByRole('alert', { name: 'Load issues' })
    expect(issues).toHaveTextContent('Dataset not found')
    expect(issues).toHaveTextContent('Checked experiment.xenium: HTTP 404')
    expect(issues).not.toHaveTextContent('Unsupported')

    fireEvent.click(within(issues).getByRole('button', { name: 'Run Diagnostics' }))
    expect(runDatasetDiagnostics).toHaveBeenCalledTimes(1)
  })

  it('opens an example from the start screen and remembers it (15.3-A)', async () => {
    useViewerStore.setState(initialViewerState)
    const exampleUrl = 'https://example.test/examples/skin/explorer.json'
    const loadExamplesIndex = vi.fn(async () => [
      {
        id: 'bia/skin',
        name: 'Human skin',
        manifestUrl: exampleUrl,
        platform: 'xenium',
        description: 'Skin on the 5K panel.',
      },
    ])
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])

    render(
      <TestApp
        loadExamplesIndex={loadExamplesIndex}
        loadDatasetOverview={loadDatasetOverview}
      />,
    )
    const start = screen.getByRole('region', { name: 'Open a dataset' })
    expect(within(start).getByLabelText('Dataset or image URL')).toHaveValue('')
    // The view under it is out of reach (EXP-317).
    expect(document.querySelector('.viewer-tiles')).toHaveAttribute('inert')
    fireEvent.click(await within(start).findByRole('link', { name: 'Human skin' }))

    await waitFor(() => {
      expect(loadDatasetOverview).toHaveBeenCalledWith(exampleUrl, expect.anything())
    })
    expect(await screen.findByText(/^Xenium · 1 cell/)).toBeInTheDocument()
    expect(
      screen.queryByRole('region', { name: 'Open a dataset' }),
    ).not.toBeInTheDocument()
    expect(document.querySelector('.viewer-tiles')).not.toHaveAttribute('inert')
    expect(loadExamplesIndex).toHaveBeenCalledTimes(1)

    // The dataset menu lists it under Recent, and has the examples too.
    openControls('open-dataset')
    const menu = screen.getByRole('dialog', { name: 'Open dataset' })
    expect(
      within(within(menu).getByRole('list', { name: 'Recent datasets' })).getByRole(
        'link',
        // The folder names it: explorer.json says nothing.
        { name: 'skin' },
      ),
    ).toHaveAttribute('href', `/?dataset=${encodeURIComponent(exampleUrl)}`)
    expect(
      within(within(menu).getByRole('list', { name: 'Examples' })).getByRole('link', {
        name: 'Human skin',
      }),
    ).toBeInTheDocument()
  })

  it('skips the start screen for a link that names a dataset (15.3-A)', () => {
    useViewerStore.setState(initialViewerState)
    window.history.replaceState(
      null,
      '',
      `/?dataset=${encodeURIComponent(DEMO_DATASET_URL)}`,
    )
    const loadDatasetOverview = vi.fn(() =>
      pendingPromise<Awaited<ReturnType<DatasetOverviewLoader>>>(),
    )

    render(<TestApp loadDatasetOverview={loadDatasetOverview} />)

    expect(
      screen.queryByRole('region', { name: 'Open a dataset' }),
    ).not.toBeInTheDocument()
  })

  it('carries channel colours changed from the image’s in the link', async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium&channels=Channel%3A0%2CChannel%3A1&channelColors=Channel%3A1%3Aff00ff',
    )
    const dapiChannel = {
      id: 'Channel:0',
      index: 0,
      name: 'DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
    }
    const boundaryChannel = {
      id: 'Channel:1',
      index: 1,
      name: 'Boundary',
      color: [32, 166, 122] as const,
      contrast: { min: 0, max: 65_535 },
    }
    const loader = {} as TiffPyramidLoader
    const loadMorphologyImage = vi.fn(async () => ({
      url: 'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
      loader,
      channels: [dapiChannel, boundaryChannel],
      channelLoaders: [
        { info: dapiChannel, loader },
        { info: boundaryChannel, loader },
      ],
    }))
    const channelColors = () =>
      new URLSearchParams(window.location.hash.slice(1)).get('channelColors')

    render(
      <TestApp
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: intToCellId(1, 1),
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
        ])}
        loadGenePanel={vi.fn(async () => ['Actb'])}
        loadMorphologyImage={loadMorphologyImage}
        computeAutoChannelContrast={vi.fn(async () => ({
          min: 0,
          max: 1,
          histogram: { bins: [1], maxCount: 1, min: 0, max: 1, sampleCount: 1 },
        }))}
      />,
    )

    // The link's colour; DAPI keeps the image's own.
    await waitFor(() => {
      expect(loadMorphologyImage).toHaveBeenCalled()
    })
    openControls('image')
    expect(await screen.findByRole('checkbox', { name: 'Boundary' })).toBeChecked()
    expect(screen.getByLabelText('Boundary color')).toHaveValue('#ff00ff')
    expect(screen.getByLabelText('DAPI color')).toHaveValue('#5890ff')
    await waitFor(() => {
      expect(window.location.hash).toContain('cellBounds=')
    })
    expect(channelColors()).toBe('Channel:1:ff00ff')

    // A colour changed is written; one set back to the image's is left out.
    fireEvent.change(screen.getByLabelText('DAPI color'), {
      target: { value: '#ffffff' },
    })
    await waitFor(() => {
      expect(channelColors()).toBe('Channel:0:ffffff,Channel:1:ff00ff')
    })
    fireEvent.change(screen.getByLabelText('Boundary color'), {
      target: { value: '#20a67a' },
    })
    await waitFor(() => {
      expect(channelColors()).toBe('Channel:0:ffffff')
    })
  })

  it('keeps a link in the address until its dataset opens and applies it', async () => {
    // The load applies the card, ROI, channels and z plane later, so a rewrite
    // from the state before then would drop them.
    const link = `#xv=2&dataset=${encodeURIComponent(DEMO_DATASET_URL)}&genes=Actb&card=boundary%3Aaaaabbbb-1&roi=box%3A0%2C0%2C100%2C100&channels=Channel%3A1&z=2`
    window.history.replaceState(null, '', `/${link}`)
    const overview = deferredPromise<Awaited<ReturnType<DatasetOverviewLoader>>>()
    const warmup = deferredPromise<Awaited<ReturnType<DatasetWarmupLoader>>>()

    render(
      <TestApp
        loadDatasetOverview={vi.fn(() => overview.promise)}
        warmDatasetForRoi={vi.fn(() => warmup.promise)}
      />,
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    })

    expect(window.location.hash).toBe(link)

    await act(async () => {
      overview.resolve([
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ])
    })

    // Once it has opened, the address follows the view again. It keeps the
    // channels and plane while the image opens, the outline's card until the
    // outline loads, and the ROI while the dataset prepares.
    await waitFor(() => {
      expect(window.location.hash).toContain('cellBounds=')
    })
    expect(window.location.hash).toContain('channels=Channel%3A1')
    expect(window.location.hash).toMatch(/[#&]z=2(&|$)/)
    expect(window.location.hash).toContain('card=boundary%3Aaaaabbbb-1')
    expect(window.location.hash).toContain('roi=box%3A0%2C0%2C100%2C100')

    // Prepared: the ROI is restored, and stays in the link as the selection.
    await act(async () => {
      warmup.resolve()
    })
    expect(await screen.findByRole('region', { name: 'Shared ROI' })).toBeInTheDocument()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
    })
    expect(window.location.hash).toContain('roi=box%3A0%2C0%2C100%2C100')
  })

  it('drops a link’s pending card and ROI when another dataset opens', async () => {
    const datasetB = 'https://example.test/xenium-b'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(DEMO_DATASET_URL)}&card=boundary%3Aaaaabbbb-1&roi=box%3A0%2C0%2C100%2C100`,
    )

    render(
      <TestApp
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: intToCellId(1, 1),
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
        ])}
        warmDatasetForRoi={vi.fn(() => pendingPromise<never>())}
      />,
    )
    await waitFor(() => {
      expect(window.location.hash).toContain('cellBounds=')
    })
    expect(window.location.hash).toContain('roi=')

    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: datasetB },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await waitFor(() => {
      expect(new URLSearchParams(window.location.hash.slice(1)).get('dataset')).toBe(
        datasetB,
      )
    })

    expect(window.location.hash).not.toContain('card=')
    expect(window.location.hash).not.toContain('roi=')
  })

  it('shows the start screen again, with the reason, when the first load fails (15.3-A)', async () => {
    const loadDatasetOverview = vi.fn(async () => {
      throw new Error('HTTP 500 for cells.parquet')
    })

    render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    const start = await screen.findByRole('region', { name: 'Open a dataset' })
    expect(within(start).getByRole('alert')).toHaveTextContent('HTTP 500')
    expect(within(start).getByLabelText('Dataset or image URL')).toHaveValue(
      DEMO_DATASET_URL,
    )
  })

  it('shows the top bar and picks tools by key (15.2-B)', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    const tools = screen.getByRole('toolbar', { name: 'Tools' })
    expect(within(tools).getByRole('button', { name: 'Measure' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )

    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    expect(await screen.findByText('Xenium · 1 cell · 2 genes')).toHaveAttribute(
      'role',
      'status',
    )

    fireEvent.keyDown(document.body, { key: 'm' })
    expect(within(tools).getByRole('button', { name: 'Measure' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(within(tools).getByRole('button', { name: 'Pan' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // Esc that closes a popover does only that; the tool stays.
    fireEvent.keyDown(document.body, { key: 'm' })
    fireEvent.click(screen.getByRole('button', { name: 'Measure options' }))
    const options = screen.getByRole('dialog', { name: 'Measure options' })
    fireEvent.keyDown(options, { key: 'Escape' })
    expect(
      screen.queryByRole('dialog', { name: 'Measure options' }),
    ).not.toBeInTheDocument()
    expect(within(tools).getByRole('button', { name: 'Measure' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('keeps the Magic Lens of a link through the dataset load', async () => {
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(DEMO_DATASET_URL)}&tool=magic-lens`,
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])

    render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
    await screen.findByText(/^Xenium · 1 cell/)

    expect(screen.getByRole('button', { name: 'Magic Lens' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('moves the layer controls to the layer panel (15.2-C)', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await screen.findByText('Xenium · 1 cell · 2 genes')

    // The cards and the Embedding panel replace the last HUD tabs (15.2-D, G).
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()

    const panel = screen.getByRole('complementary', { name: 'Layers' })
    const cells = within(panel).getByRole('region', { name: /^Cells/ })
    fireEvent.change(within(cells).getByLabelText('Gene selection'), {
      target: { value: 'gad' },
    })
    fireEvent.click(await within(cells).findByRole('button', { name: 'Gad1' }))
    expect(within(panel).getByRole('button', { name: /^Cells/ })).toHaveTextContent(
      'Gad1',
    )

    fireEvent.keyDown(document.body, { key: '\\' })
    expect(within(panel).getByRole('button', { name: 'Layers panel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('shows a clicked cell in a card (15.2-D)', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])

    try {
      render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
      fireEvent.click(await screen.findByTestId('deck-layer-cells-overview-scatter'))

      const card = screen.getByRole('region', { name: 'Cell' })
      expect(within(card).getByText('22 µm²')).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: 'Cell Info' })).not.toBeInTheDocument()

      fireEvent.click(within(card).getByRole('button', { name: 'Clear selected cell' }))
      expect(screen.queryByRole('region', { name: 'Cell' })).not.toBeInTheDocument()
      expect(document.querySelector('.viewer-selection-overlay')).toBeNull()
    } finally {
      viewport.restore()
    }
  })

  it('describes the open dataset in the info drawer (15.2-F)', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])

    render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await screen.findByText(/^Xenium · 1 cell/)

    fireEvent.click(screen.getByRole('button', { name: /^Dataset info/ }))
    const drawer = screen.getByRole('dialog', { name: 'Dataset info' })
    const dataset = within(drawer).getByRole('region', { name: 'Dataset' })

    expect(within(dataset).getByText('Platform').nextElementSibling).toHaveTextContent(
      'Xenium',
    )
    expect(within(dataset).getByText('Cells').nextElementSibling).toHaveTextContent('1')
    expect(within(dataset).getByText('Address').nextElementSibling).toHaveTextContent(
      DEMO_DATASET_URL,
    )
    expect(
      within(drawer).getByRole('region', { name: 'Open another dataset' }),
    ).toBeInTheDocument()
  })

  it('counts the dataset image alone in the info drawer, and says while it loads', async () => {
    const channel = (index: number, name: string) => ({
      id: `Channel:${index.toString()}`,
      index,
      name,
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
    })
    const dapi = channel(0, 'DAPI')
    const boundary = channel(1, 'Boundary')
    const custom = channel(0, 'H&E')
    const loader = {} as TiffPyramidLoader
    const image = deferredPromise<MorphologyImage>()
    const loadMorphologyImage = vi.fn(() => image.promise)
    const loadCustomMorphologyLayer: ReturnType<
      typeof vi.fn<CustomMorphologyLayerLoader>
    > = vi.fn(async (url) => ({
      url,
      loader,
      channels: [custom],
      channelLoaders: [{ info: custom, loader }],
    }))

    const computeAutoChannelContrast = vi.fn(async () => ({
      min: 0,
      max: 1,
      histogram: { bins: [1], maxCount: 1, min: 0, max: 1, sampleCount: 1 },
    }))

    render(
      <TestApp
        loadDatasetOverview={vi.fn(async () => [
          {
            cellId: intToCellId(1, 1),
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
          },
        ])}
        loadMorphologyImage={loadMorphologyImage}
        loadCustomMorphologyLayer={loadCustomMorphologyLayer}
        computeAutoChannelContrast={computeAutoChannelContrast}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await screen.findByText(/^Xenium · 1 cell/)
    await waitFor(() => {
      expect(loadMorphologyImage).toHaveBeenCalled()
    })

    fireEvent.click(screen.getByRole('button', { name: /^Dataset info/ }))
    const imageFact = () =>
      within(screen.getByRole('region', { name: 'Dataset' })).getByText('Image')
        .nextElementSibling
    expect(imageFact()).toHaveTextContent('Loading…')

    await act(async () => {
      image.resolve({
        url: 'https://example.test/xenium/morphology_focus/morphology_focus_0000.ome.tif',
        loader,
        channels: [dapi, boundary],
        channelLoaders: [
          { info: dapi, loader },
          { info: boundary, loader },
        ],
      })
      await image.promise
    })
    await waitFor(() => {
      expect(imageFact()).toHaveTextContent('2 channels')
    })

    // A custom layer is not the dataset's image.
    openControls('image')
    fireEvent.change(screen.getByLabelText('Custom image URL'), {
      target: { value: 'https://example.test/layers/he.ome.tif' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Layer' }))
    await waitFor(() => {
      expect(loadCustomMorphologyLayer).toHaveBeenCalled()
    })
    const layers = await screen.findByRole('list', { name: 'Custom image layers' })
    expect(layers).toHaveTextContent('1 channel')
    expect(layers).not.toHaveTextContent('1 channels')
    openControls('diagnostics')
    expect(imageFact()).toHaveTextContent('2 channels')
  })

  it('shows the embedding in a panel from Cells (15.2-G)', async () => {
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadAnalysisEmbeddings: ReturnType<typeof vi.fn<AnalysisEmbeddingsLoader>> =
      vi.fn(async () => [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath: 'analysis/umap/gene_expression_2_components/projection.csv',
          points: [{ id: cellId, x: 0, y: 0 }],
        },
      ])

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadAnalysisEmbeddings={loadAnalysisEmbeddings}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await screen.findByText(/^Xenium · 1 cell/)

    openControls('embedding')
    const embedding = screen.getByRole('region', { name: 'Embedding' })
    fireEvent.click(within(embedding).getByRole('button', { name: 'Load Embeddings' }))

    expect(
      await within(embedding).findByLabelText('UMAP embedding, 1 cells'),
    ).toBeInTheDocument()
    fireEvent.click(within(embedding).getByRole('button', { name: 'Close embedding' }))
    expect(screen.queryByRole('region', { name: 'Embedding' })).not.toBeInTheDocument()
  })

  it('opens the panels, tool, hidden layers and cell a link names (15.2-H)', async () => {
    const cellId = intToCellId(1, 1)
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(DEMO_DATASET_URL)}&panel=image,info&tool=measure&hidden=cells&card=cell%3A${encodeURIComponent(cellId)}`,
    )
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])

    try {
      render(<TestApp loadDatasetOverview={loadDatasetOverview} />)

      expect(await screen.findByRole('region', { name: 'Cell' })).toBeInTheDocument()
      const panel = screen.getByRole('complementary', { name: 'Layers' })
      expect(within(panel).getByRole('button', { name: /^Image/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      expect(within(panel).getByRole('button', { name: /^Cells/ })).toHaveAttribute(
        'aria-expanded',
        'false',
      )
      expect(
        within(panel).getByRole('checkbox', { name: 'Show Cells' }),
      ).not.toBeChecked()
      expect(screen.getByRole('dialog', { name: 'Dataset info' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      fireEvent.click(within(panel).getByRole('button', { name: /^Transcripts/ }))
      await waitFor(() => {
        expect(window.location.hash).toContain('panel=image%2Ctranscripts%2Cinfo')
      })
      expect(window.location.hash).toContain('tool=measure')
      expect(window.location.hash).toContain('hidden=cells')
      expect(window.location.hash).not.toMatch(/[#&]tab=/)
    } finally {
      viewport.restore()
    }
  })

  it('maps an old tab= to panels and tools (15.2-H)', async () => {
    window.history.replaceState(null, '', '/#xv=2&tab=roi')

    render(<TestApp />)

    expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('keeps the open dataset when another one fails to load (15.1-F)', async () => {
    const missingUrl = 'https://example.test/missing'
    const detectSpatialDataset = vi.fn(async (baseUrl: string) =>
      baseUrl === missingUrl
        ? {
            platform: 'unknown' as const,
            baseUrl,
            checked: [
              {
                path: 'experiment.xenium',
                url: `${baseUrl}/experiment.xenium`,
                ok: false,
                status: 404,
              },
            ],
          }
        : { platform: 'xenium' as const, baseUrl, checked: [] },
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])

    render(
      <TestApp
        detectSpatialDataset={detectSpatialDataset}
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Share/ })).toBeEnabled()
    })
    const openTitle = document.title

    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: missingUrl },
    })
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    const toast = await screen.findByText(/^missing could not be opened/)
    expect(toast.closest('[role="alert"]')).toHaveTextContent('Dataset not found')
    expect(toast).toHaveTextContent(/is still open\.$/)
    openControls('diagnostics')
    expect(screen.getByRole('alert', { name: 'Load issues' })).toHaveTextContent(
      'Dataset not found',
    )
    expect(screen.getByTestId('deckgl')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Share/ })).toBeEnabled()
    expect(document.title).toBe(openTitle)
    expect(loadDatasetOverview).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/could not be opened/)).not.toBeInTheDocument()
    openControls('diagnostics')
    expect(screen.queryByRole('alert', { name: 'Load issues' })).not.toBeInTheDocument()
  })

  it('cancels diagnostics from the loading list without an error (15.3-D)', async () => {
    let signal: AbortSignal | undefined
    const runDatasetDiagnostics: ReturnType<typeof vi.fn<DatasetDiagnosticsRunner>> =
      vi.fn((_url, options) => {
        signal = options?.signal
        return pendingPromise<Awaited<ReturnType<DatasetDiagnosticsRunner>>>()
      })

    render(<TestApp runDatasetDiagnostics={runDatasetDiagnostics} />)
    openControls('diagnostics')
    fireEvent.click(screen.getByRole('button', { name: 'Diagnose Dataset' }))

    const list = await screen.findByRole('status', { name: 'Active loading tasks' })
    expect(list).toHaveTextContent('Diagnosing dataset')
    fireEvent.click(
      within(list).getByRole('button', { name: 'Cancel diagnosing dataset' }),
    )

    expect(signal?.aborted).toBe(true)
    expect(
      screen.queryByRole('status', { name: 'Active loading tasks' }),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      within(screen.getByLabelText('Activity log')).getByText('Cancelled diagnostics'),
    ).toBeInTheDocument()
  })

  it('cancels loading another dataset and keeps the open one (15.3-D)', async () => {
    const nextUrl = 'https://example.test/next'
    let nextSignal: AbortSignal | undefined
    const loadDatasetOverview = vi.fn<DatasetOverviewLoader>(async (baseUrl, options) => {
      if (baseUrl === nextUrl) {
        nextSignal = options?.signal
        return pendingPromise()
      }

      return [
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ]
    })

    render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
    await screen.findByText(/^Xenium · 1 cell/)

    openControls('open-dataset')
    fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
      target: { value: nextUrl },
    })
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    const list = await screen.findByRole('status', { name: 'Active loading tasks' })
    await waitFor(() => {
      expect(list).toHaveTextContent('next')
    })
    fireEvent.click(within(list).getByRole('button', { name: 'Cancel loading dataset' }))

    expect(nextSignal?.aborted).toBe(true)
    expect(screen.getByText(/^Xenium · 1 cell/)).toBeInTheDocument()
    expect(screen.getByTestId('deckgl')).toBeInTheDocument()
    expect(screen.queryByText(/could not be opened/)).not.toBeInTheDocument()
    openControls('open-dataset')
    expect(screen.getByRole('button', { name: 'Load Dataset' })).toBeEnabled()
  })

  it('scans current viewport cells with the magic lens', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])
    const cellId = intToCellId(1, 1)
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [
      {
        id: cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [
          {
            gene: 'Actb',
            count: 2,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 2,
            percentTotal: 66.7,
          },
          {
            gene: 'Gad1',
            count: 1,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 1,
            percentTotal: 33.3,
          },
        ],
        cellCount: 1,
        sampledCellCount: 1,
        totalCount: 3,
        hitCellLimit: false,
      }),
    )
    const loadRoiTranscripts: ReturnType<typeof vi.fn<RoiTranscriptsLoader>> = vi.fn(
      async () => [],
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
          loadRoiTranscripts={loadRoiTranscripts}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('genes')
      expect(await screen.findByText(/ · 2 genes$/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Actb' }))

      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Summarise View' }))

      await waitFor(() => {
        expect(loadRoiCells).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.objectContaining({
            kind: 'box',
            bbox: expect.objectContaining({
              minX: expect.any(Number) as number,
              maxX: expect.any(Number) as number,
              minY: expect.any(Number) as number,
              maxY: expect.any(Number) as number,
            }) as object,
          }),
          expect.objectContaining({
            limit: 25_000,
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      await waitFor(() => {
        expect(loadRoiGeneStats).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.arrayContaining([
            expect.objectContaining({ id: cellId }) as unknown as object,
          ]),
          expect.objectContaining({
            cellLimit: 25_000,
            geneLimit: 10_000,
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      expect(loadRoiTranscripts).not.toHaveBeenCalled()

      const results = await screen.findByLabelText('Magic lens results')
      expect(results).toHaveTextContent('Transcripts')
      expect(results).toHaveTextContent('8')
      expect(results).toHaveTextContent('Genes')
      expect(results).toHaveTextContent('2')
      expect(results).toHaveTextContent('Selected')
      expect(results).toHaveTextContent('2')
      const distribution = screen.getByLabelText('Magic lens gene distribution')
      expect(distribution).toHaveTextContent('Actb')
      expect(distribution).toHaveTextContent('Gad1')
    } finally {
      viewport.restore()
    }
  })

  it('aborts an active magic lens scan when drawing a new ROI', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    let magicLensSignal: AbortSignal | undefined
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(
      (_baseUrl, _selection, options) => {
        if (magicLensSignal === undefined) {
          magicLensSignal = options?.signal
          return pendingPromise()
        }

        return Promise.resolve([
          {
            id: intToCellId(1, 1),
            position: { x: micrometers(10), y: micrometers(20) },
            transcriptCount: 8,
            cellArea: 22,
          },
        ])
      },
    )
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(() => {
      return pendingPromise()
    })
    const loadRoiTranscripts: ReturnType<typeof vi.fn<RoiTranscriptsLoader>> = vi.fn(
      async () => [],
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiTranscripts={loadRoiTranscripts}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('magic-lens')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Summarise View' })).toBeEnabled()
        },
        { timeout: 3_000 },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Summarise View' }))

      await waitFor(() => {
        expect(loadRoiCells).toHaveBeenCalledTimes(1)
      })
      expect(magicLensSignal?.aborted).toBe(false)
      expect(loadRoiTranscripts).not.toHaveBeenCalled()

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      await waitFor(() => {
        expect(loadRoiCells).toHaveBeenCalledTimes(2)
      })
      expect(magicLensSignal?.aborted).toBe(true)
      expect(screen.queryByRole('region', { name: 'Magic Lens' })).not.toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it.each(['Box selection', 'Lasso selection'])(
    'leaves the Magic Lens for %s, so its scan does not run (EXP-281)',
    async (toolName) => {
      const viewport = installAppViewportFixture(
        appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
      )
      const cell = {
        id: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      }
      const loadRoiCells = vi.fn<RoiCellsLoader>(async () => [cell])

      try {
        render(
          <TestApp
            loadDatasetOverview={vi.fn<DatasetOverviewLoader>(async () => [
              { ...cell, cellId: cell.id },
            ])}
            loadGenePanel={vi.fn(async () => ['Actb'])}
            loadRoiCells={loadRoiCells}
            loadRoiTranscripts={vi.fn<RoiTranscriptsLoader>(async () => [])}
          />,
        )
        openControls('open-dataset')
        fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

        const lensTool = screen.getByRole('button', { name: 'Magic Lens' })
        const tool = screen.getByRole('button', { name: toolName })
        await waitFor(() => {
          expect(lensTool).toHaveAttribute('aria-disabled', 'false')
          expect(tool).toHaveAttribute('aria-disabled', 'false')
        })

        fireEvent.click(lensTool)
        fireEvent.pointerMove(
          screen.getByRole('img', { name: 'Spatial viewer canvas area' }),
          { clientX: 500, clientY: 500 },
        )
        // Within the lens's 320 ms debounce.
        fireEvent.click(tool)
        expect(tool).toHaveAttribute('aria-pressed', 'true')

        // Past the debounce and the mocked reads.
        await new Promise((resolve) => setTimeout(resolve, 900))
        expect(loadRoiCells).not.toHaveBeenCalled()
        expect(screen.queryByRole('region', { name: 'Magic Lens' })).toBeNull()
      } finally {
        viewport.restore()
      }
    },
    20_000,
  )

  it('scans exact circle cells while cursor magic lens is enabled', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])
    const insideCellId = intToCellId(1, 1)
    const outsideCellId = intToCellId(1, 2)
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [
      {
        id: insideCellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
      {
        id: outsideCellId,
        position: { x: micrometers(240), y: micrometers(20) },
        transcriptCount: 12,
        cellArea: 24,
      },
    ])
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [
          {
            gene: 'Actb',
            count: 8,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 8,
            percentTotal: 100,
          },
        ],
        cellCount: 1,
        sampledCellCount: 1,
        totalCount: 8,
        hitCellLimit: false,
      }),
    )
    const loadRoiTranscripts: ReturnType<typeof vi.fn<RoiTranscriptsLoader>> = vi.fn(
      async () => [],
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
          loadRoiTranscripts={loadRoiTranscripts}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      const lensTool = screen.getByRole('button', { name: 'Magic Lens' })
      await waitFor(() => {
        expect(lensTool).toHaveAttribute('aria-disabled', 'false')
      })
      fireEvent.click(lensTool)
      expect(screen.getByRole('region', { name: 'Magic Lens' })).toHaveTextContent(
        'Move the cursor over the tissue',
      )
      fireEvent.pointerMove(
        screen.getByRole('img', { name: 'Spatial viewer canvas area' }),
        {
          clientX: 500,
          clientY: 500,
        },
      )

      await waitFor(
        () => {
          expect(loadRoiCells).toHaveBeenCalledWith(
            DEMO_DATASET_URL,
            expect.objectContaining({
              kind: 'box',
              bbox: expect.objectContaining({
                minX: expect.any(Number) as number,
                maxX: expect.any(Number) as number,
                minY: expect.any(Number) as number,
                maxY: expect.any(Number) as number,
              }) as object,
            }),
            expect.objectContaining({
              limit: 25_000,
              signal: expect.any(AbortSignal) as AbortSignal,
            }),
          )
        },
        { timeout: 3_000 },
      )
      await waitFor(
        () => {
          expect(loadRoiGeneStats).toHaveBeenCalledWith(
            DEMO_DATASET_URL,
            [expect.objectContaining({ id: insideCellId })],
            expect.objectContaining({
              cellLimit: 25_000,
              geneLimit: 10_000,
              signal: expect.any(AbortSignal) as AbortSignal,
            }),
          )
        },
        { timeout: 3_000 },
      )
      expect(loadRoiTranscripts).not.toHaveBeenCalled()

      const results = await screen.findByLabelText('Magic lens results')
      expect(results).toHaveTextContent('Transcripts')
      expect(results).toHaveTextContent('8')
      expect(results).toHaveTextContent('Cells')
      expect(results).toHaveTextContent('1')
      expect(screen.getByLabelText('Magic lens gene distribution')).toHaveTextContent(
        'Actb',
      )
      expect(screen.getByLabelText('Magic lens gene distribution')).not.toHaveTextContent(
        'Gad1',
      )
    } finally {
      viewport.restore()
    }
  })

  it('shows compact loading indicators while startup queries are pending', async () => {
    const loadDatasetOverview: ReturnType<typeof vi.fn<DatasetOverviewLoader>> = vi.fn(
      () => pendingPromise(),
    )
    const loadGenePanel: ReturnType<typeof vi.fn<GenePanelLoader>> = vi.fn(() =>
      pendingPromise(),
    )
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      () => pendingPromise(),
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        loadAnnotationGroups={loadAnnotationGroups}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    const loadingStatus = await screen.findByRole('status', {
      name: 'Active loading tasks',
    })

    expect(within(loadingStatus).getByText('Loading dataset')).toBeInTheDocument()
    expect(within(loadingStatus).getByText('Loading gene panel')).toBeInTheDocument()
    expect(within(loadingStatus).getByText('Loading annotation sets')).toBeInTheDocument()
    const queuedTaskList = within(loadingStatus).getByRole('list', {
      name: 'Additional loading tasks',
    })

    expect(queuedTaskList.querySelectorAll('.loading-task-bullet')).toHaveLength(
      queuedTaskList.querySelectorAll('li').length,
    )
    expect(loadingStatus.closest('.viewport-notification-stack')).not.toBeNull()
    expect(loadingStatus.closest('.viewer-region')).not.toBeNull()
    // The gene panel and annotation sets load for the Cells section.
    expect(
      screen
        .getByRole('button', { name: /^Cells/ })
        .querySelector('[aria-label="Loading"]'),
    ).not.toBeNull()
  })

  it('draws Xenium nuclei, reads each outline type on its own, and selects a nucleus cell', async () => {
    const viewport = installAppViewportFixture()
    const cellId = intToCellId(1, 1)
    const square = (min: number, max: number) => ({
      kind: 'polygon' as const,
      rings: [
        [
          { x: micrometers(min), y: micrometers(min) },
          { x: micrometers(max), y: micrometers(min) },
          { x: micrometers(max), y: micrometers(max) },
        ],
      ],
    })
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(0), y: micrometers(0) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadBoundaryElements: ReturnType<typeof vi.fn<BoundaryElementsLoader>> = vi.fn(
      async () => ({ elements: [{ id: cellId, geometry: square(-4, 4) }] }),
    )
    const nucleusElements: readonly SpatialElement[] = [
      {
        id: cellId,
        geometry: square(-2, 0),
        metadata: { segmentation: { kind: 'nucleus', cellId } },
      },
      {
        id: `${cellId}#nucleus-2`,
        geometry: square(0, 2),
        metadata: { segmentation: { kind: 'nucleus', cellId } },
      },
    ]
    const xeniumDataset = {
      meta: vi.fn(async () => ({
        capabilities: { cellBoundaries: true },
        segmentations: [
          {
            id: 'cell',
            kind: 'cell' as const,
            label: 'Cell boundaries',
            sourceKind: 'parquet' as const,
            path: 'cell_boundaries.parquet',
          },
          {
            id: 'nucleus',
            kind: 'nucleus' as const,
            label: 'Nucleus boundaries',
            sourceKind: 'parquet' as const,
            path: 'nucleus_boundaries.parquet',
          },
        ],
      })),
      segmentationElements: vi.fn(async () => nucleusElements),
    }
    const getSpatialDataset = createSpatialDatasetLoaderMock(xeniumDataset)

    try {
      render(
        <TestApp
          getSpatialDataset={getSpatialDataset}
          loadBoundaryElements={loadBoundaryElements}
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={vi.fn(async () => [])}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-cell-boundary-hit-areas')).toHaveAttribute(
          'data-count',
          '1',
        )
      })
      expect(xeniumDataset.segmentationElements).not.toHaveBeenCalled()
      openControls('cell-appearance')
      expect(screen.getByLabelText('Nucleus boundaries')).not.toBeChecked()

      fireEvent.click(screen.getByLabelText('Nucleus boundaries'))
      await waitFor(() => {
        expect(xeniumDataset.segmentationElements).toHaveBeenCalledWith(
          'nucleus',
          expect.objectContaining({
            minX: expect.any(Number) as number,
            maxX: expect.any(Number) as number,
          }),
        )
        expect(
          screen.getByTestId('deck-layer-nucleus-segmentation-polygons'),
        ).toHaveAttribute('data-count', '2')
        expect(screen.getByTestId('deck-layer-cell-boundary-hit-areas')).toHaveAttribute(
          'data-count',
          '1',
        )
      })

      // Each checkbox reads only its own outline type, and showing cells again
      // in the same view reuses the outlines read before.
      const cellLoadCount = loadBoundaryElements.mock.calls.length
      const nucleusLoadCount = xeniumDataset.segmentationElements.mock.calls.length
      fireEvent.click(screen.getByLabelText('Cell boundaries'))
      await waitFor(() => {
        expect(screen.queryByTestId('deck-layer-cell-boundary-hit-areas')).toBeNull()
        expect(
          screen.getByTestId('deck-layer-nucleus-segmentation-polygons'),
        ).toHaveAttribute('data-count', '2')
      })
      fireEvent.click(screen.getByLabelText('Cell boundaries'))
      await waitFor(() => {
        expect(screen.getByTestId('deck-layer-cell-boundary-hit-areas')).toHaveAttribute(
          'data-count',
          '1',
        )
      })
      expect(loadBoundaryElements).toHaveBeenCalledTimes(cellLoadCount)
      expect(xeniumDataset.segmentationElements).toHaveBeenCalledTimes(nucleusLoadCount)

      // A nucleus selects its cell, whose card lists the cell's nuclei.
      fireEvent.click(screen.getByTestId('deck-layer-nucleus-segmentation-polygons'))
      openControls('cell-card')
      const cellCard = await screen.findByRole('region', { name: 'Cell' })
      expect(
        within(cellCard).getByText('Nucleus 1').nextElementSibling,
      ).toHaveTextContent('2 µm²')
      expect(within(cellCard).getByText('Nucleus 2')).toHaveAttribute(
        'title',
        `${cellId}#nucleus-2`,
      )
    } finally {
      viewport.restore()
    }
  })

  it('lets the user configure the boundary polygon visible-cell limit', () => {
    render(<TestApp />)

    openControls('settings')
    const boundaryLimitInput = screen.getByRole('spinbutton', {
      name: 'Boundary limit',
    })

    fireEvent.change(boundaryLimitInput, { target: { value: '750' } })

    expect(boundaryLimitInput).toHaveValue(750)
  })

  it('lets the user configure the gene expression color scale', () => {
    render(<TestApp />)
    openControls('genes')

    const geneScaleInput = screen.getByRole('combobox', {
      name: 'Gene scale',
    })

    expect(
      within(geneScaleInput).getByRole('option', { name: 'Plasma' }),
    ).toBeInTheDocument()
    expect(
      within(geneScaleInput).getByRole('option', { name: 'Cividis' }),
    ).toBeInTheDocument()
    expect(
      within(geneScaleInput).getByRole('option', { name: 'Teal' }),
    ).toBeInTheDocument()
    expect(
      within(geneScaleInput).getByRole('option', { name: 'Rose' }),
    ).toBeInTheDocument()
    // Glasbey, a palette for classes with no order of lightness, is not a
    // gene scale (a11y-ui review ISS-106).
    expect(
      within(geneScaleInput).queryByRole('option', { name: 'Glasbey' }),
    ).not.toBeInTheDocument()

    fireEvent.change(geneScaleInput, { target: { value: 'rose' } })

    expect(geneScaleInput).toHaveValue('rose')
  })

  it('loads an embedding panel linked to ROI cells', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(0), y: micrometers(0) },
        transcriptCount: 8,
        cellArea: 22,
      },
      {
        cellId: intToCellId(1, 2),
        position: { x: micrometers(10), y: micrometers(10) },
        transcriptCount: 12,
        cellArea: 30,
      },
    ])
    const loadAnalysisEmbeddings: ReturnType<typeof vi.fn<AnalysisEmbeddingsLoader>> =
      vi.fn(async () => [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath: 'analysis/umap/gene_expression_2_components/projection.csv',
          points: [
            { id: cellId, x: 0, y: 0 },
            { id: intToCellId(1, 2), x: 1, y: 1 },
          ],
        },
      ])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [
      {
        id: cellId,
        position: { x: micrometers(0), y: micrometers(0) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [],
        cellCount: 1,
        sampledCellCount: 1,
        totalCount: 0,
        hitCellLimit: false,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadAnalysisEmbeddings={loadAnalysisEmbeddings}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('embedding')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Load Embeddings' })).toBeEnabled()
      })
      fireEvent.click(screen.getByRole('button', { name: 'Load Embeddings' }))

      expect(await screen.findByText('UMAP: 2 cells')).toBeInTheDocument()
      expect(screen.getByLabelText('UMAP embedding, 2 cells')).toBeInTheDocument()

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      openControls('selection')
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      const embeddingSummary = await screen.findByLabelText('Embedding link summary')
      expect(embeddingSummary).toHaveTextContent('ROI')
      expect(embeddingSummary).toHaveTextContent('1')
    } finally {
      viewport.restore()
    }
  })

  it('lists H5AD annotations and obsm embeddings, loading one when its window first opens', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/sample.h5ad'
    const detectSpatialDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))
    const h5adCells = Array.from({ length: 3_005 }, (_value, index) => ({
      cellId: index === 0 ? 'cell-a' : `cell-${index}`,
      position: { x: micrometers(index % 100), y: micrometers(Math.floor(index / 100)) },
      transcriptCount: 0,
    }))
    const h5adDataset = {
      overview: vi.fn(async () => h5adCells),
      genePanel: vi.fn(async () => []),
      annotationGroups: vi.fn(async () => [
        {
          id: 'analysis:cell-type',
          label: 'cell_type',
          groupingName: 'cell_type',
          groupCount: 2,
        },
      ]),
      annotations: vi.fn(async () => [
        {
          id: 'analysis:cell-type:t-cell',
          label: 'cell_type: T cell',
          cellIds: ['cell-a'],
        },
      ]),
      metadataTracks: vi.fn(async () => [
        {
          id: 'h5ad:n-genes',
          label: 'n_genes',
          values: null,
          cellCount: 3_005,
          min: 1,
          max: 9,
        },
      ]),
      metadataTrackValues: vi.fn(async () => [{ cellId: 'cell-a', value: 4 }]),
      embeddingOptions: vi.fn(async () => [
        { kind: 'X_umap', label: 'UMAP', sourcePath: '/obsm/X_umap' },
        { kind: 'X_pca', label: 'PCA', sourcePath: '/obsm/X_pca' },
      ]),
      embeddings: vi.fn(async (options?: { readonly kind?: string }) =>
        options?.kind === 'X_pca'
          ? [
              {
                kind: 'X_pca',
                label: 'PCA',
                sourcePath: '/obsm/X_pca',
                points: [{ id: 'cell-a', x: 1, y: 1 }],
              },
            ]
          : [
              {
                kind: 'X_umap',
                label: 'UMAP',
                sourcePath: '/obsm/X_umap',
                points: [{ id: 'cell-a', x: 0, y: 0 }],
              },
            ],
      ),
    }
    const getSpatialDataset = createSpatialDatasetLoaderMock(h5adDataset)
    const loadAnalysisEmbeddings: ReturnType<typeof vi.fn<AnalysisEmbeddingsLoader>> =
      vi.fn(async () => [])

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
          loadAnalysisEmbeddings={loadAnalysisEmbeddings}
        />,
      )
      openControls('open-dataset')
      fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
        target: { value: h5adUrl },
      })
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('diagnostics')
      await screen.findByText(/H5AD ready: 3,005 cells, 0 genes/)
      expect(screen.getByTestId('deck-layer-cells-overview-scatter')).toHaveAttribute(
        'data-count',
        '3005',
      )

      openControls('clusters')
      const annotationSet = screen.getByRole('combobox', { name: 'Annotation set' })
      const loadAnnotationsButton = screen.getByRole('button', {
        name: 'Load Annotations',
      })

      expect(annotationSet).toHaveValue(NO_ANNOTATION_GROUP_ID)
      expect(
        within(annotationSet).getByRole('option', { name: 'cell_type' }),
      ).toHaveValue('analysis:cell-type')
      expect(loadAnnotationsButton).toBeDisabled()
      expect(h5adDataset.annotations).not.toHaveBeenCalled()
      expect(h5adDataset.metadataTracks).toHaveBeenCalledTimes(1)

      fireEvent.change(annotationSet, { target: { value: 'analysis:cell-type' } })
      expect(loadAnnotationsButton).toBeEnabled()
      fireEvent.click(loadAnnotationsButton)

      await screen.findByText('Annotations loaded: 1 labels')
      expect(h5adDataset.annotations).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: 'analysis:cell-type' }),
      )

      expect(h5adDataset.metadataTrackValues).not.toHaveBeenCalled()
      openControls('color-by')
      fireEvent.change(screen.getByLabelText('Cell color'), {
        target: { value: 'metadata' },
      })
      openControls('diagnostics')
      await screen.findByText('Metadata track ready: n_genes')
      expect(h5adDataset.metadataTrackValues).toHaveBeenCalledTimes(1)
      expect(h5adDataset.metadataTrackValues).toHaveBeenCalledWith(
        'h5ad:n-genes',
        expect.anything(),
      )

      expect(h5adDataset.embeddings).not.toHaveBeenCalled()
      openControls('embedding')
      const embeddingView = screen.getByRole('combobox', { name: 'Embedding view' })

      expect(within(embeddingView).getByRole('option', { name: 'UMAP' })).toHaveValue(
        'X_umap',
      )
      expect(within(embeddingView).getByRole('option', { name: 'PCA' })).toHaveValue(
        'X_pca',
      )

      // The window's first open loads the first embedding (a11y-ui review
      // ISS-160).
      expect(await screen.findByText('UMAP: 1 cells')).toBeInTheDocument()
      expect(h5adDataset.embeddings).toHaveBeenCalledTimes(1)
      expect(screen.getByLabelText('UMAP embedding, 1 cells')).toBeInTheDocument()
      expect(h5adDataset.embeddings).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'X_umap' }),
      )
      expect(loadAnalysisEmbeddings).not.toHaveBeenCalled()

      fireEvent.change(embeddingView, { target: { value: 'X_pca' } })
      fireEvent.click(screen.getByRole('button', { name: 'Load Embeddings' }))

      expect(await screen.findByText('PCA: 1 cells')).toBeInTheDocument()
      expect(screen.getByLabelText('PCA embedding, 1 cells')).toBeInTheDocument()
      expect(h5adDataset.embeddings).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'X_pca' }),
      )
    } finally {
      viewport.restore()
    }
  })

  it('plots a set Clusters has not loaded without recolouring the map', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/plot-sets.h5ad'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(h5adUrl)}&genes=Actb&panel=cells%2Cplots`,
    )
    const detectSpatialDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))
    const cellIds = ['cell-a', 'cell-b', 'cell-c', 'cell-d']
    const sets: Record<string, readonly Annotation<string>[]> = {
      'analysis:cell-type': [
        {
          id: 'analysis:cell-type:t',
          label: 'cell_type: T cell',
          cellIds: ['cell-a', 'cell-b'],
        },
        {
          id: 'analysis:cell-type:b',
          label: 'cell_type: B cell',
          cellIds: ['cell-c', 'cell-d'],
        },
      ],
      'analysis:batch': [
        { id: 'analysis:batch:1', label: 'batch: one', cellIds: ['cell-a', 'cell-c'] },
        { id: 'analysis:batch:2', label: 'batch: two', cellIds: ['cell-b'] },
        { id: 'analysis:batch:3', label: 'batch: three', cellIds: ['cell-d'] },
      ],
    }
    const h5adDataset = {
      overview: vi.fn(async () =>
        cellIds.map((cellId, index) => ({
          cellId,
          position: { x: micrometers(index * 10), y: micrometers(index * 10) },
          transcriptCount: 0,
        })),
      ),
      genePanel: vi.fn(async () => ['Actb']),
      geneExpression: vi.fn(async (_bbox: unknown, genes: readonly string[]) => ({
        elements: [],
        genes,
        maxCount: 0,
      })),
      annotationGroups: vi.fn(async () => [
        {
          id: 'analysis:cell-type',
          label: 'cell_type',
          groupingName: 'cell_type',
          groupCount: 2,
        },
        { id: 'analysis:batch', label: 'batch', groupingName: 'batch', groupCount: 3 },
      ]),
      annotations: vi.fn(async (options: { readonly groupId?: string } = {}) =>
        options.groupId === undefined
          ? Object.values(sets).flat()
          : (sets[options.groupId] ?? []),
      ),
      embeddingOptions: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => []),
      cells: vi.fn(async () => []),
      matrix: vi.fn(async () => ({ geneNames: [], cells: new Map() })),
      geneValuesRowIds: vi.fn(async () => cellIds),
      estimateGeneValuesRead: vi.fn(async () => ({ kind: 'read' as const, bytes: 0 })),
      geneValues: vi.fn(async (genes: readonly string[]) =>
        genes.map((gene) => ({
          gene,
          rows: new Uint32Array([0, 2, 3]),
          values: new Float32Array([1, 3, 7]),
        })),
      ),
    }

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(h5adDataset)}
        />,
      )

      const plots = await screen.findByRole('region', { name: 'Plots' })
      // Nothing is loaded in Clusters, so Plots reads the dataset's first set.
      expect(
        await within(plots).findByRole('img', {
          name: /^Dot plot of Actb across 2 groups of cell_type/,
        }),
      ).toBeInTheDocument()
      expect(h5adDataset.annotations).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: 'analysis:cell-type' }),
      )
      const groupBy = within(plots).getByRole('combobox', { name: 'Group by' })
      expect(
        within(groupBy)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['cell_type (2)', 'batch (3)'])

      fireEvent.change(groupBy, { target: { value: 'dataset-set:analysis:batch' } })
      expect(
        await within(plots).findByRole('img', {
          name: /^Dot plot of Actb across 3 groups of batch/,
        }),
      ).toBeInTheDocument()

      // The map and Clusters are as they were: no set loaded, no set colours.
      expect(window.location.hash).not.toContain('groups=')
      expect(window.location.hash).not.toContain('cellColor=annotations')
      expect(h5adDataset.geneValues).toHaveBeenCalledTimes(1)
    } finally {
      viewport.restore()
    }
  })

  it('reads the genes, plots and link from the expression matrix chosen under Gene selection', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/matrices.h5ad'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(h5adUrl)}&genes=Sst&matrix=raw&cellColor=gene-expression&panel=cells%2Cplots`,
    )
    const cellIds = ['cell-a', 'cell-b', 'cell-c', 'cell-d']
    // X has Actb and Gad1; raw has Sst too.
    const genesOf = (matrix: string | undefined) =>
      matrix === '/raw/X' ? ['Actb', 'Gad1', 'Sst'] : ['Actb', 'Gad1']
    const h5adDataset = {
      overview: vi.fn(async () =>
        cellIds.map((cellId, index) => ({
          cellId,
          position: { x: micrometers(index * 10), y: micrometers(index * 10) },
          transcriptCount: 0,
        })),
      ),
      genePanel: vi.fn(async () => genesOf(undefined)),
      expressionMatrices: vi.fn(async () => ['/X', '/raw/X']),
      expressionGenes: vi.fn(async (matrix: string) => ({
        genes: genesOf(matrix),
        aliases: new Map<string, string>(),
      })),
      geneExpression: vi.fn(
        async (
          _bbox: unknown,
          genes: readonly string[],
          options: { readonly matrix?: string },
        ) => ({
          elements: [],
          genes: genes.filter((gene) => genesOf(options.matrix).includes(gene)),
          population: 'all' as const,
          maxCount: 0,
        }),
      ),
      annotationGroups: vi.fn(async () => [
        { id: 'analysis:type', label: 'type', groupingName: 'type', groupCount: 2 },
      ]),
      annotations: vi.fn(async () => [
        { id: 'analysis:type:a', label: 'type: A', cellIds: ['cell-a', 'cell-b'] },
        { id: 'analysis:type:b', label: 'type: B', cellIds: ['cell-c', 'cell-d'] },
      ]),
      embeddingOptions: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => []),
      cells: vi.fn(async () => []),
      matrix: vi.fn(async () => ({ geneNames: [], cells: new Map() })),
      geneValuesRowIds: vi.fn(async () => cellIds),
      estimateGeneValuesRead: vi.fn(async () => ({ kind: 'read' as const, bytes: 0 })),
      geneValues: vi.fn(async (genes: readonly string[]) =>
        genes.map((gene) => ({
          gene,
          rows: new Uint32Array([0, 2, 3]),
          values: new Float32Array([1, 3, 7]),
        })),
      ),
    }

    try {
      render(
        <TestApp
          detectSpatialDataset={vi.fn(async () => ({
            platform: 'h5ad' as const,
            baseUrl: h5adUrl,
            h5adUrl,
            checked: [],
          }))}
          getSpatialDataset={createSpatialDatasetLoaderMock(h5adDataset)}
        />,
      )

      // The link's matrix is opened at load, with its own genes, and nothing
      // else is read from it before.
      const matrix = await screen.findByLabelText('Matrix')
      await waitFor(() => {
        expect(matrix).toHaveValue('/raw/X')
      })
      expect(
        within(matrix as HTMLElement)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual(['/X', '/raw/X'])
      expect(h5adDataset.expressionGenes).toHaveBeenCalledTimes(1)

      // The plot reads Sst from raw, and says so in its values' name.
      const plots = await screen.findByRole('region', { name: 'Plots' })
      expect(
        await within(plots).findByRole('img', {
          name: /^Dot plot of Sst across 2 groups of type/,
        }),
      ).toBeInTheDocument()
      expect(h5adDataset.geneValues).toHaveBeenLastCalledWith(['Sst'], {
        signal: expect.any(AbortSignal) as AbortSignal,
        matrix: '/raw/X',
      })
      expect(within(plots).getAllByText(/\/raw\/X/).length).toBeGreaterThan(0)

      // So do the cell colours, once the view reports.
      await waitFor(() => {
        expect(h5adDataset.geneExpression).toHaveBeenCalledWith(
          expect.anything(),
          ['Sst'],
          expect.objectContaining({ matrix: '/raw/X' }),
        )
      })
      await waitFor(() => {
        expect(window.location.hash).toContain('matrix=raw')
      })

      // X has no Sst: said so, and the link goes back to the default.
      fireEvent.change(matrix, { target: { value: '/X' } })
      await waitFor(() => {
        expect(matrix).toHaveValue('/X')
      })
      expect(await screen.findByText('Not in /X, so not read: Sst')).toBeInTheDocument()
      await waitFor(() => {
        expect(window.location.hash).not.toContain('matrix=')
      })
      await waitFor(() => {
        expect(h5adDataset.geneValues).toHaveBeenLastCalledWith(['Sst'], {
          signal: expect.any(AbortSignal) as AbortSignal,
        })
      })
      expect(h5adDataset.expressionGenes).toHaveBeenLastCalledWith(
        '/X',
        expect.anything(),
      )
    } finally {
      viewport.restore()
    }
  })

  it("reads a selected cell's genes from the chosen expression matrix, and names it", async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/matrices.h5ad'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(h5adUrl)}&matrix=layers%2Fcounts`,
    )
    const h5adDataset = {
      overview: vi.fn(async () => [
        {
          cellId: 'cell-a',
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 0,
        },
      ]),
      genePanel: vi.fn(async () => ['Actb', 'Gad1']),
      expressionMatrices: vi.fn(async () => ['/X', '/layers/counts']),
      expressionGenes: vi.fn(async () => ({
        genes: ['Actb', 'Gad1'],
        aliases: new Map<string, string>(),
      })),
      annotationGroups: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => []),
      embeddingOptions: vi.fn(async () => []),
      matrix: vi.fn(async () => ({
        geneNames: ['Actb', 'Gad1'],
        cells: new Map([['cell-a', { geneNames: ['Actb', 'Gad1'], counts: [70, 30] }]]),
      })),
    }

    try {
      render(
        <TestApp
          detectSpatialDataset={vi.fn(async () => ({
            platform: 'h5ad' as const,
            baseUrl: h5adUrl,
            h5adUrl,
            checked: [],
          }))}
          getSpatialDataset={createSpatialDatasetLoaderMock(h5adDataset)}
        />,
      )
      const matrix = await screen.findByLabelText('Matrix')
      await waitFor(() => {
        expect(matrix).toHaveValue('/layers/counts')
      })
      fireEvent.click(screen.getByTestId('deck-layer-cells-overview-scatter'))
      openControls('cell-card')

      const cellInfoSection = screen.getByRole('region', { name: 'Cell' })
      await waitFor(() => {
        expect(h5adDataset.matrix).toHaveBeenCalledWith(['cell-a'], {
          matrix: '/layers/counts',
          signal: expect.any(AbortSignal),
        })
      })
      // Whole numbers: the path says what they are, not "counts".
      expect(
        await within(cellInfoSection).findByText('100 in /layers/counts'),
      ).toBeInTheDocument()

      // Another matrix reads the cell again.
      fireEvent.change(matrix, { target: { value: '/X' } })
      await waitFor(() => {
        expect(h5adDataset.matrix).toHaveBeenLastCalledWith(['cell-a'], {
          signal: expect.any(AbortSignal),
        })
      })
      expect(await within(cellInfoSection).findByText('100 in /X')).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('finds cells by their classes and values, and saves them as a class (plan 23)', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/query.h5ad'
    const query = 'set:dataset-set:analysis:cell-type|in|analysis:cell-type:b'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(h5adUrl)}&panel=cells%2Cquery&query=${encodeURIComponent(query)}`,
    )
    const detectSpatialDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))
    const cellIds = ['cell-a', 'cell-b', 'cell-c', 'cell-d']
    const cellTypes: readonly Annotation<string>[] = [
      {
        id: 'analysis:cell-type:t',
        label: 'cell_type: T cell',
        cellIds: ['cell-a', 'cell-b'],
      },
      {
        id: 'analysis:cell-type:b',
        label: 'cell_type: B cell',
        cellIds: ['cell-c', 'cell-d'],
      },
    ]
    const h5adDataset = {
      overview: vi.fn(async () =>
        cellIds.map((cellId, index) => ({
          cellId,
          position: { x: micrometers(index * 10), y: micrometers(index * 10) },
          transcriptCount: 0,
        })),
      ),
      genePanel: vi.fn(async () => ['Actb']),
      geneExpression: vi.fn(async (_bbox: unknown, genes: readonly string[]) => ({
        elements: [],
        genes,
        maxCount: 0,
      })),
      annotationGroups: vi.fn(async () => [
        {
          id: 'analysis:cell-type',
          label: 'cell_type',
          groupingName: 'cell_type',
          groupCount: 2,
        },
      ]),
      annotations: vi.fn(async () => cellTypes),
      embeddingOptions: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => [
        { id: 'h5ad:score', label: 'score', values: null, cellCount: 4, min: 0, max: 4 },
      ]),
      metadataTrackValues: vi.fn(async () =>
        cellIds.map((cellId, index) => ({ cellId, value: index + 1 })),
      ),
      cells: vi.fn(async () => []),
      matrix: vi.fn(async () => ({ geneNames: [], cells: new Map() })),
    }

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(h5adDataset)}
        />,
      )

      // The link's condition, read from the dataset's set alone.
      const panel = await screen.findByRole('region', { name: 'Cell Query' })
      expect(await within(panel).findByText('2 of 4 cells match')).toBeVisible()
      const table = within(panel).getByRole('table', { name: 'Matching cells' })
      await waitFor(() => {
        expect(
          within(table)
            .getAllByRole('row')
            .slice(1)
            .map((row) => row.textContent),
        ).toEqual(['cell-cB cell', 'cell-dB cell'])
      })
      expect(window.location.hash).not.toContain('groups=')

      // A number condition on a metadata track, at least 4.
      fireEvent.change(within(panel).getByRole('combobox', { name: 'Add condition' }), {
        target: { value: 'track:h5ad:score' },
      })
      fireEvent.click(within(panel).getByRole('button', { name: 'Add' }))
      fireEvent.change(
        await within(panel).findByRole('combobox', { name: 'score: comparison' }),
        { target: { value: 'at-least' } },
      )
      const from = within(panel).getByRole('spinbutton', { name: 'From' })
      fireEvent.change(from, { target: { value: '4' } })
      fireEvent.blur(from)
      expect(await within(panel).findByText('1 of 4 cells match')).toBeVisible()
      await waitFor(() => {
        expect(window.location.hash).toContain(
          `query=${encodeURIComponent(`${query};track:h5ad:score|at-least|4`)}`,
        )
      })

      fireEvent.click(await within(table).findByRole('button', { name: 'cell-d' }))
      await waitFor(() => {
        expect(window.location.hash).toContain('card=cell%3Acell-d')
      })

      fireEvent.click(within(panel).getByRole('button', { name: 'Save As Class' }))
      await waitFor(() => {
        expect(window.location.hash).toContain('cellColor=annotations')
      })
      expect(await screen.findAllByText('Query 1')).not.toHaveLength(0)
    } finally {
      viewport.restore()
    }
  })

  it('plots the selected genes by class, with a selection as its own group (plan 22)', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/plots.h5ad'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(h5adUrl)}&genes=Actb%2CGad1&groups=analysis%3Acell-type&panel=cells%2Cplots`,
    )
    const detectSpatialDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))
    const cellIds = ['cell-a', 'cell-b', 'cell-c', 'cell-d']
    const h5adDataset = {
      overview: vi.fn(async () =>
        cellIds.map((cellId, index) => ({
          cellId,
          position: { x: micrometers(index * 10), y: micrometers(index * 10) },
          transcriptCount: 0,
        })),
      ),
      genePanel: vi.fn(async () => ['Actb', 'Gad1']),
      geneExpression: vi.fn(async (_bbox: unknown, genes: readonly string[]) => ({
        elements: [],
        genes,
        maxCount: 0,
      })),
      annotationGroups: vi.fn(async () => [
        {
          id: 'analysis:cell-type',
          label: 'cell_type',
          groupingName: 'cell_type',
          groupCount: 2,
        },
      ]),
      annotations: vi.fn(async () => [
        {
          id: 'analysis:cell-type:t-cell',
          label: 'cell_type: T cell',
          cellIds: ['cell-a', 'cell-b'],
        },
        {
          id: 'analysis:cell-type:b-cell',
          label: 'cell_type: B cell',
          cellIds: ['cell-c', 'cell-d'],
        },
      ]),
      embeddingOptions: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => []),
      cells: vi.fn(async () =>
        ['cell-a', 'cell-c'].map((id, index) => ({
          id,
          position: { x: micrometers(index * 20), y: micrometers(index * 20) },
        })),
      ),
      matrix: vi.fn(async () => ({ geneNames: [], cells: new Map() })),
      geneValuesRowIds: vi.fn(async () => cellIds),
      estimateGeneValuesRead: vi.fn(async () => ({ kind: 'read' as const, bytes: 0 })),
      geneValues: vi.fn(async (genes: readonly string[]) =>
        genes.map((gene) => ({
          gene,
          rows: new Uint32Array(gene === 'Actb' ? [0, 2, 3] : [1]),
          values: new Float32Array(gene === 'Actb' ? [1, 3, 7] : [2]),
        })),
      ),
    }

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={createSpatialDatasetLoaderMock(h5adDataset)}
        />,
      )

      openControls('diagnostics')
      await screen.findByText(/H5AD ready: 4 cells, 2 genes/)
      const plots = screen.getByRole('region', { name: 'Plots' })
      expect(
        await within(plots).findByRole('img', {
          name: /^Dot plot of Actb and Gad1 across 2 groups of cell_type/,
        }),
      ).toBeInTheDocument()
      expect(within(plots).getByText('2 genes by cell_type')).toBeInTheDocument()
      expect(h5adDataset.geneValues).toHaveBeenCalledTimes(1)

      fireEvent.click(within(plots).getByRole('switch', { name: 'Show numbers' }))
      const table = within(plots).getByRole('table')
      expect(
        within(table)
          .getAllByRole('row')
          .slice(1)
          .map((row) => row.textContent),
      ).toEqual([
        'T cellActb250%0.347',
        'B cellActb2100%1.73',
        'T cellGad1250%0.549',
        'B cellGad120%0',
      ])

      // Closing and opening again reads nothing more, and the link follows.
      // The link this test starts from already names the panel, so the hash
      // must lose it before the reopened panel counts.
      fireEvent.click(within(plots).getByRole('button', { name: 'Close plots' }))
      await waitFor(() => {
        expect(window.location.hash).not.toMatch(/panel=[^&]*plots/)
      })
      openControls('plots')
      expect(screen.getByRole('region', { name: 'Plots' })).toBeVisible()
      expect(h5adDataset.geneValues).toHaveBeenCalledTimes(1)
      await waitFor(() => {
        expect(window.location.hash).toMatch(/panel=[^&]*plots/)
      })

      // A selection is one more group, first, overlapping the classes.
      const roiLayer = document.querySelector('.roi-draw-layer')
      if (!(roiLayer instanceof HTMLElement)) throw new Error('Expected ROI draw layer.')
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
      fireEvent.pointerDown(roiLayer, { clientX: 400, clientY: 400, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 600, clientY: 600, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 600, clientY: 600, pointerId: 1 })

      const reopened = screen.getByRole('region', { name: 'Plots' })
      await waitFor(() => {
        expect(
          within(reopened)
            .getAllByRole('row')
            .slice(1)
            .map((row) => row.textContent),
        ).toContain('ROI 1 (selection)Actb2100%1.04')
      })
      expect(h5adDataset.geneValues).toHaveBeenCalledTimes(1)

      // The violin and the heatmap use the same numbers, and the link keeps
      // the plot.
      fireEvent.change(within(reopened).getByRole('combobox', { name: 'Plot' }), {
        target: { value: 'violin' },
      })
      expect(
        within(reopened).getByRole('columnheader', { name: 'Median log1p(counts)' }),
      ).toBeInTheDocument()
      fireEvent.click(within(reopened).getByRole('switch', { name: 'Show numbers' }))
      expect(
        within(reopened).getByRole('img', {
          name: /^Violin plot of Actb and Gad1 across 3 groups of cell_type/,
        }),
      ).toBeInTheDocument()
      await waitFor(() => {
        expect(window.location.hash).toContain('plot=violin')
      })

      fireEvent.change(within(reopened).getByRole('combobox', { name: 'Plot' }), {
        target: { value: 'heatmap' },
      })
      expect(
        within(reopened).getByRole('img', { name: /^Heatmap of Actb and Gad1/ }),
      ).toBeInTheDocument()
      await waitFor(() => {
        expect(window.location.hash).toContain('plot=heatmap')
      })
      expect(h5adDataset.geneValues).toHaveBeenCalledTimes(1)

      // Group by › Selections: each saved selection is a group of its own.
      fireEvent.change(within(reopened).getByRole('combobox', { name: 'Group by' }), {
        target: { value: 'saved-selections' },
      })
      expect(
        await within(reopened).findByText('2 genes by Selections'),
      ).toBeInTheDocument()
      fireEvent.click(within(reopened).getByRole('switch', { name: 'Show numbers' }))
      // The title changes before the groups' numbers are worked out, which a
      // slow runner shows as "Reading the selected genes…" (CI on PR 452, 456).
      await waitFor(() => {
        expect(
          within(reopened)
            .getAllByRole('row')
            .slice(1)
            .map((row) => row.textContent),
        ).toEqual(['ROI 1Actb2100%1.04', 'ROI 1Gad120%0'])
      })
      expect(h5adDataset.geneValues).toHaveBeenCalledTimes(1)
    } finally {
      viewport.restore()
    }
  })

  it('loads H5AD selected-cell observations and expression from the matrix', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/sample.h5ad'
    const detectSpatialDataset = vi.fn(async () => ({
      platform: 'h5ad' as const,
      baseUrl: h5adUrl,
      h5adUrl,
      checked: [],
    }))
    const h5adDataset = {
      overview: vi.fn(async () => [
        {
          cellId: 'cell-a',
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 0,
          metadata: {
            BARCODE_SAMPLE_CROP: 'TTCTCTCTCACTCCGT-1_WSSS_PLA8810751_1',
            FINAL_ANNOT_INV_TROPH_CORRECTED: 'INV_TROPH',
            N_GENES: 5395,
          },
        },
      ]),
      genePanel: vi.fn(async () => ['Actb', 'Gad1']),
      annotationGroups: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => []),
      embeddingOptions: vi.fn(async () => []),
      matrix: vi.fn(async () => ({
        geneNames: ['Actb', 'Gad1'],
        cells: new Map([['cell-a', { geneNames: ['Actb', 'Gad1'], counts: [7, 3] }]]),
      })),
    }
    const getSpatialDataset = createSpatialDatasetLoaderMock(h5adDataset)

    try {
      render(
        <TestApp
          detectSpatialDataset={detectSpatialDataset}
          getSpatialDataset={getSpatialDataset}
        />,
      )
      openControls('open-dataset')
      fireEvent.change(screen.getByLabelText('Dataset or image URL'), {
        target: { value: h5adUrl },
      })
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('diagnostics')
      await screen.findByText(/H5AD ready: 1 cells, 2 genes/)
      fireEvent.click(screen.getByTestId('deck-layer-cells-overview-scatter'))
      openControls('cell-card')

      const cellInfoSection = screen.getByRole('region', { name: 'Cell' })
      await waitFor(() => {
        // With the cell's signal, so choosing another cell stops the read.
        expect(h5adDataset.matrix).toHaveBeenCalledWith(['cell-a'], {
          signal: expect.any(AbortSignal),
        })
      })

      expect(within(cellInfoSection).getByText('BARCODE_SAMPLE_CROP')).toBeInTheDocument()
      expect(
        within(cellInfoSection).getByText('TTCTCTCTCACTCCGT-1_WSSS_PLA8810751_1'),
      ).toBeInTheDocument()
      expect(
        within(cellInfoSection).getByText('FINAL_ANNOT_INV_TROPH_CORRECTED'),
      ).toBeInTheDocument()
      expect(within(cellInfoSection).getByText('N_GENES')).toBeInTheDocument()
      expect(within(cellInfoSection).queryByText('Cell Area')).not.toBeInTheDocument()
      expect(within(cellInfoSection).queryByText('Eccentricity')).not.toBeInTheDocument()
      expect(within(cellInfoSection).queryByText('Major Axis')).not.toBeInTheDocument()
      expect(within(cellInfoSection).queryByText('Circularity')).not.toBeInTheDocument()

      const expressionList =
        await within(cellInfoSection).findByLabelText('Cell gene expression')
      expect(expressionList).toHaveTextContent('Actb')
      expect(expressionList).toHaveTextContent('Gad1')
      expect(within(cellInfoSection).getByText('10 counts')).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('loads full expression and shape metrics for a selected cell', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(0), y: micrometers(0) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async () => [
        { id: 'annotation:t-cell', label: 'T cells', cellIds: [cellId] },
        { id: 'annotation:other', label: 'Other cells', cellIds: [intToCellId(2, 1)] },
      ],
    )
    const loadAnalysisEmbeddings: ReturnType<typeof vi.fn<AnalysisEmbeddingsLoader>> =
      vi.fn(async () => [
        {
          kind: 'umap',
          label: 'UMAP',
          sourcePath: 'analysis/umap/gene_expression_2_components/projection.csv',
          points: [{ id: cellId, x: 0, y: 0 }],
        },
      ])
    const loadBoundaryElements: ReturnType<typeof vi.fn<BoundaryElementsLoader>> = vi.fn(
      async () => ({
        elements: [
          {
            id: cellId,
            geometry: {
              kind: 'polygon',
              rings: [
                [
                  { x: micrometers(-2), y: micrometers(-2) },
                  { x: micrometers(2), y: micrometers(-2) },
                  { x: micrometers(2), y: micrometers(2) },
                  { x: micrometers(-2), y: micrometers(2) },
                ],
              ],
            },
          },
        ],
      }),
    )
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [
          {
            gene: 'Actb',
            count: 7,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 7,
            percentTotal: 70,
          },
          {
            gene: 'Gad1',
            count: 3,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 3,
            percentTotal: 30,
          },
        ],
        cellCount: 1,
        sampledCellCount: 1,
        totalCount: 10,
        hitCellLimit: false,
      }),
    )
    const loadCellTranscriptDistribution: ReturnType<
      typeof vi.fn<CellTranscriptDistributionLoader>
    > = vi.fn(async () => ({
      bins: [
        { minZ: 0, maxZ: 1, count: 5, percent: 62.5 },
        { minZ: 1, maxZ: 2, count: 3, percent: 37.5 },
      ],
      transcriptCount: 8,
      zCount: 8,
      missingZCount: 0,
      minZ: 0,
      maxZ: 2,
      maxBinCount: 5,
      hitTranscriptLimit: false,
      minQv: 20,
    }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadAnnotations={loadAnnotations}
          loadAnalysisEmbeddings={loadAnalysisEmbeddings}
          loadBoundaryElements={loadBoundaryElements}
          loadRoiGeneStats={loadRoiGeneStats}
          loadCellTranscriptDistribution={loadCellTranscriptDistribution}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('clusters')
      fireEvent.click(await screen.findByRole('button', { name: 'Load Annotations' }))
      expect(await screen.findByLabelText('Loaded annotations')).toHaveTextContent(
        'T cells',
      )

      openControls('embedding')
      fireEvent.click(await screen.findByRole('button', { name: 'Load Embeddings' }))
      const embeddingCanvas = await screen.findByLabelText('UMAP embedding, 1 cells')
      fireEvent.pointerDown(embeddingCanvas, { clientX: 500, clientY: 500 })

      await waitFor(() => {
        expect(loadRoiGeneStats).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          [
            expect.objectContaining({
              id: cellId,
              transcriptCount: 8,
              cellArea: 22,
            }) as unknown as object,
          ],
          expect.objectContaining({
            cellLimit: 1,
            geneLimit: 100_000,
            sampleStrategy: 'head',
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      expect(loadBoundaryElements).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          minX: expect.any(Number) as number,
          maxX: expect.any(Number) as number,
          minY: expect.any(Number) as number,
          maxY: expect.any(Number) as number,
        }) as object,
        expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
      )
      await waitFor(() => {
        expect(loadCellTranscriptDistribution).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          cellId,
          expect.objectContaining({
            limit: 100_000,
            minQv: 20,
            binCount: 16,
            signal: expect.any(AbortSignal) as AbortSignal,
            boundaryPolygon: expect.arrayContaining([
              expect.objectContaining({
                x: micrometers(-2),
                y: micrometers(-2),
              }) as object,
            ]) as object,
          }),
        )
      })

      const expressionList = await screen.findByLabelText('Cell gene expression')
      expect(
        await screen.findByLabelText('Cell transcript z-axis distribution'),
      ).toHaveTextContent('8 z records')
      expect(screen.getByText('Z location (µm)')).toBeInTheDocument()
      expect(expressionList).toHaveTextContent('Actb')
      expect(expressionList).toHaveTextContent('Gad1')
      expect(screen.getByText('10 counts')).toBeInTheDocument()
      expect(screen.getByText('5.3 µm')).toBeInTheDocument()
      expect(screen.getByText('Eccentricity')).toBeInTheDocument()
      expect(screen.getAllByText('0').length).toBeGreaterThan(0)
      const cellInfoSection = screen.getByRole('region', { name: 'Cell' })
      const annotationsTerm = within(cellInfoSection).getByText('Annotations')
      expect(annotationsTerm.nextElementSibling).toHaveTextContent('T cells')
      expect(annotationsTerm.nextElementSibling).not.toHaveTextContent('Other cells')

      fireEvent.click(
        within(cellInfoSection).getByRole('button', { name: 'Clear selected cell' }),
      )

      expect(screen.queryByRole('region', { name: 'Cell' })).not.toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('loads exact expression for the current region when requested', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const overviewCells = Array.from({ length: 6000 }, (_value, index) => ({
      cellId: intToCellId(1, index + 1),
      position: {
        x: micrometers(index % 100),
        y: micrometers(Math.floor(index / 100)),
      },
      transcriptCount: 8,
      cellArea: 22,
    }))
    const loadDatasetOverview = vi.fn(async () => overviewCells)
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadGeneExpression: ReturnType<typeof vi.fn<GeneExpressionLoader>> = vi.fn(
      async () => ({
        elements: [
          {
            id: intToCellId(1, 1),
            position: { x: micrometers(0), y: micrometers(0) },
            count: 8,
          },
        ],
        genes: ['Actb'],
        population: 'all',
        maxCount: 8,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadGeneExpression={loadGeneExpression}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('genes')
      expect(await screen.findByText(/ · 1 gene$/)).toBeInTheDocument()
      // All 6,000 cells are in view, with 8 transcripts each.
      await waitForViewReport('48,000')
      fireEvent.change(screen.getByRole('combobox', { name: 'Expression detail' }), {
        target: { value: 'exact-region' },
      })
      fireEvent.change(screen.getByLabelText('Gene selection'), {
        target: { value: 'Actb' },
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))

      await waitFor(() => {
        expect(loadGeneExpression).toHaveBeenCalled()
      })

      const lastCall = loadGeneExpression.mock.calls.at(-1)
      expect(lastCall?.[2]).toEqual(['Actb'])
      expect(lastCall?.[3]).toEqual(
        expect.objectContaining({
          limit: 6000,
          sampleStride: 1,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
      expect(await screen.findByText('1 cell in view has Actb')).toBeInTheDocument()
      // The gradient's middle is a quarter of the range: colours follow the
      // square root of each score's share.
      expect(screen.getByTitle('Score at the middle of the gradient')).toHaveTextContent(
        /^2$/,
      )
      expect(screen.getByLabelText('Gene scale minimum')).toHaveValue(0)
      expect(screen.getByLabelText('Gene scale maximum')).toHaveValue(8)
    } finally {
      viewport.restore()
    }
  })

  it('loads expression for every slide cell in auto mode', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const overviewCells = Array.from({ length: 50_001 }, (_value, index) => ({
      cellId: intToCellId(1, index + 1),
      position: {
        x: micrometers((index % 250) * 40),
        y: micrometers(Math.floor(index / 250) * 40),
      },
      transcriptCount: 8,
      cellArea: 22,
    }))
    const loadDatasetOverview = vi.fn(async () => overviewCells)
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadGeneExpression: ReturnType<typeof vi.fn<GeneExpressionLoader>> = vi.fn(
      async () => ({
        elements: [],
        genes: ['Actb'],
        population: 'all',
        maxCount: 0,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadGeneExpression={loadGeneExpression}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('genes')
      expect(await screen.findByText(/ · 1 gene$/)).toBeInTheDocument()
      // All 50,001 cells are in view, with 8 transcripts each.
      await waitForViewReport('400,008')
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))

      await waitFor(() => {
        expect(loadGeneExpression).toHaveBeenCalled()
      })

      const lastCall = loadGeneExpression.mock.calls.at(-1)
      expect(lastCall?.[1]).toEqual({
        minX: micrometers(0),
        maxX: micrometers(9_960),
        minY: micrometers(0),
        maxY: micrometers(8_000),
      })
      expect(lastCall?.[2]).toEqual(['Actb'])
      expect(lastCall?.[3]).toEqual(
        expect.objectContaining({
          limit: 50_001,
          sampleStride: 1,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
      expect(await screen.findByText('0 of 50,001 cells have Actb')).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('can request gene expression across all slide cells without sampling', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const overviewCells = Array.from({ length: 50_001 }, (_value, index) => ({
      cellId: intToCellId(1, index + 1),
      position: {
        x: micrometers((index % 250) * 40),
        y: micrometers(Math.floor(index / 250) * 40),
      },
      transcriptCount: 8,
      cellArea: 22,
    }))
    const loadDatasetOverview = vi.fn(async () => overviewCells)
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadGeneExpression: ReturnType<typeof vi.fn<GeneExpressionLoader>> = vi.fn(
      async () => ({
        elements: [],
        genes: ['Actb'],
        population: 'all',
        maxCount: 0,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadGeneExpression={loadGeneExpression}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('genes')
      expect(await screen.findByText(/ · 1 gene$/)).toBeInTheDocument()
      // All 50,001 cells are in view, with 8 transcripts each.
      await waitForViewReport('400,008')
      fireEvent.change(screen.getByRole('combobox', { name: 'Expression detail' }), {
        target: { value: 'all-cells' },
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))

      await waitFor(() => {
        expect(loadGeneExpression).toHaveBeenCalled()
      })

      const lastCall = loadGeneExpression.mock.calls.at(-1)
      expect(lastCall?.[1]).toEqual({
        minX: micrometers(0),
        maxX: micrometers(9_960),
        minY: micrometers(0),
        maxY: micrometers(8_000),
      })
      expect(lastCall?.[2]).toEqual(['Actb'])
      expect(lastCall?.[3]).toEqual(
        expect.objectContaining({
          limit: 50_001,
          sampleStride: 1,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
      expect(await screen.findByText('0 of 50,001 cells have Actb')).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('loads overview cells without morphology image when the option is disabled', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadMorphologyImage = vi.fn(async () => ({
      url: `${DEMO_DATASET_URL}/morphology_focus/morphology_focus_0000.ome.tif`,
      loader: {} as TiffPyramidLoader,
      channels: [],
      channelLoaders: [],
    }))
    const loadGenePanel = vi.fn(async () => [])

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadMorphologyImage={loadMorphologyImage}
        loadGenePanel={loadGenePanel}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Morphology image' }))
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    await waitFor(() => {
      expect(loadDatasetOverview).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          includeCellIds: true,
          limit: null,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    await waitFor(() => {
      expect(warmDatasetForRoi).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    expect(loadMorphologyImage).not.toHaveBeenCalled()
    expect(loadGenePanel).toHaveBeenCalledWith(
      DEMO_DATASET_URL,
      expect.objectContaining({
        signal: expect.any(AbortSignal) as AbortSignal,
      }),
    )
  })

  it('finishes the lazy transcript capability check when the Transcripts tab opens', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: false,
    }))

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        loadTranscriptCapabilities={loadTranscriptCapabilities}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    openControls('transcripts')

    await waitFor(() => {
      expect(loadTranscriptCapabilities).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    expect(await screen.findByText('Exact only')).toBeInTheDocument()
    expect(
      screen.queryByText('Checking transcript outputs for this dataset.'),
    ).not.toBeInTheDocument()
  })

  it('adds transcript feature filters from the transcript search control', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1', 'Gad2'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: false,
    }))

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        loadTranscriptCapabilities={loadTranscriptCapabilities}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
    openControls('transcripts')

    const featureSearchInput = screen.getByLabelText('Feature search')
    await waitFor(() => {
      expect(featureSearchInput).toBeEnabled()
    })
    fireEvent.change(featureSearchInput, { target: { value: 'gad' } })
    const transcriptSection = screen.getByRole('region', { name: /^Transcripts/ })
    fireEvent.click(
      await within(transcriptSection).findByRole('button', { name: 'Gad1' }),
    )

    expect(screen.getByRole('combobox', { name: 'Feature filter' })).toHaveValue(
      'selected',
    )
    expect(screen.getByLabelText('Transcript selected features')).toHaveTextContent(
      'Gad1',
    )
    expect(
      within(transcriptSection).queryByRole('button', { name: 'Gad2' }),
    ).not.toBeInTheDocument()
  })

  it('requires an explicit load action for near-budget exact transcript viewports', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 80_000,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: false,
    }))
    const loadTranscriptViewport: ReturnType<typeof vi.fn<TranscriptViewportLoader>> =
      vi.fn(async () => ({
        points: [],
        groups: [],
        hitPointLimit: false,
      }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptViewport={loadTranscriptViewport}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Exact only')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      expect(
        await screen.findByText(
          /Exact transcript viewport is near the 100,000 point budget/,
        ),
      ).toBeInTheDocument()
      expect(loadTranscriptViewport).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Load exact viewport' }))

      await waitFor(
        () => {
          expect(loadTranscriptViewport).toHaveBeenCalledWith(
            DEMO_DATASET_URL,
            expect.any(Object),
            expect.objectContaining({
              pointLimit: 100_000,
            }),
          )
        },
        { timeout: 3_000 },
      )
    } finally {
      viewport.restore()
    }
  })

  it('renders density squares when native transcript LOD planning is selected', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
      {
        cellId: intToCellId(1, 2),
        position: { x: micrometers(40), y: micrometers(60) },
        transcriptCount: 12,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: true,
    }))
    const loadTranscriptAggregates: ReturnType<typeof vi.fn<TranscriptAggregateLoader>> =
      vi.fn(async () => ({
        source: 'native-zarr',
        selectedFeatureNames: [],
        level: {
          level: 2,
          gridSizeMicrometers: 1_000,
          gridKeys: ['0,0'],
          transcriptCounts: [20],
        },
        scaleMax: 100,
        bins: [
          {
            id: 'native-zarr-grid:2:0:0',
            source: 'native-zarr',
            level: 2,
            binX: 0,
            binY: 0,
            position: { x: micrometers(500), y: micrometers(500) },
            radiusMicrometers: 420,
            binSizeMicrometers: 1_000,
            count: 20,
          },
        ],
      }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptAggregates={loadTranscriptAggregates}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Native LOD + exact')).toBeInTheDocument()
      // The density plan needs the view, which the viewer reports 180 ms after
      // fitting it; until then the meter counts no transcripts.
      await waitFor(() => {
        expect(screen.getByRole('meter', { name: 'Exact points' })).toHaveAttribute(
          'aria-valuetext',
          '20 of 100,000 points',
        )
      })

      fireEvent.change(screen.getByRole('combobox', { name: 'Feature filter' }), {
        target: { value: 'all' },
      })
      fireEvent.change(screen.getByRole('combobox', { name: 'Detail' }), {
        target: { value: 'density' },
      })
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      // The status follows the native density read.
      await waitFor(() => {
        expect(loadTranscriptAggregates).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.any(Object),
          expect.objectContaining({
            mode: 'density',
            featureNames: [],
            maxBins: 1_500,
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      expect(
        await screen.findByText(/Showing native all-transcript density squares/),
      ).toBeInTheDocument()
      const densityScale = screen.getByLabelText(
        'Transcript density color scale from 0 to 100 transcripts per square.',
      )
      expect(within(densityScale).getByText('0')).toBeInTheDocument()
      expect(within(densityScale).getByText('25')).toBeInTheDocument()
      expect(within(densityScale).getByText('100')).toBeInTheDocument()
      expect(screen.getByText('Native')).toBeInTheDocument()
      expect(screen.getAllByText(/^[1-9][0-9]* squares$/).length).toBeGreaterThan(0)
    } finally {
      viewport.restore()
    }
  })

  it('shows selected-gene transcript Density and names the genes in the legend', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'CD74'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: true,
    }))
    const loadTranscriptAggregates: ReturnType<typeof vi.fn<TranscriptAggregateLoader>> =
      vi.fn(async () => ({
        source: 'native-zarr',
        selectedFeatureNames: ['Actb', 'CD74'],
        visibleTranscriptCount: 13,
        level: {
          level: 0,
          gridSizeMicrometers: 40,
          gridKeys: ['1,1'],
          transcriptCounts: [13],
        },
        scaleMax: 100,
        bins: [
          {
            id: 'native-zarr-density:0:1:1',
            source: 'native-zarr',
            glyphType: 'density',
            level: 0,
            binX: 1,
            binY: 1,
            position: { x: micrometers(60), y: micrometers(60) },
            radiusMicrometers: 16,
            binSizeMicrometers: 40,
            count: 13,
            selectedGeneCount: 13,
            topFeatures: [
              { featureName: 'Actb', count: 9 },
              { featureName: 'CD74', count: 4 },
            ],
          },
        ],
      }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptAggregates={loadTranscriptAggregates}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('genes')
      expect(await screen.findByText(/ · 2 genes$/)).toBeInTheDocument()
      fireEvent.change(screen.getByLabelText('Gene selection'), {
        target: { value: 'act' },
      })
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))
      fireEvent.change(screen.getByLabelText('Gene selection'), {
        target: { value: 'cd' },
      })
      fireEvent.click(await screen.findByRole('button', { name: 'CD74' }))

      openControls('transcripts')
      expect(await screen.findByText('Native LOD + exact')).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: 'Bins' })).not.toBeInTheDocument()

      fireEvent.change(screen.getByRole('combobox', { name: 'Detail' }), {
        target: { value: 'density' },
      })
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      expect(
        await screen.findByText(/Showing native 2 selected-feature density squares/),
      ).toBeInTheDocument()
      expect(
        screen.getByText('Actb and CD74 transcripts per 40 µm bin'),
      ).toBeInTheDocument()
      expect(screen.getAllByText(/^[1-9][0-9]* squares$/).length).toBeGreaterThan(0)
      expect(loadTranscriptAggregates).toHaveBeenLastCalledWith(
        DEMO_DATASET_URL,
        expect.any(Object),
        expect.objectContaining({
          mode: 'density',
          featureNames: ['Actb', 'CD74'],
          maxBins: 1_500,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    } finally {
      viewport.restore()
    }
  })

  it('uses density squares in Auto when the transcript estimate exceeds budget', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 200_000,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: true,
    }))
    const loadTranscriptViewport: ReturnType<typeof vi.fn<TranscriptViewportLoader>> =
      vi.fn(() => pendingPromise())
    const loadTranscriptAggregates: ReturnType<typeof vi.fn<TranscriptAggregateLoader>> =
      vi.fn(async () => ({
        source: 'native-zarr',
        selectedFeatureNames: [],
        level: {
          level: 2,
          gridSizeMicrometers: 1_000,
          gridKeys: ['0,0'],
          transcriptCounts: [200_000],
        },
        scaleMax: 100,
        bins: [
          {
            id: 'native-zarr-grid:2:0:0',
            source: 'native-zarr',
            level: 2,
            binX: 0,
            binY: 0,
            position: { x: micrometers(500), y: micrometers(500) },
            radiusMicrometers: 420,
            binSizeMicrometers: 1_000,
            count: 200_000,
          },
        ],
      }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptAggregates={loadTranscriptAggregates}
          loadTranscriptViewport={loadTranscriptViewport}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Native LOD + exact')).toBeInTheDocument()
      expect(screen.getByRole('combobox', { name: 'Feature filter' })).toHaveValue('all')

      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      expect(
        await screen.findByText(/Showing native all-transcript density squares/),
      ).toBeInTheDocument()
      expect(screen.getAllByText(/^[1-9][0-9]* squares$/).length).toBeGreaterThan(0)
      expect(loadTranscriptAggregates).toHaveBeenCalled()
      expect(loadTranscriptViewport).not.toHaveBeenCalled()
    } finally {
      viewport.restore()
    }
  })

  it('switches Auto to exact transcripts when the estimate is inside budget', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: true,
    }))
    const loadTranscriptAggregates: ReturnType<typeof vi.fn<TranscriptAggregateLoader>> =
      vi.fn(async () => ({
        source: 'native-zarr',
        selectedFeatureNames: [],
        level: {
          level: 2,
          gridSizeMicrometers: 1_000,
          gridKeys: ['0,0'],
          transcriptCounts: [8],
        },
        scaleMax: 100,
        bins: [],
      }))
    const loadTranscriptViewport: ReturnType<typeof vi.fn<TranscriptViewportLoader>> =
      vi.fn(async () => ({
        points: [
          {
            id: 'F1:101',
            transcriptId: '101',
            cellId: null,
            cellAssignment: 'unavailable',
            featureName: 'Actb',
            fovName: 'F1',
            position: { x: micrometers(10), y: micrometers(20) },
            qv: 37,
            isGene: true,
          },
        ],
        groups: [],
        hitPointLimit: false,
      }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptAggregates={loadTranscriptAggregates}
          loadTranscriptViewport={loadTranscriptViewport}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Native LOD + exact')).toBeInTheDocument()
      // The exact load needs the view, which the viewer reports 180 ms after
      // fitting it; until then the meter counts no transcripts.
      await waitForViewReport('8')

      fireEvent.change(screen.getByRole('combobox', { name: 'Feature filter' }), {
        target: { value: 'all' },
      })
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      await waitFor(() => {
        expect(loadTranscriptViewport).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.any(Object),
          expect.objectContaining({
            pointLimit: 100_000,
            featureNames: [],
          }),
        )
      })
      expect(loadTranscriptAggregates).not.toHaveBeenCalled()
      expect(
        await screen.findByRole('button', { name: /^Transcripts.* · points/ }),
      ).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('switches Auto on the transcripts.zarr.zip grid counts once they are read', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    // The cell in view holds 8 transcripts, which alone would load exact points.
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    // Two 10 µm tiles inside the view hold 120,000 transcripts; the tile
    // outside it is not counted.
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: true,
      nativeZarrGridCounts: {
        level: 0,
        tileSizeMicrometers: 10,
        gridKeys: ['0,0', '1,1', '10,10'],
        transcriptCounts: [60_000, 60_000, 1_000_000],
      },
    }))
    const loadTranscriptAggregates: ReturnType<typeof vi.fn<TranscriptAggregateLoader>> =
      vi.fn(async () => ({
        source: 'native-zarr',
        selectedFeatureNames: [],
        level: { level: 0, gridSizeMicrometers: 10, gridKeys: [], transcriptCounts: [] },
        scaleMax: 60_000,
        bins: [],
      }))
    const loadTranscriptViewport: ReturnType<typeof vi.fn<TranscriptViewportLoader>> =
      vi.fn(() => pendingPromise())

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptAggregates={loadTranscriptAggregates}
          loadTranscriptViewport={loadTranscriptViewport}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Native LOD + exact')).toBeInTheDocument()
      expect(screen.getByRole('combobox', { name: 'Feature filter' })).toHaveValue('all')

      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      expect(
        await screen.findByText(/Showing native all-transcript density squares/),
      ).toBeInTheDocument()
      expect(screen.getByRole('meter', { name: 'Exact points' })).toHaveAttribute(
        'aria-valuetext',
        '120,000 of 100,000 points',
      )
      expect(loadTranscriptAggregates).toHaveBeenCalled()
      expect(loadTranscriptViewport).not.toHaveBeenCalled()
    } finally {
      viewport.restore()
    }
  })

  it('says when exact transcript loading is slow and shows the points once they arrive', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: false,
    }))
    const exactResult = deferredPromise<Awaited<ReturnType<TranscriptViewportLoader>>>()
    const loadTranscriptViewport: ReturnType<typeof vi.fn<TranscriptViewportLoader>> =
      vi.fn(() => exactResult.promise)

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptViewport={loadTranscriptViewport}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Exact only')).toBeInTheDocument()
      await waitFor(() => {
        expect(screen.getByText('8 of 100,000 points')).toBeInTheDocument()
      })

      vi.useFakeTimers()
      fireEvent.click(screen.getByRole('button', { name: 'Edit Max' }))
      fireEvent.change(screen.getByRole('spinbutton', { name: 'Exact budget' }), {
        target: { value: '75000' },
      })
      fireEvent.keyDown(screen.getByRole('spinbutton', { name: 'Exact budget' }), {
        key: 'Enter',
      })
      fireEvent.change(screen.getByRole('combobox', { name: 'Feature filter' }), {
        target: { value: 'all' },
      })
      fireEvent.change(screen.getByRole('combobox', { name: 'Detail' }), {
        target: { value: 'exact' },
      })
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      await act(async () => {
        await vi.advanceTimersByTimeAsync(220)
      })
      expect(loadTranscriptViewport).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.any(Object),
        expect.objectContaining({
          pointLimit: 75_000,
        }),
      )

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000)
      })

      expect(
        screen.getByText(/Exact transcripts are still loading after 12 seconds/),
      ).toBeInTheDocument()
      // The load keeps going and stays in the loading list, where it can be
      // cancelled.
      expect(
        screen.getByRole('button', { name: /^Transcripts.* · loading/ }),
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'Cancel loading transcripts' }),
      ).toBeInTheDocument()
      const exactOptions = loadTranscriptViewport.mock.calls[0]?.[2]
      expect(exactOptions?.signal?.aborted).toBe(false)

      await act(async () => {
        exactResult.resolve({
          points: [
            {
              id: 'F1:101',
              transcriptId: '101',
              cellId: null,
              cellAssignment: 'unavailable',
              featureName: 'Actb',
              fovName: 'F1',
              position: { x: micrometers(10), y: micrometers(20) },
              qv: 37,
              isGene: true,
            },
          ],
          groups: [],
          hitPointLimit: false,
        })
        await vi.advanceTimersByTimeAsync(0)
      })

      expect(screen.getByTestId('deck-layer-transcript-exact-points')).toHaveAttribute(
        'data-count',
        '1',
      )
      expect(
        screen.queryByText(/Exact transcripts are still loading/),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: 'Cancel loading transcripts' }),
      ).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
      viewport.restore()
    }
  })

  it('keeps the previous exact transcript layer visible while panning loads the next viewport', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadTranscriptCapabilities: ReturnType<
      typeof vi.fn<TranscriptCapabilitiesLoader>
    > = vi.fn(async () => ({
      rawParquet: true,
      nativeZarr: false,
    }))
    const loadTranscriptViewport: ReturnType<typeof vi.fn<TranscriptViewportLoader>> = vi
      .fn()
      .mockResolvedValueOnce({
        points: [
          {
            id: 't1',
            cellId: intToCellId(1, 1),
            featureName: 'Actb',
            fovName: 'AA1',
            position: { x: micrometers(10), y: micrometers(20) },
            qv: 35,
            isGene: true,
          },
        ],
        groups: [],
        hitPointLimit: false,
      })
      .mockReturnValueOnce(pendingPromise())

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadTranscriptCapabilities={loadTranscriptCapabilities}
          loadTranscriptViewport={loadTranscriptViewport}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      expect(await screen.findByTestId('deckgl')).toBeInTheDocument()
      openControls('transcripts')
      expect(await screen.findByText('Exact only')).toBeInTheDocument()
      await waitFor(() => {
        expect(screen.getByText('8 of 100,000 points')).toBeInTheDocument()
      })

      vi.useFakeTimers()
      fireEvent.change(screen.getByRole('combobox', { name: 'Feature filter' }), {
        target: { value: 'all' },
      })
      fireEvent.change(screen.getByRole('combobox', { name: 'Detail' }), {
        target: { value: 'exact' },
      })
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show transcripts' }))

      await act(async () => {
        await vi.advanceTimersByTimeAsync(220)
        await Promise.resolve()
      })
      expect(loadTranscriptViewport).toHaveBeenCalledTimes(1)
      await act(async () => {
        await Promise.resolve()
      })
      expect(
        screen.getByRole('button', { name: /^Transcripts.* · points/ }),
      ).toBeInTheDocument()
      expect(screen.getByTestId('deck-layer-transcript-exact-points')).toHaveAttribute(
        'data-count',
        '1',
      )

      fireEvent.keyDown(screen.getByRole('img', { name: 'Spatial viewer canvas area' }), {
        key: 'ArrowRight',
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(180)
        await Promise.resolve()
      })

      expect(
        screen.getByRole('button', { name: /^Transcripts.* · loading/ }),
      ).toBeInTheDocument()
      expect(screen.getByTestId('deck-layer-transcript-exact-points')).toHaveAttribute(
        'data-count',
        '1',
      )
    } finally {
      vi.useRealTimers()
      viewport.restore()
    }
  })

  it('loads morphology image by default', async () => {
    const dapiChannel = {
      id: 'Channel:0',
      index: 0,
      name: 'DAPI',
      color: [88, 144, 255] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'morphology_focus_0000.ome.tif',
    }
    const boundaryChannel = {
      id: 'Channel:1',
      index: 1,
      name: 'Boundary',
      color: [32, 166, 122] as const,
      contrast: { min: 0, max: 65_535 },
      fileName: 'morphology_focus_0001.ome.tif',
    }
    const dapiLoader = {} as TiffPyramidLoader
    const boundaryLoader = {} as TiffPyramidLoader
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadMorphologyImage = vi.fn(async () => ({
      url: `${DEMO_DATASET_URL}/morphology_focus/morphology_focus_0000.ome.tif`,
      loader: dapiLoader,
      channels: [dapiChannel, boundaryChannel],
      channelLoaders: [
        { info: dapiChannel, loader: dapiLoader },
        { info: boundaryChannel, loader: boundaryLoader },
      ],
    }))
    const loadGenePanel = vi.fn(async () => [])
    const computeAutoChannelContrast = vi.fn(async () => ({
      min: 12,
      max: 345,
      histogram: {
        bins: Array.from({ length: 32 }, (_value, index) => index + 1),
        maxCount: 32,
        min: 12,
        max: 345,
        sampleCount: 528,
      },
    }))

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadMorphologyImage={loadMorphologyImage}
        loadGenePanel={loadGenePanel}
        computeAutoChannelContrast={computeAutoChannelContrast}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    await waitFor(() => {
      expect(loadDatasetOverview).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          includeCellIds: true,
          limit: null,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    await waitFor(() => {
      expect(loadMorphologyImage).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    openControls('image')
    expect(await screen.findByRole('checkbox', { name: 'DAPI' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Boundary' })).not.toBeChecked()
    expect(screen.getByLabelText('DAPI color')).toHaveValue('#5890ff')

    await waitFor(() => {
      expect(computeAutoChannelContrast).toHaveBeenCalledWith(
        { info: dapiChannel, loader: dapiLoader },
        expect.objectContaining({
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    expect(computeAutoChannelContrast).toHaveBeenCalledWith(
      { info: boundaryChannel, loader: boundaryLoader },
      expect.objectContaining({
        signal: expect.any(AbortSignal) as AbortSignal,
      }),
    )
    expect(screen.getByLabelText('DAPI minimum')).toHaveValue(12)
    expect(screen.getByLabelText('DAPI maximum')).toHaveValue(345)
    expect(screen.getByLabelText(/^DAPI histogram/)).toBeInTheDocument()
    expect(screen.getByLabelText('Boundary minimum')).toHaveValue(12)
    expect(screen.getByLabelText('Boundary maximum')).toHaveValue(345)

    fireEvent.click(screen.getByRole('checkbox', { name: 'Boundary' }))

    expect(screen.getByRole('checkbox', { name: 'Boundary' })).toBeChecked()
    expect(screen.getByTestId('deckgl')).toBeInTheDocument()
  })

  it('surfaces structured dataset load errors', async () => {
    const loadDatasetOverview = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const loadGenePanel = vi.fn(async () => [])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('diagnostics')
    const alert = await screen.findByRole('alert', { name: 'Load issues' })

    expect(alert).toHaveTextContent('Dataset overview')
    expect(alert).toHaveTextContent('Network request failed')
    expect(alert).toHaveTextContent('Check dataset URL, CORS, and network access.')
  })

  it('surfaces cells.parquet decode failures with parquet-specific guidance', async () => {
    const loadDatasetOverview = vi.fn(async () => {
      throw new RangeError('Offset is outside the bounds of the DataView')
    })
    const loadGenePanel = vi.fn(async () => [])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('diagnostics')
    const alert = await screen.findByRole('alert', { name: 'Load issues' })

    expect(alert).toHaveTextContent('Dataset overview')
    expect(alert).toHaveTextContent('cells.parquet decode failed')
    expect(alert).toHaveTextContent(
      'The overview cells.parquet file was reachable, but the browser Parquet reader could not decode it',
    )
    expect(alert).toHaveTextContent(
      'Rewrite cells.parquet with a browser-compatible Parquet encoding',
    )
  })

  it('surfaces Safari cells.parquet out-of-bounds failures with parquet-specific guidance', async () => {
    const loadDatasetOverview = vi.fn(async () => {
      throw new RangeError('Out of bounds access')
    })
    const loadGenePanel = vi.fn(async () => [])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('diagnostics')
    const alert = await screen.findByRole('alert', { name: 'Load issues' })

    expect(alert).toHaveTextContent('Dataset overview')
    expect(alert).toHaveTextContent('cells.parquet decode failed')
    expect(alert).toHaveTextContent(
      'The overview cells.parquet file was reachable, but the browser Parquet reader could not decode it',
    )
    expect(alert).toHaveTextContent(
      'Rewrite cells.parquet with a browser-compatible Parquet encoding',
    )
  })

  it('surfaces structured gene panel errors without failing the overview', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => {
      throw new Error('Unable to load gene_panel.json: HTTP 404.')
    })

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('diagnostics')
    const alert = await screen.findByRole('alert', { name: 'Load issues' })

    expect(alert).toHaveTextContent('Gene panel')
    expect(alert).toHaveTextContent('HTTP 404 response')
    expect(alert).toHaveTextContent('Check the dataset URL and object permissions.')
  })

  it('requests all overview cells by default with cell IDs', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    await waitFor(() => {
      expect(loadDatasetOverview).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          includeCellIds: true,
          limit: null,
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
  })

  it('loads gene options and lets the user select genes', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1', 'Slc17a7'])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('genes')
    expect(await screen.findByText(/ · 3 genes$/)).toBeInTheDocument()
    await waitFor(() => {
      expect(document.title).toMatch(/^[^·]+ · Spatial Omics Explorer$/)
    })

    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'gad' },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Gad1' }))

    expect(screen.getByLabelText('Selected genes')).toHaveTextContent('Gad1')
    // The pick clears the search, and searching for it again says why it is
    // not listed.
    expect(screen.getByLabelText('Gene selection')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'GAD1' },
    })
    expect(screen.getByText('Gad1 is already selected')).toBeInTheDocument()
  })

  it('names the cells a z-score compares with in the legend', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const cellId = intToCellId(1, 1)
    const position = { x: micrometers(10), y: micrometers(20) }
    const loadDatasetOverview = vi.fn(async () => [
      { cellId, position, transcriptCount: 8, cellArea: 22 },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1'])
    const loadGeneExpression = vi.fn<GeneExpressionLoader>(
      async (_url, _bbox, genes) => ({
        elements: [{ id: cellId, position, count: 3 }],
        genes,
        population: 'all',
        cellCount: 1,
        maxCount: 3,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadGeneExpression={loadGeneExpression}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))
      openControls('genes')
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))
      fireEvent.click(screen.getByRole('button', { name: 'Gad1' }))
      fireEvent.change(screen.getByRole('combobox', { name: 'Combine genes' }), {
        target: { value: 'z-score' },
      })

      // A dataset this small is read whole, so every cell is compared with.
      const legend = screen.getByRole('region', { name: 'Legend' })
      expect(
        await within(legend).findByText(
          'Mean z-score of 2 genes per cell, relative to all cells',
        ),
      ).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('colours cells by one mode at a time, so clusters show while a gene is selected', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb'])
    const loadGeneExpression: ReturnType<typeof vi.fn<GeneExpressionLoader>> = vi.fn(
      async () => ({
        elements: [
          {
            id: cellId,
            position: { x: micrometers(10), y: micrometers(20) },
            count: 8,
          },
        ],
        genes: ['Actb'],
        population: 'all',
        maxCount: 8,
      }),
    )
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        {
          id: 'analysis:0',
          label: 'graphclust',
          groupingName: 'gene_expression_graphclust',
          groupCount: 1,
        },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async () => [
        { id: 'analysis:0:0', label: 'graphclust: Cluster 1', cellIds: [cellId] },
      ],
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadGeneExpression={loadGeneExpression}
          loadAnnotationGroups={loadAnnotationGroups}
          loadAnnotations={loadAnnotations}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('genes')
      fireEvent.click(await screen.findByRole('button', { name: 'Actb' }))
      openControls('color-by')
      expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
        'gene-expression',
      )
      expect(
        await screen.findByTestId('deck-layer-gene-expression-scatter'),
      ).toBeVisible()
      expect(
        screen.getByRole('img', { name: /^Actb: from 0 to [0-9.]+$/ }),
      ).toBeInTheDocument()

      openControls('clusters')
      fireEvent.change(await screen.findByRole('combobox', { name: 'Annotation set' }), {
        target: { value: 'analysis:0' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Load Annotations' }))
      expect(await screen.findByLabelText('Loaded annotations')).toHaveTextContent(
        'Cluster 1',
      )

      openControls('color-by')
      expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
        'annotations',
      )
      expect(screen.queryByTestId('deck-layer-gene-expression-scatter')).toBeNull()
      expect(screen.getByLabelText('Selected genes')).toHaveTextContent('Actb')
      // The legend now lists the clusters, and hides one from the map.
      const legend = screen.getByRole('region', { name: 'Legend' })
      expect(within(legend).queryByRole('img')).toBeNull()
      fireEvent.click(within(legend).getByRole('checkbox', { name: 'Cluster 1, 1 cell' }))
      expect(
        within(legend).getByRole('checkbox', { name: 'Cluster 1, 1 cell' }),
      ).not.toBeChecked()

      fireEvent.change(screen.getByRole('combobox', { name: 'Cell color' }), {
        target: { value: 'gene-expression' },
      })
      expect(
        await screen.findByTestId('deck-layer-gene-expression-scatter'),
      ).toBeVisible()

      openControls('genes')
      fireEvent.click(screen.getByRole('button', { name: 'Remove Actb' }))
      openControls('color-by')
      expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
        'annotations',
      )
    } finally {
      viewport.restore()
    }
  })

  it('marks a clicked cell, opens its details, and clears it with Esc', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])

    try {
      render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      fireEvent.click(await screen.findByTestId('deck-layer-cells-overview-scatter'))

      expect(screen.getByRole('region', { name: 'Cell' })).toBeInTheDocument()
      expect(document.querySelector('.viewer-selection-overlay circle')).not.toBeNull()

      fireEvent.keyDown(screen.getByRole('img', { name: 'Spatial viewer canvas area' }), {
        key: 'Escape',
      })
      expect(document.querySelector('.viewer-selection-overlay')).toBeNull()
      expect(screen.queryByRole('region', { name: 'Cell' })).toBeNull()
    } finally {
      viewport.restore()
    }
  })

  it('keeps one tool on at a time and returns to Pan on Esc', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])

    render(<TestApp loadDatasetOverview={loadDatasetOverview} />)
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('selection')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
        'aria-disabled',
        'false',
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
    expect(screen.getByText('Drag to draw a box. Esc cancels.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Measure' }))
    expect(screen.queryByText('Drag to draw a box. Esc cancels.')).toBeNull()
    expect(
      screen.getByText(
        'Click each end or drag to measure; Enter places an end at the centre. Esc stops measuring.',
      ),
    ).toBeInTheDocument()
    openControls('measure')
    expect(screen.getByRole('group', { name: 'Measure unit' })).toBeInTheDocument()

    // The first Esc closes the options; the next leaves the tool.
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Measure unit' })).toBeNull()
    expect(screen.getByText(/Esc stops measuring/)).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByText(/Esc stops measuring/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Measure' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByRole('button', { name: 'Pan' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('loads built-in analysis annotations on request', async () => {
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadAnnotationGroups: ReturnType<typeof vi.fn<AnnotationGroupLoader>> = vi.fn(
      async () => [
        {
          id: 'analysis:0',
          label: 'graphclust',
          groupingName: 'gene_expression_graphclust',
          groupCount: 2,
        },
        {
          id: 'analysis:1',
          label: 'kmeans 3',
          groupingName: 'gene_expression_kmeans_3_clusters',
          groupCount: 3,
        },
      ],
    )
    const loadAnnotations: ReturnType<typeof vi.fn<AnnotationLoader>> = vi.fn(
      async () => [
        {
          id: 'analysis:1:0',
          label: 'kmeans 3: Cluster 1',
          cellIds: [cellId],
        },
      ],
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        loadAnnotationGroups={loadAnnotationGroups}
        loadAnnotations={loadAnnotations}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('clusters')
    expect(await screen.findByRole('option', { name: 'kmeans 3' })).toBeInTheDocument()
    // graphclust is chosen by default rather than All (15.1-I).
    expect(screen.getByRole('combobox', { name: 'Annotation set' })).toHaveValue(
      'analysis:0',
    )
    fireEvent.change(screen.getByRole('combobox', { name: 'Annotation set' }), {
      target: { value: 'analysis:1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Load Annotations' }))

    await waitFor(() => {
      expect(loadAnnotations).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({
          groupId: 'analysis:1',
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    })
    // The set is a heading and its labels drop the "kmeans 3: " prefix.
    const loadedAnnotations = await screen.findByLabelText('Loaded annotations')
    expect(
      within(loadedAnnotations).getByRole('heading', { name: 'kmeans 3' }),
    ).toBeInTheDocument()
    expect(loadedAnnotations).toHaveTextContent('Cluster 1')
    expect(loadedAnnotations).toHaveTextContent('1')

    const colorInput = screen.getByLabelText('kmeans 3: Cluster 1 color')
    const colorPicker = colorInput.closest('.annotation-color-picker')

    if (!(colorPicker instanceof HTMLElement)) {
      throw new Error('Expected annotation color picker wrapper.')
    }

    expect(colorInput).toHaveValue('#0072b2')
    expect(colorPicker).toHaveStyle('--annotation-color: #0072b2')

    const visibilityInput = screen.getByLabelText('kmeans 3: Cluster 1 visible')
    expect(visibilityInput).toBeChecked()
    fireEvent.click(visibilityInput)
    expect(visibilityInput).not.toBeChecked()
    expect(screen.getByLabelText('Loaded annotations')).toHaveTextContent('Cluster 1')

    fireEvent.change(colorInput, { target: { value: '#d62728' } })
    expect(colorInput).toHaveValue('#d62728')
    expect(colorPicker).toHaveStyle('--annotation-color: #d62728')

    openControls('color-by')
    expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
      'annotations',
    )

    openControls('clusters')
    fireEvent.click(screen.getByRole('button', { name: 'Remove kmeans 3: Cluster 1' }))

    expect(screen.queryByLabelText('Loaded annotations')).not.toBeInTheDocument()
    openControls('color-by')
    expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
      'transcript-count',
    )

    // Undo (15.3-C) puts the class back with its colour and the colour mode.
    expect(screen.getByText('Removed kmeans 3: Cluster 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
      'annotations',
    )
    openControls('clusters')
    expect(screen.getByLabelText('kmeans 3: Cluster 1 color')).toHaveValue('#d62728')
  })

  it('imports custom CSV annotations from a local file', async () => {
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const file = new File([`cell_id,label\n${cellId},Manual ROI`], 'manual.csv', {
      type: 'text/csv',
    })

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('clusters')
    await waitFor(() => {
      expect(screen.getByLabelText('Import File')).toBeEnabled()
    })
    fireEvent.change(screen.getByLabelText('Import File'), {
      target: { files: [file] },
    })

    expect(await screen.findByLabelText('Loaded annotations')).toHaveTextContent(
      'Manual ROI',
    )
    expect(screen.getByLabelText('Loaded annotations')).toHaveTextContent('1')
    openControls('color-by')
    expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
      'annotations',
    )

    openControls('clusters')
    fireEvent.click(screen.getByRole('button', { name: 'Clear Annotations' }))

    expect(screen.queryByLabelText('Loaded annotations')).not.toBeInTheDocument()
    openControls('color-by')
    expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
      'transcript-count',
    )
  })

  it('says how many imported cells are not on the map', async () => {
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const file = new File(
      [`cell_id,label\n${cellId},Manual ROI\n${intToCellId(9, 1)},Manual ROI`],
      'manual.csv',
      { type: 'text/csv' },
    )

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('clusters')
    await waitFor(() => {
      expect(screen.getByLabelText('Import File')).toBeEnabled()
    })
    fireEvent.change(screen.getByLabelText('Import File'), {
      target: { files: [file] },
    })

    expect(
      await screen.findByText('1 of 2 imported cells are not on the map.'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Loaded annotations')).toHaveTextContent('Manual ROI')
  })

  it('keeps imported annotations with colliding label slugs removable independently', async () => {
    const cd16Positive = intToCellId(1, 1)
    const cd16Negative = intToCellId(2, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: cd16Positive,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
      {
        cellId: cd16Negative,
        position: { x: micrometers(30), y: micrometers(40) },
        transcriptCount: 12,
        cellArea: 18,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const file = new File(
      [
        `cell_id,label
${cd16Positive},CD16+ NK cells
${cd16Negative},CD16- NK cells`,
      ],
      'celltypist.csv',
      { type: 'text/csv' },
    )

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('clusters')
    await waitFor(() => {
      expect(screen.getByLabelText('Import File')).toBeEnabled()
    })
    fireEvent.change(screen.getByLabelText('Import File'), {
      target: { files: [file] },
    })

    const annotationList = await screen.findByLabelText('Loaded annotations')
    expect(annotationList).toHaveTextContent('CD16+ NK cells')
    expect(annotationList).toHaveTextContent('CD16- NK cells')
    expect(
      within(annotationList).getByRole('button', { name: 'Remove CD16- NK cells' }),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Remove CD16+ NK cells' }))

    expect(screen.queryByText('CD16+ NK cells')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Loaded annotations')).toHaveTextContent(
      'CD16- NK cells',
    )
    expect(
      screen.getByRole('button', { name: 'Remove CD16- NK cells' }),
    ).toBeInTheDocument()
  })

  it('shows ROI query loading while drawn ROI cells are pending', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(() =>
      pendingPromise(),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      const loadingStatus = await screen.findByRole('status', {
        name: 'Active loading tasks',
      })

      expect(within(loadingStatus).getByText('Querying ROI cells')).toBeInTheDocument()
      expect(screen.getByRole('region', { name: 'ROI 1' })).toHaveTextContent('Loading')
    } finally {
      viewport.restore()
    }
  })

  it('keeps ROI drawing disabled until dataset preparation completes', async () => {
    vi.mocked(warmDatasetForRoi).mockImplementationOnce(() => pendingPromise())

    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('selection')
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
        'aria-disabled',
        'true',
      )
    })
    const box = screen.getByRole('button', { name: 'Box selection' })
    fireEvent.focus(box)
    expect(box).toHaveAccessibleDescription('The dataset is still preparing')
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Box selection: The dataset is still preparing',
    )
  })

  it('notifies when the cell-feature matrix is not CSC formatted', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const capability = {
      url: `${DEMO_DATASET_URL}/cell_feature_matrix.zarr.zip`,
      hasCellMajorCsc: false,
      cellCount: 1,
      featureCount: 2,
    }
    const warmDatasetForRoi: ReturnType<typeof vi.fn<DatasetWarmupLoader>> = vi.fn(
      async (_baseUrl, options) => {
        options?.onCellFeatureMatrixCapability?.(capability)

        return { cellFeatureMatrix: capability }
      },
    )

    render(
      <TestApp
        loadDatasetOverview={loadDatasetOverview}
        loadGenePanel={loadGenePanel}
        warmDatasetForRoi={warmDatasetForRoi}
      />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    expect(await screen.findByText(/^Xenium · 1 cell/)).toBeInTheDocument()
    openControls('diagnostics')
    const notice = await screen.findByRole('status', {
      name: 'Cell-feature matrix warning',
    })

    expect(notice).toHaveTextContent('cell_feature_matrix.zarr.zip')
    expect(notice).toHaveTextContent('not in CSC format')
    expect(notice).toHaveTextContent('cell_feature_matrix.h5')
  })

  it('shows sampled ROI genes before the full ROI gene refinement finishes', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const roiCells = Array.from({ length: 1_500 }, (_value, index) => ({
      id: intToCellId(1, index + 1),
      position: { x: micrometers(index), y: micrometers(index) },
      transcriptCount: 8,
      cellArea: 22,
    }))
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(
      async () => roiCells,
    )
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi
      .fn()
      .mockResolvedValueOnce({
        genes: [
          {
            gene: 'Actb',
            count: 900,
            detectedCells: 900,
            percentCells: 90,
            meanPerCell: 0.9,
            percentTotal: 100,
          },
        ],
        cellCount: 1_500,
        sampledCellCount: 32,
        totalCount: 900,
        hitCellLimit: true,
      })
      .mockImplementationOnce(() => pendingPromise())

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      const geneDistribution = await screen.findByLabelText('ROI gene distribution')

      expect(geneDistribution).toHaveTextContent('Top genes in selection')
      expect(geneDistribution).toHaveTextContent('32 sampled')
      expect(geneDistribution).toHaveTextContent('Actb')
      await waitFor(() => {
        expect(loadRoiGeneStats).toHaveBeenCalledTimes(2)
      })
      expect(loadRoiGeneStats).toHaveBeenNthCalledWith(
        1,
        DEMO_DATASET_URL,
        roiCells,
        expect.objectContaining({
          cellLimit: 32,
          sampleStrategy: 'head',
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
      expect(loadRoiGeneStats).toHaveBeenNthCalledWith(
        2,
        DEMO_DATASET_URL,
        roiCells,
        expect.objectContaining({
          signal: expect.any(AbortSignal) as AbortSignal,
        }),
      )
    } finally {
      viewport.restore()
    }
  })

  it('reads an even sample of 10,000 cells for an AnnData selection’s genes', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const h5adUrl = 'https://example.test/big.h5ad'
    // 12,000 cells: more than the 10,000 the selection's genes read.
    const roiCells = Array.from({ length: 12_000 }, (_value, index) => ({
      id: `cell-${index}`,
      position: {
        x: micrometers(index % 100),
        y: micrometers(Math.floor(index / 100)),
      },
    }))
    const matrixReads: (readonly string[])[] = []
    const h5adDataset = {
      overview: vi.fn(async () =>
        roiCells.slice(0, 600).map((cell) => ({
          cellId: cell.id,
          position: cell.position,
          transcriptCount: 0,
        })),
      ),
      genePanel: vi.fn(async () => ['Actb']),
      annotationGroups: vi.fn(async () => []),
      annotations: vi.fn(async () => []),
      metadataTracks: vi.fn(async () => []),
      embeddingOptions: vi.fn(async () => []),
      embeddings: vi.fn(async () => []),
      cells: vi.fn(async () => roiCells),
      matrix: vi.fn(async (ids: readonly string[]) => {
        matrixReads.push(ids)
        return {
          geneNames: ['Actb'],
          cells: new Map(
            ids.map((id) => [id, { geneNames: ['Actb'], counts: [1] }] as const),
          ),
        }
      }),
    }
    useViewerStore.setState({ ...initialViewerState, datasetUrl: h5adUrl })

    try {
      render(
        <TestApp
          detectSpatialDataset={vi.fn(async () => ({
            platform: 'h5ad' as const,
            baseUrl: h5adUrl,
            h5adUrl,
            checked: [],
          }))}
          getSpatialDataset={createSpatialDatasetLoaderMock(h5adDataset)}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(
        () => {
          expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
            'aria-disabled',
            'false',
          )
        },
        { timeout: 5_000 },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
      const roiLayer = document.querySelector('.roi-draw-layer')
      if (!(roiLayer instanceof HTMLElement)) throw new Error('Expected ROI draw layer.')
      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      // The 32-cell preview, then the selection's sample.
      await waitFor(
        () => {
          expect(matrixReads.some((ids) => ids.length > 32)).toBe(true)
        },
        { timeout: 10_000 },
      )
      const largest = matrixReads.reduce((most, ids) =>
        ids.length > most.length ? ids : most,
      )

      expect(largest).toHaveLength(10_000)
      // Even across the selection: its last cells are read too.
      expect(largest).toContain('cell-11998')
      expect(await screen.findByText('10,000 sampled')).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  }, 30_000)

  it('keeps ROI drawing enabled while viewport ROI gene warmup is pending', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const overviewCells = Array.from({ length: 200 }, (_value, index) => ({
      cellId: intToCellId(1, index + 1),
      position: {
        x: micrometers(index % 20),
        y: micrometers(Math.floor(index / 20)),
      },
      transcriptCount: 8,
      cellArea: 22,
    }))
    const roiCells = overviewCells.map((cell) => ({
      id: cell.cellId,
      position: cell.position,
      transcriptCount: cell.transcriptCount,
      cellArea: cell.cellArea,
    }))
    const loadDatasetOverview = vi.fn(async () => overviewCells)
    const loadGenePanel = vi.fn(async () => [])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(
      async () => roiCells,
    )
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(() =>
      pendingPromise(),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(
        () => {
          expect(loadRoiGeneStats).toHaveBeenCalled()
        },
        { timeout: 2_000 },
      )

      expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
        'aria-disabled',
        'false',
      )
      const loadingStatus = await screen.findByRole('status', {
        name: 'Active loading tasks',
      })
      expect(
        within(loadingStatus).getByText('Preparing cell feature matrix'),
      ).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  it('prewarms ROI gene stats for the visible ROI viewport', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const overviewCells = Array.from({ length: 200 }, (_value, index) => ({
      cellId: intToCellId(1, index + 1),
      position: {
        x: micrometers(index % 20),
        y: micrometers(Math.floor(index / 20)),
      },
      transcriptCount: 8,
      cellArea: 22,
    }))
    const roiCells = overviewCells.map((cell) => ({
      id: cell.cellId,
      position: cell.position,
      transcriptCount: cell.transcriptCount,
      cellArea: cell.cellArea,
    }))
    const loadDatasetOverview = vi.fn(async () => overviewCells)
    const loadGenePanel = vi.fn(async () => [])
    // The cells come from the overview the app passes, as the Xenium dataset
    // takes them.
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(
      async (_url, selection, options = {}) =>
        options.overviewCells === undefined
          ? roiCells
          : xeniumOverviewCellsForSelection(
              options.overviewCells,
              selection,
              options.limit ?? null,
            ),
    )
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [],
        cellCount: roiCells.length,
        sampledCellCount: 32,
        totalCount: 0,
        hitCellLimit: true,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })

      await waitFor(
        () => {
          expect(loadRoiCells).toHaveBeenCalledWith(
            DEMO_DATASET_URL,
            expect.objectContaining({
              kind: 'box',
              bbox: expect.objectContaining({
                minX: expect.any(Number) as number,
                maxX: expect.any(Number) as number,
                minY: expect.any(Number) as number,
                maxY: expect.any(Number) as number,
              }) as object,
            }),
            expect.objectContaining({
              limit: 5_000,
              overviewCells: expect.any(Object) as object,
              signal: expect.any(AbortSignal) as AbortSignal,
            }),
          )
        },
        { timeout: 2_000 },
      )
      await waitFor(
        () => {
          expect(loadRoiGeneStats).toHaveBeenCalledWith(
            DEMO_DATASET_URL,
            expect.any(Array),
            expect.objectContaining({
              cellLimit: 32,
              sampleStrategy: 'head',
              signal: expect.any(AbortSignal) as AbortSignal,
            }),
          )
        },
        { timeout: 2_000 },
      )
      // The sample's cells come from the overview, in its order, with its
      // index as the matrix row (R4 lead 1, B3).
      const sampled = loadRoiGeneStats.mock.calls[0]?.[1] ?? []
      const rows = sampled.map((cell) => cell.cellFeatureMatrixRow)
      expect(sampled.length).toBeGreaterThan(0)
      expect(rows).toEqual(
        sampled.map((cell) =>
          overviewCells.findIndex((overviewCell) => overviewCell.cellId === cell.id),
        ),
      )
      expect(rows).toEqual([...rows].sort((left = 0, right = 0) => left - right))
    } finally {
      viewport.restore()
    }
  })

  it('draws a box ROI, summarizes true cells, and saves it as an annotation', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:roi-transcripts')
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    const downloadClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [
      {
        id: cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 12,
        cellArea: 30,
      },
    ])
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [
          {
            gene: 'Actb',
            count: 42,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 42,
            percentTotal: 70,
          },
          {
            gene: 'Gad1',
            count: 18,
            detectedCells: 1,
            percentCells: 100,
            meanPerCell: 18,
            percentTotal: 30,
          },
        ],
        cellCount: 1,
        sampledCellCount: 1,
        totalCount: 60,
        hitCellLimit: false,
      }),
    )
    const loadRoiTranscripts: ReturnType<typeof vi.fn<RoiTranscriptsLoader>> = vi.fn(
      async () => [
        {
          cellId,
          featureName: 'Actb',
          position: { x: micrometers(10), y: micrometers(20) },
          zLocation: 1,
          qv: 35,
          overlapsNucleus: true,
          isGene: true,
        },
      ],
    )

    const loadRegionTranscripts: ReturnType<typeof vi.fn<RegionTranscriptsLoader>> =
      vi.fn(async () => ({
        points: [
          {
            id: '1',
            cellId,
            featureName: 'Actb',
            fovName: null,
            position: { x: micrometers(10), y: micrometers(20) },
            zLocation: 1,
            qv: 35,
          },
          {
            id: '2',
            cellId: null,
            featureName: 'Gad1',
            fovName: null,
            position: { x: micrometers(11), y: micrometers(20) },
            zLocation: 1.5,
            qv: 35,
          },
        ],
        hitPointLimit: false,
      }))

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
          loadRoiTranscripts={loadRoiTranscripts}
          loadRegionTranscripts={loadRegionTranscripts}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      await waitFor(() => {
        expect(loadRoiCells).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.objectContaining({
            kind: 'box',
            bbox: expect.objectContaining({
              minX: expect.any(Number) as number,
              maxX: expect.any(Number) as number,
              minY: expect.any(Number) as number,
              maxY: expect.any(Number) as number,
            }) as object,
          }),
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })

      const selectionCard = await screen.findByRole('region', { name: 'ROI 1' })
      await waitFor(() => {
        expect(selectionCard).toHaveTextContent('1 cell · ')
      })
      fireEvent.click(within(selectionCard).getByRole('tab', { name: 'Cells' }))
      const summary = within(selectionCard).getByLabelText('ROI summary')
      expect(summary).toHaveTextContent('Cells')
      expect(summary).toHaveTextContent('1')
      expect(summary).toHaveTextContent('12')
      expect(summary).toHaveTextContent('30')
      fireEvent.click(within(selectionCard).getByRole('tab', { name: 'Genes' }))

      await waitFor(() => {
        expect(loadRoiGeneStats).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.arrayContaining([
            expect.objectContaining({ id: cellId }) as unknown as object,
          ]),
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      const geneDistribution = await screen.findByLabelText('ROI gene distribution')
      expect(geneDistribution).toHaveTextContent('Top genes in selection')
      expect(geneDistribution).toHaveTextContent('Actb')
      expect(geneDistribution).toHaveTextContent('42')
      expect(geneDistribution).toHaveTextContent('70% total')

      fireEvent.click(screen.getByRole('button', { name: 'Export Transcripts' }))

      await waitFor(() => {
        expect(loadRoiTranscripts).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.objectContaining({
            kind: 'box',
            bbox: expect.objectContaining({
              minX: expect.any(Number) as number,
              maxX: expect.any(Number) as number,
              minY: expect.any(Number) as number,
              maxY: expect.any(Number) as number,
            }) as object,
          }),
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      expect(createObjectUrlSpy).toHaveBeenCalled()
      expect(downloadClickSpy).toHaveBeenCalled()

      // The selection's transcripts in 3D (plan 36), read with the
      // Transcripts section's settings, and in the link while open.
      fireEvent.click(within(selectionCard).getByRole('button', { name: 'View in 3D' }))
      const regionView = await screen.findByRole('region', {
        name: '3D view of the selection',
      })
      await waitFor(() => {
        expect(regionView).toHaveTextContent(
          '2 transcripts at QV ≥ 20 in 1 cell (1 unassigned), z 1 to 1.5 µm.',
        )
      })
      expect(loadRegionTranscripts).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        expect.objectContaining({ kind: 'box' }),
        expect.objectContaining({
          pointLimit: 100_000,
          minQv: 20,
          geneOnly: true,
          featureNames: [],
        }),
      )
      await waitFor(() => {
        expect(window.location.hash).toContain('roiView=3d')
      })
      fireEvent.click(within(regionView).getByRole('button', { name: '2D View' }))
      expect(
        screen.queryByRole('region', { name: '3D view of the selection' }),
      ).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'Save Selection' }))

      openControls('clusters')
      expect(await screen.findByLabelText('Loaded annotations')).toHaveTextContent(
        'ROI 1',
      )
      expect(screen.getByLabelText('Loaded annotations')).toHaveTextContent('1')
      openControls('color-by')
      expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
        'annotations',
      )
    } finally {
      viewport.restore()
      createObjectUrlSpy.mockRestore()
      revokeObjectUrlSpy.mockRestore()
      downloadClickSpy.mockRestore()
    }
  })

  it('keeps each drawn selection, shows the chosen one in the card and exports them', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:selections')
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    const downloadClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [
      {
        id: cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 12,
        cellArea: 30,
      },
    ])
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async () => ({
        genes: [],
        cellCount: 1,
        sampledCellCount: 1,
        totalCount: 0,
        hitCellLimit: false,
      }),
    )

    function drawBox(from: number, to: number) {
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: from, clientY: from, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: to, clientY: to, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: to, clientY: to, pointerId: 1 })
    }

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      drawBox(480, 520)
      expect(await screen.findByRole('region', { name: 'ROI 1' })).toBeInTheDocument()
      drawBox(300, 340)
      expect(await screen.findByRole('region', { name: 'ROI 2' })).toBeInTheDocument()
      expect(screen.queryByRole('region', { name: 'ROI 1' })).toBeNull()

      // Both are listed; the card's is pressed, and the other is outlined.
      openControls('selections')
      const list = screen.getByRole('list', { name: 'Selections' })
      expect(within(list).getByRole('button', { name: 'ROI 1' })).toHaveAttribute(
        'aria-pressed',
        'false',
      )
      expect(within(list).getByRole('button', { name: 'ROI 2' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      expect(document.querySelectorAll('.roi-saved-path')).toHaveLength(1)

      // Choosing ROI 1 runs its queries again and shows it in the card.
      fireEvent.click(within(list).getByRole('button', { name: 'ROI 1' }))
      expect(await screen.findByRole('region', { name: 'ROI 1' })).toBeInTheDocument()
      expect(loadRoiCells).toHaveBeenCalledTimes(3)
      const firstBox = loadRoiCells.mock.calls[0]?.[1]
      expect(loadRoiCells.mock.calls[2]?.[1]).toEqual(firstBox)

      // Renaming in the card renames the listed selection.
      fireEvent.change(screen.getByLabelText('Selection name'), {
        target: { value: 'Cortex' },
      })
      expect(within(list).getByRole('button', { name: 'Cortex' })).toBeInTheDocument()

      // Closing the card keeps the selection.
      fireEvent.click(screen.getByRole('button', { name: 'Close selection' }))
      expect(screen.queryByRole('region', { name: 'Cortex' })).toBeNull()
      expect(within(list).getAllByRole('listitem')).toHaveLength(2)
      expect(document.querySelectorAll('.roi-saved-path')).toHaveLength(2)

      // Deleting offers Undo, which puts it back in its place.
      fireEvent.click(within(list).getByRole('button', { name: 'Delete Cortex' }))
      expect(within(list).getAllByRole('listitem')).toHaveLength(1)
      expect(screen.getByText('Deleted Cortex')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      expect(
        within(list)
          .getAllByRole('listitem')
          .map((item) => within(item).getAllByRole('button')[0]?.textContent),
      ).toEqual(['Cortex', 'ROI 2'])

      // With no shapes loaded, Export GeoJSON writes the selections.
      fireEvent.click(screen.getByRole('button', { name: 'Export GeoJSON' }))
      expect(downloadClickSpy).toHaveBeenCalledTimes(1)
      const blob = createObjectUrlSpy.mock.calls[0]?.[0]
      expect(blob).toBeInstanceOf(Blob)
      if (blob instanceof Blob) {
        const exported = JSON.parse(await blob.text()) as {
          readonly features: readonly { readonly properties: { readonly name: string } }[]
        }
        expect(exported.features.map((feature) => feature.properties.name)).toEqual([
          'Cortex',
          'ROI 2',
        ])
      }
    } finally {
      viewport.restore()
      createObjectUrlSpy.mockRestore()
      revokeObjectUrlSpy.mockRestore()
      downloadClickSpy.mockRestore()
    }
  })

  it('ranks enriched genes against cells outside and colours by a clicked gene', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    // The view fits the three cells, so a box at its centre holds the
    // middle one; the corners are the comparison.
    const insideId = intToCellId(1, 1)
    const cornerIds = [intToCellId(2, 1), intToCellId(3, 1)] as const
    const loadDatasetOverview = vi.fn(async () =>
      [
        { cellId: cornerIds[0], x: 0 },
        { cellId: insideId, x: 2_500 },
        { cellId: cornerIds[1], x: 5_000 },
      ].map(({ cellId, x }) => ({
        cellId,
        position: { x: micrometers(x), y: micrometers(x) },
        transcriptCount: 8,
        cellArea: 22,
      })),
    )
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gfap'])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [
      {
        id: insideId,
        position: { x: micrometers(2_500), y: micrometers(2_500) },
        transcriptCount: 12,
        cellArea: 30,
      },
    ])
    function geneStat(gene: string, count: number) {
      return {
        gene,
        count,
        detectedCells: 1,
        percentCells: 100,
        meanPerCell: count,
        percentTotal: 50,
      }
    }
    const loadRoiGeneStats: ReturnType<typeof vi.fn<RoiGeneStatsLoader>> = vi.fn(
      async (_url, cells) => ({
        // The cell inside has more Gfap; those outside, more Actb.
        genes:
          cells[0]?.id === insideId
            ? [geneStat('Actb', 20), geneStat('Gfap', 8)]
            : [geneStat('Actb', 40), geneStat('Gfap', 1)],
        cellCount: cells.length,
        sampledCellCount: cells.length,
        totalCount: 28,
        hitCellLimit: false,
      }),
    )

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
          loadRoiGeneStats={loadRoiGeneStats}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Box selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Box selection' }))
      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })

      const genes = await screen.findByLabelText('ROI gene distribution')
      expect(
        await within(genes).findByText('Compared with 2 cells outside'),
      ).toBeInTheDocument()
      expect(loadRoiGeneStats).toHaveBeenCalledWith(
        DEMO_DATASET_URL,
        [
          expect.objectContaining({ id: cornerIds[0], cellFeatureMatrixRow: 0 }),
          expect.objectContaining({ id: cornerIds[1], cellFeatureMatrixRow: 2 }),
        ],
        expect.objectContaining({ geneLimit: Number.MAX_SAFE_INTEGER }),
      )
      expect(
        within(genes)
          .getAllByRole('listitem')
          .map((row) => row.querySelector('.roi-gene-row span')?.textContent),
      ).toEqual(['Gfap', 'Actb'])

      const gfap = within(genes).getByRole('button', { name: /^Gfap/ })
      expect(gfap).toHaveAttribute('title', 'Colour cells by Gfap')
      fireEvent.click(gfap)
      expect(within(genes).getByRole('button', { name: /^Gfap/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      openControls('color-by')
      expect(screen.getByRole('combobox', { name: 'Cell color' })).toHaveValue(
        'gene-expression',
      )
      openControls('genes')
      expect(screen.getByLabelText('Selected genes')).toHaveTextContent('Gfap')
    } finally {
      viewport.restore()
    }
  })

  it('starts a bbox-backed ROI query from a lasso selection', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const cellId = intToCellId(1, 1)
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId,
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => [])
    const loadRoiCells: ReturnType<typeof vi.fn<RoiCellsLoader>> = vi.fn(async () => [])

    try {
      render(
        <TestApp
          loadDatasetOverview={loadDatasetOverview}
          loadGenePanel={loadGenePanel}
          loadRoiCells={loadRoiCells}
        />,
      )
      openControls('open-dataset')
      fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

      openControls('selection')
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Lasso selection' })).toHaveAttribute(
          'aria-disabled',
          'false',
        )
      })
      fireEvent.click(screen.getByRole('button', { name: 'Lasso selection' }))

      const roiLayer = document.querySelector('.roi-draw-layer')

      if (!(roiLayer instanceof HTMLElement)) {
        throw new Error('Expected ROI draw layer.')
      }

      fireEvent.pointerDown(roiLayer, { clientX: 480, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 480, pointerId: 1 })
      fireEvent.pointerMove(roiLayer, { clientX: 520, clientY: 520, pointerId: 1 })
      fireEvent.pointerUp(roiLayer, { clientX: 480, clientY: 520, pointerId: 1 })

      await waitFor(() => {
        expect(loadRoiCells).toHaveBeenCalledWith(
          DEMO_DATASET_URL,
          expect.objectContaining({
            kind: 'lasso',
            bbox: expect.objectContaining({
              minX: expect.any(Number) as number,
              maxX: expect.any(Number) as number,
              minY: expect.any(Number) as number,
              maxY: expect.any(Number) as number,
            }) as object,
            points: expect.any(Array) as unknown as object,
          }),
          expect.objectContaining({
            signal: expect.any(AbortSignal) as AbortSignal,
          }),
        )
      })
      expect(await screen.findByText(/^0 cells · /)).toBeInTheDocument()
    } finally {
      viewport.restore()
    }
  })

  // About 1.5 s alone, but over 5 s on CI's runner beside other test files.
  it('lets the user paste, score, save, and reapply gene sets', async () => {
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
        cellArea: 22,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1', 'Slc17a7'])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('open-dataset')
    fireEvent.click(screen.getByRole('button', { name: 'Load Dataset' }))

    openControls('genes')
    expect(await screen.findByText(/ · 3 genes$/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Gene set symbols'), {
      target: { value: 'gad1, ACTB, missing' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply Symbols' }))

    const selectedGenes = screen.getByLabelText('Selected genes')
    expect(selectedGenes).toHaveTextContent('Actb')
    expect(selectedGenes).toHaveTextContent('Gad1')
    expect(selectedGenes).not.toHaveTextContent('missing')

    fireEvent.change(screen.getByRole('combobox', { name: 'Combine genes' }), {
      target: { value: 'mean' },
    })
    fireEvent.change(screen.getByLabelText('Set name'), {
      target: { value: 'Interneuron set' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))

    const savedSets = screen.getByLabelText('Saved gene sets')
    expect(savedSets).toHaveTextContent('Interneuron set')
    expect(savedSets).toHaveTextContent('mean')
    // The link keeps the saved sets.
    await waitFor(() => {
      expect(window.location.hash).toContain(
        'geneSets=Interneuron+set%7Cmean%7CActb%2CGad1',
      )
    })

    fireEvent.click(screen.getByRole('button', { name: 'Remove Actb' }))
    expect(screen.getByLabelText('Selected genes')).not.toHaveTextContent('Actb')

    fireEvent.click(screen.getByRole('button', { name: /^Apply Interneuron set / }))

    expect(screen.getByLabelText('Selected genes')).toHaveTextContent('Actb')
    expect(screen.getByRole('combobox', { name: 'Combine genes' })).toHaveValue('mean')

    fireEvent.click(screen.getByRole('button', { name: 'Remove Interneuron set' }))

    expect(screen.queryByLabelText('Saved gene sets')).not.toBeInTheDocument()

    await waitFor(() => {
      expect(window.location.hash).not.toContain('geneSets=')
    })

    // Undo (15.3-C) puts the set back.
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(screen.getByLabelText('Saved gene sets')).toHaveTextContent('Interneuron set')
  }, 15_000)

  it("restores a link's saved gene sets with its dataset", async () => {
    window.history.replaceState(
      null,
      '',
      '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium' +
        '&geneSets=Interneuron+set%7Cmean%7CActb%2CGad1%3BExcitatory%7Csum%7CSlc17a7',
    )
    const loadDatasetOverview = vi.fn(async () => [
      {
        cellId: intToCellId(1, 1),
        position: { x: micrometers(10), y: micrometers(20) },
        transcriptCount: 8,
      },
    ])
    const loadGenePanel = vi.fn(async () => ['Actb', 'Gad1', 'Slc17a7'])

    render(
      <TestApp loadDatasetOverview={loadDatasetOverview} loadGenePanel={loadGenePanel} />,
    )
    openControls('genes')
    expect(await screen.findByText(/ · 3 genes$/)).toBeInTheDocument()

    const savedSets = screen.getByLabelText('Saved gene sets')
    expect(
      within(savedSets)
        .getAllByRole('button', { name: /^Apply / })
        .map((button) => button.textContent),
    ).toEqual(['Apply Interneuron set mean', 'Apply Excitatory sum'])

    fireEvent.click(screen.getByRole('button', { name: /^Apply Interneuron set / }))

    const selectedGenes = screen.getByLabelText('Selected genes')
    expect(selectedGenes).toHaveTextContent('Actb')
    expect(selectedGenes).toHaveTextContent('Gad1')
    expect(screen.getByRole('combobox', { name: 'Combine genes' })).toHaveValue('mean')
    // Still in the link.
    await waitFor(() => {
      expect(window.location.hash).toContain('genes=Actb%2CGad1')
    })
    expect(window.location.hash).toContain(
      'geneSets=Interneuron+set%7Cmean%7CActb%2CGad1%3BExcitatory%7Csum%7CSlc17a7',
    )
  })

  // Plan 5.1, D1–D3: a picked set colour survives the link and a reload.
  it('keeps a gene set colour picked under Transcripts through the link', async () => {
    const viewport = installAppViewportFixture(
      appViewportRectFixture({ width: 1000, height: 1000, right: 1000, bottom: 1000 }),
    )
    const loaders = {
      loadDatasetOverview: vi.fn(async () => [
        {
          cellId: intToCellId(1, 1),
          position: { x: micrometers(10), y: micrometers(20) },
          transcriptCount: 8,
        },
      ]),
      loadGenePanel: vi.fn(async () => ['Actb', 'Gad1']),
      loadTranscriptCapabilities: vi.fn<TranscriptCapabilitiesLoader>(async () => ({
        rawParquet: true,
        nativeZarr: false,
      })),
      loadTranscriptViewport: vi.fn<TranscriptViewportLoader>(async () => ({
        points: [
          {
            id: 'F1:101',
            transcriptId: '101',
            cellId: null,
            cellAssignment: 'unavailable',
            featureName: 'Actb',
            fovName: 'F1',
            position: { x: micrometers(10), y: micrometers(20) },
            qv: 37,
            isGene: true,
          },
        ],
        groups: [],
        hitPointLimit: false,
      })),
    }
    // The swatches show once the viewer has reported its fitted view and the
    // points in it have loaded. A label query walks the whole page for each
    // labelled control, so one rerun on every change during that load slows
    // the load past the wait. Wait for the points' read and the swatch's
    // title first.
    const swatch = async () => {
      openControls('transcripts')
      await waitFor(
        () => {
          expect(loaders.loadTranscriptViewport).toHaveBeenCalled()
        },
        { timeout: 3_000 },
      )
      await screen.findByTitle('Interneuron; L1 transcript color')
      return screen.getByLabelText('Interneuron; L1 transcript color')
    }

    try {
      window.history.replaceState(
        null,
        '',
        '/#xv=2&dataset=https%3A%2F%2Fexample.test%2Fxenium' +
          '&geneSets=Interneuron%253B+L1%7Csum%7CActb%3BOther+set%7Csum%7CGad1' +
          '&tx=1&txDetail=exact&txFilter=all&txColor=gene-set',
      )
      const first = render(<TestApp {...loaders} />)

      expect(await swatch()).toHaveValue(TRANSCRIPT_GENE_PALETTE[0])
      fireEvent.change(await swatch(), { target: { value: '#123456' } })
      await waitFor(() => {
        expect(window.location.hash).toContain(
          'geneSetColors=Interneuron%253B+L1%3A123456',
        )
      })

      // Open the link again, as a reload does.
      const link = window.location.hash
      first.unmount()
      useViewerStore.setState(initialViewerState)
      // So swatch() waits for this load's read of the points.
      loaders.loadTranscriptViewport.mockClear()
      window.history.replaceState(null, '', `/${link}`)
      render(<TestApp {...loaders} />)

      expect(await swatch()).toHaveValue('#123456')
      expect(screen.getByLabelText('Other set transcript color')).toHaveValue(
        TRANSCRIPT_GENE_PALETTE[1],
      )
    } finally {
      viewport.restore()
    }
  }, 15_000)
})

// Gene expression loads start from the viewer's report of its fitted view,
// which ViewerCore sends 180 ms after the fit. A gene picked before the report
// leaves one 1 s wait to hold the rest of that delay and the renders after it.
// The Exact points meter (Transcripts, mounted while closed) counts the
// transcripts in the reported view, and reads 0 until the report.
async function waitForViewReport(transcriptsInView: string): Promise<void> {
  await waitFor(() => {
    expect(
      screen.getByRole('meter', { name: 'Exact points', hidden: true }),
    ).toHaveAttribute('aria-valuetext', `${transcriptsInView} of 100,000 points`)
  })
}

// A 2 µm tier over the same tissue: three bins where the 16 µm fixture has two.
function twoMicrometerOverview(
  overview: ReturnType<typeof visiumOverviewFixture>,
): ReturnType<typeof visiumOverviewFixture> {
  const grid = { ...overview.grid, id: 'grid-2um', binSizeMicrometers: micrometers(2) }

  return {
    ...overview,
    binSizeMicrometers: 2,
    scalefactors: { ...overview.scalefactors, binSizeMicrometers: 2 },
    grid,
    gridCells: {
      kind: 'grid-cells',
      gridId: grid.id,
      ids: ['BC-2-1', 'BC-2-2', 'BC-2-3'],
      rows: new Int32Array([0, 0, 1]),
      cols: new Int32Array([0, 1, 0]),
    },
    fullresRows: new Float64Array([5, 5, 7]),
    fullresCols: new Float64Array([10, 12, 10]),
    inTissue: new Uint8Array([1, 1, 1]),
  }
}

// The props of an app that opens an image-only source, as one shape's
// import and drawing need it.
function imageOnlyAppProps(imageUrl: string): AppTestDependencyProps {
  const loader = imageOnlyTiffLoaderFixture(imageUrl)

  return {
    computeAutoChannelContrast: vi.fn(async () => ({
      min: 0,
      max: 255,
      histogram: {
        bins: Array.from({ length: 32 }, () => 1),
        maxCount: 1,
        min: 0,
        max: 255,
        sampleCount: 32,
      },
    })),
    detectSpatialDataset: vi.fn(async () => ({
      platform: 'image' as const,
      baseUrl: imageUrl,
      imageUrl,
      checked: [],
    })),
    getSpatialDataset: createSpatialDatasetLoaderMock({
      meta: vi.fn(async () => ({
        platform: 'image' as const,
        units: loader.units,
        extent: {
          minX: micrometers(0),
          maxX: micrometers(80),
          minY: micrometers(0),
          maxY: micrometers(40),
        },
        capabilities: { cellBoundaries: false },
        channels: loader.channels,
      })),
      image: vi.fn(async () => ({ kind: 'pyramid' as const, loader })),
    }),
  }
}

function imageOnlyTiffLoaderFixture(url: string): TiffPyramidLoader {
  return {
    url,
    imageWidth: imagePixels(160),
    imageHeight: imagePixels(80),
    tileWidth: imagePixels(256),
    tileHeight: imagePixels(256),
    numLevels: 1,
    tilesForLevel: () => [{ col: 0, row: 0 }],
    tileBounds: () => ({
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(80),
      maxY: micrometers(40),
    }),
    units: {
      dataUnit: 'micrometer',
      imageUnit: 'pixel',
      micrometersPerPixel: micrometers(0.5),
      origin: 'top-left',
      imageYAxis: 'down',
    },
    channels: [
      {
        id: 'Channel:0',
        index: 0,
        name: 'DAPI',
        color: [88, 144, 255],
        contrast: { min: 0, max: 255 },
      },
      {
        id: 'Channel:1',
        index: 1,
        name: 'Marker',
        color: [215, 63, 124],
        contrast: { min: 0, max: 255 },
      },
    ],
  } as unknown as TiffPyramidLoader
}
