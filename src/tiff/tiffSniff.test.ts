import { describe, expect, it, vi } from 'vitest'
import { readTiffHeader, scanFirstIfd, sniffTiffKind } from './tiffSniff'
import type { ReadSniffRange } from './tiffSniff'
import { ndpiFixtureFile } from '../test/ndpiFixtures'
import { buildTiffFile, u16, u32 } from '../test/tiffFixtures'

describe('readTiffHeader', () => {
  it('reads the byte order and first IFD offset of a classic TIFF', () => {
    expect(
      readTiffHeader(Uint8Array.from([0x49, 0x49, 42, 0, 0x10, 0, 0, 0, 0, 0, 0, 0])),
    ).toEqual({ littleEndian: true, bigTiff: false, ifdOffsets: [16] })
    expect(
      readTiffHeader(Uint8Array.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 0x10, 0, 0, 0, 0])),
    ).toEqual({ littleEndian: false, bigTiff: false, ifdOffsets: [16] })
  })

  it('offers the 8-byte offset of an NDPI over 4 GB after the 4-byte one', () => {
    expect(
      readTiffHeader(
        Uint8Array.from([0x49, 0x49, 42, 0, 0x2c, 0x9b, 0x9c, 0x1a, 1, 0, 0, 0]),
      ),
    ).toMatchObject({ ifdOffsets: [0x1a9c9b2c, 0x1_1a9c_9b2c] })
  })

  it('leaves out an 8-byte offset that is not a safe integer', () => {
    // Image data in the four bytes an ordinary TIFF leaves to its first data.
    expect(
      readTiffHeader(
        Uint8Array.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0xff, 0xd8, 0xff, 0xe0]),
      )?.ifdOffsets,
    ).toEqual([8])
  })

  it('knows a BigTIFF without reading further', () => {
    expect(
      readTiffHeader(Uint8Array.from([0x49, 0x49, 43, 0, 8, 0, 0, 0, 16, 0, 0, 0])),
    ).toEqual({ littleEndian: true, bigTiff: true, ifdOffsets: [] })
  })

  it.each([
    ['too short', Uint8Array.from([0x49, 0x49, 42])],
    ['a JPEG', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])],
    ['HTML', new TextEncoder().encode('<!doctype html><title>x</title>')],
    [
      'a TIFF byte order with another version',
      Uint8Array.from([0x49, 0x49, 99, 0, 8, 0, 0, 0]),
    ],
  ])('does not take %s for a TIFF', (_name, bytes) => {
    expect(readTiffHeader(bytes)).toBeNull()
  })
})

describe('scanFirstIfd', () => {
  const ifd = (tags: readonly (readonly [tag: number, type: number])[]) =>
    Uint8Array.from([
      ...u16(tags.length),
      ...tags.flatMap(([tag, type]) => [
        ...u16(tag),
        ...u16(type),
        ...u32(1),
        0,
        0,
        0,
        0,
      ]),
    ])

  it('finds the NDPI format tag among the entries', () => {
    expect(
      scanFirstIfd(
        ifd([
          [256, 4],
          [257, 4],
          [65420, 3],
        ]),
        true,
      ),
    ).toBe('ndpi')
  })

  it('calls an IFD without it a TIFF', () => {
    expect(
      scanFirstIfd(
        ifd([
          [256, 4],
          [257, 4],
        ]),
        true,
      ),
    ).toBe('tiff')
  })

  it('refuses bytes whose entries are not typed like a TIFF', () => {
    expect(
      scanFirstIfd(
        ifd([
          [256, 4],
          [65420, 0x7777],
        ]),
        true,
      ),
    ).toBe('invalid')
    expect(scanFirstIfd(Uint8Array.from([0, 0]), true)).toBe('invalid')
    expect(scanFirstIfd(Uint8Array.from([1]), true)).toBe('invalid')
  })

  it('reads the entries inside the bytes it has', () => {
    const bytes = ifd([
      [256, 4],
      [65420, 3],
    ])

    // The count says more entries than fit in the window.
    bytes.set(u16(500), 0)
    expect(scanFirstIfd(bytes, true)).toBe('ndpi')
  })
})

describe('sniffTiffKind', () => {
  const reading = (file: Uint8Array) => {
    const read: ReadSniffRange = vi.fn(async (start: number, length: number) =>
      start >= file.byteLength ? null : file.slice(start, start + length),
    )
    return read
  }

  it('reads an NDPI from its header and first IFD: two reads', async () => {
    const read = reading(ndpiFixtureFile())

    await expect(sniffTiffKind(read)).resolves.toBe('ndpi')
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenNthCalledWith(1, 0, 12)
  })

  it('calls another classic TIFF a TIFF after its first IFD', async () => {
    const { bytes } = buildTiffFile([
      {
        width: 4,
        height: 4,
        subfileType: 0,
        description: '',
        value: () => 0,
      },
    ])
    const read = reading(bytes)

    await expect(sniffTiffKind(read)).resolves.toBe('tiff')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('calls a BigTIFF a TIFF from its header alone', async () => {
    const read = reading(
      Uint8Array.from([0x49, 0x49, 43, 0, 8, 0, 0, 0, 16, 0, 0, 0, 0, 0, 0, 0]),
    )

    await expect(sniffTiffKind(read)).resolves.toBe('tiff')
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads one request for a file that is not a TIFF', async () => {
    const read = reading(new TextEncoder().encode('<!doctype html><p>not found</p>'))

    await expect(sniffTiffKind(read)).resolves.toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    await expect(sniffTiffKind(vi.fn(async () => null))).resolves.toBeNull()
  })

  it('finds the first IFD of an NDPI over 4 GB at its 8-byte offset', async () => {
    const file = ndpiFixtureFile()
    const ifdOffset = 0x1_0000_0100
    const ifd = file.slice(readTiffHeader(file.slice(0, 12))?.ifdOffsets[0])
    // The 4-byte offset points into JPEG data; the upper half is 1.
    const header = Uint8Array.from([
      0x49,
      0x49,
      42,
      0,
      ...u32(0x100),
      ...u32(1),
      0,
      0,
      0,
      0,
    ])
    const read: ReadSniffRange = vi.fn(async (start, length) =>
      start === 0
        ? header
        : start === ifdOffset
          ? ifd.slice(0, length)
          : start === 0x100
            ? new Uint8Array(length).fill(0xab)
            : null,
    )

    await expect(sniffTiffKind(read)).resolves.toBe('ndpi')
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('still calls a header whose IFD cannot be read a TIFF', async () => {
    const read: ReadSniffRange = vi.fn(async (start, length) =>
      start === 0
        ? Uint8Array.from([0x49, 0x49, 42, 0, 0x40, 0, 0, 0, 0, 0, 0, 0]).slice(0, length)
        : null,
    )

    await expect(sniffTiffKind(read)).resolves.toBe('tiff')
  })
})
