import { afterEach, describe, expect, it, vi } from 'vitest'
import { group, storedZip, type ZarrEntries } from '../test/ateraFixtures'
import { micrometers, type BBox } from './coords'
import {
  estimateTranscriptZarrViewportCount,
  loadTranscriptZarrAggregates,
  loadTranscriptZarrGridCounts,
  transcriptTileWeights,
  transcriptZarrExactGridLevel,
} from './transcriptZarr'
import type { TranscriptGridLevelMetadata } from './transcriptOverlay'

// The visible transcript estimate from the level-0 grid counts of
// transcripts.zarr.zip (grids attrs grid_keys and grid_number_objects).

const LEVEL_0: TranscriptGridLevelMetadata = {
  level: 0,
  tileSizeMicrometers: 250,
  gridKeys: ['0,0', '1,0', '0,1', '1,1'],
  transcriptCounts: [1_000, 2_000, 3_000, 4_000],
}

function bbox(minX: number, minY: number, maxX: number, maxY: number): BBox {
  return {
    minX: micrometers(minX),
    minY: micrometers(minY),
    maxX: micrometers(maxX),
    maxY: micrometers(maxY),
  }
}

describe('transcript estimate from transcripts.zarr.zip grid counts', () => {
  it('counts a whole tile inside the view', () => {
    expect(estimateTranscriptZarrViewportCount(LEVEL_0, bbox(0, 0, 250, 250))).toBe(1_000)
    expect(estimateTranscriptZarrViewportCount(LEVEL_0, bbox(-100, -100, 600, 600))).toBe(
      10_000,
    )
  })

  it('weights a partial tile by the share of its area in view', () => {
    // A quarter of tile 0,0.
    expect(estimateTranscriptZarrViewportCount(LEVEL_0, bbox(0, 0, 125, 125))).toBe(250)
    // Half of 0,0 and half of 1,0; tiles 0,1 and 1,1 only touch the edge.
    expect(estimateTranscriptZarrViewportCount(LEVEL_0, bbox(125, 0, 375, 250))).toBe(
      1_500,
    )
  })

  it("weights a partial tile by the share of its points' weight in view", () => {
    // Tile 0,0 holds two points, weighing 3 and 1; tile 1,0 none.
    const points = [
      { x: 50, y: 50, weight: 3 },
      { x: 200, y: 200, weight: 1 },
    ]
    const weights = transcriptTileWeights(
      {
        length: points.length,
        x: (index) => points[index]?.x ?? Number.NaN,
        y: (index) => points[index]?.y ?? Number.NaN,
        weight: (index) => points[index]?.weight ?? 0,
      },
      250,
    )

    // Three quarters of tile 0,0 by weight, a quarter by area.
    expect(
      estimateTranscriptZarrViewportCount(LEVEL_0, bbox(0, 0, 125, 125), 1, weights),
    ).toBe(750)
    // Tile 0,0's right half holds the point weighing 1; tile 1,0 has no
    // points, so its half counts by area.
    expect(
      estimateTranscriptZarrViewportCount(LEVEL_0, bbox(125, 0, 375, 250), 1, weights),
    ).toBe(250 + 1_000)
    // A whole tile counts whole, and the filters' share still applies.
    expect(
      estimateTranscriptZarrViewportCount(LEVEL_0, bbox(0, 0, 250, 250), 0.5, weights),
    ).toBe(500)
    // Weights of another tile size are not used.
    expect(
      estimateTranscriptZarrViewportCount(
        { ...LEVEL_0, tileSizeMicrometers: 500 },
        bbox(0, 0, 125, 125),
        1,
        weights,
      ),
    ).toBe(63)
  })

  it('indexes weighted points by tile, leaving out unusable ones', () => {
    const points = [
      { x: -10, y: 30, weight: 2 },
      { x: 260, y: -1, weight: 4 },
      { x: 270, y: -2, weight: 1 },
      { x: 10, y: 10, weight: 0 },
      { x: Number.NaN, y: 10, weight: 5 },
      { x: 10, y: 10, weight: Number.POSITIVE_INFINITY },
    ]
    const weights = transcriptTileWeights(
      {
        length: points.length,
        x: (index) => points[index]?.x ?? Number.NaN,
        y: (index) => points[index]?.y ?? Number.NaN,
        weight: (index) => points[index]?.weight ?? 0,
      },
      250,
    )

    expect([...weights.tiles.keys()].sort()).toEqual(['-1,0', '1,-1'])
    expect(weights.tiles.get('1,-1')).toMatchObject({ total: 5 })
    const tile = weights.tiles.get('1,-1')
    expect([...weights.order.slice(tile?.start, tile?.end)]).toEqual([1, 2])
  })

  it('scales the count by the share the transcript filters keep', () => {
    expect(
      estimateTranscriptZarrViewportCount(LEVEL_0, bbox(0, 0, 250, 250), 0.875),
    ).toBe(875)
  })

  it('counts nothing in a view with no tiles', () => {
    expect(estimateTranscriptZarrViewportCount(LEVEL_0, bbox(600, 600, 900, 900))).toBe(0)
    expect(estimateTranscriptZarrViewportCount(LEVEL_0, bbox(100, 100, 100, 200))).toBe(0)
  })

  it('uses only level 0, since coarser levels hold a sample of the transcripts', () => {
    const level1: TranscriptGridLevelMetadata = {
      level: 1,
      tileSizeMicrometers: 500,
      gridKeys: ['0,0'],
      transcriptCounts: [7_600],
    }

    expect(transcriptZarrExactGridLevel([level1, LEVEL_0])).toBe(LEVEL_0)
    expect(transcriptZarrExactGridLevel([level1])).toBeNull()
  })
})

describe('loadTranscriptZarrGridCounts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads the level-0 counts from the grids attributes', async () => {
    const url = serve(
      transcriptZarr({
        grid_keys: [['0,0', '1,0'], ['0,0']],
        grid_number_objects: [[40, 60], [76]],
        grid_size: [250],
      }),
    )

    await expect(loadTranscriptZarrGridCounts(url)).resolves.toEqual({
      level: 0,
      tileSizeMicrometers: 250,
      gridKeys: ['0,0', '1,0'],
      transcriptCounts: [40, 60],
    })
  })

  it('returns null when level 0 has no counts', async () => {
    const url = serve(
      transcriptZarr({
        grid_keys: [['0,0'], ['0,0']],
        grid_number_objects: [[], [76]],
        grid_size: [250],
      }),
    )

    await expect(loadTranscriptZarrGridCounts(url)).resolves.toBeNull()
  })
})

describe('density squares from a coarse grid level', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('marks the counts of a level holding a sample of the transcripts', async () => {
    // Level 1 keeps 76 of level 0's 100 transcripts.
    const url = serve(
      transcriptZarr({
        grid_keys: [['0,0', '1,0'], ['0,0']],
        grid_number_objects: [[40, 60], [76]],
        grid_size: [250],
      }),
    )
    const slide = bbox(0, 0, 500, 250)

    const coarse = await loadTranscriptZarrAggregates(url, slide, { maxBins: 1 })
    expect(coarse.level.level).toBe(1)
    expect(coarse.bins).toEqual([
      expect.objectContaining({ count: 76, sampledShare: 0.76 }),
    ])

    const exact = await loadTranscriptZarrAggregates(url, slide, { maxBins: 10 })
    expect(exact.level.level).toBe(0)
    expect(exact.bins.map((bin) => [bin.count, bin.sampledShare])).toEqual([
      [40, undefined],
      [60, undefined],
    ])
  })
})

function transcriptZarr(gridsAttrs: Record<string, unknown>): Uint8Array {
  const entries: ZarrEntries = new Map()
  group(entries, '', { gene_names: ['GENEA'], codeword_gene_names: [], fov_names: [] })
  group(entries, 'grids', gridsAttrs)

  return storedZip(entries)
}

let urlCount = 0

// Serves the zip at a new URL, so the metadata cache starts empty.
function serve(zip: Uint8Array): string {
  urlCount += 1
  const url = `https://example.test/estimate-${urlCount}/transcripts.zarr.zip`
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
      return new Response(zip.slice(start, end), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end - 1}/${zip.length}` },
      })
    }),
  )
  return url
}
