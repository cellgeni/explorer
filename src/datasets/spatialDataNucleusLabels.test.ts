import { describe, expect, it, vi } from 'vitest'
import type * as zarr from 'zarrita'
import { micrometers } from '../data/coords'
import { packLabelIds } from './spatialDataLabelIds'
import {
  SpatialDataLabelsReader,
  type SpatialDataLabelIdReader,
  type SpatialDataLabelLevel,
  type SpatialDataLabelTracer,
} from './spatialDataLabels'
import { traceLabelEdges } from './spatialDataLabelTrace'
import {
  NucleusLabelsLayer,
  sameLabelGrid,
  tallyNucleusCells,
} from './spatialDataNucleusLabels'
import type { Affine2D } from './spatialDataTransforms'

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

const IDENTITY: Affine2D = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }

// A reader of one 4 x 4 chunk holding `pixels`, traced and read as ids.
function readerOf(
  pixels: readonly number[],
  options: {
    readonly levels?: readonly SpatialDataLabelLevel[]
    readonly toTarget?: Affine2D
  } = {},
): { readonly reader: SpatialDataLabelsReader; readonly ids: ReturnType<typeof vi.fn> } {
  const tracer: SpatialDataLabelTracer = async (request) =>
    traceLabelEdges(
      pixels,
      request.width,
      request.height,
      request.x0,
      request.y0,
      request.level.width,
    )
  const ids = vi.fn<SpatialDataLabelIdReader>(async (request) =>
    packLabelIds(pixels, request.width, request.height),
  )

  return {
    reader: new SpatialDataLabelsReader(
      options.levels ?? [level(4, 4, 4)],
      options.toTarget ?? IDENTITY,
      { tracer, idReader: ids },
    ),
    ids,
  }
}

describe('tallyNucleusCells', () => {
  it('names the cell label under each nucleus label', () => {
    // 4 x 2. Nuclei: 7 (left two columns, cell 1), 9 (right column, cell 2).
    const nuclei = packLabelIds([7, 7, 0, 9, 7, 7, 0, 9], 4, 2)
    const cells = packLabelIds([1, 1, 1, 2, 1, 1, 1, 2], 4, 2)

    expect(tallyNucleusCells(nuclei, cells)).toEqual(
      new Map([
        [7, 1],
        [9, 2],
      ]),
    )
  })

  it("takes the cell under most of a nucleus's pixels, and 0 for one over no cell", () => {
    // Nucleus 5 has three pixels in cell 4 and one over none; nucleus 6 is
    // over none.
    const nuclei = packLabelIds([5, 5, 5, 5, 0, 6, 6, 0], 4, 2)
    const cells = packLabelIds([4, 4, 4, 0, 0, 0, 0, 0], 4, 2)

    expect(tallyNucleusCells(nuclei, cells)).toEqual(
      new Map([
        [5, 4],
        [6, 0],
      ]),
    )
  })

  it('keeps ids above 2^32 exactly', () => {
    const big = 2 ** 40 + 3
    const nuclei = packLabelIds([big, big], 2, 1)
    const cells = packLabelIds([2 ** 41 + 1, 2 ** 41 + 1], 2, 1)

    expect(tallyNucleusCells(nuclei, cells)).toEqual(new Map([[big, 2 ** 41 + 1]]))
  })

  it('has no link for an empty raster', () => {
    expect(
      tallyNucleusCells(packLabelIds([0, 0], 2, 1), packLabelIds([1, 1], 2, 1)).size,
    ).toBe(0)
  })
})

describe('sameLabelGrid', () => {
  const reader = (
    levels: readonly SpatialDataLabelLevel[],
    toTarget: Affine2D = IDENTITY,
  ) => readerOf([], { levels, toTarget }).reader

  it('holds for rasters with the same levels, chunks and placement', () => {
    expect(sameLabelGrid(reader([level(8, 4, 4)]), reader([level(8, 4, 4)]))).toBe(true)
  })

  it('does not hold when the size, chunking, levels or placement differ', () => {
    const base = reader([level(8, 4, 4)])

    expect(sameLabelGrid(base, reader([level(8, 8, 4)]))).toBe(false)
    expect(sameLabelGrid(base, reader([level(8, 4, 2)]))).toBe(false)
    expect(sameLabelGrid(base, reader([level(8, 4, 4), level(4, 2, 4, 2)]))).toBe(false)
    expect(sameLabelGrid(base, reader([level(8, 4, 4)], { ...IDENTITY, c: 1 }))).toBe(
      false,
    )
    expect(sameLabelGrid(base, reader([level(8, 4, 4)], { ...IDENTITY, a: 2 }))).toBe(
      false,
    )
  })
})

describe('NucleusLabelsLayer', () => {
  const view = {
    minX: micrometers(0),
    maxX: micrometers(8),
    minY: micrometers(0),
    maxY: micrometers(8),
  }
  // Cell 1 over the left half and cell 2 over the right half of a 4 x 4 raster;
  // nucleus 5 in cell 1 and nucleus 6 in cell 2.
  const CELLS = [1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2]
  const NUCLEI = [0, 5, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0]

  it('reads the nuclei and cells of a chunk once, however often it is viewed', async () => {
    const nuclei = readerOf(NUCLEI)
    const cells = readerOf(CELLS)
    const layer = new NucleusLabelsLayer({
      name: 'nuclei',
      reader: nuclei.reader,
      micrometersPerUnit: 1,
      cells: {
        reader: cells.reader,
        cellIds: new Map([
          [1, 'a'],
          [2, 'b'],
        ]),
      },
    })

    const first = await layer.outlines(view)
    const second = await layer.outlines(view)

    expect(first.map((element) => element.id).sort()).toEqual([
      'a#nucleus-5',
      'b#nucleus-6',
    ])
    expect(second).toEqual(first)
    expect(nuclei.ids).toHaveBeenCalledTimes(1)
    expect(cells.ids).toHaveBeenCalledTimes(1)
  })

  it('draws outlines in µm', async () => {
    const nuclei = readerOf(NUCLEI, { toTarget: { ...IDENTITY, a: 2, e: 2 } })
    const layer = new NucleusLabelsLayer({
      name: 'nuclei',
      reader: nuclei.reader,
      micrometersPerUnit: 3,
    })

    const [first] = await layer.outlines(view)
    const ring = first?.geometry.kind === 'polygon' ? first.geometry.rings[0] : []

    // Label 5 is the pixel at column 1, row 0: x 2-4 units, y 0-2, of 3 µm.
    expect(first?.id).toBe('nuclei#5')
    expect(Math.min(...(ring?.map((point) => point.x) ?? []))).toBe(6)
    expect(Math.max(...(ring?.map((point) => point.x) ?? []))).toBe(12)
    expect(Math.max(...(ring?.map((point) => point.y) ?? []))).toBe(6)
  })
})
