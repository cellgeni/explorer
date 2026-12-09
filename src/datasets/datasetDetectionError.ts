import type { DatasetProbeResult } from './datasetFactory'
import { isPrivateS3Address } from '../data/s3Access'
import { displayAddress, s3SourceOf } from '../utils/s3Address'
import { urlWithoutCredentials } from '../utils/urlCredentials'

// Why detection found no dataset it can read (plan 15.1-E). Probes that show
// a file is absent rule it out: a 404, a 403 as buckets that deny listing send
// for missing files, a file missing from the folder listing, or a failed fetch
// on a host that hides its error responses. When every probe rules its file
// out, the kind is not-found; otherwise the probes left open name the cause:
// - access-denied: the host asked for credentials (401);
// - server-error: the host failed (5xx);
// - refused: the host answered with another client error, such as 400, 405
//   or 429 (15.5-B; these were reported as blocked);
// - timeout: no answer before the probe timeout;
// - blocked: no response at all, which in a browser is a CORS block or a
//   network failure;
// - unsupported: some files were readable but form no layout the app knows.
export type DatasetDetectionErrorKind =
  | 'not-found'
  | 'access-denied'
  | 'blocked'
  | 'timeout'
  | 'server-error'
  | 'refused'
  | 'unsupported'

// Probe errors detection records without a status.
export const PROBE_NOT_LISTED = 'not in the folder listing'
// A fetch that failed without a response on a host that has answered other
// requests readably, never with an error status: the host hides its error
// responses (src/data/hostResponses.ts), so the file is most likely missing.
export const PROBE_HIDDEN_ERROR = 'no readable response, most likely missing'
// A fetch that failed without a response, in place of the browser's "Failed to
// fetch".
export const PROBE_NO_RESPONSE = 'no response'

const TIMED_OUT = /^Request timed out\b/

export function isTimedOutProbe(probe: DatasetProbeResult): boolean {
  return probe.status === undefined && TIMED_OUT.test(probe.error ?? '')
}

export const DATASET_DETECTION_ERROR_NAME = 'DatasetDetectionError'

export class DatasetDetectionError extends Error {
  readonly kind: DatasetDetectionErrorKind
  readonly checked: readonly DatasetProbeResult[]
  // The address ends in a file ending but was looked at as a folder, where
  // nothing was found: most likely a typo in the address (ISS-136).
  readonly typedEnding: boolean
  // An s3:// address read without credentials, which a private bucket
  // refuses as if its files were missing (ISS-041).
  readonly s3WithoutCredentials: boolean

  constructor(
    kind: DatasetDetectionErrorKind,
    message: string,
    checked: readonly DatasetProbeResult[],
    {
      typedEnding = false,
      s3WithoutCredentials = false,
    }: { readonly typedEnding?: boolean; readonly s3WithoutCredentials?: boolean } = {},
  ) {
    super(message)
    this.name = DATASET_DETECTION_ERROR_NAME
    this.kind = kind
    this.checked = checked
    this.typedEnding = typedEnding
    this.s3WithoutCredentials = s3WithoutCredentials
  }
}

// Detection reads http and https addresses, and paths on the viewer's own
// host ("/data/sample.h5ad", "./run-1"). An address pasted without its scheme
// ("data.example.org/run-1") is neither.
export function isWebAddress(address: string): boolean {
  if (/^\.{0,2}\//.test(address)) return true

  try {
    const { protocol } = new URL(address)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

export const DATASET_ADDRESS_ERROR_NAME = 'DatasetAddressError'

export class DatasetAddressError extends Error {
  constructor(address: string) {
    super(
      `"${address}" is not a web address: it does not start with https:// or http://, or with / for a path on this site.`,
    )
    this.name = DATASET_ADDRESS_ERROR_NAME
  }
}

export const DATASET_ADDRESS_CREDENTIALS_ERROR_NAME = 'DatasetAddressCredentialsError'

// An address with a user name or password (`https://user:pass@host/`), which
// browsers refuse to fetch (S3). The message leaves them out.
export class DatasetAddressCredentialsError extends Error {
  constructor(address: string) {
    super(
      `${urlWithoutCredentials(address).url} is given with a user name or password, which browsers do not send with data requests.`,
    )
    this.name = DATASET_ADDRESS_CREDENTIALS_ERROR_NAME
  }
}

// A zip that holds nothing read from a zip, such as a zipped Xenium run: the
// advice is to unzip it, not to check its files (EXP-327).
export class UnsupportedZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedZipError'
  }
}

// A folder whose index page lists several CosMx runs: each run is opened by
// one of its flat files' addresses.
export class CosmxRunChoiceError extends Error {
  readonly runs: readonly string[]

  constructor(folderUrl: string, runs: readonly string[], exampleUrl: string) {
    super(
      `${folderUrl} holds ${runs.length.toLocaleString()} CosMx runs (${runs.join(', ')}). Open one run by the address of its exprMat file, such as ${exampleUrl}.`,
    )
    this.name = 'CosmxRunChoiceError'
    this.runs = runs
  }
}

// An address the reader chosen for it cannot open, such as a zip that holds
// another platform's data.
export class DatasetReaderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DatasetReaderError'
  }
}

const LISTED_FILE_LIMIT = 5

export function classifyDatasetDetection(
  checked: readonly DatasetProbeResult[],
): DatasetDetectionErrorKind {
  if (checked.length === 0 || checked.some((probe) => probe.ok)) return 'unsupported'

  const open = openProbes(checked)

  if (open.length === 0) return 'not-found'

  const statuses = open.flatMap((probe) =>
    probe.status === undefined ? [] : [probe.status],
  )

  if (statuses.some((status) => status === 401)) return 'access-denied'
  if (statuses.length > 0) {
    return statuses.every((status) => status >= 500) ? 'server-error' : 'refused'
  }

  return open.every(isTimedOutProbe) ? 'timeout' : 'blocked'
}

// The probes that leave their file's presence open.
function openProbes(checked: readonly DatasetProbeResult[]): DatasetProbeResult[] {
  return checked.filter(
    (probe) =>
      probe.status !== 403 &&
      probe.status !== 404 &&
      probe.error !== PROBE_NOT_LISTED &&
      probe.error !== PROBE_HIDDEN_ERROR,
  )
}

// The error thrown when detection returns no platform for `address`, the
// dataset address it looked at.
export function datasetDetectionError(
  checked: readonly DatasetProbeResult[],
  address?: string,
): DatasetDetectionError {
  const kind = classifyDatasetDetection(checked)
  const typedEnding =
    kind === 'not-found' &&
    address !== undefined &&
    checked.length > 1 &&
    FILE_ENDING.test(lastSegment(address))
  const s3WithoutCredentials =
    address !== undefined &&
    s3SourceOf(address) !== undefined &&
    !isPrivateS3Address(checked[0]?.url ?? address)

  return new DatasetDetectionError(
    kind,
    typedEnding && address !== undefined
      ? `Nothing was found at ${urlWithoutCredentials(displayAddress(address)).url}.`
      : detectionMessage(kind, checked),
    checked,
    { typedEnding, s3WithoutCredentials },
  )
}

// A file ending such as ".jsn" or ".h5ab": a dot, then a letter and up to
// five letters or digits.
const FILE_ENDING = /\.[a-z][a-z0-9]{0,5}$/i

function lastSegment(address: string): string {
  let path = address

  try {
    path = new URL(address).pathname
  } catch {
    // A path on this site: use it as given.
  }

  return path.replace(/\/+$/, '').split('/').at(-1) ?? ''
}

function detectionMessage(
  kind: DatasetDetectionErrorKind,
  checked: readonly DatasetProbeResult[],
): string {
  const open = openProbes(checked)
  // "for 3 of the 32 expected files", or "for the expected files"
  const share =
    open.length < checked.length
      ? `${open.length.toLocaleString()} of the ${checked.length.toLocaleString()} expected files`
      : 'the expected files'

  switch (kind) {
    case 'not-found': {
      if (checked.length > 1) {
        return `None of the ${checked.length.toLocaleString()} expected files were found at this address.`
      }

      const name = checked[0]?.path ?? 'The expected file'
      // Buckets that deny listing answer 403 for a missing file, and for one
      // that is not public (ISS-039).
      return checked[0]?.status === 403
        ? `The host refused ${name} (HTTP 403): it is not there, or it is not public.`
        : `${name} was not found at this address.`
    }
    case 'access-denied':
      return 'The host asked for credentials, which the browser cannot send here.'
    case 'blocked':
      return open.length < checked.length
        ? `The browser got no response for ${share}, so they may be there. The host may not allow cross-origin requests (CORS) for them, or the network dropped them.`
        : 'The browser got no response. The host name may be wrong or the host unreachable, or the host may not allow cross-origin requests (CORS).'
    case 'timeout': {
      const timeoutMs = /after ([\d,]+) ms/.exec(open[0]?.error ?? '')?.[1]
      const seconds =
        timeoutMs === undefined ? undefined : Number(timeoutMs.replace(/,/g, '')) / 1000
      return `The host did not answer the requests for ${share} ${seconds === undefined ? 'in time' : `within ${seconds.toLocaleString()} s`}.`
    }
    case 'server-error':
      return `The host returned server errors for ${share} (${listStatuses(open)}).`
    case 'refused':
      return `The host refused the requests for ${share} (${listStatuses(open)}).`
    case 'unsupported': {
      const found = checked.filter((probe) => probe.ok).map((probe) => probe.path)
      return found.length === 0
        ? 'No supported dataset layout was found.'
        : `Found ${listFiles(found)}, but not a dataset layout the app reads.`
    }
  }
}

// "HTTP 405" or "HTTP 400 and 429"
function listStatuses(checked: readonly DatasetProbeResult[]): string {
  const statuses = [
    ...new Set(
      checked.flatMap((probe) => (probe.status === undefined ? [] : [probe.status])),
    ),
  ].sort((left, right) => left - right)
  const last = statuses.pop()
  return statuses.length === 0
    ? `HTTP ${String(last)}`
    : `HTTP ${statuses.join(', ')} and ${String(last)}`
}

// "a, b and 3 more"
function listFiles(paths: readonly string[]): string {
  const shown = paths.slice(0, LISTED_FILE_LIMIT).join(', ')
  const rest = paths.length - LISTED_FILE_LIMIT
  return rest > 0 ? `${shown} and ${rest.toLocaleString()} more` : shown
}
