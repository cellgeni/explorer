import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import {
  clearVolumePlaneCache,
  createVolumePlaneCache,
  VOLUME_PLANE_CACHE_NAME,
  type VolumePlaneKey,
} from './volumePlaneCache'

const KEY: VolumePlaneKey = {
  namespace: 'czi-plane',
  url: 'https://example.test/3D/Zeiss/Image%204_Stitch.czi',
  version: '7250265536 "etag"',
  plane: 544,
  factor: 16,
}

describe('volume plane cache', () => {
  it('keeps a plane by file version, position and factor, in its own database', async () => {
    const indexedDb = new FakeIDBFactory()
    const cache = createVolumePlaneCache({ indexedDB: indexedDb })

    await cache?.write(KEY, Uint8Array.from([1, 2, 3, 4]))

    expect(Array.from(new Uint8Array((await cache?.read(KEY)) ?? []))).toEqual([
      1, 2, 3, 4,
    ])
    expect(await cache?.read({ ...KEY, factor: 8 })).toBeNull()
    expect(await cache?.read({ ...KEY, plane: 18_686_304 })).toBeNull()
    expect(await cache?.read({ ...KEY, version: '7250265536 "other"' })).toBeNull()
    expect((await indexedDb.databases()).map((database) => database.name)).toEqual([
      VOLUME_PLANE_CACHE_NAME,
    ])
  })

  it('keeps nothing for an address with credentials', async () => {
    const cache = createVolumePlaneCache({ indexedDB: new FakeIDBFactory() })
    const signed = { ...KEY, url: `${KEY.url}?X-Amz-Signature=fake-signature` }

    await cache?.write(signed, Uint8Array.from([1]))

    expect(await cache?.read(signed)).toBeNull()
  })

  it('is deleted by Clear Saved Data', async () => {
    const indexedDb = new FakeIDBFactory()
    await createVolumePlaneCache({ indexedDB: indexedDb })?.write(
      KEY,
      Uint8Array.from([1]),
    )

    await clearVolumePlaneCache(indexedDb)

    expect(await indexedDb.databases()).toEqual([])
  })
})
