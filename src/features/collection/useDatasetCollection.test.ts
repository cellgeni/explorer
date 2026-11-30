import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDatasetCollection } from '../../datasets/datasetCollection'
import { useDatasetCollection } from './useDatasetCollection'

const COLLECTION_URL = 'https://example.test/injury/collection.json'
const COLLECTION = parseDatasetCollection(
  {
    version: 1,
    name: 'Injury time course',
    datasets: [
      { dataset: 'sham-a.zarr', name: 'Sham A' },
      { dataset: 'sham b.zarr', name: 'Sham B' },
    ],
  },
  COLLECTION_URL,
)

const OTHER_URL = 'https://example.test/other/collection.json'
const OTHER = parseDatasetCollection(
  {
    version: 1,
    name: 'Other',
    datasets: [{ dataset: 'first.zarr' }, { dataset: 'second.zarr' }],
  },
  OTHER_URL,
)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// A link with collection= and no dataset=, whose collection is read slowly.
function renderReading(onOpenDataset = vi.fn()) {
  const pending = deferred<typeof COLLECTION>()
  const view = renderHook(
    ({ loadedDatasetUrl }: { loadedDatasetUrl: string | null }) =>
      useDatasetCollection({
        initialUrl: COLLECTION_URL,
        linkOpensDataset: false,
        loadCollection: () => pending.promise,
        loadedDatasetUrl,
        onOpenDataset,
      }),
    { initialProps: { loadedDatasetUrl: null as string | null } },
  )
  const arrive = async () => {
    await act(async () => {
      pending.resolve(COLLECTION)
      await pending.promise
    })
  }
  return { ...view, arrive, onOpenDataset }
}

describe('useDatasetCollection', () => {
  it('opens the first dataset once the collection is read', async () => {
    const { result, arrive, onOpenDataset } = renderReading()

    await arrive()

    expect(result.current.state.status).toBe('ready')
    expect(onOpenDataset).toHaveBeenCalledWith(
      'https://example.test/injury/sham-a.zarr',
      expect.anything(),
    )
  })

  // The first entry opened over a dataset the user opened while the
  // collection was read (EXP-244).
  it('keeps a dataset opened while the collection is read', async () => {
    const outside = renderReading()
    outside.rerender({ loadedDatasetUrl: 'https://example.test/elsewhere.zarr' })
    await outside.arrive()

    expect(outside.onOpenDataset).not.toHaveBeenCalled()
    expect(outside.result.current.state.status).toBe('idle')

    const inside = renderReading()
    inside.rerender({ loadedDatasetUrl: 'https://example.test/injury/sham%20b.zarr' })
    await inside.arrive()

    expect(inside.onOpenDataset).not.toHaveBeenCalled()
    expect(inside.result.current.state.status).toBe('ready')
  })

  // Another spelling of an entry's address counted as outside the
  // collection and closed it (EXP-244).
  it.each([
    'https://example.test/injury/sham b.zarr',
    'https://EXAMPLE.test/injury/sham-a.zarr/',
  ])('keeps the collection open for %s', async (spelling) => {
    const { result, rerender } = renderHook(
      ({ loadedDatasetUrl }: { loadedDatasetUrl: string | null }) =>
        useDatasetCollection({
          initialUrl: COLLECTION_URL,
          linkOpensDataset: true,
          loadCollection: async () => COLLECTION,
          loadedDatasetUrl,
          onOpenDataset: vi.fn(),
        }),
      { initialProps: { loadedDatasetUrl: null as string | null } },
    )
    await act(async () => {})

    rerender({ loadedDatasetUrl: spelling })
    expect(result.current.state.status).toBe('ready')
  })

  describe('open', () => {
    const reads = new Map<string, ReturnType<typeof deferred<typeof COLLECTION>>>()
    const signals = new Map<string, AbortSignal | undefined>()
    const loadCollection = vi.fn(
      (url: string, options?: { readonly signal?: AbortSignal }) => {
        const read = deferred<typeof COLLECTION>()
        reads.set(url, read)
        signals.set(url, options?.signal)
        return read.promise
      },
    )

    function renderOpen({
      initialUrl,
      linkOpensDataset = false,
    }: { initialUrl?: string; linkOpensDataset?: boolean } = {}) {
      const onOpenDataset = vi.fn()
      const view = renderHook(
        ({ loadedDatasetUrl }: { loadedDatasetUrl: string | null }) =>
          useDatasetCollection({
            initialUrl,
            linkOpensDataset,
            loadCollection,
            loadedDatasetUrl,
            onOpenDataset,
          }),
        { initialProps: { loadedDatasetUrl: null as string | null } },
      )
      const arrive = async (url: string, collection: typeof COLLECTION) => {
        await act(async () => {
          const read = reads.get(url)
          if (read === undefined) throw new Error(`No read of ${url}.`)
          read.resolve(collection)
          await read.promise
        })
      }
      return { ...view, arrive, onOpenDataset }
    }

    beforeEach(() => {
      reads.clear()
      signals.clear()
      loadCollection.mockClear()
    })

    it('reads a collection and opens its first dataset, with none open', async () => {
      const { result, arrive, onOpenDataset } = renderOpen()
      expect(result.current.state.status).toBe('idle')

      act(() => {
        result.current.open(`  ${OTHER_URL} `)
      })
      expect(result.current.state).toEqual({ status: 'loading', url: OTHER_URL })
      expect(loadCollection).toHaveBeenCalledExactlyOnceWith(OTHER_URL, expect.anything())

      await arrive(OTHER_URL, OTHER)

      expect(result.current.state).toMatchObject({ status: 'ready', url: OTHER_URL })
      expect(onOpenDataset).toHaveBeenCalledExactlyOnceWith(
        'https://example.test/other/first.zarr',
        expect.anything(),
      )
    })

    it('replaces the collection that is open, and opens its first dataset', async () => {
      const { result, rerender, arrive, onOpenDataset } = renderOpen({
        initialUrl: COLLECTION_URL,
      })
      await arrive(COLLECTION_URL, COLLECTION)
      rerender({ loadedDatasetUrl: 'https://example.test/injury/sham-a.zarr' })
      expect(result.current.state).toMatchObject({ status: 'ready', url: COLLECTION_URL })
      onOpenDataset.mockClear()

      act(() => {
        result.current.open(OTHER_URL)
      })
      // The bar reads the new one at once, not the old.
      expect(result.current.state).toEqual({ status: 'loading', url: OTHER_URL })

      await arrive(OTHER_URL, OTHER)

      expect(result.current.state).toMatchObject({ status: 'ready', url: OTHER_URL })
      expect(onOpenDataset).toHaveBeenCalledExactlyOnceWith(
        'https://example.test/other/first.zarr',
        expect.anything(),
      )

      // The dataset that was open stays until the first one shown replaces
      // it; one of the new collection then keeps it open.
      rerender({ loadedDatasetUrl: 'https://example.test/other/first.zarr' })
      expect(result.current.state.status).toBe('ready')
    })

    it('opens the first dataset though the link named a dataset', async () => {
      const { result, arrive, onOpenDataset } = renderOpen({
        initialUrl: COLLECTION_URL,
        linkOpensDataset: true,
      })
      await arrive(COLLECTION_URL, COLLECTION)
      expect(onOpenDataset).not.toHaveBeenCalled()

      act(() => {
        result.current.open(OTHER_URL)
      })
      await arrive(OTHER_URL, OTHER)

      expect(onOpenDataset).toHaveBeenCalledExactlyOnceWith(
        'https://example.test/other/first.zarr',
        expect.anything(),
      )
    })

    it('drops the read of a collection still loading, and opens only the new one', async () => {
      const { result, arrive, onOpenDataset } = renderOpen({
        initialUrl: COLLECTION_URL,
      })
      const firstSignal = signals.get(COLLECTION_URL)
      expect(firstSignal?.aborted).toBe(false)

      act(() => {
        result.current.open(OTHER_URL)
      })
      expect(firstSignal?.aborted).toBe(true)

      // The old read finishing late changes nothing.
      await arrive(COLLECTION_URL, COLLECTION)
      expect(result.current.state).toEqual({ status: 'loading', url: OTHER_URL })
      expect(onOpenDataset).not.toHaveBeenCalled()

      await arrive(OTHER_URL, OTHER)
      expect(result.current.state).toMatchObject({ status: 'ready', url: OTHER_URL })
      expect(onOpenDataset).toHaveBeenCalledExactlyOnceWith(
        'https://example.test/other/first.zarr',
        expect.anything(),
      )
    })

    it('ignores a dataset opened while the collection before it was read', async () => {
      const { result, rerender, arrive, onOpenDataset } = renderOpen({
        initialUrl: COLLECTION_URL,
      })
      // The user opens a dataset outside it while it is read.
      rerender({ loadedDatasetUrl: 'https://example.test/elsewhere.zarr' })

      act(() => {
        result.current.open(OTHER_URL)
      })
      await arrive(OTHER_URL, OTHER)

      expect(result.current.state).toMatchObject({ status: 'ready', url: OTHER_URL })
      expect(onOpenDataset).toHaveBeenCalledExactlyOnceWith(
        'https://example.test/other/first.zarr',
        expect.anything(),
      )
    })

    it('shows why a collection could not be read, and reads it again', async () => {
      const { result, arrive } = renderOpen()

      act(() => {
        result.current.open(OTHER_URL)
      })
      await act(async () => {
        reads.get(OTHER_URL)?.reject(new Error('HTTP 404'))
        await reads.get(OTHER_URL)?.promise.catch(() => undefined)
      })
      expect(result.current.state).toEqual({
        status: 'error',
        url: OTHER_URL,
        message: 'HTTP 404',
      })

      act(() => {
        result.current.open(OTHER_URL)
      })
      expect(result.current.state).toEqual({ status: 'loading', url: OTHER_URL })
      expect(loadCollection).toHaveBeenCalledTimes(2)
      await arrive(OTHER_URL, OTHER)
      expect(result.current.state.status).toBe('ready')
    })

    it('leaves the state as it was for an empty address', () => {
      const { result } = renderOpen()

      act(() => {
        result.current.open('   ')
      })

      expect(result.current.state.status).toBe('idle')
      expect(loadCollection).not.toHaveBeenCalled()
    })
  })
})
