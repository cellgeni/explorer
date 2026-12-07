import { asyncBufferFromUrl } from 'hyparquet'
import { datasetFileAbsent, datasetFileLabelFor, datasetFileUrlFor } from './datasetFiles'
import {
  clearCellFeatureMatrixZarrCache,
  warmCellFeatureMatrixZarr,
  type CellFeatureMatrixZarrCapability,
} from './gex'
import {
  DEFAULT_PARQUET_FOOTER_CACHE_BYTES,
  cacheFooterByteRanges,
  defaultPersistentByteRangeCache,
  fetchKeepingValidator,
} from './persistentByteRangeCache'
import { assertHttpRangeSupport } from './rangeSupport'
import { cachedXeniumDataset } from './xeniumDatasetCache'
import type { AsyncBuffer } from 'hyparquet'
import type { DatasetRangeValidator } from './datasetOverview'
import type { XeniumDataset } from '../datasets/xeniumDataset'
import { throwIfAborted } from '../utils/abort'

export interface WarmDatasetForRoiOptions {
  readonly getDataset?: (baseUrl: string) => XeniumDataset | Promise<XeniumDataset>
  readonly validateRangeSupport?: DatasetRangeValidator
  readonly warmMatrix?: (url: string) => Promise<CellFeatureMatrixZarrCapability | void>
  readonly onCellFeatureMatrixCapability?: (
    capability: CellFeatureMatrixZarrCapability,
  ) => void
  readonly prefetchParquetFooter?: (
    url: string,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<void>
  readonly signal?: AbortSignal
}

export interface WarmDatasetForRoiResult {
  readonly cellFeatureMatrix: CellFeatureMatrixZarrCapability | null
}

export async function warmDatasetForRoi(
  baseUrl: string,
  options: WarmDatasetForRoiOptions = {},
): Promise<WarmDatasetForRoiResult> {
  const validateRangeSupport = options.validateRangeSupport ?? assertHttpRangeSupport
  const warmMatrix = options.warmMatrix ?? warmCellFeatureMatrixZarr
  const cellsUrl = datasetFileUrlFor(baseUrl, 'cells')
  const boundariesUrl = datasetFileUrlFor(baseUrl, 'cellBoundaries')
  const matrixUrl = datasetFileUrlFor(baseUrl, 'cellFeatureMatrix')
  const datasetPromise =
    options.getDataset === undefined
      ? cachedXeniumDataset(baseUrl)
      : Promise.resolve(options.getDataset(baseUrl))

  // Without the Zarr matrix, as the manifest declares, expression is read
  // from cell_feature_matrix.h5 when first asked for.
  const matrixAbsent = datasetFileAbsent(baseUrl, 'cellFeatureMatrix')

  clearCellFeatureMatrixZarrCache(matrixUrl)
  const matrixWarmup = matrixAbsent
    ? Promise.resolve(null)
    : warmMatrix(matrixUrl).then((capability) => {
        const normalizedCapability = capability ?? null

        if (normalizedCapability !== null) {
          options.onCellFeatureMatrixCapability?.(normalizedCapability)
        }

        return normalizedCapability
      })

  const [, , , cellFeatureMatrix] = await Promise.all([
    datasetPromise.then((dataset) => dataset.warm()),
    warmRangeReadableFile(
      cellsUrl,
      datasetFileLabelFor(baseUrl, 'cells'),
      validateRangeSupport,
      options,
    ),
    matrixAbsent
      ? undefined
      : warmRangeReadableDatasetFile(
          matrixUrl,
          datasetFileLabelFor(baseUrl, 'cellFeatureMatrix'),
          validateRangeSupport,
          options,
        ),
    matrixWarmup,
    datasetFileAbsent(baseUrl, 'cellBoundaries')
      ? undefined
      : warmRangeReadableFile(
          boundariesUrl,
          datasetFileLabelFor(baseUrl, 'cellBoundaries'),
          validateRangeSupport,
          options,
        ).catch(noop),
  ])
  throwIfAborted(options.signal)

  return { cellFeatureMatrix }
}

async function warmRangeReadableDatasetFile(
  url: string,
  label: string,
  validateRangeSupport: DatasetRangeValidator,
  options: { readonly signal?: AbortSignal },
): Promise<void> {
  await validateRangeSupport(url, {
    label,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)
}

async function warmRangeReadableFile(
  url: string,
  label: string,
  validateRangeSupport: DatasetRangeValidator,
  options: {
    readonly prefetchParquetFooter?: (
      url: string,
      options?: { readonly signal?: AbortSignal },
    ) => Promise<void>
    readonly signal?: AbortSignal
  },
): Promise<void> {
  await validateRangeSupport(url, {
    label,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  throwIfAborted(options.signal)
  await (options.prefetchParquetFooter ?? prefetchParquetFooter)(url, {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
}

async function prefetchParquetFooter(
  url: string,
  options: { readonly signal?: AbortSignal },
): Promise<void> {
  const fetcher = fetchKeepingValidator()
  const file = await asyncBufferFromUrl({
    url,
    fetch: fetcher.fetch,
    ...(options.signal === undefined ? {} : { requestInit: { signal: options.signal } }),
  })
  const cachedFile = cacheFooterByteRanges(file, {
    cache: defaultPersistentByteRangeCache(),
    url,
    validator: fetcher.validator(),
    fetcher: fetcher.fetch,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }) as AsyncBuffer
  const start = Math.max(0, cachedFile.byteLength - DEFAULT_PARQUET_FOOTER_CACHE_BYTES)

  await cachedFile.slice(start, cachedFile.byteLength)
  throwIfAborted(options.signal)
}

function noop(): void {}
