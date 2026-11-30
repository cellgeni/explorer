import { describe, expect, it } from 'vitest'
import {
  createParquetChunkCache,
  estimateValueBytes,
  PARQUET_CHUNK_CACHE_BYTES,
} from './parquetChunkCache'

// 32 bytes each.
const column = () => new Float64Array(4)

describe('the decoded chunk cache', () => {
  it('gives back what it was given, and nothing for what it was not', () => {
    const cache = createParquetChunkCache(100)
    const read = cache.read()
    const values = column()

    expect(read.get('a')).toBeUndefined()
    read.set('a', values)

    expect(read.get('a')).toBe(values)
    // Another read finds it too.
    expect(cache.read().get('a')).toBe(values)
    expect(cache.bytes).toBe(32)
  })

  it('takes out the least recently used of earlier reads to make room', () => {
    const cache = createParquetChunkCache(100)
    const first = cache.read()
    first.set('a', column())
    first.set('b', column())
    first.set('c', column())
    expect(cache.bytes).toBe(96)

    // A later read uses a, then needs room for d: b was used least.
    const second = cache.read()
    expect(second.get('a')).toBeDefined()
    second.set('d', column())

    const third = cache.read()
    expect(third.get('b')).toBeUndefined()
    expect(third.get('a')).toBeDefined()
    expect(third.get('c')).toBeDefined()
    expect(third.get('d')).toBeDefined()
    expect(cache.bytes).toBe(96)
  })

  // Taking the least recently used out for each column of a page that is more
  // than fits would take each out before the next page came back to it.
  it('keeps the columns of a read that is more than fits, for the next read', () => {
    const cache = createParquetChunkCache(100)
    const names = ['a', 'b', 'c', 'd', 'e']
    const page = () => {
      const read = cache.read()
      const hits = names.filter((name) => {
        const kept = read.get(name)
        if (kept === undefined) read.set(name, column())
        return kept !== undefined
      })
      return hits
    }

    // Three of five fit, and the first page keeps those it read first.
    expect(page()).toEqual([])
    expect(page()).toEqual(['a', 'b', 'c'])
    expect(page()).toEqual(['a', 'b', 'c'])
    expect(cache.bytes).toBe(96)
  })

  it('lets a read of other columns take the room of an earlier read’s', () => {
    const cache = createParquetChunkCache(100)
    const first = cache.read()
    first.set('a', column())
    first.set('b', column())
    first.set('c', column())

    const next = cache.read()
    next.set('x', column())
    next.set('y', column())
    next.set('z', column())

    const last = cache.read()
    expect(['a', 'b', 'c'].map((name) => last.get(name))).toEqual([
      undefined,
      undefined,
      undefined,
    ])
    expect(['x', 'y', 'z'].map((name) => last.get(name) !== undefined)).toEqual([
      true,
      true,
      true,
    ])
  })

  it('does not keep a chunk larger than the whole budget', () => {
    const cache = createParquetChunkCache(100)
    const read = cache.read()
    read.set('small', column())
    read.set('big', new Float64Array(20))

    expect(read.get('big')).toBeUndefined()
    expect(read.get('small')).toBeDefined()
    expect(cache.bytes).toBe(32)
  })

  it('counts a replaced chunk once, and forgets what is cleared', () => {
    const cache = createParquetChunkCache(100)
    const read = cache.read()
    read.set('a', column())
    read.set('a', new Float64Array(8))

    expect(cache.bytes).toBe(64)
    cache.clear()
    expect(cache.bytes).toBe(0)
    expect(cache.read().get('a')).toBeUndefined()
  })

  it('has a budget that is a fixed size, not the size of the data', () => {
    expect(PARQUET_CHUNK_CACHE_BYTES).toBe(64 * 1024 * 1024)
  })
})

describe('estimateValueBytes', () => {
  it('counts a typed array by its bytes', () => {
    expect(estimateValueBytes(new Float64Array(10))).toBe(80)
    expect(estimateValueBytes(new BigInt64Array(3))).toBe(24)
    expect(estimateValueBytes(new Uint8Array(0))).toBe(0)
  })

  it('counts a slot for each value, and what some point at', () => {
    expect(estimateValueBytes([1, 2, null, undefined, true])).toBe(40)
    expect(estimateValueBytes([1n, 2n])).toBe(2 * 8 + 2 * 16)
    expect(estimateValueBytes([new Date(0)])).toBe(8 + 32)
    expect(estimateValueBytes([new Uint8Array(100)])).toBe(8 + 48 + 100)
  })

  it('counts a string that repeats once, as a dictionary shares it', () => {
    const labels = Array.from({ length: 1_000 }, (_, index) =>
      index % 2 === 0 ? 'tumour' : 'stroma',
    )

    // Two strings of six characters, and a slot for each of the thousand.
    expect(estimateValueBytes(labels)).toBe(1_000 * 8 + 2 * (16 + 12))
  })

  it('stops counting past the limit, which the result then exceeds', () => {
    const ids = Array.from({ length: 100_000 }, (_, index) => `cell-${index}`)

    expect(estimateValueBytes(ids, 1_000)).toBeGreaterThan(1_000)
    expect(estimateValueBytes(ids, 1_000)).toBeLessThan(estimateValueBytes(ids))
  })
})
