import { render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as zarr from 'zarrita'
import { packLabelIds } from '../datasets/spatialDataLabelIds'
import {
  SpatialDataLabelsReader,
  type SpatialDataLabelIdReader,
} from '../datasets/spatialDataLabels'
import { SpatialDataLabelRasterRegion } from '../datasets/spatialDataLabelRaster'
import {
  createLabelRasterColorizer,
  packLabelRasterColor,
} from '../rendering/labelRasterColors'
import type { OverviewViewState } from '../rendering/deckLayerTypes'
import { LabelRasterCanvas } from './LabelRasterCanvas'

// 4 x 4 labels in one chunk: label 1 on the left half, 2 on the right.
const LABELS = Float64Array.from([1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2])

function region(idReader: SpatialDataLabelIdReader) {
  const reader = new SpatialDataLabelsReader(
    [
      {
        array: { shape: [4, 4], chunks: [4, 4] } as unknown as zarr.Array<
          zarr.DataType,
          zarr.Readable
        >,
        width: 4,
        height: 4,
        chunkWidth: 4,
        chunkHeight: 4,
        xAxis: 1,
        yAxis: 0,
        scaleX: 1,
        scaleY: 1,
      },
    ],
    { a: 10, b: 0, c: 0, d: 0, e: 10, f: 0 },
    { tracer: vi.fn(), idReader },
  )

  return new SpatialDataLabelRasterRegion(
    'seg',
    reader,
    1,
    new Map([
      [1, 'cell-a'],
      [2, 'cell-b'],
    ]),
  )
}

const VIEW: OverviewViewState = {
  target: [20, -20, 0],
  zoom: 0,
  minZoom: -8,
  maxZoom: 12,
}

describe('LabelRasterCanvas', () => {
  const context = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    imageSmoothingEnabled: true,
  }

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      top: 0,
      left: 0,
      right: 40,
      bottom: 40,
      toJSON: () => ({}),
    })
    // jsdom has no ImageData.
    vi.stubGlobal(
      'ImageData',
      class {
        constructor(
          readonly data: Uint8ClampedArray,
          readonly width: number,
          readonly height: number,
        ) {}
      },
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    context.setTransform.mockClear()
    context.clearRect.mockClear()
    context.drawImage.mockClear()
    context.putImageData.mockClear()
  })

  // The pixels of the nth tile painted.
  const painted = (index: number): number[] => {
    const image = context.putImageData.mock.calls[index]?.[0] as
      { readonly data: Uint8ClampedArray } | undefined
    return Array.from(new Uint32Array((image?.data ?? new Uint8ClampedArray(0)).buffer))
  }

  it('draws the chunks it reads in the colours it is given, at the opacity it is given', async () => {
    const idReader = vi.fn<SpatialDataLabelIdReader>(async () =>
      packLabelIds(LABELS, 4, 4),
    )
    const onStatus = vi.fn()
    const red = createLabelRasterColorizer({ cellColor: () => [255, 0, 0, 255] })
    const { container } = render(
      <LabelRasterCanvas
        source={{ regions: [region(idReader)] }}
        colorizer={red}
        opacity={0.5}
        viewState={VIEW}
        onStatus={onStatus}
      />,
    )

    await waitFor(() => {
      expect(context.drawImage).toHaveBeenCalled()
    })
    const canvas = container.querySelector('canvas')
    expect(canvas).toHaveClass('label-raster-canvas')
    expect(canvas?.style.opacity).toBe('0.5')
    expect(painted(0)).toEqual(Array<number>(16).fill(packLabelRasterColor(255, 0, 0)))
    expect(onStatus).toHaveBeenLastCalledWith('ready')
    expect(idReader).toHaveBeenCalledTimes(1)
  })

  it('paints again in a new colouring and reads nothing again', async () => {
    const idReader = vi.fn<SpatialDataLabelIdReader>(async () =>
      packLabelIds(LABELS, 4, 4),
    )
    const source = { regions: [region(idReader)] }
    const byCell = createLabelRasterColorizer({
      cellColor: (cellId) => (cellId === 'cell-a' ? [255, 0, 0, 255] : [0, 0, 255, 255]),
    })
    const { rerender } = render(
      <LabelRasterCanvas
        source={source}
        colorizer={byCell}
        opacity={1}
        viewState={VIEW}
      />,
    )
    await waitFor(() => {
      expect(context.putImageData).toHaveBeenCalledTimes(1)
    })
    const red = packLabelRasterColor(255, 0, 0)
    const blue = packLabelRasterColor(0, 0, 255)
    expect(painted(0)).toEqual(Array.from(LABELS, (label) => (label === 1 ? red : blue)))

    // The class of cell a is hidden now.
    rerender(
      <LabelRasterCanvas
        source={source}
        colorizer={createLabelRasterColorizer({
          cellColor: (cellId) =>
            cellId === 'cell-a' ? [72, 68, 58, 16] : [0, 0, 255, 255],
        })}
        opacity={1}
        viewState={VIEW}
      />,
    )

    await waitFor(() => {
      expect(context.putImageData).toHaveBeenCalledTimes(2)
    })
    expect(painted(1)).toEqual(Array.from(LABELS, (label) => (label === 1 ? 0 : blue)))
    expect(idReader).toHaveBeenCalledTimes(1)
  })

  it('stops reading when it unmounts', async () => {
    let signal: AbortSignal | undefined
    const idReader = vi.fn<SpatialDataLabelIdReader>(
      (request) =>
        new Promise((_resolve, reject) => {
          signal = request.signal
          request.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )
    const { unmount } = render(
      <LabelRasterCanvas
        source={{ regions: [region(idReader)] }}
        colorizer={createLabelRasterColorizer({})}
        opacity={1}
        viewState={VIEW}
      />,
    )
    await waitFor(() => {
      expect(idReader).toHaveBeenCalled()
    })

    unmount()

    expect(signal?.aborted).toBe(true)
  })
})
