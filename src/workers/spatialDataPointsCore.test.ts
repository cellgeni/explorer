import { afterEach, describe, expect, it, vi } from 'vitest'
import { spatialDataPointsHandler } from './spatialDataPointsCore'
import type { SpatialDataPointsWorkerResponse } from './spatialDataPointsMessages'
import { spatialDataPointsFixtureBytes } from '../test/spatialDataPointsFixtures'
import { rangeFetcher } from '../test/xeniumCellsFixtures'
import { IDENTITY_AFFINE } from '../datasets/spatialDataTransforms'

const FOLDER = 'https://example.test/sample.zarr/points/transcripts/points.parquet'
const LAYOUT = { x: 'x', y: 'y', featureKey: 'gene', instanceKey: 'cell' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('spatialDataPointsHandler', () => {
  it('fetches a URL part and transfers the point columns', async () => {
    vi.stubGlobal('fetch', rangeFetcher(spatialDataPointsFixtureBytes('part.0.parquet')))
    const { responses, transfers, handle } = recordingHandler()

    handle({
      type: 'read',
      label: 'points/transcripts',
      parts: [{ kind: 'url', url: `${FOLDER}/part.0.parquet` }],
      layout: LAYOUT,
      affine: IDENTITY_AFFINE,
      rowLimit: 100,
    })
    const response = await answer(responses)

    expect(response.type === 'points' && response.points.count).toBe(3)
    // x, y, rows, features, grid starts and instances.
    expect(transfers.at(-1)).toHaveLength(6)
  })

  it('reads slices of each part through the main thread', async () => {
    const parts = [
      spatialDataPointsFixtureBytes('part.0.parquet'),
      spatialDataPointsFixtureBytes('part.1.parquet'),
    ]
    const { responses, handle } = recordingHandler((response) => {
      if (response.type === 'slice') {
        handle({
          type: 'slice',
          id: response.id,
          bytes: (parts[response.part] ?? new Uint8Array()).slice(
            response.start,
            response.end,
          ).buffer,
        })
      }
    })

    handle({
      type: 'read',
      label: 'points/transcripts',
      parts: parts.map((bytes, index) => ({
        kind: 'slices',
        url: `${FOLDER}/part.${index}.parquet`,
        byteLength: bytes.byteLength,
      })),
      layout: LAYOUT,
      affine: IDENTITY_AFFINE,
      rowLimit: 100,
    })
    const response = await answer(responses)

    expect(response.type === 'points' && response.points.count).toBe(6)
  })

  it('reports the row limit by its error name', async () => {
    vi.stubGlobal('fetch', rangeFetcher(spatialDataPointsFixtureBytes('part.0.parquet')))
    const { responses, handle } = recordingHandler()

    handle({
      type: 'read',
      label: 'points/transcripts',
      parts: [{ kind: 'url', url: `${FOLDER}/part.0.parquet` }],
      layout: LAYOUT,
      affine: IDENTITY_AFFINE,
      rowLimit: 2,
    })

    await expect(answer(responses)).resolves.toEqual({
      type: 'error',
      error:
        'points/transcripts has 4 points. Points are read whole, up to 2, so these are not shown.',
      errorName: 'SpatialDataPointsLimitError',
    })
  })
})

describe('spatialDataPointsHandler over the row limit', () => {
  it("surveys every part's row groups, then reads the ones asked for", async () => {
    const bytes = [
      spatialDataPointsFixtureBytes('part.0.parquet', 'points_row_groups.parquet'),
      spatialDataPointsFixtureBytes('part.1.parquet', 'points_row_groups.parquet'),
    ]
    const parts = bytes.map((part, index) => ({
      kind: 'slices' as const,
      url: `${FOLDER}/part.${index}.parquet`,
      byteLength: part.byteLength,
    }))
    const serve =
      (handle: ReturnType<typeof recordingHandler>['handle']) =>
      (response: SpatialDataPointsWorkerResponse) => {
        if (response.type === 'slice') {
          handle({
            type: 'slice',
            id: response.id,
            bytes: (bytes[response.part] ?? new Uint8Array()).slice(
              response.start,
              response.end,
            ).buffer,
          })
        }
      }
    let surveyHandle: ReturnType<typeof recordingHandler>['handle'] = () => undefined
    const survey = recordingHandler((response) => {
      serve(surveyHandle)(response)
    })
    surveyHandle = survey.handle

    survey.handle({ type: 'survey', label: 'points/transcripts', parts, layout: LAYOUT })
    const surveyed = await answer(survey.responses)

    if (surveyed.type !== 'survey') {
      throw new Error(`Expected a survey, got ${surveyed.type}.`)
    }

    expect(surveyed.survey.rowGroups).toHaveLength(4)

    let readHandle: ReturnType<typeof recordingHandler>['handle'] = () => undefined
    const read = recordingHandler((response) => {
      serve(readHandle)(response)
    })
    readHandle = read.handle

    read.handle({
      type: 'read-row-groups',
      label: 'points/transcripts',
      parts,
      layout: LAYOUT,
      affine: IDENTITY_AFFINE,
      footers: [null, surveyed.survey.footers[1] ?? null],
      rowGroups: surveyed.survey.rowGroups.slice(2),
    })
    const response = await answer(read.responses)

    expect(
      response.type === 'row-groups' && response.points.map((points) => points.count),
    ).toEqual([2, 1])
    // Each set's x, y, rows, features, grid starts and instances.
    expect(read.transfers.at(-1)).toHaveLength(12)
  })
})

// The worker's answer, once it has sent one.
function answer(
  responses: readonly SpatialDataPointsWorkerResponse[],
): Promise<SpatialDataPointsWorkerResponse> {
  return vi.waitFor(() => {
    const response = responses.find((entry) => entry.type !== 'slice')

    if (response === undefined) {
      throw new Error('The worker has not answered yet.')
    }

    return response
  })
}

function recordingHandler(
  onResponse?: (response: SpatialDataPointsWorkerResponse) => void,
) {
  const responses: SpatialDataPointsWorkerResponse[] = []
  const transfers: Transferable[][] = []
  const handle = spatialDataPointsHandler((response, transfer) => {
    responses.push(response)
    transfers.push(transfer)
    onResponse?.(response)
  })

  return { responses, transfers, handle }
}
