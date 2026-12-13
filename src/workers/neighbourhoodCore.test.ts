import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../features/neighbourhood/neighbourhoodEnrichment'
import { neighbourhoodHandler } from './neighbourhoodCore'
import type {
  NeighbourhoodOutcome,
  NeighbourhoodProgress,
  NeighbourhoodRunRequest,
  NeighbourhoodWorkerResponse,
} from './neighbourhoodMessages'
import { shuffleHelperHandler } from './neighbourhoodShuffleCore'
import type {
  ShuffleHelperRequest,
  ShuffleHelperResponse,
  ShufflePortLike,
} from './neighbourhoodShuffleMessages'

// A shuffle worker in this thread: messages are copied, as a port copies
// them, and answered on a later task.
class FakeShufflePort implements ShufflePortLike {
  onmessage: ((event: MessageEvent<ShuffleHelperResponse>) => void) | null = null
  readonly received: ShuffleHelperRequest['type'][] = []
  blocks = 0
  private readonly handle = shuffleHelperHandler(
    (response) => {
      if (response.type === 'block') this.blocks += 1
      setTimeout(() => {
        this.onmessage?.({ data: response } as MessageEvent<ShuffleHelperResponse>)
      }, 0)
    },
    { stepMs: 0 },
  )

  postMessage(message: ShuffleHelperRequest): void {
    this.received.push(message.type)
    this.handle(structuredClone(message))
  }
}

const random = mulberry32(21)
const COUNT = 600
const IDS = Array.from({ length: COUNT }, (_, row) => `c${row.toString()}`)
const XS = Float64Array.from({ length: COUNT }, () => random() * 40)
const YS = Float64Array.from({ length: COUNT }, () => random() * 40)
// Cells of 1 to 3 units across.
const RADII = Float64Array.from({ length: COUNT }, () => 0.5 + random())
// Three classes in bands, and every tenth cell in none.
const CLASSES = [0, 1, 2].map((classIndex) =>
  IDS.filter(
    (_, row) =>
      row % 10 !== 0 && Math.min(2, Math.floor((XS[row] ?? 0) / 14)) === classIndex,
  ),
)
const REQUEST: NeighbourhoodRunRequest = {
  classes: CLASSES,
  radius: 3,
  measure: 'centres',
  permutations: 45,
  pairLimit: 1_000_000,
  seed: 1,
  shuffleWorkers: 3,
  shufflePairBudget: 1_000_000,
}

interface Run {
  readonly outcome: Promise<NeighbourhoodOutcome>
  readonly progress: NeighbourhoodProgress[]
  readonly previews: NeighbourhoodOutcome[]
}

function harness(ports: readonly FakeShufflePort[] = []) {
  const listeners = new Map<number, (response: NeighbourhoodWorkerResponse) => void>()
  const handle = neighbourhoodHandler(
    (response) => {
      listeners.get(response.id)?.(response)
    },
    { stepMs: 0 },
  )
  handle({ type: 'cells', ids: IDS, xs: XS, ys: YS, radii: RADII })
  if (ports.length > 0) handle({ type: 'helpers', ports })
  let nextId = 0
  return {
    handle,
    run(request: NeighbourhoodRunRequest): Run & { readonly id: number } {
      const id = nextId
      nextId += 1
      const progress: NeighbourhoodProgress[] = []
      const previews: NeighbourhoodOutcome[] = []
      const outcome = new Promise<NeighbourhoodOutcome>((resolve, reject) => {
        listeners.set(id, (response) => {
          if (response.type === 'progress') progress.push(response.progress)
          else if (response.type === 'preview') previews.push(response.outcome)
          else if (response.type === 'done') resolve(response.outcome)
          else reject(new Error(response.error))
        })
      })
      handle({ type: 'run', id, ...request })
      return { id, outcome, progress, previews }
    },
  }
}

function resultOf(outcome: NeighbourhoodOutcome) {
  if (outcome.kind !== 'result') throw new Error('Expected a result')
  return outcome.result
}

describe('neighbourhood worker (plan 33-D9, D11, D12)', () => {
  it('gives the same matrix on its shuffle workers as alone', async () => {
    const alone = resultOf(await harness().run(REQUEST).outcome)
    const ports = [new FakeShufflePort(), new FakeShufflePort(), new FakeShufflePort()]
    const pooled = harness(ports).run(REQUEST)
    const result = resultOf(await pooled.outcome)

    expect(result.permutations).toBe(45)
    expect(Array.from(result.zScore)).toEqual(Array.from(alone.zScore))
    expect(Array.from(result.expected)).toEqual(Array.from(alone.expected))
    // Five blocks shared out among three workers, each sent the pairs once.
    expect(ports.reduce((sum, port) => sum + port.blocks, 0)).toBe(5)
    expect(ports.every((port) => port.received[0] === 'graph')).toBe(true)
    expect(pooled.progress.at(-1)).toMatchObject({ stage: 'shuffles', workers: 3 })
  })

  it('shuffles alone when the copies of the pairs would pass the budget', async () => {
    const ports = [new FakeShufflePort(), new FakeShufflePort()]
    const run = harness(ports).run({ ...REQUEST, shufflePairBudget: 10 })
    await run.outcome

    expect(ports.every((port) => port.received.length === 0)).toBe(true)
    expect(run.progress.at(-1)).toMatchObject({ stage: 'shuffles', workers: 1 })
  })

  it("gives a failed worker's block to the others", async () => {
    const ports = [new FakeShufflePort(), new FakeShufflePort()]
    const worker = harness(ports)
    const alone = resultOf(await harness().run(REQUEST).outcome)
    const run = worker.run(REQUEST)
    worker.handle({ type: 'helper-failed', helper: 0 })
    const result = resultOf(await run.outcome)

    expect(Array.from(result.zScore)).toEqual(Array.from(alone.zScore))
  })

  it('shows the exact values first, and alone with no shuffles', async () => {
    const run = harness().run(REQUEST)
    const result = resultOf(await run.outcome)

    expect(run.previews).toHaveLength(1)
    const preview = resultOf(run.previews[0] ?? (await run.outcome))
    expect(preview.basis).toBe('exact')
    expect(Array.from(preview.observed)).toEqual(Array.from(result.observed))
    // The shuffles' mean is near the exact expectation.
    preview.expected.forEach((expected, cell) => {
      const sd = preview.deviation[cell] ?? 0
      expect(Math.abs((result.expected[cell] ?? 0) - expected)).toBeLessThan(
        (5 * sd) / Math.sqrt(45) + 1e-9,
      )
    })

    const exact = harness().run({ ...REQUEST, permutations: 0 })
    expect(resultOf(await exact.outcome)).toMatchObject({
      basis: 'exact',
      permutations: 0,
    })
    expect(exact.previews).toHaveLength(0)
  })

  it('has no exact values for a cell in several classes', async () => {
    const run = harness().run({
      ...REQUEST,
      classes: [...CLASSES, [IDS[1] ?? '']],
      permutations: 0,
    })
    const result = resultOf(await run.outcome)

    expect(result.basis).toBe('shuffles')
    expect(result.repeatedCells).toBe(1)
    expect(result.zScore.every(Number.isNaN)).toBe(true)
  })

  it('pairs cells by their edges', async () => {
    const centres = resultOf(await harness().run({ ...REQUEST, permutations: 0 }).outcome)
    const edges = resultOf(
      await harness().run({ ...REQUEST, permutations: 0, measure: 'edges' }).outcome,
    )

    expect(edges.measure).toBe('edges')
    expect(edges.pairs).toBeGreaterThan(centres.pairs)
  })

  it('tells its shuffle workers to stop when a run is cancelled', async () => {
    const ports = [new FakeShufflePort(), new FakeShufflePort()]
    const worker = harness(ports)
    const run = worker.run({ ...REQUEST, permutations: 1_000 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    worker.handle({ type: 'cancel', id: run.id })

    expect(ports.every((port) => port.received.includes('cancel'))).toBe(true)
  })
})
