import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PREVIEW_RESUME_DELAY_MS, usePreviewHold } from './useCollectionPreviews'

type Tasks = readonly { readonly id: string }[]

const DATASET: Tasks = [{ id: 'dataset' }]
const IMAGE: Tasks = [{ id: 'morphology' }]
const GENES: Tasks = [{ id: 'gene-expression' }]
const NOTHING: Tasks = []

afterEach(() => {
  vi.useRealTimers()
})

describe('usePreviewHold', () => {
  it('holds previews while the open dataset loads, and a moment after', async () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(
      ({ tasks }: { tasks: Tasks }) => usePreviewHold(tasks),
      { initialProps: { tasks: DATASET } },
    )
    expect(result.current).toBe(true)

    // The dataset is ready; its genes start loading within the moment.
    rerender({ tasks: NOTHING })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_RESUME_DELAY_MS - 1)
    })
    expect(result.current).toBe(true)
    rerender({ tasks: GENES })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_RESUME_DELAY_MS)
    })
    expect(result.current).toBe(true)

    rerender({ tasks: NOTHING })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_RESUME_DELAY_MS)
    })
    expect(result.current).toBe(false)

    // A later load of the open dataset's image holds them again.
    rerender({ tasks: IMAGE })
    expect(result.current).toBe(true)
  })

  it('lets previews read beside other work, such as a cell’s details', async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => usePreviewHold([{ id: 'cell-details' }]))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_RESUME_DELAY_MS)
    })
    expect(result.current).toBe(false)
  })
})
