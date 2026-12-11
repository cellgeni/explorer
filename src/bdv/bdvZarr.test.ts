import { describe, expect, it } from 'vitest'
import {
  bdvZarrChunkKey,
  bdvZarrDataTypeName,
  bdvZarrResolutions,
  parseBdvZarrArray,
  parseBdvZarrMultiscale,
  sameBdvZarrEncoding,
} from './bdvZarr'

const axes = [
  { name: 't', type: 'time', unit: 'millisecond' },
  { name: 'c', type: 'channel' },
  { name: 'z', type: 'space', unit: 'micrometer' },
  { name: 'y', type: 'space', unit: 'micrometer' },
  { name: 'x', type: 'space', unit: 'micrometer' },
]
const level = (path: string, scale: number[]) => ({
  path,
  coordinateTransformations: [
    { type: 'scale', scale },
    { type: 'translation', translation: [0, 0, 0, 0, 0] },
  ],
})
// As BigStitcher-Spark writes a view (Janelia's Stitching/dataset.ome.zarr).
const attributes = {
  multiscales: [
    {
      version: '0.4',
      axes,
      datasets: [level('0', [1, 1, 3, 1, 1]), level('1', [1, 1, 3, 2, 2])],
    },
  ],
}
const zarray = {
  shape: [1, 3, 88, 1426, 977],
  chunks: [1, 1, 128, 128, 128],
  fill_value: 0,
  dtype: '|u1',
  filters: [],
  dimension_separator: '/',
  zarr_format: 2,
  order: 'C',
  compressor: { id: 'zstd', level: 3 },
}

describe('parseBdvZarrMultiscale', () => {
  it('reads the axes, and each level’s path and scale x, y, z', () => {
    const multiscale = parseBdvZarrMultiscale(attributes, 's0-t0.zarr')

    expect(multiscale).toEqual({
      axes: ['t', 'c', 'z', 'y', 'x'],
      levels: [
        { path: '0', scale: [1, 1, 3] },
        { path: '1', scale: [2, 2, 3] },
      ],
    })
    expect(bdvZarrResolutions(multiscale)).toEqual([
      [1, 1, 1],
      [2, 2, 1],
    ])
  })

  it('refuses images whose last axes are not z, y, x, or levels without a scale', () => {
    const turned = {
      multiscales: [
        { axes: [...axes].reverse(), datasets: [level('0', [1, 1, 1, 1, 1])] },
      ],
    }

    expect(() => parseBdvZarrMultiscale(turned, 'a.zarr')).toThrow(
      /axes the viewer cannot read/,
    )
    expect(() =>
      parseBdvZarrMultiscale(
        { multiscales: [{ axes, datasets: [{ path: '0' }] }] },
        'a.zarr',
      ),
    ).toThrow(/Level 0 of a.zarr has no path and scale/)
    expect(() => parseBdvZarrMultiscale({}, 'a.zarr')).toThrow(/no OME-Zarr multiscale/)
  })
})

describe('parseBdvZarrArray', () => {
  const names = ['t', 'c', 'z', 'y', 'x'] as const

  it('reads the shape, chunks, type and encoding', () => {
    expect(parseBdvZarrArray(zarray, names, 'fused.zarr/0')).toEqual({
      shape: [1, 3, 88, 1426, 977],
      chunks: [1, 1, 128, 128, 128],
      dtype: '|u1',
      elementSize: 1,
      compressor: { id: 'zstd', level: 3 },
      filters: [],
      fillValue: 0,
      order: 'C',
      separator: '/',
    })
    expect(bdvZarrDataTypeName('>u2')).toBe('uint16')
    expect(bdvZarrDataTypeName('<f4')).toBe('float32')
  })

  it('refuses chunks across channels, 64-bit integers and other Zarr versions', () => {
    expect(() =>
      parseBdvZarrArray({ ...zarray, chunks: [1, 3, 128, 128, 128] }, names, 'a/0'),
    ).toThrow(/more than one time point or channel/)
    expect(() => parseBdvZarrArray({ ...zarray, dtype: '<u8' }, names, 'a/0')).toThrow(
      /stores <u8 samples/,
    )
    expect(() => parseBdvZarrArray({ ...zarray, zarr_format: 3 }, names, 'a/0')).toThrow(
      /not a Zarr v2 array/,
    )
    expect(() =>
      parseBdvZarrArray({ ...zarray, shape: [88, 1426, 977] }, names, 'a/0'),
    ).toThrow(/do not match its 5 axes/)
  })

  it('tells arrays that decode alike from ones that do not', () => {
    const first = parseBdvZarrArray(zarray, names, 'a/0')
    const shifted = parseBdvZarrArray(
      { ...zarray, shape: [1, 1, 80, 512, 512] },
      names,
      'b/0',
    )
    const gzip = parseBdvZarrArray(
      { ...zarray, compressor: { id: 'gzip' } },
      names,
      'c/0',
    )

    expect(sameBdvZarrEncoding(first, shifted)).toBe(true)
    expect(sameBdvZarrEncoding(first, gzip)).toBe(false)
  })
})

describe('bdvZarrChunkKey', () => {
  const names = ['t', 'c', 'z', 'y', 'x'] as const
  const array = parseBdvZarrArray(zarray, names, 'fused.zarr/0')

  it('puts the view’s channel and time point before the chunk’s z, y, x', () => {
    expect(
      bdvZarrChunkKey({
        axes: names,
        array,
        indices: [2, 0],
        chunk: [0, 5, 7],
        where: 'w',
      }),
    ).toBe('0/2/0/5/7')
    expect(
      bdvZarrChunkKey({
        axes: ['z', 'y', 'x'],
        array: parseBdvZarrArray(
          {
            ...zarray,
            shape: [86, 512, 512],
            chunks: [64, 128, 128],
            dimension_separator: '.',
          },
          ['z', 'y', 'x'],
          'v/0',
        ),
        indices: [],
        chunk: [1, 2, 3],
        where: 'v/0',
      }),
    ).toBe('1.2.3')
  })

  it('needs an index on an axis of more than one, inside the axis', () => {
    expect(() =>
      bdvZarrChunkKey({
        axes: names,
        array,
        indices: [],
        chunk: [0, 0, 0],
        where: 'fused',
      }),
    ).toThrow(/fused has 3 channels, and the XML does not say which/)
    expect(() =>
      bdvZarrChunkKey({
        axes: names,
        array,
        indices: [3, 0],
        chunk: [0, 0, 0],
        where: 'fused',
      }),
    ).toThrow(/channel 3 of fused, which has 3/)
    // One time point: no index needed.
    expect(
      bdvZarrChunkKey({
        axes: names,
        array,
        indices: [1],
        chunk: [0, 0, 0],
        where: 'fused',
      }),
    ).toBe('0/1/0/0/0')
  })
})
