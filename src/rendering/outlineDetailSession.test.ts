import { describe, expect, it } from 'vitest'
import { outlineDetailHandler } from '../workers/outlineDetailCore'
import type {
  OutlineDetailWorkerRequest,
  OutlineDetailWorkerResponse,
} from '../workers/outlineDetailMessages'
import {
  simplifiedOutlineRings,
  type OutlineRings,
  type OutlineRingsWithTriangles,
} from './outlineDetail'
import {
  createOutlineDetailSession,
  type OutlineDetailWorkerLike,
} from './outlineDetailSession'

// A worker that runs the real handler, answering on a later task as a worker
// would; `fail` makes it error as a crashed worker does.
class FakeOutlineDetailWorker implements OutlineDetailWorkerLike {
  onmessage: ((event: MessageEvent<OutlineDetailWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly messages: OutlineDetailWorkerRequest['type'][] = []
  readonly answerTransfers: number[] = []
  terminated = false
  private readonly handle = outlineDetailHandler((response, transfer) => {
    this.answerTransfers.push(transfer.length)
    const sent = structuredClone(response, { transfer })
    setTimeout(() => {
      this.onmessage?.({ data: sent } as MessageEvent<OutlineDetailWorkerResponse>)
    }, 0)
  })

  postMessage(message: OutlineDetailWorkerRequest, transfer: Transferable[] = []): void {
    this.messages.push(message.type)
    this.handle(structuredClone(message, { transfer }))
  }

  terminate(): void {
    this.terminated = true
  }

  fail(): void {
    this.onerror?.({ preventDefault: () => undefined } as ErrorEvent)
  }
}

// Two closed 12-corner circles.
function rings(): OutlineRings {
  const positions: number[] = []
  const startIndices = [0]

  for (const cx of [0, 40]) {
    for (let corner = 0; corner <= 12; corner += 1) {
      const angle = ((corner % 12) / 12) * Math.PI * 2
      positions.push(cx + 10 * Math.cos(angle), 10 * Math.sin(angle), 0)
    }
    startIndices.push(positions.length / 3)
  }

  return {
    positions: Float32Array.from(positions),
    startIndices: Uint32Array.from(startIndices),
  }
}

// One outline of a 12-corner circle with a smaller one cut out of it.
function ringsWithHole(): OutlineRings {
  const circle = (radius: number) =>
    Array.from({ length: 13 }, (_, corner) => {
      const angle = ((corner % 12) / 12) * Math.PI * 2
      return [radius * Math.cos(angle), radius * Math.sin(angle), 0]
    })
  const positions = [...circle(10), ...circle(4)].flat()

  return {
    positions: Float32Array.from(positions),
    startIndices: Uint32Array.of(0, 13, 26),
    groups: { ringStarts: Uint32Array.of(0, 2), holes: Uint8Array.of(0, 1) },
  }
}

// jsdom's structuredClone makes typed arrays of another realm, so answers
// are compared by value.
function plain(rings: OutlineRingsWithTriangles) {
  return {
    positions: [...rings.positions],
    startIndices: [...rings.startIndices],
    indices: [...rings.indices],
  }
}

describe('outline detail session', () => {
  it('sends a set once and only a tolerance for each later level', async () => {
    const worker = new FakeOutlineDetailWorker()
    const session = createOutlineDetailSession(() => worker)
    const set = rings()

    const coarse = await session.simplify(set, 2)
    const fine = await session.simplify(set, 0.1)

    expect(worker.messages).toEqual(['rings', 'simplify', 'simplify'])
    expect(plain(coarse)).toEqual(plain(simplifiedOutlineRings(set, 2)))
    expect(plain(fine)).toEqual(plain(simplifiedOutlineRings(set, 0.1)))
    // Positions, ring starts and triangles are transferred back.
    expect(worker.answerTransfers).toEqual([3, 3])
    // The set itself is copied, so it is still drawn here.
    expect(set.positions.length).toBe(78)
  })

  it('sends the groups of a set with holes, so the worker cuts them clear', async () => {
    const worker = new FakeOutlineDetailWorker()
    const session = createOutlineDetailSession(() => worker)
    const set = ringsWithHole()
    const answer = await session.simplify(set, 0.1)
    const cutAsOneRing = simplifiedOutlineRings(
      { positions: set.positions, startIndices: set.startIndices },
      0.1,
    )

    expect(plain(answer)).toEqual(plain(simplifiedOutlineRings(set, 0.1)))
    // Cut as two rings alone, the hole would be filled, with other triangles.
    expect(answer.indices.length).not.toBe(cutAsOneRing.indices.length)
    // The set's own buffers are copied, not taken.
    expect(set.groups?.holes).toEqual(Uint8Array.of(0, 1))
    expect(set.groups?.ringStarts).toEqual(Uint32Array.of(0, 2))
  })

  it('sends a released set again', async () => {
    const worker = new FakeOutlineDetailWorker()
    const session = createOutlineDetailSession(() => worker)
    const set = rings()

    await session.simplify(set, 2)
    session.release(set)
    await session.simplify(set, 2)

    expect(worker.messages).toEqual(['rings', 'simplify', 'release', 'rings', 'simplify'])
  })

  it('answers on this thread once the worker fails', async () => {
    const worker = new FakeOutlineDetailWorker()
    const session = createOutlineDetailSession(() => worker)
    const set = rings()
    const pending = session.simplify(set, 2)
    worker.fail()

    expect(plain(await pending)).toEqual(plain(simplifiedOutlineRings(set, 2)))
    expect(plain(await session.simplify(set, 1))).toEqual(
      plain(simplifiedOutlineRings(set, 1)),
    )
    expect(worker.terminated).toBe(true)
    expect(worker.messages).toEqual(['rings', 'simplify'])
  })

  it('answers on this thread without a Worker', async () => {
    const session = createOutlineDetailSession(null)
    const set = rings()

    await expect(session.simplify(set, 2)).resolves.toEqual(
      simplifiedOutlineRings(set, 2),
    )
  })

  it('rejects requests once disposed', async () => {
    const worker = new FakeOutlineDetailWorker()
    const session = createOutlineDetailSession(() => worker)
    const pending = session.simplify(rings(), 2)
    session.dispose()

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await expect(session.simplify(rings(), 2)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('errors for a set the worker no longer holds', () => {
    const responses: OutlineDetailWorkerResponse[] = []
    const handle = outlineDetailHandler((response) => {
      responses.push(response)
    })

    handle({ type: 'simplify', id: 4, key: 9, tolerance: 1 })

    expect(responses).toEqual([{ type: 'error', id: 4, error: 'Outlines released.' }])
  })
})
