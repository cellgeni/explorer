import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SpatialDataPointsPart } from '../datasets/spatialDataPoints'
import { asyncBufferFromBytes } from './xeniumCellsFixtures'

// src/test/fixtures/spatialdata/points.parquet (see make_points_fixtures.py
// there): a Dask-written points element of 7 rows in two parts, with x, y, z,
// a `gene` feature column, a `cell` instance column and a `score` column.
export const SPATIALDATA_POINTS_FIXTURE_PARTS = [
  'part.0.parquet',
  'part.1.parquet',
] as const

export function spatialDataPointsFixtureBytes(
  part: (typeof SPATIALDATA_POINTS_FIXTURE_PARTS)[number],
): Uint8Array {
  return new Uint8Array(
    readFileSync(
      join(process.cwd(), 'src/test/fixtures/spatialdata/points.parquet', part),
    ),
  )
}

// The parts as the dataset hands them to a reader, bytes included.
export function spatialDataPointsFixtureParts(baseUrl: string): SpatialDataPointsPart[] {
  return SPATIALDATA_POINTS_FIXTURE_PARTS.map((part) => ({
    url: `${baseUrl}/${part}`,
    file: asyncBufferFromBytes(spatialDataPointsFixtureBytes(part)),
  }))
}
