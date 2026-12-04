// An HDF5 file over HTTP Range requests, for Hdf5File. The file's size comes
// from Content-Range where the host lets the page read it, and otherwise from a
// HEAD sent with the first read (the BioImage Archive and Zenodo hide
// Content-Range). Once the size is known, reads go through the persistent
// byte-range cache. Chunk reads close together share a request.
import { retryingFetch } from '../data/fetchRetry'
import { fetchHead, readRangeReply } from '../data/hostResponses'
import {
  byteRangeFileVersion,
  defaultPersistentByteRangeCache,
  fetchByteRangeWithCache,
  persistsRangesOf,
  responseValidator,
  type PersistentByteRangeCache,
} from '../data/persistentByteRangeCache'
import type { Hdf5ByteSource } from './hdf5File'

export const HDF5_RANGE_CACHE_NAMESPACE = 'hdf5-range'
// Chunks this close share a request; the bytes between are read and dropped.
const COALESCE_GAP_BYTES = 64 * 1024
// A shared request stops growing at this size, the byte-range cache's entry
// limit.
const COALESCE_MAX_BYTES = 8 * 1024 * 1024

export interface Hdf5HttpSourceOptions {
  readonly fetcher?: typeof fetch
  readonly byteRangeCache?: PersistentByteRangeCache | null
}

export function createHdf5HttpSource(
  url: string,
  options: Hdf5HttpSourceOptions = {},
): Hdf5ByteSource {
  return new Hdf5HttpSource(url, options)
}

class Hdf5HttpSource implements Hdf5ByteSource {
  readonly url: string
  private readonly fetcher: typeof fetch
  private readonly cache: PersistentByteRangeCache | null
  private byteLength: number | undefined
  private version: string | undefined
  private sizeFromHead: Promise<number | undefined> | undefined

  constructor(url: string, options: Hdf5HttpSourceOptions) {
    this.url = url
    this.fetcher = retryingFetch(
      options.fetcher === undefined ? {} : { fetcher: options.fetcher },
    )
    const cache =
      options.byteRangeCache === undefined
        ? defaultPersistentByteRangeCache()
        : options.byteRangeCache
    this.cache = persistsRangesOf(url) ? cache : null
  }

  async read(start: number, end: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (this.version === undefined) {
      await this.learnFile(signal)

      // The first read was the one that learnt the file.
      if (this.firstRead !== undefined && start === 0) {
        const first = this.firstRead
        this.firstRead = undefined

        if (end <= first.byteLength || first.byteLength === this.byteLength) {
          return first.subarray(0, Math.min(end, first.byteLength))
        }
      }
    }

    const fileEnd = this.byteLength === undefined ? end : Math.min(end, this.byteLength)

    if (start >= fileEnd) {
      return new Uint8Array()
    }

    if (this.byteLength === undefined || this.version === undefined) {
      return (await this.fetchRange(start, fileEnd, signal, true)).bytes
    }

    return fetchByteRangeWithCache({
      cache: this.cache,
      namespace: HDF5_RANGE_CACHE_NAMESPACE,
      url: this.url,
      version: this.version,
      start,
      end: fileEnd,
      fileByteLength: this.byteLength,
      ...(signal === undefined ? {} : { signal }),
      fetchRange: async (rangeSignal) =>
        (await this.fetchRange(start, fileEnd, rangeSignal, false)).bytes,
    })
  }

  async readRanges(
    ranges: readonly { readonly start: number; readonly end: number }[],
    signal?: AbortSignal,
  ): Promise<readonly Uint8Array[]> {
    const order = ranges
      .map((range, index) => ({ ...range, index }))
      .sort((left, right) => left.start - right.start)
    const groups: { start: number; end: number; members: typeof order }[] = []

    for (const range of order) {
      const last = groups.at(-1)

      if (
        last !== undefined &&
        range.start - last.end <= COALESCE_GAP_BYTES &&
        Math.max(last.end, range.end) - last.start <= COALESCE_MAX_BYTES
      ) {
        last.end = Math.max(last.end, range.end)
        last.members.push(range)
      } else {
        groups.push({ start: range.start, end: range.end, members: [range] })
      }
    }

    const results: Uint8Array[] = ranges.map(() => new Uint8Array())

    await Promise.all(
      groups.map(async (group) => {
        const bytes = await this.read(group.start, group.end, signal)

        for (const member of group.members) {
          results[member.index] = bytes.subarray(
            member.start - group.start,
            member.end - group.start,
          )
        }
      }),
    )

    return results
  }

  private firstRead: Uint8Array | undefined
  private learning: Promise<void> | undefined

  // Reads the start of the file, and its size and validator, once.
  private learnFile(signal: AbortSignal | undefined): Promise<void> {
    this.learning ??= (async () => {
      this.sizeFromHead = fetchHead(this.fetcher, this.url).then(
        (response) => {
          const length = Number(response.headers.get('Content-Length'))
          return response.ok && Number.isSafeInteger(length) && length > 0
            ? length
            : undefined
        },
        () => undefined,
      )
      const first = await this.fetchRange(0, 256 * 1024, signal, true)
      this.firstRead = first.bytes
      const byteLength =
        first.total ??
        (first.bytes.byteLength < 256 * 1024
          ? first.bytes.byteLength
          : await this.sizeFromHead)

      this.byteLength = byteLength
      this.version = byteRangeFileVersion(byteLength, first.validator)
    })()
    this.learning.catch(() => {
      this.learning = undefined
    })
    return this.learning
  }

  private async fetchRange(
    start: number,
    end: number,
    signal: AbortSignal | undefined,
    mayEndEarly: boolean,
  ): Promise<{
    readonly bytes: Uint8Array
    readonly total?: number
    readonly validator?: string
  }> {
    // Chromium's HTTP cache lets one Range request to a URL through at a
    // time; ranges are kept in the byte-range cache instead.
    const response = await this.fetcher(this.url, {
      headers: { Range: `bytes=${start.toString()}-${(end - 1).toString()}` },
      cache: 'no-store',
      ...(signal === undefined ? {} : { signal }),
    })
    const total = Number(
      /\/(\d+)\s*$/.exec(response.headers.get('Content-Range') ?? '')?.[1],
    )
    const validator = responseValidator(response.headers)
    const bytes = await readRangeReply(response, {
      url: this.url,
      start,
      end,
      ...(mayEndEarly ? { mayEndEarly } : {}),
      ...(this.byteLength === undefined ? {} : { fileByteLength: this.byteLength }),
    })

    return {
      bytes,
      ...(Number.isSafeInteger(total) && total > 0 ? { total } : {}),
      ...(validator === undefined ? {} : { validator }),
    }
  }
}
