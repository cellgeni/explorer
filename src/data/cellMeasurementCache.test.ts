import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import {
  cellMeasurementKey,
  clearCellMeasurementCache,
  createCellMeasurementCache,
  fileVersion,
  pickedFileVersion,
} from './cellMeasurementCache'

const key = (channelId: string) =>
  cellMeasurementKey({
    imageUrl: 'https://example.test/tonsil.qptiff',
    imageVersion: '13000 "abc"',
    segmentationUrl: 'https://example.test/cells.geoparquet',
    segmentationVersion: '42 "def"',
    cellCount: 3,
    level: 1,
    channelId,
  })

describe('cell measurement cache', () => {
  it('keeps a channel’s means by its key', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = createCellMeasurementCache({ indexedDB })

    expect(await cache.read(key('Channel:0'))).toBeNull()
    await cache.write(key('Channel:0'), Float32Array.from([1, 2.5, Number.NaN]))
    const again = createCellMeasurementCache({ indexedDB })
    const read = await again.read(key('Channel:0'))

    expect(Array.from(read ?? [])).toEqual([1, 2.5, Number.NaN])
    expect(await again.read(key('Channel:1'))).toBeNull()
  })

  it('drops the least recently used once over its budget', async () => {
    let time = 0
    const cache = createCellMeasurementCache({
      indexedDB: new FakeIDBFactory(),
      maxBytes: 24,
      now: () => (time += 1),
    })

    await cache.write(key('a'), new Float32Array(3))
    await cache.write(key('b'), new Float32Array(3))
    // Reading a makes b the least recently used.
    await cache.read(key('a'))
    await cache.write(key('c'), new Float32Array(3))

    expect(await cache.read(key('a'))).not.toBeNull()
    expect(await cache.read(key('b'))).toBeNull()
    expect(await cache.read(key('c'))).not.toBeNull()
  })

  it('keeps nothing larger than its budget', async () => {
    const cache = createCellMeasurementCache({
      indexedDB: new FakeIDBFactory(),
      maxBytes: 8,
    })

    await cache.write(key('a'), new Float32Array(3))
    expect(await cache.read(key('a'))).toBeNull()
  })

  it('deletes everything for Clear Saved Data', async () => {
    const indexedDB = new FakeIDBFactory()
    const cache = createCellMeasurementCache({ indexedDB })
    await cache.write(key('a'), new Float32Array(3))

    await clearCellMeasurementCache(indexedDB)

    expect(await createCellMeasurementCache({ indexedDB }).read(key('a'))).toBeNull()
  })

  it('names a file’s version by its size and validator, or none', async () => {
    const head = (headers: Record<string, string>, status = 200) =>
      vi.fn(
        async () => new Response(null, { status, headers }),
      ) as unknown as typeof fetch

    expect(
      await fileVersion('https://example.test/a.tif', {
        fetcher: head({ 'content-length': '12', etag: '"v1"' }),
      }),
    ).toBe('12 "v1"')
    expect(
      await fileVersion('https://example.test/a.tif', {
        fetcher: head({ 'last-modified': 'Tue, 01 Dec 2026 10:00:00 GMT' }),
      }),
    ).toBe(' Tue, 01 Dec 2026 10:00:00 GMT')
    expect(
      await fileVersion('https://example.test/a.tif', { fetcher: head({}, 403) }),
    ).toBeNull()
    // A signed address's measurements are not kept.
    const fetcher = head({ 'content-length': '12' })
    expect(
      await fileVersion('https://example.test/a.tif?X-Amz-Signature=abc', { fetcher }),
    ).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
    expect(pickedFileVersion(new File(['abc'], 'a.geojson', { lastModified: 5 }))).toBe(
      '3 5',
    )
  })
})
