import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { memoryStorage } from '../../test/memoryStorage'
import type {
  PythonWorkerRequest,
  PythonWorkerResponse,
} from '../../workers/pythonMessages'
import { PythonConsole } from '../python/PythonConsole'
import { clearPythonHistory, writeKeepPythonHistory } from '../python/pythonHistory'
import { PythonSession, type PythonWorkerLike } from '../python/pythonSession'

// What the console keeps of its inputs when saved data is cleared, or when the
// history is turned off (S5): it holds the history in memory, and must not
// write it back with the next input.

class FakeWorker implements PythonWorkerLike {
  onmessage: ((event: MessageEvent<PythonWorkerResponse>) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  readonly sent: PythonWorkerRequest[] = []

  postMessage(message: PythonWorkerRequest): void {
    this.sent.push(message)
  }

  terminate(): void {}

  emit(message: PythonWorkerResponse): void {
    act(() => {
      this.onmessage?.({ data: message } as MessageEvent<PythonWorkerResponse>)
    })
  }
}

// CodeMirror measures text; jsdom has no layout.
function stubTextLayout() {
  Object.assign(Range.prototype, {
    getClientRects: () => [] as unknown as DOMRectList,
    getBoundingClientRect: () => new DOMRect(),
  })
}

async function runInput(worker: FakeWorker, code: string) {
  const input = screen.getByRole('textbox', { name: 'Python input' })
  const view = EditorView.findFromDOM(input)
  if (view === null) throw new Error('No editor')
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } })
  })
  const before = worker.sent.filter((message) => message.type === 'run').length
  fireEvent.click(screen.getByRole('button', { name: 'Run' }))
  await waitFor(() => {
    expect(worker.sent.filter((message) => message.type === 'run')).toHaveLength(
      before + 1,
    )
  })
  const run = worker.sent.filter((message) => message.type === 'run').at(-1)
  if (run?.type !== 'run') throw new Error('No run sent')
  worker.emit({ type: 'started', id: run.id })
  worker.emit({ type: 'done', id: run.id, status: 'ok', display: null, error: null })
  await waitFor(() => {
    expect(view.state.doc.toString()).toBe('')
  })
}

function storedHistory(): unknown {
  return JSON.parse(localStorage.getItem('explorer.python.history') ?? 'null')
}

describe('the Python console history and saved data', () => {
  beforeAll(() => {
    stubTextLayout()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function setup() {
    vi.stubGlobal('localStorage', memoryStorage())
    const workers: FakeWorker[] = []
    const session = new PythonSession({
      createWorker: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
      indexUrl: '/pyodide/',
      data: { answer: async () => ({ value: null }) },
      supported: true,
    })
    render(
      <PythonConsole
        model={{ session, picking: false, onPickingChange: vi.fn(), pickedPoint: null }}
      />,
    )
    const worker = workers[0]
    if (worker === undefined) throw new Error('Python did not start')
    worker.emit({ type: 'ready', pythonVersion: '3.14.2' })
    return worker
  }

  it('keeps inputs for the next visit by default', async () => {
    const worker = setup()

    await runInput(worker, 'len(cells)')

    expect(storedHistory()).toEqual(['len(cells)'])
  })

  it('does not write cleared inputs back with the next one', async () => {
    const worker = setup()
    await runInput(worker, 'first = 1')
    expect(storedHistory()).toEqual(['first = 1'])

    clearPythonHistory()
    expect(storedHistory()).toBeNull()
    await runInput(worker, 'second = 2')

    expect(storedHistory()).toEqual(['second = 2'])
  })

  it('stores nothing once keeping is turned off', async () => {
    const worker = setup()
    await runInput(worker, 'first = 1')
    writeKeepPythonHistory(false)
    clearPythonHistory()

    await runInput(worker, 'second = 2')

    expect(storedHistory()).toBeNull()
  })
})
