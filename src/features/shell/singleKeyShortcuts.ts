import { useSyncExternalStore } from 'react'

// Whether the single-key shortcuts work: the tool letters, F, \ and ? (WCAG
// 2.1.4, Character Key Shortcuts). On by default; Settings turns them off,
// and the choice is kept in this browser's localStorage under one key. The
// keys that need Ctrl or Cmd, and those the focused view takes (arrows, +, -,
// Home, Enter), are not single-key shortcuts and are not affected.

export const SINGLE_KEY_SHORTCUTS_KEY = 'explorer.singleKeyShortcuts'

// For tests: where the choice is kept.
let storageSource: () => Storage | null = defaultStorage
// Null until read, so a page reads storage once and the hook's snapshot is
// stable. Storage can be missing or refuse, which only means the choice lasts
// as long as the page.
let current: boolean | null = null
const listeners = new Set<() => void>()

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

// On unless the viewer turned them off.
export function readSingleKeyShortcuts(
  storage: Pick<Storage, 'getItem'> | null = storageSource(),
): boolean {
  try {
    return storage?.getItem(SINGLE_KEY_SHORTCUTS_KEY) !== 'false'
  } catch {
    return true
  }
}

export function getSingleKeyShortcuts(): boolean {
  current ??= readSingleKeyShortcuts()
  return current
}

export function setSingleKeyShortcuts(on: boolean): void {
  current = on
  try {
    storageSource()?.setItem(SINGLE_KEY_SHORTCUTS_KEY, on ? 'true' : 'false')
  } catch {
    // The choice lasts as long as the page.
  }
  notify()
}

// Back to the default, on, and forgets the choice, for Clear Saved Data.
export function clearSingleKeyShortcuts(
  storage: Pick<Storage, 'removeItem'> | null = storageSource(),
): void {
  current = true
  try {
    storage?.removeItem(SINGLE_KEY_SHORTCUTS_KEY)
  } catch {
    // Nothing to clear.
  }
  notify()
}

// For tests: keeps the choice in `storage` (only in memory, for null; the
// browser's, for none) and reads it again.
export function setSingleKeyShortcutsStorage(storage?: Storage | null): void {
  storageSource = storage === undefined ? defaultStorage : () => storage
  current = null
  notify()
}

function notify(): void {
  for (const listener of listeners) listener()
}

// Another tab changed the choice, or cleared its storage.
function handleStorageEvent(event: StorageEvent): void {
  if (event.storageArea !== storageSource()) return
  if (event.key !== null && event.key !== SINGLE_KEY_SHORTCUTS_KEY) return
  current = null
  notify()
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorageEvent)
  }
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorageEvent)
    }
  }
}

// Whether the single-key shortcuts are on, updating as Settings changes it.
export function useSingleKeyShortcuts(): boolean {
  return useSyncExternalStore(subscribe, getSingleKeyShortcuts, () => true)
}
