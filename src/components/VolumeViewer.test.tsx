import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { OrbitViewState } from '@deck.gl/core'
import { describe, expect, it, vi } from 'vitest'
import type { ImagePyramidVolumeLevel } from '../data/imagePyramid'
import { volumeTextureData } from '../data/imageVolume'
import type { OverviewCellDatum, TranscriptPointDatum } from '../rendering/deckLayerTypes'
import type { VolumeLayer, VolumeLayerChannel } from '../rendering/volumeLayer'
import {
  VOLUME_CELLS_LAYER_ID,
  VOLUME_TRANSCRIPTS_LAYER_ID,
} from '../rendering/volumeOverlayLayers'
import { ScreenshotRunner } from '../features/screenshot/screenshotRunner'
import { VolumeViewer, type VolumeViewerProps } from './VolumeViewer'
import type { VolumeOverlay } from './volumeOverlayPicking'
import {
  fittedVolumeViewState,
  volumeLayerStatus,
  volumeSceneExtent,
  volumeStatus,
  type VolumeViewerLayer,
} from './volumeViewerModel'

interface DeckGlMockProps {
  readonly layers?: readonly unknown[]
  readonly viewState?: OrbitViewState
  readonly onViewStateChange?: (change: { readonly viewState: OrbitViewState }) => void
  readonly onLoad?: () => void
  readonly onDeviceInitialized?: () => void
  readonly onError?: (error: Error) => void
  readonly onHover?: (info: unknown) => void
  readonly onClick?: (info: unknown) => void
}

const deckGlMock = vi.hoisted(() => ({
  layers: [] as readonly unknown[],
  props: {} as DeckGlMockProps,
}))

// deck.gl's event root takes keyboard focus, as mjolnir.js sets it up.
vi.mock('@deck.gl/react', () => ({
  DeckGL: (props: DeckGlMockProps) => {
    deckGlMock.layers = props.layers ?? []
    deckGlMock.props = props
    return <div className="deck-events-root" data-testid="deckgl" tabIndex={0} />
  },
}))

const LEVEL: ImagePyramidVolumeLevel = {
  level: 1,
  width: 256,
  height: 128,
  depth: 64,
  voxelSize: { x: 2, y: 2 },
}

const CHANNEL: VolumeLayerChannel = {
  texture: volumeTextureData({
    data: new Uint8Array(8),
    width: 2,
    height: 2,
    depth: 2,
  }),
  color: [255, 0, 0],
  contrastMin: 0,
  contrastMax: 255,
}

function renderViewer(overrides: Partial<VolumeViewerProps> = {}) {
  const onClose = vi.fn()

  render(
    <VolumeViewer
      level={LEVEL}
      levelCount={3}
      channels={[CHANNEL]}
      enabledChannelCount={1}
      progress={null}
      error={null}
      onClose={onClose}
      {...overrides}
    />,
  )

  return { onClose, view: screen.getByRole('region', { name: '3D view' }) }
}

// A custom layer's volume of 16 x 8 x 4 voxels of 4 um, planes 8 um apart.
const LAYER_CHANNEL: VolumeLayerChannel = {
  ...CHANNEL,
  color: [0, 255, 0],
  contrastMax: 100,
}

const LAYER: VolumeViewerLayer = {
  id: 'custom-layer:1',
  label: 'stain.ome.tif',
  level: { level: 0, width: 16, height: 8, depth: 4, voxelSize: { x: 4, y: 4, z: 8 } },
  levelCount: 2,
  channels: [LAYER_CHANNEL],
  enabledChannelCount: 1,
  progress: null,
  error: null,
  sharesBudget: false,
  leftOut: null,
  offset: [100, -20, 5],
  opacity: 0.5,
}

function drawnVolumes(): readonly VolumeLayer[] {
  return deckGlMock.layers as readonly VolumeLayer[]
}

function volumeLayer(): VolumeLayer {
  const layer = deckGlMock.layers[0] as VolumeLayer | undefined

  if (layer === undefined) {
    throw new Error('No volume layer was drawn.')
  }

  return layer
}

describe('VolumeViewer', () => {
  it('draws the channels and says which level it shows', () => {
    const { view } = renderViewer()

    expect(volumeLayer().props).toMatchObject({
      channels: [CHANNEL],
      extent: [512, 256, 128],
      renderMode: 'mip',
    })
    expect(within(view).getByText('Level 2 of 3, 256 × 128 × 64 voxels')).toBeTruthy()
  })

  it('says when the image gives no spacing between planes', () => {
    const { view } = renderViewer()

    expect(
      within(view).getByText(
        'The image gives no spacing between planes, so each plane is drawn as thick as a pixel is wide.',
      ),
    ).toBeTruthy()
  })

  it('does not, when it does', () => {
    const { view } = renderViewer({
      level: { ...LEVEL, voxelSize: { x: 2, y: 2, z: 5 } },
    })

    expect(within(view).queryByText(/gives no spacing between planes/)).toBeNull()
  })

  describe('with custom image layers', () => {
    it('draws each layer as a volume of its own, added to the image’s', () => {
      renderViewer({ layers: [LAYER] })

      const [image, layer] = drawnVolumes()

      expect(drawnVolumes()).toHaveLength(2)
      // The image's volume stays where it was, at the origin.
      expect(image?.props).toMatchObject({ id: 'volume', extent: [512, 256, 128] })
      expect(layer?.props).toMatchObject({
        id: 'volume:custom-layer:1',
        channels: [LAYER_CHANNEL],
        // 16 x 8 x 4 voxels of 4, 4 and 8 um.
        extent: [64, 32, 32],
        offset: [100, -20, 5],
        opacity: 0.5,
      })
      // Both are added to what is already drawn, so a volume does not hide
      // another; a single volume is drawn without. Either way no volume
      // writes depth, which would hide the cells and transcripts after them.
      expect(image?.props.parameters).toMatchObject({ blend: true })
      expect(layer?.props.parameters).toMatchObject({
        blend: true,
        blendColorSrcFactor: 'one',
        blendColorDstFactor: 'one',
        cullMode: 'back',
        depthWriteEnabled: false,
        depthCompare: 'always',
      })
    })

    it('draws the image on its own as it always did', () => {
      renderViewer({ layers: [] })

      expect(drawnVolumes()).toHaveLength(1)
      expect(volumeLayer().props.parameters).toEqual({
        cullMode: 'back',
        depthWriteEnabled: false,
        depthCompare: 'always',
      })
      expect(volumeLayer().props.opacity).toBe(1)
    })

    it('stretches the layers’ depth and their z offsets with the image’s', () => {
      const { view } = renderViewer({ layers: [LAYER] })

      fireEvent.change(within(view).getByRole('slider', { name: 'Depth' }), {
        target: { value: '2' },
      })

      expect(drawnVolumes()[1]?.props).toMatchObject({
        extent: [64, 32, 128],
        offset: [100, -20, 20],
      })
    })

    it('fits the view to every volume, around the image’s centre', () => {
      renderViewer()
      const alone = deckGlMock.props.viewState

      cleanup()
      // A layer 1,000 units to the right of the image's centre, which the
      // view zooms out to hold; it still looks at the image's centre.
      renderViewer({ layers: [{ ...LAYER, offset: [1000, 0, 0] }] })
      const fitted = deckGlMock.props.viewState

      expect(fitted?.target).toEqual([0, 0, 0])
      expect(fitted?.zoom).toBeLessThan(alone?.zoom ?? 0)
      expect(fitted).toEqual(
        fittedVolumeViewState(
          volumeSceneExtent(
            [512, 256, 128],
            [{ extent: [64, 32, 32], offset: [1000, 0, 0] }],
          ),
          { width: 800, height: 600 },
        ),
      )
    })

    it('leaves out a layer that is hidden, has nothing read, or has no level', () => {
      renderViewer({
        layers: [
          { ...LAYER, id: 'hidden', opacity: 0 },
          { ...LAYER, id: 'reading', channels: [] },
          { ...LAYER, id: 'none', level: null },
        ],
      })

      expect(drawnVolumes()).toHaveLength(1)
    })

    it('draws the layers when the image’s own volume is hidden', () => {
      renderViewer({ imageOpacity: 0, layers: [LAYER] })

      expect(drawnVolumes().map((layer) => layer.props.id)).toEqual([
        'volume:custom-layer:1',
      ])
      // Alone, so drawn as a single volume is: not added to anything.
      expect(drawnVolumes()[0]?.props.parameters).not.toHaveProperty('blend')
    })

    it('says each layer’s level, and why a layer is left out', () => {
      const { view } = renderViewer({
        layers: [
          LAYER,
          {
            ...LAYER,
            id: 'flat',
            label: 'he.ome.tif',
            level: null,
            channels: [],
            leftOut: 'not-stack',
          },
        ],
      })

      expect(
        within(view).getByText('stain.ome.tif: Level 1 of 2, 16 × 8 × 4 voxels'),
      ).toBeTruthy()
      expect(
        within(view).getByText(
          'he.ome.tif is not a z-stack, so it is left out of the 3D view.',
        ),
      ).toBeTruthy()
    })

    it('says when a level is coarser because the volumes share the memory', () => {
      const { view } = renderViewer({
        sharesBudget: true,
        layers: [{ ...LAYER, sharesBudget: true }],
      })

      expect(
        within(view).getByText(
          /^Level 2 of 3, 256 × 128 × 64 voxels\. Coarser than it would be alone/,
        ),
      ).toBeTruthy()
      expect(
        within(view).getByText(
          /^stain\.ome\.tif: Level 1 of 2, 16 × 8 × 4 voxels\. Coarser than it would be alone/,
        ),
      ).toBeTruthy()
    })

    it('reports a layer’s read error under its own name, and its missing plane spacing', () => {
      const { view } = renderViewer({
        layers: [
          {
            ...LAYER,
            level: { ...LAYER.level!, voxelSize: { x: 4, y: 4 } },
            error: 'Could not read Stain in 3D: HTTP 404',
          },
        ],
      })

      expect(within(view).getByText('Could not read Stain in 3D: HTTP 404')).toBeTruthy()
      expect(
        within(view).getByText(
          /^stain\.ome\.tif: The image gives no spacing between planes/,
        ),
      ).toBeTruthy()
    })
  })

  it('offers every few planes when the stack can be read so, and says which it shows', () => {
    expect(
      within(renderViewer().view).queryByRole('combobox', { name: 'Planes' }),
    ).toBeNull()
    cleanup()

    const onPlaneStrideChange = vi.fn()
    const { view } = renderViewer({
      level: { ...LEVEL, depth: 16, planeStride: 4 },
      planeStride: 4,
      planeStrides: [1, 2, 4, 8],
      onPlaneStrideChange,
    })
    const planes = within(view).getByRole('combobox', { name: 'Planes' })

    expect((planes as HTMLSelectElement).value).toBe('4')
    expect(
      within(planes)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Every plane', 'Every 2nd', 'Every 4th', 'Every 8th'])
    expect(
      within(view).getByText('Level 2 of 3, 256 × 128 × 16 voxels from every 4th plane'),
    ).toBeTruthy()
    // Planes of unknown spacing: each of the 16 as thick as 4 pixels are wide.
    expect(volumeLayer().props.extent).toEqual([512, 256, 128])

    fireEvent.change(planes, { target: { value: '8' } })
    expect(onPlaneStrideChange).toHaveBeenCalledWith(8)
  })

  it('switches to translucent rendering, with an opacity control', () => {
    const { view } = renderViewer()

    expect(within(view).queryByRole('slider', { name: 'Opacity' })).toBeNull()
    fireEvent.click(within(view).getByRole('button', { name: 'Translucent' }))

    fireEvent.change(within(view).getByRole('slider', { name: 'Opacity' }), {
      target: { value: '80' },
    })
    expect(volumeLayer().props).toMatchObject({ renderMode: 'translucent', density: 0.8 })
  })

  it('opens with the Rendering it is given, and tells of another', () => {
    const onRenderModeChange = vi.fn()
    const { view } = renderViewer({
      initialRenderMode: 'translucent',
      onRenderModeChange,
    })

    expect(volumeLayer().props).toMatchObject({ renderMode: 'translucent', density: 0.5 })
    expect(within(view).getByRole('slider', { name: 'Opacity' })).toBeTruthy()
    expect(onRenderModeChange).not.toHaveBeenCalled()

    fireEvent.click(within(view).getByRole('button', { name: 'Max intensity' }))
    expect(onRenderModeChange).toHaveBeenCalledWith('mip')
    expect(volumeLayer().props.renderMode).toBe('mip')
  })

  it('stretches depth', () => {
    const { view } = renderViewer()

    fireEvent.change(within(view).getByRole('slider', { name: 'Depth' }), {
      target: { value: '2' },
    })

    expect(volumeLayer().props.extent).toEqual([512, 256, 512])
    expect(within(view).getByText('×4')).toBeTruthy()
  })

  it('moves from the keyboard on its named canvas, and Home resets it (EXP-319)', () => {
    const { view } = renderViewer()
    const canvas = within(view).getByRole('img', { name: '3D view canvas area' })

    expect(canvas).toHaveAttribute('tabindex', '0')
    expect(canvas).toHaveAccessibleDescription(
      'Shift+arrows rotate · Arrows pan · + and − zoom · X, Y, Z look along an axis · Home resets',
    )
    // deck.gl's own root, which takes the keys the canvas hands it, leaves
    // the Tab order once loaded.
    act(() => {
      deckGlMock.props.onLoad?.()
    })
    expect(within(view).getByTestId('deckgl')).toHaveAttribute('tabindex', '-1')

    const fitted = deckGlMock.props.viewState
    act(() => {
      deckGlMock.props.onViewStateChange?.({
        viewState: { ...fitted!, rotationOrbit: 90 },
      })
    })
    expect(deckGlMock.props.viewState?.rotationOrbit).toBe(90)
    fireEvent.keyDown(canvas, { key: 'Home', code: 'Home' })
    expect(deckGlMock.props.viewState).toEqual(fitted)
  })

  it('opens at the camera it is given, and tells of a moved one once it rests (plan 9)', () => {
    vi.useFakeTimers()
    try {
      const onCameraChange = vi.fn()
      const { view } = renderViewer({
        initialCamera: {
          target: [1, 2, 3],
          zoom: -1.5,
          rotationX: 10,
          rotationOrbit: 20,
        },
        onCameraChange,
      })

      expect(deckGlMock.props.viewState).toEqual({
        target: [1, 2, 3],
        zoom: -1.5,
        rotationX: 10,
        rotationOrbit: 20,
      })
      // Opening is not a change.
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(onCameraChange).not.toHaveBeenCalled()

      for (const rotationOrbit of [40, 60, 90]) {
        act(() => {
          deckGlMock.props.onViewStateChange?.({
            viewState: { ...deckGlMock.props.viewState!, rotationOrbit },
          })
        })
      }
      act(() => {
        vi.advanceTimersByTime(180)
      })
      expect(onCameraChange).toHaveBeenCalledTimes(1)
      expect(onCameraChange).toHaveBeenLastCalledWith({
        target: [1, 2, 3],
        zoom: -1.5,
        rotationX: 10,
        rotationOrbit: 90,
      })

      // Home fits the view again, which the link keeps as no camera.
      const canvas = within(view).getByRole('img', { name: '3D view canvas area' })
      fireEvent.keyDown(canvas, { key: 'Home', code: 'Home' })
      act(() => {
        vi.advanceTimersByTime(180)
      })
      expect(onCameraChange).toHaveBeenLastCalledWith(null)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows where x, y and z point as the view turns', () => {
    const { view } = renderViewer()
    const axisEnd = (name: string) => {
      const line = view.querySelector(`.orbit-axis-${name} line`)
      return [Number(line?.getAttribute('x2')), Number(line?.getAttribute('y2'))]
    }
    const fitted = deckGlMock.props.viewState

    // Straight down: x right, y down as in 2D, z at the viewer.
    act(() => {
      deckGlMock.props.onViewStateChange?.({
        viewState: { ...fitted!, rotationX: 0, rotationOrbit: 0 },
      })
    })
    expect(axisEnd('x')).toEqual([30, expect.closeTo(0)])
    expect(axisEnd('y')).toEqual([0, 30])
    expect(axisEnd('z')).toEqual([expect.closeTo(0), expect.closeTo(0)])

    // A quarter turn about y brings z to the right, and x, now pointing
    // away, behind the others and faded.
    act(() => {
      deckGlMock.props.onViewStateChange?.({
        viewState: { ...fitted!, rotationX: 0, rotationOrbit: 90 },
      })
    })
    expect(axisEnd('z')).toEqual([30, expect.closeTo(0)])
    expect(view.querySelector('.orbit-axis')).toHaveClass('orbit-axis-x')
    expect(view.querySelector('.orbit-axis-x')).toHaveAttribute('opacity', '0.55')
  })

  it('turns to look along an axis it is clicked on, then from the other side', () => {
    const { view } = renderViewer()
    const fitted = deckGlMock.props.viewState!
    const axis = (name: string) => view.querySelector(`.orbit-axis-${name}`)!

    expect(axis('z').querySelector('title')).toHaveTextContent(
      'Turn the view so that z points at you (Z)',
    )
    fireEvent.click(axis('z'))
    // Straight down, as in 2D, keeping the target and zoom; deck.gl glides
    // there.
    expect(deckGlMock.props.viewState).toMatchObject({
      target: fitted.target,
      zoom: fitted.zoom,
      rotationX: 0,
      rotationOrbit: 0,
      transitionDuration: 500,
    })

    // deck.gl reports where the glide ends.
    act(() => {
      deckGlMock.props.onViewStateChange?.({
        viewState: { ...fitted, rotationX: 0, rotationOrbit: 0 },
      })
    })
    expect(axis('z').querySelector('title')).toHaveTextContent(
      'Turn the view so that z points away from you (Z)',
    )
    fireEvent.click(axis('z'))
    expect(deckGlMock.props.viewState).toMatchObject({ rotationX: 0, rotationOrbit: 180 })
  })

  it('looks along an axis on X, Y and Z from its canvas', () => {
    const { view } = renderViewer()
    const canvas = within(view).getByRole('img', { name: '3D view canvas area' })

    fireEvent.keyDown(canvas, { key: 'y', code: 'KeyY' })
    // Side on, z up.
    expect(deckGlMock.props.viewState).toMatchObject({ rotationX: -90, rotationOrbit: 0 })
  })

  it('returns to 2D', () => {
    const { onClose, view } = renderViewer()

    fireEvent.click(within(view).getByRole('button', { name: '2D View' }))

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows read errors and draws nothing without channels', () => {
    const { view } = renderViewer({
      channels: [],
      error: 'Could not read DAPI in 3D: 403 Forbidden',
    })

    expect(deckGlMock.layers).toEqual([])
    expect(
      within(view).getByText('Could not read DAPI in 3D: 403 Forbidden'),
    ).toBeTruthy()
  })

  it('says why the volume is not drawn when the browser gives no WebGL 2', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      const { view } = renderViewer()

      act(() => {
        deckGlMock.props.onError?.(new Error('Failed to create WebGL context'))
      })

      expect(within(view).getByText(/^The volume cannot be drawn/)).toHaveTextContent(
        'The volume cannot be drawn: this browser gave the page no WebGL 2.',
      )
    } finally {
      consoleError.mockRestore()
    }
  })

  it('leaves errors after the WebGL context was made to the console', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      const { view } = renderViewer()

      act(() => {
        deckGlMock.props.onDeviceInitialized?.()
        deckGlMock.props.onError?.(new Error('Picking failed'))
      })

      expect(within(view).queryByText(/cannot be drawn/)).toBeNull()
    } finally {
      consoleError.mockRestore()
    }
  })
})

describe('VolumeViewer overlay', () => {
  const CELL_DATA: readonly OverviewCellDatum[] = [
    {
      id: 'cell-a',
      position: [10, -20, 0],
      radiusPixels: 6,
      fillColor: [255, 0, 0, 200],
      transcriptCount: 42,
    },
    {
      id: 'cell-b',
      position: [30, -40, 0],
      radiusPixels: 6,
      fillColor: [0, 255, 0, 200],
    },
  ]
  const TRANSCRIPT_DATA: readonly TranscriptPointDatum[] = [
    {
      id: 'tx-1',
      position: [12, -22, 0],
      featureName: 'EPCAM',
      fovName: null,
      cellId: null,
      qv: 31,
      zLocation: 6,
      fillColor: [76, 211, 194, 235],
    },
  ]

  function overlayOf(
    overrides: Partial<VolumeOverlay['interaction']> = {},
  ): VolumeOverlay {
    return {
      layers: {
        cells: {
          length: 2,
          positions: Float32Array.of(1, 2, 3, 4, 5, 6),
          radii: Float32Array.of(5, 5),
          colors: Uint8Array.of(255, 0, 0, 128, 0, 255, 0, 128),
          cellIndex: Uint32Array.of(0, 1),
          total: 2,
          eligible: 2,
          ownZ: 2,
        },
        transcripts: {
          length: 1,
          positions: Float32Array.of(7, 8, 9),
          colors: Uint8Array.of(76, 211, 194, 235),
          points: TRANSCRIPT_DATA,
          ownZ: 1,
        },
        style: { cellRadiusScale: 1, trueSizeCells: false, transcriptPointSize: 2 },
      },
      notes: ['Cells: 2, at their own z.', "Transcripts: 1 in the 2D view's region."],
      interaction: {
        hoverTooltips: true,
        sourceLabel: 'Xenium',
        unitLabel: 'µm',
        cellAt: (index) => CELL_DATA[index],
        styledCell: (cell) => cell,
        annotationLabels: () => undefined,
        onCellClick: vi.fn(),
        onTranscriptHover: vi.fn(),
        onTranscriptClick: vi.fn(),
        ...overrides,
      },
    }
  }

  function pick(layerId: string, index: number) {
    return { layer: { id: layerId }, index, x: 40, y: 30 }
  }

  it('draws the cells and transcripts after the volume, stretched with Depth', () => {
    const { view } = renderViewer({ overlay: overlayOf() })

    expect(deckGlMock.layers.map((layer) => (layer as VolumeLayer).id)).toEqual([
      'volume',
      VOLUME_CELLS_LAYER_ID,
      VOLUME_TRANSCRIPTS_LAYER_ID,
    ])
    const matrixOf = () =>
      Array.from(
        (deckGlMock.layers[1] as { props: { modelMatrix: ArrayLike<number> } }).props
          .modelMatrix,
      )[10]

    expect(matrixOf()).toBe(1)
    fireEvent.change(within(view).getByRole('slider', { name: 'Depth' }), {
      target: { value: '2' },
    })
    expect(matrixOf()).toBe(4)
  })

  it('draws them while the channels are still being read', () => {
    renderViewer({ channels: [], overlay: overlayOf() })

    expect(deckGlMock.layers.map((layer) => (layer as VolumeLayer).id)).toEqual([
      VOLUME_CELLS_LAYER_ID,
      VOLUME_TRANSCRIPTS_LAYER_ID,
    ])
  })

  it('says what it draws, and that a click opens details', () => {
    const { view } = renderViewer({ overlay: overlayOf() })

    expect(
      within(view).getByText('Click a cell or transcript for its details'),
    ).toBeTruthy()

    expect(within(view).getByText('Cells: 2, at their own z.')).toBeTruthy()
    expect(within(view).getByText("Transcripts: 1 in the 2D view's region.")).toBeTruthy()
  })

  it('shows the tooltip of the 2D view for a hovered cell, and for a transcript', () => {
    const onTranscriptHover = vi.fn()
    const { view } = renderViewer({ overlay: overlayOf({ onTranscriptHover }) })

    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_CELLS_LAYER_ID, 1))
    })
    expect(view.querySelector('.overview-cell-hover-tooltip')).toHaveTextContent('cell-b')
    expect(onTranscriptHover).toHaveBeenLastCalledWith(null)

    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_TRANSCRIPTS_LAYER_ID, 0))
    })
    expect(view.querySelector('.overview-cell-hover-tooltip')).toBeNull()
    expect(view.querySelector('.transcript-hover-tooltip')).toHaveTextContent('EPCAM')
    expect(onTranscriptHover).toHaveBeenLastCalledWith({
      transcript: TRANSCRIPT_DATA[0],
      screen: { x: 40, y: 30 },
    })

    // Over nothing, or off the view, the tooltip goes.
    act(() => {
      deckGlMock.props.onHover?.({ layer: null, index: -1, x: 1, y: 1 })
    })
    expect(view.querySelector('.transcript-hover-tooltip')).toBeNull()
    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_CELLS_LAYER_ID, 0))
    })
    fireEvent.pointerLeave(view)
    expect(view.querySelector('.overview-cell-hover-tooltip')).toBeNull()
  })

  it('hides the tooltip on Escape until the pointer reaches another item', () => {
    const { view } = renderViewer({ overlay: overlayOf({}) })

    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_CELLS_LAYER_ID, 1))
    })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(view.querySelector('.overview-cell-hover-tooltip')).toBeNull()
    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_CELLS_LAYER_ID, 1))
    })
    expect(view.querySelector('.overview-cell-hover-tooltip')).toBeNull()
    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_CELLS_LAYER_ID, 0))
    })
    expect(view.querySelector('.overview-cell-hover-tooltip')).toHaveTextContent('cell-a')
  })

  it('shows no tooltip with Hover tooltips off, but still tells of a hovered transcript', () => {
    const onTranscriptHover = vi.fn()
    const { view } = renderViewer({
      overlay: overlayOf({ hoverTooltips: false, onTranscriptHover }),
    })

    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_CELLS_LAYER_ID, 0))
    })
    expect(view.querySelector('.overview-cell-hover-tooltip')).toBeNull()

    act(() => {
      deckGlMock.props.onHover?.(pick(VOLUME_TRANSCRIPTS_LAYER_ID, 0))
    })
    expect(view.querySelector('.transcript-hover-tooltip')).toBeNull()
    expect(onTranscriptHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ transcript: TRANSCRIPT_DATA[0] }),
    )
  })

  it('opens the 2D view cell card for a clicked cell, and pins a clicked transcript', () => {
    const onCellClick = vi.fn()
    const onTranscriptClick = vi.fn()
    renderViewer({ overlay: overlayOf({ onCellClick, onTranscriptClick }) })

    act(() => {
      deckGlMock.props.onClick?.(pick(VOLUME_CELLS_LAYER_ID, 1))
    })
    expect(onCellClick).toHaveBeenCalledWith(CELL_DATA[1])

    act(() => {
      deckGlMock.props.onClick?.(pick(VOLUME_TRANSCRIPTS_LAYER_ID, 0))
    })
    expect(onTranscriptClick).toHaveBeenCalledWith({
      transcript: TRANSCRIPT_DATA[0],
      screen: { x: 40, y: 30 },
    })

    // A click on the volume alone does nothing.
    act(() => {
      deckGlMock.props.onClick?.({ layer: null, index: -1, x: 1, y: 1 })
    })
    expect(onCellClick).toHaveBeenCalledOnce()
    expect(onTranscriptClick).toHaveBeenCalledOnce()
  })

  it('counts the points in a screenshot of the view, and draws them in it', () => {
    const placed = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 300,
        height: 200,
        right: 300,
        bottom: 200,
        toJSON: () => ({}),
      } as DOMRect)
    const runner = new ScreenshotRunner()

    try {
      renderViewer({ screenshot: runner, overlay: overlayOf() })
      const shown = runner.preview()?.views[0]?.snapshot
      const volume = shown !== undefined && 'orbit' in shown ? shown : null

      expect(volume?.description).toBe(
        '3D view of the z-stack, 256 × 128 × 64 voxels (level 2), max intensity, depth ×1, 2 cells, 1 transcript',
      )
      expect(volume?.layers().map((layer) => (layer as VolumeLayer).id)).toEqual([
        'volume',
        VOLUME_CELLS_LAYER_ID,
        VOLUME_TRANSCRIPTS_LAYER_ID,
      ])
    } finally {
      placed.mockRestore()
    }
  })
})

describe('volumeStatus', () => {
  const base = {
    level: LEVEL,
    levelCount: 1,
    channels: [CHANNEL],
    enabledChannelCount: 1,
    progress: null,
  }

  it('says why nothing is drawn', () => {
    expect(volumeStatus({ ...base, level: null })).toBe(
      'This image is too large to show in 3D.',
    )
    expect(volumeStatus({ ...base, channels: [], enabledChannelCount: 0 })).toBe(
      'Turn on a channel to show it in 3D.',
    )
  })

  it('counts planes read', () => {
    expect(
      volumeStatus({
        ...base,
        channels: [],
        progress: { planesRead: 12, planesTotal: 128 },
      }),
    ).toBe('Reading 256 × 128 × 64 voxels: 12 of 128 planes')
  })

  it('says when the layers took memory the image would have used', () => {
    expect(volumeStatus({ ...base, sharesBudget: true })).toBe(
      '256 × 128 × 64 voxels. Coarser than it would be alone, as the volumes share the 3D view’s memory',
    )
  })

  it('says which channels it draws when more than six are on', () => {
    const nine = { ...base, enabledChannelCount: 9 }

    expect(volumeStatus(nine)).toBe(
      '256 × 128 × 64 voxels. Showing the first 6 of 9 enabled channels',
    )
    expect(
      volumeStatus({ ...nine, progress: { planesRead: 12, planesTotal: 384 } }),
    ).toBe(
      'Reading 256 × 128 × 64 voxels: 12 of 384 planes. Showing the first 6 of 9 enabled channels',
    )
    expect(volumeStatus({ ...nine, channels: [] })).toBe(
      'Showing the first 6 of 9 enabled channels',
    )
    expect(volumeStatus({ ...base, enabledChannelCount: 6 })).toBe(
      '256 × 128 × 64 voxels',
    )
  })
})

describe('volumeLayerStatus', () => {
  it('gives a layer’s level, planes read, and any note on sharing the memory', () => {
    expect(volumeLayerStatus(LAYER)).toBe(
      'stain.ome.tif: Level 1 of 2, 16 × 8 × 4 voxels',
    )
    expect(
      volumeLayerStatus({
        ...LAYER,
        channels: [],
        progress: { planesRead: 2, planesTotal: 4 },
      }),
    ).toBe('stain.ome.tif: Reading Level 1 of 2, 16 × 8 × 4 voxels: 2 of 4 planes')
    expect(volumeLayerStatus({ ...LAYER, sharesBudget: true })).toBe(
      'stain.ome.tif: Level 1 of 2, 16 × 8 × 4 voxels. Coarser than it would be alone, as the volumes share the 3D view’s memory',
    )
  })

  it('says why a layer is left out', () => {
    const leftOut = (reason: VolumeViewerLayer['leftOut']) =>
      volumeLayerStatus({ ...LAYER, level: null, leftOut: reason })

    expect(leftOut('not-stack')).toBe(
      'stain.ome.tif is not a z-stack, so it is left out of the 3D view.',
    )
    expect(leftOut('placement')).toMatch(/flipped or swapped in the dataset/)
    expect(leftOut('too-large')).toMatch(/even its coarsest level is too large/)
    expect(leftOut('no-room')).toMatch(/leave no room for its coarsest level/)
  })

  it('says nothing for a layer with no channel on, or one waiting for the image', () => {
    expect(
      volumeLayerStatus({ ...LAYER, enabledChannelCount: 0, leftOut: 'not-stack' }),
    ).toBeNull()
    expect(volumeLayerStatus({ ...LAYER, level: null })).toBeNull()
  })
})

describe('volumeSceneExtent', () => {
  it('is the image’s extent when no layer reaches beyond it', () => {
    expect(
      volumeSceneExtent([100, 50, 20], [{ extent: [10, 10, 10], offset: [5, -5, 0] }]),
    ).toEqual([100, 50, 20])
    expect(volumeSceneExtent([100, 50, 20], [])).toEqual([100, 50, 20])
  })

  it('reaches to the far edge of a layer on either side of the centre', () => {
    // The layer's near edge is at x = -(80 + 10), z = +(30 + 5).
    expect(
      volumeSceneExtent([100, 50, 20], [{ extent: [20, 10, 10], offset: [-80, 0, 30] }]),
    ).toEqual([180, 50, 70])
  })
})

describe('fittedVolumeViewState', () => {
  it('zooms so the volume fits at any angle', () => {
    // A 300 × 400 × 1200 box has a 1300 diagonal; 0.9 × 650 px fits it at
    // 0.45 px per unit.
    expect(fittedVolumeViewState([300, 400, 1200], { width: 650, height: 900 })).toEqual(
      expect.objectContaining({ target: [0, 0, 0], zoom: Math.log2(0.45) }),
    )
  })

  it('connects a screenshot of the volume in the main view’s place (plan 27)', () => {
    const placed = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        x: 10,
        y: 20,
        left: 10,
        top: 20,
        width: 300,
        height: 200,
        right: 310,
        bottom: 220,
        toJSON: () => ({}),
      } as DOMRect)
    const runner = new ScreenshotRunner()

    try {
      renderViewer({ screenshot: runner })
      const shown = runner.preview()?.views[0]?.snapshot
      const volume = shown !== undefined && 'orbit' in shown ? shown : null

      expect(volume).toMatchObject({
        viewport: { width: 300, height: 200 },
        origin: { x: 10, y: 20 },
        label: '3D view',
        description:
          '3D view of the z-stack, 256 × 128 × 64 voxels (level 2), max intensity, depth ×1',
        covers: 'main',
        loading: false,
      })
      expect(volume?.orbit.view.id).toBe('volume')
      expect(volume?.orbit.viewState).toBe(deckGlMock.props.viewState)
      // Layers of its own, which its Deck loads the volume into again.
      const [layer] = volume?.layers() ?? []
      expect(layer).toBeInstanceOf(volumeLayer().constructor)
      expect(layer).not.toBe(volumeLayer())
    } finally {
      placed.mockRestore()
    }
  })
})
