import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react'
import type { FileMetaData } from 'hyparquet'
import { describe, expect, it, vi } from 'vitest'
import type { ParquetRowPreview } from '../../data/parquetRows'
import { parquetStructureFromMetadata } from '../../data/parquetStructure'
import { ParquetRowsPanel } from './ParquetRowsPanel'
import {
  useParquetRows,
  type ParquetPageState,
  type ParquetRowsReader,
  type ParquetRowsRequest,
} from './useParquetRows'

// A file of float columns `gene_0`, `gene_1`, … in row groups of 100 rows:
// one, unless `groups` gives the compressed size of each; only its footer,
// for the panel and the hook.
function wideStructure(columns: number, groups: readonly number[] = [400 * columns]) {
  const names = Array.from({ length: columns }, (_, index) => `gene_${index}`)
  const metadata = {
    version: 2,
    schema: [
      { name: 'schema', num_children: columns },
      ...names.map((name) => ({ name, type: 'FLOAT', repetition_type: 'OPTIONAL' })),
    ],
    num_rows: BigInt(100 * groups.length),
    row_groups: groups.map((compressed) => ({
      columns: names.map((name) => ({
        file_offset: 0n,
        meta_data: {
          type: 'FLOAT',
          encodings: ['PLAIN'],
          path_in_schema: [name],
          codec: 'ZSTD',
          num_values: 100n,
          total_uncompressed_size: 500n,
          total_compressed_size: 400n,
          data_page_offset: 4n,
        },
      })),
      total_byte_size: 500n * BigInt(columns),
      total_compressed_size: BigInt(compressed),
      num_rows: 100n,
    })),
    metadata_length: 1_000,
  } as unknown as FileMetaData
  return parquetStructureFromMetadata(metadata, {
    ref: { url: 'https://host.test/wide.parquet' },
    byteLength: 2_000_000,
  })
}

function preview(
  names: readonly string[],
  value: unknown = 1,
  { rowStart = 0, rowCount = 20, rowGroup = 0 } = {},
): ParquetRowPreview {
  return {
    columns: names.map((name) => ({
      name,
      values: Array.from({ length: rowCount }, () => value),
    })),
    rowCount,
    rowStart,
    rowGroup,
    bytesRead: 100,
  }
}

const IDLE_PAGE: ParquetPageState = { status: 'idle' }

function handlers() {
  return {
    onRead: vi.fn(),
    onReadMore: vi.fn(),
    onPrevious: vi.fn(),
    onNext: vi.fn(),
    onGoToRow: vi.fn(),
  }
}

describe('ParquetRowsPanel', () => {
  // 3,000 columns drew 60,000 cells, each column a request (EXP-266).
  it('shows the columns read so far and offers the next ones', () => {
    const structure = wideStructure(3_000)
    const names = structure.root.children.slice(0, 40).map((child) => child.name)

    render(
      <ParquetRowsPanel
        structure={structure}
        state={{
          status: 'ready',
          preview: preview(names),
          more: { status: 'idle' },
          page: IDLE_PAGE,
        }}
        {...handlers()}
      />,
    )

    expect(screen.getByText(/Columns 1 to 40 of 3,000\./)).toBeInTheDocument()
    expect(
      screen.getByTitle('Read the next 40 columns of the rows shown'),
    ).toHaveTextContent('Read 40 More Columns')
    const table = screen.getByRole('table', { name: 'First rows' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(41)
  })

  // A value cut at 60 characters could be read nowhere (EXP-266).
  it('shows a long value whole in its tooltip', () => {
    const structure = wideStructure(1)
    const long = 'x'.repeat(200)

    render(
      <ParquetRowsPanel
        structure={structure}
        state={{
          status: 'ready',
          preview: preview(['gene_0'], long),
          more: { status: 'idle' },
          page: IDLE_PAGE,
        }}
        {...handlers()}
      />,
    )

    const cell = screen.getAllByRole('cell')[0]!
    expect(cell.textContent).toBe(`${'x'.repeat(60)}…`)
    expect(cell).toHaveAttribute('title', long)
  })

  describe('pages', () => {
    const structure = wideStructure(2, [800, 800])
    const names = ['gene_0', 'gene_1']

    function renderPage(
      shown: ParquetRowPreview,
      page: ParquetPageState = IDLE_PAGE,
      callbacks = handlers(),
    ) {
      render(
        <ParquetRowsPanel
          structure={structure}
          state={{ status: 'ready', preview: shown, more: { status: 'idle' }, page }}
          {...callbacks}
        />,
      )
      return callbacks
    }

    it('offers the next rows from the first page, and no earlier ones', () => {
      const callbacks = renderPage(preview(names))

      expect(
        screen.getByText(/^First 20 rows of 200, from row group 0; read /),
      ).toBeVisible()
      expect(screen.getByRole('button', { name: 'Previous Rows' })).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: 'Next Rows' }))
      expect(callbacks.onNext).toHaveBeenCalledTimes(1)
    })

    it('says which rows a later page holds, and numbers them from the file’s start', () => {
      const callbacks = renderPage(
        preview(names, 1, { rowStart: 120, rowCount: 20, rowGroup: 1 }),
      )

      expect(
        screen.getByText(/^Rows 120 to 139 of 200, from row group 1; read /),
      ).toBeVisible()
      const table = screen.getByRole('table', { name: 'Rows' })
      expect(within(table).getAllByRole('row')[1]?.firstElementChild).toHaveTextContent(
        '120',
      )
      fireEvent.click(screen.getByRole('button', { name: 'Previous Rows' }))
      expect(callbacks.onPrevious).toHaveBeenCalledTimes(1)
    })

    it('has no next rows after the last', () => {
      renderPage(preview(names, 1, { rowStart: 180, rowCount: 20, rowGroup: 1 }))

      expect(screen.getByRole('button', { name: 'Next Rows' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Previous Rows' })).toBeEnabled()
    })

    it('goes to a row typed in, from 0 as the Row column counts', () => {
      const callbacks = renderPage(preview(names))
      const field = screen.getByRole('spinbutton', { name: 'Go to row' })

      expect(field).toHaveAttribute('max', '199')
      fireEvent.change(field, { target: { value: '150' } })
      fireEvent.keyDown(field, { key: 'Enter' })

      expect(callbacks.onGoToRow).toHaveBeenCalledWith(150)
      // Past the file's end it stops at the last row.
      fireEvent.change(field, { target: { value: '5000' } })
      fireEvent.keyDown(field, { key: 'Enter' })
      expect(callbacks.onGoToRow).toHaveBeenLastCalledWith(199)
    })

    it('stops further reads while a page is read', () => {
      renderPage(preview(names), { status: 'loading', rowStart: 20 })

      expect(screen.getByRole('status')).toHaveTextContent('Reading the rows from 20…')
      expect(screen.getByRole('button', { name: 'Previous Rows' })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Next Rows' })).toBeDisabled()
      expect(screen.getByRole('spinbutton', { name: 'Go to row' })).toBeDisabled()
    })

    it('asks before a page that may cost a large row group, and reads it when asked again', () => {
      const callbacks = renderPage(preview(names), {
        status: 'asking',
        rowStart: 100,
        rowGroup: 1,
        bound: 20_000_000,
      })

      expect(screen.getByText(/The rows from 100 come from row group 1\./)).toBeVisible()
      expect(screen.getByText(/up to 20 MB/)).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Read Rows' }))
      expect(callbacks.onGoToRow).toHaveBeenCalledWith(100, true)
    })

    it('says why a page could not be read', () => {
      renderPage(preview(names), {
        status: 'error',
        error: { title: 'Network request failed', message: 'Offline.', action: 'Retry.' },
      } as ParquetPageState)

      expect(screen.getByRole('alert')).toHaveTextContent('Network request failed')
    })
  })
})

describe('useParquetRows', () => {
  const firstNames = (structure: ReturnType<typeof wideStructure>) =>
    structure.root.children.slice(0, 40).map((child) => child.name)

  it('reads the first page of columns, then the next on request', async () => {
    const structure = wideStructure(90)
    const reader = vi.fn<ParquetRowsReader>(async (_structure, _signal, request) =>
      preview(request?.columns ?? firstNames(structure)),
    )
    const { result } = renderHook(() => useParquetRows(structure, reader))

    await act(async () => {
      result.current.read()
    })
    expect(reader).toHaveBeenLastCalledWith(structure, expect.any(AbortSignal))
    await act(async () => {
      result.current.readMore()
    })
    // Of the rows shown.
    expect(reader.mock.lastCall?.[2]).toEqual({
      columns: Array.from({ length: 40 }, (_, index) => `gene_${40 + index}`),
      rowStart: 0,
      rows: 20,
    })
    await act(async () => {
      result.current.readMore()
    })
    expect(reader.mock.lastCall?.[2]?.columns).toHaveLength(10)

    const state = result.current.state
    expect(state.status === 'ready' && state.preview.columns.length).toBe(90)
    expect(state.status === 'ready' && state.preview.bytesRead).toBe(300)
  })

  // The shown columns are read again for each page, 40 at a time.
  it('turns pages of the columns shown, within a row group and across two', async () => {
    const structure = wideStructure(90, [900, 900])
    const requests: ParquetRowsRequest[] = []
    const reader = vi.fn<ParquetRowsReader>(async (_structure, _signal, request) => {
      requests.push(request ?? {})
      const rowStart = request?.rowStart ?? 0
      return preview(request?.columns ?? firstNames(structure), 1, {
        rowStart,
        rowCount: request?.rows ?? 20,
        rowGroup: rowStart < 100 ? 0 : 1,
      })
    })
    const { result } = renderHook(() => useParquetRows(structure, reader))
    const shown = () => {
      const state = result.current.state
      return state.status === 'ready' ? state.preview : null
    }

    await act(async () => {
      result.current.read()
    })
    await act(async () => {
      result.current.readMore()
    })
    requests.length = 0

    await act(async () => {
      result.current.next()
    })
    expect(requests).toEqual([
      { columns: expect.arrayContaining(['gene_0']), rowStart: 20, rows: 20 },
      { columns: expect.arrayContaining(['gene_40']), rowStart: 20, rows: 20 },
    ])
    expect(requests.map((request) => request.columns?.length)).toEqual([40, 40])
    expect(shown()).toMatchObject({ rowStart: 20, rowCount: 20 })
    expect(shown()?.columns).toHaveLength(80)
    // Each read's bytes add up.
    expect(shown()?.bytesRead).toBe(200)

    // The end of a row group is a short page, and the next group starts one.
    await act(async () => {
      result.current.goToRow(95)
    })
    expect(shown()).toMatchObject({ rowStart: 95, rowCount: 5, rowGroup: 0 })
    await act(async () => {
      result.current.next()
    })
    expect(shown()).toMatchObject({ rowStart: 100, rowCount: 20, rowGroup: 1 })
    // Back, a page ends where the one shown starts, in the row group before.
    await act(async () => {
      result.current.previous()
    })
    expect(shown()).toMatchObject({ rowStart: 80, rowCount: 20, rowGroup: 0 })
    await act(async () => {
      result.current.previous()
    })
    expect(shown()).toMatchObject({ rowStart: 60, rowCount: 20 })
  })

  it('does nothing past either end of the file', async () => {
    const structure = wideStructure(1)
    const reader = vi.fn<ParquetRowsReader>(async (_structure, _signal, request) =>
      preview(['gene_0'], 1, {
        rowStart: request?.rowStart ?? 0,
        rowCount: request?.rows ?? 20,
      }),
    )
    const { result } = renderHook(() => useParquetRows(structure, reader))

    await act(async () => {
      result.current.read()
    })
    await act(async () => {
      result.current.previous()
    })
    await act(async () => {
      result.current.goToRow(100)
    })
    await act(async () => {
      result.current.goToRow(-1)
    })

    expect(reader).toHaveBeenCalledTimes(1)
  })

  it('asks before a page in another row group that may be large, not within the same one', async () => {
    // The second row group is 20 MB; the first is small.
    const structure = wideStructure(1, [400, 20_000_000])
    const reader = vi.fn<ParquetRowsReader>(async (_structure, _signal, request) =>
      preview(['gene_0'], 1, {
        rowStart: request?.rowStart ?? 0,
        rowCount: request?.rows ?? 20,
        rowGroup: (request?.rowStart ?? 0) < 100 ? 0 : 1,
      }),
    )
    const { result } = renderHook(() => useParquetRows(structure, reader))
    const page = () => {
      const state = result.current.state
      return state.status === 'ready' ? state.page : null
    }

    await act(async () => {
      result.current.read()
    })
    await act(async () => {
      result.current.goToRow(80)
    })
    expect(reader).toHaveBeenCalledTimes(2)

    await act(async () => {
      result.current.next()
    })
    expect(page()).toEqual({
      status: 'asking',
      rowStart: 100,
      rowGroup: 1,
      bound: 20_000_000,
    })
    expect(reader).toHaveBeenCalledTimes(2)

    await act(async () => {
      result.current.goToRow(100, true)
    })
    expect(reader).toHaveBeenCalledTimes(3)
    expect(page()).toEqual({ status: 'idle' })

    // Within the big row group, nothing is asked.
    await act(async () => {
      result.current.next()
    })
    expect(reader).toHaveBeenCalledTimes(4)
  })

  it('keeps the page shown when another cannot be read', async () => {
    const structure = wideStructure(1, [400, 400])
    const reader = vi.fn<ParquetRowsReader>(async (_structure, _signal, request) => {
      if (request?.rowStart === 20) throw new TypeError('Failed to fetch')
      return preview(['gene_0'])
    })
    const { result } = renderHook(() => useParquetRows(structure, reader))

    await act(async () => {
      result.current.read()
    })
    await act(async () => {
      result.current.next()
    })

    const state = result.current.state
    expect(state.status === 'ready' && state.preview.rowStart).toBe(0)
    expect(state.status === 'ready' && state.page.status).toBe('error')
  })

  // Closing the drawer during a read left it running (EXP-266).
  it('stops a read when the file is no longer shown, and offers it again', async () => {
    const structure = wideStructure(1)
    let signal: AbortSignal | undefined
    const reader = vi.fn<ParquetRowsReader>(
      (_structure, readSignal) =>
        new Promise((_resolve, reject) => {
          signal = readSignal
          readSignal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'))
          })
        }),
    )
    const { result, rerender } = renderHook(
      ({ active }) => useParquetRows(structure, reader, active),
      { initialProps: { active: true } },
    )

    act(() => {
      result.current.read()
    })
    expect(result.current.state.status).toBe('loading')

    await act(async () => {
      rerender({ active: false })
    })
    expect(signal?.aborted).toBe(true)
    expect(result.current.state.status).toBe('idle')
  })
})
