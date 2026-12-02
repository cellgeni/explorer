import { describe, expect, it } from 'vitest'
import type {
  PlotStatsWorkerRequest,
  PlotStatsWorkerResponse,
} from '../../workers/plotStatsMessages'
import { geneValuesFromColumnSlices } from '../../data/geneValues'
import { plotStatsHandler } from '../../workers/plotStatsCore'
import { createPlotStatsSession, type PlotStatsWorkerLike } from './plotStatsSession'

// A worker that runs the real handler, answering on a later task as a
// worker would; `fail` makes it error as a crashed worker does.
class FakePlotStatsWorker implements PlotStatsWorkerLike {
  onmessage: ((event: MessageEvent<PlotStatsWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly transfers: Transferable[][] = []
  terminated = false
  private readonly handle = plotStatsHandler((response) => {
    setTimeout(() => {
      this.onmessage?.({ data: response } as MessageEvent<PlotStatsWorkerResponse>)
    }, 0)
  })

  // Transferred buffers leave the sender, as in a browser.
  postMessage(message: PlotStatsWorkerRequest, transfer: Transferable[] = []): void {
    this.transfers.push(transfer)
    this.handle(structuredClone(message, { transfer }))
  }

  terminate(): void {
    this.terminated = true
  }

  fail(): void {
    this.onerror?.({ preventDefault: () => undefined } as ErrorEvent)
  }
}

function values(gene: string) {
  return { gene, rows: new Uint32Array([0, 2]), values: new Float32Array([1, 3]) }
}

describe('plot statistics session (plan 22-D6)', () => {
  it('plots gene against gene and gates it in the worker, then on this thread', async () => {
    const worker = new FakePlotStatsWorker()
    const session = createPlotStatsSession(() => worker)
    session.setRows(['a', 'b', 'c'])
    await session.setGroups({ classes: [['a'], ['c']], selection: null })
    session.addGene(values('CD3E'))
    session.addGene({
      gene: 'CD8A',
      rows: new Uint32Array([1, 2]),
      values: new Float32Array([5, 2]),
    })
    const request = {
      x: 'CD3E',
      y: 'CD8A',
      scale: 'stored',
      columns: 2,
      rows: 2,
      classColours: [0xff0000, 0x0000ff],
      otherColour: 0x808080,
    } as const
    const gate = { x: 'CD3E', y: 'CD8A', gate: { xMin: 1, xMax: 3, yMin: 0, yMax: 2 } }

    const scatter = await session.scatter(request)
    expect(scatter.kind === 'result' ? scatter.result.cells : null).toBe(3)
    expect(
      scatter.kind === 'result'
        ? scatter.result.groups.map((group) => group.cells)
        : null,
    ).toEqual([1, 1, 1])
    expect(await session.gate(gate)).toEqual({
      kind: 'result',
      count: { cells: 2, groups: [1, 1, 0] },
    })
    expect(await session.gateCellIds(gate)).toEqual({
      kind: 'result',
      cellIds: ['a', 'c'],
    })
    expect(await session.scatter({ ...request, y: 'MS4A1' })).toEqual({
      kind: 'missing',
      genes: ['MS4A1'],
    })

    // The store on this thread holds no genes: they are read again.
    worker.fail()
    expect(await session.gate(gate)).toEqual({ kind: 'missing', genes: ['CD3E', 'CD8A'] })
  })

  it('runs groups and stats in the worker, transferring gene values', async () => {
    const worker = new FakePlotStatsWorker()
    const session = createPlotStatsSession(() => worker)
    session.setRows(['a', 'b', 'c'])

    const summary = await session.setGroups({
      classes: [['a', 'b', 'c']],
      selection: null,
    })
    session.addGene(values('Actb'))
    const result = await session.stats(['Actb', 'Gad1'])

    expect(summary.classSizes).toEqual([3])
    expect(result.missing).toEqual(['Gad1'])
    expect(result.stats[0]?.groups[0]).toMatchObject({ cells: 3, expressing: 2, sum: 4 })
    expect(worker.transfers.some((transfer) => transfer.length === 2)).toBe(true)
  })

  it('takes one matrix column read for two spellings of a gene', async () => {
    // Xenium looks genes up in lower case, so SNAP25 and snap25 are one column.
    const [upper, lower] = await geneValuesFromColumnSlices(
      {
        indptr: Uint32Array.from([0, 2]),
        rows: 3,
        cols: 1,
        readValues: () =>
          Promise.resolve({
            indices: Uint32Array.from([0, 2]),
            data: Uint32Array.from([1, 3]),
          }),
      },
      [0, 0],
    )
    const worker = new FakePlotStatsWorker()
    const session = createPlotStatsSession(() => worker)
    session.setRows(['a', 'b', 'c'])
    await session.setGroups({ classes: [['a', 'b', 'c']], selection: null })

    session.addGene({ gene: 'SNAP25', rows: upper!.rows, values: upper!.values })
    session.addGene({ gene: 'snap25', rows: lower!.rows, values: lower!.values })
    const result = await session.stats(['SNAP25', 'snap25'])

    expect(result.missing).toEqual([])
    expect(result.stats.map((stat) => stat.groups[0]?.sum)).toEqual([4, 4])
  })

  it('carries on this thread when the worker fails, asking for genes again', async () => {
    const worker = new FakePlotStatsWorker()
    const session = createPlotStatsSession(() => worker)
    session.setRows(['a', 'b', 'c'])
    await session.setGroups({ classes: [['a', 'b']], selection: ['c'] })
    session.addGene(values('Actb'))

    worker.fail()
    const result = await session.stats(['Actb'])

    expect(worker.terminated).toBe(true)
    expect(result.missing).toEqual(['Actb'])
    session.addGene(values('Actb'))
    const again = await session.stats(['Actb'])
    expect(again.stats[0]?.groups.map((group) => group.sum)).toEqual([3, 1])
  })

  it('runs on this thread without a Worker, and rejects after dispose', async () => {
    const session = createPlotStatsSession(null)
    session.setRows(['a'])
    await expect(
      session.setGroups({ classes: [['a']], selection: null }),
    ).resolves.toMatchObject({ classSizes: [1] })

    session.dispose()
    await expect(session.stats(['Actb'])).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects requests the store cannot answer', async () => {
    const session = createPlotStatsSession(() => new FakePlotStatsWorker())
    session.setRows(['a'])

    await expect(session.stats(['Actb'])).rejects.toThrow('Plot groups are not set.')
  })
})
