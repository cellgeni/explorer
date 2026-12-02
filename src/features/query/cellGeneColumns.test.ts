import { describe, expect, it, vi } from 'vitest'
import type { GeneValuesRead, GeneValuesSource } from '../../data/geneValues'
import { GeneColumnLoads } from './cellGeneColumns'

const URL_A = 'https://example.test/a.h5ad'
const URL_B = 'https://example.test/b.h5ad'

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function source(reads: Promise<readonly GeneValuesRead[]>) {
  return {
    geneValuesRowIds: vi.fn(async () => ['c1', 'c2']),
    estimateGeneValuesRead: vi.fn(async () => ({ kind: 'read', bytes: 0 }) as const),
    geneValues: vi.fn(
      async (_genes: readonly string[], options?: { signal?: AbortSignal }) => {
        const values = await reads
        options?.signal?.throwIfAborted()
        return values
      },
    ),
  } satisfies GeneValuesSource
}

function settled() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

const CD3E: GeneValuesRead = {
  gene: 'CD3E',
  rows: Uint32Array.from([1]),
  values: Float32Array.from([2]),
}

describe('gene column reads (plan 35-D3)', () => {
  it("reads each gene once, with the matrix's cells once", async () => {
    const opened = source(Promise.resolve([CD3E]))
    const openSource = vi.fn(async () => opened)
    const loads = new GeneColumnLoads(
      () => ({ openSource, log: () => undefined }),
      () => undefined,
    )
    loads.setDataset(URL_A)
    loads.start(['CD3E'])
    loads.start(['CD3E'])
    await settled()

    expect(loads.snapshot().genes.get('CD3E')).toEqual({ status: 'ready', values: CD3E })
    expect(loads.snapshot().rows).toEqual({ status: 'ready', rowIds: ['c1', 'c2'] })
    expect(opened.geneValues).toHaveBeenCalledTimes(1)
    expect(opened.geneValuesRowIds).toHaveBeenCalledTimes(1)
    expect(openSource).toHaveBeenCalledTimes(1)
  })

  it('stops reads in flight for another dataset, and starts it empty', async () => {
    const pending = deferred<readonly GeneValuesRead[]>()
    const opened = source(pending.promise)
    const loads = new GeneColumnLoads(
      () => ({ openSource: async () => opened, log: () => undefined }),
      () => undefined,
    )
    loads.setDataset(URL_A)
    loads.start(['CD3E'])
    await settled()
    loads.setDataset(URL_B)
    pending.resolve([CD3E])
    await settled()

    expect(loads.snapshot()).toEqual({
      url: URL_B,
      matrix: '/X',
      rows: null,
      genes: new Map(),
    })
    expect(opened.geneValues.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('reads another matrix afresh, naming it in the read', async () => {
    const opened = source(Promise.resolve([CD3E]))
    const loads = new GeneColumnLoads(
      () => ({ openSource: async () => opened, log: () => undefined }),
      () => undefined,
    )
    loads.setDataset(URL_A)
    loads.start(['CD3E'])
    await settled()
    loads.setDataset(URL_A, '/layers/counts')
    expect(loads.snapshot().genes.size).toBe(0)
    loads.start(['CD3E'])
    await settled()

    expect(opened.geneValues).toHaveBeenCalledTimes(2)
    expect(opened.geneValues.mock.calls[1]?.[1]).toMatchObject({
      matrix: '/layers/counts',
    })
    expect(loads.snapshot().genes.get('CD3E')?.status).toBe('ready')
  })

  it('forgets a failed read nothing needs, so needing it again reads it again', async () => {
    const opened = source(Promise.resolve([{ gene: 'CD3E', error: 'Broken column' }]))
    const loads = new GeneColumnLoads(
      () => ({ openSource: async () => opened, log: () => undefined }),
      () => undefined,
    )
    loads.setDataset(URL_A)
    loads.start(['CD3E'])
    await settled()
    expect(loads.snapshot().genes.get('CD3E')).toEqual({
      status: 'error',
      message: 'Broken column',
    })

    loads.retain(['CD3E'])
    loads.start(['CD3E'])
    expect(opened.geneValues).toHaveBeenCalledTimes(1)
    loads.retain([])
    loads.start(['CD3E'])
    await settled()
    expect(opened.geneValues).toHaveBeenCalledTimes(2)
  })
})
