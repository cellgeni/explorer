import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memoryStorage } from '../../test/memoryStorage'
import {
  addPythonHistory,
  KEEP_PYTHON_HISTORY_KEY,
  readPythonHistory,
} from '../python/pythonHistory'
import {
  readRecentDatasets,
  writeRecentDatasets,
  useRecentDatasets,
} from '../start/recentDatasets'
import { SavedDataSettings } from './SavedDataSettings'
import {
  setSingleKeyShortcuts,
  setSingleKeyShortcutsStorage,
  useSingleKeyShortcuts,
} from './singleKeyShortcuts'
import { SAVED_DATA_CLEARED_MESSAGE, type SavedDataTargets } from './savedDataModel'

function setup() {
  const local = memoryStorage()
  const clearByteRanges = vi.fn(() => Promise.resolve())
  const targets: SavedDataTargets = { local, session: memoryStorage(), clearByteRanges }
  writeRecentDatasets(local, [{ url: 'https://example.invalid/run', name: 'run' }])
  addPythonHistory([], 'cells.x', local)
  local.setItem('other-project.theme', 'dark')
  render(<SavedDataSettings targets={targets} />)
  return { local, clearByteRanges }
}

describe('SavedDataSettings', () => {
  afterEach(() => {
    setSingleKeyShortcutsStorage()
  })

  it('asks before it deletes, and Cancel keeps everything', () => {
    const { local, clearByteRanges } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Clear Saved Data' }))
    expect(screen.getByText(/Delete what this app saved in this browser\?/)).toBeVisible()
    expect(screen.getByText(/Other sites' data is kept\./)).toBeVisible()
    expect(readRecentDatasets(local)).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: 'Clear Saved Data' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    expect(readRecentDatasets(local)).toHaveLength(1)
    expect(readPythonHistory(local)).toEqual(['cells.x'])
    expect(clearByteRanges).not.toHaveBeenCalled()
  })

  it('clears the saved data on Clear and says so in a status', async () => {
    const { local, clearByteRanges } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Clear Saved Data' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      await Promise.resolve()
    })

    expect(screen.getByRole('status')).toHaveTextContent(SAVED_DATA_CLEARED_MESSAGE)
    expect(screen.getByRole('button', { name: 'Clear Saved Data' })).toBeVisible()
    expect(readRecentDatasets(local)).toEqual([])
    expect(readPythonHistory(local)).toEqual([])
    expect(clearByteRanges).toHaveBeenCalledOnce()
    expect(local.getItem('other-project.theme')).toBe('dark')
  })

  it('empties the recent datasets shown on this page', async () => {
    const local = memoryStorage()
    writeRecentDatasets(local, [{ url: 'https://example.invalid/run', name: 'run' }])
    const targets: SavedDataTargets = {
      local,
      session: null,
      clearByteRanges: () => Promise.resolve(),
    }
    const { result } = renderHook(() => useRecentDatasets(local))
    expect(result.current.recent.map((entry) => entry.name)).toEqual(['run'])
    render(<SavedDataSettings targets={targets} />)

    fireEvent.click(screen.getByRole('button', { name: 'Clear Saved Data' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      await Promise.resolve()
    })

    expect(result.current.recent).toEqual([])
  })

  it('keeps the single-key shortcuts off through a clear, and says so', async () => {
    const local = memoryStorage()
    setSingleKeyShortcutsStorage(local)
    const { result } = renderHook(() => useSingleKeyShortcuts())
    act(() => {
      setSingleKeyShortcuts(false)
    })
    render(
      <SavedDataSettings
        targets={{ local, session: null, clearByteRanges: () => Promise.resolve() }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Clear Saved Data' }))
    expect(
      screen.getByText(/single-key shortcut switches stay as they are/),
    ).toBeVisible()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      await Promise.resolve()
    })

    expect(result.current).toBe(false)
  })

  it('stops keeping the Python history, and forgets it, when turned off', () => {
    const { local } = setup()
    const keep = screen.getByRole('switch', { name: 'Keep Python history' })
    expect(keep).toBeChecked()

    fireEvent.click(keep)

    expect(keep).not.toBeChecked()
    expect(local.getItem(KEEP_PYTHON_HISTORY_KEY)).toBe('false')
    expect(readPythonHistory(local)).toEqual([])
    expect(addPythonHistory([], 'next', local)).toEqual(['next'])
    expect(readPythonHistory(local)).toEqual([])

    fireEvent.click(keep)

    expect(local.getItem(KEEP_PYTHON_HISTORY_KEY)).toBe('true')
    expect(addPythonHistory([], 'kept', local)).toEqual(['kept'])
    expect(readPythonHistory(local)).toEqual(['kept'])
  })

  it('starts with the history off when the choice was saved', () => {
    const local = memoryStorage()
    local.setItem(KEEP_PYTHON_HISTORY_KEY, 'false')
    render(
      <SavedDataSettings
        targets={{ local, session: null, clearByteRanges: () => Promise.resolve() }}
      />,
    )

    expect(
      within(document.body).getByRole('switch', { name: 'Keep Python history' }),
    ).not.toBeChecked()
  })
})
