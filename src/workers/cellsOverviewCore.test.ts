import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  rangeFetcher,
  xeniumCellsFixtureBytes,
  XENIUM_CELLS_FIXTURE_ROWS,
} from '../test/xeniumCellsFixtures'
import {
  cellsOverviewTransferables,
  handleCellsOverviewRequest,
} from './cellsOverviewCore'
import type { CellsOverviewWorkerAnswer } from './cellsOverviewMessages'

const CELLS_URL = 'https://example.test/xenium/cells.parquet'

// The answer, and the progress posted before it.
async function respondTo(request: Parameters<typeof handleCellsOverviewRequest>[0]) {
  const posted: {
    answer?: { response: CellsOverviewWorkerAnswer; transfer: Transferable[] }
    progress: [number, number][]
  } = { progress: [] }

  await handleCellsOverviewRequest(request, (response, transfer) => {
    if ('progress' in response) {
      posted.progress.push([response.rowsRead, response.rows])
    } else {
      posted.answer = { response, transfer }
    }
  })

  if (posted.answer === undefined) {
    throw new Error('The handler did not respond.')
  }

  return { ...posted.answer, progress: posted.progress }
}

describe('handleCellsOverviewRequest', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fetches the file and transfers the decoded columns', async () => {
    vi.stubGlobal('fetch', rangeFetcher(xeniumCellsFixtureBytes('cells.parquet')))

    const { response, transfer } = await respondTo({
      url: CELLS_URL,
      includeCellIds: true,
    })

    if (!response.ok) {
      throw new Error(response.error)
    }

    const { columns } = response
    expect(columns.length).toBe(XENIUM_CELLS_FIXTURE_ROWS)
    expect(columns.cellIds?.[0]).toBe('bcdeklmn-1')
    expect(columns.segmentationMethods).toHaveLength(3)
    expect(transfer).toEqual(cellsOverviewTransferables(columns))
    expect(transfer).toHaveLength(6)
    expect(transfer).toContain(columns.x.buffer)
  })

  it('posts the cells decoded, from none once the footer is read to all of them', async () => {
    vi.stubGlobal('fetch', rangeFetcher(xeniumCellsFixtureBytes('cells.parquet')))

    const { response, progress } = await respondTo({
      url: CELLS_URL,
      includeCellIds: true,
    })

    expect(response.ok).toBe(true)
    // Throttled: the first report and the last row pass at once.
    expect(progress).toEqual([
      [0, XENIUM_CELLS_FIXTURE_ROWS],
      [XENIUM_CELLS_FIXTURE_ROWS, XENIUM_CELLS_FIXTURE_ROWS],
    ])
  })

  it('applies the row limit and leaves out cell IDs on request', async () => {
    vi.stubGlobal('fetch', rangeFetcher(xeniumCellsFixtureBytes('cells_v1.parquet')))

    const { response, transfer } = await respondTo({
      url: CELLS_URL,
      includeCellIds: false,
      limit: 3,
    })

    expect(response).toMatchObject({
      ok: true,
      columns: {
        length: 3,
        cellIds: null,
        nucleusCounts: null,
        segmentationMethodIndices: null,
      },
    })
    expect(transfer).toHaveLength(4)
  })

  it('reports a failure with its error name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const { response, transfer } = await respondTo({
      url: CELLS_URL,
      includeCellIds: true,
    })

    expect(response).toEqual({
      ok: false,
      error: 'Failed to fetch',
      errorName: 'TypeError',
    })
    expect(transfer).toEqual([])
  })
})
