// Reads a MERSCOPE region's `detected_transcripts.csv` whole, as the points
// of the Transcripts layer. The file has no spatial order, so it is streamed
// to its end (gunzipped when its bytes are gzip) within the cell tables' size
// limit, and kept as columns sorted into a grid, as a SpatialData points
// element is (spatialDataPoints.ts), for reads by box
// (spatialDataPointsQuery.ts).
//
// Only the columns Vizgen's output specification names are read: `global_x`
// and `global_y` in µm, `gene`, and `cell_id` when the file has it (the 2022
// release does not), -1 for a transcript outside every cell. `global_z` is
// the index of the z plane, and the region's files do not say how far apart
// the planes are, so it is not read.

import { streamCsvRows, type CsvFields } from '../data/csvRowStream'
import { retryingFetch } from '../data/fetchRetry'
import { urlFileName as fileName } from '../data/urlFileName'
import { MERSCOPE_CSV_MAX_BYTES } from './merscopeFormat'
import { formatMegabytes, MerscopeCsvTooLargeError } from './merscopeTableReader'
import {
  SPATIALDATA_POINTS_ROW_LIMIT,
  sortIntoGrid,
  type SpatialDataPoints,
} from './spatialDataPoints'

export const MERSCOPE_TRANSCRIPT_COLUMNS = {
  x: 'global_x',
  y: 'global_y',
  gene: 'gene',
  cell: 'cell_id',
} as const

// `cell_id` of a transcript assigned to no cell.
export const MERSCOPE_UNASSIGNED_CELL = '-1'

// Up to as many transcripts as a SpatialData points element: about 24 bytes
// each once read.
export const MERSCOPE_TRANSCRIPT_ROW_LIMIT = SPATIALDATA_POINTS_ROW_LIMIT

export interface ReadMerscopeTranscriptsOptions {
  readonly url: string
  // From detection's HEAD request: a file known to be over the limit is not
  // fetched.
  readonly byteLength?: number
  readonly rowLimit?: number
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  readonly onProgress?: (message: string) => void
}

export type MerscopeTranscriptsReader = (
  options: ReadMerscopeTranscriptsOptions,
) => Promise<SpatialDataPoints>

export class MerscopeTranscriptLimitError extends Error {
  constructor(label: string, limit: number) {
    super(
      `${label} has more than ${limit.toLocaleString()} transcripts. Transcripts are read whole, up to ${limit.toLocaleString()}, so these are not shown.`,
    )
    this.name = 'MerscopeTranscriptLimitError'
  }
}

const INITIAL_CAPACITY = 1 << 16
const MISSING_GENE = '(missing)'

export const readMerscopeTranscripts: MerscopeTranscriptsReader = async (options) => {
  const { url, signal, onProgress } = options
  const label = fileName(url)
  const rowLimit = options.rowLimit ?? MERSCOPE_TRANSCRIPT_ROW_LIMIT

  if (options.byteLength !== undefined && options.byteLength > MERSCOPE_CSV_MAX_BYTES) {
    throw new MerscopeCsvTooLargeError(url, options.byteLength)
  }

  // EBI's FTP host refuses a connection now and then, so a failed request
  // is tried again.
  const fetcher = retryingFetch(
    options.fetcher === undefined ? {} : { fetcher: options.fetcher },
  )
  const response = await fetcher(url, signal === undefined ? {} : { signal })

  if (!response.ok) {
    throw new Error(`${label} returned HTTP ${response.status}.`)
  }

  const declared = Number(response.headers.get('Content-Length'))

  if (Number.isFinite(declared) && declared > MERSCOPE_CSV_MAX_BYTES) {
    await response.body?.cancel()
    throw new MerscopeCsvTooLargeError(url, declared)
  }

  const body = response.body ?? new Response(await response.arrayBuffer()).body

  if (body === null) {
    throw new Error(`${label} is empty.`)
  }

  const columns = new TranscriptColumns()
  let layout: TranscriptLayout | null = null
  const result = await streamCsvRows(
    body,
    (names) => {
      layout = transcriptLayout(names, label)
    },
    (fields) => {
      if (layout === null) {
        return
      }

      if (columns.rows >= rowLimit) {
        throw new MerscopeTranscriptLimitError(label, rowLimit)
      }

      columns.add(fields, layout)
    },
    {
      label,
      maxBytes: MERSCOPE_CSV_MAX_BYTES,
      tooLarge: (bytes) => new MerscopeCsvTooLargeError(url, bytes, { atLeast: true }),
      ...(signal === undefined ? {} : { signal }),
    },
  )
  const points = sortIntoGrid(columns.points(layout))

  onProgress?.(
    `MERSCOPE ${label} read: ${points.count.toLocaleString()} transcripts of ${points.featureNames.length.toLocaleString()} genes (${formatMegabytes(result.bytes)})`,
  )
  return points
}

interface TranscriptLayout {
  readonly x: number
  readonly y: number
  readonly gene: number
  // -1 when the file has no `cell_id` column.
  readonly cell: number
}

function transcriptLayout(names: readonly string[], label: string): TranscriptLayout {
  const index = (name: string) => names.indexOf(name)
  const required = [
    MERSCOPE_TRANSCRIPT_COLUMNS.x,
    MERSCOPE_TRANSCRIPT_COLUMNS.y,
    MERSCOPE_TRANSCRIPT_COLUMNS.gene,
  ]
  const missing = required.filter((name) => index(name) < 0)

  if (missing.length > 0) {
    throw new Error(
      `${label} has no ${missing.join(', ')} column${missing.length === 1 ? '' : 's'}; MERSCOPE transcripts need ${required.join(', ')}.`,
    )
  }

  return {
    x: index(MERSCOPE_TRANSCRIPT_COLUMNS.x),
    y: index(MERSCOPE_TRANSCRIPT_COLUMNS.y),
    gene: index(MERSCOPE_TRANSCRIPT_COLUMNS.gene),
    cell: index(MERSCOPE_TRANSCRIPT_COLUMNS.cell),
  }
}

// Columns that grow as rows arrive; the file's row count is not known before
// it has been read.
class TranscriptColumns {
  rows = 0
  private kept = 0
  private x = new Float32Array(INITIAL_CAPACITY)
  private y = new Float32Array(INITIAL_CAPACITY)
  private tableRows = new Uint32Array(INITIAL_CAPACITY)
  private features = new Uint32Array(INITIAL_CAPACITY)
  private instances = new Int32Array(INITIAL_CAPACITY)
  private readonly featureCodes = new Map<string, number>()
  private readonly featureNames: string[] = []
  private readonly instanceCodes = new Map<string, number>()
  private readonly instanceNames: string[] = []

  add(fields: CsvFields, layout: TranscriptLayout): void {
    const row = this.rows
    this.rows += 1
    const px = fields.optionalNumber(layout.x)
    const py = fields.optionalNumber(layout.y)

    // Rows without both coordinates are left out, as SpatialData's are.
    if (px === null || py === null || !Number.isFinite(px) || !Number.isFinite(py)) {
      return
    }

    if (this.kept === this.x.length) {
      this.grow()
    }

    const index = this.kept
    this.x[index] = px
    this.y[index] = py
    this.tableRows[index] = row
    this.features[index] = this.featureCode(fields.text(layout.gene))

    if (layout.cell >= 0) {
      this.instances[index] = this.instanceCode(fields.text(layout.cell))
    }

    this.kept += 1
  }

  points(layout: TranscriptLayout | null): Omit<SpatialDataPoints, 'grid'> {
    const count = this.kept

    return {
      count,
      x: this.x.slice(0, count),
      y: this.y.slice(0, count),
      tableRows: this.tableRows.slice(0, count),
      features: this.features.slice(0, count),
      featureNames: this.featureNames,
      ...(layout === null || layout.cell < 0
        ? {}
        : {
            instances: this.instances.slice(0, count),
            instanceNames: this.instanceNames,
          }),
      skippedRows: this.rows - count,
    }
  }

  private featureCode(text: string): number {
    const name = text.trim() === '' ? MISSING_GENE : text
    let code = this.featureCodes.get(name)

    if (code === undefined) {
      code = this.featureNames.length
      this.featureCodes.set(name, code)
      this.featureNames.push(name)
    }

    return code
  }

  private instanceCode(text: string): number {
    const id = text.trim()

    if (id === '' || id === MERSCOPE_UNASSIGNED_CELL) {
      return -1
    }

    let code = this.instanceCodes.get(id)

    if (code === undefined) {
      code = this.instanceNames.length
      this.instanceCodes.set(id, code)
      this.instanceNames.push(id)
    }

    return code
  }

  private grow(): void {
    const capacity = this.x.length * 2
    this.x = grown(this.x, new Float32Array(capacity))
    this.y = grown(this.y, new Float32Array(capacity))
    this.tableRows = grown(this.tableRows, new Uint32Array(capacity))
    this.features = grown(this.features, new Uint32Array(capacity))
    this.instances = grown(this.instances, new Int32Array(capacity))
  }
}

function grown<Values extends Float32Array | Uint32Array | Int32Array>(
  values: Values,
  next: Values,
): Values {
  next.set(values)
  return next
}
