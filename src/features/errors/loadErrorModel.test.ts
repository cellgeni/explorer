import { S3AddressError, forgetS3Sources, resolveS3Address } from '../../utils/s3Address'
import { S3AccessError } from '../../data/s3Access'
import { asyncBufferFromUrl } from 'hyparquet'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DuckDbExtensionLoadError } from '../../data/duckdb'
import { FetchTimeoutError, TruncatedBodyError } from '../../data/fetchRetry'
import { FileNotListedError } from '../../data/folderListing'
import {
  DatasetAddressCredentialsError,
  DatasetAddressError,
  datasetDetectionError,
} from '../../datasets/datasetDetectionError'
import { LikelyMissingFileError, RangeReplyError } from '../../data/hostResponses'
import { assertHttpRangeSupport } from '../../data/rangeSupport'
import {
  NotParquetFileError,
  ParquetFileNotFoundError,
} from '../../data/parquetStructure'
import { ZarrStructureNotFoundError } from '../../zarr/zarrStructure'
import { detectSpatialDataset } from '../../datasets/datasetFactory'
import { H5adRangeOnlyError } from '../../datasets/h5adFormat'
import { MerscopeCsvTooLargeError } from '../../datasets/merscopeTableReader'
import { VisiumMatrixTooLargeError } from '../../datasets/visiumFormat'
import { FlatImageLoadError } from '../../rendering/morphologyTileStore'
import { ZipArchiveError } from '../../data/zipArchive'
import { H5WholeFileTooLargeError } from '../../workers/h5FileCore'
import { byteRangeFetcher, zipArchive } from '../../test/zipFixtures'
import { buildTiff, stubRangeFetch } from '../../test/tiffFixtures'
import { clearOpenTiffFiles, openTiff } from '../../tiff/loader'
import {
  collectStructuredLoadErrors,
  createStructuredLoadError,
  formatStructuredError,
  isStructuredLoadError,
  readErrorMessage,
  withChosenReader,
  withoutQueryText,
} from './loadErrorModel'

describe('loadErrorModel', () => {
  it('says when a load used a reader chosen in place of detection', () => {
    const mismatch = createStructuredLoadError(
      'Dataset overview',
      Object.assign(
        new Error('The Visium reader cannot open run.zip: it holds an image.'),
        {
          name: 'DatasetReaderError',
        },
      ),
    )

    expect(mismatch).toMatchObject({
      code: 'unsupported',
      title: 'Not readable with the chosen reader',
      action: expect.stringContaining('Detect automatically') as string,
    })
    // Said once.
    expect(withChosenReader(mismatch, 'Visium')).toBe(mismatch)

    const missing = withChosenReader(
      createStructuredLoadError(
        'Dataset overview',
        new Error('HTTP 404 for cells.parquet'),
      ),
      'Xenium',
    )
    expect(missing.action).toMatch(
      /The address was opened with the Xenium reader: choose Detect automatically, or another reader, from the cog at the end of the address field\.$/,
    )
  })

  it('tells a manifest that could not be read from an invalid one (EXP-327)', () => {
    const manifestError = (message: string) =>
      createStructuredLoadError(
        'Dataset overview',
        Object.assign(new Error(message), { name: 'DatasetManifestError' }),
      )

    expect(manifestError('explorer.json: could not be read (HTTP 500).')).toMatchObject({
      code: 'http',
      title: 'Dataset manifest could not be read',
      message: 'explorer.json: could not be read (HTTP 500).',
      action: expect.stringContaining('The host failed to serve the file') as string,
    })
    expect(manifestError('run.json: could not be read (HTTP 404).').action).toContain(
      'Buckets that deny listing',
    )
    expect(manifestError('run.json: could not be read (HTTP 429).').action).toContain(
      'limiting how often',
    )
    expect(manifestError('run.json: could not be read (HTTP 401).').code).toBe(
      'access-denied',
    )
    expect(
      manifestError('run.json: could not be fetched (Failed to fetch).'),
    ).toMatchObject({ code: 'network', title: 'Dataset manifest could not be read' })
    // A field at fault is still an invalid manifest.
    expect(
      manifestError('run.json: files.h5ad must be a non-empty string.'),
    ).toMatchObject({
      code: 'manifest',
      title: 'Dataset manifest is invalid',
      action: expect.stringContaining('Fix the field') as string,
    })
  })

  it('blames the host, not the field, for a named file the host did not serve', () => {
    const notReadable = (reason: string) =>
      createStructuredLoadError(
        'Dataset overview',
        Object.assign(
          new Error(
            `S-BIAD2376.json: "files.cellByGene" (https://ftp.example.org/region_0/baysor_cell_by_gene.csv) is not readable (${reason}).`,
          ),
          { name: 'DatasetManifestError' },
        ),
      )

    expect(notReadable('Request timed out after 15,000 ms.')).toMatchObject({
      code: 'network',
      title: 'Host not responding',
      message: expect.stringContaining('baysor_cell_by_gene.csv') as string,
    })
    expect(notReadable('Failed to fetch')).toMatchObject({
      code: 'network',
      title: 'Network request failed',
    })
    expect(notReadable('HTTP 503')).toMatchObject({
      code: 'http',
      title: 'Host server error',
    })
    expect(notReadable('HTTP 429').title).toBe('Too many requests')
    // A file that is not there, or not listed, may be a wrong path.
    for (const reason of [
      'HTTP 404',
      'HTTP 403',
      'not in the folder listing',
      'no readable response, most likely missing',
    ]) {
      expect(notReadable(reason)).toMatchObject({
        code: 'manifest',
        title: 'Dataset manifest is invalid',
      })
    }
  })

  it('explains incomplete Zarr stores instead of the downstream decode error', () => {
    const chunkError = Object.assign(
      new Error(
        'Zarr chunk tables/table/var/_index/0 could not be read (HTTP 404). String arrays have no fill value, so the store is incomplete.',
      ),
      { name: 'ZarrChunkUnavailableError' },
    )
    const incomplete = Object.assign(
      new Error(
        'SpatialData store is incomplete: 1 chunk is missing (tables/table/obsm/spatial/0/0). The read then failed with: boom',
      ),
      { name: 'SpatialDataIncompleteStoreError' },
    )

    for (const error of [chunkError, incomplete]) {
      expect(createStructuredLoadError('Dataset overview', error)).toMatchObject({
        code: 'http',
        title: 'Store objects missing or unreadable',
        message: error.message,
      })
    }
  })

  it('classifies common dataset load failures', () => {
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new Error('cells.parquet cannot be range-read: expected HTTP 206'),
      ),
    ).toMatchObject({
      code: 'range-not-supported',
      title: 'Byte-range requests blocked',
    })
    expect(createStructuredLoadError('Annotations', new Error('HTTP 404'))).toMatchObject(
      {
        code: 'http',
        title: 'HTTP 404 response',
      },
    )
    expect(
      createStructuredLoadError('Morphology image', new TypeError('Failed to fetch')),
    ).toMatchObject({
      code: 'network',
      detail: 'TypeError',
    })
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new Error('Offset is outside the bounds of the DataView'),
      ),
    ).toMatchObject({
      code: 'parquet-decode',
      title: 'cells.parquet decode failed',
    })
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new RangeError('Out of bounds access'),
      ),
    ).toMatchObject({
      code: 'parquet-decode',
      title: 'cells.parquet decode failed',
      detail: 'RangeError',
    })
  })

  it('classifies a range-probed 404 or 403 as a missing file, not blocked Range', async () => {
    const notFound = await rangeProbeError(404)
    const forbidden = await rangeProbeError(403)

    expect(createStructuredLoadError('Dataset overview', notFound)).toMatchObject({
      code: 'http',
      title: 'File not found or not readable',
      message: readErrorMessage(notFound),
      action: 'Check the file path, then reload.',
    })
    expect(createStructuredLoadError('Dataset overview', forbidden)).toMatchObject({
      code: 'http',
      title: 'File not found or not readable',
      message: readErrorMessage(forbidden),
      action:
        'Check the file path and that the object is publicly readable. Buckets that deny listing return HTTP 403 for missing files.',
    })

    // Earlier probe wording and the TIFF tile reader still say "Expected HTTP 206".
    for (const message of [
      'cells-renamed.parquet cannot be range-read. Expected HTTP 206 for Range: bytes=0-0, received HTTP 404. Configure the host to honor byte-range GET requests for https://example.test/xenium/cells-renamed.parquet.',
      'Expected HTTP 206 for TIFF Range request, received 404.',
    ]) {
      expect(
        createStructuredLoadError('Morphology image', new Error(message)),
      ).toMatchObject({ code: 'http', title: 'File not found or not readable' })
    }
  })

  it('classifies a range-probed 5xx as a host server error, not blocked Range', async () => {
    const serverErrorAction =
      'The host failed to serve the file. Retry; if it keeps failing, check the server, gateway, or object store hosting the dataset.'

    for (const error of [
      await rangeProbeError(500),
      await rangeProbeError(503),
      new Error('Expected HTTP 206 for TIFF Range request, received 502.'),
    ]) {
      expect(createStructuredLoadError('Dataset overview', error)).toMatchObject({
        code: 'http',
        title: 'Host server error',
        message: readErrorMessage(error),
        action: serverErrorAction,
      })
    }
    expect(createStructuredLoadError('Annotations', new Error('HTTP 503'))).toMatchObject(
      {
        code: 'http',
        title: 'HTTP 503 response',
        action: serverErrorAction,
      },
    )
  })

  it('classifies other range-probed 4xx statuses by status, not as blocked Range', async () => {
    expect(
      createStructuredLoadError('Dataset overview', await rangeProbeError(401)),
    ).toMatchObject({
      code: 'access-denied',
      title: 'Access denied',
      action:
        'Make the files public, or open them through a public or presigned address.',
    })
    expect(
      createStructuredLoadError('Dataset overview', await rangeProbeError(429)),
    ).toMatchObject({
      code: 'http',
      title: 'Too many requests',
      action: 'The host is limiting how often it is read. Wait a minute, then reload.',
    })

    for (const status of [400, 410]) {
      expect(
        createStructuredLoadError('Dataset overview', await rangeProbeError(status)),
      ).toMatchObject({
        code: 'http',
        title: `HTTP ${status} response`,
        action: 'Check the dataset URL and object permissions.',
      })
    }
  })

  it('keeps range-not-supported for hosts that ignore Range requests', async () => {
    const ignoredRange = await rangeProbeError(200)

    expect(createStructuredLoadError('Dataset overview', ignoredRange)).toMatchObject({
      code: 'range-not-supported',
      title: 'Byte-range requests blocked',
      message: readErrorMessage(ignoredRange),
    })
    expect(readErrorMessage(ignoredRange)).toContain('received HTTP 200')
  })

  it('tells the user to reload when a worker did not start', () => {
    const tiles = new Error(
      'The tile decode worker failed. It did not start: the app may have been updated since the page loaded, or the page does not allow workers.',
    )
    tiles.name = 'WorkerStartError'

    expect(createStructuredLoadError('Image tiles', tiles)).toMatchObject({
      code: 'app-updated',
      title: 'A background worker did not start',
      action:
        'Reload the page to start the workers again. If it keeps failing, check that the page is allowed to run workers.',
    })
    // A worker that threw is reported as what it threw.
    expect(
      createStructuredLoadError('Image tiles', new Error('Tile decode failed: bad JPEG')),
    ).toMatchObject({ code: 'decode' })
  })

  it('points a DuckDB extension that did not load at the extension repository', () => {
    const error = new DuckDbExtensionLoadError(
      'spatial',
      'Lasso selections',
      new Error(
        "Failed to execute 'send' on 'XMLHttpRequest': Failed to load 'https://extensions.duckdb.org/v1.5.1/wasm_eh/spatial.duckdb_extension.wasm'.",
      ),
    )

    expect(createStructuredLoadError('ROI cells', error)).toEqual({
      source: 'ROI cells',
      code: 'network',
      title: 'DuckDB extension did not load',
      message:
        "Lasso selections need DuckDB's spatial extension, which did not load: Failed to execute 'send' on 'XMLHttpRequest': Failed to load 'https://extensions.duckdb.org/v1.5.1/wasm_eh/spatial.duckdb_extension.wasm'.",
      action:
        'DuckDB downloads its extensions from extensions.duckdb.org. Check that this network can reach it, then try again.',
      detail: 'DuckDbExtensionLoadError',
    })
  })

  // The run's outlines read through DuckDB showed its query on screen
  // (a11y-ui review ISS-199).
  it("leaves DuckDB's query and generic error name out of the message", () => {
    const error = new Error(
      "Invalid Error: NetworkError: Failed to execute 'send' on 'XMLHttpRequest': Failed to load 'https://host.test/run/cell_boundaries.parquet'.\n\nLINE 13: FROM read_parquet( ? ) AS b\n                ^",
    )
    const structured = createStructuredLoadError('Cell boundaries', error)

    expect(structured.message).toBe(
      "NetworkError: Failed to execute 'send' on 'XMLHttpRequest': Failed to load 'https://host.test/run/cell_boundaries.parquet'.",
    )
    expect(structured.code).toBe('network')
    expect(withoutQueryText('LINE 1: SELECT 1')).toBe('')
    expect(withoutQueryText('A line of text: kept')).toBe('A line of text: kept')
  })

  it('reports unlisted and likely missing files as missing, not as Range problems', () => {
    const notListed = new FileNotListedError(
      'transcripts.parquet was not found. https://host.test/run/transcripts.parquet is not in the folder listing of https://host.test/run/.',
    )
    const likelyMissing = new LikelyMissingFileError(
      'cells.parquet could not be read. The request for https://host.test/run/cells.parquet failed without a readable response.',
    )

    expect(createStructuredLoadError('Transcripts', notListed)).toMatchObject({
      code: 'http',
      title: 'File not found',
      message: readErrorMessage(notListed),
      detail: 'FileNotListedError',
    })
    expect(createStructuredLoadError('Dataset overview', likelyMissing)).toMatchObject({
      code: 'http',
      title: 'File most likely missing',
      message: readErrorMessage(likelyMissing),
      detail: 'LikelyMissingFileError',
    })
    expect(
      createStructuredLoadError(
        'Store structure',
        new ZarrStructureNotFoundError('https://host.test/missing.zarr'),
      ),
    ).toMatchObject({
      code: 'not-found',
      title: 'No Zarr store at this address',
      detail: 'ZarrStructureNotFoundError',
    })
    expect(
      createStructuredLoadError(
        'Store structure',
        new ParquetFileNotFoundError('https://host.test/missing.parquet', 404),
      ),
    ).toMatchObject({
      code: 'not-found',
      title: 'No Parquet file at this address',
      message: 'https://host.test/missing.parquet could not be read (HTTP 404).',
    })
    expect(
      createStructuredLoadError(
        'Store structure',
        new NotParquetFileError(
          'https://host.test/page.parquet',
          'parquet file invalid (footer != PAR1)',
        ),
      ),
    ).toMatchObject({ code: 'decode', title: 'Not a Parquet file' })
  })

  it('classifies specialized manifest, decode, and unsupported matrix errors', () => {
    const unsupported = new Error('native CSC arrays in cell_feature_matrix.zarr.zip')
    unsupported.name = 'UnsupportedRoiGeneStatsMatrixError'

    expect(createStructuredLoadError('ROI genes', unsupported)).toMatchObject({
      code: 'unsupported',
      title: 'ROI gene matrix unavailable',
      detail: 'UnsupportedRoiGeneStatsMatrixError',
    })
    const overBudget = new Error(
      'Feature-barcode H5 matrix is 121.6 MB, exceeding the interactive full-file budget of 64.0 MB.',
    )
    overBudget.name = 'FullFileMatrixBudgetExceededError'

    expect(createStructuredLoadError('Gene expression', overBudget)).toMatchObject({
      code: 'unsupported',
      title: 'Expression matrix over budget',
      detail: 'FullFileMatrixBudgetExceededError',
    })
    const segmentationOverBudget = new Error(
      'Visium HD segmentation GeoJSON is 65.0 MB, exceeding the interactive full-file budget of 64.0 MB.',
    )
    segmentationOverBudget.name = 'VisiumHdSegmentationGeojsonBudgetExceededError'

    expect(
      createStructuredLoadError('Cell boundaries', segmentationOverBudget),
    ).toMatchObject({
      code: 'unsupported',
      title: 'Segmentation GeoJSON over budget',
      detail: 'VisiumHdSegmentationGeojsonBudgetExceededError',
      action:
        'Raise or remove the Visium HD segmentation GeoJSON budget, or provide a smaller segmentation source.',
    })
    const h5adOverLimit = new Error(
      'H5AD file is 350.0 MB, exceeding the browser load limit of 300.0 MB.',
    )
    h5adOverLimit.name = 'H5adFileSizeLimitExceededError'

    expect(createStructuredLoadError('Dataset overview', h5adOverLimit)).toMatchObject({
      code: 'size-limit',
      title: 'H5AD file too large',
      detail: 'H5adFileSizeLimitExceededError',
      action:
        'The file was not loaded. Host it where it answers Range requests, or use an H5AD file of 300 MB or smaller.',
    })
    const h5adReferenceUnavailable = new Error(
      'H5AD file is 350.0 MB, exceeding the browser load limit of 300.0 MB, and no readable kerchunk reference file was found at https://example.test/data.h5ad.json, nor an Icechunk repository at https://example.test/data.h5ad.icechunk.',
    )
    h5adReferenceUnavailable.name = 'H5adReferenceFileUnavailableError'

    expect(
      createStructuredLoadError('Dataset overview', h5adReferenceUnavailable),
    ).toMatchObject({
      code: 'size-limit',
      title: 'H5AD reference file unavailable',
      detail: 'H5adReferenceFileUnavailableError',
      action:
        'Host the H5AD file where it answers Range requests, or host a DATASET.h5ad.json reference or a DATASET.h5ad.icechunk repository next to it; scripts/make_h5ad_reference.py writes either.',
    })
    expect(
      createStructuredLoadError(
        'Embeddings',
        new Error('H5AD /obsm/X_prop places no cells: every x or y is NaN or infinite.'),
      ),
    ).toMatchObject({
      code: 'unsupported',
      title: 'Embedding has no coordinates',
      action: 'Pick another embedding view: retrying reads the same values.',
    })
    const h5adCscCellProfileUnavailable = new Error(
      'H5AD CSC matrices read lazily (by range or through a reference) cannot load all genes for selected cells without scanning the whole expression matrix (1,000 cells x 20,000 genes).',
    )
    h5adCscCellProfileUnavailable.name = 'H5adAllGeneCscMatrixUnsupportedError'

    expect(
      createStructuredLoadError('Cell details', h5adCscCellProfileUnavailable),
    ).toMatchObject({
      code: 'unsupported',
      title: 'H5AD cell profile unavailable',
      detail: 'H5adAllGeneCscMatrixUnsupportedError',
      action:
        'Use selected-gene expression for this H5AD, or write its /X as a row-major CSR or dense matrix for full selected-cell profiles.',
    })
    const denseChunkedByGene = new Error(
      "AnnData dense /X is chunked by gene, in chunks of 125,955 cells x 10 genes, so one cell's profile would read 1,297 chunks holding 6.1 GB of values, over the 256.0 MB limit.",
    )
    denseChunkedByGene.name = 'H5adDenseCellProfileOverBudgetError'

    expect(createStructuredLoadError('Cell details', denseChunkedByGene)).toMatchObject({
      code: 'size-limit',
      title: 'Expression matrix chunked by gene',
      message: denseChunkedByGene.message,
      detail: 'H5adDenseCellProfileOverBudgetError',
      action:
        'Colour cells by selected genes instead: each gene reads only its own chunks. For cell profiles and ROI genes, rewrite /X in chunks of a few cells by every gene, such as adata.write_zarr(path, chunks=(1000, adata.n_vars)).',
    })
    // Recognised by its message too, as when it crosses a worker.
    expect(
      createStructuredLoadError(
        'ROI genes',
        new Error(
          "AnnData dense /X is stored in chunks of 50,000 cells x 20,000 genes, so one cell's profile would read 1 chunk holding 3.7 GB of values, over the 256.0 MB limit.",
        ),
      ),
    ).toMatchObject({
      code: 'size-limit',
      title: 'Expression matrix chunks too large',
      action:
        'For cell profiles and ROI genes, rewrite /X in chunks of a few cells by every gene, such as adata.write_zarr(path, chunks=(1000, adata.n_vars)).',
    })
    expect(
      createStructuredLoadError(
        'Morphology image',
        new Error('experiment.xenium missing morphology.ome.tif'),
      ),
    ).toMatchObject({ code: 'manifest' })
    expect(
      createStructuredLoadError('Image tiles', new Error('tile decode failed')),
    ).toMatchObject({
      code: 'decode',
    })
  })

  it('formats, collects, and reads structured errors', () => {
    const error = createStructuredLoadError('Dataset diagnostics', 'plain failure')

    expect(error).toMatchObject({
      code: 'unknown',
      message: 'Unknown dataset error',
    })
    expect(isStructuredLoadError(error)).toBe(true)
    expect(isStructuredLoadError(null)).toBe(false)
    expect(formatStructuredError(error)).toBe(
      'Unexpected load error: Unknown dataset error',
    )
    expect(
      collectStructuredLoadErrors([{ status: 'idle' }, { status: 'error', error }]),
    ).toEqual([error])
    expect(readErrorMessage(new Error('specific'))).toBe('specific')
    expect(readErrorMessage({})).toBe('Unknown dataset error')
  })

  it('turns a failed dataset detection into a specific error with the files checked', () => {
    const notFound = createStructuredLoadError(
      'Dataset overview',
      datasetDetectionError([
        { path: 'experiment.xenium', url: 'u1', ok: false, status: 404 },
        { path: 'cells.zarr.zip', url: 'u2', ok: false, status: 403 },
      ]),
    )

    expect(notFound).toMatchObject({
      code: 'not-found',
      title: 'Dataset not found',
      message: 'None of the 2 expected files were found at this address.',
      detail: 'Checked experiment.xenium: HTTP 404; cells.zarr.zip: HTTP 403',
    })
    expect(notFound.action).toContain('403')

    const blocked = createStructuredLoadError(
      'Dataset overview',
      datasetDetectionError([
        { path: 'a', url: 'u', ok: false, error: 'Failed to fetch' },
      ]),
    )
    expect(blocked).toMatchObject({ code: 'blocked', title: 'Request blocked' })
    expect(blocked.action).toContain('CORS')

    expect(
      createStructuredLoadError(
        'Dataset overview',
        datasetDetectionError([{ path: 'a', url: 'u', ok: false, status: 429 }]),
      ),
    ).toMatchObject({ code: 'http', title: 'Request refused' })

    const timedOut = createStructuredLoadError(
      'Dataset overview',
      datasetDetectionError([
        { path: 'a', url: 'u', ok: false, error: 'Request timed out after 15,000 ms.' },
      ]),
    )
    expect(timedOut).toMatchObject({ code: 'network', title: 'Host not responding' })
    expect(timedOut.message).toContain('within 15 s')

    expect(
      createStructuredLoadError(
        'Dataset overview',
        datasetDetectionError([{ path: 'a', url: 'u', ok: true, status: 200 }]),
      ),
    ).toMatchObject({ code: 'unsupported', title: 'Unsupported dataset layout' })

    const many = createStructuredLoadError(
      'Dataset overview',
      datasetDetectionError(
        Array.from({ length: 8 }, (_value, index) => ({
          path: `f${index}`,
          url: `u${index}`,
          ok: false,
          status: 404,
        })),
      ),
    )
    expect(many.detail).toMatch(/f5: HTTP 404; and 2 more$/)
  })

  it('says what to correct for a typo in the address, a file that is not HDF5 or a web page (ISS-040, ISS-136)', () => {
    const address = 'https://example.test/lynx/section-01.jsn'
    const typo = createStructuredLoadError(
      'Dataset overview',
      datasetDetectionError(
        [
          { path: 'experiment.xenium', url: 'u1', ok: false, status: 404 },
          { path: 'cells.zarr.zip', url: 'u2', ok: false, status: 404 },
          { path: 'transcripts.zarr.zip', url: 'u3', ok: false, status: 403 },
        ],
        address,
      ),
    )
    expect(typo).toMatchObject({
      code: 'not-found',
      title: 'Dataset not found',
      message: `Nothing was found at ${address}.`,
      detail:
        'Checked experiment.xenium: HTTP 404; cells.zarr.zip: HTTP 404; transcripts.zarr.zip: HTTP 403',
    })
    expect(typo.action).toBe(
      'Check the address for a typo, including its ending: datasets are folders, or files such as .json, .h5ad, .zarr, .zip or .tif.',
    )

    const notHdf5 = createStructuredLoadError(
      'Dataset overview',
      new Error('The file is not a readable HDF5 file.'),
    )
    expect(notHdf5).toMatchObject({ code: 'unsupported', title: 'Not an HDF5 file' })
    expect(notHdf5.action).toContain('.h5ad or .h5 file itself, not to a web page')
    expect(notHdf5.action).not.toMatch(/retry/i)

    expect(
      createStructuredLoadError(
        'Dataset overview',
        new Error(
          'The host answered https://example.test/j45.h5ab/cells.parquet with a web page, not the file, so the address is most likely wrong.',
        ),
      ),
    ).toMatchObject({ code: 'not-found', title: 'Web page, not a dataset file' })

    // It names the address typed, not the file looked for under it.
    const typed = createStructuredLoadError(
      'Dataset overview',
      new Error(
        'The host answered https://example.test/j45.h5ab/cells.parquet with a web page, not the file, so the address is most likely wrong.',
      ),
      { url: 'https://example.test/j45.h5ab' },
    )
    expect(typed.message).toBe(
      'The host answered https://example.test/j45.h5ab with a web page, not a dataset, so the address is most likely wrong.',
    )
    expect(typed.message).not.toContain('cells.parquet')
  })

  it('points an s3:// address read without credentials to the credentials form (ISS-041)', () => {
    try {
      const { url } = resolveS3Address('s3://lab/study/xenium', {
        endpoint: 'https://s3.example.test',
      })
      const checked = [
        {
          path: 'experiment.xenium',
          url: `${url}/experiment.xenium`,
          ok: false,
          status: 403,
        },
        { path: 'cells.zarr.zip', url: `${url}/cells.zarr.zip`, ok: false, status: 403 },
      ]
      const error = createStructuredLoadError(
        'Dataset overview',
        datasetDetectionError(checked, url),
      )

      expect(error.title).toBe('Dataset not found')
      expect(error.action).toMatch(
        /If the bucket is private, give its credentials under Credentials for a private bucket, below the address, then load again\.$/,
      )
      expect(
        createStructuredLoadError(
          'Dataset overview',
          datasetDetectionError(checked, 'https://example.test/study/xenium'),
        ).action,
      ).not.toContain('Credentials for a private bucket')
    } finally {
      forgetS3Sources()
    }
  })

  it('says an address without https:// is not a web address (EXP-209)', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new DatasetAddressError('data.example.org/run-1'),
    )

    expect(error).toMatchObject({ code: 'not-found', title: 'Not a web address' })
    expect(error.message).toContain('"data.example.org/run-1"')
    expect(error.action).toContain('https://')
  })

  it('says why an S3 address cannot be read, before any request', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new S3AddressError('The S3 endpoint http://s3.example.test is not https.'),
    )

    expect(error).toMatchObject({ code: 'not-found', title: 'S3 address cannot be read' })
    expect(error.message).toContain('is not https')
    expect(error.action).toContain('S3 endpoint, region and addressing')
  })

  it('asks for a private bucket’s credentials, or says why its read failed', () => {
    const needed = createStructuredLoadError(
      'Dataset overview',
      new S3AccessError(
        'The credentials for s3://lab on s3.example.test (eu-west-2) have expired (HTTP 403). Give new ones to keep reading.',
        {
          bucketLabel: 's3://lab on s3.example.test (eu-west-2)',
          status: 403,
          needsCredentials: true,
        },
      ),
    )
    expect(needed).toMatchObject({
      code: 'access-denied',
      title: 'Private bucket needs credentials',
    })
    expect(needed.action).toContain('under Credentials for a private bucket')

    // As a worker reports it: the name, not the class.
    const reported = new Error(
      's3://lab on s3.example.test (eu-west-2) answered with a redirect',
    )
    reported.name = 'S3AccessError'
    expect(createStructuredLoadError('Dataset overview', reported)).toMatchObject({
      code: 'access-denied',
      title: 'Private bucket read failed',
    })
  })

  it('asks for an address without a user name or password (S3)', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new DatasetAddressCredentialsError(
        'https://user:fake-password@example.invalid/a.h5ad',
      ),
    )

    expect(error).toMatchObject({
      code: 'access-denied',
      title: 'Address has a password',
    })
    expect(error.message).toContain('https://example.invalid/a.h5ad')
    expect(JSON.stringify(error)).not.toMatch(/fake-password/)
  })

  it('explains failed plain-http reads from an HTTPS page instead of blaming CORS', async () => {
    const hosted = { pageUrl: 'https://cellgeni.github.io/explorer/' }
    const blockedAt = (url: string) =>
      datasetDetectionError([
        { path: 'a.h5ad', url, ok: false, error: 'Failed to fetch' },
      ])

    const loopback = createStructuredLoadError(
      'Dataset overview',
      blockedAt('http://127.0.0.1:8080/a.h5ad'),
      hosted,
    )
    expect(loopback).toMatchObject({ code: 'blocked', title: 'Request blocked' })
    expect(loopback.action).toContain('apps and services on this device')

    expect(
      createStructuredLoadError(
        'Dataset overview',
        blockedAt('http://192.168.1.20:8080/a.h5ad'),
        hosted,
      ).action,
    ).toContain('local network')

    // The same failure from a plain-http page, or for an HTTPS address, keeps
    // the CORS advice.
    expect(
      createStructuredLoadError(
        'Dataset overview',
        blockedAt('http://127.0.0.1:8080/a'),
        {
          pageUrl: 'http://localhost:5173/',
        },
      ).action,
    ).toContain('CORS')
    expect(
      createStructuredLoadError(
        'Dataset overview',
        blockedAt('https://example.org/a'),
        hosted,
      ).action,
    ).toContain('CORS')

    // A bare network error takes the address from the caller.
    const network = createStructuredLoadError(
      'Morphology image',
      new TypeError('Failed to fetch'),
      {
        ...hosted,
        url: 'http://example.org/slide.ome.tif',
      },
    )
    expect(network).toMatchObject({ code: 'network', title: 'Network request failed' })
    expect(network.action).toContain('mixed content')

    // A Range probe that got no response names the address in its message.
    const probe = await assertHttpRangeSupport('http://localhost:8080/cells.parquet', {
      fetcher: async () => {
        throw new TypeError('Failed to fetch')
      },
    }).then(
      () => new Error('Range probe unexpectedly passed'),
      (error: unknown) => error,
    )
    const rangeBlocked = createStructuredLoadError('Dataset overview', probe, hosted)
    expect(rangeBlocked.code).toBe('range-not-supported')
    expect(rangeBlocked.action).toContain('apps and services on this device')
  })
})

// Runs the real Range probe against a stub response without Content-Range, so
// these tests break if its wording drifts from the classifier.
async function rangeProbeError(status: number): Promise<unknown> {
  return assertHttpRangeSupport('https://example.test/xenium/cells-renamed.parquet', {
    fetcher: async () => new Response(null, { status }),
    label: 'cells-renamed.parquet',
  }).then(
    () => new Error(`Range probe unexpectedly passed for HTTP ${status}`),
    (error: unknown) => error,
  )
}

describe('errors as the readers word them (EXP-327, EXP-328)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    clearOpenTiffFiles()
  })

  it('reads a manifest answered HTTP 404 as unreadable, not invalid', async () => {
    const error = await failureOf(() =>
      detectSpatialDataset('https://example.test/examples/run.json', {
        fetcher: async () => new Response(null, { status: 404 }),
      }),
    )

    expect(createStructuredLoadError('Dataset overview', error)).toMatchObject({
      code: 'http',
      title: 'Dataset manifest could not be read',
    })
  })

  it('tells a zipped Xenium run with compressed files to be zipped without compression, not to check experiment.xenium', async () => {
    const zip = 'https://example.test/zips/xenium_outs.zip'
    const fetcher = byteRangeFetcher(
      new Map([
        [
          zip,
          zipArchive([
            { name: 'outs/experiment.xenium', data: new TextEncoder().encode('{}') },
            { name: 'outs/cells.parquet', data: new Uint8Array(100), deflate: true },
          ]),
        ],
      ]),
    )
    const error = createStructuredLoadError(
      'Dataset overview',
      await failureOf(() => detectSpatialDataset(zip, { fetcher })),
    )

    expect(error.message).toContain(
      'Zip the run folder without compression (zip -0 -r) or host it unzipped.',
    )
    expect(error.action).not.toContain('experiment.xenium')
  })

  it('keeps the status of a TIFF tile read that was not answered 206', async () => {
    const url = 'https://example.test/slide.ome.tif'
    const fetcher = stubRangeFetch(
      url,
      buildTiff([
        {
          width: 512,
          height: 512,
          tile: 256,
          subfileType: 0,
          description: '',
          value: (i) => i + 1,
        },
      ]),
    )
    const loader = await openTiff(url)
    const tileError = async (status: number) => {
      fetcher.mockImplementation(async () => new Response(null, { status }))
      return createStructuredLoadError(
        'Image tiles',
        await failureOf(() => loader.fetchTileBytes(0, 1, 1)),
      )
    }

    expect(await tileError(429)).toMatchObject({ title: 'Too many requests' })
    expect(await tileError(401)).toMatchObject({ code: 'access-denied' })
    expect(await tileError(410)).toMatchObject({
      code: 'http',
      title: 'HTTP 410 response',
    })
    // A host that ignores Range still says so.
    expect(
      createStructuredLoadError(
        'Image tiles',
        new Error('Expected HTTP 206 for TIFF Range request, received 200.'),
      ),
    ).toMatchObject({ code: 'range-not-supported' })
  })

  it('reads a host that ignored a zip or HDF5 range request as missing Range support', () => {
    for (const message of [
      'failed http request https://example.test/run_outs.zip, the host ignored the range request (HTTP 200 for bytes=0-99)',
      'matrix.h5 ignored a range request (HTTP 200 for bytes=0-1023).',
    ]) {
      expect(
        createStructuredLoadError('Dataset overview', new Error(message)),
      ).toMatchObject({ code: 'range-not-supported' })
    }
  })

  it("names the status in hyparquet's and a zip read's wording", async () => {
    const parquetError = async (status: number) => {
      const file = await asyncBufferFromUrl({
        url: 'https://example.test/run/tissue_positions.parquet',
        byteLength: 1_000,
        fetch: async () => new Response(null, { status }),
      })
      return createStructuredLoadError(
        'Dataset overview',
        await failureOf(async () => file.slice(0, 10)),
      )
    }

    expect(await parquetError(429)).toMatchObject({ title: 'Too many requests' })
    expect(await parquetError(503)).toMatchObject({
      code: 'http',
      title: 'Host server error',
    })
    expect(await parquetError(403)).toMatchObject({
      title: 'File not found or not readable',
      action: expect.stringContaining('Buckets that deny listing') as string,
    })
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new Error(
          'failed http request https://example.test/run_outs.zip, status: 429 for bytes=0-9: Too Many Requests',
        ),
      ),
    ).toMatchObject({ title: 'Too many requests' })
  })

  it('reads a Visium matrix or MERSCOPE table over the load limit as a size limit', () => {
    for (const error of [
      new VisiumMatrixTooLargeError('https://example.test/matrix.h5', 400 * 1024 * 1024),
      new MerscopeCsvTooLargeError(
        'https://example.test/cell_by_gene.csv',
        400 * 1024 * 1024,
      ),
    ]) {
      expect(createStructuredLoadError('Dataset overview', error)).toMatchObject({
        code: 'size-limit',
        title: 'File too large to load',
        action: expect.stringContaining('retrying will not help') as string,
      })
    }
  })

  it('names the Parquet file that failed to decode, with one full stop', () => {
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new Error(
          'Unable to decode tissue_positions.parquet: Offset is outside the bounds of the DataView.',
        ),
      ),
    ).toMatchObject({
      code: 'parquet-decode',
      title: 'tissue_positions.parquet decode failed',
      message:
        'Unable to decode tissue_positions.parquet: Offset is outside the bounds of the DataView.',
      action:
        'Rewrite tissue_positions.parquet with a browser-compatible Parquet encoding.',
    })
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new RangeError('Offset is outside the bounds of the DataView.'),
      ).message,
    ).toMatch(/could not decode it: Offset is outside the bounds of the DataView\.$/)
  })

  it('names the address of a flat image the browser could not load', () => {
    const error = createStructuredLoadError(
      'Image tiles',
      new FlatImageLoadError(
        'https://example.test/visium/spatial/tissue_hires_image.png',
        new Error('The source image cannot be decoded.'),
      ),
    )

    expect(error).toMatchObject({ code: 'decode', title: 'Image could not be loaded' })
    expect(formatStructuredError(error)).toContain('tissue_hires_image.png')
    expect(error.action).toContain('CORS')
  })

  it('reports a read that timed out after its last attempt as a host not responding (O7)', () => {
    const timeout = new FetchTimeoutError('https://example.test/cells.zarr/0/0', 30_000)

    expect(createStructuredLoadError('Dataset overview', timeout)).toMatchObject({
      code: 'network',
      title: 'Host not responding',
      message: expect.stringContaining('https://example.test/cells.zarr/0/0'),
    })
    // As Icechunk's storage wraps it.
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new Error(
          `Failed to fetch https://example.test/repo/chunks/1: ${timeout.message}`,
        ),
      ).title,
    ).toBe('Host not responding')
  })
})

describe('what a host and a reader do to a range read, as errors', () => {
  const FILE = 'https://bucket.example.invalid/run.h5ad'

  it('says a reply that names other bytes than the range is not the range asked for', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new RangeReplyError(FILE, 'Content-Range bytes 0-9/100 does not match bytes 5-14'),
    )

    expect(error).toMatchObject({
      code: 'range-not-supported',
      title: 'Range reply is not the range asked for',
      message: expect.stringContaining('does not match bytes 5-14') as string,
    })
  })

  it('says the same of a body of another length', () => {
    for (const reason of [
      '3 bytes returned for bytes 0-9 (10 expected)',
      'more than 10 bytes returned for bytes 0-9',
      '12 bytes returned for bytes 0-9 (10 expected)',
    ]) {
      expect(
        createStructuredLoadError('Dataset overview', new RangeReplyError(FILE, reason)),
      ).toMatchObject({
        code: 'range-not-supported',
        title: 'Range reply is not the range asked for',
      })
    }
  })

  it('leaves a range reply that is an error status to the status', () => {
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new RangeReplyError(FILE, 'status: 416 for bytes 5-14: Range Not Satisfiable'),
      ),
    ).toMatchObject({ code: 'http', title: 'HTTP 416 response' })
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new RangeReplyError(FILE, 'status: 404 for bytes 5-14: Not Found'),
      ).title,
    ).toBe('File not found or not readable')
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new RangeReplyError(
          FILE,
          'the host ignored the range request (HTTP 200 for bytes 5-14)',
        ),
      ),
    ).toMatchObject({ code: 'range-not-supported', title: 'Byte-range requests blocked' })
  })

  it('says a reply that ended early, after the read was tried again, is a network failure', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new TruncatedBodyError(FILE, 3, 10),
    )

    expect(error).toMatchObject({
      code: 'network',
      title: 'Reply ended early',
      message: expect.stringContaining('ended after 3 of 10 bytes') as string,
    })
  })

  it('says a file that would have to be downloaded whole, over the limit, is too large', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new H5WholeFileTooLargeError(
        'cell_feature_matrix.h5',
        'the host did not give its size',
        400 * 1024 * 1024,
      ),
    )

    expect(error).toMatchObject({
      code: 'size-limit',
      title: 'File too large to download whole',
      message: expect.stringContaining(
        'cell_feature_matrix.h5 cannot be read in parts',
      ) as string,
      action: expect.stringContaining('did not answer range requests') as string,
    })
  })

  it('says an H5AD file that may only be read by range, on a host without ranges, needs them', () => {
    const error = createStructuredLoadError('Dataset overview', new H5adRangeOnlyError())

    expect(error).toMatchObject({
      code: 'range-not-supported',
      title: 'The file cannot be read in parts',
      action: expect.stringContaining('not downloaded whole') as string,
    })
  })

  it('says a zip over what the reader accepts is too large, and a damaged one is damaged', () => {
    const tooLarge = createStructuredLoadError(
      'Dataset overview',
      new ZipArchiveError(
        'https://bucket.example.invalid/run.zip',
        'has a central directory of 300,000,000 bytes, over the 268,435,456 this reader accepts.',
        { kind: 'too-large' },
      ),
    )
    const damaged = createStructuredLoadError(
      'Dataset overview',
      new ZipArchiveError(
        'https://bucket.example.invalid/run.zip',
        'a.bin ends past the end of the file, so the archive is damaged or cut short.',
        { kind: 'damaged' },
      ),
    )

    expect(tooLarge).toMatchObject({
      code: 'size-limit',
      title: 'Zip directory or entry too large',
    })
    expect(damaged).toMatchObject({
      code: 'decode',
      title: 'Zip archive damaged or cut short',
    })
  })

  it('takes a range reply error behind a zip error for what it is', () => {
    const behind = new RangeReplyError(
      'https://bucket.example.invalid/run.zip',
      'Content-Range bytes 0-9/100 does not match bytes 5-14',
    )
    const wrapped = new ZipArchiveError(
      'https://bucket.example.invalid/run.zip',
      behind.message,
      { cause: behind },
    )

    expect(createStructuredLoadError('Dataset overview', wrapped)).toMatchObject({
      code: 'range-not-supported',
      title: 'Range reply is not the range asked for',
    })
    // Without the cause, the zip error is nothing in particular.
    expect(
      createStructuredLoadError(
        'Dataset overview',
        new ZipArchiveError('https://bucket.example.invalid/run.zip', 'is not a zip.'),
      ).code,
    ).toBe('unknown')
  })

  it('shows no credentials of an address in what it says (EXP-026)', () => {
    const signed = `${FILE}?X-Amz-Signature=fake&X-Amz-Credential=fake`
    const failures = [
      new Error(`Configure the host to honor byte-range GET requests for ${signed}.`),
      new RangeReplyError(
        signed,
        'Content-Range bytes 0-9/100 does not match bytes 5-14',
      ),
      new RangeReplyError(signed, 'the host ignored the range request (HTTP 200)'),
      new RangeReplyError(signed, 'status: 404 for bytes 5-14: Not Found'),
      new TruncatedBodyError(signed, 3, 10),
      new TypeError(`Failed to fetch ${signed}`),
    ]

    for (const failure of failures) {
      const error = createStructuredLoadError('Dataset overview', failure, {
        url: signed,
      })
      const shown = JSON.stringify(error)

      expect(shown).not.toContain('X-Amz-')
      expect(shown).toContain(FILE)
      expect(formatStructuredError(error)).not.toContain('X-Amz-')
    }
  })

  it('shows no credentials in the files a failed detection lists', () => {
    const signed = `${FILE}?X-Amz-Signature=fake&X-Amz-Credential=fake`
    const error = createStructuredLoadError(
      'Dataset overview',
      datasetDetectionError([
        {
          path: 'explorer.json',
          url: signed,
          ok: false,
          error: `Failed to fetch ${signed}`,
        },
      ]),
    )
    const shown = JSON.stringify(error)

    expect(shown).not.toContain('X-Amz-')
    expect(error.detail).toContain(FILE)
  })

  it('still sees the scheme and host of a signed plain-http address (insecure reads)', () => {
    const error = createStructuredLoadError(
      'Dataset overview',
      new TypeError(
        'Failed to fetch http://bucket.example.invalid/run.h5ad?X-Amz-Signature=fake',
      ),
      { pageUrl: 'https://explorer.example.invalid/' },
    )

    expect(error.action).toContain('mixed content')
    expect(JSON.stringify(error)).not.toContain('X-Amz-')
  })
})

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('The read was expected to fail')
}
