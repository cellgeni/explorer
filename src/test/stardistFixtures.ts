import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StardistCandidates } from '../segmentation/stardistTiling'

// The network output and Python StarDist 0.9.1's labels and tiles from
// src/test/fixtures/stardist/make_fixtures.py (plan 46-A).

const FIXTURES = join(__dirname, 'fixtures', 'stardist')

function bytes(name: string): ArrayBuffer {
  return new Uint8Array(readFileSync(join(FIXTURES, name))).buffer
}

interface FixtureJson {
  readonly height: number
  readonly width: number
  readonly grid: number
  readonly nRays: number
  readonly floor: number
  readonly labels: readonly {
    readonly probThreshold: number
    readonly nmsThreshold: number
    readonly file: string
    readonly count: number
    readonly candidates: number
  }[]
  readonly tiling: readonly {
    readonly size: number
    readonly nTiles: number
    readonly block: number
    readonly overlapBlocks: number
    readonly tiles: readonly {
      readonly read: readonly [number, number]
      readonly write: readonly [number, number]
      readonly crop: readonly [number, number | null]
    }[]
  }[]
}

export interface StardistFixture extends Omit<FixtureJson, 'labels'> {
  // Probability at each grid pixel, and nRays distances per grid pixel.
  readonly prob: Float32Array
  readonly dist: Float32Array
  readonly labels: readonly (FixtureJson['labels'][number] & {
    readonly labels: Int32Array
  })[]
}

export function stardistFixture(): StardistFixture {
  const json = JSON.parse(
    readFileSync(join(FIXTURES, 'fixtures.json'), 'utf8'),
  ) as FixtureJson

  return {
    ...json,
    prob: new Float32Array(bytes('prob.f32')),
    dist: new Float32Array(bytes('dist.f32')),
    labels: json.labels.map((entry) => ({
      ...entry,
      labels: new Int32Array(bytes(entry.file)),
    })),
  }
}

// _predict_sparse_generator untiled, as the fixture script takes them:
// grid pixels above the threshold, not within 2 of the border, as image
// points, with distances of at least 1e-3.
export function stardistFixtureCandidates(
  fixture: StardistFixture,
  threshold: number,
): StardistCandidates {
  const gridHeight = fixture.height / fixture.grid
  const gridWidth = fixture.width / fixture.grid
  const { nRays } = fixture
  const prob: number[] = []
  const dist: number[] = []
  const points: number[] = []
  const limit = Math.fround(threshold)

  for (let y = 2; y < gridHeight - 2; y += 1) {
    for (let x = 2; x < gridWidth - 2; x += 1) {
      const at = y * gridWidth + x
      const p = fixture.prob[at] ?? 0

      if (!(p > limit)) continue
      prob.push(p)
      points.push(y * fixture.grid, x * fixture.grid)

      for (let k = 0; k < nRays; k += 1) {
        dist.push(Math.max(Math.fround(1e-3), fixture.dist[at * nRays + k] ?? 0))
      }
    }
  }

  return {
    prob: Float32Array.from(prob),
    dist: Float32Array.from(dist),
    points: Int32Array.from(points),
  }
}
