import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  nextRowPage,
  parquetRowGroups,
  PARQUET_PREVIEW_COLUMNS,
  previousRowPage,
  rowPageAt,
  type ParquetPreviewColumn,
  type ParquetRowPage,
  type ParquetRowPreview,
} from '../../data/parquetRows'
import type { ParquetStructure } from '../../data/parquetStructure'
import {
  createStructuredLoadError,
  type StructuredLoadError,
} from '../errors/loadErrorModel'
import { previewReadBound } from './parquetStructureModel'

export type ParquetRowsState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | {
      readonly status: 'ready'
      readonly preview: ParquetRowPreview
      // The next columns, read on request.
      readonly more: ParquetMoreColumnsState
      // Another page of rows, read on request.
      readonly page: ParquetPageState
    }
  | { readonly status: 'error'; readonly error: StructuredLoadError }

export type ParquetMoreColumnsState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: StructuredLoadError }

export type ParquetPageState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly rowStart: number }
  // The page is in a row group that may cost a lot to read, so it waits to be
  // asked for again.
  | {
      readonly status: 'asking'
      readonly rowStart: number
      readonly rowGroup: number
      // The part that holds the row group, for a table of parts.
      readonly part?: string
      readonly bound: number
    }
  | { readonly status: 'error'; readonly error: StructuredLoadError }

// Which rows of which columns to read; the first page of the first columns
// when left out.
export interface ParquetRowsRequest {
  readonly columns?: readonly string[]
  readonly rowStart?: number
  readonly rows?: number
}

export type ParquetRowsReader = (
  structure: ParquetStructure,
  signal: AbortSignal,
  request?: ParquetRowsRequest,
) => Promise<ParquetRowPreview>

// Rows are read as soon as the Rows view opens when the most they can cost
// is this; past it, on request. So is a page in another row group.
export const AUTO_READ_ROWS_BYTES = 8_000_000

// Why a read stopped when the drawer closed or left the file: the read is
// forgotten, so Read Rows offers it again.
const CLOSED = Symbol('closed')

// A file's rows, read on request and kept while the file is open: the first
// page, then the next columns, and other pages of the columns shown. `active`
// is whether the file is shown: closing the drawer or going back to the store
// stops a read, as the docs say.
export function useParquetRows(
  structure: ParquetStructure,
  readRows: ParquetRowsReader,
  active = true,
) {
  const [state, setState] = useState<ParquetRowsState>({ status: 'idle' })
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      controllerRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!active) controllerRef.current?.abort(CLOSED)
  }, [active])

  const run = useCallback(
    (
      read: (signal: AbortSignal) => Promise<ParquetRowPreview>,
      onRead: (preview: ParquetRowPreview) => void,
      onStopped: () => void,
      onError: (error: StructuredLoadError) => void,
    ) => {
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller

      read(controller.signal).then(
        (preview) => {
          if (!controller.signal.aborted) onRead(preview)
        },
        (error: unknown) => {
          if (controller.signal.aborted) {
            if (controller.signal.reason === CLOSED) onStopped()
            return
          }
          onError(createStructuredLoadError('Store structure', error))
        },
      )
    },
    [],
  )

  const read = useCallback(() => {
    setState({ status: 'loading' })
    run(
      (signal) => readRows(structure, signal),
      (preview) => {
        setState({
          status: 'ready',
          preview,
          more: { status: 'idle' },
          page: { status: 'idle' },
        })
      },
      () => {
        setState({ status: 'idle' })
      },
      (error) => {
        setState({ status: 'error', error })
      },
    )
  }, [readRows, run, structure])

  // The next PARQUET_PREVIEW_COLUMNS top-level fields, of the rows shown,
  // added to the table.
  const readMore = useCallback(() => {
    if (state.status !== 'ready' || busy(state)) return
    const { preview } = state
    const columns = structure.root.children
      .slice(preview.columns.length, preview.columns.length + PARQUET_PREVIEW_COLUMNS)
      .map((child) => child.name)
    if (columns.length === 0) return

    const withMore = (more: ParquetMoreColumnsState) =>
      setState((current) =>
        current.status === 'ready' && current.preview === preview
          ? { ...current, more }
          : current,
      )

    withMore({ status: 'loading' })
    run(
      (signal) =>
        readRows(structure, signal, {
          columns,
          rowStart: preview.rowStart,
          rows: preview.rowCount,
        }),
      (next) => {
        setState((current) =>
          current.status === 'ready' && current.preview === preview
            ? {
                ...current,
                preview: {
                  ...preview,
                  columns: [...preview.columns, ...next.columns],
                  bytesRead: preview.bytesRead + next.bytesRead,
                },
                more: { status: 'idle' },
              }
            : current,
        )
      },
      () => {
        withMore({ status: 'idle' })
      },
      (error) => {
        withMore({ status: 'error', error })
      },
    )
  }, [readRows, run, state, structure])

  // The page that starts at `rowStart`, of the columns shown; it asks first
  // when it is in another row group that may cost a lot, unless `confirmed`.
  const goTo = useCallback(
    (page: ParquetRowPage | null, confirmed = false) => {
      if (page === null || state.status !== 'ready' || busy(state)) return
      const { preview } = state
      const group = page.group.index
      const bound = previewReadBound(structure, page.group)

      if (
        !confirmed &&
        group !== preview.rowGroup &&
        bound !== null &&
        bound > AUTO_READ_ROWS_BYTES
      ) {
        const part =
          page.group.part === undefined
            ? undefined
            : structure.parts?.parts[page.group.part]?.name
        setState({
          ...state,
          page: {
            status: 'asking',
            rowStart: page.rowStart,
            rowGroup: group,
            ...(part === undefined ? {} : { part }),
            bound,
          },
        })
        return
      }

      const withPage = (next: ParquetPageState) =>
        setState((current) =>
          current.status === 'ready' && current.preview === preview
            ? { ...current, page: next }
            : current,
        )

      withPage({ status: 'loading', rowStart: page.rowStart })
      run(
        async (signal) => {
          // The columns shown, in steps of the size they were read in.
          const names = preview.columns.map((column) => column.name)
          const columns: ParquetPreviewColumn[] = []
          let bytesRead = 0
          let last: ParquetRowPreview | null = null

          for (
            let at = 0;
            at < names.length || last === null;
            at += PARQUET_PREVIEW_COLUMNS
          ) {
            last = await readRows(structure, signal, {
              columns: names.slice(at, at + PARQUET_PREVIEW_COLUMNS),
              rowStart: page.rowStart,
              rows: page.rows,
            })
            columns.push(...last.columns)
            bytesRead += last.bytesRead
          }

          return { ...last, columns, bytesRead }
        },
        (next) => {
          setState((current) =>
            current.status === 'ready' && current.preview === preview
              ? {
                  status: 'ready',
                  preview: next,
                  more: { status: 'idle' },
                  page: { status: 'idle' },
                }
              : current,
          )
        },
        () => {
          withPage({ status: 'idle' })
        },
        (error) => {
          withPage({ status: 'error', error })
        },
      )
    },
    [readRows, run, state, structure],
  )

  // The page after or before the one shown, or the page at a row of the file.
  const groups = useMemo(() => parquetRowGroups(structure), [structure])
  const shown = state.status === 'ready' ? state.preview : null
  const shownPage = useCallback(
    (preview: ParquetRowPreview): ParquetRowPage | null => {
      const page = rowPageAt(groups, preview.rowStart)
      return page === null ? null : { ...page, rows: preview.rowCount }
    },
    [groups],
  )
  const next = useCallback(() => {
    const page = shown === null ? null : shownPage(shown)
    if (page !== null) goTo(nextRowPage(groups, page))
  }, [goTo, groups, shown, shownPage])
  const previous = useCallback(() => {
    const page = shown === null ? null : shownPage(shown)
    if (page !== null) goTo(previousRowPage(groups, page))
  }, [goTo, groups, shown, shownPage])
  const goToRow = useCallback(
    (row: number, confirmed = false) => {
      goTo(rowPageAt(groups, row), confirmed)
    },
    [goTo, groups],
  )

  return { state, read, readMore, next, previous, goToRow }
}

// Whether a read of more columns or another page is under way.
function busy(state: Extract<ParquetRowsState, { status: 'ready' }>): boolean {
  return state.more.status === 'loading' || state.page.status === 'loading'
}
