import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DataAccessNotes,
  DatasetDiagnosticsPanel,
  ErrorSummary,
  LoadingIndicator,
  type LoadingTaskSummary,
} from './AppStatusPanels'
import type { DatasetDiagnosticCheck } from '../data/datasetDiagnostics'
import { fetchWithRetry, noteFetchRetry } from '../data/fetchRetry'
import type { MemoryReport } from '../data/memoryTelemetry'
import { clearMissingZarrChunks, recordMissingZarrChunk } from '../zarr/zarrMissingChunks'

const TASKS: readonly LoadingTaskSummary[] = [
  { id: 'dataset', label: 'Loading dataset', detail: 'output', cancellable: true },
  { id: 'gene-panel', label: 'Loading gene panel' },
  { id: 'boundaries', label: 'Loading cell boundaries' },
  { id: 'annotation-sets', label: 'Loading annotation sets' },
  { id: 'morphology', label: 'Loading image' },
  {
    id: 'transcript-overlay',
    label: 'Loading transcripts',
    cancellable: true,
    progress: 0.999,
  },
  { id: 'roi-genes', label: 'Querying ROI genes', cancellable: true },
]

describe('LoadingIndicator', () => {
  it('offers Cancel for cancellable tasks, named after the task (15.3-D)', () => {
    const onCancel = vi.fn()
    render(<LoadingIndicator tasks={TASKS} onCancel={onCancel} />)

    const list = screen.getByRole('status', { name: 'Active loading tasks' })
    expect(
      within(list)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Cancel loading dataset',
      'Cancel loading transcripts',
      'Cancel querying ROI genes',
    ])
    expect(
      screen.getByRole('button', { name: 'Cancel loading dataset' }),
    ).toHaveAttribute('title', 'Cancel loading dataset')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel querying ROI genes' }))
    expect(onCancel).toHaveBeenCalledWith('roi-genes')
  })

  it('keeps cancellable tasks out of "+n more"', () => {
    render(<LoadingIndicator tasks={TASKS} onCancel={vi.fn()} />)

    const more = screen.getByRole('list', { name: 'Additional loading tasks' })
    expect(within(more).getByText('Loading transcripts')).toBeInTheDocument()
    expect(within(more).getByText('Querying ROI genes')).toBeInTheDocument()
    expect(within(more).queryByText('Loading image')).not.toBeInTheDocument()
    expect(within(more).getByText('+1 more')).toBeInTheDocument()
  })

  it('shows a whole percentage where the task knows its progress', () => {
    render(<LoadingIndicator tasks={TASKS} onCancel={vi.fn()} />)

    expect(screen.getByText('99%')).toBeInTheDocument()
    expect(screen.getByText('99%')).toHaveAttribute('aria-hidden', 'true')
  })

  // a11y-ui review ISS-084: the live region's text changes with each
  // quarter, not at every percent, so it is not read out every few steps.
  it('says the progress in quarters to the live region', () => {
    const spoken = () => {
      const copy = screen
        .getByRole('status', { name: 'Active loading tasks' })
        .cloneNode(true) as HTMLElement
      for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove()
      return copy.textContent
    }
    const task = (progress: number) => [{ id: 'shot', label: 'Screenshot', progress }]
    const { rerender } = render(<LoadingIndicator tasks={task(0.02)} />)
    const start = spoken()
    expect(start).toContain('0%')
    for (const progress of [0.05, 0.13, 0.24]) {
      rerender(<LoadingIndicator tasks={task(progress)} />)
      expect(spoken()).toBe(start)
    }
    rerender(<LoadingIndicator tasks={task(0.26)} />)
    expect(spoken()).toContain('25%')
    expect(screen.getByText('26%')).toBeInTheDocument()
  })

  it('has no Cancel buttons without a handler, and hides tasks as before', () => {
    render(<LoadingIndicator tasks={TASKS} />)

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText('+3 more')).toBeInTheDocument()
  })

  it("shows the first task's step under it, and its time from the first second, out of the live region", () => {
    vi.useFakeTimers()

    try {
      const [dataset, ...rest] = TASKS
      render(
        <LoadingIndicator
          tasks={[
            {
              ...dataset!,
              note: 'Opening Xenium dataset',
              startedAt: Date.now(),
            },
            ...rest,
          ]}
        />,
      )
      const list = screen.getByRole('status', { name: 'Active loading tasks' })

      expect(within(list).getByText('Opening Xenium dataset')).toHaveClass(
        'loading-task-note',
      )
      expect(list.querySelector('.loading-task-elapsed')).toBeNull()

      act(() => {
        vi.advanceTimersByTime(1_000)
      })
      expect(within(list).getByText('1 s')).toHaveAttribute('aria-hidden', 'true')

      act(() => {
        vi.advanceTimersByTime(124_000)
      })
      expect(within(list).getByText('2 min 5 s')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names a host a read has waited on for 10 s, leaving the seconds out of the live region', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()

    try {
      const read = fetchWithRetry(
        'https://data.example.org/cells.parquet',
        { signal: controller.signal },
        {
          fetcher: (_input, init) =>
            new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(init.signal?.reason)
              })
            }),
        },
      ).catch(() => null)
      render(<LoadingIndicator tasks={TASKS} />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12_000)
      })
      const notice = within(
        screen.getByRole('status', { name: 'Active loading tasks' }),
      ).getByText(/^Waiting for data\.example\.org/)

      expect(notice).toHaveTextContent('Waiting for data.example.org · no data for 12 s')
      expect(within(notice).getByText('· no data for 12 s')).toHaveAttribute(
        'aria-hidden',
        'true',
      )

      controller.abort()
      await act(async () => {
        await read
      })
      expect(screen.queryByText(/^Waiting for/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names a host the reads are trying again', async () => {
    await fetchWithRetry(
      'https://data.example.org/cells.parquet',
      {},
      { fetcher: async () => new Response('') },
    )
    render(<LoadingIndicator tasks={TASKS} />)

    act(() => {
      noteFetchRetry({
        url: 'https://data.example.org/cells.parquet',
        attempt: 2,
        attempts: 3,
        reason: 'HTTP 503',
        delayMs: 0,
      })
    })

    expect(
      within(screen.getByRole('status', { name: 'Active loading tasks' })).getByText(
        'Trying data.example.org again (attempt 2 of 3): HTTP 503',
      ),
    ).toHaveClass('loading-fetch-notice')
  })
})

describe('ErrorSummary', () => {
  it('offers Reload for an app updated under the tab, and diagnostics otherwise', () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    const onRunDiagnostics = vi.fn()
    const { rerender } = render(
      <ErrorSummary
        errors={[
          {
            source: 'Dataset overview',
            code: 'app-updated',
            title: 'The app was updated',
            message: 'Importing a module script failed.',
            action: 'The app was updated. Reload the page.',
          },
        ]}
        onRunDiagnostics={onRunDiagnostics}
      />,
    )

    expect(screen.queryByRole('button', { name: 'Run Diagnostics' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(reload).toHaveBeenCalledTimes(1)

    rerender(
      <ErrorSummary
        errors={[
          {
            source: 'Dataset overview',
            code: 'network',
            title: 'Network request failed',
            message: 'Failed to fetch',
            action: 'Check dataset URL, CORS, and network access.',
          },
        ]}
        onRunDiagnostics={onRunDiagnostics}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Run Diagnostics' })).toBeVisible()
    vi.unstubAllGlobals()
  })
})

describe('DataAccessNotes memory (O20)', () => {
  const REPORTS: readonly MemoryReport[] = [
    { name: 'Image tiles', entries: 120, workers: 0, bytes: 31_457_280 },
    { name: 'H5 files', entries: 2, workers: 2, bytes: 90_000_000 },
    { name: 'Image decoders', entries: 0, workers: 3, bytes: null },
    // Holds nothing, so it has no row.
    { name: 'Zip entries', entries: 0, workers: 0, bytes: 0 },
  ]

  function toggle(details: HTMLDetailsElement, open: boolean) {
    details.open = open
    fireEvent(details, new Event('toggle'))
  }

  it('reads what the caches hold only while open', async () => {
    vi.useFakeTimers()

    try {
      const read = vi.fn(() => Promise.resolve(REPORTS))
      const { container } = render(
        <DataAccessNotes
          matrixState={{ status: 'idle' }}
          notices={[]}
          readMemory={read}
        />,
      )
      const details = container.querySelector('details')
      if (details === null) throw new Error('missing details')

      expect(screen.getByText('Data access notes')).toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(read).not.toHaveBeenCalled()

      toggle(details, true)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(read).toHaveBeenCalledTimes(1)

      const table = screen.getByRole('table')
      expect(
        within(table)
          .getAllByRole('row')
          .map((row) => row.textContent),
      ).toEqual([
        'Held byMemoryItemsWorkers',
        'Image tiles31.5 MB1200',
        'H5 files90 MB22',
        'Image decoders—03',
      ])
      expect(
        screen.getByText(/Caches and workers hold 121 MB where measured, with 5 workers/),
      ).toBeInTheDocument()

      // Read again while open, and not after it closes.
      await act(() => vi.advanceTimersByTimeAsync(5_000))
      expect(read).toHaveBeenCalledTimes(2)
      toggle(details, false)
      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(read).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('DataAccessNotes missing Zarr chunks', () => {
  afterEach(() => {
    clearMissingZarrChunks()
  })

  it('lists chunks read as fill values with the notes', async () => {
    const memory = () => Promise.resolve([])
    render(
      <DataAccessNotes
        matrixState={{ status: 'idle' }}
        notices={[]}
        readMemory={memory}
      />,
    )
    expect(screen.getByText('Data access notes')).toBeInTheDocument()

    recordMissingZarrChunk({
      store: 'https://example.test/sample.sdata',
      key: 'tables/table/obs/_index/mask/c/0',
      status: 403,
    })

    // Counted on the closed notes once the list is announced.
    expect(await screen.findByText('Data access notes (1)')).toBeInTheDocument()
    const notices = screen.getByRole('status', { name: 'Fallback notices', hidden: true })
    expect(within(notices).getByText('Zarr chunks')).toBeInTheDocument()
    expect(
      within(notices).getByText(
        'https://example.test/sample.sdata: tables/table/obs/_index/mask/c/0',
      ),
    ).toBeInTheDocument()
  })
})

describe('DatasetDiagnosticsPanel', () => {
  const check = (
    id: string,
    status: 'pass' | 'warning' | 'fail',
    message: string,
  ): DatasetDiagnosticCheck => ({
    id,
    label: `Check ${id}`,
    url: 'https://example.test/run.h5ad',
    required: status === 'fail',
    status,
    message,
    durationMs: 1,
  })

  it('says why a check warned or failed, and gives the others on hover', () => {
    render(
      <DatasetDiagnosticsPanel
        state={{
          status: 'ready',
          url: 'https://example.test/run.h5ad',
          report: {
            baseUrl: 'https://example.test/run.h5ad',
            platform: 'h5ad',
            startedAt: '2026-11-30T00:00:00.000Z',
            completedAt: '2026-11-30T00:00:01.000Z',
            checks: [
              check('a', 'pass', 'Read the first chunk'),
              check('b', 'warning', 'Walked 60 range requests'),
              check('c', 'fail', '/X is missing.'),
            ],
          },
        }}
      />,
    )

    const checks = screen.getByRole('list', { name: 'Diagnostic checks' })

    expect(within(checks).getByText('Check a')).toHaveAttribute(
      'title',
      'Read the first chunk',
    )
    expect(within(checks).queryByText('Read the first chunk')).not.toBeInTheDocument()
    expect(within(checks).getByText('Walked 60 range requests')).toBeVisible()
    expect(within(checks).getByText('/X is missing.')).toBeVisible()
    expect(screen.getByText('1 failed, 1 warning')).toBeInTheDocument()
  })
})
