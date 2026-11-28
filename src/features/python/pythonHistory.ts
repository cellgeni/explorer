// The Python console's inputs, newest last, kept in localStorage across
// visits (plan 29-D11). Storage can be missing or refuse a write, as in a
// private window; the history then lasts as long as the page. Settings can
// turn the keeping off, and Clear Saved Data empties it.

const KEY = 'explorer.python.history'
// 'false' once the viewer chose not to keep the history; kept by default.
export const KEEP_PYTHON_HISTORY_KEY = 'explorer.python.keepHistory'
const MAX_ENTRIES = 200

export interface PythonHistoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

// Whether the inputs are kept for later visits: unless the viewer turned it
// off.
export function readKeepPythonHistory(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(KEEP_PYTHON_HISTORY_KEY) !== 'false'
  } catch {
    return true
  }
}

export function writeKeepPythonHistory(
  keep: boolean,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(KEEP_PYTHON_HISTORY_KEY, keep ? 'true' : 'false')
  } catch {
    // The choice lasts as long as the page.
  }
}

// Told when the stored history is deleted, so a console that holds it in
// memory forgets it too, instead of writing it back with its next input.
const clearedListeners = new Set<() => void>()

export function onPythonHistoryCleared(listener: () => void): () => void {
  clearedListeners.add(listener)
  return () => {
    clearedListeners.delete(listener)
  }
}

export function clearPythonHistory(
  storage: Pick<Storage, 'removeItem'> | null = defaultStorage(),
): void {
  try {
    storage?.removeItem(KEY)
  } catch {
    // Nothing to clear.
  }
  for (const listener of clearedListeners) listener()
}

export function readPythonHistory(
  storage: PythonHistoryStorage | null = defaultStorage(),
): readonly string[] {
  try {
    if (!readKeepPythonHistory(storage)) return []
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '[]')
    return Array.isArray(parsed)
      ? parsed
          .filter((entry): entry is string => typeof entry === 'string')
          .slice(-MAX_ENTRIES)
      : []
  } catch {
    return []
  }
}

// The history with `input` added, unless it repeats the last entry.
export function addPythonHistory(
  history: readonly string[],
  input: string,
  storage: PythonHistoryStorage | null = defaultStorage(),
): readonly string[] {
  if (input.trim() === '' || history.at(-1) === input) return history
  const next = [...history, input].slice(-MAX_ENTRIES)
  try {
    if (readKeepPythonHistory(storage)) storage?.setItem(KEY, JSON.stringify(next))
  } catch {
    // Kept for the page only.
  }
  return next
}

// Walks the history from the prompt: `index` is the entry shown, or
// `history.length` for the input being written, kept as `draft`.
export interface PythonHistoryCursor {
  readonly index: number
  readonly draft: string
}

export function stepPythonHistory(
  history: readonly string[],
  cursor: PythonHistoryCursor,
  current: string,
  direction: -1 | 1,
): { readonly cursor: PythonHistoryCursor; readonly text: string } | null {
  const index = cursor.index + direction
  if (index < 0 || index > history.length) return null
  const draft = cursor.index === history.length ? current : cursor.draft
  return {
    cursor: { index, draft },
    text: index === history.length ? draft : (history[index] ?? ''),
  }
}
