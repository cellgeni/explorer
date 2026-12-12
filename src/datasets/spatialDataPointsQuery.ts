import { asAnyCellId } from '../data/cellid'
import { micrometers, type BBox, type DataPoint } from '../data/coords'
import {
  addTranscriptFeatureTally,
  topTranscriptFeatures,
  transcriptFeatureGroups,
  type TranscriptFeatureTally,
} from '../data/transcriptFeatureTally'
import type {
  TranscriptAggregateBin,
  TranscriptAggregateResult,
  TranscriptGridLevelMetadata,
  TranscriptGroupSummary,
  TranscriptPoint,
  TranscriptViewportResult,
} from '../data/transcriptOverlay'
import type { SpatialDataPoints } from './spatialDataPoints'

// Reads of a SpatialData points element held whole (spatialDataPoints.ts):
// the points in a box, density squares, and the per-cell counts behind the
// visible-point estimate. Each read visits only the grid cells the box
// touches. The points and density reads also take several sets of points,
// each sorted into a grid of its own: the row groups a view of a large
// element read.

export interface SpatialDataPointsViewportOptions {
  // Features to keep, matched without regard to case; every feature when
  // empty.
  readonly featureNames: readonly string[]
  readonly pointLimit: number
  readonly groupLimit: number
  // Keeps only points it accepts: an ROI lasso inside the box.
  readonly contains?: (point: DataPoint) => boolean
}

export interface SpatialDataPointsDensityOptions {
  readonly featureNames: readonly string[]
  readonly maxBins: number
  // The element, as `points/<name>`, named as the squares' source.
  readonly sourceFile: string
}

const DENSITY_FEATURE_SUMMARY_LIMIT = 4

// Reads a dataset makes of points held whole (SpatialData's points element,
// MERSCOPE's detected_transcripts.csv) when the caller names no limit.
export const DEFAULT_TRANSCRIPT_POINT_LIMIT = 100_000
export const DEFAULT_TRANSCRIPT_GROUP_LIMIT = 18
export const DEFAULT_TRANSCRIPT_MAX_BINS = 1_500

export function spatialDataPointsViewport(
  points: SpatialDataPoints | readonly SpatialDataPoints[],
  bbox: BBox,
  options: SpatialDataPointsViewportOptions,
): TranscriptViewportResult {
  const result: TranscriptPoint[] = []
  const counts = new Map<string, number>()
  const limit = Math.max(0, Math.floor(options.pointLimit))
  let hitPointLimit = false

  for (const source of pointsList(points)) {
    const keep = featureMask(source, options.featureNames)

    if (keep === null && options.featureNames.length > 0) {
      continue
    }

    forEachPointIn(source, bbox, (index) => {
      const feature = source.features[index] ?? 0

      if (keep !== null && keep[feature] !== 1) {
        return true
      }

      const position = {
        x: micrometers(source.x[index] ?? 0),
        y: micrometers(source.y[index] ?? 0),
      }

      if (options.contains !== undefined && !options.contains(position)) {
        return true
      }

      if (result.length >= limit) {
        hitPointLimit = true
        return false
      }

      const featureName = source.featureNames[feature] ?? ''
      result.push(transcriptPoint(source, index, position))
      counts.set(featureName, (counts.get(featureName) ?? 0) + 1)
      return true
    })

    if (hitPointLimit) {
      break
    }
  }

  return {
    points: result,
    groups: featureGroups(counts, options.groupLimit),
    hitPointLimit,
  }
}

// Squares of the power-of-two side that puts at most `maxBins` over the box,
// aligned to the origin so they stay put while the view pans. They count
// every point, or the named features' with a marker per feature.
export function spatialDataPointsDensity(
  points: SpatialDataPoints | readonly SpatialDataPoints[],
  bbox: BBox,
  options: SpatialDataPointsDensityOptions,
): TranscriptAggregateResult {
  const width = Math.max(0, bbox.maxX - bbox.minX)
  const height = Math.max(0, bbox.maxY - bbox.minY)
  const binSize =
    2 **
    Math.ceil(Math.log2(Math.sqrt((width * height) / Math.max(1, options.maxBins)) || 1))
  const level = Math.log2(binSize)
  const covered: BBox = {
    minX: micrometers(Math.floor(bbox.minX / binSize) * binSize),
    minY: micrometers(Math.floor(bbox.minY / binSize) * binSize),
    maxX: micrometers((Math.floor(bbox.maxX / binSize) + 1) * binSize),
    maxY: micrometers((Math.floor(bbox.maxY / binSize) + 1) * binSize),
  }
  const byFeature = options.featureNames.length > 0
  const bins = new Map<
    string,
    {
      readonly binX: number
      readonly binY: number
      count: number
      readonly features: Map<string, TranscriptFeatureTally>
    }
  >()
  let visibleCount = 0

  for (const source of pointsList(points)) {
    const keep = featureMask(source, options.featureNames)

    if (byFeature && keep === null) {
      continue
    }

    forEachPointIn(source, covered, (index) => {
      const feature = source.features[index] ?? 0

      if (keep !== null && keep[feature] !== 1) {
        return true
      }

      const px = source.x[index] ?? 0
      const py = source.y[index] ?? 0
      const binX = Math.floor(px / binSize)
      const binY = Math.floor(py / binSize)
      const key = `${binX},${binY}`
      let bin = bins.get(key)

      if (bin === undefined) {
        bin = { binX, binY, count: 0, features: new Map() }
        bins.set(key, bin)
      }

      bin.count += 1

      if (byFeature) {
        addTranscriptFeatureTally(
          bin.features,
          source.featureNames[feature] ?? '',
          1,
          px,
          py,
        )
      }

      if (px >= bbox.minX && px <= bbox.maxX && py >= bbox.minY && py <= bbox.maxY) {
        visibleCount += 1
      }

      return true
    })
  }

  const aggregateBins: TranscriptAggregateBin[] = [...bins.values()]
    .sort((left, right) => left.binY - right.binY || left.binX - right.binX)
    .map((bin) => {
      const groups = transcriptFeatureGroups(bin.features)

      return {
        id: `spatialdata-points:${level}:${bin.binX}:${bin.binY}`,
        source: 'native-zarr',
        glyphType: 'density',
        level,
        binX: bin.binX,
        binY: bin.binY,
        position: {
          x: micrometers((bin.binX + 0.5) * binSize),
          y: micrometers((bin.binY + 0.5) * binSize),
        },
        radiusMicrometers: binSize * 0.42,
        binSizeMicrometers: binSize,
        count: bin.count,
        ...(byFeature
          ? {
              selectedGeneCount: bin.count,
              topFeatures: topTranscriptFeatures(groups, DENSITY_FEATURE_SUMMARY_LIMIT),
              featureGroups: groups,
            }
          : {}),
      }
    })
  let scaleMax = 1

  for (const bin of aggregateBins) {
    scaleMax = Math.max(scaleMax, bin.count)
  }

  return {
    bins: aggregateBins,
    level: {
      level,
      gridSizeMicrometers: binSize,
      gridKeys: aggregateBins.map((bin) => `${bin.binX},${bin.binY}`),
      transcriptCounts: aggregateBins.map((bin) => bin.count),
    },
    source: 'native-zarr',
    selectedFeatureNames: options.featureNames,
    scaleMax,
    visibleTranscriptCount: visibleCount,
    sourceFile: options.sourceFile,
  }
}

// The points per grid cell, for the visible-point estimate that decides
// between density and exact points (estimateTranscriptZarrViewportCount).
export function spatialDataPointsGridCounts(
  points: SpatialDataPoints,
): TranscriptGridLevelMetadata {
  const { grid } = points
  const gridKeys: string[] = []
  const transcriptCounts: number[] = []

  for (let row = 0; row < grid.rowCount; row += 1) {
    for (let col = 0; col < grid.columnCount; col += 1) {
      const cell = row * grid.columnCount + col
      const count = (grid.starts[cell + 1] ?? 0) - (grid.starts[cell] ?? 0)

      if (count > 0) {
        gridKeys.push(`${grid.col0 + col},${grid.row0 + row}`)
        transcriptCounts.push(count)
      }
    }
  }

  return { level: 0, tileSizeMicrometers: grid.cellSize, gridKeys, transcriptCounts }
}

// Calls `visit` with the index of every point inside the box until it
// returns false.
function forEachPointIn(
  points: SpatialDataPoints,
  bbox: BBox,
  visit: (index: number) => boolean,
): void {
  const { grid } = points
  const firstCol = Math.max(0, Math.floor(bbox.minX / grid.cellSize) - grid.col0)
  const lastCol = Math.min(
    grid.columnCount - 1,
    Math.floor(bbox.maxX / grid.cellSize) - grid.col0,
  )
  const firstRow = Math.max(0, Math.floor(bbox.minY / grid.cellSize) - grid.row0)
  const lastRow = Math.min(
    grid.rowCount - 1,
    Math.floor(bbox.maxY / grid.cellSize) - grid.row0,
  )

  for (let row = firstRow; row <= lastRow; row += 1) {
    for (let col = firstCol; col <= lastCol; col += 1) {
      const cell = row * grid.columnCount + col
      const end = grid.starts[cell + 1] ?? 0

      for (let index = grid.starts[cell] ?? 0; index < end; index += 1) {
        const px = points.x[index] ?? 0
        const py = points.y[index] ?? 0

        if (
          px >= bbox.minX &&
          px <= bbox.maxX &&
          py >= bbox.minY &&
          py <= bbox.maxY &&
          !visit(index)
        ) {
          return
        }
      }
    }
  }
}

function pointsList(
  points: SpatialDataPoints | readonly SpatialDataPoints[],
): readonly SpatialDataPoints[] {
  return 'grid' in points ? [points] : points
}

// 1 for each feature named, or null when none of the names is a feature.
// Without names there is no mask: every feature is kept.
function featureMask(
  points: SpatialDataPoints,
  featureNames: readonly string[],
): Uint8Array | null {
  if (featureNames.length === 0) {
    return null
  }

  const wanted = new Set(featureNames.map((name) => name.toUpperCase()))
  const mask = new Uint8Array(points.featureNames.length)
  let matched = false

  points.featureNames.forEach((name, index) => {
    if (wanted.has(name.toUpperCase())) {
      mask[index] = 1
      matched = true
    }
  })

  return matched ? mask : null
}

function transcriptPoint(
  points: SpatialDataPoints,
  index: number,
  position: DataPoint,
): TranscriptPoint {
  const instance = points.instances?.[index] ?? -1
  const name = instance < 0 ? undefined : points.instanceNames?.[instance]
  // An empty instance is no instance, as a missing one.
  const instanceName = name === undefined || name.trim() === '' ? undefined : name
  const z = points.z?.[index]

  return {
    id: String(points.tableRows[index] ?? index),
    cellId: instanceName === undefined ? null : asAnyCellId(instanceName),
    cellAssignment:
      points.instances === undefined
        ? 'unavailable'
        : instanceName === undefined
          ? 'unassigned'
          : 'known',
    featureName: points.featureNames[points.features[index] ?? 0] ?? '',
    fovName: null,
    position,
    ...(z === undefined || !Number.isFinite(z) ? {} : { zLocation: z }),
    // SpatialData defines no quality score.
    qv: Number.NaN,
  }
}

function featureGroups(
  counts: ReadonlyMap<string, number>,
  limit: number,
): readonly TranscriptGroupSummary[] {
  return [...counts.entries()]
    .map(([featureName, count]) => ({ featureName, fovName: null, count }))
    .sort(
      (left, right) =>
        right.count - left.count || left.featureName.localeCompare(right.featureName),
    )
    .slice(0, Math.max(0, Math.floor(limit)))
}
