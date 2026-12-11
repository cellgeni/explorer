import type { LayersList } from '@deck.gl/core'
import type { CssViewportSize } from '../../rendering/morphologyCanvas'
import { morphologyViewportBbox } from '../../rendering/morphologyCanvas'
import type { OverviewViewState } from '../../rendering/deckLayerTypes'
import { throwIfAborted } from '../../utils/abort'
import { insertPngChunks, pngPhysChunk, pngTextChunk, type PngChunk } from './pngChunks'
import {
  ScreenshotDeckRenderer,
  unpickableLayers,
  type CreateScreenshotDeck,
} from './screenshotDeck'
import {
  ScreenshotImageComposer,
  type FlatImageElement,
  type ScreenshotImageSource,
} from './screenshotImage'
import {
  canvasMeasureText,
  screenshotOverlayPaint,
  screenshotSceneOverlaySvg,
  type MeasureText,
  type ScreenshotBackground,
  type ScreenshotInclude,
  type ScreenshotOverlayModels,
  type ScreenshotOverlayPaint,
} from './screenshotOverlay'
import {
  screenshotGrid,
  screenshotPixelSize,
  screenshotSizeLimitReason,
  screenshotTileViewState,
  screenshotUnitsPerPixel,
  type ScreenshotCellCounts,
  type ScreenshotGrid,
  type ScreenshotScale,
  type ScreenshotSize,
} from './screenshotPlan'
import {
  isOrbitSnapshot,
  orbitTileView,
  type ScreenshotOrbitSnapshot,
  type ScreenshotPoint,
  type ScreenshotScene,
  type ScreenshotSceneView,
} from './screenshotScene'

// What the view holds when `Save PNG` is pressed (plan 27, step 1). Pans,
// zooms and loads after it do not change the screenshot. It stays out of
// React props, in the runner, as its layers' data can be large typed arrays.
export interface ScreenshotSnapshot {
  readonly viewState: OverviewViewState
  readonly viewport: CssViewportSize
  readonly image: ScreenshotImageSource
  // New layers with every loaded cell, for pixels `scale` times a CSS
  // pixel's density; null where the view draws no layers.
  readonly layers: ((scale: ScreenshotScale) => LayersList) | null
  readonly overlays: ScreenshotOverlayModels
  readonly cells: ScreenshotCellCounts | null
  // The data's unit: µm, or "units" without a known physical size.
  readonly unitLabel: string
  readonly maxConcurrentTileRequests: number
  // When the view last moved (performance.now() ms).
  readonly viewChangedAt: number
  // Its top-left corner on the page, in CSS pixels, which places it among
  // the panels beside it (screenshotScene).
  readonly origin?: ScreenshotPoint
}

export interface ScreenshotOptions {
  readonly scale: ScreenshotScale
  readonly dpi: number
  readonly include: ScreenshotInclude
  readonly background: ScreenshotBackground
}

// Where the PNG came from, for its text chunks (27-D11).
export interface ScreenshotFileInfo {
  readonly fileName: string
  readonly software: string
  // The dataset URL without a presigned URL's signature.
  readonly source: string | null
  // The z-stack plane shown, counted from 1; null for a single plane.
  readonly zPlane: number | null
  // The time point shown ("time point 22 of 40"); null for one time point.
  readonly timePoint: string | null
  // The open dataset's name, which names the main view beside panels.
  readonly datasetName: string | null
}

export type ScreenshotStage = 'image' | 'cells' | 'writing'

export interface ScreenshotProgress {
  readonly stage: ScreenshotStage
  readonly done: number
  readonly total: number
}

export interface DrawScreenshotOptions {
  readonly signal: AbortSignal
  readonly onProgress?: (progress: ScreenshotProgress) => void
  readonly createCanvas?: (width: number, height: number) => HTMLCanvasElement
  readonly paint?: ScreenshotOverlayPaint
  readonly measure?: MeasureText
  readonly createDeck?: CreateScreenshotDeck
  readonly loadFlatImage?: (url: string) => Promise<FlatImageElement>
  readonly now?: () => Date
}

// Draws the scene as a PNG, with its dpi and text chunks: each viewer in
// turn, where it lies, then the marks over them all.
export async function drawScreenshot(
  scene: ScreenshotScene,
  options: ScreenshotOptions,
  file: ScreenshotFileInfo,
  run: DrawScreenshotOptions,
): Promise<Blob> {
  const { scale } = options
  const { signal } = run
  const size = screenshotPixelSize(scene.frame, scale)
  const limit = screenshotSizeLimitReason(size)
  if (limit !== null) throw new Error(`The PNG would be too large: ${limit}.`)

  const createCanvas = run.createCanvas ?? createCanvasElement
  const paint = run.paint ?? screenshotOverlayPaint(options.background)
  let done = 0
  let total = 1
  const report = (stage: ScreenshotStage) => {
    run.onProgress?.({ stage, done, total })
  }
  const views = scene.views.map((view) => {
    const grid = screenshotGrid(view.frame, scale)
    const { snapshot } = view
    // A 3D view's Deck draws all of it, its volume included.
    const composer = isOrbitSnapshot(snapshot)
      ? null
      : new ScreenshotImageComposer(snapshot.image, {
          viewState: snapshot.viewState,
          frame: view.frame,
          scale,
          maxConcurrentRequests: snapshot.maxConcurrentTileRequests,
          signal,
          onTileDrawn: () => {
            done += 1
            report('image')
          },
          ...(run.loadFlatImage === undefined
            ? {}
            : { loadFlatImage: run.loadFlatImage }),
        })
    return { view, grid, composer }
  })
  total =
    views.reduce((count, { view: { snapshot }, grid, composer }) => {
      const cellTiles = snapshot.layers === null ? 0 : grid.tiles.length
      if (isOrbitSnapshot(snapshot) || composer === null) return count + cellTiles

      return (
        count +
        cellTiles +
        (snapshot.image.channels.length > 0
          ? grid.tiles.reduce((tiles, rect) => tiles + composer.tileCount(rect), 0)
          : snapshot.image.flatImage === null
            ? 0
            : grid.tiles.length)
      )
    }, 0) + 1

  const canvas = createCanvas(size.width, size.height)
  let scratch: HTMLCanvasElement | null = null

  try {
    const context = canvas.getContext('2d')
    if (context === null) {
      throw new Error('This browser cannot draw a canvas this large.')
    }

    fillBackground(context, scene, scale, paint)
    report('image')

    for (const { view, grid, composer } of views) {
      const cellsDrawn = () => {
        done += 1
        report('cells')
      }
      if (composer === null) {
        if (isOrbitSnapshot(view.snapshot)) {
          await drawOrbitView(context, view, view.snapshot, grid, scale, run, cellsDrawn)
        }
        continue
      }
      if (composer.hasImage) {
        const width = grid.tileWidth * scale
        const height = grid.tileHeight * scale
        if (scratch === null) {
          scratch = createCanvas(width, height)
        } else if (scratch.width < width || scratch.height < height) {
          scratch.width = Math.max(scratch.width, width)
          scratch.height = Math.max(scratch.height, height)
        }
      }
      await drawView(context, scratch, view, grid, composer, scale, run, cellsDrawn)
    }

    const svg = screenshotSceneOverlaySvg(
      scene,
      options.include,
      paint,
      run.measure ?? canvasMeasureText(),
    )
    if (svg !== null) {
      await drawSvg(context, svg, scene.frame, size)
      throwIfAborted(signal)
    }

    report('writing')
    const png = await canvasPng(canvas)
    throwIfAborted(signal)

    return new Blob(
      [
        insertPngChunks(
          png,
          screenshotChunks(scene, options, file, (run.now ?? (() => new Date()))()),
        ) as Uint8Array<ArrayBuffer>,
      ],
      { type: 'image/png' },
    )
  } finally {
    for (const { composer } of views) composer?.dispose()
    canvas.width = 0
    canvas.height = 0
    if (scratch !== null) {
      scratch.width = 0
      scratch.height = 0
    }
  }
}

// The background under every viewer; with panels, the 1 px lines between
// them in the border colour, as on screen. A transparent PNG leaves both
// clear.
function fillBackground(
  context: CanvasRenderingContext2D,
  scene: ScreenshotScene,
  scale: ScreenshotScale,
  paint: ScreenshotOverlayPaint,
): void {
  if (paint.background === null) return

  if (scene.views.length > 1) {
    context.fillStyle = paint.border
    context.fillRect(0, 0, scene.frame.width * scale, scene.frame.height * scale)
  }

  context.fillStyle = paint.background
  for (const view of scene.views) {
    context.fillRect(
      view.x * scale,
      view.y * scale,
      view.frame.width * scale,
      view.frame.height * scale,
    )
  }
}

// One viewer, grid tile by grid tile: its image, then its cells. Its Deck is
// made for it and lost before the next viewer's, so a screenshot holds one
// WebGL context of its own at a time.
async function drawView(
  context: CanvasRenderingContext2D,
  scratch: HTMLCanvasElement | null,
  view: ScreenshotSceneView,
  grid: ScreenshotGrid,
  composer: ScreenshotImageComposer,
  scale: ScreenshotScale,
  run: DrawScreenshotOptions,
  onCellsDrawn: () => void,
): Promise<void> {
  const { snapshot, frame } = view
  if (isOrbitSnapshot(snapshot)) return
  const { signal } = run
  const scratchContext = composer.hasImage ? (scratch?.getContext('2d') ?? null) : null
  if (composer.hasImage && scratchContext === null) {
    throw new Error('This browser cannot draw a canvas this large.')
  }
  let deck: ScreenshotDeckRenderer | null = null

  try {
    if (snapshot.layers !== null) {
      deck = await ScreenshotDeckRenderer.create({
        layers: unpickableLayers(snapshot.layers(scale)),
        tileWidth: grid.tileWidth,
        tileHeight: grid.tileHeight,
        scale,
        viewState: snapshot.viewState,
        signal,
        ...(run.createDeck === undefined ? {} : { createDeck: run.createDeck }),
      })
    }

    for (const rect of grid.tiles) {
      const x = (view.x + rect.x) * scale
      const y = (view.y + rect.y) * scale

      if (scratch !== null && scratchContext !== null) {
        await composer.drawTile(scratchContext, rect)
        context.globalAlpha = Math.max(0, Math.min(1, snapshot.image.opacity))
        context.drawImage(
          scratch,
          0,
          0,
          rect.width * scale,
          rect.height * scale,
          x,
          y,
          rect.width * scale,
          rect.height * scale,
        )
        context.globalAlpha = 1
      }

      throwIfAborted(signal)

      if (deck !== null) {
        // Every tile is drawn at the grid's size, centred on its own middle;
        // tiles at the right and bottom edges are cut to the frame.
        const tileView = screenshotTileViewState(snapshot.viewState, frame, {
          x: rect.x,
          y: rect.y,
          width: grid.tileWidth,
          height: grid.tileHeight,
        })
        deck.drawTile(context, tileView, rect, { x, y })
        onCellsDrawn()
        // Lets the page take input between tiles.
        await nextTask()
        throwIfAborted(signal)
      }
    }
  } finally {
    deck?.destroy()
  }
}

// A 3D view, tile by tile: each tile the whole frame's camera, moved so the
// tile lies on the Deck's canvas. Its Deck is made for it and lost before the
// next viewer's.
async function drawOrbitView(
  context: CanvasRenderingContext2D,
  view: ScreenshotSceneView,
  snapshot: ScreenshotOrbitSnapshot,
  grid: ScreenshotGrid,
  scale: ScreenshotScale,
  run: DrawScreenshotOptions,
  onTileDrawn: () => void,
): Promise<void> {
  const { signal } = run
  const { view: orbitView, viewState } = snapshot.orbit
  const first = grid.tiles[0]
  if (first === undefined) return
  const deck = await ScreenshotDeckRenderer.create({
    layers: unpickableLayers(snapshot.layers()),
    tileWidth: grid.tileWidth,
    tileHeight: grid.tileHeight,
    scale,
    viewState,
    view: orbitTileView(orbitView, view.frame, first),
    signal,
    ...(run.createDeck === undefined ? {} : { createDeck: run.createDeck }),
  })

  try {
    for (const rect of grid.tiles) {
      deck.drawTile(
        context,
        viewState,
        rect,
        { x: (view.x + rect.x) * scale, y: (view.y + rect.y) * scale },
        orbitTileView(orbitView, view.frame, rect),
      )
      onTileDrawn()
      // Lets the page take input between tiles.
      await nextTask()
      throwIfAborted(signal)
    }
  } finally {
    deck.destroy()
  }
}

// 27-D11: pHYs from the dpi, and text chunks with the PNG specification's
// keywords.
export function screenshotChunks(
  scene: ScreenshotScene,
  options: Pick<ScreenshotOptions, 'scale' | 'dpi'>,
  file: Omit<ScreenshotFileInfo, 'fileName'>,
  createdAt: Date,
): readonly PngChunk[] {
  return [
    pngPhysChunk(options.dpi),
    pngTextChunk('Software', file.software),
    ...(file.source === null ? [] : [pngTextChunk('Source', file.source)]),
    pngTextChunk(
      'Description',
      screenshotDescription(scene, options, file.zPlane, file.timePoint),
    ),
    pngTextChunk('Creation Time', createdAt.toISOString()),
  ]
}

// "x 1200 to 3400 µm, y 800 to 2100 µm; 0.085 µm per pixel; 2× scale". With
// panels, each viewer by its name: "Section 1: x 1200 to 3400 µm, y 800 to
// 2100 µm, 0.085 µm per pixel; Section 2: …; 2× scale".
export function screenshotDescription(
  scene: Pick<ScreenshotScene, 'views'>,
  options: Pick<ScreenshotOptions, 'scale'>,
  zPlane: number | null,
  // A time series' time point; a 3D view shows one too.
  timePoint: string | null = null,
): string {
  const only = scene.views.length === 1 ? scene.views[0] : undefined
  const parts =
    only !== undefined
      ? [viewDescription(only, options.scale, '; ')]
      : scene.views.map(
          (view, index) =>
            `${view.name ?? (index === 0 ? 'Main view' : `Panel ${index.toString()}`)}: ${viewDescription(view, options.scale, ', ')}`,
        )
  parts.push(`${options.scale.toString()}× scale`)
  // The plane is the 2D view's; a 3D view shows every plane.
  const main = scene.views[0]
  if (zPlane !== null && main !== undefined && !isOrbitSnapshot(main.snapshot)) {
    parts.push(`z plane ${zPlane.toString()}`)
  }
  if (timePoint !== null) {
    parts.push(timePoint)
  }
  return parts.join('; ')
}

// A 2D view's ranges and pixel size, or what a 3D view shows.
function viewDescription(
  { snapshot, frame }: ScreenshotSceneView,
  scale: ScreenshotScale,
  separator: string,
): string {
  if (isOrbitSnapshot(snapshot)) return snapshot.description
  return `${viewExtent(snapshot, frame)}${separator}${viewUnitsPerPixel(snapshot, scale)}`
}

function viewExtent(
  snapshot: Pick<ScreenshotSnapshot, 'viewState' | 'unitLabel'>,
  frame: ScreenshotSize,
): string {
  const bbox = morphologyViewportBbox(snapshot.viewState, frame)
  const unit = snapshot.unitLabel
  const value = (number: number) =>
    number.toLocaleString('en', { maximumFractionDigits: 1, useGrouping: false })
  return `x ${value(bbox.minX)} to ${value(bbox.maxX)} ${unit}, y ${value(bbox.minY)} to ${value(bbox.maxY)} ${unit}`
}

function viewUnitsPerPixel(
  snapshot: Pick<ScreenshotSnapshot, 'viewState' | 'unitLabel'>,
  scale: ScreenshotScale,
): string {
  return `${String(Number(screenshotUnitsPerPixel(snapshot.viewState.zoom, scale).toPrecision(3)))} ${snapshot.unitLabel} per pixel`
}

function createCanvasElement(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

// The SVG drawn over the whole PNG through an image, as svgPngBlob does.
async function drawSvg(
  context: CanvasRenderingContext2D,
  svg: string,
  frame: ScreenshotSize,
  size: ScreenshotSize,
): Promise<void> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))

  try {
    const image = new Image()
    image.width = frame.width
    image.height = frame.height
    image.src = url
    await image.decode()
    context.drawImage(image, 0, 0, size.width, size.height)
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function canvasPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result === null) reject(new Error('The PNG could not be written.'))
      else resolve(result)
    }, 'image/png')
  })
  return new Uint8Array(await blob.arrayBuffer())
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}
