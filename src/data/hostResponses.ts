// A cross-origin request that fails without a response (`TypeError: Failed to
// fetch`) may be a network failure, a CORS rule, or an error response sent
// without CORS headers. Some hosts (Apache at ftp.ebi.ac.uk, for the
// BioImage Archive) add CORS headers only to successful responses, so the
// browser hides their 404s and a missing file looks like a network failure.
// Detection and Range probes record which origins have answered readably, so
// a later failure on such an origin can be reported as a likely missing file.
// They also record the files that have answered, since a file that answered
// is there: a later failure to read it is a network failure (a refused or
// dropped connection), not a hidden error response.

interface OriginResponses {
  // The origin has let the app read an error status, so it does send CORS
  // headers on errors and a failure there is not a hidden error response.
  readableError: boolean
}

const originResponses = new Map<string, OriginResponses>()
// Whether each origin answers HEAD readably, or only GET.
const originHeadSupport = new Map<string, 'head' | 'get'>()
// The files known to be there, most recent last: they answered with a success
// status, or a folder listing names them. Zarr stores have a file per chunk,
// so only the most recent are kept.
const knownFiles = new Set<string>()
const KNOWN_FILES_KEPT = 4_096
// The files the user or a manifest named, most recent last. They should be
// there, so a failed fetch for one is tried again; it is still reported as a
// likely missing file when no attempt is answered, since a name can be wrong.
const expectedFiles = new Set<string>()
const EXPECTED_FILES_KEPT = 256

export class LikelyMissingFileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'LikelyMissingFileError'
  }
}

export function noteReadableResponse(url: string, status: number): void {
  const origin = originOf(url)

  if (origin === undefined) {
    return
  }

  const record = originResponses.get(origin) ?? { readableError: false }
  record.readableError ||= status >= 400
  originResponses.set(origin, record)
  if (status >= 200 && status < 300) {
    noteKnownFile(url)
  }
}

// Records that the file at `url` is there: it answered, or a folder listing
// read from its host names it.
export function noteKnownFile(url: string): void {
  keepRecent(knownFiles, fileKey(url), KNOWN_FILES_KEPT)
}

// Records that the user or a manifest named the file at `url`.
export function noteExpectedFile(url: string): void {
  keepRecent(expectedFiles, fileKey(url), EXPECTED_FILES_KEPT)
}

// Whether the file at `url` was named by the user or a manifest.
export function isExpectedFile(url: string): boolean {
  return expectedFiles.has(fileKey(url))
}

// Whether the file at `url` is known to be there, so that a failed fetch for
// it is a network failure rather than a hidden error response.
export function isKnownFile(url: string): boolean {
  return knownFiles.has(fileKey(url))
}

// The error to report instead of `cause` when `cause` is a failed fetch on an
// origin that has answered readably but never with an error status, for a
// file not known to be there.
export function likelyMissingFileError(
  label: string,
  url: string,
  cause: unknown,
): LikelyMissingFileError | undefined {
  const origin = originOf(url)
  const record = origin === undefined ? undefined : originResponses.get(origin)

  if (
    !isFailedFetch(cause) ||
    record === undefined ||
    record.readableError ||
    isKnownFile(url)
  ) {
    return undefined
  }

  return new LikelyMissingFileError(
    `${label} could not be read. The request for ${url} failed without a readable response, although other files on ${new URL(url).host} were readable, so the file is most likely missing. This host does not appear to send CORS headers with error responses, so the browser cannot report the HTTP status.`,
    { cause },
  )
}

// Whether `url`'s origin has answered readably but never with an error
// status, so that a failed fetch there is more likely an error response it
// hid than a network failure.
export function hidesErrorResponses(url: string): boolean {
  const origin = originOf(url)
  const record = origin === undefined ? undefined : originResponses.get(origin)

  return record !== undefined && !record.readableError
}

// A HEAD request for hosts whose CORS rules allow GET only (the
// azimuth-vitessce S3 bucket): they answer HEAD without CORS headers, so it
// fails like a network error. When HEAD fails on an origin where none has
// succeeded, a one-byte Range GET stands in, returned as a bodiless response
// whose Content-Length is the file's size from Content-Range. An origin that
// answers it is sent that GET from then on instead of HEAD, once the HEAD has
// failed a second time, and only if the GET told the size: a refused or
// dropped connection fails the same way, and the GET cannot tell the size on
// a host that hides Content-Range (the BioImage Archive, Zenodo), so one
// failure does not decide it.
export async function fetchHead(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const origin = originOf(url)
  const support = origin === undefined ? undefined : originHeadSupport.get(origin)

  if (support === 'get') {
    return fetchFirstByteAsHead(fetcher, url, init)
  }

  try {
    const response = await fetcher(url, { ...init, method: 'HEAD' })

    if (origin !== undefined) {
      originHeadSupport.set(origin, 'head')
    }

    return response
  } catch (cause) {
    // Read again: a HEAD sent alongside this one may have succeeded since.
    if (
      origin === undefined ||
      originHeadSupport.get(origin) === 'head' ||
      !isFailedFetch(cause) ||
      init.signal?.aborted === true
    ) {
      throw cause
    }

    let response: Response

    try {
      response = await fetchFirstByteAsHead(fetcher, url, init)
    } catch {
      throw cause
    }

    if (response.ok) {
      try {
        const head = await fetcher(url, { ...init, method: 'HEAD' })

        originHeadSupport.set(origin, 'head')
        return head
      } catch (again) {
        if (isAborted(init.signal)) {
          throw again
        }
      }
    }

    // A GET that cannot tell the size (the host hides Content-Range) is no
    // stand-in for HEAD, so HEAD is tried again next time.
    if (!response.ok || response.headers.has('Content-Length')) {
      originHeadSupport.set(origin, 'get')
    }

    return response
  }
}

async function fetchFirstByteAsHead(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const requestHeaders = new Headers(init.headers)
  requestHeaders.set('Range', 'bytes=0-0')
  const response = await fetcher(url, {
    ...init,
    method: 'GET',
    headers: requestHeaders,
    cache: 'no-store',
  })
  // A host that ignores Range sends the whole file.
  void response.body?.cancel().catch(() => undefined)

  const headers = new Headers(response.headers)
  const size = /\/(\d+)\s*$/.exec(response.headers.get('Content-Range') ?? '')?.[1]
  // An empty file has no first byte: 416 with `bytes */0`.
  const partial = response.status === 206 || (response.status === 416 && size === '0')

  if (partial) {
    if (size === undefined) {
      headers.delete('Content-Length')
    } else {
      headers.set('Content-Length', size)
    }
  }

  return new Response(null, {
    status: partial ? 200 : response.status,
    statusText: partial ? 'OK' : response.statusText,
    headers,
  })
}

// The range a reader asked for: `start` inclusive, `end` exclusive.
export interface RangeReplyExpectation {
  readonly url: string
  readonly start: number
  readonly end: number
  // The file's size, when the reader knows it from an earlier reply: a range
  // reaching past it is answered up to the end of the file.
  readonly fileByteLength?: number
  // For a file whose size is not known yet: the range may reach past its end,
  // so a reply that stops short of the range is taken as the end of the file.
  readonly mayEndEarly?: boolean
}

// A reply to a range request that is not the bytes asked for. The message
// names the URL and the range, in the wording the load error classifier reads:
// "ignored the range request" for a host that sent a whole file, and
// "status: <code>" for an error status.
export class RangeReplyError extends Error {
  // The message without the URL, for readers that add their own.
  readonly reason: string

  constructor(url: string, reason: string) {
    super(`failed http request ${url}, ${reason}`)
    this.name = 'RangeReplyError'
    this.reason = reason
  }
}

export interface CheckedRangeReply {
  readonly body: ReadableStream<Uint8Array<ArrayBuffer>>
  // The most bytes the body may hold, and whether it must hold exactly that
  // many (it need not when the range may end early).
  readonly maximum: number
  readonly exact: boolean
  readonly url: string
  // `bytes <first>-<last>`, for messages.
  readonly asked: string
}

// The size of the whole file a host sent for a range request that reaches from
// the file's start, or undefined. A host may answer 200 with the file when the
// range covers all of it, and one that ignores Range does the same: the file
// is the range when its Content-Length, which CORS always exposes, is no more
// than the range asked for, so a reader of a small file (a Parquet file under
// its footer size is asked for in one range from byte 0) gets its bytes
// without the host's help. A 200 whose Content-Length is larger, absent, or
// of an encoded body (which it may count compressed) is a whole file of
// unknown size, which is not downloaded for a part of it. `end` is exclusive;
// undefined for a range with no end.
function wholeFileForRange(
  response: Response,
  start: number,
  end: number | undefined,
): number | undefined {
  if (response.status !== 200 || start !== 0 || end === undefined) {
    return undefined
  }

  const encoding = response.headers.get('Content-Encoding')?.trim().toLowerCase()
  const contentLength = response.headers.get('Content-Length')?.trim()

  if (
    (encoding !== undefined && encoding !== '' && encoding !== 'identity') ||
    contentLength === undefined ||
    !/^\d+$/.test(contentLength)
  ) {
    return undefined
  }

  const size = Number(contentLength)

  return Number.isSafeInteger(size) && size <= end ? size : undefined
}

// Checks the status and headers of a reply to a range request, before any of
// its body is read, and returns its body; it cancels the body and throws
// RangeReplyError when the reply is not the range asked for:
// - HTTP 206 is required. A host that ignores Range answers 200 with the
//   whole file, which is taken only where the range reaches from the file's
//   start and covers all of it (wholeFileForRange); any other status is an
//   error.
// - Content-Range must name the bytes asked for, where the host lets the page
//   read it (many hide it; the checks below do not need it). Its total must
//   be the file's size when that is known.
// - Content-Length, which CORS always exposes, must be the length asked for.
// A host that hides Content-Range and sends a body of the right length from
// the wrong offset cannot be told from a good reply.
export async function checkRangeReply(
  response: Response,
  expected: RangeReplyExpectation,
): Promise<CheckedRangeReply> {
  const { url, start, end } = expected
  const asked = `bytes ${start}-${end - 1}`
  const refuse = async (reason: string): Promise<never> => {
    await response.body?.cancel().catch(() => undefined)
    throw new RangeReplyError(url, reason)
  }

  if (response.status !== 206) {
    const whole = wholeFileForRange(response, start, end)

    if (whole !== undefined) {
      if (expected.fileByteLength !== undefined && whole !== expected.fileByteLength) {
        return refuse(
          `the host sent a whole file of ${whole} bytes for ${asked}, not the ${expected.fileByteLength} of the file`,
        )
      }

      if (response.body === null) {
        return refuse(`no body returned for ${asked}`)
      }

      return { body: response.body, maximum: whole, exact: true, url, asked }
    }

    return refuse(
      response.status === 200
        ? `the host ignored the range request (HTTP 200 for ${asked})`
        : `status: ${response.status} for ${asked}: ${response.statusText}`,
    )
  }

  let limit =
    expected.fileByteLength === undefined ? end : Math.min(end, expected.fileByteLength)
  let exact = expected.mayEndEarly !== true
  const contentRange = response.headers.get('Content-Range')

  if (contentRange !== null) {
    const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim())

    if (match === null || Number(match[1]) !== start) {
      return refuse(`Content-Range ${contentRange} does not match ${asked}`)
    }

    const total = match[3] === '*' ? undefined : Number(match[3])

    if (total !== undefined) {
      if (expected.fileByteLength !== undefined && total !== expected.fileByteLength) {
        return refuse(
          `Content-Range ${contentRange} is for a file of ${total} bytes, not ${expected.fileByteLength}`,
        )
      }

      limit = Math.min(limit, total)
      // The host says where the file ends, so the reply must reach there.
      exact = true
    }

    const last = Number(match[2])

    if (exact ? last !== limit - 1 : last > limit - 1) {
      return refuse(`Content-Range ${contentRange} does not match ${asked}`)
    }

    if (!exact) {
      limit = last + 1
    }
  }

  const maximum = Math.max(0, limit - start)
  const contentLength = response.headers.get('Content-Length')

  if (
    contentLength !== null &&
    (exact ? Number(contentLength) !== maximum : !(Number(contentLength) <= maximum))
  ) {
    return refuse(`${contentLength} bytes returned for ${asked} (${maximum} expected)`)
  }

  if (response.body === null) {
    return refuse(`no body returned for ${asked}`)
  }

  return { body: response.body, maximum, exact, url, asked }
}

// The error for a reply that is not the range `start` to `end` (inclusive; open
// ended when undefined) of a request, judged by its status and Content-Range
// start alone, or undefined when it may be. For readers that read the body
// themselves (hyparquet): a 2xx other than 206 is a host that ignored Range,
// unless it is a 200 whose Content-Length shows the file is no larger than a
// range from its start (wholeFileForRange), and a 206 whose readable
// Content-Range starts elsewhere is other bytes. An error status is left to
// the reader, which reports it in its own words.
export function rangeReplyHeadError(
  url: string,
  response: Response,
  range: { readonly start: number; readonly end: number | undefined },
): RangeReplyError | undefined {
  const asked = `bytes ${range.start}-${range.end ?? ''}`

  if (response.status !== 206) {
    return response.ok &&
      wholeFileForRange(
        response,
        range.start,
        range.end === undefined ? undefined : range.end + 1,
      ) === undefined
      ? new RangeReplyError(
          url,
          `the host ignored the range request (HTTP ${response.status} for ${asked})`,
        )
      : undefined
  }

  const contentRange = response.headers.get('Content-Range')
  const match =
    contentRange === null
      ? null
      : /^bytes (\d+)-\d+\/(\d+|\*)$/i.exec(contentRange.trim())

  return match !== null && Number(match[1]) !== range.start
    ? new RangeReplyError(url, `Content-Range ${contentRange} does not match ${asked}`)
    : undefined
}

// The bytes of a reply to a range request that checkRangeReply accepts: read
// only up to the range asked for, so a reply longer than that is cancelled
// rather than downloaded, and exactly that long unless the range may end
// early.
export async function readRangeReply(
  response: Response,
  expected: RangeReplyExpectation,
): Promise<Uint8Array<ArrayBuffer>> {
  const { body, maximum, exact, url, asked } = await checkRangeReply(response, expected)
  const reader = body.getReader()
  // A length the host declared sizes the result; otherwise the chunks are
  // joined at the end, so a range asked for by a file's own metadata (a tile's
  // byte count) does not size an allocation before its bytes arrive.
  const contentLength = response.headers.get('Content-Length')
  const output =
    contentLength === null ? undefined : new Uint8Array(Number(contentLength))
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let received = 0

  for (;;) {
    const { done, value } = await reader.read()

    if (done) {
      break
    }

    if (received + value.byteLength > maximum) {
      await reader.cancel().catch(() => undefined)
      throw new RangeReplyError(url, `more than ${maximum} bytes returned for ${asked}`)
    }

    if (output === undefined) {
      chunks.push(value)
    } else {
      output.set(value, received)
    }

    received += value.byteLength
  }

  if (exact && received !== maximum) {
    throw new RangeReplyError(
      url,
      `${received} bytes returned for ${asked} (${maximum} expected)`,
    )
  }

  if (output !== undefined) {
    return received === output.byteLength ? output : output.slice(0, received)
  }

  const joined = new Uint8Array(received)
  let offset = 0

  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }

  return joined
}

// The body of a checked reply for a reader that streams it: it fails when it
// runs past the range asked for, or ends short of it.
export function boundedRangeBody(
  reply: CheckedRangeReply,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const { maximum, exact, url, asked } = reply
  let received = 0

  return reply.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        received += chunk.byteLength

        if (received > maximum) {
          throw new RangeReplyError(
            url,
            `more than ${maximum} bytes returned for ${asked}`,
          )
        }

        controller.enqueue(chunk)
      },
      flush() {
        if (exact && received !== maximum) {
          throw new RangeReplyError(
            url,
            `${received} bytes returned for ${asked} (${maximum} expected)`,
          )
        }
      },
    }),
  )
}

export function clearHostResponses(): void {
  originResponses.clear()
  originHeadSupport.clear()
  knownFiles.clear()
  expectedFiles.clear()
}

function isFailedFetch(cause: unknown): boolean {
  return cause instanceof Error && cause.name === 'TypeError'
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

// Adds `key` to `set` as its most recent entry, dropping the oldest past `kept`.
function keepRecent(set: Set<string>, key: string, kept: number): void {
  set.delete(key)
  set.add(key)
  if (set.size > kept) {
    set.delete(set.values().next().value ?? key)
  }
}

// Read through a function, since the signal may abort while a request waits.
function isAborted(signal: AbortSignal | null | undefined): boolean {
  return signal?.aborted === true
}

// A file's address as the request sends it: escaped, without its fragment.
function fileKey(url: string): string {
  try {
    const parsed = new URL(url)

    parsed.hash = ''
    return parsed.href
  } catch {
    return url
  }
}
