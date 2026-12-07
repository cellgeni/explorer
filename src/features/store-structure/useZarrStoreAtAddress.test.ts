import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  useZarrStoreAtAddress,
  ZARR_STORE_PROBE_DELAY_MS,
  type ZarrStoreProbe,
} from './useZarrStoreAtAddress'

const STORE = 'https://bucket.test/SE_ISS/mouse.sdata'

afterEach(() => {
  vi.useRealTimers()
})

function probeOf(stores: readonly string[]) {
  return vi.fn<ZarrStoreProbe>((url) => Promise.resolve(stores.includes(url)))
}

async function settle(milliseconds = ZARR_STORE_PROBE_DELAY_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds)
  })
}

describe('useZarrStoreAtAddress', () => {
  it('asks the host once the address stays the same, and keeps the answer', async () => {
    vi.useFakeTimers()
    const probe = probeOf([STORE])
    const { result, rerender } = renderHook(
      ({ value }) => useZarrStoreAtAddress(value, probe),
      { initialProps: { value: 'https://bucket.test/SE_ISS/mouse.sd' } },
    )

    await settle(ZARR_STORE_PROBE_DELAY_MS - 100)
    rerender({ value: ` ${STORE}#view=0,0,0,1 ` })
    await settle(ZARR_STORE_PROBE_DELAY_MS - 1)
    expect(probe).not.toHaveBeenCalled()
    expect(result.current).toBe(false)

    await settle(1)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe).toHaveBeenCalledWith(STORE, { signal: expect.any(AbortSignal) })
    expect(result.current).toBe(true)

    // Another address shows no store until it is answered; back at the store,
    // the answer is kept.
    rerender({ value: 'https://bucket.test/xenium/outs/' })
    expect(result.current).toBe(false)
    await settle()
    expect(result.current).toBe(false)
    rerender({ value: STORE })
    expect(result.current).toBe(true)
    await settle()
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('does not ask about stores and files known by name, or addresses off the web', async () => {
    vi.useFakeTimers()
    const probe = probeOf([])
    const { rerender } = renderHook(({ value }) => useZarrStoreAtAddress(value, probe), {
      initialProps: { value: '' },
    })

    for (const value of [
      'https://bucket.test/sample.zarr',
      'https://bucket.test/sample.zarr.zip',
      'https://bucket.test/repo.icechunk/',
      'https://bucket.test/cells.parquet',
      'https://bucket.test/sample.h5ad',
      'https://bucket.test/image.ome.tif',
      'https://bucket.test/collection.json',
      'https://bucket.test/outs.tar.gz',
      's3://bucket/mouse.sdata',
      'not an address',
    ]) {
      rerender({ value })
      await settle()
    }

    expect(probe).not.toHaveBeenCalled()
  })

  it('drops the answer to an address the field has left', async () => {
    vi.useFakeTimers()
    let answer: (isStore: boolean) => void = () => undefined
    const probe = vi.fn<ZarrStoreProbe>(
      () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    )
    const { result, rerender } = renderHook(
      ({ value }) => useZarrStoreAtAddress(value, probe),
      { initialProps: { value: STORE } },
    )

    await settle()
    const [, options] = probe.mock.calls[0] ?? []
    rerender({ value: '' })
    expect(options?.signal?.aborted).toBe(true)

    await act(async () => {
      answer(true)
      await Promise.resolve()
    })
    rerender({ value: STORE })
    expect(result.current).toBe(false)
    await settle()
    expect(probe).toHaveBeenCalledTimes(2)
  })
})
