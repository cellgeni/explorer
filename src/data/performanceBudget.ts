export type PerformanceProfile = 'compact' | 'balanced' | 'expanded'

export interface PerformanceSignal {
  readonly hardwareConcurrency?: number
  readonly deviceMemory?: number
  readonly maxTouchPoints?: number
}

export interface PerformanceBudget {
  readonly profile: PerformanceProfile
  readonly overviewRenderCellLimit: number
  readonly boundaryCellLimit: number
  readonly maxConcurrentTileRequests: number
  readonly tileCacheMaxTiles: number
  // Time points read ahead while Play runs (plan 28-D8).
  readonly timePointPrefetch: number
  readonly telemetryEventLimit: number
  // Neighbour pairs held for the neighbourhood matrix, 4 bytes each, and
  // the most shuffles offered (plan 33-D7, D8).
  readonly neighbourPairLimit: number
  readonly neighbourPermutationLimit: number
  // Workers shuffling at most, and the pairs their copies of the graph may
  // hold between them (plan 33-D11).
  readonly neighbourShuffleWorkers: number
  readonly neighbourShufflePairBudget: number
}

const COMPACT_BUDGET: PerformanceBudget = {
  profile: 'compact',
  overviewRenderCellLimit: 75_000,
  boundaryCellLimit: 2_500,
  maxConcurrentTileRequests: 2,
  tileCacheMaxTiles: 72,
  timePointPrefetch: 1,
  telemetryEventLimit: 80,
  neighbourPairLimit: 16_000_000,
  neighbourPermutationLimit: 200,
  neighbourShuffleWorkers: 1,
  neighbourShufflePairBudget: 0,
}

const BALANCED_BUDGET: PerformanceBudget = {
  profile: 'balanced',
  overviewRenderCellLimit: 150_000,
  // Outlines drawn simplified pan at 24 ms a frame at 100,000 on the Xenium
  // demo (40 ms with nuclei), quicker than every vertex at 50,000 (40 and
  // 77 ms; docs/plan/phases/optimization-pass/
  // 2026-11-29-outlines-simplified-for-the-zoom.md).
  boundaryCellLimit: 100_000,
  maxConcurrentTileRequests: 4,
  tileCacheMaxTiles: 120,
  timePointPrefetch: 2,
  telemetryEventLimit: 120,
  neighbourPairLimit: 40_000_000,
  neighbourPermutationLimit: 1_000,
  // 320 MB of copies: four of the Xenium demo's at 20 µm, two at the limit.
  neighbourShuffleWorkers: 4,
  neighbourShufflePairBudget: 80_000_000,
}

const EXPANDED_BUDGET: PerformanceBudget = {
  profile: 'expanded',
  overviewRenderCellLimit: 250_000,
  boundaryCellLimit: 100_000,
  maxConcurrentTileRequests: 6,
  tileCacheMaxTiles: 180,
  timePointPrefetch: 3,
  telemetryEventLimit: 160,
  neighbourPairLimit: 80_000_000,
  neighbourPermutationLimit: 1_000,
  neighbourShuffleWorkers: 8,
  neighbourShufflePairBudget: 240_000_000,
}

export function detectPerformanceBudget(
  signal: PerformanceSignal = readNavigatorPerformanceSignal(),
): PerformanceBudget {
  const cores = signal.hardwareConcurrency
  const memory = signal.deviceMemory
  const isLowCore = cores !== undefined && cores <= 4
  const isLowMemory = memory !== undefined && memory <= 4
  const isHighCore = cores !== undefined && cores >= 8
  const isHighMemory = memory !== undefined && memory >= 12

  if (isLowCore || isLowMemory) {
    return COMPACT_BUDGET
  }

  if (isHighCore && isHighMemory) {
    return EXPANDED_BUDGET
  }

  return BALANCED_BUDGET
}

export function readNavigatorPerformanceSignal(): PerformanceSignal {
  if (typeof navigator === 'undefined') {
    return {}
  }

  const candidate = navigator as Navigator & {
    readonly deviceMemory?: number
  }

  return {
    ...(candidate.hardwareConcurrency === undefined
      ? {}
      : { hardwareConcurrency: candidate.hardwareConcurrency }),
    ...(candidate.deviceMemory === undefined
      ? {}
      : { deviceMemory: candidate.deviceMemory }),
    ...(candidate.maxTouchPoints === undefined
      ? {}
      : { maxTouchPoints: candidate.maxTouchPoints }),
  }
}
