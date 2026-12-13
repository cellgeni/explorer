import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../App'
import { imagePixels, micrometers } from '../../data/coords'
import { clearCollectionDatasets, setDatasetManifest } from '../../data/datasetFiles'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import type { VolumeLayer } from '../../rendering/volumeLayer'
import { parseDatasetCollection } from '../../datasets/datasetCollection'
import {
  parseDatasetManifest,
  type DatasetManifest,
} from '../../datasets/datasetManifest'
import { initialViewerState, useViewerStore } from '../../store/viewerStore'
import {
  appTestDependencies,
  createSpatialDatasetLoaderMock,
  type AppTestDependencyProps,
} from '../../test/appTestHarness'
import type {
  CustomMorphologyLayerLoader,
  SpatialDatasetDetector,
} from '../app-shell/appDependencies'

const deck = vi.hoisted(() => ({ layers: [] as readonly unknown[] }))

// What the 3D view alone hands deck.gl, to see what it draws.
const deckGl = vi.hoisted(() => ({
  volumeLayers: [] as readonly { readonly id: string }[],
}))

vi.mock('@deck.gl/react', () => ({
  DeckGL: ({
    views,
    layers,
  }: {
    readonly views?: { readonly id?: string }
    readonly layers?: readonly { readonly id: string }[]
  }) => {
    deck.layers = layers ?? []
    if (views?.id === 'volume') deckGl.volumeLayers = layers ?? []
    return <div data-testid="deckgl" />
  },
}))

const IMAGE_URL = 'https://example.test/images/embryo.ome.zarr'
const CELLS_URL = 'https://example.test/images/cells.h5ad'

function TestApp(props: AppTestDependencyProps) {
  return <App dependencies={appTestDependencies(props)} />
}

// A one-channel OME-Zarr z-stack whose 3D view reads a 2 × 2 × 2 volume.
function zStackLoader(stack = true): ImagePyramidLoader {
  return {
    url: IMAGE_URL,
    imageWidth: imagePixels(160),
    imageHeight: imagePixels(80),
    tileWidth: imagePixels(256),
    tileHeight: imagePixels(256),
    numLevels: 1,
    tilesForLevel: () => [{ col: 0, row: 0 }],
    tileBounds: () => ({
      minX: micrometers(0),
      maxX: micrometers(80),
      minY: micrometers(0),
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
    ],
    ...(stack
      ? {
          volumeLevels: () => [
            { level: 0, width: 2, height: 2, depth: 2, voxelSize: { x: 0.5, y: 0.5 } },
          ],
          loadVolume: vi.fn(async () => ({
            data: new Uint8Array(8),
            width: 2,
            height: 2,
            depth: 2,
          })),
        }
      : {}),
  } as unknown as ImagePyramidLoader
}

// A CZI-like stack of 16 planes whose loader reads every `planeStride`th.
function stridedStackLoader(): ImagePyramidLoader {
  const loader = zStackLoader()
  const levels = new Map<number, unknown>()

  return {
    ...loader,
    volumePlaneStrides: true,
    volumeLevels: (planeStride = 1) => {
      const known = levels.get(planeStride)
      if (known !== undefined) return known
      const list = [
        {
          level: 0,
          width: 2,
          height: 2,
          depth: Math.ceil(16 / planeStride),
          voxelSize: { x: 0.5, y: 0.5 },
          ...(planeStride === 1 ? {} : { planeStride }),
        },
      ]
      levels.set(planeStride, list)
      return list
    },
    loadVolume: vi.fn(
      async (_level: number, _signal, _onProgress, planeStride: number = 1) => ({
        data: new Uint8Array(4 * Math.ceil(16 / planeStride)),
        width: 2,
        height: 2,
        depth: Math.ceil(16 / planeStride),
      }),
    ),
  } as unknown as ImagePyramidLoader
}

function imageDataset(loader = zStackLoader()) {
  return {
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
}

function detectImage(manifest?: DatasetManifest): SpatialDatasetDetector {
  return async () => ({
    platform: 'image',
    baseUrl: IMAGE_URL,
    imageUrl: IMAGE_URL,
    imageKind: 'ome-zarr',
    ...(manifest === undefined ? {} : { manifest }),
    checked: [],
  })
}

// Waits for the share link to pass `check`. The app writes it 160 ms after
// changes settle (useShareableUrlHash), and later on a slow runner. Only a
// written link names the image's channels, so the link the test opened never
// passes, even when `check` asks for a key to be left out.
async function waitForLink(check: (link: URLSearchParams) => void): Promise<void> {
  await waitFor(
    () => {
      const link = new URLSearchParams(window.location.hash.slice(1))
      expect(link.get('channels')).toBe('Channel:0')
      check(link)
    },
    { timeout: 3_000 },
  )
}

// The Rendering the 3D view draws the image's volume with.
function drawnRenderMode(): string | undefined {
  const [image] = deckGl.volumeLayers as readonly VolumeLayer[]
  return image?.props.renderMode
}

// The 3D view's Rendering buttons, by their labels.
function renderingButton(view: HTMLElement, name: 'Max intensity' | 'Translucent') {
  return within(within(view).getByRole('group', { name: 'Rendering' })).getByRole(
    'button',
    { name },
  )
}

describe('App with a z-stack image', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    useViewerStore.setState(initialViewerState)
  })

  afterEach(() => {
    window.history.replaceState(null, '', '/')
    clearCollectionDatasets()
  })

  it('opens the 3D view a link asks for, and leaves it out of the link in 2D', async () => {
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageView=3d`,
    )

    render(
      <TestApp
        detectSpatialDataset={detectImage()}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    await waitForLink((link) => {
      expect(link.get('imageView')).toBe('3d')
    })

    fireEvent.click(within(view).getByRole('button', { name: '2D View' }))
    expect(screen.queryByRole('region', { name: '3D view' })).not.toBeInTheDocument()
    // The link had imageView=3d, so only the 2D view's write passes.
    await waitForLink((link) => {
      expect(link.has('imageView')).toBe(false)
    })
  })

  it('reads every few planes of a stack as its link says, and keeps Planes in the link', async () => {
    const loader = stridedStackLoader()
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageView=3d&planeStride=4`,
    )

    render(
      <TestApp
        detectSpatialDataset={detectImage()}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset(loader))}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    const planes = within(view).getByRole('combobox', { name: 'Planes' })
    expect((planes as HTMLSelectElement).value).toBe('4')
    await waitFor(() => {
      expect(loader.loadVolume).toHaveBeenCalledWith(
        0,
        expect.any(AbortSignal),
        expect.any(Function),
        4,
      )
    })
    await waitForLink((link) => {
      expect(link.get('planeStride')).toBe('4')
    })

    fireEvent.change(planes, { target: { value: '2' } })
    await waitForLink((link) => {
      expect(link.get('planeStride')).toBe('2')
    })

    // Kept in 2D, for the next 3D view.
    fireEvent.click(within(view).getByRole('button', { name: '2D View' }))
    await waitForLink((link) => {
      expect(link.has('imageView')).toBe(false)
      expect(link.get('planeStride')).toBe('2')
    })

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Image view' })).getByRole('button', {
        name: '3D',
      }),
    )
    const reopened = await screen.findByRole('region', { name: '3D view' })
    fireEvent.change(within(reopened).getByRole('combobox', { name: 'Planes' }), {
      target: { value: '1' },
    })
    await waitForLink((link) => {
      expect(link.get('imageView')).toBe('3d')
      expect(link.has('planeStride')).toBe(false)
    })
  })

  it('leaves a plane stride out of the link of a stack read at every plane', async () => {
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageView=3d&planeStride=4`,
    )

    render(
      <TestApp
        detectSpatialDataset={detectImage()}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    expect(within(view).queryByRole('combobox', { name: 'Planes' })).toBeNull()
    await waitForLink((link) => {
      expect(link.get('imageView')).toBe('3d')
      expect(link.has('planeStride')).toBe(false)
    })
  })

  it("opens in 3D for a manifest's default, and writes 2D to undo it", async () => {
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}`,
    )
    const manifest = parseDatasetManifest(
      {
        version: 1,
        platform: 'image',
        files: { image: IMAGE_URL },
        defaults: { imageView: '3d' },
      },
      'https://example.test/images/embryo.json',
    )

    render(
      <TestApp
        detectSpatialDataset={detectImage(manifest)}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    // The manifest's view, so the link leaves it out.
    await waitForLink((link) => {
      expect(link.has('imageView')).toBe(false)
    })

    fireEvent.click(within(view).getByRole('button', { name: '2D View' }))
    await waitForLink((link) => {
      expect(link.get('imageView')).toBe('2d')
    })
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: '3D view' })).not.toBeInTheDocument()
    })
  })

  it('renders translucent as its link says, and keeps Rendering in the link across 2D', async () => {
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageView=3d&imageRendering=translucent`,
    )

    render(
      <TestApp
        detectSpatialDataset={detectImage()}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    expect(renderingButton(view, 'Translucent')).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => {
      expect(drawnRenderMode()).toBe('translucent')
    })
    await waitForLink((link) => {
      expect(link.get('imageRendering')).toBe('translucent')
    })

    fireEvent.click(renderingButton(view, 'Max intensity'))
    await waitForLink((link) => {
      expect(link.get('imageView')).toBe('3d')
      expect(link.has('imageRendering')).toBe(false)
    })

    // Kept in 2D, for the next 3D view.
    fireEvent.click(renderingButton(view, 'Translucent'))
    fireEvent.click(within(view).getByRole('button', { name: '2D View' }))
    await waitForLink((link) => {
      expect(link.has('imageView')).toBe(false)
      expect(link.get('imageRendering')).toBe('translucent')
    })

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Image view' })).getByRole('button', {
        name: '3D',
      }),
    )
    const reopened = await screen.findByRole('region', { name: '3D view' })
    expect(renderingButton(reopened, 'Translucent')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it("renders as a manifest's default says, over a link value it cannot read, and writes Max intensity to undo it", async () => {
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageRendering=flat`,
    )
    const manifest = parseDatasetManifest(
      {
        version: 1,
        platform: 'image',
        files: { image: IMAGE_URL },
        defaults: { imageView: '3d', imageRendering: 'translucent' },
      },
      'https://example.test/images/embryo.json',
    )

    render(
      <TestApp
        detectSpatialDataset={detectImage(manifest)}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    expect(renderingButton(view, 'Translucent')).toHaveAttribute('aria-pressed', 'true')
    // The manifest's Rendering, so the link leaves it out.
    await waitForLink((link) => {
      expect(link.has('imageRendering')).toBe(false)
    })

    fireEvent.click(renderingButton(view, 'Max intensity'))
    await waitForLink((link) => {
      expect(link.get('imageRendering')).toBe('mip')
    })
  })

  it("renders every dataset of a collection as the collection's default says", async () => {
    const otherUrl = 'https://example.test/images/other.ome.zarr'
    const collectionUrl = 'https://example.test/images/collection.json'
    window.history.replaceState(null, '', `/?collection=${collectionUrl}`)
    const collection = parseDatasetCollection(
      {
        version: 1,
        datasets: [
          { dataset: 'embryo.ome.zarr', name: 'Embryo' },
          { dataset: 'other.ome.zarr', name: 'Other' },
        ],
        defaults: { imageRendering: 'translucent' },
      },
      collectionUrl,
    )
    // The datasets' manifests open them in 3D, at Max intensity, which the
    // collection's Rendering replaces.
    const manifest = parseDatasetManifest(
      {
        version: 1,
        platform: 'image',
        files: { image: IMAGE_URL },
        defaults: { imageView: '3d', imageRendering: 'mip' },
      },
      'https://example.test/images/embryo.json',
    )

    render(
      <TestApp
        loadCollection={vi.fn(async () => collection)}
        detectSpatialDataset={async (baseUrl) => ({
          ...(await detectImage(manifest)(baseUrl)),
          baseUrl,
        })}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })
    expect(renderingButton(view, 'Translucent')).toHaveAttribute('aria-pressed', 'true')
    await waitForLink((link) => {
      expect(link.get('dataset')).toBe(IMAGE_URL)
      expect(link.has('imageRendering')).toBe(false)
    })

    // Max intensity in the first; the next opens with the collection's.
    fireEvent.click(renderingButton(view, 'Max intensity'))
    await waitForLink((link) => {
      expect(link.get('imageRendering')).toBe('mip')
    })
    const bar = screen.getByRole('navigation', { name: 'Collection' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Other' }))

    await waitForLink((link) => {
      expect(link.get('dataset')).toBe(otherUrl)
      expect(link.get('imageView')).toBe(null)
      expect(link.has('imageRendering')).toBe(false)
    })
    const next = await screen.findByRole('region', { name: '3D view' })
    expect(renderingButton(next, 'Translucent')).toHaveAttribute('aria-pressed', 'true')
  })

  it('draws a custom layer’s z-stack with the image, placed and at its own opacity', async () => {
    const layerUrl = 'https://example.test/images/stain.ome.zarr'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageView=3d&customImageUrl=${encodeURIComponent(layerUrl)}&customImageOpacity=0.5`,
    )
    // The stain is a 2 x 2 x 2 stack of 1 um voxels, twice the image's 0.5.
    const stackLayer = async (url: string): Promise<MorphologyImage> => {
      const loader = {
        ...zStackLoader(),
        url,
        volumeLevels: () => [
          { level: 0, width: 2, height: 2, depth: 2, voxelSize: { x: 1, y: 1, z: 1 } },
        ],
      } as unknown as ImagePyramidLoader
      const channel = {
        id: 'Channel:0',
        index: 0,
        name: 'Stain',
        color: [255, 255, 255] as const,
        contrast: { min: 0, max: 255 },
      }

      return {
        url,
        loader,
        channels: [channel],
        channelLoaders: [{ info: channel, loader }],
      }
    }
    const loadCustomMorphologyLayer = vi.fn<CustomMorphologyLayerLoader>(stackLayer)

    render(
      <TestApp
        detectSpatialDataset={detectImage()}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
        loadCustomMorphologyLayer={loadCustomMorphologyLayer}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })

    await waitFor(() => {
      expect(deck.layers).toHaveLength(2)
    })

    const [image, layer] = deck.layers as readonly VolumeLayer[]

    expect(image?.props).toMatchObject({ id: 'volume', opacity: 1 })
    // Both start at the dataset's origin: the image is 1 x 1 x 1 um, the stain
    // 2 x 2 x 2, so its centre is half a micrometre further along x and z and
    // up, with world y falling as rows go down.
    expect(layer?.props).toMatchObject({
      id: 'volume:custom-layer:1',
      extent: [2, 2, 2],
      offset: [0.5, -0.5, 0.5],
      opacity: 0.5,
    })
    expect(within(view).getByText('stain.ome.zarr: 2 × 2 × 2 voxels')).toBeInTheDocument()
  })

  it('says a custom layer that is not a z-stack is left out of the 3D view', async () => {
    const flatUrl = 'https://example.test/images/he.ome.tif'
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(IMAGE_URL)}&imageView=3d&customImageUrl=${encodeURIComponent(flatUrl)}`,
    )
    const loadCustomMorphologyLayer = vi.fn<CustomMorphologyLayerLoader>(async (url) => {
      const loader = { ...zStackLoader(false), url } as unknown as ImagePyramidLoader
      const channel = {
        id: 'Channel:0',
        index: 0,
        name: 'Stain',
        color: [255, 255, 255] as const,
        contrast: { min: 0, max: 255 },
      }

      return {
        url,
        loader,
        channels: [channel],
        channelLoaders: [{ info: channel, loader }],
      }
    })

    render(
      <TestApp
        detectSpatialDataset={detectImage()}
        getSpatialDataset={createSpatialDatasetLoaderMock(imageDataset())}
        loadCustomMorphologyLayer={loadCustomMorphologyLayer}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })

    expect(
      await within(view).findByText(
        'he.ome.tif is not a z-stack, so it is left out of the 3D view.',
      ),
    ).toBeInTheDocument()
    expect(deck.layers).toHaveLength(1)
  })
})

// An AnnData table placing three cells in 3D, with a z-stack as its image.
function cellsDataset() {
  const loader = {
    ...zStackLoader(),
    // Planes 1 µm apart, so a cell's z has a place in the volume.
    volumeLevels: () => [
      { level: 0, width: 2, height: 2, depth: 2, voxelSize: { x: 0.5, y: 0.5, z: 1 } },
    ],
  } as unknown as ImagePyramidLoader

  return {
    meta: vi.fn(async () => ({
      platform: 'h5ad' as const,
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
    overview: vi.fn(async () => [
      {
        cellId: 'cell-a',
        position: { x: micrometers(10), y: micrometers(10) },
        z: 0.5,
        transcriptCount: 0,
      },
      {
        cellId: 'cell-b',
        position: { x: micrometers(40), y: micrometers(20) },
        z: 1,
        transcriptCount: 0,
      },
      {
        cellId: 'cell-c',
        position: { x: micrometers(70), y: micrometers(30) },
        z: 1.5,
        transcriptCount: 0,
      },
    ]),
    genePanel: vi.fn(async () => []),
    annotationGroups: vi.fn(async () => []),
    annotations: vi.fn(async () => []),
    metadataTracks: vi.fn(async () => []),
    embeddingOptions: vi.fn(async () => []),
    embeddings: vi.fn(async () => []),
    image: vi.fn(async () => ({ kind: 'pyramid' as const, loader })),
  }
}

describe('App with cells and a z-stack image', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    useViewerStore.setState(initialViewerState)
    deckGl.volumeLayers = []
  })

  afterEach(() => {
    window.history.replaceState(null, '', '/')
    setDatasetManifest(CELLS_URL, undefined)
    clearCollectionDatasets()
  })

  it('draws the cells with the volume, at their own z, and the Cells checkbox hides them', async () => {
    // The table's manifest names the image, as detection records it.
    const manifest = parseDatasetManifest(
      {
        version: 1,
        platform: 'h5ad',
        files: { h5ad: CELLS_URL, image: IMAGE_URL },
      },
      'https://example.test/cells.json',
    )
    setDatasetManifest(CELLS_URL, manifest)
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(CELLS_URL)}&imageView=3d`,
    )

    render(
      <TestApp
        detectSpatialDataset={async (baseUrl) => ({
          platform: 'h5ad',
          baseUrl,
          h5adUrl: baseUrl,
          manifest,
          checked: [],
        })}
        getSpatialDataset={createSpatialDatasetLoaderMock(cellsDataset())}
      />,
    )

    const view = await screen.findByRole('region', { name: '3D view' })

    expect(await within(view).findByText('Cells: 3, at their own z.')).toBeTruthy()
    await waitFor(() => {
      expect(deckGl.volumeLayers.map((layer) => layer.id)).toContain('volume-cells')
    })

    fireEvent.click(screen.getByRole('checkbox', { name: 'Show Cells' }))
    await waitFor(() => {
      expect(deckGl.volumeLayers.map((layer) => layer.id)).not.toContain('volume-cells')
    })
    expect(within(view).queryByText(/^Cells: /)).toBeNull()
  })

  it("places the cells in the dataset image's volume, whatever a custom layer's offset", async () => {
    const layerUrl = 'https://example.test/images/stain.ome.zarr'
    const manifest = parseDatasetManifest(
      {
        version: 1,
        platform: 'h5ad',
        files: { h5ad: CELLS_URL, image: IMAGE_URL },
      },
      'https://example.test/cells.json',
    )
    setDatasetManifest(CELLS_URL, manifest)
    window.history.replaceState(
      null,
      '',
      `/#xv=2&dataset=${encodeURIComponent(CELLS_URL)}&imageView=3d&customImageUrl=${encodeURIComponent(layerUrl)}`,
    )
    // A 2 x 2 x 2 stack of 1 um voxels against the image's 0.5 um by 0.5 um by 1 um
    // planes, so its box is centred away from the image's.
    const stackLayer = async (url: string): Promise<MorphologyImage> => {
      const loader = {
        ...zStackLoader(),
        url,
        volumeLevels: () => [
          { level: 0, width: 2, height: 2, depth: 2, voxelSize: { x: 1, y: 1, z: 1 } },
        ],
      } as unknown as ImagePyramidLoader
      const channel = {
        id: 'Channel:0',
        index: 0,
        name: 'Stain',
        color: [255, 255, 255] as const,
        contrast: { min: 0, max: 255 },
      }

      return {
        url,
        loader,
        channels: [channel],
        channelLoaders: [{ info: channel, loader }],
      }
    }

    render(
      <TestApp
        detectSpatialDataset={async (baseUrl) => ({
          platform: 'h5ad',
          baseUrl,
          h5adUrl: baseUrl,
          manifest,
          checked: [],
        })}
        getSpatialDataset={createSpatialDatasetLoaderMock(cellsDataset())}
        loadCustomMorphologyLayer={vi.fn<CustomMorphologyLayerLoader>(stackLayer)}
      />,
    )

    await screen.findByRole('region', { name: '3D view' })
    await waitFor(() => {
      expect(deckGl.volumeLayers.map((layer) => layer.id)).toEqual([
        'volume',
        'volume:custom-layer:1',
        'volume-cells',
      ])
    })

    const layers = deckGl.volumeLayers as readonly VolumeLayer[]

    // The layer's box is offset from the image's, which stays centred.
    expect(layers[1]?.props.offset).toEqual([0.5, -0.5, 0])
    // The cells' x, y and z are in the image's box (1 x 1 x 2 um): cell-a at
    // (10, 10) um of 80 x 40 um is 1/8 across and 1/4 down, and its own z of
    // 0.5 um is half a micrometre from the near face of a 2 um box.
    const positions = (
      layers[2]?.props as unknown as {
        readonly data: {
          readonly attributes: { readonly getPosition: { readonly value: Float32Array } }
        }
      }
    ).data.attributes.getPosition.value

    expect(Array.from(positions.slice(0, 3))).toEqual([-0.375, 0.25, -0.5])
  })
})
