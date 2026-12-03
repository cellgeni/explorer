import { datasetFetch } from './datasetFetch'
import { parseCsvRows } from '../utils/csv'

// A run's QC metrics: the `metrics_summary.csv` that Xenium Onboard Analysis
// and Space Ranger (Visium and Visium HD) write beside their outputs, a header
// row of metric names over a row of values. Shown in the info drawer's Run
// metrics section, read when it is opened.
export const RUN_METRICS_FILE = 'metrics_summary.csv'

// Far more than any run writes (about 3 KB), so a wrong file is not read
// whole.
const RUN_METRICS_MAX_BYTES = 256 * 1024

export interface RunMetric {
  // As the file names it: XOA writes snake_case, Space Ranger words.
  readonly name: string
  readonly value: string
}

// One per value row; a run writes one.
export type RunMetrics = readonly (readonly RunMetric[])[]

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i

// Pairs each value with its column's name. Blank values (XOA leaves the
// custom-panel metrics of a predesigned panel empty) are left out.
export function parseRunMetrics(text: string): RunMetrics {
  const [header, ...rows] = parseCsvRows(text)

  if (header === undefined) {
    return []
  }

  return rows.map((row) =>
    header.flatMap((name, index) => {
      const value = row[index]?.trim() ?? ''
      return name.trim() === '' || value === '' ? [] : [{ name: name.trim(), value }]
    }),
  )
}

// A plain number with digit grouping, to two decimals, or to four
// significant figures below 1 (fractions and rates); anything else as
// written. Rounding a large value to significant figures would show an area
// of 167,537,227.69 as 167,500,000.
export function formatRunMetricValue(value: string): string {
  if (!NUMBER.test(value)) {
    return value
  }

  const number = Number(value)

  return Math.abs(number) >= 1 || number === 0
    ? number.toLocaleString(undefined, { maximumFractionDigits: 2 })
    : number.toLocaleString(undefined, { maximumSignificantDigits: 4 })
}

// The run's metrics, or null where it has none (403, as S3 answers for a
// missing key, or 404).
export async function loadRunMetrics(
  url: string,
  options: { readonly fetcher?: typeof fetch; readonly signal?: AbortSignal } = {},
): Promise<RunMetrics | null> {
  const fetcher = options.fetcher ?? datasetFetch
  const response = await fetcher(
    url,
    options.signal === undefined ? {} : { signal: options.signal },
  )

  if (response.status === 403 || response.status === 404) {
    await response.body?.cancel()
    return null
  }

  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Unable to load ${RUN_METRICS_FILE}: HTTP ${response.status}.`)
  }

  const declaredLength = Number(response.headers.get('Content-Length'))

  if (declaredLength > RUN_METRICS_MAX_BYTES) {
    await response.body?.cancel()
    throw tooLargeError()
  }

  const text = await response.text()

  if (text.length > RUN_METRICS_MAX_BYTES) {
    throw tooLargeError()
  }

  return parseRunMetrics(text)
}

function tooLargeError(): Error {
  return new Error(
    `${RUN_METRICS_FILE} is larger than ${RUN_METRICS_MAX_BYTES / 1024} KiB, so it is not a run's metrics summary.`,
  )
}
