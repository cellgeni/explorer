import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { memoryStorage } from '../../test/memoryStorage'
import {
  clearSingleKeyShortcuts,
  getSingleKeyShortcuts,
  readSingleKeyShortcuts,
  setSingleKeyShortcuts,
  setSingleKeyShortcutsStorage,
  SINGLE_KEY_SHORTCUTS_KEY,
  useSingleKeyShortcuts,
} from './singleKeyShortcuts'

describe('the single-key shortcuts setting', () => {
  let storage: Storage

  beforeEach(() => {
    storage = memoryStorage()
    setSingleKeyShortcutsStorage(storage)
  })

  afterEach(() => {
    setSingleKeyShortcutsStorage()
  })

  it('is on unless the choice to turn them off was saved', () => {
    expect(readSingleKeyShortcuts(storage)).toBe(true)
    expect(readSingleKeyShortcuts(null)).toBe(true)
    expect(getSingleKeyShortcuts()).toBe(true)

    storage.setItem(SINGLE_KEY_SHORTCUTS_KEY, 'false')
    expect(readSingleKeyShortcuts(storage)).toBe(false)
    storage.setItem(SINGLE_KEY_SHORTCUTS_KEY, 'true')
    expect(readSingleKeyShortcuts(storage)).toBe(true)
  })

  it('is remembered in the browser under one key', () => {
    setSingleKeyShortcuts(false)
    expect(storage.getItem(SINGLE_KEY_SHORTCUTS_KEY)).toBe('false')
    expect(storage.length).toBe(1)

    // A later visit reads it again.
    setSingleKeyShortcutsStorage(storage)
    expect(getSingleKeyShortcuts()).toBe(false)

    setSingleKeyShortcuts(true)
    expect(storage.getItem(SINGLE_KEY_SHORTCUTS_KEY)).toBe('true')
  })

  it('updates the components that read it, as it changes', () => {
    const { result } = renderHook(() => useSingleKeyShortcuts())
    expect(result.current).toBe(true)

    act(() => {
      setSingleKeyShortcuts(false)
    })
    expect(result.current).toBe(false)

    act(() => {
      setSingleKeyShortcuts(true)
    })
    expect(result.current).toBe(true)
  })

  it('goes back to on and forgets the choice when cleared, leaving other keys', () => {
    storage.setItem('other-project.theme', 'dark')
    const { result } = renderHook(() => useSingleKeyShortcuts())
    act(() => {
      setSingleKeyShortcuts(false)
    })

    act(() => {
      clearSingleKeyShortcuts()
    })

    expect(result.current).toBe(true)
    expect(storage.getItem(SINGLE_KEY_SHORTCUTS_KEY)).toBeNull()
    expect(storage.getItem('other-project.theme')).toBe('dark')
  })

  it('follows a change made in another tab', () => {
    // jsdom's storage events take a real Storage.
    const shared = window.sessionStorage
    shared.removeItem(SINGLE_KEY_SHORTCUTS_KEY)
    setSingleKeyShortcutsStorage(shared)
    const { result } = renderHook(() => useSingleKeyShortcuts())
    expect(result.current).toBe(true)
    const heard = (init: StorageEventInit) => {
      window.dispatchEvent(new StorageEvent('storage', init))
    }

    act(() => {
      shared.setItem(SINGLE_KEY_SHORTCUTS_KEY, 'false')
      heard({ key: SINGLE_KEY_SHORTCUTS_KEY, storageArea: shared })
    })
    expect(result.current).toBe(false)

    // Another key, or another storage, changes nothing.
    act(() => {
      shared.setItem(SINGLE_KEY_SHORTCUTS_KEY, 'true')
      heard({ key: 'other', storageArea: shared })
      heard({ key: SINGLE_KEY_SHORTCUTS_KEY, storageArea: null })
    })
    expect(result.current).toBe(false)

    // Storage cleared elsewhere.
    act(() => {
      heard({ key: null, storageArea: shared })
    })
    expect(result.current).toBe(true)
    shared.removeItem(SINGLE_KEY_SHORTCUTS_KEY)
  })

  it('lasts for the page where storage is missing or refuses', () => {
    const refusing = memoryStorage()
    refusing.getItem = () => {
      throw new DOMException('Denied', 'SecurityError')
    }
    refusing.setItem = () => {
      throw new DOMException('Full', 'QuotaExceededError')
    }
    refusing.removeItem = () => {
      throw new DOMException('Denied', 'SecurityError')
    }

    for (const unavailable of [refusing, null]) {
      setSingleKeyShortcutsStorage(unavailable)
      expect(getSingleKeyShortcuts()).toBe(true)
      setSingleKeyShortcuts(false)
      expect(getSingleKeyShortcuts()).toBe(false)
      clearSingleKeyShortcuts()
      expect(getSingleKeyShortcuts()).toBe(true)
    }
  })
})
