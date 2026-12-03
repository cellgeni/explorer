import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { memoryStorage } from '../../test/memoryStorage'
import { forgetS3Sources, resolveS3Address } from '../../utils/s3Address'
import {
  clearRecentDatasets,
  MAX_RECENT_DATASETS,
  readRecentDatasets,
  recentDatasetEntry,
  RECENT_DATASETS_KEY,
  useRecentDatasets,
  withoutRecentDataset,
  withRecentDataset,
  writeRecentDatasets,
  type RecentDataset,
} from './recentDatasets'

function dataset(index: number): RecentDataset {
  return { url: `https://example.test/run-${index}`, name: `run-${index}` }
}

describe('recent S3 datasets', () => {
  afterEach(() => {
    forgetS3Sources()
  })

  it('keeps the S3 address and the settings it was read with, not the HTTPS address', () => {
    const custom = resolveS3Address('s3://gbmspace/run/', {
      endpoint: 'https://cog.sanger.ac.uk',
      style: 'virtual',
    })
    const amazon = resolveS3Address('s3://bucket/a.h5ad')

    expect(
      recentDatasetEntry({ url: custom.url, name: 'run', reader: 'xenium' }),
    ).toEqual({
      url: 's3://gbmspace/run/',
      name: 'run',
      reader: 'xenium',
      s3: { endpoint: 'https://cog.sanger.ac.uk', style: 'virtual' },
    })
    expect(recentDatasetEntry({ url: amazon.url, name: 'a' })).toEqual({
      url: 's3://bucket/a.h5ad',
      name: 'a',
    })
  })

  it('reads stored S3 entries back, and drops malformed settings', () => {
    const storage = memoryStorage()
    storage.setItem(
      RECENT_DATASETS_KEY,
      JSON.stringify([
        {
          url: 's3://a/x',
          name: 'x',
          s3: { endpoint: 'https://s3.example.test', style: 'path' },
        },
        { url: 's3://b/y', name: 'y', s3: { style: 'sideways' } },
      ]),
    )

    expect(readRecentDatasets(storage)).toEqual([
      {
        url: 's3://a/x',
        name: 'x',
        s3: { endpoint: 'https://s3.example.test', style: 'path' },
      },
    ])
  })
})

describe('recent datasets', () => {
  it('puts the newest first, once, and keeps eight', () => {
    let recent: readonly RecentDataset[] = []
    for (let index = 1; index <= 10; index += 1) {
      recent = withRecentDataset(recent, dataset(index))
    }

    expect(recent).toHaveLength(MAX_RECENT_DATASETS)
    expect(recent.map((entry) => entry.name)).toEqual([
      'run-10',
      'run-9',
      'run-8',
      'run-7',
      'run-6',
      'run-5',
      'run-4',
      'run-3',
    ])

    recent = withRecentDataset(recent, { ...dataset(5), name: 'Renamed run 5' })
    expect(recent.map((entry) => entry.name).slice(0, 3)).toEqual([
      'Renamed run 5',
      'run-10',
      'run-9',
    ])
    expect(recent).toHaveLength(MAX_RECENT_DATASETS)
    expect(withoutRecentDataset(recent, dataset(10).url)).toHaveLength(7)
  })

  it('reads only well-formed entries, and survives storage that refuses', () => {
    const storage = memoryStorage()
    storage.setItem(
      RECENT_DATASETS_KEY,
      JSON.stringify([dataset(1), { url: '' }, { name: 'no url' }, 'run', dataset(2)]),
    )
    expect(readRecentDatasets(storage)).toEqual([dataset(1), dataset(2)])

    storage.setItem(RECENT_DATASETS_KEY, '{oops')
    expect(readRecentDatasets(storage)).toEqual([])
    expect(readRecentDatasets(null)).toEqual([])

    const refusing = {
      getItem: () => {
        throw new DOMException('Denied', 'SecurityError')
      },
      setItem: () => {
        throw new DOMException('Full', 'QuotaExceededError')
      },
    }
    expect(readRecentDatasets(refusing)).toEqual([])
    expect(() => {
      writeRecentDatasets(refusing, [dataset(1)])
    }).not.toThrow()
  })

  it('remembers datasets in storage', () => {
    const storage = memoryStorage()
    const { result, unmount } = renderHook(() => useRecentDatasets(storage))

    act(() => {
      result.current.add({ ...dataset(1), platform: 'xenium' })
      result.current.add(dataset(2))
    })
    expect(result.current.recent.map((entry) => entry.name)).toEqual(['run-2', 'run-1'])
    const { add } = result.current
    act(() => {
      result.current.add(dataset(2))
    })
    // Adding the newest again changes nothing.
    expect(result.current.add).toBe(add)
    unmount()

    const reopened = renderHook(() => useRecentDatasets(storage))
    expect(reopened.result.current.recent).toEqual([
      dataset(2),
      { ...dataset(1), platform: 'xenium' },
    ])

    act(() => {
      reopened.result.current.remove(dataset(2).url)
    })
    expect(readRecentDatasets(storage)).toEqual([{ ...dataset(1), platform: 'xenium' }])
  })

  it('keeps the reader a dataset was opened with, and moves it up when it changes', () => {
    const storage = memoryStorage()
    const { result } = renderHook(() => useRecentDatasets(storage))

    act(() => {
      result.current.add({ ...dataset(1), platform: 'h5ad', reader: 'h5ad' })
      result.current.add({ ...dataset(1), platform: 'h5ad' })
    })
    expect(readRecentDatasets(storage)).toEqual([{ ...dataset(1), platform: 'h5ad' }])

    act(() => {
      result.current.add({ ...dataset(1), platform: 'h5ad', reader: 'h5ad' })
    })
    expect(readRecentDatasets(storage)).toEqual([
      { ...dataset(1), platform: 'h5ad', reader: 'h5ad' },
    ])
    // A stored reader that is not a string is not an entry.
    storage.setItem(RECENT_DATASETS_KEY, JSON.stringify([{ ...dataset(2), reader: 7 }]))
    expect(readRecentDatasets(storage)).toEqual([])
  })

  it('keeps no signature or token from an address (EXP-026)', () => {
    const storage = memoryStorage()
    const { result } = renderHook(() => useRecentDatasets(storage))
    const presigned =
      'https://bucket.s3.amazonaws.com/run.h5ad?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20261120&X-Amz-Signature=abc123#cell=7'

    act(() => {
      result.current.add({ url: presigned, name: 'run', platform: 'h5ad' })
    })

    expect(storage.getItem(RECENT_DATASETS_KEY)).not.toMatch(
      /Signature|Credential|abc123/,
    )
    expect(result.current.recent).toEqual([
      {
        url: 'https://bucket.s3.amazonaws.com/run.h5ad#cell=7',
        name: 'run',
        platform: 'h5ad',
        signed: true,
      },
    ])
    expect(
      [
        'https://storage.googleapis.com/b/run.zarr?X-Goog-Signature=1&X-Goog-Date=2',
        'https://acct.blob.core.windows.net/c/run.h5ad?sv=2024&se=2026&sig=abc',
        'https://data.example.org/run.h5ad?token=abc',
      ].map((url) => recentDatasetEntry({ url, name: 'run' }).url),
    ).toEqual([
      'https://storage.googleapis.com/b/run.zarr',
      'https://acct.blob.core.windows.net/c/run.h5ad',
      'https://data.example.org/run.h5ad',
    ])
    // Other query strings are part of the address and stay.
    const zenodo = {
      url: 'https://zenodo.org/records/1/files/run.h5ad?download=1',
      name: 'run',
    }
    expect(recentDatasetEntry(zenodo)).toBe(zenodo)
  })

  // The presigned entry had replaced the one that reopens the dataset
  // (EXP-234).
  it('keeps the openable entry when the dataset is opened again by a signed address', () => {
    const storage = memoryStorage()
    const { result } = renderHook(() => useRecentDatasets(storage))
    const url = 'https://bucket.s3.amazonaws.com/run.h5ad'

    act(() => {
      result.current.add({ url, name: 'run', platform: 'h5ad' })
    })
    act(() => {
      result.current.add({
        url: `${url}?X-Amz-Signature=abc`,
        name: 'run 2',
        platform: 'h5ad',
      })
    })
    act(() => {
      result.current.add({ url: '/data/local.h5ad?token=abc', name: 'local' })
    })

    expect(result.current.recent).toEqual([
      { url: '/data/local.h5ad', name: 'local', signed: true },
      { url, name: 'run 2', platform: 'h5ad' },
    ])
  })

  it('takes off an entry another tab removed when its × is pressed (EXP-329)', () => {
    const storage = memoryStorage()
    writeRecentDatasets(storage, [dataset(1), dataset(2)])
    const { result } = renderHook(() => useRecentDatasets(storage))

    // The other tab removes run-1; this one still lists it.
    writeRecentDatasets(storage, [dataset(2)])
    act(() => {
      result.current.remove(dataset(1).url)
    })

    expect(result.current.recent).toEqual([dataset(2)])
    expect(readRecentDatasets(storage)).toEqual([dataset(2)])
  })

  it('clears a signature saved before EXP-026 from the list and storage (EXP-329)', () => {
    const storage = memoryStorage()
    const signed =
      'https://bucket.s3.amazonaws.com/run.h5ad?X-Amz-Credential=AKIA%2F20261110&X-Amz-Signature=abc123'
    storage.setItem(
      RECENT_DATASETS_KEY,
      JSON.stringify([
        { url: signed, name: 'run.h5ad', platform: 'h5ad' },
        dataset(1),
        // The same dataset by its plain address: one entry, still openable.
        { url: 'https://bucket.s3.amazonaws.com/run.h5ad', name: 'run' },
      ]),
    )

    const { result } = renderHook(() => useRecentDatasets(storage))

    expect(result.current.recent).toEqual([
      {
        url: 'https://bucket.s3.amazonaws.com/run.h5ad',
        name: 'run.h5ad',
        platform: 'h5ad',
      },
      dataset(1),
    ])
    // Written back once the app runs, before any other change.
    expect(storage.getItem(RECENT_DATASETS_KEY)).not.toMatch(
      /Signature|Credential|abc123/,
    )
    expect(readRecentDatasets(storage)).toEqual(result.current.recent)
  })

  it('keeps the list for the page when storage refuses', () => {
    const refusing = memoryStorage()
    refusing.getItem = () => {
      throw new DOMException('Denied', 'SecurityError')
    }
    const { result } = renderHook(() => useRecentDatasets(refusing))

    act(() => {
      result.current.add(dataset(1))
      result.current.add(dataset(2))
    })
    expect(result.current.recent.map((entry) => entry.name)).toEqual(['run-2', 'run-1'])
  })

  it('deletes only its own key, and empties the lists that are showing', () => {
    const storage = memoryStorage()
    storage.setItem('other-project.recent', '["kept"]')
    const first = renderHook(() => useRecentDatasets(storage))
    const second = renderHook(() => useRecentDatasets(storage))
    act(() => {
      first.result.current.add(dataset(1))
    })
    act(() => {
      second.result.current.add(dataset(2))
    })
    expect(readRecentDatasets(storage)).toHaveLength(2)

    act(() => {
      clearRecentDatasets(storage)
    })

    expect(storage.getItem(RECENT_DATASETS_KEY)).toBeNull()
    expect(storage.getItem('other-project.recent')).toBe('["kept"]')
    expect(first.result.current.recent).toEqual([])
    expect(second.result.current.recent).toEqual([])

    act(() => {
      first.result.current.add(dataset(3))
    })
    expect(readRecentDatasets(storage).map((entry) => entry.name)).toEqual(['run-3'])
  })

  it('clears the page list when there is no storage, and survives refusing storage', () => {
    const { result } = renderHook(() => useRecentDatasets(null))
    act(() => {
      result.current.add(dataset(1))
    })
    expect(result.current.recent).toHaveLength(1)

    const refusing = memoryStorage()
    refusing.removeItem = () => {
      throw new DOMException('Denied', 'SecurityError')
    }
    act(() => {
      clearRecentDatasets(refusing)
    })

    expect(result.current.recent).toEqual([])
  })
})
