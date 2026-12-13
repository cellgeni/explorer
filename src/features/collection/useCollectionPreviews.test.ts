import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseDatasetCollection } from '../../datasets/datasetCollection'
import type { CollectionPreviewLoaders } from './collectionPreviewData'
import type { PreviewImageChannelsRequest } from './collectionPreviewImage'
import { CollectionPreviewStore } from './collectionPreviewStore'
import {
  PREVIEW_IMAGE_CHANNELS_SETTLE_MS,
  PREVIEW_RESUME_DELAY_MS,
  useCollectionPreviewStore,
  usePreviewHold,
} from './useCollectionPreviews'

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

describe('useCollectionPreviewStore', () => {
  const collection = parseDatasetCollection(
    { version: 1, datasets: [{ dataset: 'a.zarr' }] },
    'https://example.test/c.json',
  )
  const loaders = {
    detectSpatialDataset: vi.fn(() => new Promise(() => {})),
  } as unknown as CollectionPreviewLoaders
  const channels = (enabled: boolean): PreviewImageChannelsRequest => ({
    main: [{ name: 'DAPI', enabled, color: [0, 0, 255], window: { lo: 0, hi: 1 } }],
    contrast: 'own',
  })

  it('gives a new store the main view’s channels at once, and changes once they settle', async () => {
    vi.useFakeTimers()
    const given = vi.spyOn(CollectionPreviewStore.prototype, 'setImageChannels')
    const first = channels(true)
    const { rerender } = renderHook(
      ({ imageChannels }: { imageChannels: PreviewImageChannelsRequest }) =>
        useCollectionPreviewStore({
          collection,
          openUrl: null,
          imageChannels,
          loaders,
          genes: [],
          scoreMode: 'sum',
          annotationGroupId: null,
          metadataTrackId: null,
          openTrack: null,
          paused: true,
        }),
      { initialProps: { imageChannels: first } },
    )
    expect(given.mock.calls).toEqual([[first]])

    // A window dragged: only where it stops is taken.
    rerender({ imageChannels: channels(false) })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_IMAGE_CHANNELS_SETTLE_MS - 1)
    })
    const last = channels(true)
    rerender({ imageChannels: last })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_IMAGE_CHANNELS_SETTLE_MS)
    })
    expect(given.mock.calls).toEqual([[first], [last]])
    given.mockRestore()
  })
})
