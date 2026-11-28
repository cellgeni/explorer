import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LinkedViewChannel } from '../../components/linkedView'
import type { MorphologyCanvasProps } from '../../components/MorphologyCanvas'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage, MorphologyImageChannel } from '../../data/morphologyImage'
import type { DatasetCollectionEntry } from '../../datasets/datasetCollection'
import { previewBounds, type PreviewCells } from './collectionPreviewData'
import type { CollectionPreviewStore, PreviewEntry } from './collectionPreviewStore'
import { LinkedSections, type LinkedSectionsColoring } from './LinkedSections'
import { LINKED } from './linkedSectionsModel'
import type { PanelImage } from './panelImage'
import type { PanelImageLoaders } from './usePanelImage'

interface DeckProps {
  readonly layers?: readonly {
    readonly id: string
    readonly props: { readonly radiusMaxPixels?: number }
  }[]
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
  note: null,
  error: null,
}

function fakeStore(url: string, entry: Partial<PreviewEntry>) {
  const built = { ...NO_ENTRY, ...entry }

  return {
    subscribe: () => () => undefined,
    getVersion: () => 0,
    valueRange: <T,>(track: T): T => track,
    entry: (entryUrl: string) => (entryUrl === url ? built : NO_ENTRY),
  } as unknown as CollectionPreviewStore
}

const SECTION: DatasetCollectionEntry = {
  path: 's2.h5ad',
  url: 'https://example.test/s2.h5ad',
  name: 's2',
  coordinateSystem: 'block',
}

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
  } = {},
) {
  rendered.decks.length = 0
  rendered.canvases.length = 0
  const { image, imageOpacity, pointSizeFullViewScale } = options

  render(
    <LinkedSections
      panels={[
        {
          entry: SECTION,
          panel: {
            url: SECTION.url,
            link: LINKED,
            ...(image === undefined ? {} : { image: 'cells' as const }),
          },
        },
      ]}
      store={fakeStore(SECTION.url, { cells: options.cells ?? cellsAt() })}
      channel={new LinkedViewChannel()}
      coloring={COLORING}
      cellPointScale={1}
      {...(pointSizeFullViewScale === undefined ? {} : { pointSizeFullViewScale })}
      {...(imageOpacity === undefined ? {} : { imageOpacity })}
      {...(image === undefined ? {} : { imageLoaders: imageLoaders(image) })}
      hoverTooltips
      onOpen={vi.fn()}
      onClose={vi.fn()}
      onLinkChange={vi.fn()}
      onViewReport={vi.fn()}
    />,
  )
  await act(async () => {})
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
