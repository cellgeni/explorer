// Reads a CosMx run's flat files: the count matrix and cell metadata, joined
// into a table, and the polygons file as cell outlines. Each CSV is streamed
// and gunzipped when its bytes are gzip; see cosmxFormat.ts.

import { datasetFetch } from '../data/datasetFetch'
import {
  streamCsvRows,
  type CsvFields,
  type CsvStreamOptions,
} from '../data/csvRowStream'
import { urlFileName as fileName } from '../data/urlFileName'
import { COSMX_CSV_MAX_BYTES } from './cosmxFiles'
import {
  CosmxExprMatBuilder,
  CosmxFovPositionsBuilder,
  CosmxMetadataBuilder,
  CosmxPolygonsBuilder,
  cosmxTable,
  type CosmxPixelSize,
  type CosmxTable,
} from './cosmxFormat'
import type { SpatialDataShapes } from './spatialDataShapes'

export interface CosmxTableFiles {
  readonly exprMat: string
  readonly metadata: string
  readonly fovPositions?: string
}

export interface ReadCosmxTableOptions {
  readonly files: CosmxTableFiles
  // A manifest's pixel size, which the FOV positions do not override.
  readonly micronsPerPixel?: number
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  readonly onProgress?: (message: string) => void
}

export type CosmxTableReader = (options: ReadCosmxTableOptions) => Promise<CosmxTable>

export interface ReadCosmxPolygonsOptions {
  readonly url: string
  readonly micronsPerPixel: number
  readonly fetcher?: typeof fetch
  readonly signal?: AbortSignal
  readonly onProgress?: (message: string) => void
}

export type CosmxPolygonsReader = (
  options: ReadCosmxPolygonsOptions,
) => Promise<SpatialDataShapes>

export class CosmxCsvTooLargeError extends Error {
  readonly url: string
  readonly byteLength: number

  constructor(url: string, byteLength: number) {
    super(
      `${fileName(url)} holds more than ${formatMegabytes(
        COSMX_CSV_MAX_BYTES,
      )} of CSV text, the browser load limit (${formatMegabytes(byteLength)} read).`,
    )
    this.name = 'CosmxCsvTooLargeError'
    this.url = url
    this.byteLength = byteLength
  }
}

export const readCosmxTable: CosmxTableReader = async (options) => {
  const fetcher = options.fetcher ?? datasetFetch
  const { files, onProgress, signal } = options
  const exprMatLabel = fileName(files.exprMat)
  const metadataLabel = fileName(files.metadata)
  const counts = new CosmxExprMatBuilder(exprMatLabel)
  const metadata = new CosmxMetadataBuilder(metadataLabel)
  const positions = new CosmxFovPositionsBuilder()
  const read = (url: string, builder: CsvBuilder) =>
    readCsv(url, builder, fetcher, { signal, onProgress })

  await Promise.all([
    read(files.exprMat, counts),
    read(files.metadata, metadata),
    files.fovPositions === undefined
      ? Promise.resolve()
      : read(files.fovPositions, positions).catch((error: unknown) => {
          // The FOV positions only give the pixel size; a run without them
          // still opens.
          signal?.throwIfAborted()
          onProgress?.(
            `CosMx ${fileName(files.fovPositions ?? '')} not read: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }),
  ])

  const fitted = positions.micronsPerPixel()
  const pixelSize: CosmxPixelSize =
    options.micronsPerPixel !== undefined
      ? { micronsPerPixel: options.micronsPerPixel, source: 'manifest' }
      : fitted !== null
        ? { micronsPerPixel: fitted, source: 'fov-positions' }
        : { micronsPerPixel: 1, source: 'unknown' }
  const built = counts.build()
  onProgress?.(
    `CosMx tables parsed: ${built.keys.length.toLocaleString()} cells × ${built.genes.length.toLocaleString()} targets${
      built.negativeProbeColumns + built.systemControlColumns > 0
        ? ` (+${(built.negativeProbeColumns + built.systemControlColumns).toLocaleString()} controls)`
        : ''
    }; ${
      pixelSize.source === 'unknown'
        ? 'pixel size unknown'
        : `${pixelSize.micronsPerPixel} µm per pixel (${pixelSize.source})`
    }`,
  )

  return cosmxTable(built, metadata.build(), pixelSize, metadataLabel)
}

export const readCosmxPolygons: CosmxPolygonsReader = async (options) => {
  const fetcher = options.fetcher ?? datasetFetch
  const label = fileName(options.url)
  const builder = new CosmxPolygonsBuilder(label, options.micronsPerPixel)
  await readCsv(options.url, builder, fetcher, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
  })
  const shapes = builder.build()
  options.onProgress?.(
    `CosMx ${label}: ${shapes.ids.length.toLocaleString()} outlines, ${builder.vertexCount.toLocaleString()} vertices`,
  )

  return shapes
}

interface CsvBuilder {
  header(names: readonly string[]): void
  row(fields: CsvFields, row: number): void
}

async function readCsv(
  url: string,
  builder: CsvBuilder,
  fetcher: typeof fetch,
  options: {
    readonly signal?: AbortSignal | undefined
    readonly onProgress?: ((message: string) => void) | undefined
  },
): Promise<void> {
  const { signal, onProgress } = options
  const response = await fetcher(url, signal === undefined ? {} : { signal })

  if (!response.ok) {
    throw new Error(`${fileName(url)} returned HTTP ${response.status}.`)
  }

  const body = response.body ?? new Response(await response.arrayBuffer()).body

  if (body === null) {
    throw new Error(`${fileName(url)} is empty.`)
  }

  const streamOptions: CsvStreamOptions = {
    label: fileName(url),
    maxBytes: COSMX_CSV_MAX_BYTES,
    tooLarge: (bytes) => new CosmxCsvTooLargeError(url, bytes),
    ...(signal === undefined ? {} : { signal }),
  }
  const result = await streamCsvRows(
    body,
    (names) => {
      builder.header(names)
    },
    (fields, row) => {
      builder.row(fields, row)
    },
    streamOptions,
  )

  onProgress?.(
    `CosMx ${fileName(url)} read: ${result.rows.toLocaleString()} rows, ${formatMegabytes(result.bytes)}`,
  )
}

export function formatMegabytes(byteLength: number): string {
  return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`
}

export { fileName }
