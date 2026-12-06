import { fetchHead } from '../data/hostResponses'
import { fetchFileRange } from '../data/rangeFileReads'
import { throwIfAborted } from '../utils/abort'

// The bytes of a `.npy` file, an `.npz` member or a pickled array, read in
// parts: from the web by range requests, from a picked file by slices, or
// from memory (an inflated `.npz` member).
export interface NpyByteSource {
  readonly byteLength: number
  // Bytes from the start that are read without a request.
  readonly knownBytes?: number
  // Bytes [start, end).
  read(start: number, end: number, signal?: AbortSignal): Promise<Uint8Array>
}

// Read first, so a `.npy` header (a few hundred bytes) and most pickled
// dicts' structure come in the request that tells the size.
export const NPY_FIRST_READ_BYTES = 64 * 1024

export function memoryByteSource(bytes: Uint8Array): NpyByteSource {
  return {
    byteLength: bytes.byteLength,
    read: (start, end, signal) => {
      throwIfAborted(signal)
      return Promise.resolve(bytes.subarray(start, end))
    },
  }
}

export function blobByteSource(blob: Blob): NpyByteSource {
  return {
    byteLength: blob.size,
    read: async (start, end, signal) => {
      throwIfAborted(signal)
      const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer())
      throwIfAborted(signal)
      return bytes
    },
  }
}

// `length` bytes of `source` from `offset`: a stored `.npz` member.
export function partByteSource(
  source: NpyByteSource,
  offset: number,
  length: number,
): NpyByteSource {
  return {
    byteLength: length,
    read: (start, end, signal) => source.read(offset + start, offset + end, signal),
  }
}

// The file at `url`. Its size comes from the first read's Content-Range, or
// from a HEAD sent alongside, for hosts that hide Content-Range from scripts
// (the BioImage Archive, Zenodo).
export async function urlByteSource(
  url: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<NpyByteSource> {
  const sizeFromHead = fetchHead(
    fetcher,
    url,
    signal === undefined ? {} : { signal },
  ).then(
    (response) => {
      const length = Number(response.headers.get('Content-Length'))
      return response.ok && Number.isSafeInteger(length) && length > 0
        ? length
        : undefined
    },
    () => undefined,
  )
  const first = await fetchFileRange(fetcher, url, 0, NPY_FIRST_READ_BYTES, signal, true)
  const byteLength =
    first.bytes.byteLength < NPY_FIRST_READ_BYTES
      ? first.bytes.byteLength
      : (first.total ?? (await sizeFromHead))

  if (byteLength === undefined) {
    throw new Error(
      'The host did not tell the file size: it sends neither Content-Range nor a Content-Length for HEAD requests.',
    )
  }

  return withKnownStart(rangeByteSource(url, fetcher, byteLength), first.bytes)
}

// `source`, whose first bytes, `known`, were read already.
export function withKnownStart(source: NpyByteSource, known: Uint8Array): NpyByteSource {
  return {
    byteLength: source.byteLength,
    knownBytes: known.byteLength,
    read: (start, end, signal) => {
      if (end <= known.byteLength) {
        throwIfAborted(signal)
        return Promise.resolve(known.subarray(start, end))
      }

      return source.read(start, end, signal)
    },
  }
}

// The file at `url`, whose size is known, read by range requests.
export function rangeByteSource(
  url: string,
  fetcher: typeof fetch,
  byteLength: number,
): NpyByteSource {
  return {
    byteLength,
    read: async (start, end, signal) =>
      (await fetchFileRange(fetcher, url, start, end, signal)).bytes,
  }
}

// A fetch that answers HEAD and range requests from a picked file, so the
// zip reader can list and read an `.npz` the user picked as it would one on
// the web.
export function blobFetcher(blob: Blob): typeof fetch {
  return (_input, init) => {
    if (init?.signal?.aborted === true) {
      return Promise.reject(new DOMException('The read was cancelled.', 'AbortError'))
    }

    const headers = new Headers({ 'Content-Length': blob.size.toString() })

    if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return Promise.resolve(new Response(null, { status: 200, headers }))
    }

    const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get('Range') ?? '')

    if (range === null) {
      return Promise.resolve(new Response(blob, { status: 200, headers }))
    }

    const start = Number(range[1])
    const end = Math.min(blob.size, range[2] === '' ? blob.size : Number(range[2]) + 1)
    const part = blob.slice(start, end)

    return Promise.resolve(
      new Response(part, {
        status: 206,
        headers: {
          'Content-Length': part.size.toString(),
          'Content-Range': `bytes ${start.toString()}-${(end - 1).toString()}/${blob.size.toString()}`,
        },
      }),
    )
  }
}
