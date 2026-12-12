import { describe, expect, it, vi } from 'vitest'
import { imagePixels, micrometers, type BBox } from '../../data/coords'
import type { ImagePyramidLoader } from '../../data/imagePyramid'
import type { OverviewViewState } from '../../rendering/deckLayerTypes'
import { pngTextEntries, readPngChunks } from './pngChunks'
import { screenshotOverlayPaint, type ScreenshotInclude } from './screenshotOverlay'
import {
  drawScreenshot,
  screenshotDescription,
  type ScreenshotProgress,
  type ScreenshotSnapshot,
} from './screenshotRun'
import type { ScreenshotDeckProps } from './screenshotDeck'
import { OrbitView } from '@deck.gl/core'
import {
  screenshotScene,
  type ScreenshotOrbitSnapshot,
  type ScreenshotPanelSnapshot,
} from './screenshotScene'
import { morphologyTimePointDescription } from '../morphology/morphologyTimePoint'

const ONE_PIXEL_PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
)
const NONE: ScreenshotInclude = {
  scaleBar: false,
  legend: false,
  axes: false,
  selections: false,
  measurement: false,
  names: false,
}
const viewState: OverviewViewState = {
  target: [100, -50, 0],
  zoom: 0,
  minZoom: -10,
  maxZoom: 10,
}

// Canvases whose contexts record what is drawn on them, in order.
function fakeCanvases() {
  const log: string[] = []
  const canvases: { width: number; height: number; name: string }[] = []
  const createCanvas = (width: number, height: number) => {
    const name = canvases.length === 0 ? 'png' : 'scratch'
    const canvas = {
      width,
      height,
      name,
      getContext: () => context,
      toBlob: (callback: (blob: Blob | null) => void) => {
        callback(new Blob([ONE_PIXEL_PNG], { type: 'image/png' }))
      },
    }
    const context = {
      canvas,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      imageSmoothingQuality: 'low',
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(function (this: { fillStyle: string }) {
        log.push(`${name} fill ${this.fillStyle}`)
      }),
      drawImage: vi.fn(function (
        this: { globalAlpha: number },
        image: { name?: string; key?: string },
        ...args: number[]
      ) {
        log.push(
          `${name} draw ${image.name ?? image.key ?? 'image'} at ${args.slice(-4).join(',')} alpha ${this.globalAlpha.toString()}`,
        )
      }),
    }
    canvases.push(canvas)
    return canvas as unknown as HTMLCanvasElement
  }

  return { log, canvases, createCanvas }
}

function fakeDeck(log: string[]) {
  return (props: ScreenshotDeckProps) => {
    const canvas = { name: 'deck', getContext: () => null }
    queueMicrotask(() => {
      props.onLoad?.()
    })
    return {
      setProps: vi.fn(),
      redraw: () => {
        log.push('deck redraw')
      },
      getCanvas: () => canvas as unknown as HTMLCanvasElement,
      finalize: () => {
        log.push('deck finalize')
      },
    }
  }
}

function loader(): ImagePyramidLoader {
  return {
    url: 'https://example.test/dapi.ome.tif',
    channels: [{ id: 'dapi', name: 'DAPI' }],
    bestLevel: () => 0,
    tilesForBbox: () => [{ col: 0, row: 0 }],
    tileBounds: (): BBox => ({
      minX: micrometers(0),
      maxX: micrometers(100),
      minY: micrometers(0),
      maxY: micrometers(100),
    }),
    tileSourceSize: () => ({ width: imagePixels(100), height: imagePixels(100) }),
    loadTile: () =>
      Promise.resolve({
        kind: 'bitmap',
        bitmap: { key: 'tile', close: vi.fn() } as unknown as ImageBitmap,
        width: 100,
        height: 100,
      }),
  } as unknown as ImagePyramidLoader
}

function snapshot(overrides: Partial<ScreenshotSnapshot> = {}): ScreenshotSnapshot {
  const image = loader()
  return {
    viewState,
    viewport: { width: 200, height: 100 },
    image: {
      channels: [
        {
          id: 'dapi',
          loader: image,
          enabled: true,
          color: [0, 0, 255],
          contrast: { lo: 0, hi: 255 },
        },
      ],
      flatImage: null,
      opacity: 0.5,
    },
    layers: () => [],
    overlays: { scaleBar: null, axes: null, legend: [], selections: [] },
    cells: null,
    unitLabel: 'µm',
    maxConcurrentTileRequests: 4,
    viewChangedAt: 0,
    ...overrides,
  }
}

const file = {
  fileName: 'run-screenshot.png',
  software: 'Spatial Omics Explorer v1.0.0',
  source: 'https://example.test/run.h5ad',
  zPlane: 3,
  timePoint: null,
  datasetName: 'Run',
}

// A panel beside the view, 1 px to its right, with cells and no image.
function panel(
  overrides: Partial<ScreenshotPanelSnapshot> = {},
): ScreenshotPanelSnapshot {
  return {
    ...snapshot({
      origin: { x: 241, y: 60 },
      image: { channels: [], flatImage: null, opacity: 1 },
    }),
    name: 'Beside',
    loading: false,
    unitsUnknown: false,
    ...overrides,
  }
}

// The z-stack in 3D, over the main view.
function orbit(
  overrides: Partial<ScreenshotOrbitSnapshot> = {},
): ScreenshotOrbitSnapshot {
  return {
    orbit: {
      view: new OrbitView({ id: 'volume', orbitAxis: 'Y', fovy: 50 }),
      viewState: { target: [0, 0, 0], zoom: 1, rotationX: 30, rotationOrbit: 20 },
    },
    viewport: { width: 200, height: 100 },
    origin: { x: 0, y: 0 },
    layers: () => [],
    overlays: { scaleBar: null, axes: null, legend: [], selections: [] },
    label: '3D view',
    description: '3D view of the z-stack, max intensity, depth ×1',
    loading: false,
    covers: 'main',
    viewChangedAt: 0,
    ...overrides,
  }
}

// A Deck that records where each tile's view lies on its canvas.
function orbitDeck(log: string[]) {
  return (props: ScreenshotDeckProps) => {
    const views = (value: unknown) => {
      const { x, y, width, height } = (value as OrbitView).props
      log.push(`views ${String(x)},${String(y)},${String(width)},${String(height)}`)
    }
    views(props.views)
    queueMicrotask(() => {
      props.onLoad?.()
    })
    return {
      setProps: (next: Partial<ScreenshotDeckProps>) => {
        if (next.views !== undefined) views(next.views)
      },
      redraw: () => {
        log.push('deck redraw')
      },
      getCanvas: () =>
        ({ name: 'deck', getContext: () => null }) as unknown as HTMLCanvasElement,
      finalize: () => {
        log.push('deck finalize')
      },
    }
  }
}

// The view alone.
function only(view: ScreenshotSnapshot = snapshot()) {
  return screenshotScene(view, [], null)
}

describe('drawing a screenshot (plan 27, steps 2–6)', () => {
  it('fills the background, lays the image at its opacity, then the cells', async () => {
    const { log, createCanvas } = fakeCanvases()

    await drawScreenshot(
      only(),
      { scale: 2, dpi: 300, include: NONE, background: 'white' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas,
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('white', null),
      },
    )

    expect(log).toEqual([
      'png fill #ffffff',
      'scratch draw tile at 0,0,200,200 alpha 1',
      'png draw scratch at 0,0,400,200 alpha 0.5',
      'deck redraw',
      'png draw deck at 0,0,400,200 alpha 1',
      'deck finalize',
    ])
  })

  it('writes the dpi and where the PNG came from (D11)', async () => {
    const { log, createCanvas } = fakeCanvases()

    const blob = await drawScreenshot(
      only(),
      { scale: 2, dpi: 600, include: NONE, background: 'transparent' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas,
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('transparent', null),
        now: () => new Date('2026-11-24T12:00:00Z'),
      },
    )
    const png = new Uint8Array(await blob.arrayBuffer())

    expect(blob.type).toBe('image/png')
    expect(log[0]).not.toMatch(/fill/)
    expect(readPngChunks(png).map((chunk) => chunk.type)).toEqual([
      'IHDR',
      'pHYs',
      'tEXt',
      'tEXt',
      'tEXt',
      'tEXt',
      'IDAT',
      'IEND',
    ])
    expect(pngTextEntries(png)).toEqual({
      Software: 'Spatial Omics Explorer v1.0.0',
      Source: 'https://example.test/run.h5ad',
      Description: 'x 0 to 200 µm, y 0 to 100 µm; 0.5 µm per pixel; 2× scale; z plane 3',
      'Creation Time': '2026-11-24T12:00:00.000Z',
    })
  })

  it('reports progress, and empties its canvases when done', async () => {
    const { log, canvases, createCanvas } = fakeCanvases()
    const progress: ScreenshotProgress[] = []

    await drawScreenshot(
      only(),
      { scale: 1, dpi: 300, include: NONE, background: 'canvas' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas,
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('canvas', null),
        onProgress: (step) => progress.push(step),
      },
    )

    expect(progress.at(-1)).toEqual({ stage: 'writing', done: 2, total: 3 })
    expect(progress.map((step) => step.stage)).toEqual([
      'image',
      'image',
      'cells',
      'writing',
    ])
    expect(canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(
      true,
    )
  })

  it('draws no cells where the view has no layers', async () => {
    const { log, createCanvas } = fakeCanvases()

    await drawScreenshot(
      only(snapshot({ layers: null })),
      { scale: 1, dpi: 300, include: NONE, background: 'canvas' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas,
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('canvas', null),
      },
    )

    expect(log.some((line) => line.startsWith('deck'))).toBe(false)
  })

  it('refuses a PNG over the size limit (D10)', async () => {
    const { createCanvas } = fakeCanvases()

    await expect(
      drawScreenshot(
        only(snapshot({ viewport: { width: 4000, height: 3000 } })),
        { scale: 8, dpi: 300, include: NONE, background: 'canvas' },
        file,
        { signal: new AbortController().signal, createCanvas },
      ),
    ).rejects.toThrow(/too large/)
  })

  it('stops, and lets the Deck go, when cancelled', async () => {
    const { log, canvases, createCanvas } = fakeCanvases()
    const controller = new AbortController()

    const drawing = drawScreenshot(
      only(),
      { scale: 1, dpi: 300, include: NONE, background: 'canvas' },
      file,
      {
        signal: controller.signal,
        createCanvas,
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('canvas', null),
        onProgress: (step) => {
          if (step.stage === 'cells') controller.abort()
        },
      },
    )

    await expect(drawing).rejects.toThrow(/abort/i)
    expect(log.at(-1)).toBe('deck finalize')
    expect(canvases.every((canvas) => canvas.width === 0)).toBe(true)
  })

  it('draws each panel where it lies beside the main view, with lines between', async () => {
    const { log, createCanvas } = fakeCanvases()
    const sizes: string[] = []

    await drawScreenshot(
      screenshotScene(snapshot({ origin: { x: 40, y: 60 } }), [panel()], 'Main'),
      { scale: 2, dpi: 300, include: NONE, background: 'canvas' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas: (width, height) => {
          sizes.push(`${width.toString()} × ${height.toString()}`)
          return createCanvas(width, height)
        },
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('canvas', null),
      },
    )

    // 200 px, the 1 px line, then the panel's 200 px, at 2×.
    expect(sizes[0]).toBe('802 × 200')
    expect(log).toEqual([
      'png fill #3a3934',
      'png fill #000',
      'png fill #000',
      'scratch draw tile at 0,0,200,200 alpha 1',
      'png draw scratch at 0,0,400,200 alpha 0.5',
      'deck redraw',
      'png draw deck at 0,0,400,200 alpha 1',
      'deck finalize',
      // The panel's own Deck, made once the main view's has gone.
      'deck redraw',
      'png draw deck at 402,0,400,200 alpha 1',
      'deck finalize',
    ])
  })

  it('leaves the lines between viewers clear on Transparent', async () => {
    const { log, createCanvas } = fakeCanvases()

    await drawScreenshot(
      screenshotScene(snapshot({ origin: { x: 0, y: 0 } }), [panel()], 'Main'),
      { scale: 1, dpi: 300, include: NONE, background: 'transparent' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas,
        createDeck: fakeDeck(log),
        paint: screenshotOverlayPaint('transparent', null),
      },
    )

    expect(log.some((line) => line.includes('fill'))).toBe(false)
  })

  it('names each viewer in the description, with its own extent', () => {
    expect(
      screenshotDescription(
        screenshotScene(
          snapshot({ origin: { x: 0, y: 0 } }),
          [panel({ viewState: { ...viewState, zoom: 1 } })],
          'Main',
        ),
        { scale: 2 },
        3,
      ),
    ).toBe(
      'Main: x 0 to 200 µm, y 0 to 100 µm, 0.5 µm per pixel; Beside: x 50 to 150 µm, y 25 to 75 µm, 0.25 µm per pixel; 2× scale; z plane 3',
    )
  })

  it('draws a 3D view in tiles of one camera, each moved onto the canvas', async () => {
    const { log, createCanvas } = fakeCanvases()

    await drawScreenshot(
      screenshotScene(orbit({ viewport: { width: 3000, height: 100 } }), [], null),
      { scale: 2, dpi: 300, include: NONE, background: 'canvas' },
      file,
      {
        signal: new AbortController().signal,
        createCanvas,
        createDeck: orbitDeck(log),
        paint: screenshotOverlayPaint('canvas', null),
      },
    )

    // Tiles of 2,048 CSS px at 2×: the whole frame's view, moved left by
    // each tile's x. No image is read: the Deck draws the volume.
    expect(log).toEqual([
      'png fill #000',
      'views 0,0,3000,100',
      'views 0,0,3000,100',
      'deck redraw',
      'png draw deck at 0,0,4096,200 alpha 1',
      'views -2048,0,3000,100',
      'deck redraw',
      'png draw deck at 4096,0,1904,200 alpha 1',
      'deck finalize',
    ])
  })

  it('adds the time point shown, in 2D and in 3D (28-D14)', () => {
    const timePoint = morphologyTimePointDescription(
      { sizeT: 40, timeStep: { value: 3, unit: 'min' } },
      21,
    )

    expect(timePoint).toBe('time point 22 of 40, 63 min')
    expect(
      screenshotDescription(
        only(snapshot({ origin: { x: 0, y: 0 } })),
        { scale: 2 },
        3,
        timePoint,
      ),
    ).toBe(
      'x 0 to 200 µm, y 0 to 100 µm; 0.5 µm per pixel; 2× scale; z plane 3; time point 22 of 40, 63 min',
    )
    expect(
      screenshotDescription(
        screenshotScene(orbit(), [], null),
        { scale: 2 },
        3,
        morphologyTimePointDescription({ sizeT: 5 }, 0),
      ),
    ).toBe('3D view of the z-stack, max intensity, depth ×1; 2× scale; time point 1 of 5')
  })

  it('describes a 3D view by what it shows, without the 2D plane', () => {
    expect(
      screenshotDescription(screenshotScene(orbit(), [], null), { scale: 2 }, 3),
    ).toBe('3D view of the z-stack, max intensity, depth ×1; 2× scale')
    expect(
      screenshotDescription(
        screenshotScene(orbit(), [panel({ origin: { x: 201, y: 0 } })], 'Main'),
        { scale: 2 },
        null,
      ),
    ).toBe(
      'Main: 3D view of the z-stack, max intensity, depth ×1; Beside: x 0 to 200 µm, y 0 to 100 µm, 0.5 µm per pixel; 2× scale',
    )
  })

  it('describes the view without its locale’s separators', () => {
    expect(
      screenshotDescription(
        only(
          snapshot({
            viewState: { ...viewState, target: [12_345.67, -2_000, 0], zoom: -2 },
            viewport: { width: 1000, height: 400 },
            unitLabel: 'units',
          }),
        ),
        { scale: 4 },
        null,
      ),
    ).toBe(
      'x 10345.7 to 14345.7 units, y 1200 to 2800 units; 1 units per pixel; 4× scale',
    )
  })
})
