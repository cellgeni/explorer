import { firstUrlIn, insecureRequestAction } from './insecureRequest'
import { isWorkerStartError } from '../../workers/workerStartError'
import { APP_UPDATED_ACTION, isStaleChunkError } from './staleChunk'
import { textWithoutCredentials } from '../../utils/urlCredentials'

export type LoadErrorCode =
  | 'network'
  | 'http'
  | 'range-not-supported'
  | 'size-limit'
  | 'unsupported'
  // Dataset detection (15.1-E): nothing at the address, credentials needed,
  // or no response at all (CORS or network).
  | 'not-found'
  | 'access-denied'
  | 'blocked'
  | 'parquet-decode'
  | 'manifest'
  | 'decode'
  // A lazily loaded part of the app is gone after a deploy (staleChunk.ts),
  // or a worker did not start (workerStartError.ts): both need a reload.
  | 'app-updated'
  | 'unknown'

export type LoadErrorSource =
  | 'Dataset overview'
  | 'Morphology image'
  | 'Image tiles'
  | 'Cell boundaries'
  | 'Nucleus boundaries'
  | 'Gene panel'
  | 'Annotations'
  | 'Embeddings'
  | 'ROI cells'
  | 'ROI genes'
  | 'ROI transcripts'
  | 'Transcripts'
  | 'Gene expression'
  | 'Magic lens'
  | 'Cell details'
  | 'Cell transcripts'
  | 'Dataset diagnostics'
  | 'Store structure'
  | 'Folder listing'

export interface StructuredLoadError {
  readonly source: LoadErrorSource
  readonly code: LoadErrorCode
  readonly title: string
  readonly message: string
  readonly action: string
  readonly detail?: string
}

export function isStructuredLoadError(
  error: StructuredLoadError | null,
): error is StructuredLoadError {
  return error !== null
}

export function collectStructuredLoadErrors(
  states: readonly ErrorStateSummary[],
): readonly StructuredLoadError[] {
  return states.flatMap((state) =>
    state.status === 'error' && state.error !== undefined ? [state.error] : [],
  )
}

interface ErrorStateSummary {
  readonly status: string
  readonly error?: StructuredLoadError
}

export function formatStructuredError(error: StructuredLoadError): string {
  return `${error.title}: ${error.message}`
}

export interface LoadErrorContext {
  // The address being read, for errors that do not name one.
  readonly url?: string
  // The page's own address. Defaults to the current location.
  readonly pageUrl?: string
}

const SERVER_ERROR_ACTION =
  'The host failed to serve the file. Retry; if it keeps failing, check the server, gateway, or object store hosting the dataset.'
const ACCESS_DENIED_ACTION =
  'Make the files public, or open them through a public or presigned address.'
const RATE_LIMITED_ACTION =
  'The host is limiting how often it is read. Wait a minute, then reload.'
const HOST_NOT_RESPONDING_ACTION =
  'Check the address and the network connection, then load again. Run Diagnostics shows each request.'
const NETWORK_FAILED_ACTION = 'Check dataset URL, CORS, and network access.'
// The start screen's and Open Another Dataset's credentials form, by the
// name it shows (DatasetInfoBlocks.tsx).
const PRIVATE_BUCKET_FORM = 'Credentials for a private bucket'

const CHOSEN_READER_TITLE = 'Not readable with the chosen reader'
const CHOSEN_READER_ACTION =
  'Choose Detect automatically, or another reader, from the cog at the end of the address field.'

// A load that used a reader chosen in place of detection says so: the
// address may open once detected, or with another reader.
export function withChosenReader(
  error: StructuredLoadError,
  readerName: string,
): StructuredLoadError {
  return error.title === CHOSEN_READER_TITLE
    ? error
    : {
        ...error,
        action: `${error.action} The address was opened with the ${readerName} reader: ${CHOSEN_READER_ACTION.charAt(0).toLowerCase()}${CHOSEN_READER_ACTION.slice(1)}`,
      }
}

export function createStructuredLoadError(
  source: LoadErrorSource,
  error: unknown,
  context: LoadErrorContext = {},
): StructuredLoadError {
  // What is shown, and what is classified: the message without the credentials
  // of any address in it (a signature, a token), which shows on screen. The
  // wording is the error's own, and the scheme and host stay.
  const message = withoutQueryText(textWithoutCredentials(readErrorMessage(error)))
  const normalizedMessage = message.toLowerCase()
  const names = errorNames(error)
  const detail = readErrorDetail(error)
  const fetchFailureStatus = readFetchFailureStatus(normalizedMessage)
  // 403, 404 and 5xx mean the file was never served, however it was read.
  const failedReadStatus =
    readRangeReadFailureStatus(normalizedMessage) ?? fetchFailureStatus
  const detection = readDatasetDetectionError(error)
  // Replaces the CORS advice when a read that got no response went from this
  // HTTPS page to a plain-http address (src/features/errors/insecureRequest.ts).
  const insecureAction = insecureRequestAction(
    detection?.checked[0]?.url ?? firstUrlIn(message) ?? context.url,
    context.pageUrl ?? currentPageUrl(),
  )

  if (detection !== null) {
    return datasetDetectionLoadError(source, message, detection, insecureAction)
  }

  // DatasetAddressError (src/datasets/datasetDetectionError.ts): nothing was
  // requested, so this comes before the network advice.
  if (error instanceof Error && error.name === 'DatasetAddressError') {
    return withOptionalDetail(
      {
        source,
        code: 'not-found',
        title: 'Not a web address',
        message,
        action:
          'Enter the full address, starting with https:// (or http:// for a server on this computer).',
      },
      detail,
    )
  }

  // S3AddressError (src/utils/s3Address.ts): an s3:// address, or its
  // endpoint settings, that make no address to read. Nothing was requested.
  if (error instanceof Error && error.name === 'S3AddressError') {
    return withOptionalDetail(
      {
        source,
        code: 'not-found',
        title: 'S3 address cannot be read',
        message,
        action:
          'Check the bucket and key, and the S3 endpoint, region and addressing beside the address.',
      },
      detail,
    )
  }

  // S3AccessError (src/data/s3Access.ts): a private bucket's read that could
  // not be signed, was refused for its credentials, or was redirected. Its
  // message names the bucket, never a signed address.
  if (error instanceof Error && error.name === 'S3AccessError') {
    const needsCredentials = (error as { needsCredentials?: unknown }).needsCredentials
    return withOptionalDetail(
      {
        source,
        code: 'access-denied',
        title:
          needsCredentials === true
            ? 'Private bucket needs credentials'
            : 'Private bucket read failed',
        message,
        action:
          needsCredentials === true
            ? `Give credentials for the bucket under ${PRIVATE_BUCKET_FORM}, below the address, then load again.`
            : 'Check the S3 endpoint, region and addressing beside the address, and the computer’s clock.',
      },
      detail,
    )
  }

  // DatasetAddressCredentialsError: nothing was requested either (S3).
  if (error instanceof Error && error.name === 'DatasetAddressCredentialsError') {
    return withOptionalDetail(
      {
        source,
        code: 'access-denied',
        title: 'Address has a password',
        message,
        action:
          'Remove the user name and password from the address. Use a public address, or a presigned (signed) address from the host, instead.',
      },
      detail,
    )
  }

  // Before the network advice: the browser reports a missing chunk as a
  // failed fetch, but the dataset is not at fault.
  if (isStaleChunkError(error)) {
    return withOptionalDetail(
      {
        source,
        code: 'app-updated',
        title: 'The app was updated',
        message,
        action: APP_UPDATED_ACTION,
      },
      detail,
    )
  }

  // Before the decode advice: every tile's worker fails the same way.
  if (isWorkerStartError(error)) {
    return withOptionalDetail(
      {
        source,
        code: 'app-updated',
        title: 'A background worker did not start',
        message,
        action:
          'Reload the page to start the workers again. If it keeps failing, check that the page is allowed to run workers.',
      },
      detail,
    )
  }

  if (failedReadStatus === 403 || failedReadStatus === 404) {
    return withOptionalDetail(
      {
        source,
        code: 'http',
        title: 'File not found or not readable',
        message,
        action:
          failedReadStatus === 403
            ? 'Check the file path and that the object is publicly readable. Buckets that deny listing return HTTP 403 for missing files.'
            : 'Check the file path, then reload.',
      },
      detail,
    )
  }

  // Thrown when the dataset folder's index page does not list the file
  // (src/data/folderListing.ts), and when a request failed without a response
  // on a host that hides its error responses (src/data/hostResponses.ts).
  if (error instanceof Error && error.name === 'FileNotListedError') {
    return withOptionalDetail(
      {
        source,
        code: 'http',
        title: 'File not found',
        message,
        action: 'Check the file path, then reload.',
      },
      detail,
    )
  }

  // Thrown by detection for an address the reader chosen for it cannot open,
  // such as a zip that holds another platform's data
  // (src/datasets/datasetDetectionError.ts).
  if (error instanceof Error && error.name === 'DatasetReaderError') {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: CHOSEN_READER_TITLE,
        message,
        action: CHOSEN_READER_ACTION,
      },
      detail,
    )
  }

  // Thrown by detection for a zip that holds nothing read from a zip, such as
  // a zipped Xenium run (src/datasets/datasetDetectionError.ts).
  if (error instanceof Error && error.name === 'UnsupportedZipError') {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'Zip contents not supported',
        message,
        action:
          'Unzip it, host the folder, and open the folder. A zip opens only when it holds a SpatialData store, an OME-Zarr image, or an Atera run.',
      },
      detail,
    )
  }

  // Thrown by detection for a folder listing several CosMx runs
  // (src/datasets/datasetDetectionError.ts).
  if (error instanceof Error && error.name === 'CosmxRunChoiceError') {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'Several CosMx runs',
        message,
        action:
          "Open one run by the address of its exprMat file; the run's other files are found beside it.",
      },
      detail,
    )
  }

  // A Visium tissue image or other flat image the browser could not load
  // (src/rendering/morphologyTileStore.ts).
  if (error instanceof Error && error.name === 'FlatImageLoadError') {
    return withOptionalDetail(
      {
        source,
        code: 'decode',
        title: 'Image could not be loaded',
        message,
        action:
          'Check that the image is at this address and that its host allows reads from this site (CORS). The browser reports a missing, blocked or damaged image the same way.',
      },
      detail,
    )
  }

  // Thrown by Browse Store (src/zarr/zarrStructure.ts) when no metadata file
  // answers at the address.
  if (error instanceof Error && error.name === 'ZarrStructureNotFoundError') {
    return withOptionalDetail(
      {
        source,
        code: 'not-found',
        title: 'No Zarr store at this address',
        message,
        action:
          "Check that the address is the store's folder, the one holding zarr.json or .zgroup, and that its files are publicly readable. Buckets that deny listing answer HTTP 403 for missing files.",
      },
      detail,
    )
  }

  // Thrown when DuckDB cannot download one of its extensions
  // (src/data/duckdb.ts).
  if (error instanceof Error && error.name === 'DuckDbExtensionLoadError') {
    return withOptionalDetail(
      {
        source,
        code: 'network',
        title: 'DuckDB extension did not load',
        message,
        action:
          'DuckDB downloads its extensions from extensions.duckdb.org. Check that this network can reach it, then try again.',
      },
      detail,
    )
  }

  // Thrown by Browse File (src/data/parquetStructure.ts).
  if (error instanceof Error && error.name === 'ParquetFileNotFoundError') {
    return withOptionalDetail(
      {
        source,
        code: 'not-found',
        title: 'No Parquet file at this address',
        message,
        action:
          'Check the address and that the file is publicly readable. Buckets that deny listing answer HTTP 403 for missing files, and a dataset written as a folder of parts, such as SpatialData points, is browsed one part at a time.',
      },
      detail,
    )
  }

  if (error instanceof Error && error.name === 'NotParquetFileError') {
    return withOptionalDetail(
      {
        source,
        code: 'decode',
        title: 'Not a Parquet file',
        message,
        action:
          'Parquet files end with the bytes PAR1. Check that the address is the file itself, not a page about it.',
      },
      detail,
    )
  }

  // Thrown by Browse File for HDF5 files (src/data/h5Structure.ts).
  if (error instanceof Error && error.name === 'H5FileNotFoundError') {
    return withOptionalDetail(
      {
        source,
        code: 'not-found',
        title: 'No HDF5 file at this address',
        message,
        action:
          'Check the address and that the file is publicly readable. Buckets that deny listing answer HTTP 403 for missing files.',
      },
      detail,
    )
  }

  if (error instanceof Error && error.name === 'NotH5FileError') {
    return withOptionalDetail(
      {
        source,
        code: 'decode',
        title: 'Not an HDF5 file',
        message,
        action:
          'HDF5 found no file signature in it. Check that this is the file itself, not a page about it.',
      },
      detail,
    )
  }

  if (error instanceof Error && error.name === 'H5RangeRequiredError') {
    return withOptionalDetail(
      {
        source,
        code: 'range-not-supported',
        title: 'The file cannot be read in parts',
        message,
        action:
          'Browse File reads HDF5 files by range. Host the file where range requests are answered and Content-Range or Content-Length is readable across origins.',
      },
      detail,
    )
  }

  // Thrown by a read of an H5AD file that may only be by range
  // (src/datasets/h5adFormat.ts): the host does not answer ranges, and the
  // file is not downloaded whole for it.
  if (names.includes('H5adRangeOnlyError')) {
    return withOptionalDetail(
      {
        source,
        code: 'range-not-supported',
        title: 'The file cannot be read in parts',
        message,
        action:
          'This file is large and its host does not answer range requests, so it is not downloaded whole here. Host it where range requests are answered, or open it on its own.',
      },
      detail,
    )
  }

  // Thrown in an H5 file worker (src/workers/h5FileCore.ts) for a file that
  // cannot be read by range and is over the limit for a whole download.
  if (names.includes('H5WholeFileTooLargeError')) {
    return withOptionalDetail(
      {
        source,
        code: 'size-limit',
        title: 'File too large to download whole',
        message,
        action:
          'The host did not answer range requests or give the size of the file, so it would have to be downloaded whole, which is over the limit. Host it where range requests are answered and its size is readable.',
      },
      detail,
    )
  }

  // Thrown for a zip whose directory or entry is over what the reader accepts,
  // or says what cannot be true of the file (src/data/zipArchive.ts).
  const zipKind = zipArchiveErrorKind(error)

  if (zipKind === 'too-large') {
    return withOptionalDetail(
      {
        source,
        code: 'size-limit',
        title: 'Zip directory or entry too large',
        message,
        action:
          'The zip lists more files than this reader accepts, or one file in it is larger than a read allows. Unzip it and host the folder, or split the data over several zips.',
      },
      detail,
    )
  }

  if (zipKind === 'damaged') {
    return withOptionalDetail(
      {
        source,
        code: 'decode',
        title: 'Zip archive damaged or cut short',
        message,
        action:
          'The zip directory says what cannot be true of the file. Check that the upload finished and that nothing on the way changed the file, then upload it again.',
      },
      detail,
    )
  }

  if (error instanceof Error && error.name === 'LikelyMissingFileError') {
    return withOptionalDetail(
      {
        source,
        code: 'http',
        title: 'File most likely missing',
        message,
        action:
          'Check that the file exists at this path. If it does, check the network connection and the CORS rules for this file on the host.',
      },
      detail,
    )
  }

  if (failedReadStatus !== undefined && isServerErrorStatus(failedReadStatus)) {
    return withOptionalDetail(
      {
        source,
        code: 'http',
        title: 'Host server error',
        message,
        action: SERVER_ERROR_ACTION,
      },
      detail,
    )
  }

  // Thrown by detection for a dataset manifest (explorer.json) that cannot be
  // read or does not validate. Matched by name to keep this module free of
  // data-layer imports.
  if (error instanceof Error && error.name === 'DatasetManifestError') {
    if (isManifestReadError(normalizedMessage)) {
      return withOptionalDetail(
        manifestReadError(source, message, normalizedMessage, insecureAction),
        detail,
      )
    }

    const fileHostError = manifestFileHostError(
      source,
      message,
      normalizedMessage,
      insecureAction,
    )

    if (fileHostError !== undefined) {
      return withOptionalDetail(fileHostError, detail)
    }

    return withOptionalDetail(
      {
        source,
        code: 'manifest',
        title: 'Dataset manifest is invalid',
        message,
        action:
          'Fix the field named in the message, or remove the manifest to load the dataset by its standard file names.',
      },
      detail,
    )
  }

  const rangeReadStatus = readRangeReadFailureStatus(normalizedMessage)

  if (
    rangeReadStatus !== undefined &&
    rangeReadStatus !== 200 &&
    normalizedMessage.includes('expected http 206')
  ) {
    return withOptionalDetail(
      { source, ...httpStatusError(rangeReadStatus), message },
      detail,
    )
  }

  if (
    normalizedMessage.includes('cannot be range-read') ||
    normalizedMessage.includes('expected http 206') ||
    /\bignored (?:the|a) range request\b/.test(normalizedMessage)
  ) {
    return withOptionalDetail(
      {
        source,
        code: 'range-not-supported',
        title: 'Byte-range requests blocked',
        message,
        action:
          insecureAction !== undefined &&
          normalizedMessage.includes('before an http response')
            ? insecureAction
            : 'Configure the host to return HTTP 206 for Range requests.',
      },
      detail,
    )
  }

  // A reply to a range request that was not the range asked for: a 206 whose
  // Content-Range names other bytes, or whose body is of another length
  // (src/data/hostResponses.ts; a zip keeps it as the cause of its own error).
  // Its error statuses were classified above, and by status below.
  if (names.includes('RangeReplyError') && fetchFailureStatus === undefined) {
    return withOptionalDetail(
      {
        source,
        code: 'range-not-supported',
        title: 'Range reply is not the range asked for',
        message,
        action:
          'The host, or a proxy or CDN in front of it, answered a Range request with other bytes than the range asked for, or with a body of another length. Check that it answers ranges exactly, then load again.',
      },
      detail,
    )
  }

  // A 206 body that ended before the length its headers gave, again after the
  // read was tried again (src/data/fetchRetry.ts).
  if (names.includes('TruncatedBodyError')) {
    return withOptionalDetail(
      {
        source,
        code: 'network',
        title: 'Reply ended early',
        message,
        action:
          'The connection or the host ended a reply before it was complete, and did so again when the read was tried again. Check the network connection and the host, then load again.',
      },
      detail,
    )
  }

  if (isIncompleteZarrStoreError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'http',
        title: 'Store objects missing or unreadable',
        message,
        action:
          'Check that every object in the store finished uploading and is publicly readable, then reload. Diagnose Dataset lists the missing chunks.',
      },
      detail,
    )
  }

  const httpStatus =
    /\bhttp\s+(\d{3})\b/i.exec(message)?.[1] ?? fetchFailureStatus?.toString()

  if (httpStatus !== undefined) {
    return withOptionalDetail(
      { source, ...httpStatusError(Number(httpStatus)), message },
      detail,
    )
  }

  // A read whose last attempt went 30 s without bytes (fetchWithRetry, O7),
  // also when a reader has wrapped it as a failed fetch.
  if (isRequestTimeout(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'network',
        title: 'Host not responding',
        message,
        action: HOST_NOT_RESPONDING_ACTION,
      },
      detail,
    )
  }

  if (isTypeErrorLike(error) || isNetworkErrorMessage(normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'network',
        title: 'Network request failed',
        message,
        action: insecureAction ?? NETWORK_FAILED_ACTION,
      },
      detail,
    )
  }

  if (isParquetDecodeError(source, normalizedMessage)) {
    // The file the reader names, such as Visium HD's tissue_positions.parquet;
    // a bare decoder message is about the overview's cells.parquet.
    const file = /\bunable to decode ([^\s:]+\.parquet)\b/i.exec(message)?.[1]

    return withOptionalDetail(
      {
        source,
        code: 'parquet-decode',
        title: `${file ?? 'cells.parquet'} decode failed`,
        message:
          file === undefined
            ? `The overview cells.parquet file was reachable, but the browser Parquet reader could not decode it: ${withFullStop(message)}`
            : message,
        action:
          file === undefined || file === 'cells.parquet'
            ? 'Rewrite cells.parquet with a browser-compatible Parquet encoding or use an alternate overview reader for this dataset.'
            : `Rewrite ${file} with a browser-compatible Parquet encoding.`,
      },
      detail,
    )
  }

  if (
    source === 'ROI genes' &&
    isUnsupportedRoiGeneStatsError(error, normalizedMessage)
  ) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'ROI gene matrix unavailable',
        message,
        action:
          'Host a readable cell_feature_matrix.h5 for older XOA output; native CSC Zarr remains the fast path when available.',
      },
      detail,
    )
  }

  if (isSegmentationGeojsonBudgetError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'Segmentation GeoJSON over budget',
        message,
        action:
          'Raise or remove the Visium HD segmentation GeoJSON budget, or provide a smaller segmentation source.',
      },
      detail,
    )
  }

  if (isFullFileMatrixBudgetError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'Expression matrix over budget',
        message,
        action:
          'Use a smaller interactive matrix source or add a range-readable sparse matrix reader before enabling this expression overlay.',
      },
      detail,
    )
  }

  if (isSpatialDataConsolidatedMetadataError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'SpatialData metadata not consolidated',
        message,
        action:
          'Re-write the store with consolidated Zarr metadata, for example sdata.write(path, consolidate_metadata=True) or zarr.consolidate_metadata(path).',
      },
      detail,
    )
  }

  // An obsm matrix whose every row is NaN or infinite (h5adDataset.ts).
  if (source === 'Embeddings' && normalizedMessage.includes('places no cells')) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'Embedding has no coordinates',
        message,
        action: 'Pick another embedding view: retrying reads the same values.',
      },
      detail,
    )
  }

  if (isH5adAllGeneCscMatrixUnsupportedError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'H5AD cell profile unavailable',
        message,
        action:
          'Use selected-gene expression for this H5AD, or write its /X as a row-major CSR or dense matrix for full selected-cell profiles.',
      },
      detail,
    )
  }

  if (isH5adDenseCellProfileOverBudgetError(error, normalizedMessage)) {
    const chunkedByGene = normalizedMessage.includes('chunked by gene')

    return withOptionalDetail(
      {
        source,
        code: 'size-limit',
        title: chunkedByGene
          ? 'Expression matrix chunked by gene'
          : 'Expression matrix chunks too large',
        message,
        action: `${
          chunkedByGene
            ? 'Colour cells by selected genes instead: each gene reads only its own chunks. '
            : ''
        }For cell profiles and ROI genes, rewrite /X in chunks of a few cells by every gene, such as adata.write_zarr(path, chunks=(1000, adata.n_vars)).`,
      },
      detail,
    )
  }

  if (isH5adReferenceUnavailableError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'size-limit',
        title: 'H5AD reference file unavailable',
        message,
        action:
          'Host the H5AD file where it answers Range requests, or host a DATASET.h5ad.json reference or a DATASET.h5ad.icechunk repository next to it; scripts/make_h5ad_reference.py writes either.',
      },
      detail,
    )
  }

  if (isH5adFileSizeLimitError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'size-limit',
        title: 'H5AD file too large',
        message,
        action:
          'The file was not loaded. Host it where it answers Range requests, or use an H5AD file of 300 MB or smaller.',
      },
      detail,
    )
  }

  if (isBrowserLoadLimitError(error, normalizedMessage)) {
    return withOptionalDetail(
      {
        source,
        code: 'size-limit',
        title: 'File too large to load',
        message,
        action:
          'The file was not loaded, and retrying will not help: it is read whole, which the browser allows up to 300 MiB. Save the data as H5AD or AnnData Zarr, which are read in parts.',
      },
      detail,
    )
  }

  if (
    normalizedMessage.includes('experiment.xenium') ||
    normalizedMessage.includes('no supported xenium ome-tiff')
  ) {
    return withOptionalDetail(
      {
        source,
        code: 'manifest',
        title: 'Dataset manifest is incomplete',
        message,
        action: 'Verify experiment.xenium lists the files needed by this layer.',
      },
      detail,
    )
  }

  // rangeSupport's error for a host that answered a file's address with a
  // web page, as a server that answers every address does (ISS-136).
  if (normalizedMessage.includes('with a web page, not the file')) {
    // Names the address that was typed, not a file detection looked for
    // under it, such as its cells.parquet, which the user never typed.
    const typed =
      context.url === undefined ? undefined : textWithoutCredentials(context.url)
    const probed = firstUrlIn(message)
    const underTyped =
      typed !== undefined &&
      probed !== undefined &&
      probed.startsWith(`${typed.replace(/\/+$/, '')}/`)
    return withOptionalDetail(
      {
        source,
        code: 'not-found',
        title: 'Web page, not a dataset file',
        message: underTyped
          ? `The host answered ${typed} with a web page, not a dataset, so the address is most likely wrong.`
          : message,
        action:
          'Check the address and its file name: this host answers an address it has no file for with a web page.',
      },
      detail,
    )
  }

  // h5FileCore's error for bytes HDF5 cannot open: the address names another
  // kind of file, so a retry cannot help (ISS-040).
  if (normalizedMessage.includes('not a readable hdf5 file')) {
    return withOptionalDetail(
      {
        source,
        code: 'unsupported',
        title: 'Not an HDF5 file',
        message,
        action:
          'Check that the address links to the .h5ad or .h5 file itself, not to a web page or another kind of file.',
      },
      detail,
    )
  }

  if (normalizedMessage.includes('decode') || normalizedMessage.includes('tile')) {
    return withOptionalDetail(
      {
        source,
        code: 'decode',
        title: 'Image tile decode failed',
        message,
        action: 'Retry at this zoom level or disable the morphology image layer.',
      },
      detail,
    )
  }

  return withOptionalDetail(
    {
      source,
      code: 'unknown',
      title: 'Unexpected load error',
      message,
      action: 'Retry the request after checking the dataset URL.',
    },
    detail,
  )
}

// The names of an error and of the errors behind it (`cause`), so that an error
// a reader wraps keeps the class that explains it.
function errorNames(error: unknown): readonly string[] {
  const names: string[] = []
  let current: unknown = error

  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    names.push(current.name)
    current = current.cause
  }

  return names
}

// ZipArchiveError's kind of fault (src/data/zipArchive.ts), matched by name to
// keep this module free of data-layer imports.
function zipArchiveErrorKind(error: unknown): 'too-large' | 'damaged' | undefined {
  if (!(error instanceof Error) || error.name !== 'ZipArchiveError') {
    return undefined
  }

  const { kind } = error as { readonly kind?: unknown }

  return kind === 'too-large' || kind === 'damaged' ? kind : undefined
}

// A request that got no answer at all, as the browser reports a network
// failure or a refused (CORS) read.
export function isNetworkFailure(error: unknown): boolean {
  return (
    isTypeErrorLike(error) || isNetworkErrorMessage(readErrorMessage(error).toLowerCase())
  )
}

function isTypeErrorLike(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'name' in error &&
    error.name === 'TypeError'
  )
}

function isRequestTimeout(error: unknown, normalizedMessage: string): boolean {
  return (
    (error instanceof Error && error.name === 'TimeoutError') ||
    /\brequest timed out\b/.test(normalizedMessage)
  )
}

function isNetworkErrorMessage(normalizedMessage: string): boolean {
  return (
    normalizedMessage.includes('failed to fetch') ||
    normalizedMessage.includes('load failed') ||
    normalizedMessage.includes('network request failed') ||
    normalizedMessage.includes('networkerror')
  )
}

function currentPageUrl(): string | undefined {
  return typeof location === 'undefined' ? undefined : location.href
}

// DuckDB's generic "Invalid Error: " and the lines of the query it appends
// ("LINE 13: FROM read_parquet( ? ) AS b" and a caret under it) say nothing
// to the reader, and a screen reader reads them out (a11y-ui review
// ISS-199). The file and the cause stay.
export function withoutQueryText(message: string): string {
  return message
    .replace(/\s*\bLINE \d+:[^\n]*(?:\n[ \t]*\^[ \t]*)?/g, '')
    .replace(/\bInvalid Error: /g, '')
    .trim()
}

export function readErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }

  return 'Unknown dataset error'
}

// The status a Range probe (src/data/rangeSupport.ts) or TIFF Range read
// received. A 404, a 403 from buckets that deny listing, or a 5xx means the file
// was never served, so the host's Range support was not tested.
function readRangeReadFailureStatus(normalizedMessage: string): number | undefined {
  const status =
    /\b(?:range probe|expected http 206)\b.*\breceived (?:http )?(\d{3})\b/.exec(
      normalizedMessage,
    )?.[1]

  return status === undefined ? undefined : Number(status)
}

// For a failed read that names its HTTP status and that no reader explains.
function httpStatusError(
  status: number,
): Pick<StructuredLoadError, 'code' | 'title' | 'action'> {
  if (status === 401) {
    return { code: 'access-denied', title: 'Access denied', action: ACCESS_DENIED_ACTION }
  }

  if (status === 429) {
    return { code: 'http', title: 'Too many requests', action: RATE_LIMITED_ACTION }
  }

  return {
    code: 'http',
    title: `HTTP ${status} response`,
    action: isServerErrorStatus(status)
      ? SERVER_ERROR_ACTION
      : 'Check the dataset URL and object permissions.',
  }
}

function isServerErrorStatus(status: number): boolean {
  return status >= 500 && status <= 599
}

function isUnsupportedRoiGeneStatsError(
  error: unknown,
  normalizedMessage: string,
): boolean {
  return (
    (error instanceof Error && error.name === 'UnsupportedRoiGeneStatsMatrixError') ||
    normalizedMessage.includes('native csc arrays in cell_feature_matrix.zarr.zip') ||
    normalizedMessage.includes('readable cell_feature_matrix.h5 fallback')
  )
}

function isFullFileMatrixBudgetError(error: unknown, normalizedMessage: string): boolean {
  return (
    (error instanceof Error && error.name === 'FullFileMatrixBudgetExceededError') ||
    normalizedMessage.includes('interactive full-file budget')
  )
}

function isSegmentationGeojsonBudgetError(
  error: unknown,
  normalizedMessage: string,
): boolean {
  return (
    (error instanceof Error &&
      error.name === 'VisiumHdSegmentationGeojsonBudgetExceededError') ||
    (normalizedMessage.includes('segmentation geojson') &&
      normalizedMessage.includes('interactive full-file budget'))
  )
}

function isIncompleteZarrStoreError(error: unknown, normalizedMessage: string): boolean {
  return (
    (error instanceof Error &&
      (error.name === 'ZarrChunkUnavailableError' ||
        error.name === 'SpatialDataIncompleteStoreError')) ||
    normalizedMessage.startsWith('spatialdata store is incomplete') ||
    /^zarr chunk .* could not be read \(http \d{3}\)/.test(normalizedMessage)
  )
}

function isSpatialDataConsolidatedMetadataError(
  error: unknown,
  normalizedMessage: string,
): boolean {
  return (
    (error instanceof Error && error.name === 'SpatialDataConsolidatedMetadataError') ||
    (normalizedMessage.includes('spatialdata store') &&
      normalizedMessage.includes('consolidated zarr metadata'))
  )
}

function isH5adAllGeneCscMatrixUnsupportedError(
  error: unknown,
  normalizedMessage: string,
): boolean {
  return (
    (error instanceof Error && error.name === 'H5adAllGeneCscMatrixUnsupportedError') ||
    (normalizedMessage.includes('h5ad csc matrices read lazily') &&
      normalizedMessage.includes('scanning the whole expression matrix'))
  )
}

function isH5adDenseCellProfileOverBudgetError(
  error: unknown,
  normalizedMessage: string,
): boolean {
  return (
    (error instanceof Error && error.name === 'H5adDenseCellProfileOverBudgetError') ||
    (normalizedMessage.includes('anndata dense /x') &&
      normalizedMessage.includes("one cell's profile would read"))
  )
}

function isH5adFileSizeLimitError(error: unknown, normalizedMessage: string): boolean {
  return (
    (error instanceof Error && error.name === 'H5adFileSizeLimitExceededError') ||
    (normalizedMessage.includes('h5ad file') &&
      normalizedMessage.includes('browser load limit'))
  )
}

function isH5adReferenceUnavailableError(
  error: unknown,
  normalizedMessage: string,
): boolean {
  return (
    (error instanceof Error && error.name === 'H5adReferenceFileUnavailableError') ||
    (normalizedMessage.includes('h5ad file') &&
      normalizedMessage.includes('kerchunk reference file'))
  )
}

function isParquetDecodeError(
  source: LoadErrorSource,
  normalizedMessage: string,
): boolean {
  if (source !== 'Dataset overview') {
    return false
  }

  return (
    /\bunable to decode [^\s:]+\.parquet\b/.test(normalizedMessage) ||
    normalizedMessage.includes('offset is outside the bounds of the dataview') ||
    normalizedMessage.includes('out of bounds access') ||
    normalizedMessage.includes('invalid typed array length')
  )
}

function withFullStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

// The status in hyparquet's and the byte-range cache's wording ("fetch failed
// 429", "fetch with range failed 403", "fetch head failed 404") and in a zip
// read's ("failed http request <url>, status: 429 for bytes=…").
function readFetchFailureStatus(normalizedMessage: string): number | undefined {
  const status =
    /\bfetch (?:with range |head )?failed (\d{3})\b/.exec(normalizedMessage)?.[1] ??
    /\bfailed http request\b.*\bstatus: (\d{3})\b/.exec(normalizedMessage)?.[1]

  return status === undefined ? undefined : Number(status)
}

// DatasetManifestError's "could not be read (HTTP 404)" or "could not be
// fetched (…)" (src/datasets/datasetFactory.ts): the file was not read, so no
// field is at fault.
function isManifestReadError(normalizedMessage: string): boolean {
  return /: could not be (?:read|fetched) \(/.test(normalizedMessage)
}

function manifestReadError(
  source: LoadErrorSource,
  message: string,
  normalizedMessage: string,
  insecureAction: string | undefined,
): Omit<StructuredLoadError, 'detail'> {
  const status = /\(http (\d{3})\)/.exec(normalizedMessage)?.[1]
  const title = 'Dataset manifest could not be read'

  if (status === undefined) {
    return {
      source,
      code: 'network',
      title,
      message,
      action:
        insecureAction ??
        "Check the manifest's address and the network connection, then the host's CORS rules: they must allow reads from this site.",
    }
  }

  const statusError = httpStatusError(Number(status))

  return {
    source,
    code: statusError.code,
    title,
    message,
    action:
      status === '403' || status === '404'
        ? "Check the manifest's address and that the file is publicly readable. Buckets that deny listing answer HTTP 403 for missing files."
        : statusError.action,
  }
}

// DatasetManifestError's `"files.<role>" (<url>) is not readable (…)`
// (src/datasets/datasetFactory.ts) for a file the host did not serve: its
// request timed out or got no response, or the host answered 429 or 5xx. The
// field may well be right, so the advice is the host's. A 403 or 404, or a
// file the folder listing leaves out, still points at the field.
function manifestFileHostError(
  source: LoadErrorSource,
  message: string,
  normalizedMessage: string,
  insecureAction: string | undefined,
): Omit<StructuredLoadError, 'detail'> | undefined {
  const reason = /\bis not readable \((.+)\)\.$/.exec(normalizedMessage)?.[1]

  if (reason === undefined) {
    return undefined
  }

  const status = /^http (\d{3})$/.exec(reason)?.[1]

  if (status !== undefined) {
    const statusCode = Number(status)

    if (isServerErrorStatus(statusCode)) {
      return {
        source,
        code: 'http',
        title: 'Host server error',
        message,
        action: SERVER_ERROR_ACTION,
      }
    }

    return statusCode === 429
      ? { source, ...httpStatusError(statusCode), message }
      : undefined
  }

  if (/\brequest timed out\b/.test(reason)) {
    return {
      source,
      code: 'network',
      title: 'Host not responding',
      message,
      action: HOST_NOT_RESPONDING_ACTION,
    }
  }

  return isNetworkErrorMessage(reason)
    ? {
        source,
        code: 'network',
        title: 'Network request failed',
        message,
        action: insecureAction ?? NETWORK_FAILED_ACTION,
      }
    : undefined
}

function isBrowserLoadLimitError(error: unknown, normalizedMessage: string): boolean {
  return (
    (error instanceof Error &&
      (error.name === 'VisiumMatrixTooLargeError' ||
        error.name === 'MerscopeCsvTooLargeError' ||
        error.name === 'CosmxCsvTooLargeError')) ||
    normalizedMessage.includes('browser load limit')
  )
}

function withOptionalDetail(
  error: Omit<StructuredLoadError, 'detail'>,
  detail: string | undefined,
): StructuredLoadError {
  return detail === undefined ? error : { ...error, detail }
}

interface DatasetDetectionErrorSummary {
  readonly kind: string
  readonly typedEnding?: boolean
  readonly s3WithoutCredentials?: boolean
  readonly checked: readonly {
    readonly path: string
    readonly url?: string
    readonly ok: boolean
    readonly status?: number
    readonly error?: string
  }[]
}

// DatasetDetectionError (src/datasets/datasetDetectionError.ts), matched by
// name to keep this module free of data-layer imports.
function readDatasetDetectionError(error: unknown): DatasetDetectionErrorSummary | null {
  if (!(error instanceof Error) || error.name !== 'DatasetDetectionError') {
    return null
  }

  const { kind, checked, typedEnding, s3WithoutCredentials } = error as Error &
    Partial<DatasetDetectionErrorSummary>
  return typeof kind === 'string' && Array.isArray(checked)
    ? {
        kind,
        checked,
        typedEnding: typedEnding === true,
        s3WithoutCredentials: s3WithoutCredentials === true,
      }
    : null
}

// The detail names the first few files checked; Run Diagnostics shows all.
const CHECKED_FILES_LISTED = 6

// Nothing at an address with a file ending, looked at as a folder (ISS-136).
const TYPED_ENDING_ACTION =
  'Check the address for a typo, including its ending: datasets are folders, or files such as .json, .h5ad, .zarr, .zip or .tif.'

const DATASET_DETECTION_ERRORS: Record<
  string,
  { readonly code: LoadErrorCode; readonly title: string; readonly action: string }
> = {
  'not-found': {
    code: 'not-found',
    title: 'Dataset not found',
    action:
      'Check the address. If the files are there, check that they are publicly readable: buckets that deny listing answer HTTP 403 for missing files.',
  },
  'access-denied': {
    code: 'access-denied',
    title: 'Access denied',
    action: ACCESS_DENIED_ACTION,
  },
  blocked: {
    code: 'blocked',
    title: 'Request blocked',
    action:
      "Check the host name in the address and the network connection, then the host's CORS rules: they must allow GET and HEAD with Range from this site. Run Diagnostics shows each request.",
  },
  timeout: {
    code: 'network',
    title: 'Host not responding',
    action: HOST_NOT_RESPONDING_ACTION,
  },
  'server-error': {
    code: 'http',
    title: 'Host server error',
    action: SERVER_ERROR_ACTION,
  },
  refused: {
    code: 'http',
    title: 'Request refused',
    action:
      'Check the address. HTTP 429 means too many requests: wait, then load again. Run Diagnostics shows each request.',
  },
  unsupported: {
    code: 'unsupported',
    title: 'Unsupported dataset layout',
    action:
      'Open the dataset folder or its main file, or add an explorer.json manifest that names the files.',
  },
}

function datasetDetectionLoadError(
  source: LoadErrorSource,
  message: string,
  detection: DatasetDetectionErrorSummary,
  insecureAction: string | undefined,
): StructuredLoadError {
  const {
    code,
    title,
    action: defaultAction,
  } = DATASET_DETECTION_ERRORS[detection.kind] ?? DATASET_DETECTION_ERRORS.unsupported!
  const addressAction =
    detection.kind === 'blocked' && insecureAction !== undefined
      ? insecureAction
      : detection.typedEnding === true
        ? TYPED_ENDING_ACTION
        : defaultAction
  // A private bucket answers 403 for every file read without credentials.
  const action =
    detection.s3WithoutCredentials === true &&
    (detection.kind === 'not-found' ||
      detection.kind === 'access-denied' ||
      detection.kind === 'refused')
      ? `${addressAction} If the bucket is private, give its credentials under ${PRIVATE_BUCKET_FORM}, below the address, then load again.`
      : addressAction
  const listed = detection.checked.slice(0, CHECKED_FILES_LISTED)
  const unlisted = detection.checked.length - listed.length
  const detail = listed
    .map((probe) => {
      const outcome = probe.ok
        ? 'found'
        : probe.status !== undefined
          ? `HTTP ${probe.status}`
          : (probe.error ?? 'no response')
      return textWithoutCredentials(`${probe.path}: ${outcome}`)
    })
    .join('; ')
  const more = unlisted > 0 ? `; and ${unlisted.toLocaleString()} more` : ''

  return withOptionalDetail(
    { source, code, title, message, action },
    detail === '' ? undefined : `Checked ${detail}${more}`,
  )
}

function readErrorDetail(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.name === 'Error') {
    return undefined
  }

  return error.name
}
