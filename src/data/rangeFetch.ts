import { rangeReplyHeadError } from './hostResponses'

// A fetch for Parquet readers whose Range requests skip Chromium's HTTP
// cache, as TIFF tiles and Zarr shards do. The cache lets one Range request
// to a URL through at a time, until its headers arrive, so the column chunks
// a reader asks for together went out one after another (O11 in the
// optimization pass), and two reads of the same bytes at once can get a
// body cut short. Other requests, such as hyparquet's HEAD, keep the cache.
//
// A reply to a Range request must be the range. hyparquet takes a 200 for the
// whole file and keeps all of it, so a host that ignores Range would have a
// large file downloaded into memory by the first data page: a 2xx other than
// 206 is refused with its body cancelled, in the wording of a range reply
// that is not the range (RangeReplyError), and so is a 206 whose Content-Range,
// where the host lets the page read it, starts elsewhere. A 200 is let
// through when the range starts at 0 and the reply's Content-Length shows the
// whole file is no larger than the range, as it is for a small file
// (hyparquet asks for one in a single range from byte 0), whether the host
// ignores Range or sends a file in full when the range covers it. Error
// statuses are left to hyparquet. Requests without a Range header are passed
// on as they are.
export function rangeReadsWithoutHttpCache(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    )

    if (!headers.has('Range')) {
      return fetcher(input, init)
    }

    const response = await fetcher(input, { ...init, cache: 'no-store' })
    const range = requestedRange(headers.get('Range'))

    if (range === undefined) {
      return response
    }

    // hyparquet probes a file's size with `bytes=0-0` when HEAD fails, and
    // takes the Content-Length of a 200 from a host that ignores Range,
    // aborting the body itself. Every read of data after it is refused above.
    if (response.status === 200 && range.start === 0 && range.end === 0) {
      return response
    }

    const url = input instanceof Request ? input.url : String(input)
    const refusal = rangeReplyHeadError(url, response, range)

    if (refusal === undefined) {
      return response
    }

    await response.body?.cancel().catch(() => undefined)
    throw refusal
  }
}

// The single range `bytes=a-b` or `bytes=a-` of a Range header, which is all
// hyparquet sends.
function requestedRange(
  header: string | null,
): { readonly start: number; readonly end: number | undefined } | undefined {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header?.trim() ?? '')

  return match === null
    ? undefined
    : { start: Number(match[1]), end: match[2] === '' ? undefined : Number(match[2]) }
}
