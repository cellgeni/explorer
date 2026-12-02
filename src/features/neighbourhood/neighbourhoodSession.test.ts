import { describe, expect, it } from 'vitest'
import { neighbourhoodHandler } from '../../workers/neighbourhoodCore'
import type {
  NeighbourhoodProgress,
  NeighbourhoodWorkerRequest,
  NeighbourhoodWorkerResponse,
} from '../../workers/neighbourhoodMessages'
import {
  createNeighbourhoodSession,
  type NeighbourhoodWorkerLike,
} from './neighbourhoodSession'

// A worker that runs the real handler, answering on a later task as a
// worker would; `fail` makes it error as a crashed worker does.
class FakeNeighbourhoodWorker implements NeighbourhoodWorkerLike {
  onmessage: ((event: MessageEvent<NeighbourhoodWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly received: NeighbourhoodWorkerRequest['type'][] = []
  terminated = false
  private readonly handle = neighbourhoodHandler(
    (response) => {
      setTimeout(() => {
        this.onmessage?.({ data: response } as MessageEvent<NeighbourhoodWorkerResponse>)
      }, 0)
    },
    { stepMs: 0 },
  )

  postMessage(message: NeighbourhoodWorkerRequest): void {
    this.received.push(message.type)
    this.handle(structuredClone(message))
  }

  terminate(): void {
    this.terminated = true
  }

  fail(): void {
    this.onerror?.({ preventDefault: () => undefined } as ErrorEvent)
  }
}

// Two rows of cells 1 apart: A A on the first, B B on the second, and a
// cell far away in no class.
const IDS = ['a1', 'a2', 'b1', 'b2', 'far']
const POSITIONS = {
  xs: new Float64Array([0, 1, 0, 1, 100]),
  ys: new Float64Array([0, 0, 1, 1, 100]),
}
const REQUEST = {
  classes: [
    ['a1', 'a2'],
    ['b1', 'b2', 'missing'],
  ],
  radius: 1,
  permutations: 20,
  pairLimit: 100,
  seed: 1,
}

describe('neighbourhood session (plan 33-D9)', () => {
  it('finds pairs, shuffles in steps and reports progress', async () => {
    const worker = new FakeNeighbourhoodWorker()
    const session = createNeighbourhoodSession(() => worker)
    session.setCells(IDS, POSITIONS)
    const progress: NeighbourhoodProgress[] = []

    const outcome = await session.run(REQUEST, (step) => progress.push(step))

    if (outcome.kind !== 'result') throw new Error('Expected a result')
    // A–A, B–B, and two A–B pairs; each counted both ways.
    expect(Array.from(outcome.result.observed)).toEqual([2, 2, 2, 2])
    expect(outcome.result.pairs).toBe(4)
    expect(outcome.result.permutations).toBe(20)
    expect(outcome.unmatchedIds).toBe(1)
    expect(progress[0]).toEqual({ stage: 'pairs' })
    expect(progress.some((step) => step.stage === 'shuffles')).toBe(true)
  })

  it('says when the pairs are over the limit, and keeps the pairs of a radius', async () => {
    const worker = new FakeNeighbourhoodWorker()
    const session = createNeighbourhoodSession(() => worker)
    session.setCells(IDS, POSITIONS)

    expect(await session.run({ ...REQUEST, pairLimit: 3 }, () => undefined)).toEqual({
      kind: 'over',
      pairs: 4,
      limit: 3,
    })
    const progress: NeighbourhoodProgress[] = []
    await session.run(REQUEST, (step) => progress.push(step))
    await session.run({ ...REQUEST, permutations: 5 }, (step) => progress.push(step))
    // The second run at the radius finds no pairs again.
    expect(progress.filter((step) => step.stage === 'pairs')).toHaveLength(1)
    // A kept radius over a lower limit is refused too.
    expect(
      await session.run({ ...REQUEST, pairLimit: 2 }, () => undefined),
    ).toMatchObject({
      kind: 'over',
    })
  })

  it('stops a run when cancelled or replaced', async () => {
    const worker = new FakeNeighbourhoodWorker()
    const session = createNeighbourhoodSession(() => worker)
    session.setCells(IDS, POSITIONS)
    const controller = new AbortController()

    const cancelled = session.run(REQUEST, () => undefined, controller.signal)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.received).toContain('cancel')

    const replaced = session.run(REQUEST, () => undefined)
    const next = session.run({ ...REQUEST, permutations: 2 }, () => undefined)
    await expect(replaced).rejects.toMatchObject({ name: 'AbortError' })
    expect(await next).toMatchObject({ kind: 'result', result: { permutations: 2 } })
  })

  it('runs again on this thread when the worker fails, and without one', async () => {
    const worker = new FakeNeighbourhoodWorker()
    const session = createNeighbourhoodSession(() => worker)
    session.setCells(IDS, POSITIONS)
    const run = session.run(REQUEST, () => undefined)
    worker.fail()

    expect(worker.terminated).toBe(true)
    expect(await run).toMatchObject({ kind: 'result' })

    const local = createNeighbourhoodSession(null)
    local.setCells(IDS, POSITIONS)
    expect(await local.run(REQUEST, () => undefined)).toMatchObject({ kind: 'result' })
    local.dispose()
    await expect(local.run(REQUEST, () => undefined)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('reports a run before the cells as an error', async () => {
    const session = createNeighbourhoodSession(null)
    await expect(session.run(REQUEST, () => undefined)).rejects.toThrow(/not been given/)
  })
})
