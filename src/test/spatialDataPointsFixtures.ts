import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SpatialDataPointsPart } from '../datasets/spatialDataPoints'
import { asyncBufferFromBytes } from './xeniumCellsFixtures'

// src/test/fixtures/spatialdata/points.parquet (see make_points_fixtures.py
// there): a Dask-written points element of 7 rows in two parts, with x, y, z,
// a `gene` feature column, a `cell` instance column and a `score` column.
// points_row_groups.parquet holds the same rows in row groups of two, and
// points_no_statistics.parquet in one part without statistics.
export const SPATIALDATA_POINTS_FIXTURE_PARTS = [
  'part.0.parquet',
  'part.1.parquet',
] as const

export type SpatialDataPointsFixtureFolder =
  'points.parquet' | 'points_row_groups.parquet' | 'points_no_statistics.parquet'

const FOLDER_PARTS: Readonly<
  Record<SpatialDataPointsFixtureFolder, readonly SpatialDataPointsFixturePart[]>
> = {
  'points.parquet': SPATIALDATA_POINTS_FIXTURE_PARTS,
  'points_row_groups.parquet': SPATIALDATA_POINTS_FIXTURE_PARTS,
  'points_no_statistics.parquet': ['part.0.parquet'],
}

type SpatialDataPointsFixturePart = (typeof SPATIALDATA_POINTS_FIXTURE_PARTS)[number]

export function spatialDataPointsFixtureBytes(
  part: SpatialDataPointsFixturePart,
  folder: SpatialDataPointsFixtureFolder = 'points.parquet',
): Uint8Array {
  return new Uint8Array(
    readFileSync(join(process.cwd(), 'src/test/fixtures/spatialdata', folder, part)),
  )
}

// The parts as the dataset hands them to a reader, bytes included.
export function spatialDataPointsFixtureParts(
  baseUrl: string,
  folder: SpatialDataPointsFixtureFolder = 'points.parquet',
): SpatialDataPointsPart[] {
  return FOLDER_PARTS[folder].map((part) => ({
    url: `${baseUrl}/${part}`,
    file: asyncBufferFromBytes(spatialDataPointsFixtureBytes(part, folder)),
  }))
}

// The parts with the fixture's bytes for each URL ending in a part's name,
// whatever URL the dataset gives them.
export function withSpatialDataPointsFixtureFiles(
  parts: readonly SpatialDataPointsPart[],
  folder: SpatialDataPointsFixtureFolder = 'points.parquet',
): SpatialDataPointsPart[] {
  return parts.map((part) => {
    const name = FOLDER_PARTS[folder].find((candidate) =>
      part.url.endsWith(`/${candidate}`),
    )

    return part.file !== undefined || name === undefined
      ? part
      : {
          ...part,
          file: asyncBufferFromBytes(spatialDataPointsFixtureBytes(name, folder)),
        }
  })
}
