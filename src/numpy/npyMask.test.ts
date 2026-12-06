// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { byteRangeFetcher, zipArchive, type ByteRangeRequest } from '../test/zipFixtures'
import { npyFile, pickledDictNpy, testNpyArray } from '../test/npyFixtures'
import { npyDtype, parseNpyHeader, parsePythonLiteral } from './npyFormat'
import { npyArrayName, openNpyMask, type NpyMaskArray } from './npyMask'

const URL_BASE = 'https://data.example/'

// A 3 x 4 mask of labels 0 to 11 in C order.
const VALUES = Array.from({ length: 12 }, (_value, index) => index)

function served(name: string, bytes: Uint8Array) {
  const requests: ByteRangeRequest[] = []
  const fetcher = byteRangeFetcher(new Map([[`${URL_BASE}${name}`, bytes]]), requests)
  return { fetcher, requests, url: `${URL_BASE}${name}` }
}

// The mask's values in C order, as numbers, read through its source.
async function values(mask: NpyMaskArray): Promise<number[]> {
  const count = mask.depth * mask.height * mask.width
  const bytes = await mask.source.read(
    mask.dataOffset,
    mask.dataOffset + count * mask.dtype.itemSize,
  )
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const read = (index: number) => {
    const offset = index * mask.dtype.itemSize
    const little = mask.dtype.littleEndian
    switch (mask.dtype.itemSize) {
      case 1:
        return view.getUint8(offset)
      case 2:
        return view.getUint16(offset, little)
      case 4:
        return mask.dtype.kind === 'f'
          ? view.getFloat32(offset, little)
          : view.getUint32(offset, little)
      default:
        return Number(view.getBigInt64(offset, little))
    }
  }
  const output: number[] = []

  for (let z = 0; z < mask.depth; z += 1) {
    for (let y = 0; y < mask.height; y += 1) {
      for (let x = 0; x < mask.width; x += 1) {
        output.push(
          read(
            mask.fortranOrder
              ? x * mask.height + y
              : (z * mask.height + y) * mask.width + x,
          ),
        )
      }
    }
  }

  return output
}

describe('the .npy header', () => {
  it('reads the dict NumPy writes, in versions 1 and 2', () => {
    for (const version of [1, 2] as const) {
      const file = npyFile(testNpyArray('<u2', [3, 4], VALUES), { version })
      const header = parseNpyHeader(file)

      expect(header).toEqual({
        version,
        dataOffset: file.byteLength - 24,
        descr: '<u2',
        fortranOrder: false,
        shape: [3, 4],
      })
      // Headers are padded so the data starts on a multiple of 64.
      expect(header.dataOffset % 64).toBe(0)
    }
  })

  it('reads Python literals, Python 2 longs and trailing commas included', () => {
    expect(
      parsePythonLiteral(
        "{'descr': '|u1', \"fortran_order\": True, 'shape': (2L, 3L), }",
      ),
    ).toEqual(
      new Map<string, unknown>([
        ['descr', '|u1'],
        ['fortran_order', true],
        ['shape', [2, 3]],
      ]),
    )
    expect(parsePythonLiteral("[('a', '<i4'), ('b', '<f8')]")).toEqual([
      ['a', '<i4'],
      ['b', '<f8'],
    ])
    expect(() => parsePythonLiteral("{'shape': (2, 3)} x")).toThrow(
      /after the dictionary/,
    )
  })

  it('takes integer, bool and float dtypes, and refuses the rest', () => {
    expect(npyDtype('<u2')).toMatchObject({ kind: 'u', itemSize: 2, littleEndian: true })
    expect(npyDtype('>i4')).toMatchObject({ kind: 'i', itemSize: 4, littleEndian: false })
    expect(npyDtype('|b1')).toMatchObject({ kind: 'b', itemSize: 1 })
    expect(npyDtype('<i8')).toMatchObject({ kind: 'i', itemSize: 8 })
    expect(npyDtype('<f4')).toMatchObject({ kind: 'f', itemSize: 4 })
    expect(npyDtype('<f2')).toBeNull()
    expect(npyDtype('|O')).toBeNull()
    expect(npyDtype('<U8')).toBeNull()
    expect(npyDtype('<c8')).toBeNull()
  })
})

describe('openNpyMask', () => {
  it('reads a .npy array from the web in one range request beside a HEAD', async () => {
    const { fetcher, requests, url } = served(
      'masks.npy',
      npyFile(testNpyArray('<u2', [3, 4], VALUES)),
    )
    const mask = await openNpyMask({ url }, { fetcher })

    expect(mask).toMatchObject({ depth: 1, height: 3, width: 4, fortranOrder: false })
    expect(mask.dtype.descr).toBe('<u2')
    expect(mask.name).toBeUndefined()
    expect(await values(mask)).toEqual(VALUES)
    expect(requests.map((request) => request.method).sort()).toEqual(['GET', 'HEAD'])
  })

  it('reads a picked file without requests', async () => {
    const mask = await openNpyMask({
      url: 'masks.npy',
      file: new Blob([npyFile(testNpyArray('<i8', [3, 4], VALUES))]),
    })

    expect(mask.dtype.descr).toBe('<i8')
    expect(await values(mask)).toEqual(VALUES)
  })

  it('drops axes of length one, and reads a z-stack as z, y, x', async () => {
    const flat = await openNpyMask({
      url: 'masks.npy',
      file: new Blob([npyFile(testNpyArray('|u1', [1, 3, 4, 1], VALUES))]),
    })
    expect(flat).toMatchObject({ depth: 1, height: 3, width: 4 })

    const stack = await openNpyMask({
      url: 'stack.npy',
      file: new Blob([npyFile(testNpyArray('>u4', [2, 3, 2], VALUES))]),
    })
    expect(stack).toMatchObject({ depth: 2, height: 3, width: 2 })
    expect(await values(stack)).toEqual(VALUES)
  })

  it('reads a 2D array saved in Fortran order', async () => {
    const mask = await openNpyMask({
      url: 'masks.npy',
      file: new Blob([npyFile(testNpyArray('<u2', [3, 4], VALUES, true))]),
    })

    expect(mask.fortranOrder).toBe(true)
    expect(await values(mask)).toEqual(VALUES)
  })

  it.each([
    ['a 1D array', testNpyArray('<u2', [12], VALUES), /shape \(12,\)/],
    ['a 4D array', testNpyArray('<u2', [2, 3, 2, 1, 2], [...VALUES, ...VALUES]), /three/],
    ['an empty array', testNpyArray('<u2', [0, 4], []), /empty/],
    ['complex numbers', testNpyArray('<c8', [3, 4], []), /<c8; a mask holds integers/],
    [
      'a Fortran-order z-stack',
      testNpyArray('<u2', [2, 3, 2], VALUES, true),
      /Fortran order/,
    ],
  ])('refuses %s', async (_name, array, message) => {
    await expect(
      openNpyMask({ url: 'masks.npy', file: new Blob([npyFile(array)]) }),
    ).rejects.toThrow(message)
  })

  it('refuses a file cut short of its array', async () => {
    const file = npyFile(testNpyArray('<u2', [3, 4], VALUES))

    await expect(
      openNpyMask({ url: 'masks.npy', file: new Blob([file.slice(0, -2)]) }),
    ).rejects.toThrow(/cut short/)
    await expect(
      openNpyMask({ url: 'masks.npy', file: new Blob([Uint8Array.of(1, 2, 3)]) }),
    ).rejects.toThrow(/not a NumPy .npy file/)
  })
})

describe('Cellpose _seg.npy and other pickled dicts', () => {
  const masks = testNpyArray('<u2', [3, 4], VALUES)
  const outlines = testNpyArray(
    '<u2',
    [3, 4],
    VALUES.map((value) => value % 2),
  )

  it.each([
    [3, 'numpy.core'],
    [4, 'numpy._core'],
    [5, 'numpy._core'],
  ] as const)('reads masks pickled at protocol %d by %s', async (protocol, core) => {
    const mask = await openNpyMask({
      url: 'img_seg.npy',
      file: new Blob([
        pickledDictNpy({
          protocol,
          core,
          entries: [
            ['outlines', outlines],
            ['masks', masks],
            ['filename', 'img.tif'],
            ['diameter', 30],
          ],
        }),
      ]),
    })

    expect(mask).toMatchObject({ name: 'masks', cellpose: true, height: 3, width: 4 })
    expect(await values(mask)).toEqual(VALUES)
  })

  it('reads a Fortran-order array of a dict', async () => {
    const mask = await openNpyMask({
      url: 'img_seg.npy',
      file: new Blob([
        pickledDictNpy({
          entries: [['masks', testNpyArray('>u4', [3, 4], VALUES, true)]],
        }),
      ]),
    })

    expect(mask.fortranOrder).toBe(true)
    expect(mask.dtype.descr).toBe('>u4')
    expect(await values(mask)).toEqual(VALUES)
  })

  it('skips the bytes of the arrays it does not use', async () => {
    // Flows of Cellpose's size beside the masks: 3 x 300 x 300 floats.
    const flows = testNpyArray('<f4', [3, 300, 300], new Float32Array(270_000))
    const file = pickledDictNpy({
      entries: [
        ['outlines', outlines],
        ['masks', masks],
        ['flows', flows],
        ['filename', 'img.tif'],
      ],
    })
    const { fetcher, requests, url } = served('img_seg.npy', file)
    const mask = await openNpyMask({ url }, { fetcher })

    expect(await values(mask)).toEqual(VALUES)
    // The first 64 KiB, then the pickle after the flows' bytes.
    const gets = requests.filter((request) => request.method === 'GET')
    expect(gets).toHaveLength(2)
    expect(file.byteLength).toBeGreaterThan(1_000_000)
  })

  it('reads another array of the dict by #array=', async () => {
    const { fetcher, url } = served(
      'img_seg.npy',
      pickledDictNpy({
        entries: [
          ['outlines', outlines],
          ['masks', masks],
        ],
      }),
    )
    const mask = await openNpyMask({ url: `${url}#array=outlines` }, { fetcher })

    expect(mask.name).toBe('outlines')
    expect(mask.cellpose).toBeUndefined()
    expect(await values(mask)).toEqual(VALUES.map((value) => value % 2))
  })

  it('takes a dict’s only integer array, and refuses a choice it cannot make', async () => {
    const image = testNpyArray('<f4', [3, 4], VALUES)
    const only = await openNpyMask({
      url: 'labels.npy',
      file: new Blob([
        pickledDictNpy({
          entries: [
            ['image', image],
            ['labels', masks],
          ],
        }),
      ]),
    })
    expect(only.name).toBe('labels')

    await expect(
      openNpyMask({
        url: 'labels.npy',
        file: new Blob([
          pickledDictNpy({
            entries: [
              ['nuclei', masks],
              ['cells', outlines],
            ],
          }),
        ]),
      }),
    ).rejects.toThrow(/2 arrays that could be masks \("nuclei", "cells"\)/)
  })
})

describe('.npz archives', () => {
  const masks = npyFile(testNpyArray('<u2', [3, 4], VALUES))
  const image = npyFile(testNpyArray('<f4', [3, 4], VALUES))

  it.each([
    ['stored', false],
    ['deflated', true],
  ])('reads a %s array', async (_name, deflate) => {
    const { fetcher, url } = served(
      'masks.npz',
      zipArchive([{ name: 'arr_0.npy', data: masks, deflate }]),
    )
    const mask = await openNpyMask({ url }, { fetcher })

    expect(mask.name).toBe('arr_0')
    expect(await values(mask)).toEqual(VALUES)
  })

  it.each([
    ['stored', false],
    ['deflated', true],
  ])('takes the only integer array among %s arrays', async (_name, deflate) => {
    const { fetcher, url } = served(
      'data.npz',
      zipArchive([
        { name: 'image.npy', data: image, deflate },
        { name: 'masks.npy', data: masks, deflate },
      ]),
    )
    const mask = await openNpyMask({ url }, { fetcher })

    expect(mask.name).toBe('masks')
    expect(await values(mask)).toEqual(VALUES)
  })

  it('reads the array #array= names, and lists the arrays when it cannot choose', async () => {
    const archive = zipArchive([
      { name: 'nuclei.npy', data: masks },
      { name: 'cells.npy', data: masks, deflate: true },
    ])
    const { fetcher, url } = served('data.npz', archive)

    expect((await openNpyMask({ url: `${url}#array=cells` }, { fetcher })).name).toBe(
      'cells',
    )
    await expect(openNpyMask({ url }, { fetcher })).rejects.toThrow(
      /2 arrays that could be masks \("nuclei", "cells"\): add #array=<name>/,
    )
    await expect(openNpyMask({ url: `${url}#array=other` }, { fetcher })).rejects.toThrow(
      /no array named "other"/,
    )
    await expect(
      openNpyMask({
        url: 'data.npz',
        file: new Blob([
          Uint8Array.from(zipArchive([{ name: 'image.npy', data: image }])),
        ]),
      }),
    ).resolves.toMatchObject({ name: 'image', dtype: { kind: 'f' } })
  })

  it('reads a picked archive', async () => {
    const mask = await openNpyMask({
      url: 'data.npz',
      file: new Blob([
        Uint8Array.from(
          zipArchive([
            { name: 'image.npy', data: image, deflate: true },
            { name: 'masks.npy', data: masks },
          ]),
        ),
      ]),
    })

    expect(mask.name).toBe('masks')
    expect(await values(mask)).toEqual(VALUES)
  })

  it('names the arrays when none can be a mask', async () => {
    const { fetcher, url } = served(
      'data.npz',
      zipArchive([
        { name: 'image.npy', data: image },
        { name: 'points.npy', data: npyFile(testNpyArray('<i4', [12], VALUES)) },
      ]),
    )

    await expect(openNpyMask({ url }, { fetcher })).rejects.toThrow(
      'image (float32, 3 × 4), points (int32, 12)',
    )
  })
})

describe('npyArrayName', () => {
  it('reads #array= from a URL', () => {
    expect(npyArrayName('https://x/a.npz#array=masks')).toBe('masks')
    expect(npyArrayName('https://x/a.npz#array=')).toBeUndefined()
    expect(npyArrayName('https://x/a.npz')).toBeUndefined()
  })
})
