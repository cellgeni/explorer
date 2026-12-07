import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  FOLDER_STORE_CHECKS_AT_ONCE,
  useFolderStoreChecks,
  type ZarrStoreCheck,
} from './folderStoreChecks'

const folder = (name: string) => `https://bucket.test/runs/${name}/`

// Checks that wait until answered, by address.
function heldChecks() {
  const pending = new Map<string, (isStore: boolean) => void>()
  const check = vi.fn<ZarrStoreCheck>(
    (url) =>
      new Promise((resolve) => {
        pending.set(url, resolve)
      }),
  )
  const answer = async (url: string, isStore: boolean) => {
    await act(async () => {
      pending.get(url)?.(isStore)
      pending.delete(url)
      await Promise.resolve()
    })
  }

  return { check, answer }
}

describe('useFolderStoreChecks', () => {
  it('asks about folders in view, a few at a time, and keeps the stores', async () => {
    const { check, answer } = heldChecks()
    const { result } = renderHook(() => useFolderStoreChecks(check))
    const names = ['a.sdata', 'b', 'c.sdata', 'd']

    act(() => {
      for (const name of names) result.current.setVisible(folder(name), true)
    })

    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(FOLDER_STORE_CHECKS_AT_ONCE)
    })
    expect(check.mock.calls.map(([url]) => url)).toEqual([folder('a.sdata'), folder('b')])

    await answer(folder('a.sdata'), true)
    await answer(folder('b'), false)
    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(4)
    })
    await answer(folder('c.sdata'), true)
    await answer(folder('d'), false)

    expect([...result.current.stores]).toEqual([folder('a.sdata'), folder('c.sdata')])

    // Seen again, nothing is asked twice.
    act(() => {
      for (const name of names) result.current.setVisible(folder(name), false)
      for (const name of names) result.current.setVisible(folder(name), true)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(check).toHaveBeenCalledTimes(4)
  })

  it('skips a folder that left the view before its turn until it is seen again', async () => {
    const { check, answer } = heldChecks()
    const { result } = renderHook(() => useFolderStoreChecks(check))

    act(() => {
      result.current.setVisible(folder('a'), true)
      result.current.setVisible(folder('b'), true)
      result.current.setVisible(folder('c'), true)
      result.current.setVisible(folder('c'), false)
    })
    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(2)
    })

    await answer(folder('a'), false)
    await answer(folder('b'), false)
    expect(check).toHaveBeenCalledTimes(2)

    act(() => {
      result.current.setVisible(folder('c'), true)
    })
    await waitFor(() => {
      expect(check).toHaveBeenLastCalledWith(folder('c'))
    })
    await answer(folder('c'), true)
    expect(result.current.stores.has(folder('c'))).toBe(true)
  })

  it('takes a failed check for no store', async () => {
    const check = vi.fn<ZarrStoreCheck>(() => Promise.reject(new Error('offline')))
    const { result } = renderHook(() => useFolderStoreChecks(check))

    act(() => {
      result.current.setVisible(folder('a'), true)
    })
    await waitFor(() => {
      expect(check).toHaveBeenCalledTimes(1)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.stores.size).toBe(0)
  })
})
