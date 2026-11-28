import { describe, expect, it, vi } from 'vitest'
import { memoryStorage } from '../../test/memoryStorage'
import {
  addPythonHistory,
  clearPythonHistory,
  KEEP_PYTHON_HISTORY_KEY,
  onPythonHistoryCleared,
  readKeepPythonHistory,
  readPythonHistory,
  stepPythonHistory,
  writeKeepPythonHistory,
  type PythonHistoryStorage,
} from './pythonHistory'

describe('the Python console history', () => {
  it('keeps inputs across visits, without repeats or blanks', () => {
    const storage = memoryStorage()
    let history = readPythonHistory(storage)
    expect(history).toEqual([])
    history = addPythonHistory(history, 'len(cells)', storage)
    history = addPythonHistory(history, 'len(cells)', storage)
    history = addPythonHistory(history, '   ', storage)
    expect(addPythonHistory(history, 'cells.x', storage)).toEqual([
      'len(cells)',
      'cells.x',
    ])
    expect(readPythonHistory(storage)).toEqual(['len(cells)', 'cells.x'])
  })

  it('lasts for the page where storage refuses, and ignores what is not a list', () => {
    const refusing: PythonHistoryStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(readPythonHistory(refusing)).toEqual([])
    expect(addPythonHistory([], 'x = 1', refusing)).toEqual(['x = 1'])

    const storage = memoryStorage()
    storage.setItem('explorer.python.history', '{"not": "a list"}')
    expect(readPythonHistory(storage)).toEqual([])
  })

  it('walks back and forward, keeping the input being written', () => {
    const history = ['a', 'b']
    const start = { index: 2, draft: '' }
    const back = stepPythonHistory(history, start, 'draft', -1)
    expect(back?.text).toBe('b')
    const further = stepPythonHistory(history, back!.cursor, 'b', -1)
    expect(further?.text).toBe('a')
    expect(stepPythonHistory(history, further!.cursor, 'a', -1)).toBeNull()
    const forward = stepPythonHistory(history, further!.cursor, 'a', 1)
    const draft = stepPythonHistory(history, forward!.cursor, 'b', 1)
    expect(draft?.text).toBe('draft')
    expect(stepPythonHistory(history, draft!.cursor, 'draft', 1)).toBeNull()
  })

  it('keeps the history unless the choice not to is saved', () => {
    const storage = memoryStorage()
    expect(readKeepPythonHistory(storage)).toBe(true)
    expect(readKeepPythonHistory(null)).toBe(true)

    writeKeepPythonHistory(false, storage)
    expect(storage.getItem(KEEP_PYTHON_HISTORY_KEY)).toBe('false')
    expect(readKeepPythonHistory(storage)).toBe(false)

    // Inputs still walk back for the page, but nothing is stored.
    expect(addPythonHistory([], 'x = 1', storage)).toEqual(['x = 1'])
    expect(storage.getItem('explorer.python.history')).toBeNull()

    writeKeepPythonHistory(true, storage)
    expect(readKeepPythonHistory(storage)).toBe(true)
    addPythonHistory([], 'x = 2', storage)
    expect(readPythonHistory(storage)).toEqual(['x = 2'])
  })

  it('reads no stored history while keeping is off', () => {
    const storage = memoryStorage()
    storage.setItem('explorer.python.history', '["old"]')
    writeKeepPythonHistory(false, storage)

    expect(readPythonHistory(storage)).toEqual([])
  })

  it('deletes only its own key and tells the consoles that hold it', () => {
    const storage = memoryStorage()
    addPythonHistory([], 'cells.x', storage)
    storage.setItem('other-project.history', 'kept')
    const cleared = vi.fn()
    const stop = onPythonHistoryCleared(cleared)

    clearPythonHistory(storage)

    expect(cleared).toHaveBeenCalledTimes(1)
    expect(readPythonHistory(storage)).toEqual([])
    expect(storage.getItem('explorer.python.history')).toBeNull()
    expect(storage.getItem('other-project.history')).toBe('kept')

    stop()
    clearPythonHistory(storage)
    expect(cleared).toHaveBeenCalledTimes(1)
  })

  it('survives storage that refuses to delete or to say', () => {
    const refusing = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      removeItem: () => {
        throw new Error('SecurityError')
      },
    }

    expect(readKeepPythonHistory(refusing)).toBe(true)
    expect(() => {
      clearPythonHistory(refusing)
    }).not.toThrow()
  })
})
