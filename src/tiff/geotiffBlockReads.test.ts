import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildTiff, stubRangeFetch } from '../test/tiffFixtures'
import { openRemoteTiff } from './remoteTiff'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('geotiff block reads', () => {
  // patches/geotiff+3.0.5.patch. geotiff's block source waited a timer turn
  // before every read, to gather other reads into one request, even a read
  // its cache answered. Browsers hold a timer set from a timer for at least
  // 4 ms, so walking the tonsil QPTIFF's 117 IFDs, in two cached 1 MiB
  // blocks, took about 0.5 s with no request to wait for.
  it('walks IFDs in a cached block without waiting for timers', async () => {
    const url = 'https://example.test/many-images.qptiff'
    const images = Array.from({ length: 40 }, (_unused, index) => ({
      width: 4,
      height: 4,
      subfileType: index === 0 ? 0 : 1,
      description: `image ${index.toString()}`,
      value: () => index,
    }))
    const fetch = stubRangeFetch(url, buildTiff(images))
    const tiff = await openRemoteTiff(url, {
      allowFullFile: false,
      blockSize: 1024 * 1024,
      cacheSize: 16,
    })
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')

    for (let index = 0; index < images.length; index += 1) {
      const directory = await tiff.requestIFD(index)
      expect(directory.getValue('ImageWidth')).toBe(4)
    }

    // The header's read holds the whole file.
    expect(fetch).toHaveBeenCalledOnce()
    expect(setTimeoutSpy).not.toHaveBeenCalled()
  })
})
