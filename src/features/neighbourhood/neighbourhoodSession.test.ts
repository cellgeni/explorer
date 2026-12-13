import { describe, expect, it } from 'vitest'
import { neighbourhoodHandler } from '../../workers/neighbourhoodCore'
import type {
  NeighbourhoodProgress,
  NeighbourhoodWorkerRequest,
  NeighbourhoodWorkerResponse,
} from '../../workers/neighbourhoodMessages'
import { shuffleHelperHandler } from '../../workers/neighbourhoodShuffleCore'
import type {
  ShuffleHelperRequest,
  ShuffleWorkerStart,
} from '../../workers/neighbourhoodShuffleMessages'
import {
  createNeighbourhoodSession,
  type NeighbourhoodWorkerLike,
  type ShuffleWorkerLike,
} from './neighbourhoodSession'

// A worker that runs the real handler, answering on a later task as a
// worker would; `fail` makes it error as a crashed worker does.
class FakeNeighbourhoodWorker implements NeighbourhoodWorkerLike {
  onmessage: ((event: MessageEvent<NeighbourhoodWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly received: NeighbourhoodWorkerRequest['type'][] = []
  readonly ports: MessagePort[] = []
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
    if (message.type === 'helpers') {
      // Ports move rather than copy.
      for (const port of message.ports) this.ports.push(port as MessagePort)
      this.handle(message)
      return
    }
    this.handle(structuredClone(message))
  }

  terminate(): void {
    this.terminated = true
    for (const port of this.ports) port.close()
  }

  fail(): void {
    this.onerror?.({ preventDefault: () => undefined } as ErrorEvent)
  }
}

// A shuffle worker on this thread, answering on the port it is given.
class FakeShuffleWorker implements ShuffleWorkerLike {
  onerror: ((event: ErrorEvent) => void) | null = null
  terminated = false
  private port: MessagePort | null = null

  postMessage(message: ShuffleWorkerStart): void {
    const { port } = message
    this.port = port
    const handle = shuffleHelperHandler(
      (response, transfer) => {
        port.postMessage(response, transfer ?? [])
      },
      { stepMs: 0 },
    )
    port.onmessage = (event: MessageEvent<ShuffleHelperRequest>) => {
      handle(event.data)
    }
  }

  terminate(): void {
    this.terminated = true
    this.port?.close()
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
  measure: 'centres',
  permutations: 20,
  pairLimit: 100,
  seed: 1,
  shuffleWorkers: 1,
  shufflePairBudget: 0,
} as const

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

  it('starts shuffle workers for the cores to spare, and ends them with it (33-D11)', async () => {
    const alone = createNeighbourhoodSession(null)
    alone.setCells(IDS, POSITIONS)
    const request = {
      ...REQUEST,
      permutations: 30,
      shuffleWorkers: 8,
      shufflePairBudget: 1_000,
    }
    const expected = await alone.run(request, () => undefined)

    const worker = new FakeNeighbourhoodWorker()
    const shufflers: FakeShuffleWorker[] = []
    const session = createNeighbourhoodSession(() => worker, {
      factory: () => {
        const started = new FakeShuffleWorker()
        shufflers.push(started)
        return started
      },
      cores: 4,
    })
    session.setCells(IDS, POSITIONS)
    const progress: NeighbourhoodProgress[] = []
    const outcome = await session.run(request, (step) => progress.push(step))

    // Four cores: three shuffle workers, the page keeping one.
    expect(shufflers).toHaveLength(3)
    expect(worker.received).toContain('helpers')
    expect(progress.at(-1)).toMatchObject({ stage: 'shuffles', workers: 3 })
    expect(outcome).toEqual(expected)

    session.dispose()
    expect(shufflers.every((started) => started.terminated)).toBe(true)
    expect(worker.terminated).toBe(true)
  })

  it('reports a run before the cells as an error', async () => {
    const session = createNeighbourhoodSession(null)
    await expect(session.run(REQUEST, () => undefined)).rejects.toThrow(/not been given/)
  })
})
