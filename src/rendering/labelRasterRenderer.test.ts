import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as zarr from 'zarrita'
import type { LabelRasterRegion } from '../datasets/labelRaster'
import { packLabelIds } from '../datasets/spatialDataLabelIds'
import {
  SpatialDataLabelsReader,
  type SpatialDataLabelIdReader,
  type SpatialDataLabelLevel,
} from '../datasets/spatialDataLabels'
import { SpatialDataLabelRasterRegion } from '../datasets/spatialDataLabelRaster'
import type { Affine2D } from '../datasets/spatialDataTransforms'
import type { OverviewViewState } from './deckLayerTypes'
import {
  createLabelRasterColorizer,
  packLabelRasterColor,
  type LabelRasterColorizer,
} from './labelRasterColors'
import {
  LabelRasterRenderer,
  viewAffine,
  type LabelRasterStatus,
  type LabelRasterSurface,
} from './labelRasterRenderer'

// An 8 x 4 label raster in two 4 x 4 chunks:
//   1 1 0 0 | 3 3 0 0
//   1 1 0 2 | 3 3 0 2
//   0 0 0 2 | 0 0 0 2
//   0 0 0 0 | 0 0 0 0
const LEFT = Int32Array.from([1, 1, 0, 0, 1, 1, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0])
const RIGHT = Int32Array.from([3, 3, 0, 0, 3, 3, 0, 2, 0, 0, 0, 2, 0, 0, 0, 0])

function level(
  width: number,
  height: number,
  chunk: number,
  scale = 1,
): SpatialDataLabelLevel {
  return {
    array: { shape: [height, width], chunks: [chunk, chunk] } as unknown as zarr.Array<
      zarr.DataType,
      zarr.Readable
    >,
    width,
    height,
    chunkWidth: chunk,
    chunkHeight: chunk,
    xAxis: 1,
    yAxis: 0,
    scaleX: scale,
    scaleY: scale,
  }
}

interface Fixture {
  readonly region: SpatialDataLabelRasterRegion
  readonly idReader: ReturnType<typeof vi.fn<SpatialDataLabelIdReader>>
}

// The raster under `toTarget`, in units that are `micrometersPerUnit` µm.
function fixture(
  options: {
    readonly levels?: readonly SpatialDataLabelLevel[]
    readonly toTarget?: Affine2D
    readonly micrometersPerUnit?: number
    readonly idReader?: SpatialDataLabelIdReader
  } = {},
): Fixture {
  const idReader = vi.fn<SpatialDataLabelIdReader>(
    options.idReader ??
      (async (request) =>
        packLabelIds(
          request.coords[1] === 0 ? LEFT : RIGHT,
          request.width,
          request.height,
        )),
  )
  const reader = new SpatialDataLabelsReader(
    options.levels ?? [level(8, 4, 4)],
    options.toTarget ?? { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
    { tracer: vi.fn(), idReader },
  )
  const cellIds = new Map([
    [1, 'cell-a'],
    [2, 'cell-b'],
  ])

  return {
    region: new SpatialDataLabelRasterRegion(
      'seg',
      reader,
      options.micrometersPerUnit ?? 1,
      cellIds,
    ),
    idReader,
  }
}

// Surfaces that keep what they were painted with, and a context that keeps
// what was drawn on it.
function recorders() {
  const painted: {
    readonly image: object
    readonly width: number
    readonly height: number
    readonly pixels: Uint32Array
  }[] = []
  const surface = (width: number, height: number): LabelRasterSurface => {
    const image = { width, height }

    return {
      image: image as unknown as CanvasImageSource,
      paint: (rgba) => {
        painted.push({
          image,
          width,
          height,
          pixels: new Uint32Array(rgba.slice().buffer),
        })
      },
    }
  }
  const context = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    imageSmoothingEnabled: true,
  }

  return {
    painted,
    surface,
    context: context as unknown as CanvasRenderingContext2D,
    calls: context,
  }
}

// A view of data x 0-80, y 0-40 µm at one screen pixel per µm: its target is
// at the middle, and the y of a view's target runs the other way.
function view(x: number, y: number, zoom: number): OverviewViewState {
  return { target: [x, y, 0], zoom, minZoom: -16, maxZoom: 12 }
}

const VIEW = view(40, -20, 0)
const VIEWPORT = { width: 80, height: 40 }

const colourOf = (cellId: string | undefined): [number, number, number] =>
  cellId === 'cell-a' ? [200, 10, 10] : cellId === 'cell-b' ? [10, 200, 10] : [9, 9, 9]
const BY_CELL: LabelRasterColorizer = createLabelRasterColorizer({
  cellColor: (cellId) => [...colourOf(cellId), 255],
})

function renderer(region: LabelRasterRegion, extra: object = {}) {
  const onChange = vi.fn()
  const onStatus = vi.fn<(status: LabelRasterStatus) => void>()
  const onError = vi.fn()
  const recorded = recorders()
  const instance = new LabelRasterRenderer({
    source: { regions: [region] },
    colorizer: BY_CELL,
    onChange,
    onStatus,
    onError,
    surface: recorded.surface,
    ...extra,
  })

  return { instance, onChange, onStatus, onError, ...recorded }
}

// Waits until the chunks asked for have been read.
async function settle(
  onChange: { readonly mock: { readonly calls: unknown[] } },
  count: number,
) {
  await vi.waitFor(() => {
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(count)
  })
}

// The tile drawn leftmost by the last draws, with the pixels it was painted
// with.
// The destination rectangles of the tiles drawn, left to right.
function rectsDrawn(calls: ReturnType<typeof recorders>['calls']): unknown[][] {
  return calls.drawImage.mock.calls
    .map(([, x, y, width, height]) => [x, y, width, height] as unknown[])
    .sort(([left], [right]) => (left as number) - (right as number))
}

function leftmostTile(
  painted: ReturnType<typeof recorders>['painted'],
  calls: ReturnType<typeof recorders>['calls'],
) {
  const drawn = [...calls.drawImage.mock.calls].sort(
    ([, left], [, right]) => left - right,
  )
  const image = drawn[0]?.[0] as object | undefined

  return painted.findLast((tile) => tile.image === image)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LabelRasterRenderer', () => {
  it("paints each label's pixels in its cell's colour and draws the tiles in place", async () => {
    const { region } = fixture({ toTarget: { a: 10, b: 0, c: 0, d: 0, e: 10, f: 0 } })
    const { instance, onChange, painted, context, calls } = renderer(region)

    instance.plan(VIEW, VIEWPORT, 1)
    await settle(onChange, 2)
    instance.draw(context, VIEW, VIEWPORT, 1)

    // One tile for each chunk.
    expect(painted).toHaveLength(2)
    const red = packLabelRasterColor(200, 10, 10)
    const green = packLabelRasterColor(10, 200, 10)
    expect(Array.from(leftmostTile(painted, calls)?.pixels ?? [])).toEqual(
      Array.from(LEFT, (label) => (label === 1 ? red : label === 2 ? green : 0)),
    )
    // Label 3 has no table row, so it has a colour of its own.
    const labelThree = painted.find((tile) => tile !== leftmostTile(painted, calls))
      ?.pixels[0]
    expect(labelThree).not.toBe(0)
    expect(labelThree).not.toBe(red)
    // Each tile is 4 label pixels of 10 µm, at one screen pixel to the µm.
    const rects = rectsDrawn(calls)
    expect(rects).toEqual([
      [0, 0, 40, 40],
      [40, 0, 40, 40],
    ])
    // Pixels are not smoothed: ids cannot be averaged.
    expect(context.imageSmoothingEnabled).toBe(false)
  })

  it('draws no pixel of a label its colour leaves out (hidden classes)', async () => {
    const { region } = fixture()
    const { instance, onChange, painted, context, calls } = renderer(region)
    instance.setColorizer(
      createLabelRasterColorizer({
        // Cell a is in a class that is hidden, so it fades back.
        cellColor: (cellId) =>
          cellId === 'cell-a' ? [72, 68, 58, 16] : [10, 200, 10, 255],
      }),
    )

    instance.plan(VIEW, VIEWPORT, 1)
    await settle(onChange, 2)
    instance.draw(context, VIEW, VIEWPORT, 1)

    const green = packLabelRasterColor(10, 200, 10)
    expect(Array.from(leftmostTile(painted, calls)?.pixels ?? [])).toEqual(
      Array.from(LEFT, (label) => (label === 2 ? green : 0)),
    )
  })

  it('paints again in a new colouring without reading a chunk again', async () => {
    const { region, idReader } = fixture()
    const { instance, onChange, painted, context, calls } = renderer(region)

    instance.plan(VIEW, VIEWPORT, 1)
    await settle(onChange, 2)
    instance.draw(context, VIEW, VIEWPORT, 1)
    expect(painted).toHaveLength(2)
    expect(idReader).toHaveBeenCalledTimes(2)

    // Drawn again in the same colours: nothing is painted or read.
    instance.draw(context, VIEW, VIEWPORT, 1)
    expect(painted).toHaveLength(2)

    instance.setColorizer(
      createLabelRasterColorizer({ cellColor: () => [0, 0, 255, 255] }),
    )
    instance.plan(VIEW, VIEWPORT, 1)
    calls.drawImage.mockClear()
    instance.draw(context, VIEW, VIEWPORT, 1)

    expect(painted).toHaveLength(4)
    expect(idReader).toHaveBeenCalledTimes(2)
    const blue = packLabelRasterColor(0, 0, 255)
    expect(Array.from(leftmostTile(painted, calls)?.pixels ?? [])).toEqual(
      Array.from(LEFT, (label) => (label === 0 ? 0 : blue)),
    )
  })

  it("places the tiles by the labels' transformation", async () => {
    // Pixels of 2 units, 3 µm each, shifted by 10 units in x and 5 in y.
    const { region } = fixture({
      toTarget: { a: 2, b: 0, c: 10, d: 0, e: 2, f: 5 },
      micrometersPerUnit: 3,
    })
    const wide = view(60, -30, 0)
    const { instance, onChange, context, calls } = renderer(region)
    const viewport = { width: 120, height: 60 }

    instance.plan(wide, viewport, 1)
    await settle(onChange, 2)
    instance.draw(context, wide, viewport, 1)

    // A chunk is 4 pixels of 6 µm; the raster starts at (30, 15) µm.
    const rects = rectsDrawn(calls)
    expect(rects).toEqual([
      [30, 15, 24, 24],
      [54, 15, 24, 24],
    ])
  })

  it('draws a rotated or flipped raster through the full transform', async () => {
    // Pixels turned a quarter: x runs down the screen, y runs left.
    const { region } = fixture({ toTarget: { a: 0, b: -10, c: 80, d: 10, e: 0, f: 0 } })
    const { instance, onChange, context, calls } = renderer(region)
    // The raster is 40 µm wide and 80 tall now.
    const tall = view(40, -40, 0)
    const viewport = { width: 80, height: 80 }

    instance.plan(tall, viewport, 1)
    await settle(onChange, 2)
    instance.draw(context, tall, viewport, 1)

    const transforms = calls.setTransform.mock.calls
      .map((args) => args as number[])
      .filter(([a, d]) => a !== 1 || d !== 0)
      .sort((left, right) => (left[5] ?? 0) - (right[5] ?? 0))
    // A pixel (x, y) of the left chunk lands at (80 - 10y, 10x): its tile is
    // drawn with that matrix, and the right chunk (x from 4) 40 µm lower.
    expect(transforms).toEqual([
      [0, 10, -10, 0, 80, 0],
      [0, 10, -10, 0, 80, 40],
    ])
  })

  it('says to zoom in when the labels have no level that fits the view', async () => {
    // 5,000 x 5,000 pixels of one level, which is 25 million to read.
    const { region, idReader } = fixture({ levels: [level(5000, 5000, 1000)] })
    const { instance, onStatus, painted, context } = renderer(region)
    const wide = view(2500, -2500, -3)

    instance.plan(wide, { width: 1000, height: 1000 }, 1)
    instance.draw(context, wide, { width: 1000, height: 1000 }, 1)

    expect(onStatus).toHaveBeenLastCalledWith('zoom-in')
    expect(idReader).not.toHaveBeenCalled()
    expect(painted).toHaveLength(0)
  })

  describe('over a pyramid', () => {
    // 2,000 x 2,000 pixels in four chunks, and a level half that in one. A
    // screen of 100 x 100 pixels reads up to a million label pixels.
    const levels = [level(2000, 2000, 1000), level(1000, 1000, 1000, 2)]
    const viewport = { width: 100, height: 100 }
    const near = view(500, -500, 0)
    const far = view(1000, -1000, -4)
    // Each level's chunks hold their own label, so a tile says where it is from.
    const filled = (request: { readonly level: { readonly width: number } }) =>
      packLabelIds(
        new Float64Array(1000 * 1000).fill(request.level.width === 2000 ? 1 : 2),
        1000,
        1000,
      )

    it('reads the finest level that fits the screen, then a coarser one when zoomed out', async () => {
      const { region, idReader } = fixture({ levels, idReader: async (r) => filled(r) })
      const { instance, onChange, onStatus, context } = renderer(region)

      instance.plan(near, viewport, 1)
      await settle(onChange, 1)
      expect(idReader.mock.calls.map(([request]) => request.level.width)).toEqual([2000])
      expect(onStatus).toHaveBeenLastCalledWith('ready')

      instance.plan(far, viewport, 1)
      await settle(onChange, 2)
      instance.draw(context, far, viewport, 1)

      // The whole raster is 4 million finest pixels, over the million asked
      // for, and 1 million at the next level.
      expect(idReader.mock.calls.at(-1)?.[0].level.width).toBe(1000)
    })

    it('keeps drawing the last whole view while the chunks of the next level come', async () => {
      const releases: (() => void)[] = []
      const { region } = fixture({
        levels,
        idReader: (request) =>
          request.level.width === 2000
            ? Promise.resolve(filled(request))
            : new Promise((resolve) => {
                releases.push(() => {
                  resolve(filled(request))
                })
              }),
      })
      const { instance, onChange, onStatus, painted, context, calls } = renderer(region)

      instance.plan(near, viewport, 1)
      await settle(onChange, 1)
      instance.draw(context, near, viewport, 1)
      const finest = calls.drawImage.mock.calls.length
      expect(finest).toBeGreaterThan(0)

      // Zoomed out: the coarse chunk is being read. The finest tiles stay.
      instance.plan(far, viewport, 1)
      expect(onStatus).toHaveBeenLastCalledWith('loading')
      calls.drawImage.mockClear()
      instance.draw(context, far, viewport, 1)
      expect(calls.drawImage.mock.calls.length).toBeGreaterThan(0)
      expect(painted.every((tile) => tile.pixels[0] === painted[0]?.pixels[0])).toBe(true)

      // Once it is read, the view is its own.
      expect(releases).toHaveLength(1)
      releases[0]?.()
      await settle(onChange, 2)
      calls.drawImage.mockClear()
      instance.draw(context, far, viewport, 1)
      expect(onStatus).toHaveBeenLastCalledWith('ready')
      expect(painted.at(-1)?.pixels[0]).not.toBe(painted[0]?.pixels[0])
    })
  })

  it('reports an unreadable chunk once, and does not ask for it again', async () => {
    const reads: (number | undefined)[] = []
    const { region } = fixture({
      idReader: async (request) => {
        reads.push(request.fixedAxes[0]?.index)
        throw new Error('403 Forbidden')
      },
    })
    const { instance, onError, onStatus } = renderer(region)

    instance.plan(VIEW, VIEWPORT, 1)
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(2)
    })
    // The same view does not ask for the failed chunks again.
    instance.plan(VIEW, VIEWPORT, 1)
    await Promise.resolve()
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: '403 Forbidden' }),
    )
    expect(onStatus).toHaveBeenLastCalledWith('ready')
    expect(reads).toHaveLength(2)
  })

  it('reads the chunks again at another plane of the image', async () => {
    const { region } = fixture()
    const chunk = vi.spyOn(region, 'chunk')
    const { instance, onChange } = renderer(region)

    instance.plan(VIEW, VIEWPORT, 1)
    await settle(onChange, 2)
    expect(chunk).toHaveBeenCalledTimes(2)
    expect(
      chunk.mock.calls.every(([, , , options]) => options?.plane?.t === undefined),
    ).toBe(true)

    instance.setPlane({ t: 3 })
    instance.plan(VIEW, VIEWPORT, 1)
    await settle(onChange, 4)

    expect(chunk).toHaveBeenCalledTimes(4)
    expect(chunk.mock.calls.slice(2).map(([, , , options]) => options?.plane)).toEqual([
      { t: 3 },
      { t: 3 },
    ])
  })

  it('stops reading and draws nothing once disposed', async () => {
    const { region, idReader } = fixture()
    const { instance, onChange } = renderer(region)

    instance.plan(VIEW, VIEWPORT, 1)
    instance.dispose()
    await Promise.resolve()
    await Promise.resolve()

    expect(idReader).toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('viewAffine', () => {
  it('maps data in µm to device pixels about the middle of the viewport', () => {
    const affine = viewAffine(view(10, -5, 1), { width: 100, height: 50 }, 2)

    // Two screen pixels to the µm at zoom 1, doubled by the pixel ratio.
    expect(affine).toEqual({ a: 4, b: 0, c: 100 - 40, d: 0, e: 4, f: 50 - 20 })
  })
})
