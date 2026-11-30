import { Button, NumberField } from '../../components/ui'
import {
  PARQUET_PREVIEW_COLUMNS,
  PARQUET_PREVIEW_ROWS,
  parquetRowGroups,
  type ParquetRowPreview,
} from '../../data/parquetRows'
import type { ParquetStructure } from '../../data/parquetStructure'
import {
  PREVIEW_TITLE_LIMIT,
  formatPreviewValue,
  isWkbColumn,
  parquetTypeLabel,
  previewReadBound,
} from './parquetStructureModel'
import { formatBytes, formatCount } from './storeStructureModel'
import type {
  ParquetMoreColumnsState,
  ParquetPageState,
  ParquetRowsState,
} from './useParquetRows'

export function ParquetRowsPanel({
  structure,
  state,
  onRead,
  onReadMore,
  onPrevious,
  onNext,
  onGoToRow,
}: {
  readonly structure: ParquetStructure
  readonly state: ParquetRowsState
  readonly onRead: () => void
  readonly onReadMore: () => void
  readonly onPrevious: () => void
  readonly onNext: () => void
  // Reads the page that starts at a row; `confirmed` once it has asked.
  readonly onGoToRow: (row: number, confirmed?: boolean) => void
}) {
  const group = parquetRowGroups(structure)[0]
  const bound = previewReadBound(structure)
  const part =
    group?.part === undefined ? undefined : structure.parts?.parts[group.part]?.name

  if (group === undefined || bound === null) {
    return (
      <div className="store-structure-rows-panel">
        <p className="store-structure-empty">The file holds no rows.</p>
      </div>
    )
  }

  switch (state.status) {
    case 'idle':
      return (
        <div className="store-structure-rows-panel">
          <p className="store-structure-rows-note">
            The first {Math.min(PARQUET_PREVIEW_ROWS, group.rows).toLocaleString()} rows
            come from row group {group.index}
            {partLabel(part)}. Only the first pages of each column are read, but a writer
            that stores each column chunk as one page makes that the whole row group: up
            to {formatBytes(bound)}.
          </p>
          <Button title="Read the first rows of the file" onClick={onRead}>
            Read Rows
          </Button>
        </div>
      )
    case 'loading':
      return (
        <div className="store-structure-rows-panel">
          <p role="status">Reading the first rows…</p>
        </div>
      )
    case 'error':
      return (
        <div className="store-structure-rows-panel">
          <div className="store-structure-error" role="alert">
            <strong>{state.error.title}</strong>
            <p>{state.error.message}</p>
            <p>{state.error.action}</p>
            <Button title="Read the first rows again" onClick={onRead}>
              Retry
            </Button>
          </div>
        </div>
      )
    case 'ready':
      return (
        <RowTable
          structure={structure}
          preview={state.preview}
          more={state.more}
          page={state.page}
          onReadMore={onReadMore}
          onPrevious={onPrevious}
          onNext={onNext}
          onGoToRow={onGoToRow}
        />
      )
  }
}

// A row group's part, after its number: " (part.3.parquet)".
function partLabel(part: string | undefined): string {
  return part === undefined ? '' : ` (${part})`
}

function RowTable({
  structure,
  preview,
  more,
  page,
  onReadMore,
  onPrevious,
  onNext,
  onGoToRow,
}: {
  readonly structure: ParquetStructure
  readonly preview: ParquetRowPreview
  readonly more: ParquetMoreColumnsState
  readonly page: ParquetPageState
  readonly onReadMore: () => void
  readonly onPrevious: () => void
  readonly onNext: () => void
  readonly onGoToRow: (row: number, confirmed?: boolean) => void
}) {
  const columnCount = structure.root.children.length
  const nextColumns = Math.min(
    PARQUET_PREVIEW_COLUMNS,
    columnCount - preview.columns.length,
  )
  const columns = preview.columns.map((column) => {
    const node = structure.root.children.find((child) => child.name === column.name)
    return {
      ...column,
      type: node === undefined ? '' : parquetTypeLabel(node.element),
      wkb: isWkbColumn(structure, column.name),
    }
  })
  const rows = Array.from({ length: preview.rowCount }, (_, index) => index)
  const reading = more.status === 'loading' || page.status === 'loading'
  const lastRow = preview.rowStart + preview.rowCount
  const first = preview.rowStart === 0

  return (
    <div className="store-structure-rows-panel">
      <p className="store-structure-rows-note">
        {first
          ? `First ${formatCount(preview.rowCount, 'row')}`
          : preview.rowCount === 1
            ? `Row ${preview.rowStart.toLocaleString()}`
            : `Rows ${preview.rowStart.toLocaleString()} to ${(lastRow - 1).toLocaleString()}`}{' '}
        of {structure.rowCount.toLocaleString()}, from row group {preview.rowGroup}
        {partLabel(preview.part)}; read {formatBytes(preview.bytesRead)}.
        {nextColumns > 0
          ? ` Columns 1 to ${preview.columns.length.toLocaleString()} of ${columnCount.toLocaleString()}.`
          : null}
      </p>
      <div className="store-structure-rows-pager">
        <Button
          title="Show the rows before these"
          disabled={reading || first}
          onClick={onPrevious}
        >
          Previous Rows
        </Button>
        <Button
          title="Show the rows after these"
          disabled={reading || lastRow >= structure.rowCount}
          onClick={onNext}
        >
          Next Rows
        </Button>
        <NumberField
          title="Show the rows from this row number, which the Row column counts from 0"
          label="Go to row"
          value={preview.rowStart}
          min={0}
          max={Math.max(0, structure.rowCount - 1)}
          step={1}
          disabled={reading}
          onChange={(row) => {
            onGoToRow(Math.round(row))
          }}
        />
      </div>
      {page.status === 'loading' ? (
        <p role="status">Reading the rows from {page.rowStart.toLocaleString()}…</p>
      ) : null}
      {page.status === 'asking' ? (
        <div className="store-structure-rows-ask">
          <p className="store-structure-rows-note">
            The rows from {page.rowStart.toLocaleString()} come from row group{' '}
            {page.rowGroup}
            {partLabel(page.part)}. Only the first pages of each column are read, but a
            writer that stores each column chunk as one page makes that the whole row
            group: up to {formatBytes(page.bound)}.
          </p>
          <Button
            title="Read the rows from this row"
            onClick={() => {
              onGoToRow(page.rowStart, true)
            }}
          >
            Read Rows
          </Button>
        </div>
      ) : null}
      {page.status === 'error' ? (
        <div className="store-structure-error" role="alert">
          <strong>{page.error.title}</strong>
          <p>{page.error.message}</p>
          <p>{page.error.action}</p>
        </div>
      ) : null}
      {nextColumns > 0 ? (
        <div className="store-structure-rows-more">
          {more.status === 'loading' ? (
            <p role="status">Reading the next columns…</p>
          ) : (
            <Button
              title={`Read the next ${formatCount(nextColumns, 'column')} of the rows shown`}
              disabled={page.status === 'loading'}
              onClick={onReadMore}
            >
              {more.status === 'error'
                ? 'Retry'
                : `Read ${nextColumns.toLocaleString()} More Columns`}
            </Button>
          )}
          {more.status === 'error' ? (
            <p role="alert">
              {more.error.title}: {more.error.message}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="store-structure-rows">
        <table
          className="store-structure-table store-structure-rows-table"
          aria-label={first ? 'First rows' : 'Rows'}
        >
          <thead>
            <tr>
              <th scope="col">Row</th>
              {columns.map((column) => (
                <th key={column.name} scope="col">
                  {column.name}
                  <span className="store-structure-rows-type">{column.type}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row}>
                <th scope="row">{(preview.rowStart + row).toLocaleString()}</th>
                {columns.map((column) => {
                  const value = column.values[row]
                  const text = formatPreviewValue(value, { wkb: column.wkb })
                  return text === null ? (
                    <td key={column.name} className="is-null">
                      null
                    </td>
                  ) : (
                    <td
                      key={column.name}
                      title={
                        formatPreviewValue(value, {
                          wkb: column.wkb,
                          limit: PREVIEW_TITLE_LIMIT,
                        }) ?? text
                      }
                    >
                      {text}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
