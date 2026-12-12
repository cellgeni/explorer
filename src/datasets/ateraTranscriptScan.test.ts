import { describe, expect, it } from 'vitest'
import { intToCellId } from '../data/cellid'
import { micrometers } from '../data/coords'
import type { RoiSelection } from '../data/roiSelection'
import type { ZipEntryPlace } from '../zarr/cachedZipStore'
import { scanPositions, scanValues } from '../workers/ateraScanCore'
import type { AteraScanArray } from '../workers/ateraScanMessages'
import {
  AteraTranscriptScan,
  planAteraScanRuns,
  type AteraScanPoolLike,
  type AteraScanTileInput,
} from './ateraTranscriptScan'

const GENES = ['EPCAM', 'KRT19', 'NegControlProbe_1']
const UNASSIGNED = 0xffff_ffff

// Six rows: EPCAM 0–2, KRT19 3–4, the control probe 5; x = row * 10.
function arrays(): Record<string, { array: AteraScanArray; chunks: Uint8Array[] }> {
  const location = new Float32Array(24).fill(Number.NaN)
  for (let row = 0; row < 6; row += 1) {
    const chunk = Math.floor(row / 4)
    const at = chunk * 12 + (row % 4)
    location[at] = row * 10
    location[at + 4] = 5
    location[at + 8] = row + 0.5
  }
  // float16 QV 20, 40, 10, 30, 40, 40.
  const qv = Uint16Array.of(0x4d00, 0x5100, 0x4900, 0x4f80, 0x5100, 0x5100, 0, 0)
  const cells = new Uint32Array(16)
  for (let row = 0; row < 6; row += 1) {
    const chunk = Math.floor(row / 4)
    cells[chunk * 8 + (row % 4)] = row === 1 ? UNASSIGNED : row + 100
    cells[chunk * 8 + 4 + (row % 4)] = row === 1 ? UNASSIGNED : 1
  }
  const nucleus = Uint8Array.of(1, 0, 1, 0, 1, 0, 0, 0)
  const base = { rowCount: 6, compressor: null } as const

  return {
    location: {
      array: {
        ...base,
        name: 'location',
        columns: 3,
        chunkRows: 4,
        dtype: '<f4',
        order: 'F',
      },
      chunks: [bytes(location.slice(0, 12)), bytes(location.slice(12))],
    },
    quality_score: {
      array: {
        ...base,
        name: 'quality_score',
        columns: 1,
        chunkRows: 4,
        dtype: '<f2',
        order: 'C',
      },
      chunks: [bytes(qv.slice(0, 4)), bytes(qv.slice(4))],
    },
    cell_id: {
      array: {
        ...base,
        name: 'cell_id',
        columns: 2,
        chunkRows: 4,
        dtype: '<u4',
        order: 'F',
      },
      chunks: [bytes(cells.slice(0, 8)), bytes(cells.slice(8))],
    },
    overlaps_nucleus: {
      array: {
        ...base,
        name: 'overlaps_nucleus',
        columns: 1,
        chunkRows: 8,
        dtype: '|u1',
        order: 'C',
      },
      chunks: [nucleus],
    },
  }
}

function bytes(values: Float32Array | Uint16Array | Uint32Array): Uint8Array {
  return new Uint8Array(
    values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength),
  )
}

// The tile's chunk files as stored entries of one zip, array after array.
function tileZip(): {
  readonly zip: Uint8Array
  readonly places: Map<string, ZipEntryPlace>
  readonly tile: AteraScanTileInput
} {
  const parts: Uint8Array[] = [new Uint8Array(64)]
  const places = new Map<string, ZipEntryPlace>()
  let offset = 64
  const tileArrays = arrays()

  for (const [name, { chunks }] of Object.entries(tileArrays)) {
    chunks.forEach((data, chunk) => {
      const entryName = `grid/0,0/${name}/${chunk.toString()}.0`
      const nameBytes = new TextEncoder().encode(entryName)
      const header = new Uint8Array(30)
      const view = new DataView(header.buffer)
      view.setUint32(0, 0x04034b50, true)
      view.setUint16(26, nameBytes.byteLength, true)
      view.setUint16(28, 8, true)
      places.set(entryName, {
        offset,
        nameLength: nameBytes.byteLength,
        compressedSize: data.byteLength,
        stored: true,
      })
      parts.push(header, nameBytes, new Uint8Array(8), data)
      offset += 30 + nameBytes.byteLength + 8 + data.byteLength
    })
  }
  parts.push(new Uint8Array(2048))

  const zip = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let at = 0
  for (const part of parts) {
    zip.set(part, at)
    at += part.byteLength
  }

  return {
    zip,
    places,
    tile: {
      key: '0,0',
      rowCount: 6,
      geneOffsets: Uint32Array.of(0, 3, 3, 5, 5, 6),
      arrays: Object.fromEntries(
        Object.entries(tileArrays).map(([name, { array }]) => [name, array]),
      ),
      dimensionSeparators: {},
    },
  }
}

function rangeFetcher(zip: Uint8Array, requests: string[] = []): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('Range') ?? ''
    requests.push(range)
    const [, start = '0', end = '0'] = /bytes=(\d+)-(\d+)/.exec(range) ?? []
    const last = Math.min(Number(end), zip.byteLength - 1)
    const body = zip.slice(Number(start), last + 1)

    return new Response(body, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${last.toString()}/${zip.byteLength.toString()}`,
        'Content-Length': String(body.byteLength),
      },
    })
  }) as typeof fetch
}

const directPool = (): AteraScanPoolLike => ({
  positions: (request) =>
    scanPositions(
      new Uint8Array(request.bytes),
      request.entries,
      request.array,
      request.selection,
      null,
    ),
  values: (request) =>
    scanValues(
      new Uint8Array(request.bytes),
      request.entries,
      request.array,
      request.rows,
      null,
    ),
  terminate: () => undefined,
})

// x 0 to 45: rows 0–4.
const SELECTION: RoiSelection = {
  kind: 'box',
  bbox: {
    minX: micrometers(0),
    maxX: micrometers(45),
    minY: micrometers(0),
    maxY: micrometers(10),
  },
}

function scan(overrides: { rowLimit?: number; requests?: string[] } = {}) {
  const { zip, places, tile } = tileZip()

  return new AteraTranscriptScan({
    url: 'https://example.org/transcripts.zarr.zip',
    label: 'transcripts.zarr.zip',
    selection: SELECTION,
    tiles: [tile],
    entryPlace: (name) => places.get(name),
    geneNames: GENES,
    isGene: (name) => !name.startsWith('NegControl'),
    fetcher: rangeFetcher(zip, overrides.requests),
    createPool: directPool,
    ...(overrides.rowLimit === undefined ? {} : { rowLimit: overrides.rowLimit }),
  })
}

describe('planAteraScanRuns', () => {
  const array: AteraScanArray = {
    name: 'location',
    rowCount: 12,
    columns: 3,
    chunkRows: 4,
    dtype: '<f4',
    order: 'F',
    compressor: null,
  }
  const tile: AteraScanTileInput = {
    key: '1,2',
    rowCount: 12,
    geneOffsets: [],
    arrays: { location: array },
    dimensionSeparators: {},
  }
  const place = (offset: number): ZipEntryPlace => ({
    offset,
    nameLength: 20,
    compressedSize: 1000,
    stored: true,
  })

  it('reads chunk files lying together in one range, and starts another after a gap', () => {
    const offsets = new Map([
      ['grid/1,2/location/0.0', place(0)],
      ['grid/1,2/location/1.0', place(1060)],
      ['grid/1,2/location/2.0', place(500_000)],
    ])
    const runs = planAteraScanRuns([tile], (name) => offsets.get(name), 'zip')

    expect(
      runs.map((run) => [run.start, run.firstRow, run.endRow, run.entries.length]),
    ).toEqual([
      [0, 0, 8, 2],
      [500_000, 8, 12, 1],
    ])
    expect(runs[0]?.entries[1]?.offset).toBe(1060)
    // Room past the last name for its extra field.
    expect(runs[0]?.end).toBe(1060 + 30 + 20 + 1024 + 1000)
  })

  it('refuses a chunk the zip does not list or compresses', () => {
    expect(() => planAteraScanRuns([tile], () => undefined, 'zip')).toThrow(
      'zip does not list grid/1,2/location/0.0',
    )
    expect(() =>
      planAteraScanRuns([tile], () => ({ ...place(0), stored: false }), 'zip'),
    ).toThrow('compresses grid/1,2/location/0.0')
  })
})

describe('AteraTranscriptScan', () => {
  it('keeps every gene in the selection with its QV, cell and nucleus', async () => {
    const requests: string[] = []
    const read = scan({ requests })
    expect(read.state()).toMatchObject({
      complete: false,
      phase: 'positions',
      tileCount: 1,
    })

    await read.run(new AbortController().signal, () => undefined)

    const state = read.state()
    expect(state).toMatchObject({
      complete: true,
      phase: null,
      keptCount: 5,
      error: null,
    })
    expect(state.bytesDone).toBe(state.bytesTotal)
    // One range per array: its chunk files lie together.
    expect(requests).toHaveLength(4)

    const points = read.points({ minQv: 20, geneOnly: true })
    // Row 2 is QV 10, row 5 outside the box.
    expect(points.map((point) => [point.id, point.featureName, point.qv])).toEqual([
      ['0,0:0', 'EPCAM', 20],
      ['0,0:1', 'EPCAM', 40],
      ['0,0:3', 'KRT19', 30],
      ['0,0:4', 'KRT19', 40],
    ])
    expect(
      points.map((point) => [point.cellId, point.cellAssignment, point.overlapsNucleus]),
    ).toEqual([
      [intToCellId(100, 1), 'known', true],
      [null, 'unassigned', false],
      [intToCellId(103, 1), 'known', false],
      [intToCellId(104, 1), 'known', true],
    ])
    expect(points[0]?.zLocation).toBe(0.5)
    expect(
      read.points({ minQv: 0, geneOnly: true, includeGenes: new Set(['KRT19']) }),
    ).toHaveLength(2)
    expect(
      read.points({ minQv: 0, geneOnly: true, excludeGenes: new Set(['KRT19']) }),
    ).toHaveLength(3)
  })

  it('counts control probes as genes only when Gene-only calls is off', async () => {
    const read = new AteraTranscriptScan({
      ...scanOptions(),
      selection: { ...SELECTION, bbox: { ...SELECTION.bbox, maxX: micrometers(60) } },
    })
    await read.run(new AbortController().signal, () => undefined)

    expect(
      read.points({ minQv: 0, geneOnly: true }).map((point) => point.featureName),
    ).not.toContain('NegControlProbe_1')
    expect(
      read
        .points({ minQv: 0, geneOnly: false })
        .find((point) => point.featureName === 'NegControlProbe_1'),
    ).toMatchObject({ isGene: false })
  })

  it('keeps what it read when cancelled, and goes on from there', async () => {
    const read = scan()
    const controller = new AbortController()

    await read.run(controller.signal, () => {
      if (read.state().phase === 'quality') controller.abort()
    })

    expect(read.state()).toMatchObject({
      complete: false,
      running: false,
      phase: 'quality',
      error: null,
    })
    // Positions only: every QV, no cells yet.
    const placed = read.points({ minQv: 20, geneOnly: true })
    expect(placed).toHaveLength(5)
    expect(placed[0]).toMatchObject({ cellId: null, cellAssignment: 'unavailable' })
    expect(Number.isNaN(placed[0]?.qv)).toBe(true)

    await read.run(new AbortController().signal, () => undefined)
    expect(read.state().complete).toBe(true)
    expect(read.points({ minQv: 20, geneOnly: true })).toHaveLength(4)
  })

  it('takes up a snapshot of what it read, done or stopped part-way', async () => {
    const stopped: AteraTranscriptScan[] = []
    const first = new AteraTranscriptScan({
      ...scanOptions(),
      onStopped: (stoppedScan) => stopped.push(stoppedScan),
    })
    const controller = new AbortController()
    expect(first.snapshot()).toBeNull()

    await first.run(controller.signal, () => {
      if (first.state().phase === 'quality') controller.abort()
    })
    expect(stopped).toEqual([first])

    // Stopped after the positions: the next visit goes on from there.
    const requests: string[] = []
    const again = scan({ requests })
    expect(again.restore(first.snapshot()!.slice().buffer)).toBe(true)
    expect(again.state()).toMatchObject({ phase: 'quality', keptCount: 5 })
    expect(again.state().bytesDone).toBe(first.state().bytesDone)
    expect(again.points({ minQv: 0, geneOnly: false })).toHaveLength(5)

    await again.run(new AbortController().signal, () => undefined)
    // QV, cells and nucleus overlap, not the positions again.
    expect(requests).toHaveLength(3)
    expect(again.state().complete).toBe(true)

    // Done: shown at once, with nothing to read.
    const done = scan({ requests })
    expect(done.restore(again.snapshot()!.slice().buffer)).toBe(true)
    expect(done.state()).toMatchObject({ complete: true, keptCount: 5, phase: null })
    expect(
      done.points({ minQv: 20, geneOnly: true }).map((point) => [point.id, point.cellId]),
    ).toEqual(
      again
        .points({ minQv: 20, geneOnly: true })
        .map((point) => [point.id, point.cellId]),
    )
    await done.run(new AbortController().signal, () => undefined)
    expect(requests).toHaveLength(3)
  })

  it('refuses a snapshot of a scan planned otherwise, or not a snapshot', async () => {
    const read = scan()
    await read.run(new AbortController().signal, () => undefined)
    const snapshot = read.snapshot()!.slice().buffer

    expect(scan({ rowLimit: 3 }).restore(snapshot)).toBe(false)
    expect(scan().restore(new Uint8Array([1, 2, 3, 4, 5]).buffer)).toBe(false)
    // Not over what a scan has read itself.
    expect(read.restore(snapshot)).toBe(false)

    const fresh = scan()
    expect(fresh.restore(snapshot.slice(0, snapshot.byteLength - 16))).toBe(false)
    expect(fresh.state()).toMatchObject({ keptCount: 0, phase: 'positions' })
  })

  it('stops over its row limit and cannot go on', async () => {
    const read = scan({ rowLimit: 2 })
    await read.run(new AbortController().signal, () => undefined)

    expect(read.state()).toMatchObject({ overLimit: true, complete: false, error: null })
    await read.run(new AbortController().signal, () => undefined)
    expect(read.state().overLimit).toBe(true)
  })

  it('says why a range failed, and can try again', async () => {
    let fail = true
    const { zip, places, tile } = tileZip()
    const working = rangeFetcher(zip)
    const read = new AteraTranscriptScan({
      ...scanOptions(),
      tiles: [tile],
      entryPlace: (name) => places.get(name),
      fetcher: ((input: RequestInfo | URL, init?: RequestInit) =>
        fail
          ? Promise.resolve(new Response('nope', { status: 403 }))
          : working(input, init)) as typeof fetch,
    })

    await read.run(new AbortController().signal, () => undefined)
    expect(read.state().error).toMatch(/403/)

    fail = false
    await read.run(new AbortController().signal, () => undefined)
    expect(read.state()).toMatchObject({ complete: true, error: null })
  })
})

function scanOptions() {
  const { zip, places, tile } = tileZip()

  return {
    url: 'https://example.org/transcripts.zarr.zip',
    label: 'transcripts.zarr.zip',
    selection: SELECTION,
    tiles: [tile],
    entryPlace: (name: string) => places.get(name),
    geneNames: GENES,
    isGene: (name: string) => !name.startsWith('NegControl'),
    fetcher: rangeFetcher(zip),
    createPool: directPool,
  }
}
