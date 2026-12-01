import { describe, expect, it, vi } from 'vitest'
import * as zarr from 'zarrita'
import type { ZarrDecodePool } from '../workers/zarrDecodePool'
import { localFolderFromFiles, localFolderStore } from '../zarr/localFolderStore'
import { traceLabelEdges } from './spatialDataLabelTrace'
import { labelIdAt, packLabelIds } from './spatialDataLabelIds'
import {
  createWorkerLabelIdReader,
  createWorkerLabelTracer,
  omeZarrLabelPixelSize,
  openOmeZarrLabels,
  readLabelIdsOnMainThread,
  SpatialDataLabelsReader,
  traceLabelChunkOnMainThread,
  type SpatialDataLabelIdReader,
  type SpatialDataLabelLevel,
  type SpatialDataLabelTracer,
} from './spatialDataLabels'

// 12 x 2 label pixels in two 6-pixel chunks:
//   1 1 0 0 0 0 | 3 3 0 0 4 4
//   1 1 0 2 2 0 | 3 3 0 0 4 4
const CHUNKS = [
  Int32Array.from([1, 1, 0, 0, 0, 0, 1, 1, 0, 2, 2, 0]),
  Int32Array.from([3, 3, 0, 0, 4, 4, 3, 3, 0, 0, 4, 4]),
]

describe('SpatialDataLabelsReader', () => {
  it('joins only labels in view and reuses their rings', async () => {
    const tracer = vi.fn<SpatialDataLabelTracer>(async (request) =>
      traceLabelEdges(
        CHUNKS[request.coords[1] ?? 0] ?? new Int32Array(0),
        request.width,
        request.height,
        request.x0,
        request.y0,
        request.level.width,
      ),
    )
    const level: SpatialDataLabelLevel = {
      array: { shape: [2, 12] } as unknown as zarr.Array<zarr.DataType, zarr.Readable>,
      width: 12,
      height: 2,
      chunkWidth: 6,
      chunkHeight: 2,
      xAxis: 1,
      yAxis: 0,
      scaleX: 1,
      scaleY: 1,
    }
    const reader = new SpatialDataLabelsReader(
      [level],
      { a: 2, b: 0, c: 0, d: 0, e: 2, f: 0 },
      { tracer },
    )

    // Target x 0-7 covers label pixels 0-3.5 of the first chunk.
    const first = await reader.outlines(
      { minX: 0, maxX: 7, minY: 0, maxY: 4 },
      { maxPixels: 1_000 },
    )
    expect(first.map((outline) => outline.label).sort()).toEqual([1, 2])

    const again = await reader.outlines(
      { minX: 0, maxX: 7, minY: 0, maxY: 4 },
      { maxPixels: 1_000 },
    )
    expect(again.find((outline) => outline.label === 1)?.ring).toBe(
      first.find((outline) => outline.label === 1)?.ring,
    )

    const all = await reader.outlines(
      { minX: 0, maxX: 24, minY: 0, maxY: 4 },
      { maxPixels: 1_000, include: (label) => label !== 4 },
    )
    expect(all.map((outline) => outline.label).sort()).toEqual([1, 2, 3])
    // Each chunk is traced once.
    expect(tracer).toHaveBeenCalledTimes(2)
  })

  it('reads a tile again when the view whose read it joined is cancelled', async () => {
    // Each read waits until released, and fails if its own signal is aborted.
    const pending: (() => void)[] = []
    const tracer = vi.fn<SpatialDataLabelTracer>(
      (request) =>
        new Promise((resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
          pending.push(() =>
            resolve(
              traceLabelEdges(
                CHUNKS[request.coords[1] ?? 0] ?? new Int32Array(0),
                request.width,
                request.height,
                request.x0,
                request.y0,
                request.level.width,
              ),
            ),
          )
        }),
    )
    const level: SpatialDataLabelLevel = {
      array: { shape: [2, 12] } as unknown as zarr.Array<zarr.DataType, zarr.Readable>,
      width: 12,
      height: 2,
      chunkWidth: 6,
      chunkHeight: 2,
      xAxis: 1,
      yAxis: 0,
      scaleX: 1,
      scaleY: 1,
    }
    const reader = new SpatialDataLabelsReader(
      [level],
      { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
      { tracer },
    )
    const bounds = { minX: 0, maxX: 5, minY: 0, maxY: 2 }
    const earlier = new AbortController()
    const first = reader.outlines(bounds, { maxPixels: 1_000, signal: earlier.signal })
    const second = reader.outlines(bounds, {
      maxPixels: 1_000,
      signal: new AbortController().signal,
    })

    // The second view joined the first one's read; the first view is cancelled.
    earlier.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(tracer).toHaveBeenCalledTimes(2))
    pending.at(-1)?.()

    const outlines = await second
    expect(outlines.map((outline) => outline.label).sort()).toEqual([1, 2])
  })

  it('opens the first series of a bioformats2raw label store', async () => {
    // A 5D (t, c, z, y, x) big-endian uint16 mask, 4 x 2 pixels:
    //   1 1 0 2
    //   1 1 0 2
    const root = '/SPCOX-A-label.zarr'
    const mask = new DataView(new ArrayBuffer(16))
    ;[1, 1, 0, 2, 1, 1, 0, 2].forEach((label, index) => {
      mask.setUint16(index * 2, label, false)
    })
    const files = new Map<string, Uint8Array>([
      [`${root}/.zgroup`, json({ zarr_format: 2 })],
      [`${root}/.zattrs`, json({ 'bioformats2raw.layout': 3 })],
      [`${root}/0/.zgroup`, json({ zarr_format: 2 })],
      [
        `${root}/0/.zattrs`,
        json({
          multiscales: [
            {
              axes: ['t', 'c', 'z', 'y', 'x'].map((name) => ({ name })),
              datasets: [
                {
                  path: '0',
                  coordinateTransformations: [{ type: 'scale', scale: [1, 1, 1, 1, 1] }],
                },
              ],
            },
          ],
        }),
      ],
      [
        `${root}/0/0/.zarray`,
        json({
          zarr_format: 2,
          shape: [1, 1, 1, 2, 4],
          chunks: [1, 1, 1, 2, 4],
          dtype: '>u2',
          compressor: null,
          fill_value: 0,
          order: 'C',
          filters: null,
          dimension_separator: '/',
        }),
      ],
      [`${root}/0/0/0/0/0/0/0`, new Uint8Array(mask.buffer)],
    ])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input)
        const bytes = files.get(new URL(url).pathname)
        return new Response(bytes === undefined ? null : bytes.slice().buffer, {
          status: bytes === undefined ? 403 : 200,
        })
      }),
    )

    try {
      const reader = await openOmeZarrLabels(`https://example.test${root}`, {
        tracer: traceLabelChunkOnMainThread,
      })

      expect(reader.levels.map(({ width, height }) => [width, height])).toEqual([[4, 2]])
      // The scale of 1 bioformats2raw writes is not a pixel size: the axes
      // have no unit.
      expect(reader.pixelSize).toEqual({
        recorded: false,
        reason: 'its x axis declares no unit',
      })
      const outlines = await reader.outlines(
        { minX: 0, minY: 0, maxX: 4, maxY: 2 },
        { maxPixels: 100 },
      )

      // Rings are in label pixels.
      expect(
        outlines
          .map(({ label, ring }) => {
            const xs = ring.filter((_value, index) => index % 2 === 0)
            const ys = ring.filter((_value, index) => index % 2 === 1)
            return [
              label,
              Math.min(...xs),
              Math.max(...xs),
              Math.min(...ys),
              Math.max(...ys),
            ]
          })
          .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
      ).toEqual([
        [1, 0, 2, 0, 2],
        [2, 3, 4, 0, 2],
      ])

      // The same store picked as a folder from disk reads nothing over HTTP.
      const fetched = vi.mocked(fetch).mock.calls.length
      const folder = localFolderFromFiles(
        [...files].map(([path, bytes]) => {
          const file = new File([bytes.slice()], path.slice(path.lastIndexOf('/') + 1))
          Object.defineProperty(file, 'webkitRelativePath', { value: path.slice(1) })
          return file
        }),
      )
      if (folder === null) throw new Error('Expected a folder')
      const picked = await openOmeZarrLabels(folder.name, {
        store: localFolderStore(folder),
        tracer: traceLabelChunkOnMainThread,
      })
      const pickedOutlines = await picked.outlines(
        { minX: 0, minY: 0, maxX: 4, maxY: 2 },
        { maxPixels: 100 },
      )
      expect(pickedOutlines.map(({ label }) => label).sort()).toEqual([1, 2])
      expect(vi.mocked(fetch).mock.calls.length).toBe(fetched)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('the pixel size an OME-Zarr label image records', () => {
  const axes = (unit?: string) =>
    ['y', 'x'].map((name) => ({ name, type: 'space', ...(unit ? { unit } : {}) }))
  const scale = (...factors: number[]) => ({ type: 'scale', scale: factors })
  const attrs = (
    options: {
      readonly axes?: readonly unknown[]
      readonly level?: readonly unknown[]
      readonly image?: readonly unknown[]
    } = {},
  ) => ({
    multiscales: [
      {
        axes: options.axes ?? axes('micrometer'),
        ...(options.image === undefined
          ? {}
          : { coordinateTransformations: options.image }),
        datasets: [
          { path: '0', coordinateTransformations: options.level ?? [scale(0.25, 0.5)] },
          { path: '1', coordinateTransformations: [scale(0.5, 1)] },
        ],
      },
    ],
  })

  it('is the length unit times the first level scale, on x and y', () => {
    expect(omeZarrLabelPixelSize(attrs())).toEqual({ recorded: true, x: 0.5, y: 0.25 })
    // Units convert, and scales of the image and of the level multiply.
    expect(
      omeZarrLabelPixelSize(
        attrs({
          axes: axes('nanometer'),
          image: [scale(2, 2)],
          level: [scale(125, 250), { type: 'identity' }],
        }),
      ),
    ).toEqual({ recorded: true, x: 0.5, y: 0.25 })
    // OME-Zarr 0.5 keeps its metadata under `ome`.
    expect(omeZarrLabelPixelSize({ ome: attrs() })).toEqual({
      recorded: true,
      x: 0.5,
      y: 0.25,
    })
    // A translation of zero moves nothing.
    expect(
      omeZarrLabelPixelSize(
        attrs({
          level: [scale(0.25, 0.5), { type: 'translation', translation: [0, 0] }],
        }),
      ),
    ).toMatchObject({ recorded: true })
  })

  it.each([
    ['an axis without a unit', attrs({ axes: axes() }), 'its x axis declares no unit'],
    [
      'axes that are only names',
      attrs({ axes: ['y', 'x'] }),
      'its x axis declares no unit',
    ],
    [
      'a unit that is not a length',
      attrs({ axes: axes('pixel') }),
      'its x axis has the unit "pixel", which is not a known length',
    ],
    ['no scale', attrs({ level: [] }), 'it lists no scale for its pixels'],
    [
      'a scale that is not positive',
      attrs({ level: [scale(0, 0.5)] }),
      'its scale is not a positive number for x and y',
    ],
    [
      'a translation',
      attrs({ level: [scale(0.25, 0.5), { type: 'translation', translation: [10, 0] }] }),
      'it has a coordinate transformation of type "translation", which is not applied',
    ],
    [
      'an affine',
      attrs({ level: [{ type: 'affine', affine: [[1, 0, 0]] }] }),
      'it has a coordinate transformation of type "affine", which is not applied',
    ],
    ['no multiscales', {}, 'its x axis declares no unit'],
  ])('is not recorded with %s', (_name, input, reason) => {
    expect(omeZarrLabelPixelSize(input)).toEqual({ recorded: false, reason })
  })

  it('comes with a label image opened from its store', async () => {
    const root = '/sized-label.zarr'
    const files = new Map<string, Uint8Array>([
      [`${root}/.zgroup`, json({ zarr_format: 2 })],
      [
        `${root}/.zattrs`,
        json({
          multiscales: attrs().multiscales.map((multiscale) => ({
            ...multiscale,
            datasets: multiscale.datasets.slice(0, 1),
          })),
        }),
      ],
      [
        `${root}/0/.zarray`,
        json({
          zarr_format: 2,
          shape: [2, 4],
          chunks: [2, 4],
          dtype: '<u2',
          compressor: null,
          fill_value: 0,
          order: 'C',
          filters: null,
          dimension_separator: '/',
        }),
      ],
      [`${root}/0/0.0`, new Uint8Array(16)],
    ])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input)
        const bytes = files.get(new URL(url).pathname)
        return new Response(bytes === undefined ? null : bytes.slice().buffer, {
          status: bytes === undefined ? 404 : 200,
        })
      }),
    )

    try {
      const reader = await openOmeZarrLabels(`https://example.test${root}`, {
        tracer: traceLabelChunkOnMainThread,
      })

      expect(reader.pixelSize).toEqual({ recorded: true, x: 0.5, y: 0.25 })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('labels at a plane (plan 28-D9)', () => {
  // A t, z, y, x mask of 3 time points and 2 z planes, 2 x 4 pixels each, in
  // chunks of 2 time points: each plane's left 2 x 2 pixels hold the label
  // 10t + z + 1.
  const root = '/planes-labels.zarr'
  const sizeT = 3
  const sizeZ = 2
  const plane = (t: number, z: number) =>
    [0, 1].flatMap(() => [0, 1, 2, 3].map((x) => (x < 2 ? 10 * t + z + 1 : 0)))
  const chunkBytes = (chunkT: number) => {
    const values: number[] = []
    for (let t = chunkT * 2; t < chunkT * 2 + 2; t += 1) {
      for (let z = 0; z < sizeZ; z += 1) {
        values.push(...(t < sizeT ? plane(t, z) : plane(0, 0).map(() => 0)))
      }
    }
    return new Uint8Array(Int32Array.from(values).buffer)
  }
  const files = new Map<string, Uint8Array>([
    [`${root}/.zgroup`, json({ zarr_format: 2 })],
    [
      `${root}/.zattrs`,
      json({
        multiscales: [
          {
            axes: [
              { name: 't', type: 'time' },
              { name: 'z', type: 'space' },
              { name: 'y', type: 'space' },
              { name: 'x', type: 'space' },
            ],
            datasets: [{ path: '0' }],
          },
        ],
      }),
    ],
    [
      `${root}/0/.zarray`,
      json({
        zarr_format: 2,
        shape: [sizeT, sizeZ, 2, 4],
        chunks: [2, sizeZ, 2, 4],
        dtype: '<i4',
        compressor: null,
        fill_value: 0,
        order: 'C',
        filters: null,
        dimension_separator: '/',
      }),
    ],
    [`${root}/0/0/0/0/0`, chunkBytes(0)],
    [`${root}/0/1/0/0/0`, chunkBytes(1)],
  ])
  const bounds = { minX: 0, minY: 0, maxX: 4, maxY: 2 }

  async function openReader() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input)
        const bytes = files.get(new URL(url).pathname)
        return new Response(bytes === undefined ? null : bytes.slice().buffer, {
          status: bytes === undefined ? 404 : 200,
        })
      }),
    )
    return openOmeZarrLabels(`https://example.test${root}`, {
      tracer: traceLabelChunkOnMainThread,
    })
  }

  it("reads the image's time point and z plane", async () => {
    try {
      const reader = await openReader()
      const labelsAt = async (at?: { readonly t?: number; readonly z?: number }) =>
        (
          await reader.outlines(bounds, {
            maxPixels: 100,
            ...(at === undefined ? {} : { plane: at }),
          })
        ).map((outline) => outline.label)

      expect(reader.followsPlanes).toBe(true)
      expect(await labelsAt()).toEqual([1])
      expect(await labelsAt({ t: 1, z: 1 })).toEqual([12])
      // The second chunk along t.
      expect(await labelsAt({ t: 2, z: 0 })).toEqual([21])
      // Past the labels' time points: the last, and a notice.
      expect(await labelsAt({ t: 5 })).toEqual([21])
      expect(reader.planeNotice({ t: 5 })).toBe(
        'The labels have 3 time points; later ones show the last.',
      )
      expect(reader.planeNotice({ t: 2, z: 1 })).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("stretches its z planes over the image's", async () => {
    try {
      const opened = await openReader()
      const stretched = (imageZPlanes: number) =>
        new SpatialDataLabelsReader(
          opened.levels,
          { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
          { tracer: traceLabelChunkOnMainThread, imageZPlanes },
        )
      const labelsAt = async (
        reader: SpatialDataLabelsReader,
        at: { readonly t?: number; readonly z?: number },
      ) =>
        (await reader.outlines(bounds, { maxPixels: 100, plane: at })).map(
          (outline) => outline.label,
        )

      // 4 image planes over the labels' 2: each label plane covers two.
      const deeper = stretched(4)
      expect(await labelsAt(deeper, { t: 1, z: 1 })).toEqual([11])
      expect(await labelsAt(deeper, { t: 1, z: 2 })).toEqual([12])
      expect(await labelsAt(deeper, { t: 1, z: 3 })).toEqual([12])
      expect(deeper.planeNotice({ t: 1, z: 3 })).toBeUndefined()
      // Time points still match by index.
      expect(deeper.planeNotice({ t: 5, z: 3 })).toBe(
        'The labels have 3 time points; later ones show the last.',
      )
      // One image plane reads the labels' middle one.
      expect(await labelsAt(stretched(1), { t: 0, z: 0 })).toEqual([2])
      // As many image planes as label planes match by index.
      expect(await labelsAt(stretched(2), { t: 0, z: 1 })).toEqual([2])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps each plane its own traces and rings', async () => {
    try {
      const reader = await openReader()
      const ringAt = async (t: number) =>
        (await reader.outlines(bounds, { maxPixels: 100, plane: { t, z: 0 } }))[0]?.ring

      const first = await ringAt(0)
      const second = await ringAt(1)

      expect(second).not.toBe(first)
      expect(await ringAt(0)).toBe(first)
      expect(await ringAt(1)).toBe(second)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads a chunk that holds several planes once for all of them', async () => {
    const zarray = {
      zarr_format: 2,
      shape: [4, 2, 4],
      chunks: [4, 2, 4],
      dtype: '<i4',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    }
    const files = new Map<string, Uint8Array>([
      ['/mask/.zarray', json(zarray)],
      ['/mask/0/0/0', new Uint8Array(new Int32Array(32).fill(1).buffer)],
    ])
    const get = vi.fn((key: string) => Promise.resolve(files.get(key)))
    const array = await zarr.open.v2(zarr.root({ get }).resolve('/mask'), {
      kind: 'array',
    })
    const traceLabels = vi.fn(async () =>
      traceLabelEdges(new Int32Array(8).fill(1), 4, 2, 0, 0, 4),
    )
    const tracer = createWorkerLabelTracer({ traceLabels } as unknown as ZarrDecodePool)
    const level: SpatialDataLabelLevel = {
      array,
      width: 4,
      height: 2,
      chunkWidth: 4,
      chunkHeight: 2,
      xAxis: 2,
      yAxis: 1,
      tAxis: 0,
      scaleX: 1,
      scaleY: 1,
    }
    const request = (t: number) => ({
      level,
      col: 0,
      row: 0,
      x0: 0,
      y0: 0,
      width: 4,
      height: 2,
      coords: [0, 0, 0],
      fixedAxes: [{ axis: 0, index: t }],
    })

    await tracer(request(0))
    await tracer(request(3))

    expect(get.mock.calls.filter(([key]) => key === '/mask/0/0/0')).toHaveLength(1)
    expect(traceLabels).toHaveBeenCalledTimes(2)
    expect(
      (traceLabels.mock.calls[1] as unknown as [{ window: { fixedAxes: unknown } }])[0]
        .window.fixedAxes,
    ).toEqual([{ axis: 0, index: 3 }])
  })

  it('traces on the main thread, without the pool, once its workers have failed', async () => {
    const zarray = {
      zarr_format: 2,
      shape: [2, 4],
      chunks: [2, 4],
      dtype: '<i4',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    }
    const files = new Map<string, Uint8Array>([
      ['/mask/.zarray', json(zarray)],
      ['/mask/0/0', new Uint8Array(Int32Array.from([1, 1, 0, 0, 1, 1, 0, 2]).buffer)],
    ])
    const get = vi.fn((key: string) => Promise.resolve(files.get(key)))
    const array = await zarr.open.v2(zarr.root({ get }).resolve('/mask'), {
      kind: 'array',
    })
    const traceLabels = vi.fn()
    const tracer = createWorkerLabelTracer({
      failed: true,
      traceLabels,
    } as unknown as ZarrDecodePool)
    const request = {
      level: {
        array,
        width: 4,
        height: 2,
        chunkWidth: 4,
        chunkHeight: 2,
        xAxis: 1,
        yAxis: 0,
        scaleX: 1,
        scaleY: 1,
      },
      col: 0,
      row: 0,
      x0: 0,
      y0: 0,
      width: 4,
      height: 2,
      coords: [0, 0],
      fixedAxes: [],
    }

    const trace = await tracer(request)

    expect(traceLabels).not.toHaveBeenCalled()
    expect(get.mock.calls.filter(([key]) => key === '/mask/0/0')).toHaveLength(1)
    expect(trace).toEqual(await traceLabelChunkOnMainThread(request))
    expect(Array.from(trace.labels)).toEqual([1, 2])
  })

  it('reads 2D labels the same at every plane', async () => {
    const tracer = vi.fn<SpatialDataLabelTracer>(async (request) =>
      traceLabelEdges(
        CHUNKS[request.coords[1] ?? 0] ?? new Int32Array(0),
        request.width,
        request.height,
        request.x0,
        request.y0,
        request.level.width,
      ),
    )
    const reader = new SpatialDataLabelsReader(
      [
        {
          array: { shape: [2, 12], chunks: [2, 6] } as unknown as zarr.Array<
            zarr.DataType,
            zarr.Readable
          >,
          width: 12,
          height: 2,
          chunkWidth: 6,
          chunkHeight: 2,
          xAxis: 1,
          yAxis: 0,
          scaleX: 1,
          scaleY: 1,
        },
      ],
      { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
      { tracer },
    )
    const view = { minX: 0, maxX: 5, minY: 0, maxY: 2 }

    expect(reader.followsPlanes).toBe(false)
    await reader.outlines(view, { maxPixels: 100, plane: { t: 0 } })
    await reader.outlines(view, { maxPixels: 100, plane: { t: 3, z: 2 } })
    expect(tracer).toHaveBeenCalledTimes(1)
  })
})

describe('label ids for a raster', () => {
  const twoChunkLevel = (): SpatialDataLabelLevel => ({
    array: { shape: [2, 12], chunks: [2, 6] } as unknown as zarr.Array<
      zarr.DataType,
      zarr.Readable
    >,
    width: 12,
    height: 2,
    chunkWidth: 6,
    chunkHeight: 2,
    xAxis: 1,
    yAxis: 0,
    scaleX: 1,
    scaleY: 1,
  })
  const readChunk = (request: { readonly coords: readonly number[] }) =>
    packLabelIds(CHUNKS[request.coords[1] ?? 0] ?? new Int32Array(0), 6, 2)

  it('reads a chunk once and keeps it for every later colouring', async () => {
    const idReader = vi.fn<SpatialDataLabelIdReader>(async (request) =>
      readChunk(request),
    )
    const reader = new SpatialDataLabelsReader(
      [twoChunkLevel()],
      { a: 2, b: 0, c: 0, d: 0, e: 2, f: 0 },
      { tracer: vi.fn(), idReader },
    )

    const second = await reader.ids(0, 1, 0)
    const again = await reader.ids(0, 1, 0)

    expect(again).toBe(second)
    expect(idReader).toHaveBeenCalledTimes(1)
    expect(second).toMatchObject({ level: 0, col: 1, row: 0, x0: 6, y0: 0 })
    expect(Array.from(second.labels)).toEqual([3, 4])
    expect(labelIdAt(second, 0, 1)).toBe(3)
    expect(labelIdAt(second, 4, 0)).toBe(4)
    expect(labelIdAt(second, 2, 0)).toBe(0)
  })

  it('cuts edge chunks to the level and finds the chunks over a view', async () => {
    const reader = new SpatialDataLabelsReader(
      [{ ...twoChunkLevel(), width: 10 }],
      { a: 2, b: 0, c: 0, d: 0, e: 2, f: 0 },
      { tracer: vi.fn(), idReader: vi.fn() },
    )

    expect(reader.chunkWindow(0, 1, 0)).toEqual({ x0: 6, y0: 0, width: 4, height: 2 })
    // Target x 13-17 covers level pixels 6.5-8.5, the second chunk only.
    expect(reader.chunksForBounds(0, { minX: 13, maxX: 17, minY: 0, maxY: 4 })).toEqual([
      { col: 1, row: 0 },
    ])
  })

  it('evicts the chunks used least once past its byte limit', async () => {
    const idReader = vi.fn<SpatialDataLabelIdReader>(async (request) =>
      readChunk(request),
    )
    const reader = new SpatialDataLabelsReader(
      [twoChunkLevel()],
      { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
      // One chunk is 12 pixels of two bytes, and its labels.
      { tracer: vi.fn(), idReader, maxIdCacheBytes: 40 },
    )

    await reader.ids(0, 0, 0)
    await reader.ids(0, 1, 0)
    await reader.ids(0, 0, 0)

    expect(idReader).toHaveBeenCalledTimes(3)
  })

  it('reads a read again when the caller whose signal it ran under cancelled it', async () => {
    const pending: (() => void)[] = []
    const idReader = vi.fn<SpatialDataLabelIdReader>(
      (request) =>
        new Promise((resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
          pending.push(() => {
            resolve(readChunk(request))
          })
        }),
    )
    const reader = new SpatialDataLabelsReader(
      [twoChunkLevel()],
      { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
      { tracer: vi.fn(), idReader },
    )
    const earlier = new AbortController()
    const first = reader.ids(0, 0, 0, { signal: earlier.signal })
    const second = reader.ids(0, 0, 0, { signal: new AbortController().signal })

    earlier.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(idReader).toHaveBeenCalledTimes(2))
    pending.at(-1)?.()

    expect(Array.from((await second).labels)).toEqual([1, 2])
  })

  it("reads the image's plane, and keeps each plane's chunk", async () => {
    const zarray = {
      zarr_format: 2,
      shape: [3, 2, 4],
      chunks: [2, 2, 4],
      dtype: '<i4',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    }
    // Time points 0 to 2 hold label 5, 6 and 7 on their left 2 x 2 pixels.
    const plane = (label: number) => [label, label, 0, 0, label, label, 0, 0]
    const files = new Map<string, Uint8Array>([
      ['/mask/.zarray', json(zarray)],
      ['/mask/.zattrs', json({})],
      ['/mask/0/0/0', new Uint8Array(Int32Array.from([...plane(5), ...plane(6)]).buffer)],
      ['/mask/1/0/0', new Uint8Array(Int32Array.from([...plane(7), ...plane(0)]).buffer)],
    ])
    const get = vi.fn((key: string) => Promise.resolve(files.get(key)))
    const array = await zarr.open.v2(zarr.root({ get }).resolve('/mask'), {
      kind: 'array',
    })
    const reader = new SpatialDataLabelsReader(
      [
        {
          array,
          width: 4,
          height: 2,
          chunkWidth: 4,
          chunkHeight: 2,
          xAxis: 2,
          yAxis: 1,
          tAxis: 0,
          scaleX: 1,
          scaleY: 1,
        },
      ],
      { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 },
      { tracer: vi.fn(), idReader: readLabelIdsOnMainThread },
    )

    const at = async (t: number) =>
      Array.from((await reader.ids(0, 0, 0, { plane: { t } })).labels)

    expect(await at(0)).toEqual([5])
    expect(await at(1)).toEqual([6])
    // The second chunk along t, and a time point past the labels' own.
    expect(await at(2)).toEqual([7])
    expect(await at(9)).toEqual([7])
    expect(await at(1)).toEqual([6])
    expect(get.mock.calls.filter(([key]) => key === '/mask/0/0/0')).toHaveLength(2)
  })

  it('has a worker decode the chunk, falling back to the main thread when its pool failed', async () => {
    const zarray = {
      zarr_format: 2,
      shape: [2, 4],
      chunks: [2, 4],
      dtype: '<i4',
      compressor: null,
      fill_value: 0,
      order: 'C',
      filters: null,
      dimension_separator: '/',
    }
    const files = new Map<string, Uint8Array>([
      ['/mask/.zarray', json(zarray)],
      ['/mask/0/0', new Uint8Array(Int32Array.from([1, 1, 0, 0, 1, 1, 0, 2]).buffer)],
    ])
    const get = vi.fn((key: string) => Promise.resolve(files.get(key)))
    const array = await zarr.open.v2(zarr.root({ get }).resolve('/mask'), {
      kind: 'array',
    })
    const request = {
      level: {
        array,
        width: 4,
        height: 2,
        chunkWidth: 4,
        chunkHeight: 2,
        xAxis: 1,
        yAxis: 0,
        scaleX: 1,
        scaleY: 1,
      },
      col: 0,
      row: 0,
      x0: 0,
      y0: 0,
      width: 4,
      height: 2,
      coords: [0, 0],
      fixedAxes: [],
    }
    const packed = packLabelIds([1, 1, 0, 0, 1, 1, 0, 2], 4, 2)
    const labelIds = vi.fn(async () => packed)

    await expect(
      createWorkerLabelIdReader({ labelIds } as unknown as ZarrDecodePool)(request),
    ).resolves.toBe(packed)
    expect(labelIds).toHaveBeenCalledTimes(1)

    const failed = vi.fn()
    const onMainThread = await createWorkerLabelIdReader({
      failed: true,
      labelIds: failed,
    } as unknown as ZarrDecodePool)(request)

    expect(failed).not.toHaveBeenCalled()
    expect(onMainThread).toEqual(packed)
  })
})

function json(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}
