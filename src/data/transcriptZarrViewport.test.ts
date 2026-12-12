import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  group,
  json,
  matrixArray,
  storedZip,
  type ZarrEntries,
} from '../test/ateraFixtures'
import { micrometers } from './coords'
import {
  loadTranscriptZarrGenePanel,
  loadTranscriptZarrGridCounts,
  loadTranscriptZarrViewport,
  transcriptZarrPassShare,
} from './transcriptZarr'

// Exact points from level-0 tiles of an in-memory transcripts.zarr.zip,
// served with HTTP ranges.

const GRID_SIZE = 250

// One transcript of GENEA in each tile, 10 µm into it.
function transcriptZarr(tileKeys: readonly string[]): Uint8Array {
  const entries: ZarrEntries = new Map()
  group(entries, '', { gene_names: ['GENEA'], codeword_gene_names: [], fov_names: [] })
  group(entries, 'grids', {
    grid_keys: [tileKeys],
    grid_number_objects: [tileKeys.map(() => 1)],
    grid_size: [GRID_SIZE],
  })
  group(entries, 'grids/0', {})

  for (const [index, key] of tileKeys.entries()) {
    const [tileX = 0, tileY = 0] = key.split(',').map(Number)
    const path = `grids/0/${key}`
    group(entries, path, {})
    matrixArray(
      entries,
      `${path}/location`,
      '<f4',
      [[tileX * GRID_SIZE + 10, tileY * GRID_SIZE + 10, 1]],
      { chunkRows: 1 },
    )
    matrixArray(entries, `${path}/gene_identity`, '<u2', [[0]], { chunkRows: 1 })
    matrixArray(entries, `${path}/id`, '<u4', [[index + 1, 0]], { chunkRows: 1 })
    matrixArray(entries, `${path}/quality_score`, '<f4', [[40]], { chunkRows: 1 })
  }

  return storedZip(entries)
}

// Two transcripts in tile 0,0; the file marks the second invalid.
function transcriptZarrWithValid(): Uint8Array {
  const entries: ZarrEntries = new Map()
  group(entries, '', { gene_names: ['GENEA'], codeword_gene_names: [], fov_names: [] })
  group(entries, 'grids', {
    grid_keys: [['0,0']],
    grid_number_objects: [[2]],
    grid_size: [GRID_SIZE],
  })
  group(entries, 'grids/0', {})
  group(entries, 'grids/0/0,0', {})
  const tile = (name: string, dtype: '<f4' | '<u2' | '<u4' | '|u1', rows: number[][]) =>
    matrixArray(entries, `grids/0/0,0/${name}`, dtype, rows, { chunkRows: 2 })
  tile('location', '<f4', [
    [10, 10, 1],
    [20, 20, 1],
  ])
  tile('gene_identity', '<u2', [[0], [0]])
  tile('id', '<u4', [
    [1, 0],
    [2, 0],
  ])
  tile('quality_score', '<f4', [[40], [40]])
  tile('valid', '|u1', [[1], [0]])

  return storedZip(entries)
}

// 12,000 transcripts in tile 0,0 whose QVs run 10, 20, 30, 40 and whose
// every third row calls no gene (the unknown gene index), so at Min QV 20
// gene-only calls keep half of them.
function transcriptZarrWithQvs(): Uint8Array {
  const rows = 12_000
  const entries: ZarrEntries = new Map()
  group(entries, '', { gene_names: ['GENEA'], codeword_gene_names: [], fov_names: [] })
  group(entries, 'grids', {
    grid_keys: [['0,0']],
    grid_number_objects: [[rows]],
    grid_size: [GRID_SIZE],
  })
  group(entries, 'grids/0', {})
  group(entries, 'grids/0/0,0', {})
  const index = Array.from({ length: rows }, (_unused, row) => row)
  const tile = (name: string, dtype: '<f4' | '<u2' | '<u4', values: number[][]) =>
    matrixArray(entries, `grids/0/0,0/${name}`, dtype, values, { chunkRows: rows })
  tile(
    'location',
    '<f4',
    index.map((row) => [10 + (row % 200), 10 + Math.floor(row / 200), 1]),
  )
  tile(
    'gene_identity',
    '<u2',
    index.map((row) => [row % 3 === 0 ? 65_535 : 0]),
  )
  tile(
    'id',
    '<u4',
    index.map((row) => [row + 1, 0]),
  )
  tile(
    'quality_score',
    '<f4',
    index.map((row) => [10 * ((row % 4) + 1)]),
  )

  return storedZip(entries)
}

// A gene, a genomic control probe and a deprecated codeword, all named in
// gene_names as XOA names them, one transcript each in tile 0,0; gene_category
// marks only the first `is_gene`, in the column its column_names give.
function transcriptZarrWithCategories(): Uint8Array {
  const entries: ZarrEntries = new Map()
  group(entries, '', {
    gene_names: ['GENEA', 'Intergenic_Region_1', 'DeprecatedCodeword_7'],
    codeword_gene_names: [],
    fov_names: [],
  })
  matrixArray(
    entries,
    'gene_category',
    '|b1',
    [
      [0, 1],
      [1, 0],
      [0, 0],
    ],
    { chunkRows: 3 },
  )
  entries.set(
    'gene_category/.zattrs',
    json({ column_names: ['is_genomic_control', 'is_gene'] }),
  )
  group(entries, 'grids', {
    grid_keys: [['0,0']],
    grid_number_objects: [[3]],
    grid_size: [GRID_SIZE],
  })
  group(entries, 'grids/0', {})
  group(entries, 'grids/0/0,0', {})
  const tile = (name: string, dtype: '<f4' | '<u2' | '<u4', rows: number[][]) =>
    matrixArray(entries, `grids/0/0,0/${name}`, dtype, rows, { chunkRows: 3 })
  tile('location', '<f4', [
    [10, 10, 1],
    [20, 20, 1],
    [30, 30, 1],
  ])
  tile('gene_identity', '<u2', [[0], [1], [2]])
  tile('id', '<u4', [
    [1, 0],
    [2, 0],
    [3, 0],
  ])
  tile('quality_score', '<f4', [[40], [40], [40]])

  return storedZip(entries)
}

let urlCount = 0
// Zip entries whose reads fail, as on a dropped connection.
const failingEntries: string[] = []

// Whether a range reads an entry: its local header (30 bytes, then the name)
// or the data that starts after the name. Reads that reach the end of the
// file look for the central directory, and always work.
function coversEntry(zip: Uint8Array, start: number, end: number, name: string): boolean {
  const nameOffset = Buffer.from(zip.buffer, zip.byteOffset, zip.length).indexOf(name)
  const dataOffset = nameOffset + name.length
  return (
    nameOffset >= 0 && end < zip.length && start <= dataOffset && nameOffset - 30 < end
  )
}

// Serves the zip at a new URL, so the metadata cache starts empty.
function serve(zip: Uint8Array): string {
  urlCount += 1
  const url = `https://example.test/viewport-${urlCount}/transcripts.zarr.zip`
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== url) return new Response(null, { status: 404 })
      if (init?.method === 'HEAD') {
        return new Response(null, {
          headers: { 'content-length': String(zip.length) },
        })
      }
      const range = /bytes=(\d+)-(\d+)/.exec(
        new Headers(init?.headers).get('Range') ?? '',
      )
      if (range === null) return new Response(zip.slice())
      const start = Number(range[1])
      const end = Number(range[2]) + 1
      if (failingEntries.some((name) => coversEntry(zip, start, end, name))) {
        throw new TypeError('Failed to fetch')
      }
      return new Response(zip.slice(start, end), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end - 1}/${zip.length}` },
      })
    }),
  )
  return url
}

afterEach(() => {
  vi.unstubAllGlobals()
  failingEntries.length = 0
})

describe('exact transcripts from transcripts.zarr.zip', () => {
  it('reports the share of tiles read after each tile (15.3-D)', async () => {
    const url = serve(transcriptZarr(['0,0', '1,0', '2,0', '3,0']))
    const onProgress = vi.fn<(fraction: number) => void>()

    const result = await loadTranscriptZarrViewport(
      url,
      {
        minX: micrometers(0),
        minY: micrometers(0),
        maxX: micrometers(GRID_SIZE * 4 - 1),
        maxY: micrometers(GRID_SIZE - 1),
      },
      { minQv: 20, onProgress },
    )

    expect(result.points.map((point) => point.featureName)).toEqual([
      'GENEA',
      'GENEA',
      'GENEA',
      'GENEA',
    ])
    expect(onProgress.mock.calls.map(([fraction]) => fraction)).toEqual([
      0.25, 0.5, 0.75, 1,
    ])
  })

  // The estimate scales the tile counts by the share the filters keep, from
  // the tiles exact reads have scanned whole.
  it('learns the share of transcripts the filters keep from the tiles it reads', async () => {
    const view = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(GRID_SIZE - 1),
      maxY: micrometers(GRID_SIZE - 1),
    }
    const url = serve(transcriptZarrWithQvs())
    const level = await loadTranscriptZarrGridCounts(url)
    if (level === null) throw new Error('No level-0 counts')

    expect(transcriptZarrPassShare(level, { minQv: 20, geneOnly: true })).toBeNull()

    // A tile cut short by the point limit is not tallied.
    await loadTranscriptZarrViewport(url, view, { minQv: 20, pointLimit: 10 })
    expect(transcriptZarrPassShare(level, { minQv: 20, geneOnly: true })).toBeNull()

    const result = await loadTranscriptZarrViewport(url, view, { minQv: 20 })

    expect(result.points).toHaveLength(6_000)
    expect(transcriptZarrPassShare(level, { minQv: 20, geneOnly: true })).toBe(0.5)
    expect(transcriptZarrPassShare(level, { minQv: 30, geneOnly: false })).toBe(0.5)
    expect(transcriptZarrPassShare(level, { minQv: 0, geneOnly: false })).toBe(1)
  })

  it('keeps only the points in a shape within the box, before the point limit', async () => {
    const view = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(GRID_SIZE * 4 - 1),
      maxY: micrometers(GRID_SIZE - 1),
    }
    const url = serve(transcriptZarr(['0,0', '1,0', '2,0', '3,0']))
    const all = await loadTranscriptZarrViewport(url, view, { minQv: 20 })
    const firstTile = all.points[0]?.position.x ?? 0

    const result = await loadTranscriptZarrViewport(url, view, {
      minQv: 20,
      pointLimit: 1,
      contains: (point) => point.x > firstTile,
    })

    expect(result.points).toHaveLength(1)
    expect(result.points[0]?.position.x).toBeGreaterThan(firstTile)
    expect(result.hitPointLimit).toBe(true)
  })

  it('fails, rather than show invalid transcripts, when valid cannot be read', async () => {
    const url = serve(transcriptZarrWithValid())
    const view = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(GRID_SIZE - 1),
      maxY: micrometers(GRID_SIZE - 1),
    }
    const ids = async () =>
      (await loadTranscriptZarrViewport(url, view, { minQv: 20 })).points.map(
        (point) => point.transcriptId,
      )

    await expect(ids()).resolves.toEqual(['1'])
    failingEntries.push('grids/0/0,0/valid/.zarray')
    await expect(ids()).rejects.toThrow()
    failingEntries.length = 0
    await expect(ids()).resolves.toEqual(['1'])
  })
})

describe('gene categories in transcripts.zarr.zip', () => {
  it('keeps only what gene_category marks a gene under Gene-only calls', async () => {
    const url = serve(transcriptZarrWithCategories())
    const view = {
      minX: micrometers(0),
      minY: micrometers(0),
      maxX: micrometers(GRID_SIZE - 1),
      maxY: micrometers(GRID_SIZE - 1),
    }

    const genes = await loadTranscriptZarrViewport(url, view, { minQv: 20 })
    expect(genes.points.map((point) => [point.featureName, point.isGene])).toEqual([
      ['GENEA', true],
    ])

    const every = await loadTranscriptZarrViewport(url, view, {
      minQv: 20,
      geneOnly: false,
    })
    // Named from gene_names where the tile has no codeword_identity.
    expect(every.points.map((point) => [point.featureName, point.isGene])).toEqual([
      ['GENEA', true],
      ['Intergenic_Region_1', false],
      ['DeprecatedCodeword_7', false],
    ])
  })

  it('lists only what gene_category marks a gene as the gene panel', async () => {
    const url = serve(transcriptZarrWithCategories())

    await expect(loadTranscriptZarrGenePanel(url)).resolves.toEqual(['GENEA'])
  })
})
