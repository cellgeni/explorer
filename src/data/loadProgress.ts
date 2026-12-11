// A dataset load's steps, for the loading list's step line and the
// activity log: "Reading cells.parquet: 45% of 1,414,155 cells".

// Reports a step. Steps that share a coalesce key replace each other in the
// log, as a read's percentages do.
export type LoadStepReporter = (
  message: string,
  options?: { readonly coalesceKey?: string },
) => void

// How many rows of a table a read has decoded.
export type RowProgressListener = (rowsRead: number, rows: number) => void

// Passes progress on when the whole percent changes, at most once per
// `intervalMs`, so a worker reading thousands of pages posts a few messages
// a second. The first report and the last row always pass.
export function throttleRowProgress(
  listener: RowProgressListener,
  intervalMs = 500,
): RowProgressListener {
  let lastPercent: number | null = null
  let lastAt = 0

  return (rowsRead, rows) => {
    const percent = rowPercent(rowsRead, rows)
    const now = Date.now()

    if (
      lastPercent === null ||
      (percent !== lastPercent && (rowsRead >= rows || now - lastAt >= intervalMs))
    ) {
      lastPercent = percent
      lastAt = now
      listener(rowsRead, rows)
    }
  }
}

// "45% of 1,414,155".
export function rowProgressText(rowsRead: number, rows: number): string {
  return `${rowPercent(rowsRead, rows).toLocaleString()}% of ${rows.toLocaleString()}`
}

// A file's bytes read so far, and its size when the host says it.
export type ByteProgressListener = (received: number, total: number | undefined) => void

// Passes progress on at most once per `intervalMs`, as a main-thread read
// reports every chunk. The first report and the last byte always pass.
export function throttleByteProgress(
  listener: ByteProgressListener,
  intervalMs = 500,
): ByteProgressListener {
  let lastAt: number | null = null

  return (received, total) => {
    const now = Date.now()

    if (lastAt === null || received === total || now - lastAt >= intervalMs) {
      lastAt = now
      listener(received, total)
    }
  }
}

// "45% of 12.3 MB", or "12.3 MB" when the host does not say the size.
export function byteProgressText(received: number, total: number | undefined): string {
  return total === undefined || total <= 0
    ? megabytesText(received)
    : `${rowPercent(received, total).toLocaleString()}% of ${megabytesText(total)}`
}

function megabytesText(bytes: number): string {
  return `${(bytes / 1_000_000).toLocaleString('en', { maximumFractionDigits: 1 })} MB`
}

// Whole percent, rounded down.
function rowPercent(rowsRead: number, rows: number): number {
  return rows <= 0 ? 100 : Math.floor((Math.min(rowsRead, rows) / rows) * 100)
}
