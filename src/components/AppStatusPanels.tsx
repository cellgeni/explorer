import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Disclosure } from './ui'
import { MemoryUsage } from './MemoryUsage'
import { fetchNotice, subscribeFetchNotice } from '../data/fetchNotice'
import type { MemoryReport } from '../data/memoryTelemetry'
import { focusAfterLoadControls } from '../features/app-shell/spatialViewFocus'
import { ReloadAppButton } from '../features/errors/ReloadAppButton'
import {
  missingZarrChunks,
  missingZarrChunksNotice,
  subscribeMissingZarrChunks,
} from '../zarr/zarrMissingChunks'
import {
  summarizeDatasetDiagnostics,
  type DatasetDiagnosticsReport,
} from '../data/datasetDiagnostics'

interface CellFeatureMatrixCompatibilityNoticeState {
  readonly status: string
  readonly hasCellMajorCsc?: boolean
}

interface StructuredLoadErrorSummary {
  readonly source: string
  readonly code: string
  readonly title: string
  readonly message: string
  readonly action: string
  readonly detail?: string
}

type DatasetDiagnosticsPanelState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly url: string }
  | {
      readonly status: 'ready'
      readonly url: string
      readonly report: DatasetDiagnosticsReport
    }
  | {
      readonly status: 'error'
      readonly url: string
      readonly error: { readonly title: string }
    }

export interface LoadingTaskSummary {
  readonly id: string
  readonly label: string
  readonly detail?: string
  readonly cancellable?: boolean
  // 0 to 1, where the task knows how far it has got.
  readonly progress?: number
  // What the task is doing, on a line of its own under the first task.
  readonly note?: string
  // When the task began, for the time it has taken.
  readonly startedAt?: number
}

const SECONDARY_LOADING_TASK_LIMIT = 3

interface ActivityLogEntry {
  readonly id: number
  readonly timestamp: number
  readonly message: string
}

interface FallbackNoticeEntry {
  readonly id: number
  readonly timestamp: number
  readonly source: string
  readonly message: string
  readonly action?: string
  readonly detail?: string
}

export function DownloadIcon() {
  return (
    <svg className="button-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 3v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 19h14" />
    </svg>
  )
}

function CellFeatureMatrixCompatibilityNotice({
  state,
}: {
  readonly state: CellFeatureMatrixCompatibilityNoticeState
}) {
  if (state.status !== 'ready' || state.hasCellMajorCsc) {
    return null
  }

  return (
    <section
      className="cell-feature-matrix-notice"
      role="status"
      aria-label="Cell-feature matrix warning"
    >
      <h4>Matrix Warning</h4>
      <p>
        <code>cell_feature_matrix.zarr.zip</code> is not in CSC format. Selected-gene
        reads may use the older feature-major Zarr layout; ROI gene stats will fall back
        to <code>cell_feature_matrix.h5</code>.
      </p>
    </section>
  )
}

export function ErrorSummary({
  errors,
  onRunDiagnostics,
}: {
  readonly errors: readonly StructuredLoadErrorSummary[]
  // Offered on a dataset load error, whose cause diagnostics can show.
  readonly onRunDiagnostics?: (() => void) | undefined
}) {
  if (errors.length === 0) {
    return null
  }

  return (
    <section className="error-summary" role="alert" aria-label="Load issues">
      <h4>Issues</h4>
      <ul>
        {errors.map((error) => (
          <li key={`${error.source}:${error.code}:${error.message}`}>
            <div className="error-summary-heading">
              <strong>{error.source}</strong>
              <span>{error.title}</span>
            </div>
            <p>{error.message}</p>
            <p>{error.action}</p>
            {error.detail === undefined ? null : <p>{error.detail}</p>}
            {error.code === 'app-updated' ? (
              <ReloadAppButton />
            ) : onRunDiagnostics !== undefined && error.source === 'Dataset overview' ? (
              <button
                type="button"
                className="secondary-action"
                title="Check each file the dataset needs and show what the host answered"
                onClick={onRunDiagnostics}
              >
                Run Diagnostics
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

function FallbackNoticeSummary({
  notices,
}: {
  readonly notices: readonly FallbackNoticeEntry[]
}) {
  if (notices.length === 0) {
    return null
  }

  return (
    <section
      className="fallback-summary"
      role="status"
      aria-label="Fallback notices"
      aria-live="polite"
    >
      <h4>Fallbacks</h4>
      <ol>
        {notices.map((notice) => (
          <li key={notice.id}>
            <div className="fallback-summary-heading">
              <strong>{notice.source}</strong>
              <time dateTime={new Date(notice.timestamp).toISOString()}>
                {formatDebugTimestamp(notice.timestamp)}
              </time>
            </div>
            <p>{notice.message}</p>
            {notice.action === undefined ? null : <p>{notice.action}</p>}
            {notice.detail === undefined ? null : <p>{notice.detail}</p>}
          </li>
        ))}
      </ol>
    </section>
  )
}

export function DatasetDiagnosticsPanel({
  state,
}: {
  readonly state: DatasetDiagnosticsPanelState
}) {
  if (state.status === 'idle') {
    return null
  }

  if (state.status === 'loading') {
    return (
      <section className="dataset-diagnostics-panel" aria-label="Dataset diagnostics">
        <h4>Diagnostics</h4>
        <p role="status">Running checks</p>
      </section>
    )
  }

  if (state.status === 'error') {
    return (
      <section className="dataset-diagnostics-panel" aria-label="Dataset diagnostics">
        <h4>Diagnostics</h4>
        <p>{state.error.title}</p>
      </section>
    )
  }

  return (
    <section className="dataset-diagnostics-panel" aria-label="Dataset diagnostics">
      <div className="dataset-diagnostics-heading">
        <h4>Diagnostics</h4>
        <span>{summarizeDatasetDiagnostics(state.report)}</span>
      </div>
      <ol tabIndex={0} aria-label="Diagnostic checks">
        {state.report.checks.map((check) => (
          <li key={check.id} className={`diagnostic-check-${check.status}`}>
            <span title={check.message}>{check.label}</span>
            <strong>{check.status}</strong>
            {/* A check that did not pass says why; the others on hover. */}
            {check.status === 'pass' ? null : <p>{check.message}</p>}
          </li>
        ))}
      </ol>
    </section>
  )
}

export function LoadingIndicator({
  tasks,
  onCancel,
}: {
  readonly tasks: readonly LoadingTaskSummary[]
  // Cancel (15.3-D), for tasks marked cancellable.
  readonly onCancel?: ((id: string) => void) | undefined
}) {
  const primaryTask = tasks[0]

  if (primaryTask === undefined) {
    return null
  }

  // Up to 3 more tasks show; the rest count as "+n more". A task that can be
  // cancelled always shows, so its Cancel button is never hidden.
  const secondaryTasks = tasks.slice(1)
  const visibleSecondaryTasks = secondaryTasks.filter(
    (task, index) =>
      index < SECONDARY_LOADING_TASK_LIMIT ||
      (task.cancellable === true && onCancel !== undefined),
  )
  const hiddenTaskCount = secondaryTasks.length - visibleSecondaryTasks.length

  return (
    <section
      className="loading-indicator"
      role="status"
      aria-label="Active loading tasks"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="loading-indicator-primary">
        <span className="loading-spinner" aria-hidden="true" />
        <LoadingTaskRow task={primaryTask} onCancel={onCancel} />
      </div>
      {primaryTask.note === undefined ? null : (
        <p className="loading-task-note">{primaryTask.note}</p>
      )}
      {visibleSecondaryTasks.length === 0 ? null : (
        <ol aria-label="Additional loading tasks">
          {visibleSecondaryTasks.map((task) => (
            <li key={task.id}>
              <span className="loading-task-bullet" aria-hidden="true" />
              <LoadingTaskRow task={task} onCancel={onCancel} />
            </li>
          ))}
          {hiddenTaskCount > 0 ? (
            <li>
              <span className="loading-task-bullet" aria-hidden="true" />
              <span className="loading-task-label">+{hiddenTaskCount} more</span>
            </li>
          ) : null}
        </ol>
      )}
      <FetchNoticeLine />
    </section>
  )
}

// A host the reads wait on, or a retry (fetchNotice.ts). The seconds are left
// out of the live region, which would otherwise be read out every second.
function FetchNoticeLine() {
  const notice = useSyncExternalStore(subscribeFetchNotice, fetchNotice)

  if (notice === null) {
    return null
  }

  return (
    <p className="loading-fetch-notice">
      {notice.kind === 'waiting' ? (
        <>
          Waiting for {notice.host}
          <span aria-hidden="true">
            {' '}
            · no data for {notice.seconds.toLocaleString()} s
          </span>
        </>
      ) : (
        `Trying ${notice.host} again (attempt ${notice.attempt} of ${notice.attempts}): ${notice.reason}`
      )}
    </p>
  )
}

function LoadingTaskRow({
  task,
  onCancel,
}: {
  readonly task: LoadingTaskSummary
  readonly onCancel: ((id: string) => void) | undefined
}) {
  const cancelName = `Cancel ${sentenceTail(task.label)}`
  const cancelRef = useRef<HTMLButtonElement>(null)
  const cancellable = task.cancellable === true && onCancel !== undefined

  // Cancel goes when its load ends or is cancelled, and the start screen may
  // come back: focus on it moves on once the page has changed, not to the
  // page (a11y-ui review ISS-037). A layout cleanup runs while it is still
  // in the page.
  useLayoutEffect(() => {
    const button = cancelRef.current
    return () => {
      if (button === null || document.activeElement !== button) return
      window.setTimeout(() => {
        focusAfterLoadControls(document)
      }, 0)
    }
  }, [cancellable])

  return (
    <>
      <span className="loading-task-label">{task.label}</span>
      {task.detail === undefined ? null : <small>{task.detail}</small>}
      {task.startedAt === undefined ? null : (
        <ElapsedTime key={task.startedAt} startedAt={task.startedAt} />
      )}
      {task.progress === undefined ? null : (
        <span className="loading-task-progress">
          {/* The whole percent shows; the live region hears it in quarters,
              as the top bar's status says it, not at every step (a11y-ui
              review ISS-084). */}
          <span aria-hidden="true">{formatLoadingProgress(task.progress)}</span>
          <span className="visually-hidden">{formatLoadingQuarter(task.progress)}</span>
        </span>
      )}
      {cancellable ? (
        <Button
          ref={cancelRef}
          variant="ghost"
          className="loading-task-cancel"
          title={cancelName}
          aria-label={cancelName}
          onClick={() => {
            onCancel?.(task.id)
          }}
        >
          Cancel
        </Button>
      ) : null}
    </>
  )
}

// The time a task has taken, from its first second. Out of the live region,
// which would otherwise be read out every second.
function ElapsedTime({ startedAt }: { readonly startedAt: number }) {
  const [seconds, setSeconds] = useState(0)

  // Nothing shows before the first tick.
  useEffect(() => {
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1_000))
    }, 1_000)

    return () => {
      clearInterval(timer)
    }
  }, [startedAt])

  if (seconds < 1) {
    return null
  }

  return (
    <span className="loading-task-elapsed" aria-hidden="true">
      {formatLoadingElapsed(seconds)}
    </span>
  )
}

// "45 s", "2 min 5 s".
function formatLoadingElapsed(seconds: number): string {
  if (seconds < 60) {
    return `${seconds.toLocaleString()} s`
  }

  const minutes = Math.floor(seconds / 60)

  return `${minutes.toLocaleString()} min ${(seconds % 60).toLocaleString()} s`
}

// Whole percent, rounded down.
function formatLoadingProgress(progress: number): string {
  const clamped = Math.min(1, Math.max(0, progress))

  return `${Math.floor(clamped * 100)}%`
}

// The quarter reached: 0%, 25%, 50%, 75% or 100%.
function formatLoadingQuarter(progress: number): string {
  const clamped = Math.min(1, Math.max(0, progress))

  return `${Math.floor(clamped * 4) * 25}%`
}

// "Loading dataset" becomes "loading dataset" inside "Cancel …"; a leading
// acronym ("ROI …") keeps its capitals.
function sentenceTail(label: string): string {
  const firstWord = label.split(' ', 1)[0] ?? ''

  return firstWord === firstWord.toUpperCase()
    ? label
    : `${label.charAt(0).toLowerCase()}${label.slice(1)}`
}

export function ActivityLog({
  entries,
  onClear,
}: {
  readonly entries: readonly ActivityLogEntry[]
  readonly onClear: () => void
}) {
  return (
    <section className="activity-log" aria-label="Activity log">
      <Disclosure
        title="Show or hide the activity log"
        summary={
          entries.length === 0 ? 'Log' : `Log (${entries.length.toLocaleString()})`
        }
      >
        <div className="activity-log-heading">
          <button
            type="button"
            disabled={entries.length === 0}
            title="Clear activity log"
            onClick={onClear}
          >
            Clear
          </button>
        </div>
        {entries.length === 0 ? (
          <p>Idle</p>
        ) : (
          // It scrolls, so it takes focus for the keyboard (15.5-D).
          <ol tabIndex={0} aria-label="Activity log entries">
            {entries.map((entry) => (
              <li key={entry.id}>
                <time dateTime={new Date(entry.timestamp).toISOString()}>
                  {formatDebugTimestamp(entry.timestamp)}
                </time>
                <span title={entry.message}>{entry.message}</span>
              </li>
            ))}
          </ol>
        )}
      </Disclosure>
    </section>
  )
}

// The matrix warning and fallback notices as one closed item, since they
// explain slower paths rather than ask for action, and what the caches and
// workers hold (O20), read only while it is open.
export function DataAccessNotes({
  matrixState,
  notices,
  readMemory,
}: {
  readonly matrixState: CellFeatureMatrixCompatibilityNoticeState
  readonly notices: readonly FallbackNoticeEntry[]
  readonly readMemory?: () => Promise<readonly MemoryReport[]>
}) {
  const [open, setOpen] = useState(false)
  // Read here rather than in the dataset info model, so a tile found missing
  // while panning renders these notes, not the whole app.
  const missingChunks = useSyncExternalStore(
    subscribeMissingZarrChunks,
    missingZarrChunks,
  )
  const missingChunksNotice = missingZarrChunksNotice(missingChunks)
  const shownNotices =
    missingChunksNotice === null
      ? notices
      : [
          // Numbered below the dataset's notices (from 1) and the decode
          // workers' (0).
          { id: -1, timestamp: missingChunks.updatedAt, ...missingChunksNotice },
          ...notices,
        ]
  const hasMatrixWarning = matrixState.status === 'ready' && !matrixState.hasCellMajorCsc
  const count = shownNotices.length + (hasMatrixWarning ? 1 : 0)

  return (
    <section className="data-access-notes" aria-label="Data access notes">
      <Disclosure
        title="Show or hide notes on how the data is read, and the memory it holds"
        summary={
          count === 0
            ? 'Data access notes'
            : `Data access notes (${count.toLocaleString()})`
        }
        open={open}
        onOpenChange={setOpen}
      >
        <CellFeatureMatrixCompatibilityNotice state={matrixState} />
        <FallbackNoticeSummary notices={shownNotices} />
        <MemoryUsage
          active={open}
          {...(readMemory === undefined ? {} : { read: readMemory })}
        />
      </Disclosure>
    </section>
  )
}

function formatDebugTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}
