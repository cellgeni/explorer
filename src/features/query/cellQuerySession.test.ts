import { describe, expect, it } from 'vitest'
import type {
  CellQueryWorkerRequest,
  CellQueryWorkerResponse,
} from '../../workers/cellQueryMessages'
import { cellQueryHandler } from '../../workers/cellQueryCore'
import { createCellQuerySession, type CellQueryWorkerLike } from './cellQuerySession'

// A worker that runs the real handler, answering on a later task as a
// worker would; `fail` makes it error as a crashed worker does.
class FakeCellQueryWorker implements CellQueryWorkerLike {
  onmessage: ((event: MessageEvent<CellQueryWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly responseTransfers: Transferable[][] = []
  terminated = false
  private readonly handle = cellQueryHandler((response, transfer = []) => {
    this.responseTransfers.push(transfer)
    setTimeout(() => {
      this.onmessage?.({ data: response } as MessageEvent<CellQueryWorkerResponse>)
    }, 0)
  })

  postMessage(message: CellQueryWorkerRequest): void {
    this.handle(structuredClone(message))
  }

  terminate(): void {
    this.terminated = true
  }

  fail(): void {
    this.onerror?.({ preventDefault: () => undefined } as ErrorEvent)
  }
}

const CONDITION = {
  kind: 'category',
  columnId: 'set:x',
  operator: 'in',
  classIds: ['x:1'],
} as const

describe('cell query session (plan 23-D4)', () => {
  it('sets columns, runs and reads values in the worker, transferring the rows', async () => {
    const worker = new FakeCellQueryWorker()
    const session = createCellQuerySession(() => worker)
    session.setRows(['a', 'b', 'c'])

    const summary = await session.setColumn({
      type: 'category-column',
      columnId: 'set:x',
      classes: [{ id: 'x:1', label: 'One', cellIds: ['a', 'c', 'gone'] }],
    })
    await session.setColumn({
      type: 'number-column',
      columnId: 'cell:area',
      values: new Float64Array([3, 2, 1]),
    })
    const result = await session.run([CONDITION], {
      columnId: 'cell:area',
      direction: 'ascending',
    })
    const values = await session.values(result.rows, ['cell:area', 'set:x'])

    expect(summary).toEqual({ unmatchedIds: 1 })
    expect(Array.from(result.rows)).toEqual([2, 0])
    expect(values).toEqual({
      'cell:area': { kind: 'number', values: new Float64Array([1, 3]) },
      'set:x': { kind: 'category', labels: ['One', 'One'] },
    })
    expect(worker.responseTransfers.some((transfer) => transfer.length === 1)).toBe(true)
  })

  it('carries on this thread with the same columns when the worker fails', async () => {
    const worker = new FakeCellQueryWorker()
    const session = createCellQuerySession(() => worker)
    session.setRows(['a', 'b', 'c'])
    await session.setColumn({
      type: 'category-column',
      columnId: 'set:x',
      classes: [{ id: 'x:1', label: 'One', cellIds: ['b'] }],
    })

    worker.fail()
    const result = await session.run([CONDITION], null)

    expect(worker.terminated).toBe(true)
    expect(Array.from(result.rows)).toEqual([1])
  })

  it("places genes through the matrix's cells, again on this thread after a failure", async () => {
    const worker = new FakeCellQueryWorker()
    const session = createCellQuerySession(() => worker)
    session.setRows(['a', 'b', 'c'])
    session.setMatrixRows(['c', 'a'])
    const gene = {
      type: 'gene-column',
      columnId: 'gene:CD3E',
      rows: Uint32Array.from([0]),
      values: Float32Array.from([3]),
    } as const
    const atLeastOne = {
      kind: 'number',
      columnId: 'gene:CD3E',
      operator: 'at-least',
      min: 1,
      max: Infinity,
    } as const

    expect(await session.setColumn(gene)).toEqual({
      unmatchedIds: 0,
      range: { min: 0, max: 3 },
    })
    expect(Array.from((await session.run([atLeastOne], null)).rows)).toEqual([2])

    worker.fail()
    const result = await session.run(
      [{ ...atLeastOne, operator: 'at-most', max: 0 }],
      null,
    )
    expect(Array.from(result.rows)).toEqual([0])
  })

  it('runs on this thread without a Worker, and rejects after dispose', async () => {
    const session = createCellQuerySession(null)
    session.setRows(['a', 'b'])
    await expect(
      session.setColumn({
        type: 'number-column',
        columnId: 'cell:area',
        values: new Float64Array([1]),
      }),
    ).rejects.toThrow(/1 values for 2 cells/)

    session.dispose()
    await expect(session.run([], null)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('forgets a deleted column', async () => {
    const session = createCellQuerySession(() => new FakeCellQueryWorker())
    session.setRows(['a'])
    await session.setColumn({
      type: 'category-column-by-row',
      columnId: 'cell:segmentation',
      codes: new Int32Array([0]),
      labels: ['Interior'],
    })
    session.deleteColumn('cell:segmentation')

    const result = await session.run(
      [
        {
          kind: 'category',
          columnId: 'cell:segmentation',
          operator: 'in',
          classIds: ['Interior'],
        },
      ],
      null,
    )
    expect(result.missingColumnIds).toEqual(['cell:segmentation'])
  })

  it('works out distances to classes from the positions, again after a failure', async () => {
    const worker = new FakeCellQueryWorker()
    const session = createCellQuerySession(() => worker)
    session.setRows(['a', 'b', 'c', 'd'])
    session.setPositions({
      xs: new Float64Array([0, 3, 0, Number.NaN]),
      ys: new Float64Array([0, 4, 10, 0]),
    })
    const request = {
      type: 'nearest-distance-column',
      columnId: 'near:x:1',
      targetIds: ['a', 'b', 'gone'],
      measure: 'centres',
    } as const

    const summary = await session.setColumn(request)
    // a's nearest other target is b; c's is b; d has no position.
    expect(summary).toEqual({ unmatchedIds: 1, range: { min: 5, max: Math.hypot(3, 6) } })
    const within = {
      kind: 'number',
      columnId: 'near:x:1',
      operator: 'at-most',
      min: -Infinity,
      max: 5,
    } as const
    expect(Array.from((await session.run([within], null)).rows)).toEqual([0, 1])

    worker.fail()
    expect(Array.from((await session.run([within], null)).rows)).toEqual([0, 1])
  })

  it('works out distances between edges where the cells have areas (33-D13)', async () => {
    const session = createCellQuerySession(null)
    session.setRows(['a', 'b', 'c'])
    // Discs of radius 1, 2 and none.
    session.setPositions({
      xs: new Float64Array([0, 5, 20]),
      ys: new Float64Array([0, 0, 0]),
      radii: new Float64Array([1, 2, Number.NaN]),
    })
    await session.setColumn({
      type: 'nearest-distance-column',
      columnId: 'nearEdges:x:1',
      targetIds: ['a', 'b', 'c'],
      measure: 'edges',
    })
    const values = await session.values(new Uint32Array([0, 1, 2]), ['nearEdges:x:1'])
    const column = values['nearEdges:x:1']
    if (column?.kind !== 'number') throw new Error('Expected numbers')
    // 5 apart, less 1 and 2; c has no area, so no edge.
    expect(Array.from(column.values)).toEqual([2, 2, Number.NaN])
  })

  it('refuses a distance before the positions', async () => {
    const session = createCellQuerySession(null)
    session.setRows(['a'])
    await expect(
      session.setColumn({
        type: 'nearest-distance-column',
        columnId: 'near:x:',
        targetIds: [],
        measure: 'centres',
      }),
    ).rejects.toThrow(/no positions/)
  })
})
