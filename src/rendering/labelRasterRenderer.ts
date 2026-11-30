import { scaleFromZoom, type BBox } from '../data/coords'
import { imagePlaneKey, type ImagePyramidPlane } from '../data/imagePyramid'
import type {
  LabelRasterChunk,
  LabelRasterRegion,
  LabelRasterSource,
} from '../datasets/labelRaster'
import { LABEL_OUTLINE_MAX_PIXELS } from '../datasets/spatialDataLabelTrace'
import { composeAffine, type Affine2D } from '../datasets/spatialDataTransforms'
import { isAbortError } from '../utils/abort'
import type { OverviewViewState } from './deckLayerTypes'
import {
  fillLabelRasterPixels,
  labelRasterPalette,
  type LabelRasterColorizer,
} from './labelRasterColors'
import { morphologyViewportBbox, type CssViewportSize } from './morphologyCanvas'

// Draws labels elements as rasters on a 2D canvas, under the cells. A chunk of
// ids is read once; its pixels are painted from a palette of its labels'
// colours, so a new colouring paints again without reading anything, and each
// chunk is painted in tiles so only those in view cost memory. Pixels are the
// level's own, drawn without smoothing: ids cannot be averaged.

// Painted tiles are this many label pixels square.
export const LABEL_RASTER_TILE_PIXELS = 512
// Chunk reads in flight for each labels element.
const MAX_CONCURRENT_READS = 4
// Chunks kept for each labels element, and painted tiles over all of them.
const MAX_LOADED_CHUNKS = 48
const MAX_PAINTED_TILES = 80
// Chunks around the view that are read ahead, as a share of the view.
const PREFETCH_MARGIN = 0.2
// The finest level that fits as many pixels as the screen has is drawn, but
// no more than a boundary request traces.
const MIN_LEVEL_PIXELS = 1_000_000

export type LabelRasterStatus =
  // Every chunk in view is drawn.
  | 'ready'
  | 'loading'
  // The view covers more label pixels than can be read, and the labels have no
  // coarser level to read instead.
  | 'zoom-in'

// A painted tile: its image, and the pixels to paint it from.
export interface LabelRasterSurface {
  readonly image: CanvasImageSource
  paint(rgba: Uint8ClampedArray<ArrayBuffer>): void
}

export type LabelRasterSurfaceFactory = (
  width: number,
  height: number,
) => LabelRasterSurface | null

export interface LabelRasterRendererOptions {
  readonly source: LabelRasterSource
  readonly colorizer: LabelRasterColorizer
  readonly plane?: ImagePyramidPlane
  // A chunk has been read, so the canvas should be drawn again.
  readonly onChange: () => void
  readonly onStatus?: (status: LabelRasterStatus) => void
  // A chunk could not be read; reported once for it.
  readonly onError?: (error: Error) => void
  readonly surface?: LabelRasterSurfaceFactory
}

interface RegionScene {
  readonly generation: string
  readonly level: number
  readonly chunks: ReadonlyMap<string, LabelRasterChunk>
}

interface RegionRun {
  readonly region: LabelRasterRegion
  // Chunks read, by generation and position, the most recently wanted last.
  readonly loaded: Map<string, LabelRasterChunk>
  readonly loading: Map<string, AbortController>
  readonly failed: Set<string>
  // What the last view needs: a generation is a level at a plane.
  wanted: {
    readonly generation: string
    readonly level: number
    readonly visible: readonly string[]
    readonly ordered: readonly {
      readonly key: string
      readonly col: number
      readonly row: number
    }[]
  } | null
  // What is drawn. A view whose chunks are still coming keeps drawing the
  // last whole scene, as it was.
  scene: RegionScene | null
  zoomedOut: boolean
}

export class LabelRasterRenderer {
  private readonly runs: RegionRun[]
  private colorizer: LabelRasterColorizer
  private plane: ImagePyramidPlane
  private readonly surface: LabelRasterSurfaceFactory
  private readonly onChange: () => void
  private readonly onStatus: ((status: LabelRasterStatus) => void) | undefined
  private readonly onError: ((error: Error) => void) | undefined
  // Painted tiles by chunk and position, the most recently drawn last.
  private readonly tiles = new Map<string, LabelRasterSurface>()
  private readonly chunkNumbers = new WeakMap<LabelRasterChunk, number>()
  private readonly palettes = new WeakMap<
    LabelRasterChunk,
    { readonly colorizer: LabelRasterColorizer; readonly palette: Uint32Array }
  >()
  private nextChunkNumber = 0
  private status: LabelRasterStatus | null = null
  private disposed = false

  constructor(options: LabelRasterRendererOptions) {
    this.colorizer = options.colorizer
    this.plane = options.plane ?? {}
    this.surface = options.surface ?? createCanvasSurface
    this.onChange = options.onChange
    this.onStatus = options.onStatus
    this.onError = options.onError
    this.runs = options.source.regions.map((region) => ({
      region,
      loaded: new Map(),
      loading: new Map(),
      failed: new Set(),
      wanted: null,
      scene: null,
      zoomedOut: false,
    }))
  }

  setColorizer(colorizer: LabelRasterColorizer): void {
    if (colorizer !== this.colorizer) {
      this.colorizer = colorizer
      this.tiles.clear()
    }
  }

  setPlane(plane: ImagePyramidPlane): void {
    this.plane = plane
  }

  dispose(): void {
    this.disposed = true

    for (const run of this.runs) {
      for (const controller of run.loading.values()) {
        controller.abort()
      }

      run.loading.clear()
    }

    this.tiles.clear()
  }

  // Works out the chunks the view needs and starts reading those it lacks.
  plan(
    viewState: OverviewViewState,
    viewport: CssViewportSize,
    pixelRatio: number,
  ): void {
    const bbox = morphologyViewportBbox(viewState, viewport)
    const padded = padBbox(bbox, PREFETCH_MARGIN)
    const screenPixels = viewport.width * viewport.height * pixelRatio * pixelRatio
    const maxPixels = Math.min(
      LABEL_OUTLINE_MAX_PIXELS,
      Math.max(MIN_LEVEL_PIXELS, screenPixels),
    )
    const planeKey = imagePlaneKey(this.plane)
    const centre = {
      x: (bbox.minX + bbox.maxX) / 2,
      y: (bbox.minY + bbox.maxY) / 2,
    }

    for (const run of this.runs) {
      const { region } = run
      const level = region.levelForBbox(bbox, maxPixels)

      // Without a coarser level, a wide view would read the whole raster.
      if (region.pixelsInBbox(level, bbox) > LABEL_OUTLINE_MAX_PIXELS) {
        this.abortReads(run)
        run.wanted = null
        run.scene = null
        run.zoomedOut = true
        continue
      }

      run.zoomedOut = false
      const generation = `${level.toString()}@${planeKey}`
      const key = (chunk: { readonly col: number; readonly row: number }) =>
        `${generation}/${chunk.col.toString()}/${chunk.row.toString()}`
      const toMicrometres = region.levelToMicrometres(level)
      const distanceToCentre = (chunk: {
        readonly col: number
        readonly row: number
      }) => {
        const window = region.chunkWindow(level, chunk.col, chunk.row)
        const point = applyToPoint(
          toMicrometres,
          window.x0 + window.width / 2,
          window.y0 + window.height / 2,
        )

        return (point.x - centre.x) ** 2 + (point.y - centre.y) ** 2
      }
      const ordered = region
        .chunksForBbox(level, padded)
        .map((chunk) => ({
          ...chunk,
          key: key(chunk),
          distance: distanceToCentre(chunk),
        }))
        .sort((left, right) => left.distance - right.distance)

      if (run.wanted?.generation !== generation) {
        // Reads for another level or plane are no longer needed.
        this.abortReads(run, generation)
        run.failed.clear()
      }

      run.wanted = {
        generation,
        level,
        visible: region.chunksForBbox(level, bbox).map(key),
        ordered: ordered.map(({ key: chunkKey, col, row }) => ({
          key: chunkKey,
          col,
          row,
        })),
      }
      // The chunks wanted now are the last to go.
      for (const { key: chunkKey } of [...ordered].reverse()) {
        const known = run.loaded.get(chunkKey)

        if (known !== undefined) {
          run.loaded.delete(chunkKey)
          run.loaded.set(chunkKey, known)
        }
      }

      this.startReads(run)
    }

    this.reportStatus()
  }

  // Draws what has been read, over a cleared canvas.
  draw(
    context: CanvasRenderingContext2D,
    viewState: OverviewViewState,
    viewport: CssViewportSize,
    pixelRatio: number,
  ): void {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, viewport.width * pixelRatio, viewport.height * pixelRatio)
    context.imageSmoothingEnabled = false
    const view = viewAffine(viewState, viewport, pixelRatio)

    let drawn = 0

    for (const run of this.runs) {
      this.updateScene(run)

      if (run.scene === null) {
        continue
      }

      const toScreen = composeAffine(view, run.region.levelToMicrometres(run.scene.level))

      for (const chunk of run.scene.chunks.values()) {
        drawn += this.drawChunk(context, run, chunk, toScreen, viewport, pixelRatio)
      }
    }

    context.setTransform(1, 0, 0, 1, 0, 0)

    // Tiles painted for this view stay, however many it takes.
    const limit = Math.max(MAX_PAINTED_TILES, drawn * 2)

    for (const oldest of this.tiles.keys()) {
      if (this.tiles.size <= limit) {
        break
      }

      this.tiles.delete(oldest)
    }
  }

  private startReads(run: RegionRun): void {
    const { wanted } = run

    if (wanted === null || this.disposed) {
      return
    }

    for (const chunk of wanted.ordered) {
      if (run.loading.size >= MAX_CONCURRENT_READS) {
        return
      }

      if (
        run.loaded.has(chunk.key) ||
        run.loading.has(chunk.key) ||
        run.failed.has(chunk.key)
      ) {
        continue
      }

      const controller = new AbortController()
      run.loading.set(chunk.key, controller)
      run.region
        .chunk(wanted.level, chunk.col, chunk.row, {
          signal: controller.signal,
          plane: this.plane,
        })
        .then(
          (read) => {
            forget(run, chunk.key, controller)

            if (this.disposed) {
              return
            }

            run.loaded.set(chunk.key, read)
            trimLoaded(run)
            this.onChange()
            this.startReads(run)
            this.reportStatus()
          },
          (error: unknown) => {
            forget(run, chunk.key, controller)

            if (this.disposed) {
              return
            }

            if (!isAbortError(error)) {
              run.failed.add(chunk.key)
              this.onError?.(error instanceof Error ? error : new Error(String(error)))
            }

            this.startReads(run)
            this.reportStatus()
          },
        )
    }
  }

  private abortReads(run: RegionRun, keepGeneration?: string): void {
    for (const [key, controller] of run.loading) {
      if (keepGeneration === undefined || !key.startsWith(`${keepGeneration}/`)) {
        controller.abort()
        run.loading.delete(key)
      }
    }
  }

  // Whole once every chunk in view is read. Until then the scene stays the
  // last whole one, unless it is of the same level and plane, which the new
  // chunks join.
  private updateScene(run: RegionRun): void {
    const { wanted } = run

    if (wanted === null) {
      run.scene = null
      return
    }

    const ready = new Map<string, LabelRasterChunk>()

    for (const { key } of wanted.ordered) {
      const loaded = run.loaded.get(key)

      if (loaded !== undefined) {
        ready.set(key, loaded)
      }
    }

    const whole = wanted.visible.every((key) => ready.has(key))

    if (whole) {
      run.scene = { generation: wanted.generation, level: wanted.level, chunks: ready }
      return
    }

    if (run.scene === null || run.scene.generation === wanted.generation) {
      const kept = new Map<string, LabelRasterChunk>()

      for (const [key, chunk] of run.scene?.chunks ?? []) {
        if (wanted.ordered.some((candidate) => candidate.key === key)) {
          kept.set(key, chunk)
        }
      }

      run.scene = {
        generation: wanted.generation,
        level: wanted.level,
        chunks: new Map([...kept, ...ready]),
      }
    }
  }

  private reportStatus(): void {
    const status: LabelRasterStatus = this.runs.some((run) => run.zoomedOut)
      ? 'zoom-in'
      : this.runs.some(
            (run) =>
              run.loading.size > 0 ||
              run.wanted?.visible.some(
                (key) => !run.loaded.has(key) && !run.failed.has(key),
              ),
          )
        ? 'loading'
        : 'ready'

    if (status !== this.status) {
      this.status = status
      this.onStatus?.(status)
    }
  }

  private drawChunk(
    context: CanvasRenderingContext2D,
    run: RegionRun,
    chunk: LabelRasterChunk,
    toScreen: Affine2D,
    viewport: CssViewportSize,
    pixelRatio: number,
  ): number {
    const screenWidth = viewport.width * pixelRatio
    const screenHeight = viewport.height * pixelRatio
    let drawn = 0

    for (let y = 0; y < chunk.height; y += LABEL_RASTER_TILE_PIXELS) {
      for (let x = 0; x < chunk.width; x += LABEL_RASTER_TILE_PIXELS) {
        const width = Math.min(LABEL_RASTER_TILE_PIXELS, chunk.width - x)
        const height = Math.min(LABEL_RASTER_TILE_PIXELS, chunk.height - y)
        const placed = composeAffine(toScreen, {
          a: 1,
          b: 0,
          c: chunk.x0 + x,
          d: 0,
          e: 1,
          f: chunk.y0 + y,
        })

        if (!overlapsScreen(placed, width, height, screenWidth, screenHeight)) {
          continue
        }

        const surface = this.paintedTile(run, chunk, { x, y, width, height })

        if (surface === null) {
          continue
        }

        drawn += 1

        if (placed.b === 0 && placed.d === 0 && placed.a > 0 && placed.e > 0) {
          // Edges snap to whole pixels, so neighbouring tiles meet without a
          // seam.
          const left = Math.round(placed.c)
          const top = Math.round(placed.f)
          context.drawImage(
            surface.image,
            left,
            top,
            Math.round(placed.a * width + placed.c) - left,
            Math.round(placed.e * height + placed.f) - top,
          )
          continue
        }

        context.setTransform(placed.a, placed.d, placed.b, placed.e, placed.c, placed.f)
        context.drawImage(surface.image, 0, 0)
        context.setTransform(1, 0, 0, 1, 0, 0)
      }
    }

    return drawn
  }

  private paintedTile(
    run: RegionRun,
    chunk: LabelRasterChunk,
    window: {
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    },
  ): LabelRasterSurface | null {
    let number = this.chunkNumbers.get(chunk)

    if (number === undefined) {
      number = this.nextChunkNumber
      this.nextChunkNumber += 1
      this.chunkNumbers.set(chunk, number)
    }

    const key = `${number.toString()}/${window.x.toString()}/${window.y.toString()}`
    const known = this.tiles.get(key)

    if (known !== undefined) {
      this.tiles.delete(key)
      this.tiles.set(key, known)
      return known
    }

    let palettes = this.palettes.get(chunk)

    if (palettes?.colorizer !== this.colorizer) {
      palettes = {
        colorizer: this.colorizer,
        palette: labelRasterPalette(
          chunk,
          (label) => run.region.cellIdOf(label),
          this.colorizer,
        ),
      }
      this.palettes.set(chunk, palettes)
    }

    const surface = this.surface(window.width, window.height)

    if (surface === null) {
      return null
    }

    const pixels = new Uint32Array(window.width * window.height)
    fillLabelRasterPixels(chunk, palettes.palette, window, pixels)
    surface.paint(new Uint8ClampedArray(pixels.buffer))
    this.tiles.set(key, surface)
    return surface
  }
}

// A canvas element's 2D surface, or null where there is none.
function createCanvasSurface(width: number, height: number): LabelRasterSurface | null {
  if (typeof document === 'undefined') {
    return null
  }

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')

  if (context === null) {
    return null
  }

  return {
    image: canvas,
    paint: (rgba) => {
      context.putImageData(new ImageData(rgba, width, height), 0, 0)
    },
  }
}

// µm to device pixels. Data x runs right and data y runs down the screen, with
// the view's target at the middle of the viewport (as the image canvas draws).
export function viewAffine(
  viewState: OverviewViewState,
  viewport: CssViewportSize,
  pixelRatio: number,
): Affine2D {
  const scale = scaleFromZoom(viewState.zoom) * pixelRatio

  return {
    a: scale,
    b: 0,
    c: (viewport.width / 2) * pixelRatio - viewState.target[0] * scale,
    d: 0,
    e: scale,
    f: (viewport.height / 2) * pixelRatio + viewState.target[1] * scale,
  }
}

function padBbox(bbox: BBox, share: number): BBox {
  const x = (bbox.maxX - bbox.minX) * share
  const y = (bbox.maxY - bbox.minY) * share

  return {
    minX: (bbox.minX - x) as BBox['minX'],
    maxX: (bbox.maxX + x) as BBox['maxX'],
    minY: (bbox.minY - y) as BBox['minY'],
    maxY: (bbox.maxY + y) as BBox['maxY'],
  }
}

function applyToPoint(
  affine: Affine2D,
  x: number,
  y: number,
): { readonly x: number; readonly y: number } {
  return {
    x: affine.a * x + affine.b * y + affine.c,
    y: affine.d * x + affine.e * y + affine.f,
  }
}

// Ends the read a controller stands for, unless a newer read of the chunk has
// taken its place.
function forget(run: RegionRun, key: string, controller: AbortController): void {
  if (run.loading.get(key) === controller) {
    run.loading.delete(key)
  }
}

// Keeps at least the chunks a view needs, however small they are.
function trimLoaded(run: RegionRun): void {
  const limit = Math.max(MAX_LOADED_CHUNKS, (run.wanted?.ordered.length ?? 0) * 2)

  for (const key of run.loaded.keys()) {
    if (run.loaded.size <= limit) {
      return
    }

    run.loaded.delete(key)
  }
}

// Whether a tile of `width` x `height` pixels, placed by `placed`, reaches the
// screen.
function overlapsScreen(
  placed: Affine2D,
  width: number,
  height: number,
  screenWidth: number,
  screenHeight: number,
): boolean {
  const corners = [
    applyToPoint(placed, 0, 0),
    applyToPoint(placed, width, 0),
    applyToPoint(placed, 0, height),
    applyToPoint(placed, width, height),
  ]
  const xs = corners.map((corner) => corner.x)
  const ys = corners.map((corner) => corner.y)

  return (
    Math.max(...xs) > 0 &&
    Math.min(...xs) < screenWidth &&
    Math.max(...ys) > 0 &&
    Math.min(...ys) < screenHeight
  )
}
