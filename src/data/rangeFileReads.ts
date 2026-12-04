// Byte ranges of one image file (ND2, CZI) read by its own loader: the reads
// that open it, and the bytes already read that later reads can come from.
import { readRangeReply } from './hostResponses'
import { responseValidator } from './persistentByteRangeCache'

export interface RangeRead {
  readonly bytes: Uint8Array
  // The file size from Content-Range, when the host lets scripts read it.
  readonly total?: number
  readonly validator?: string
}

// Bytes [start, end) of the file. `mayEndEarly` is for reads made before
// the file's size is known, or that may run past its end.
export async function fetchFileRange(
  fetcher: typeof fetch,
  url: string,
  start: number,
  end: number,
  signal?: AbortSignal,
  mayEndEarly = false,
): Promise<RangeRead> {
  // Chromium's HTTP cache lets one Range request to a URL through at a time;
  // frames are kept in the byte-range cache instead.
  const response = await fetcher(url, {
    headers: { Range: `bytes=${start.toString()}-${(end - 1).toString()}` },
    cache: 'no-store',
    ...(signal === undefined ? {} : { signal }),
  })
  // Only the headers are read here, so the file's size and validator are
  // taken before the body is.
  const total = Number(
    /\/(\d+)\s*$/.exec(response.headers.get('Content-Range') ?? '')?.[1],
  )
  const validator = responseValidator(response.headers)

  return {
    bytes: await readRangeReply(response, {
      url,
      start,
      end,
      ...(mayEndEarly ? { mayEndEarly } : {}),
    }),
    ...(Number.isSafeInteger(total) && total > 0 ? { total } : {}),
    ...(validator === undefined ? {} : { validator }),
  }
}

export interface KnownBytes {
  readonly start: number
  readonly bytes: Uint8Array
}

// Bytes [start, end) of the file: from bytes already read when they hold
// them, else read.
export async function readFileBytes(
  fetcher: typeof fetch,
  url: string,
  known: readonly KnownBytes[],
  start: number,
  end: number,
): Promise<Uint8Array> {
  for (const read of known) {
    if (start >= read.start && end <= read.start + read.bytes.byteLength) {
      return read.bytes.subarray(start - read.start, end - read.start)
    }
  }

  return (await fetchFileRange(fetcher, url, start, end)).bytes
}
