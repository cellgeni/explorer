// Decoded column chunks kept for later pages of Rows.
//
// A writer that stores each column chunk as one page (fastparquet) leaves no
// way to read part of a chunk: the page is compressed whole, so a page of 20
// rows costs the chunk's bytes and decodes all its values. hyparquet does not
// avoid that: without an offset index `parquetRead` fetches the whole chunk
// of every column it reads, whatever `rowStart` and `rowEnd` say (they only
// trim the rows it returns), and `onChunk` and `onPage` are called with pages
// already fetched and decoded. It keeps nothing between calls either, so the
// next page of the same row group would fetch and decode every chunk again.
// The values of a chunk that was decoded in full are therefore kept here, and
// the next page of the same row group reads nothing and decodes nothing.
//
// Only chunks decoded in full are kept: every chunk of one page, and none of
// a chunk of many pages whose first rows were all that was asked for, which
// read a few small pages each time.

// What the cache holds, for the tab: the decoded first 40 columns of a row
// group of 200,000 rows of 8-byte values come to 61 MiB (40 × 200,000 × 8),
// and a million-row group keeps eight columns of that size. A chunk or a page
// that does not fit is read as before, so the budget bounds the memory held
// and does not change what Rows can read; it is a quarter of the 256 MiB the
// SpatialData chunk cache holds (`CHUNK_CACHE_MAX_BYTES`), which is not
// raised.
export const PARQUET_CHUNK_CACHE_BYTES = 64 * 1024 * 1024

// The cache as one read of Rows uses it: what it takes and what it gives
// back are kept in preference to what an earlier read left. A page of more
// columns than the cache holds then keeps the columns that fit, and the next
// page finds them, where taking the least recently used out for each would
// take each column out before the next page came back to it.
export interface ParquetChunkRead {
  get(key: string): ArrayLike<unknown> | undefined
  // Keeps `values` if they fit, taking out what earlier reads left, least
  // recently used first, but nothing this read used.
  set(key: string, values: ArrayLike<unknown>): void
}

export interface ParquetChunkCache {
  // Starts a read of Rows.
  read(): ParquetChunkRead
  // Bytes held, as `estimateValueBytes` counts them.
  readonly bytes: number
  clear(): void
}

interface Entry {
  readonly values: ArrayLike<unknown>
  readonly bytes: number
  // The read that last used it.
  read: number
}

export function createParquetChunkCache(maxBytes: number): ParquetChunkCache {
  // Oldest use first: a use moves an entry to the end.
  const entries = new Map<string, Entry>()
  let bytes = 0
  let reads = 0

  return {
    read() {
      reads += 1
      const id = reads

      return {
        get(key) {
          const entry = entries.get(key)

          if (entry === undefined) return undefined

          entries.delete(key)
          entry.read = id
          entries.set(key, entry)
          return entry.values
        },
        set(key, values) {
          const size = estimateValueBytes(values, maxBytes)

          if (size > maxBytes) return

          const held = entries.get(key)

          if (held !== undefined) {
            bytes -= held.bytes
            entries.delete(key)
          }

          for (const [oldKey, entry] of entries) {
            if (bytes + size <= maxBytes) break
            // Entries after this one were used by this read too.
            if (entry.read === id) return
            bytes -= entry.bytes
            entries.delete(oldKey)
          }

          if (bytes + size > maxBytes) return

          entries.set(key, { values, bytes: size, read: id })
          bytes += size
        },
      }
    },
    get bytes() {
      return bytes
    },
    clear() {
      entries.clear()
      bytes = 0
    },
  }
}

// Memory used by a slot of an array, and by an object each value holds.
const SLOT_BYTES = 8
const STRING_BYTES = 16
const BIGINT_BYTES = 16
const DATE_BYTES = 32
const BINARY_BYTES = 48

// About the memory a column's values hold: a typed array's bytes, or a slot
// for each value with what it points at. A string that repeats, as one of a
// dictionary does, is counted once, as the decoder shares it. Stops counting
// past `limit`, which the result then exceeds.
export function estimateValueBytes(values: ArrayLike<unknown>, limit = Infinity): number {
  if (ArrayBuffer.isView(values)) return values.byteLength

  let bytes = values.length * SLOT_BYTES
  const strings = new Set<string>()

  for (let index = 0; index < values.length && bytes <= limit; index += 1) {
    const value = values[index]

    if (typeof value === 'string') {
      if (!strings.has(value)) {
        strings.add(value)
        bytes += STRING_BYTES + 2 * value.length
      }
    } else if (typeof value === 'bigint') {
      bytes += BIGINT_BYTES
    } else if (value instanceof Date) {
      bytes += DATE_BYTES
    } else if (value instanceof Uint8Array) {
      bytes += BINARY_BYTES + value.byteLength
    } else if (typeof value === 'object' && value !== null) {
      bytes += DATE_BYTES
    }
  }

  return bytes
}

// The cache of this tab. Every Rows read of any file shares it, so the memory
// it holds is the budget above, and no more, however many files are browsed.
export const parquetChunkCache = createParquetChunkCache(PARQUET_CHUNK_CACHE_BYTES)
