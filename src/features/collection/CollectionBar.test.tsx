import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { useState, type ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { micrometers } from '../../data/coords'
import { parseDatasetCollection } from '../../datasets/datasetCollection'
import type { GeneExpressionScoreMode } from '../../rendering/deckLayerTypes'
import { CollectionBar, type CollectionBarPreviews } from './CollectionBar'
import type { CollectionOrder, CollectionView } from './collectionModel'
import {
  PreviewUnavailableError,
  type CollectionPreviewLoaders,
} from './collectionPreviewData'
import type { OpenedPreviewImage } from './collectionPreviewImage'
import type { PreviewImageReader } from './collectionPreviewStore'
import { useCollectionPreviewStore } from './useCollectionPreviews'
import { useDatasetCollection } from './useDatasetCollection'

const COLLECTION_URL = 'https://example.test/injury/collection.json'
const COLLECTION = parseDatasetCollection(
  {
    version: 1,
    name: 'Injury time course',
    datasets: [
      { dataset: 'sham-a.zarr', name: 'Sham A', group: 'Sham' },
      { dataset: 'sham-b.zarr', name: 'Sham B', group: 'Sham' },
      { dataset: '1dpi-a.zarr', name: '1 dpi A', group: '1 dpi' },
      { dataset: 'atlas.zarr' },
    ],
    defaults: { genes: ['Aqp4'] },
  },
  COLLECTION_URL,
)
const SHAM_A = 'https://example.test/injury/sham-a.zarr'
const SHAM_B = 'https://example.test/injury/sham-b.zarr'
const DPI_A = 'https://example.test/injury/1dpi-a.zarr'

// The previews as the tests give them: the bar's, and what App reads them
// with.
type TestPreviews = Omit<CollectionBarPreviews, 'store'> & {
  readonly loaders: CollectionPreviewLoaders
  readonly scoreMode: GeneExpressionScoreMode
  // While the main view loads a dataset, previews wait.
  readonly paused: boolean
  readonly readImage?: PreviewImageReader
}

type BarProps = Omit<
  ComponentProps<typeof CollectionBar>,
  'view' | 'onViewChange' | 'order' | 'previews' | 'previewSize'
> & {
  readonly initialView?: CollectionView
  readonly onViewChange?: (view: CollectionView) => void
  readonly initialOrder?: CollectionOrder
  readonly onOrderChange?: (order: CollectionOrder) => void
  readonly previews?: TestPreviews
  readonly initialPreviewSize?: number
  readonly onPreviewSizeChange?: (size: number) => void
  readonly initialReadAll?: boolean
}

const NO_LOADERS = {} as CollectionPreviewLoaders

// The bar with its view, order, preview size and previews' store in state, as
// App keeps them.
function Bar({
  initialView = 'row',
  onViewChange,
  initialOrder = 'collection',
  onOrderChange,
  previews,
  initialPreviewSize = 150,
  onPreviewSizeChange,
  initialReadAll = true,
  ...props
}: BarProps) {
  const [view, setView] = useState(initialView)
  const [order, setOrder] = useState(initialOrder)
  const [previewSize, setPreviewSize] = useState(initialPreviewSize)
  const [readAll, setReadAll] = useState(initialReadAll)
  const store = useCollectionPreviewStore({
    collection:
      previews !== undefined && props.state.status === 'ready'
        ? props.state.collection
        : null,
    openUrl: props.loadedUrl,
    ...(previews?.readImage === undefined ? {} : { readImage: previews.readImage }),
    loaders: previews?.loaders ?? NO_LOADERS,
    genes: previews?.genes ?? [],
    scoreMode: previews?.scoreMode ?? 'sum',
    annotationGroupId: previews?.annotations?.groupId ?? null,
    metadataTrackId: null,
    openTrack: null,
    paused: previews?.paused ?? false,
  })

  return (
    <CollectionBar
      {...props}
      view={view}
      onViewChange={(next) => {
        setView(next)
        onViewChange?.(next)
      }}
      order={{
        value: order,
        onChange: (next) => {
          setOrder(next)
          onOrderChange?.(next)
        },
      }}
      previewSize={{
        value: previewSize,
        onChange: (next) => {
          setPreviewSize(next)
          onPreviewSizeChange?.(next)
        },
      }}
      previewReading={{ all: readAll, onChange: setReadAll }}
      {...(previews === undefined
        ? {}
        : {
            previews: {
              store,
              genes: previews.genes,
              colorScale: previews.colorScale,
              ...(previews.scaleRange === undefined
                ? {}
                : { scaleRange: previews.scaleRange }),
              annotations: previews.annotations,
            },
          })}
    />
  )
}

describe('CollectionBar', () => {
  it('lists the datasets by group and marks the open and loading ones', () => {
    const onSelect = vi.fn()
    render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={DPI_A}
        onSelect={onSelect}
        onClose={vi.fn()}
      />,
    )

    const bar = screen.getByRole('navigation', { name: 'Collection' })
    expect(within(bar).getByText('Injury time course')).toBeTruthy()
    expect(within(bar).getByText('4 datasets')).toBeTruthy()

    const sham = within(bar).getByRole('group', { name: 'Sham' })
    expect(
      within(sham)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Sham A', 'Sham B'])
    expect(within(bar).getByRole('group', { name: 'Datasets' }).textContent).toBe(
      'atlas.zarr',
    )

    const open = within(sham).getByRole('button', { name: /^Sham A\b/ })
    expect(open.getAttribute('aria-current')).toBe('true')
    expect(open.getAttribute('title')).toBe('Sham A is open')
    const loading = within(bar).getByRole('button', { name: '1 dpi A' })
    expect(loading.getAttribute('aria-busy')).toBe('true')

    // The open and loading datasets do nothing; another one opens.
    fireEvent.click(open)
    fireEvent.click(loading)
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.click(within(sham).getByRole('button', { name: /^Sham B\b/ }))
    expect(onSelect).toHaveBeenCalledWith(COLLECTION.datasets[1])
  })

  it('offers registered sections beside the open one, up to the limit', () => {
    const registered = parseDatasetCollection(
      {
        version: 1,
        datasets: ['s1', 's2', 's3', 's4', 's5'].map((name) => ({
          dataset: `${name}.zarr`,
          name,
          coordinateSystem: 'cord',
        })),
      },
      COLLECTION_URL,
    )
    const [s1, s2, s3, s4, s5] = registered.datasets
    const onToggle = vi.fn()
    const { rerender } = render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: registered }}
        loadedUrl={s1!.url}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        beside={{ shown: [s2!], onToggle }}
      />,
    )

    const bar = screen.getByRole('navigation', { name: 'Collection' })
    // Not on the open section itself.
    expect(
      within(bar).queryByRole('button', { name: 'Show s1 beside' }),
    ).not.toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: 'Show s2 beside' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(bar).getByRole('button', { name: 's2' })).toHaveAttribute(
      'data-beside',
      'true',
    )
    fireEvent.click(within(bar).getByRole('button', { name: 'Show s3 beside' }))
    expect(onToggle).toHaveBeenCalledWith(s3)

    // With three shown, the others wait until one closes.
    rerender(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: registered }}
        loadedUrl={s1!.url}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        beside={{ shown: [s2!, s3!, s4!], onToggle }}
      />,
    )
    const full = within(bar).getByRole('button', { name: 'Show s5 beside' })
    expect(full).toBeDisabled()
    expect(full).toHaveAttribute('title', expect.stringContaining('Up to 3 sections'))
    expect(within(bar).getByRole('button', { name: 'Show s4 beside' })).toBeEnabled()
    expect(s5).toBeDefined()
  })

  // A new button would lose focus, and the bar's observer, which marks the
  // previews to read, would go on watching the old one.
  it('keeps each section button, and its focus, as the open section changes', () => {
    const registered = parseDatasetCollection(
      {
        version: 1,
        datasets: ['s1', 's2', 's3'].map((name) => ({
          dataset: `${name}.zarr`,
          name,
          coordinateSystem: 'cord',
        })),
      },
      COLLECTION_URL,
    )
    const [s1, , s3] = registered.datasets
    const bar = (loadedUrl: string | null) => (
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: registered }}
        loadedUrl={loadedUrl}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        beside={{ shown: [], onToggle: vi.fn() }}
      />
    )
    const { rerender } = render(bar(null))
    const button = screen.getByRole('button', { name: 's3' })
    button.focus()

    // s3 can be shown beside s1 once s1 opens, and not once s3 itself opens.
    rerender(bar(s1!.url))
    expect(screen.getByRole('button', { name: 'Show s3 beside' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 's3' })).toBe(button)
    rerender(bar(s3!.url))
    expect(
      screen.queryByRole('button', { name: 'Show s3 beside' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 's3' })).toBe(button)
    expect(button).toHaveFocus()
  })

  // The name was shown as the address encodes it (EXP-246).
  it('names a collection without a name by its file name as it reads', () => {
    render(
      <Bar
        state={{
          status: 'loading',
          url: 'https://example.test/My%20Study/spinal%20cord.json',
        }}
        loadedUrl={null}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText('spinal cord.json')).toBeTruthy()
  })

  it('says when the collection is being read or cannot be opened', () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <Bar
        state={{ status: 'loading', url: COLLECTION_URL }}
        loadedUrl={null}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={onClose}
      />,
    )

    expect(screen.getByRole('status').textContent).toBe('Reading the collection…')
    expect(screen.getByText('collection.json')).toBeTruthy()

    rerender(
      <Bar
        state={{
          status: 'error',
          url: COLLECTION_URL,
          message: 'collection.json: the file answered HTTP 404.',
        }}
        loadedUrl={null}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={onClose}
      />,
    )

    expect(screen.getByRole('alert').textContent).toBe(
      'The collection could not be opened. collection.json: the file answered HTTP 404.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close Collection' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

// An image of one DAPI channel, a 4 × 2 picture of samples at its top.
function pictureReader() {
  return async (): Promise<OpenedPreviewImage> => ({
    info: {
      width: 4,
      height: 2,
      channels: [
        {
          id: 'dapi',
          name: 'DAPI',
          enabled: true,
          color: [0, 0, 255],
          window: { lo: 0, hi: 255 },
          autoContrast: false,
          trueColor: false,
          alphaFromIntensity: true,
        },
      ],
    },
    readChannel: async () => ({
      raster: { kind: 'samples', values: new Uint8Array(8).fill(255) },
    }),
  })
}

describe('CollectionBar previews', () => {
  // Sham A has two cells and scores 3; Sham B scores 8; 1 dpi A is an image.
  function previewLoaders(): CollectionPreviewLoaders {
    const scoreByUrl: Record<string, number> = { [SHAM_A]: 3, [SHAM_B]: 8 }

    return {
      detectSpatialDataset: vi.fn(async (baseUrl: string) =>
        baseUrl === DPI_A
          ? { platform: 'image' as const, baseUrl, imageUrl: baseUrl, checked: [] }
          : {
              platform: 'h5ad' as const,
              baseUrl,
              h5adUrl: baseUrl,
              source: 'zarr' as const,
              checked: [],
            },
      ),
      getSpatialDataset: vi.fn(async (url: string) => ({
        overview: async () => [
          {
            cellId: 'c0',
            position: { x: micrometers(0), y: micrometers(0) },
            transcriptCount: 0,
          },
          {
            cellId: 'c1',
            position: { x: micrometers(5), y: micrometers(5) },
            transcriptCount: 0,
          },
        ],
        // Sham B has two astrocytes; the others one astrocyte, one neuron.
        annotations: async () =>
          url === SHAM_B
            ? [{ id: 'analysis:type:astro', label: 'type: astro', cellIds: ['c0', 'c1'] }]
            : [
                { id: 'analysis:type:astro', label: 'type: astro', cellIds: ['c0'] },
                { id: 'analysis:type:neuron', label: 'type: neuron', cellIds: ['c1'] },
              ],
        geneExpression: async (_bbox: unknown, genes: readonly string[]) => ({
          genes,
          maxCount: scoreByUrl[url] ?? 0,
          elements: [
            {
              id: 'a',
              position: { x: micrometers(0), y: micrometers(0) },
              count: scoreByUrl[url] ?? 0,
            },
          ],
        }),
      })) as unknown as CollectionPreviewLoaders['getSpatialDataset'],
      loadDatasetOverview: vi.fn(),
      loadGeneExpression: vi.fn(),
      loadAnnotations: vi.fn(),
    }
  }

  function renderBar(previews: TestPreviews, props: Partial<BarProps> = {}) {
    return render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        previews={previews}
        {...props}
      />,
    )
  }

  it('previews each dataset up to its own top for the selected genes', async () => {
    const loaders = previewLoaders()
    renderBar({
      loaders,
      genes: ['Aqp4'],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: false,
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    const shamA = within(bar).getByRole('button', { name: /^Sham A\b/ })

    expect(await within(shamA).findByText('preview p99 3')).toBeInTheDocument()
    expect(
      await within(within(bar).getByRole('button', { name: /^Sham B\b/ })).findByText(
        'preview p99 8',
      ),
    ).toBeInTheDocument()
    expect(shamA).toHaveAttribute(
      'title',
      "Sham A is open; top colour from 3, the 99th percentile of the preview's pixels; highest score 3",
    )
    expect(
      await within(within(bar).getByRole('button', { name: '1 dpi A' })).findByText(
        'No cells to preview',
      ),
    ).toBeInTheDocument()

    const scale = bar.querySelector('.collection-bar-scale')
    expect(scale).toHaveTextContent('Aqp4')
    expect(scale).toHaveTextContent('0p99')
    expect(scale?.getAttribute('title')).toMatch(/^Each preview runs up to its own 99th/)
  })

  it('draws the picture of a dataset that is an image, scaled to fit', async () => {
    const drawImage = vi.fn()
    const context = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      putImageData: vi.fn(),
      drawImage,
    }
    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D)
    // jsdom has no ImageData: one that keeps its pixels.
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(readonly data: Uint8ClampedArray) {}
      },
    )
    let finishRead!: () => void
    const reader = pictureReader()
    const readImage = vi.fn<PreviewImageReader>(
      () =>
        new Promise<OpenedPreviewImage | null>((resolve) => {
          finishRead = () => {
            resolve(reader())
          }
        }),
    )

    try {
      renderBar({
        loaders: previewLoaders(),
        readImage,
        genes: [],
        scoreMode: 'sum',
        colorScale: 'plasma',
        annotations: null,
        paused: false,
      })
      const bar = screen.getByRole('navigation', { name: 'Collection' })
      const dpiA = within(bar).getByRole('button', { name: '1 dpi A' })

      // Read in place of cells, not reported as missing them.
      expect(await within(dpiA).findByText('Loading…')).toBeInTheDocument()
      expect(readImage).toHaveBeenCalledWith(DPI_A, expect.any(AbortSignal))
      expect(within(dpiA).queryByText('No cells to preview')).toBe(null)

      finishRead()
      await waitFor(() => {
        expect(drawImage).toHaveBeenCalled()
      })
      expect(within(dpiA).queryByText('Loading…')).toBe(null)
      expect(within(dpiA).queryByText('No cells to preview')).toBe(null)
      // The picture, coloured from its channel: DAPI in blue.
      const drawn = vi.mocked(context.putImageData).mock.calls.at(-1)?.[0] as {
        readonly data: Uint8ClampedArray
      }
      expect([...drawn.data.slice(0, 4)]).toEqual([0, 0, 255, 255])
      // A 112 × 64 preview at one device pixel a CSS pixel, inside 3 px: the
      // 2:1 picture is 106 × 53, centred.
      expect(drawImage).toHaveBeenLastCalledWith(
        expect.any(HTMLCanvasElement),
        3,
        5.5,
        106,
        53,
      )
      expect(context.imageSmoothingQuality).toBe('high')
    } finally {
      contextSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('offers the main view’s contrast once a preview is a picture', async () => {
    const onChange = vi.fn()
    const previews = {
      loaders: previewLoaders(),
      genes: [],
      scoreMode: 'sum' as const,
      colorScale: 'plasma' as const,
      annotations: null,
      paused: false,
    }
    const { rerender } = renderBar(previews, {
      contrast: { value: 'own', onChange },
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    // No picture without a reader.
    await within(bar).findByText('No cells to preview')
    expect(
      within(bar).queryByRole('button', { name: "Use the main view's contrast" }),
    ).toBe(null)

    rerender(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        previews={{ ...previews, readImage: pictureReader() }}
        contrast={{ value: 'own', onChange }}
      />,
    )
    const toggle = await within(bar).findByRole('button', {
      name: "Use the main view's contrast",
    })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveAccessibleDescription(
      "Contrast: each image's preview draws the main view's channels in its own windows. Click to use the main view's windows in every preview, to compare levels across images",
    )

    fireEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith('main')
  })

  it('says why an image has no picture', async () => {
    renderBar({
      loaders: previewLoaders(),
      readImage: () =>
        Promise.reject(new PreviewUnavailableError({ reason: 'image-too-large' })),
      genes: [],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: false,
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    const dpiA = within(bar).getByRole('button', { name: '1 dpi A' })

    expect(
      await within(dpiA).findByText(
        'Image has no level small enough to preview, read when opened',
      ),
    ).toBeInTheDocument()
  })

  it('reports a picture that failed to be read', async () => {
    renderBar({
      loaders: previewLoaders(),
      readImage: () => Promise.reject(new Error('A tile of DAPI could not be read')),
      genes: [],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: false,
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    const dpiA = within(bar).getByRole('button', { name: '1 dpi A' })

    expect(await within(dpiA).findByText('Preview failed')).toBeInTheDocument()
    expect(dpiA.querySelector('.collection-bar-preview')).toHaveAttribute(
      'title',
      'A tile of DAPI could not be read',
    )
  })

  it('puts every preview on one scale when the top is a score', async () => {
    renderBar({
      loaders: previewLoaders(),
      genes: ['Aqp4'],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: false,
      scaleRange: { min: null, max: 20 },
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    const shamA = within(bar).getByRole('button', { name: /^Sham A\b/ })

    expect(await within(shamA).findByText('max 3')).toBeInTheDocument()
    expect(shamA).toHaveAttribute('title', 'Sham A is open; highest score 3')
    const scale = bar.querySelector('.collection-bar-scale')
    expect(scale).toHaveTextContent('020')
    expect(scale).toHaveAttribute(
      'title',
      'Every preview uses this scale, the range set in Gene scale',
    )
  })

  it('shows the tissue only without genes, and names only when turned off', async () => {
    const loaders = previewLoaders()
    renderBar({
      loaders,
      genes: [],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: false,
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })

    // Each of the three opens its dataset, then asks for it again to read
    // the cells.
    await waitFor(() => {
      expect(loaders.getSpatialDataset).toHaveBeenCalledTimes(6)
    })
    expect(bar.querySelector('.collection-bar-scale')).toBe(null)
    expect(within(bar).queryByText(/^(max|top) /)).toBe(null)

    const toggle = within(bar).getByRole('button', { name: 'Previews' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(bar.querySelector('canvas')).toBe(null)
    expect(within(bar).getByRole('button', { name: /^Sham B\b/ })).toHaveTextContent(
      /^Sham B$/,
    )
  })

  it('expands into a grid over the view until a dataset is chosen', async () => {
    const onSelect = vi.fn()
    const onViewChange = vi.fn()
    render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={onSelect}
        onClose={vi.fn()}
        onViewChange={onViewChange}
        previews={{
          loaders: previewLoaders(),
          genes: ['Aqp4'],
          scoreMode: 'sum',
          colorScale: 'plasma',
          annotations: null,
          paused: false,
        }}
      />,
    )
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    const expand = within(bar).getByRole('button', { name: 'Expand collection' })
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    expect(expand).toHaveAccessibleDescription(/in a grid/)
    // Next to the kicker, as icons.
    expect(bar.querySelector('.collection-bar-title')).toContainElement(expand)
    expect(expand).toHaveTextContent('')

    fireEvent.click(expand)

    expect(bar).toHaveClass('is-expanded')
    // What replaced the view is said (ISS-102).
    await waitFor(() => {
      expect(document.getElementById('app-announcer')).toHaveTextContent(
        /^Showing \d+ datasets as a grid$/,
      )
    })
    const collapse = within(bar).getByRole('button', { name: 'Expand collection' })
    expect(collapse).toHaveAttribute('aria-expanded', 'true')
    expect(await within(bar).findByText('preview p99 8')).toBeInTheDocument()

    fireEvent.keyDown(collapse, { key: 'Escape' })
    expect(bar).not.toHaveClass('is-expanded')

    // Escape with focus on the page, as Safari leaves it after a click on
    // Expand, closes the grid too (ISS-101).
    fireEvent.click(within(bar).getByRole('button', { name: 'Expand collection' }))
    expect(bar).toHaveClass('is-expanded')
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(bar).not.toHaveClass('is-expanded')

    fireEvent.click(within(bar).getByRole('button', { name: 'Expand collection' }))
    fireEvent.click(within(bar).getByRole('button', { name: /^Sham B\b/ }))

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ url: SHAM_B }))
    expect(bar).not.toHaveClass('is-expanded')

    // Without previews there is no grid.
    fireEvent.click(within(bar).getByRole('button', { name: 'Expand collection' }))
    fireEvent.click(within(bar).getByRole('button', { name: 'Previews' }))
    expect(bar).not.toHaveClass('is-expanded')
    expect(within(bar).getByRole('button', { name: 'Expand collection' })).toBeDisabled()

    // Each change is reported, for the link.
    expect(onViewChange.mock.calls.map(([view]) => view)).toEqual([
      'grid',
      'row',
      'grid',
      'row',
      'grid',
      'row',
      'grid',
      'names',
    ])

    // Turned back on, the previews return to the row.
    fireEvent.click(within(bar).getByRole('button', { name: 'Previews' }))
    expect(onViewChange).toHaveBeenLastCalledWith('row')
    expect(bar).not.toHaveClass('is-expanded')
  })

  it('sizes the grid previews with its Size slider', async () => {
    const onPreviewSizeChange = vi.fn()
    render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        initialPreviewSize={240}
        onPreviewSizeChange={onPreviewSizeChange}
        previews={{
          loaders: previewLoaders(),
          genes: ['Aqp4'],
          scoreMode: 'sum',
          colorScale: 'plasma',
          annotations: null,
          paused: false,
        }}
      />,
    )
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    // In a row the previews keep their size.
    expect(within(bar).queryByRole('slider')).toBe(null)

    fireEvent.click(within(bar).getByRole('button', { name: 'Expand collection' }))

    const slider = within(bar).getByRole('slider', { name: 'Preview size' })
    expect(slider).toHaveValue('240')
    expect(slider).toHaveAttribute('aria-valuetext', '240 px wide')
    expect(bar.style.getPropertyValue('--collection-preview-size')).toBe('240px')
    expect(await within(bar).findByText('preview p99 8')).toBeInTheDocument()

    fireEvent.change(slider, { target: { value: '400' } })

    expect(onPreviewSizeChange).toHaveBeenLastCalledWith(400)
    expect(slider).toHaveAttribute('aria-valuetext', '400 px wide')
    expect(bar.style.getPropertyValue('--collection-preview-size')).toBe('400px')

    // Collapsed, the slider goes; expanded again, the size is kept.
    fireEvent.click(within(bar).getByRole('button', { name: 'Expand collection' }))
    expect(within(bar).queryByRole('slider')).toBe(null)
    fireEvent.click(within(bar).getByRole('button', { name: 'Expand collection' }))
    expect(within(bar).getByRole('slider', { name: 'Preview size' })).toHaveValue('400')

    // Escape from the slider, which goes with the grid, focuses Expand
    // (ISS-090).
    const sizeSlider = within(bar).getByRole('slider', { name: 'Preview size' })
    sizeSlider.focus()
    fireEvent.keyDown(sizeSlider, { key: 'Escape' })
    expect(within(bar).queryByRole('slider')).toBe(null)
    expect(within(bar).getByRole('button', { name: 'Expand collection' })).toHaveFocus()
  })

  it("opens in the link's view", async () => {
    const onSelect = vi.fn()
    const onViewChange = vi.fn()
    const previews: TestPreviews = {
      loaders: previewLoaders(),
      genes: ['Aqp4'],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: false,
    }
    const { unmount } = render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        initialView="grid"
        previews={previews}
      />,
    )
    const grid = screen.getByRole('navigation', { name: 'Collection' })
    expect(grid).toHaveClass('is-expanded')
    expect(
      within(grid).getByRole('button', { name: 'Expand collection' }),
    ).toHaveAttribute('aria-expanded', 'true')
    expect(await within(grid).findByText('max 8')).toBeInTheDocument()
    unmount()

    render(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={onSelect}
        onClose={vi.fn()}
        initialView="names"
        onViewChange={onViewChange}
        previews={previews}
      />,
    )
    const names = screen.getByRole('navigation', { name: 'Collection' })
    expect(within(names).getByRole('button', { name: 'Previews' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(
      within(names).getByRole('button', { name: 'Expand collection' }),
    ).toBeDisabled()
    expect(names.querySelector('canvas')).toBe(null)

    // Choosing a dataset keeps the names.
    fireEvent.click(within(names).getByRole('button', { name: /^Sham B\b/ }))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ url: SHAM_B }))
    expect(onViewChange).not.toHaveBeenCalled()
    expect(names.querySelector('canvas')).toBe(null)
  })

  it('previews the classes of an annotation set, counting the shown ones', async () => {
    const loaders = previewLoaders()
    renderBar({
      loaders,
      genes: ['Aqp4'],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: {
        groupId: 'analysis:type',
        label: 'type',
        colors: {},
        hiddenIds: new Set(['analysis:type:neuron']),
      },
      paused: false,
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    const shamB = within(bar).getByRole('button', { name: /^Sham B\b/ })

    expect(await within(shamB).findByText('2 cells')).toBeInTheDocument()
    expect(shamB).toHaveAttribute('title', 'Open Sham B; 2 cells in the shown classes')
    expect(
      await within(within(bar).getByRole('button', { name: /^Sham A\b/ })).findByText(
        '1 cell',
      ),
    ).toBeInTheDocument()
    expect(bar.querySelector('.collection-bar-scale')).toHaveTextContent('type1 hidden')
    // The genes are not read while the cells are coloured by the set.
    expect(within(bar).queryByText(/^(max|top) /)).toBe(null)
  })

  it('reads the previews in view only, or every preview, those in view first', async () => {
    // Only Sham B is in view.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        readonly callback: IntersectionObserverCallback
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback
        }
        observe(target: HTMLElement) {
          const isIntersecting = target.dataset.previewUrl === SHAM_B
          this.callback(
            [{ target, isIntersecting } as unknown as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          )
        }
        disconnect() {}
      },
    )
    try {
      const loaders = previewLoaders()
      renderBar(
        {
          loaders,
          genes: ['Aqp4'],
          scoreMode: 'sum',
          colorScale: 'plasma',
          annotations: null,
          paused: false,
        },
        { initialReadAll: false },
      )
      const bar = screen.getByRole('navigation', { name: 'Collection' })
      const shamA = within(bar).getByRole('button', { name: /^Sham A\b/ })
      const readAll = within(bar).getByRole('button', { name: 'Read every preview' })
      expect(readAll).toHaveAttribute('aria-pressed', 'false')

      expect(
        await within(within(bar).getByRole('button', { name: /^Sham B\b/ })).findByText(
          'preview p99 8',
        ),
      ).toBeInTheDocument()
      await act(async () => {})
      expect(
        vi.mocked(loaders.detectSpatialDataset).mock.calls.map(([url]) => url),
      ).toEqual([SHAM_B])
      expect(within(shamA).queryByText('preview p99 3')).toBeNull()

      fireEvent.click(readAll)
      expect(readAll).toHaveAttribute('aria-pressed', 'true')
      expect(await within(shamA).findByText('preview p99 3')).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('waits while the main view loads a dataset', async () => {
    const loaders = previewLoaders()
    const { rerender } = renderBar({
      loaders,
      genes: ['Aqp4'],
      scoreMode: 'sum',
      colorScale: 'plasma',
      annotations: null,
      paused: true,
    })
    await act(async () => {})
    expect(loaders.detectSpatialDataset).not.toHaveBeenCalled()

    rerender(
      <Bar
        state={{ status: 'ready', url: COLLECTION_URL, collection: COLLECTION }}
        loadedUrl={SHAM_A}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        previews={{
          loaders,
          genes: ['Aqp4'],
          scoreMode: 'sum',
          colorScale: 'plasma',
          annotations: null,
          paused: false,
        }}
      />,
    )
    expect(await screen.findByText('preview p99 3')).toBeInTheDocument()
  })
})

describe('CollectionBar order by mean expression', () => {
  const ROOT = 'https://example.test/cortex/'
  const COLLECTION_FILE = `${ROOT}collection.json`
  const urlOf = (name: string) => `${ROOT}${name}.zarr`
  const nameOf = (url: string) => url.slice(ROOT.length).replace('.zarr', '')
  const cortex = parseDatasetCollection(
    {
      version: 1,
      name: 'Cortex',
      datasets: [
        { dataset: 'c1.zarr', name: 'C1', group: 'Cortex' },
        { dataset: 'c2.zarr', name: 'C2', group: 'Cortex' },
        { dataset: 'c3.zarr', name: 'C3', group: 'Cortex' },
        { dataset: 'c4.zarr', name: 'C4', group: 'Cortex' },
        { dataset: 'c5.zarr', name: 'C5', group: 'Cortex' },
        { dataset: 's1.zarr', name: 'S1', group: 'Spinal cord' },
        { dataset: 's2.zarr', name: 'S2', group: 'Spinal cord' },
      ],
    },
    COLLECTION_FILE,
  )

  // What a dataset's read of the gene gives, for a section of four cells: the
  // counts of the cells it lists as expressing, and the cells it says it read.
  interface Read {
    readonly counts: readonly number[]
    readonly cells?: number
  }

  // The loaders, where each dataset reads as `reads` says, once the promise
  // in `gates` for it, if any, settles. C3 is an image.
  function loaders(
    reads: Readonly<Record<string, Read>>,
    gates: Readonly<Record<string, Promise<void>>> = {},
  ): CollectionPreviewLoaders {
    return {
      detectSpatialDataset: vi.fn(async (baseUrl: string) =>
        nameOf(baseUrl) === 'c3'
          ? { platform: 'image' as const, baseUrl, imageUrl: baseUrl, checked: [] }
          : {
              platform: 'h5ad' as const,
              baseUrl,
              h5adUrl: baseUrl,
              source: 'zarr' as const,
              checked: [],
            },
      ),
      getSpatialDataset: vi.fn(async (url: string) => ({
        overview: async () =>
          [0, 1, 2, 3].map((index) => ({
            cellId: `cell${index.toString()}`,
            position: { x: micrometers(index), y: micrometers(0) },
            transcriptCount: 0,
          })),
        geneExpression: async (_bbox: unknown, genes: readonly string[]) => {
          await gates[nameOf(url)]
          const read = reads[nameOf(url)] ?? { counts: [] }

          return {
            genes,
            maxCount: Math.max(0, ...read.counts),
            population: 'expressing' as const,
            ...(read.cells === undefined ? {} : { cellCount: read.cells }),
            elements: read.counts.map((count, index) => ({
              id: `cell${index.toString()}`,
              position: { x: micrometers(index), y: micrometers(0) },
              count,
            })),
          }
        },
      })) as unknown as CollectionPreviewLoaders['getSpatialDataset'],
      loadDatasetOverview: vi.fn(),
      loadGeneExpression: vi.fn(),
      loadAnnotations: vi.fn(),
    }
  }

  function bar(
    previewLoaders: CollectionPreviewLoaders,
    props: Partial<BarProps> = {},
    preview: Partial<TestPreviews> = {},
    collection = cortex,
  ) {
    return (
      <Bar
        state={{ status: 'ready', url: COLLECTION_FILE, collection }}
        loadedUrl={urlOf('c1')}
        pendingUrl={null}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        previews={{
          loaders: previewLoaders,
          genes: ['Aqp4'],
          scoreMode: 'sum',
          colorScale: 'plasma',
          annotations: null,
          paused: false,
          ...preview,
        }}
        {...props}
      />
    )
  }

  const orderButton = (container: HTMLElement) =>
    within(container).queryByRole('button', { name: 'Order by mean expression' })

  // The datasets of a group, in the order the bar lists them.
  const listed = (container: HTMLElement, group: string) =>
    within(within(container).getByRole('group', { name: group }))
      .getAllByRole('button')
      .map(
        (button) =>
          button.querySelector('.collection-bar-dataset-name')?.textContent ??
          button.textContent,
      )

  it('orders each group by the mean over all its cells, and keeps the groups', async () => {
    const onOrderChange = vi.fn()
    render(
      bar(
        loaders({
          // 8 over 4 cells (2) and 9 over 4 (2.25): the mean of the cells with
          // expression alone would rank C1 (8) over C2 (3).
          c1: { counts: [8], cells: 4 },
          c2: { counts: [3, 3, 3], cells: 4 },
          c4: { counts: [4, 4, 4, 4], cells: 4 },
          // Reads without saying how many cells: no mean, however high.
          c5: { counts: [100] },
          s1: { counts: [8], cells: 4 },
          s2: { counts: [36], cells: 4 },
        }),
        { onOrderChange },
      ),
    )
    const nav = screen.getByRole('navigation', { name: 'Collection' })

    // Five sections have their genes read; C3 is an image.
    await waitFor(() => {
      expect(within(nav).getAllByText(/^(preview p99|max) /)).toHaveLength(6)
    })
    expect(within(nav).getByText('No cells to preview')).toBeInTheDocument()

    // In the collection's order until asked.
    expect(listed(nav, 'Cortex')).toEqual(['C1', 'C2', 'C3', 'C4', 'C5'])
    expect(listed(nav, 'Spinal cord')).toEqual(['S1', 'S2'])
    const order = orderButton(nav)!
    expect(order).toHaveAttribute('aria-pressed', 'false')
    expect(order).toHaveAccessibleDescription(
      "Mean expression: click to order each group's datasets by mean of Aqp4 per cell, highest first",
    )

    fireEvent.click(order)

    expect(onOrderChange).toHaveBeenLastCalledWith('expression')
    expect(order).toHaveAttribute('aria-pressed', 'true')
    // C4 (4), C2 (2.25), C1 (2); then C3, an image, and C5, whose read gave
    // no mean, in the collection's order.
    expect(listed(nav, 'Cortex')).toEqual(['C4', 'C2', 'C1', 'C3', 'C5'])
    // Each group is ordered within itself: S2 (9) before S1 (2).
    expect(listed(nav, 'Spinal cord')).toEqual(['S2', 'S1'])
    expect(
      within(nav)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['Cortex', 'Spinal cord'])

    // The mean a dataset is ordered by is in its tooltip, beside the highest
    // score its label shows, which is as before.
    const c2 = within(nav).getByRole('button', { name: /^C2\b/ })
    expect(c2).toHaveAttribute(
      'title',
      expect.stringMatching(/highest score 3; mean of Aqp4 per cell 2\.25$/),
    )
    expect(within(c2).getByText(/^(preview p99|max) 3$/)).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: /^C5\b/ })).toHaveAttribute(
      'title',
      expect.stringMatching(
        /; no mean of Aqp4 per cell: the read did not cover every cell of the section$/,
      ),
    )
    expect(within(nav).getByRole('button', { name: /^C3\b/ })).toHaveAttribute(
      'title',
      'Open C3',
    )

    fireEvent.click(order)

    expect(onOrderChange).toHaveBeenLastCalledWith('collection')
    expect(order).toHaveAttribute('aria-pressed', 'false')
    expect(listed(nav, 'Cortex')).toEqual(['C1', 'C2', 'C3', 'C4', 'C5'])
  })

  it('puts datasets not read yet last, and orders again as their reads land', async () => {
    const trio = parseDatasetCollection(
      {
        version: 1,
        datasets: ['t1', 't2', 't3'].map((name) => ({
          dataset: `${name}.zarr`,
          name: name.toUpperCase(),
          group: 'Cortex',
        })),
      },
      COLLECTION_FILE,
    )
    // Each dataset's genes are read when its gate opens.
    const open: Record<string, () => void> = {}
    const gates = Object.fromEntries(
      ['t1', 't2', 't3'].map((name) => [
        name,
        new Promise<void>((resolve) => {
          open[name] = resolve
        }),
      ]),
    )
    render(
      bar(
        loaders(
          {
            t1: { counts: [20], cells: 4 },
            t2: { counts: [8], cells: 4 },
            t3: { counts: [28], cells: 4 },
          },
          gates,
        ),
        { initialOrder: 'expression' },
        {},
        trio,
      ),
    )
    const nav = screen.getByRole('navigation', { name: 'Collection' })

    // Nothing is scored yet, so the collection's order stands.
    await act(async () => {})
    expect(listed(nav, 'Cortex')).toEqual(['T1', 'T2', 'T3'])

    // T2 (2) is the only one scored, so it comes first.
    await act(async () => {
      open.t2?.()
    })
    await waitFor(() => {
      expect(listed(nav, 'Cortex')).toEqual(['T2', 'T1', 'T3'])
    })

    // T3 (7) takes the lead, T2 stays above T1, which is not read yet...
    await act(async () => {
      open.t3?.()
    })
    await waitFor(() => {
      expect(listed(nav, 'Cortex')).toEqual(['T3', 'T2', 'T1'])
    })

    // ...until T1 (5) is read.
    await act(async () => {
      open.t1?.()
    })
    await waitFor(() => {
      expect(listed(nav, 'Cortex')).toEqual(['T3', 'T1', 'T2'])
    })
  })

  it('is offered only while the previews are coloured by genes', async () => {
    const previewLoaders = loaders({ c1: { counts: [8], cells: 4 } })
    const { rerender } = render(bar(previewLoaders, { initialOrder: 'expression' }))
    const nav = screen.getByRole('navigation', { name: 'Collection' })
    expect(orderButton(nav)).toHaveAttribute('aria-pressed', 'true')

    // Tissue only: no genes to take a mean of.
    rerender(bar(previewLoaders, { initialOrder: 'expression' }, { genes: [] }))
    expect(orderButton(nav)).toBe(null)

    // The classes of an annotation set colour the cells.
    rerender(
      bar(
        previewLoaders,
        { initialOrder: 'expression' },
        {
          annotations: {
            groupId: 'analysis:type',
            label: 'type',
            colors: {},
            hiddenIds: new Set(),
          },
        },
      ),
    )
    expect(orderButton(nav)).toBe(null)
    // Where it is not offered, the datasets are listed as the collection does.
    expect(listed(nav, 'Cortex')).toEqual(['C1', 'C2', 'C3', 'C4', 'C5'])

    rerender(bar(previewLoaders, { initialOrder: 'expression' }))
    expect(orderButton(nav)).toHaveAttribute('aria-pressed', 'true')

    // Previews off.
    fireEvent.click(within(nav).getByRole('button', { name: 'Previews' }))
    expect(orderButton(nav)).toBe(null)
    await act(async () => {})
  })

  it('says what several genes are the mean of', async () => {
    render(bar(loaders({}), {}, { genes: ['Aqp4', 'Gfap'] }))
    const nav = screen.getByRole('navigation', { name: 'Collection' })

    expect(orderButton(nav)).toHaveAccessibleDescription(
      "Mean expression: click to order each group's datasets by mean of the summed expression of 2 genes per cell, highest first",
    )
    await act(async () => {})
  })
})

describe('useDatasetCollection', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('reads the link collection and opens its first dataset with the defaults', async () => {
    const pending = deferred<typeof COLLECTION>()
    const loadCollection = vi.fn(() => pending.promise)
    const onOpenDataset = vi.fn()
    const { result } = renderHook(() =>
      useDatasetCollection({
        initialUrl: COLLECTION_URL,
        linkOpensDataset: false,
        loadCollection,
        loadedDatasetUrl: null,
        onOpenDataset,
      }),
    )

    expect(result.current.state).toEqual({ status: 'loading', url: COLLECTION_URL })
    expect(loadCollection).toHaveBeenCalledWith(COLLECTION_URL, {
      signal: expect.any(AbortSignal),
    })

    await act(async () => {
      pending.resolve(COLLECTION)
      await pending.promise
    })

    expect(result.current.state).toEqual({
      status: 'ready',
      url: COLLECTION_URL,
      collection: COLLECTION,
    })
    expect(onOpenDataset).toHaveBeenCalledWith(SHAM_A, {
      linkState: {
        linkVersion: 2,
        selectedGenes: ['Aqp4'],
        observationColorMode: 'gene-expression',
      },
      ignored: [],
    })
  })

  it('leaves the dataset a link names to the usual load', async () => {
    const onOpenDataset = vi.fn()
    const { result } = renderHook(() =>
      useDatasetCollection({
        initialUrl: COLLECTION_URL,
        linkOpensDataset: true,
        loadCollection: async () => COLLECTION,
        loadedDatasetUrl: null,
        onOpenDataset,
      }),
    )

    await act(async () => {})

    expect(result.current.state.status).toBe('ready')
    expect(onOpenDataset).not.toHaveBeenCalled()
  })

  it('does nothing without a collection in the link', () => {
    const loadCollection = vi.fn(async () => COLLECTION)
    const { result } = renderHook(() =>
      useDatasetCollection({
        initialUrl: undefined,
        linkOpensDataset: false,
        loadCollection,
        loadedDatasetUrl: null,
        onOpenDataset: vi.fn(),
      }),
    )

    expect(result.current.state).toEqual({ status: 'idle' })
    expect(loadCollection).not.toHaveBeenCalled()
  })

  it('closes when a dataset outside the collection loads, or on request', async () => {
    const { result, rerender } = renderHook(
      ({ loadedDatasetUrl }: { loadedDatasetUrl: string | null }) =>
        useDatasetCollection({
          initialUrl: COLLECTION_URL,
          linkOpensDataset: true,
          loadCollection: async () => COLLECTION,
          loadedDatasetUrl,
          onOpenDataset: vi.fn(),
        }),
      { initialProps: { loadedDatasetUrl: null as string | null } },
    )
    await act(async () => {})

    rerender({ loadedDatasetUrl: SHAM_A })
    rerender({ loadedDatasetUrl: DPI_A })
    expect(result.current.state.status).toBe('ready')

    rerender({ loadedDatasetUrl: 'https://example.test/elsewhere.h5ad' })
    expect(result.current.state).toEqual({ status: 'idle' })
  })

  it('reports a collection that cannot be read, until a dataset loads', async () => {
    const { result, rerender } = renderHook(
      ({ loadedDatasetUrl }: { loadedDatasetUrl: string | null }) =>
        useDatasetCollection({
          initialUrl: COLLECTION_URL,
          linkOpensDataset: false,
          loadCollection: async () => {
            throw new Error('collection.json: the file answered HTTP 404.')
          },
          loadedDatasetUrl,
          onOpenDataset: vi.fn(),
        }),
      { initialProps: { loadedDatasetUrl: null as string | null } },
    )
    await act(async () => {})

    expect(result.current.state).toEqual({
      status: 'error',
      url: COLLECTION_URL,
      message: 'collection.json: the file answered HTTP 404.',
    })

    rerender({ loadedDatasetUrl: SHAM_A })
    expect(result.current.state).toEqual({ status: 'idle' })
  })

  it('stops reading when closed', async () => {
    const pending = deferred<typeof COLLECTION>()
    let signal: AbortSignal | undefined
    const onOpenDataset = vi.fn()
    const { result } = renderHook(() =>
      useDatasetCollection({
        initialUrl: COLLECTION_URL,
        linkOpensDataset: false,
        loadCollection: (_url, options) => {
          signal = options?.signal
          return pending.promise
        },
        loadedDatasetUrl: null,
        onOpenDataset,
      }),
    )

    act(() => {
      result.current.close()
    })
    expect(signal?.aborted).toBe(true)

    await act(async () => {
      pending.resolve(COLLECTION)
      await pending.promise
    })
    expect(result.current.state).toEqual({ status: 'idle' })
    expect(onOpenDataset).not.toHaveBeenCalled()
  })
})
