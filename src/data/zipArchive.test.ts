import { describe, expect, it } from 'vitest'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import {
  readZipDirectory,
  readZipEntry,
  readZipEntryDataStart,
  ZIP_MAX_DIRECTORY_BYTES,
  ZipArchiveError,
} from './zipArchive'

const URL = 'https://example.test/region_0.vzg'
const pyramid = Uint8Array.from({ length: 200_000 }, (_, index) => (index * 7919) % 251)
const manifest = new TextEncoder().encode('{"microns_per_pixel": 0.108}')

function archive(zip64: boolean): Uint8Array {
  return zipArchive(
    [
      { name: 'pictures/', data: new Uint8Array(0) },
      { name: 'pictures/manifest.json', data: manifest, deflate: true },
      { name: 'pictures/pyrmosaic_DAPI_z3.tif', data: pyramid, deflate: true },
      { name: 'stored.bin', data: pyramid.subarray(0, 1000) },
    ],
    { zip64 },
  )
}

describe('zip archives', () => {
  it.each([false, true])(
    'lists entries and inflates one in one request (ZIP64 %s)',
    async (zip64) => {
      const requests: ByteRangeRequest[] = []
      const fetcher = byteRangeFetcher(new Map([[URL, archive(zip64)]]), requests)
      const directory = await readZipDirectory(URL, { fetcher })

      expect(Array.from(directory.entries.keys())).toEqual([
        'pictures/manifest.json',
        'pictures/pyrmosaic_DAPI_z3.tif',
        'stored.bin',
      ])
      expect(directory.entries.get('pictures/pyrmosaic_DAPI_z3.tif')).toMatchObject({
        method: 8,
        size: pyramid.length,
      })

      requests.length = 0
      const progress: number[] = []
      const entry = directory.entries.get('pictures/pyrmosaic_DAPI_z3.tif')!
      const bytes = await readZipEntry(URL, entry, {
        fetcher,
        onProgress: (received) => progress.push(received),
      })

      expect(bytes).toEqual(pyramid)
      expect(requests).toHaveLength(1)
      expect(progress.at(-1)).toBe(entry.compressedSize)
      expect(
        await readZipEntry(URL, directory.entries.get('stored.bin')!, { fetcher }),
      ).toEqual(pyramid.subarray(0, 1000))
      expect(
        new TextDecoder().decode(
          await readZipEntry(URL, directory.entries.get('pictures/manifest.json')!, {
            fetcher,
          }),
        ),
      ).toBe('{"microns_per_pixel": 0.108}')
    },
  )

  it.each([false, true])(
    'reads an entry whose local extra field is longer than 1 KiB (deflated %s)',
    async (deflate) => {
      const requests: ByteRangeRequest[] = []
      const fetcher = byteRangeFetcher(
        new Map([
          [
            URL,
            zipArchive([
              {
                name: 'padded.bin',
                data: pyramid,
                deflate,
                localExtra: new Uint8Array(3000),
              },
            ]),
          ],
        ]),
        requests,
      )
      const directory = await readZipDirectory(URL, { fetcher })
      requests.length = 0

      await expect(
        readZipEntry(URL, directory.entries.get('padded.bin')!, { fetcher }),
      ).resolves.toEqual(pyramid)
      // The first range, then the rest of the data.
      expect(requests).toHaveLength(2)
    },
  )

  // The directory's name and extra field lengths are not the local header's,
  // so an entry's bytes are found from the header, in one 30-byte read.
  it.each([false, true])(
    'finds where a stored entry starts from its local header (ZIP64 %s)',
    async (zip64) => {
      const requests: ByteRangeRequest[] = []
      const bytes = zipArchive(
        [
          { name: 'before.bin', data: manifest },
          { name: 'outs/data.h5', data: pyramid, localExtra: new Uint8Array(3000) },
        ],
        { zip64 },
      )
      const fetcher = byteRangeFetcher(new Map([[URL, bytes]]), requests)
      const directory = await readZipDirectory(URL, { fetcher })
      const entry = directory.entries.get('outs/data.h5')!
      requests.length = 0

      const start = await readZipEntryDataStart(URL, entry, { fetcher })

      expect(bytes.subarray(start, start + entry.size)).toEqual(pyramid)
      expect(requests.map(({ range }) => range)).toEqual([
        `bytes=${entry.localHeaderOffset}-${entry.localHeaderOffset + 29}`,
      ])
    },
  )

  it('refuses an entry whose local header is missing', async () => {
    const bytes = zipArchive([{ name: 'a.bin', data: manifest }])
    const fetcher = byteRangeFetcher(new Map([[URL, bytes]]))
    const directory = await readZipDirectory(URL, { fetcher })
    const entry = directory.entries.get('a.bin')!

    await expect(
      readZipEntryDataStart(
        URL,
        // Pointing into the entry's data, which holds no header signature.
        { ...entry, localHeaderOffset: entry.localHeaderOffset + 40 },
        { fetcher },
      ),
    ).rejects.toThrow('region_0.vzg: a.bin has no local header.')
  })

  it('finds the end record when the archive comment holds its signature', async () => {
    const comment = new Uint8Array(40)
    comment.set([0x50, 0x4b, 0x05, 0x06], 10)
    const fetcher = byteRangeFetcher(
      new Map([[URL, zipArchive([{ name: 'a.bin', data: manifest }], { comment })]]),
    )

    const directory = await readZipDirectory(URL, { fetcher })

    expect(Array.from(directory.entries.keys())).toEqual(['a.bin'])
  })

  it('reads backslashes in entry names as folder separators', async () => {
    const fetcher = byteRangeFetcher(
      new Map([
        [URL, zipArchive([{ name: 'outs\\analysis\\clusters.csv', data: manifest }])],
      ]),
    )

    const directory = await readZipDirectory(URL, { fetcher })

    expect(Array.from(directory.entries.keys())).toEqual(['outs/analysis/clusters.csv'])
    const bytes = await readZipEntry(
      URL,
      directory.entries.get('outs/analysis/clusters.csv')!,
      { fetcher },
    )
    expect(new TextDecoder().decode(bytes)).toBe('{"microns_per_pixel": 0.108}')
  })

  it('reports files that are not zips, and hosts without ranges', async () => {
    const notZip = byteRangeFetcher(new Map([[URL, new Uint8Array(100)]]))
    await expect(readZipDirectory(URL, { fetcher: notZip })).rejects.toThrow(
      'region_0.vzg: is not a zip (no end of central directory).',
    )

    const bytes = archive(false)
    const noRanges = (async (...[, init]: Parameters<typeof fetch>) =>
      init?.method === 'HEAD'
        ? new Response(null, { headers: { 'Content-Length': String(bytes.length) } })
        : new Response(bytes.slice())) as typeof fetch
    await expect(readZipDirectory(URL, { fetcher: noRanges })).rejects.toThrow(
      ZipArchiveError,
    )
  })

  it('refuses an entry whose data does not match its size', async () => {
    const fetcher = byteRangeFetcher(new Map([[URL, archive(true)]]))
    const directory = await readZipDirectory(URL, { fetcher })
    const entry = directory.entries.get('pictures/pyrmosaic_DAPI_z3.tif')!

    await expect(
      readZipEntry(URL, { ...entry, size: entry.size - 1 }, { fetcher }),
    ).rejects.toThrow('is longer than its directory entry')
  })

  describe('what the directory says is checked against the archive', () => {
    const small = () => zipArchive([{ name: 'a.bin', data: new Uint8Array(10) }])

    // The first central directory header's fields, patched in a copy.
    function patchedEntry(
      bytes: Uint8Array,
      patch: (view: DataView, header: number) => void,
    ): Uint8Array {
      const copy = Uint8Array.from(bytes)
      const view = new DataView(copy.buffer)

      for (let at = 0; at + 4 < copy.length; at += 1) {
        if (view.getUint32(at, true) === 0x02014b50) {
          patch(view, at)
          return copy
        }
      }

      throw new Error('no central directory header')
    }

    function patchedEnd(
      bytes: Uint8Array,
      patch: (view: DataView, end: number) => void,
    ): Uint8Array {
      const copy = Uint8Array.from(bytes)
      const view = new DataView(copy.buffer)
      patch(view, copy.length - 22)
      return copy
    }

    const listing = (bytes: Uint8Array, requests: ByteRangeRequest[] = []) =>
      readZipDirectory(URL, {
        fetcher: byteRangeFetcher(new Map([[URL, bytes]]), requests),
      })

    it('refuses an entry that ends past the end of the file', async () => {
      const bytes = patchedEntry(small(), (view, at) => {
        view.setUint32(at + 20, 0x7ffffff0, true)
        view.setUint32(at + 24, 0x7ffffff0, true)
      })

      await expect(listing(bytes)).rejects.toThrow(/a\.bin ends past the end of the file/)
    })

    it('refuses an entry whose local header starts past the end of the file', async () => {
      const bytes = patchedEntry(small(), (view, at) => {
        view.setUint32(at + 42, 0x7ffffff0, true)
      })

      await expect(listing(bytes)).rejects.toThrow(ZipArchiveError)
    })

    it('refuses a stored entry whose size differs from its compressed size', async () => {
      const bytes = patchedEntry(small(), (view, at) => {
        view.setUint32(at + 24, 0x7ffffff0, true)
      })

      await expect(listing(bytes)).rejects.toThrow(
        /a\.bin is stored but its size \(2,147,483,632\) differs/,
      )
    })

    it('lists an encrypted stored entry, whose compressed size counts its header', async () => {
      const bytes = patchedEntry(small(), (view, at) => {
        // 10 bytes of data and the 12-byte encryption header.
        view.setUint16(at + 8, 1, true)
        view.setUint32(at + 20, 22, true)
      })

      expect((await listing(bytes)).entries.has('a.bin')).toBe(true)
    })

    it('refuses a deflated entry that claims more than deflate can produce', async () => {
      const bytes = patchedEntry(
        zipArchive([{ name: 'z.bin', data: new Uint8Array(100_000), deflate: true }]),
        (view, at) => {
          view.setUint32(at + 24, 0x7ffffff0, true)
        },
      )

      await expect(listing(bytes)).rejects.toThrow(/more than deflate can produce/)
    })

    it('lists a deflated entry at the highest ratio deflate reaches', async () => {
      // 64 KiB of zeros deflates to about 100 bytes: under 1032:1.
      const directory = await listing(
        zipArchive([{ name: 'z.bin', data: new Uint8Array(1 << 20), deflate: true }]),
      )
      const entry = directory.entries.get('z.bin')!

      expect(entry.size / entry.compressedSize).toBeGreaterThan(500)
      expect(entry.size / entry.compressedSize).toBeLessThanOrEqual(1032)
    })

    it('refuses a central directory over the size limit without requesting it', async () => {
      const requests: ByteRangeRequest[] = []
      const bytes = patchedEnd(small(), (view, end) => {
        view.setUint32(end + 12, ZIP_MAX_DIRECTORY_BYTES + 1, true)
      })

      await expect(listing(bytes, requests)).rejects.toThrow(
        `central directory of ${(ZIP_MAX_DIRECTORY_BYTES + 1).toLocaleString()} bytes`,
      )
      // Only the tail was read.
      expect(requests.filter((request) => request.range !== null)).toHaveLength(1)
    })

    it('refuses a central directory that runs past the end of the file', async () => {
      const bytes = patchedEnd(small(), (view, end) => {
        view.setUint32(end + 16, view.getUint32(end + 16, true) + 1_000_000, true)
      })

      await expect(listing(bytes)).rejects.toThrow(/runs past the end of the file/)
    })

    it('refuses an end record that lists more entries than its directory can hold', async () => {
      const bytes = patchedEnd(small(), (view, end) => {
        view.setUint16(end + 10, 5_000, true)
      })

      await expect(listing(bytes)).rejects.toThrow(/lists 5,000 entries/)
    })

    it('does not refuse a directory for its size below what the largest known zipped stores need', async () => {
      // The S-BIAD3559 100 GB OME-Zarr zip: 338,926 entries in 37 MiB, which
      // doubles with each doubling of the image.
      expect(ZIP_MAX_DIRECTORY_BYTES).toBeGreaterThan(2 * 38_857_184)

      const bytes = patchedEnd(small(), (view, end) => {
        // 100 MiB, over the 64 MiB the limit was: refused for running past
        // the end of this small file, not for its size.
        view.setUint32(end + 12, 100 * 1024 * 1024, true)
      })

      await expect(listing(bytes)).rejects.toThrow(/runs past the end of the file/)
    })

    it('names the kind of fault in its errors, for the load error classifier', async () => {
      const tooLarge = patchedEnd(small(), (view, end) => {
        view.setUint32(end + 12, ZIP_MAX_DIRECTORY_BYTES + 1, true)
      })
      const pastEnd = patchedEnd(small(), (view, end) => {
        view.setUint32(end + 16, view.getUint32(end + 16, true) + 1_000_000, true)
      })
      const tooManyEntries = patchedEnd(small(), (view, end) => {
        view.setUint16(end + 10, 5_000, true)
      })
      const entryPastEnd = patchedEntry(small(), (view, at) => {
        view.setUint32(at + 20, 0x7ffffff0, true)
        view.setUint32(at + 24, 0x7ffffff0, true)
      })
      const storedMismatch = patchedEntry(small(), (view, at) => {
        view.setUint32(at + 24, 11, true)
      })
      const deflateRatio = patchedEntry(small(), (view, at) => {
        view.setUint16(at + 10, 8, true)
        view.setUint32(at + 20, 1, true)
        view.setUint32(at + 24, 10_000, true)
      })

      await expect(listing(tooLarge)).rejects.toMatchObject({ kind: 'too-large' })
      for (const damaged of [
        pastEnd,
        tooManyEntries,
        entryPastEnd,
        storedMismatch,
        deflateRatio,
      ]) {
        await expect(listing(damaged)).rejects.toMatchObject({
          name: 'ZipArchiveError',
          kind: 'damaged',
        })
      }
    })
  })

  describe('the size of an entry is checked before its output is allocated', () => {
    it('refuses an entry over the limit without any request', async () => {
      const requests: ByteRangeRequest[] = []
      const fetcher = byteRangeFetcher(new Map([[URL, archive(false)]]), requests)
      const directory = await readZipDirectory(URL, { fetcher })
      const entry = directory.entries.get('pictures/pyrmosaic_DAPI_z3.tif')!
      requests.length = 0

      await expect(
        readZipEntry(URL, { ...entry, size: 2 * 1024 ** 3 }, { fetcher }),
      ).rejects.toThrow(/2,147,483,648 bytes, over the 1,073,741,824 this read allows/)
      await expect(
        readZipEntry(URL, { ...entry, size: 2 * 1024 ** 3 }, { fetcher }),
      ).rejects.toMatchObject({ kind: 'too-large' })
      await expect(
        readZipEntry(URL, entry, { fetcher, maxBytes: entry.size - 1 }),
      ).rejects.toThrow(ZipArchiveError)
      expect(requests).toHaveLength(0)
    })

    it('reads an entry at the limit', async () => {
      const fetcher = byteRangeFetcher(new Map([[URL, archive(false)]]))
      const directory = await readZipDirectory(URL, { fetcher })
      const entry = directory.entries.get('pictures/pyrmosaic_DAPI_z3.tif')!

      await expect(
        readZipEntry(URL, entry, { fetcher, maxBytes: entry.size }),
      ).resolves.toEqual(pyramid)
    })
  })

  describe('replies to its range requests', () => {
    // The fixture's fetcher with `change` applied to each 206 reply.
    function changed(
      change: (response: Response, range: string) => Response | Promise<Response>,
      requests: ByteRangeRequest[] = [],
    ): typeof fetch {
      const base = byteRangeFetcher(new Map([[URL, archive(false)]]), requests)

      return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await base(input, init)
        const range = new Headers(init?.headers).get('Range')

        return response.status === 206 && range !== null
          ? change(response, range)
          : response
      }) as typeof fetch
    }

    it('refuses a directory read that is cut short', async () => {
      const fetcher = changed(async (response) => {
        const bytes = new Uint8Array(await response.arrayBuffer())
        return new Response(bytes.slice(0, bytes.length - 1), { status: 206 })
      })

      await expect(readZipDirectory(URL, { fetcher })).rejects.toThrow(ZipArchiveError)
      await expect(readZipDirectory(URL, { fetcher })).rejects.toThrow(
        /bytes returned for bytes \d+-\d+/,
      )
    })

    it('refuses a Content-Range that names other bytes, for the directory and an entry', async () => {
      const fetcher = changed(
        async (response) =>
          new Response(await response.arrayBuffer(), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-9/100000' },
          }),
      )

      await expect(readZipDirectory(URL, { fetcher })).rejects.toThrow('does not match')

      const listed = await readZipDirectory(URL, {
        fetcher: byteRangeFetcher(new Map([[URL, archive(false)]])),
      })

      await expect(
        readZipEntry(URL, listed.entries.get('stored.bin')!, { fetcher }),
      ).rejects.toThrow('does not match')
    })

    it('keeps the reply error behind the archive error, whose kind is not set', async () => {
      const fetcher = changed(
        async (response) =>
          new Response(await response.arrayBuffer(), {
            status: 206,
            headers: { 'Content-Range': 'bytes 0-9/100000' },
          }),
      )
      const error = await readZipDirectory(URL, { fetcher }).catch(
        (cause: unknown) => cause,
      )

      expect(error).toBeInstanceOf(ZipArchiveError)
      expect((error as ZipArchiveError).kind).toBeUndefined()
      expect((error as ZipArchiveError).cause).toMatchObject({ name: 'RangeReplyError' })
    })

    it('reads a small archive a host sends whole for a range covering all of it', async () => {
      const small = zipArchive([{ name: 'a.bin', data: new Uint8Array(10).fill(4) }])
      const whole = (async () =>
        new Response(small.slice(), {
          status: 200,
          headers: { 'Content-Length': String(small.length) },
        })) as unknown as typeof fetch
      const headed = (async (input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'HEAD'
          ? new Response(null, {
              status: 200,
              headers: { 'Content-Length': String(small.length) },
            })
          : whole(input, init)) as typeof fetch
      const listed = await readZipDirectory(URL, { fetcher: headed })

      await expect(
        readZipEntry(URL, listed.entries.get('a.bin')!, { fetcher: headed }),
      ).resolves.toEqual(new Uint8Array(10).fill(4))
    })

    it('cancels the whole archive a host that ignores Range sends', async () => {
      let cancelled = false
      let pulled = 0
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled += 1_000_000
            controller.enqueue(new Uint8Array(1_000_000))
          },
          cancel() {
            cancelled = true
          },
        },
        { highWaterMark: 0 },
      )
      const bytes = archive(false)
      const listed = await readZipDirectory(URL, {
        fetcher: byteRangeFetcher(new Map([[URL, bytes]])),
      })
      const fetcher = (async () => new Response(stream, { status: 200 })) as typeof fetch

      await expect(
        readZipEntry(URL, listed.entries.get('stored.bin')!, { fetcher }),
      ).rejects.toThrow('the host ignored the range request')
      expect(cancelled).toBe(true)
      expect(pulled).toBe(0)
    })

    it('reads an entry near the end of a small archive, whose range reaches past it', async () => {
      const small = zipArchive([{ name: 'a.bin', data: new Uint8Array(10).fill(4) }])
      const clamped = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await byteRangeFetcher(new Map([[URL, small]]))(input, init)
        const range = /^bytes=(\d+)-/.exec(new Headers(init?.headers).get('Range') ?? '')

        // As a host that exposes Content-Range answers: up to the last byte.
        return response.status === 206 && range !== null
          ? new Response(await response.arrayBuffer(), {
              status: 206,
              headers: {
                'Content-Range': `bytes ${range[1]}-${small.length - 1}/${small.length}`,
              },
            })
          : response
      }) as typeof fetch
      const listed = await readZipDirectory(URL, { fetcher: clamped })

      await expect(
        readZipEntry(URL, listed.entries.get('a.bin')!, { fetcher: clamped }),
      ).resolves.toEqual(new Uint8Array(10).fill(4))
    })
  })
})
