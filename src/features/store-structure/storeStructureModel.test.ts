import { describe, expect, it } from 'vitest'
import {
  structureFromFlatNodes,
  summarizeZarrArray,
  type ZarrStructure,
} from '../../zarr/zarrStructure'
import {
  formatBytes,
  formatJson,
  formatShape,
  formatZarrValue,
  isZarrStoreUrl,
  nodeRole,
  nodeSummary,
  nodeUrl,
  parquetDeflatedBytes,
  parquetFileOf,
  parquetNote,
  parquetPartsFolder,
  structureContentsLabel,
  structureFormatLabel,
  structureNotes,
  structureSourceLabel,
  zarrPreviewReadBound,
  zarrPreviewUnavailable,
} from './storeStructureModel'
import { filterStructure, findNode } from './structureTree'

function structure(
  flat: Parameters<typeof structureFromFlatNodes>[0]['flat'],
  overrides: Partial<Parameters<typeof structureFromFlatNodes>[0]> = {},
): ZarrStructure {
  return structureFromFlatNodes({
    url: 'https://bucket.test/sample.zarr',
    source: 'consolidated',
    zarrFormat: 2,
    listing: null,
    flat,
    truncated: false,
    ...overrides,
  })
}

describe('store structure model', () => {
  it('recognises Zarr store, zip and Icechunk addresses', () => {
    for (const url of [
      'https://bucket.test/sample.zarr',
      'https://bucket.test/sample.ome.zarr/',
      'https://bucket.test/sample.zarr/images/he',
      'https://bucket.test/store/zarr.json',
      'https://bucket.test/store/.zattrs',
      'https://bucket.test/store/.zgroup',
      'https://bucket.test/store/.zmetadata',
      'https://bucket.test/sample.zarr.zip',
      'https://bucket.test/sample.icechunk/',
      '  https://bucket.test/sample.zarr  ',
    ]) {
      expect(isZarrStoreUrl(url), url).toBe(true)
    }

    for (const url of [
      '',
      'not a url',
      'https://bucket.test/run/',
      'https://bucket.test/sample.h5ad',
      'https://bucket.test/sample.zarr/cells.parquet',
      'https://bucket.test/image.ome.tif',
    ]) {
      expect(isZarrStoreUrl(url), url).toBe(false)
    }
  })

  it('writes NaN, infinities and bigints in JSON as themselves', () => {
    expect(
      formatJson(
        { scores: [1, Number.NaN, -Infinity], total: 9_007_199_254_740_993n },
        1_000,
      ).text,
    ).toBe(
      '{\n  "scores": [\n    1,\n    NaN,\n    -Infinity\n  ],\n  "total": 9007199254740993\n}',
    )
    expect(formatJson({ name: 'NaN' }).text).toBe('{\n  "name": "NaN"\n}')
  })

  it('formats shapes and sizes', () => {
    expect(formatShape([])).toBe('scalar')
    expect(formatShape([3, 21_571, 19_505])).toBe('3 × 21,571 × 19,505')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1_260_000_000)).toBe('1.26 GB')
    // Rounded before the unit is picked, never "1,000 KB".
    expect(formatBytes(999_400)).toBe('999 KB')
    expect(formatBytes(999_999)).toBe('1 MB')
    expect(formatBytes(999_600_000)).toBe('1 GB')
    expect(formatBytes(999)).toBe('999 B')
  })

  it("names a node's role from its attributes", () => {
    const tree = structure([
      { path: '', kind: 'group', attributes: { spatialdata_attrs: { version: '0.1' } } },
      {
        path: 'tables/table/obs/cell_type',
        kind: 'group',
        attributes: { 'encoding-type': 'categorical' },
      },
      {
        path: 'images/he',
        kind: 'group',
        attributes: { multiscales: [{ datasets: [{ path: '0' }, { path: '1' }] }] },
      },
      {
        path: 'labels/cells',
        kind: 'group',
        attributes: {
          ome: { multiscales: [{ datasets: [{ path: '0' }] }], 'image-label': {} },
        },
      },
      {
        path: 'shapes/cells',
        kind: 'group',
        attributes: { 'encoding-type': 'ngff:shapes' },
      },
      { path: 'plain', kind: 'group' },
    ])
    const find = (path: string) => findNode(tree.root, path)
    const role = (path: string) => {
      const node = find(path)
      return node === undefined ? undefined : nodeRole(node)
    }

    expect(nodeRole(tree.root)).toBe('SpatialData')
    expect(role('tables/table/obs/cell_type')).toBe('categorical')
    expect(role('images/he')).toBe('image, 2 levels')
    expect(role('labels/cells')).toBe('label image, 1 level')
    expect(role('shapes/cells')).toBe('SpatialData shapes')
    expect(role('plain')).toBeNull()

    const shapes = find('shapes/cells')
    expect(shapes === undefined ? null : parquetNote(shapes)).toContain('shapes.parquet')
    expect(shapes === undefined ? null : nodeSummary(shapes)).toBe('')
    expect(nodeSummary(find('plain') ?? tree.root)).toBe('empty')
  })

  it('filters by name or path, keeping and opening the ancestors of matches', () => {
    const tree = structure([
      { path: '', kind: 'group' },
      { path: 'obs', kind: 'group' },
      { path: 'obs/cluster', kind: 'group' },
      { path: 'obs/cluster/codes', kind: 'array' },
      { path: 'var', kind: 'group' },
      { path: 'var/_index', kind: 'array' },
    ])

    expect(filterStructure(tree.root, '  ')).toBeNull()
    expect(filterStructure(tree.root, 'CODES')).toEqual({
      visible: new Set(['obs/cluster/codes', 'obs/cluster', 'obs', '']),
      expanded: new Set(['obs/cluster', 'obs', '']),
      matchCount: 1,
    })
    // Below a match, everything shows; only ancestors open.
    expect(filterStructure(tree.root, 'cluster')).toEqual({
      visible: new Set(['obs/cluster/codes', 'obs/cluster', 'obs', '']),
      expanded: new Set(['obs', '']),
      matchCount: 1,
    })
    expect(filterStructure(tree.root, 'nothing')?.matchCount).toBe(0)
    // With a '/', the whole path is matched.
    expect(filterStructure(tree.root, 's/cl')?.matchCount).toBe(2)
    // As the details show it, with a leading '/'.
    expect(filterStructure(tree.root, '/obs/cluster')?.visible).toEqual(
      new Set(['obs/cluster/codes', 'obs/cluster', 'obs', '']),
    )
    // As the Parquet details show a nested field: a dotted path.
    expect(filterStructure(tree.root, 'cluster.codes')?.matchCount).toBe(1)
    expect(filterStructure(tree.root, 'nothing.here')?.matchCount).toBe(0)
  })

  it('gives nodes of HTTP stores an address of their own', () => {
    const tree = structure([
      { path: '', kind: 'group' },
      { path: 'obs/stage  ', kind: 'group' },
    ])
    const stage = tree.root.children[0]?.children[0]

    expect(stage === undefined ? null : nodeUrl(tree, stage)).toBe(
      'https://bucket.test/sample.zarr/obs/stage%20%20',
    )
    expect(nodeUrl(tree, tree.root)).toBe('https://bucket.test/sample.zarr')
    expect(nodeUrl({ ...tree, source: 'zip' }, tree.root)).toBeNull()
  })

  it('finds the Parquet files Browse File can open', () => {
    const shapes = { 'encoding-type': 'ngff:shapes' }
    const consolidated = structure([
      { path: '', kind: 'group' },
      { path: 'shapes/cells', kind: 'group', attributes: shapes },
      {
        path: 'points/tx',
        kind: 'group',
        attributes: { 'encoding-type': 'ngff:points' },
      },
    ])
    const of = (tree: ZarrStructure, path: string) => {
      const node = findNode(tree.root, path)
      return node === undefined ? undefined : parquetFileOf(tree, node)
    }

    // Unlisted, but where SpatialData writes it.
    expect(of(consolidated, 'shapes/cells')).toEqual({
      url: 'https://bucket.test/sample.zarr/shapes/cells/shapes.parquet',
    })
    // Before a query that grants the store.
    expect(
      of(
        { ...consolidated, url: 'https://bucket.test/sample.zarr?token=abc' },
        'shapes/cells',
      ),
    ).toEqual({
      url: 'https://bucket.test/sample.zarr/shapes/cells/shapes.parquet?token=abc',
    })
    // Points are a folder of parts.
    expect(of(consolidated, 'points/tx')).toBeNull()
    expect(of({ ...consolidated, source: 'icechunk' }, 'shapes/cells')).toBeNull()

    const listed = [
      { path: '', kind: 'group' },
      { path: 'shapes/cells', kind: 'group', attributes: shapes },
      { path: 'shapes/cells/shapes.parquet', kind: 'file' },
      { path: 'points/tx/points.parquet/part.0.parquet', kind: 'file' },
      { path: 'notes.txt', kind: 'file' },
    ] as const
    const walked = structure([...listed], { source: 'walked' })
    const zipped = structure([...listed], {
      source: 'zip',
      url: 'https://bucket.test/sample.zarr.zip',
    })

    expect(of(walked, 'shapes/cells')).toBeNull()
    expect(of(walked, 'shapes/cells/shapes.parquet')).toEqual({
      url: 'https://bucket.test/sample.zarr/shapes/cells/shapes.parquet',
    })
    expect(of(walked, 'points/tx/points.parquet/part.0.parquet')).toEqual({
      url: 'https://bucket.test/sample.zarr/points/tx/points.parquet/part.0.parquet',
    })
    expect(of(walked, 'notes.txt')).toBeNull()
    expect(of(zipped, 'shapes/cells/shapes.parquet')).toEqual({
      url: 'https://bucket.test/sample.zarr.zip',
      zipPath: 'shapes/cells/shapes.parquet',
    })
  })

  it('describes a zip with no Zarr store as a folder of files', () => {
    const run = {
      ...structure(
        [
          { path: '', kind: 'folder' },
          { path: 'outs/cell_feature_matrix.h5', kind: 'file' },
          { path: 'outs/cells.parquet', kind: 'file' },
        ],
        { source: 'zip', url: 'https://bucket.test/Xenium_outs.zip', zarrFormat: null },
      ),
      zip: { fileCount: 2, root: '', bytes: 10, zarr: false as const },
    }

    expect(structureFormatLabel(run)).toBe('Zip archive')
    // Not "0 groups · 0 arrays · 2 files".
    expect(structureContentsLabel(run)).toBe('2 files')
    expect(structureNotes(run)).toEqual([
      'The zip holds no Zarr store, so its files are listed as a folder. An HDF5 file in it can be browsed.',
    ])
    // A Parquet file is opened through a Zarr store, which this zip lacks.
    const parquet = findNode(run.root, 'outs/cells.parquet')
    expect(parquet === undefined ? undefined : parquetFileOf(run, parquet)).toBeNull()
    // A zipped Zarr store is as it was.
    const zarr = structure([{ path: '', kind: 'group' }], {
      source: 'zip',
      url: 'https://bucket.test/sample.zarr.zip',
    })
    expect(structureFormatLabel(zarr)).toBe('Zarr v2')
    expect(structureContentsLabel(zarr)).toBe('1 group · 0 arrays')
    expect(structureNotes(zarr)).toEqual([])
  })

  it('does not point at a Parquet file a listing did not find', () => {
    const consolidated = structure([
      { path: '', kind: 'group' },
      {
        path: 'shapes/cells',
        kind: 'group',
        attributes: { 'encoding-type': 'ngff:shapes' },
      },
    ])
    const cells = findNode(consolidated.root, 'shapes/cells')!
    const listed = { ...cells, listed: true }

    expect(parquetNote(cells)).toContain('Its geometry is in shapes.parquet')
    expect(parquetFileOf(consolidated, cells)).not.toBeNull()
    // The folder was listed and holds no such file.
    expect(parquetNote(listed)).toBeNull()
    expect(parquetFileOf(consolidated, listed)).toBeNull()
  })

  it('hands a listed file’s size on, so its footer needs no size request', () => {
    const tree = structure(
      [
        { path: '', kind: 'group' },
        { path: 'cells.parquet', kind: 'file', storedBytes: 1_492 },
        { path: 'other.parquet', kind: 'file' },
      ],
      { source: 'walked' },
    )
    const of = (path: string) => parquetFileOf(tree, findNode(tree.root, path)!)

    expect(of('cells.parquet')).toEqual({
      url: 'https://bucket.test/sample.zarr/cells.parquet',
      byteLength: 1_492,
    })
    expect(of('other.parquet')).toEqual({
      url: 'https://bucket.test/sample.zarr/other.parquet',
    })
  })

  it('says where a consolidated store’s files come from, once it has listed some', () => {
    const listed = structure([{ path: '', kind: 'group' }], { listing: 'S3 listing' })

    expect(structureSourceLabel(structure([{ path: '', kind: 'group' }]))).toBe(
      'Consolidated metadata',
    )
    expect(structureSourceLabel(listed)).toBe(
      "Consolidated metadata, and the host's S3 listing for files",
    )
  })

  describe('a folder of Parquet parts', () => {
    const points = { 'encoding-type': 'ngff:points' }
    const flat = [
      { path: '', kind: 'group' },
      { path: 'points/tx', kind: 'group', attributes: points },
      // Out of order, and with files that are not parts.
      { path: 'points/tx/points.parquet/part.10.parquet', kind: 'file', storedBytes: 30 },
      { path: 'points/tx/points.parquet/part.2.parquet', kind: 'file', storedBytes: 20 },
      { path: 'points/tx/points.parquet/part.0.parquet', kind: 'file', storedBytes: 10 },
      { path: 'points/tx/points.parquet/_common_metadata', kind: 'file' },
      { path: 'points/tx/points.parquet/.part.0.parquet.crc', kind: 'file' },
      { path: 'points/tx/points.parquet/_hidden.parquet', kind: 'file' },
      { path: 'notes/a.parquet', kind: 'file' },
      { path: 'notes/b.parquet', kind: 'file' },
    ] as const
    const of = (tree: ZarrStructure, path: string) => {
      const node = findNode(tree.root, path)
      return node === undefined ? undefined : parquetFileOf(tree, node)
    }

    it('opens as one table from the folder or its points element, parts in natural order', () => {
      const walked = structure([...flat], { source: 'walked' })
      const table = {
        url: 'https://bucket.test/sample.zarr/points/tx/points.parquet',
        parts: [
          {
            url: 'https://bucket.test/sample.zarr/points/tx/points.parquet/part.0.parquet',
            byteLength: 10,
          },
          {
            url: 'https://bucket.test/sample.zarr/points/tx/points.parquet/part.2.parquet',
            byteLength: 20,
          },
          {
            url: 'https://bucket.test/sample.zarr/points/tx/points.parquet/part.10.parquet',
            byteLength: 30,
          },
        ],
      }

      expect(of(walked, 'points/tx/points.parquet')).toEqual(table)
      expect(of(walked, 'points/tx')).toEqual(table)
      // A part is still a file of its own.
      expect(of(walked, 'points/tx/points.parquet/part.2.parquet')).toEqual(
        table.parts[1],
      )
    })

    it('keeps a zip’s parts at their paths in the zip', () => {
      const zipped = structure([...flat], {
        source: 'zip',
        url: 'https://bucket.test/sample.zarr.zip',
      })

      expect(of(zipped, 'points/tx')).toEqual({
        url: 'https://bucket.test/sample.zarr.zip',
        zipPath: 'points/tx/points.parquet',
        parts: [
          {
            url: 'https://bucket.test/sample.zarr.zip',
            zipPath: 'points/tx/points.parquet/part.0.parquet',
          },
          {
            url: 'https://bucket.test/sample.zarr.zip',
            zipPath: 'points/tx/points.parquet/part.2.parquet',
          },
          {
            url: 'https://bucket.test/sample.zarr.zip',
            zipPath: 'points/tx/points.parquet/part.10.parquet',
          },
        ],
      })
    })

    it('is not offered for the files of a folder that is not a parquet table', () => {
      const walked = structure([...flat], { source: 'walked' })

      // Separate files in an ordinary folder are not parts of one table.
      expect(of(walked, 'notes')).toBeNull()
      expect(parquetPartsFolder(findNode(walked.root, 'notes')!)).toBeNull()
      // Nor is a points element whose folder is not in the tree.
      const unlisted = structure(
        [
          { path: '', kind: 'group' },
          { path: 'points/tx', kind: 'group', attributes: points },
        ],
        { source: 'walked' },
      )
      expect(of(unlisted, 'points/tx')).toBeNull()
      expect(of({ ...walked, source: 'icechunk' }, 'points/tx')).toBeNull()
    })

    it('adds up what a zip that compresses its parts makes a read download', () => {
      const compressed = structure(
        flat.map((entry) =>
          entry.path.endsWith('part.2.parquet') || entry.path.endsWith('part.10.parquet')
            ? { ...entry, deflated: true }
            : entry,
        ),
        { source: 'zip', url: 'https://bucket.test/sample.zarr.zip' },
      )
      const node = (path: string) => findNode(compressed.root, path)!

      expect(parquetDeflatedBytes(node('points/tx'))).toEqual({ files: 2, bytes: 50 })
      expect(
        parquetDeflatedBytes(node('points/tx/points.parquet/part.2.parquet')),
      ).toEqual({
        files: 1,
        bytes: 20,
      })
      expect(
        parquetDeflatedBytes(node('points/tx/points.parquet/part.0.parquet')),
      ).toBeNull()
    })
  })

  it('says when the tree may be incomplete', () => {
    expect(
      structureNotes(structure([{ path: '', kind: 'group' }], { source: 'walked' })),
    ).toEqual([])
    // A consolidated store's files are for a listing to find, until one does.
    expect(structureNotes(structure([{ path: '', kind: 'group' }]))).toEqual([
      expect.stringContaining('Select or open a group to list the files'),
    ])
    expect(
      structureNotes(structure([{ path: '', kind: 'group' }], { listing: 'S3 listing' })),
    ).toEqual([])
    expect(
      structureNotes(
        structure([{ path: '', kind: 'group', unlisted: true }], {
          source: 'walked',
          truncated: true,
        }),
      ),
    ).toEqual([
      'Stopped after 1 node; the store holds more.',
      expect.stringContaining('the host does not list folders'),
    ])
  })

  it('bounds what an array preview decodes by the chunks its block touches', () => {
    const v2 = (metadata: Record<string, unknown>) =>
      summarizeZarrArray({ zarr_format: 2, compressor: null, filters: null, ...metadata })

    // 100 × 20 of a float32 matrix in 50 × 1,000 chunks: two chunks.
    expect(
      zarrPreviewReadBound(
        v2({ shape: [1_000, 5_000], chunks: [50, 1_000], dtype: '<f4' }),
      ),
    ).toBe(2 * 50 * 1_000 * 4)
    // A third dimension is read at index 0 only.
    expect(
      zarrPreviewReadBound(
        v2({ shape: [10, 10, 100], chunks: [10, 10, 10], dtype: '|u1' }),
      ),
    ).toBe(1_000)
    // Strings are counted at 32 bytes each.
    expect(
      zarrPreviewReadBound(
        v2({
          shape: [52_000],
          chunks: [52_000],
          dtype: '|O',
          filters: [{ id: 'vlen-utf8' }],
        }),
      ),
    ).toBe(52_000 * 32)
    expect(zarrPreviewReadBound(v2({ shape: [0], chunks: [10], dtype: '<f8' }))).toBe(0)
    expect(zarrPreviewReadBound(v2({ shape: [], chunks: [], dtype: '<f8' }))).toBe(8)

    // A sharded array reads the inner chunks it touches and its shard's index.
    const sharded = summarizeZarrArray({
      zarr_format: 3,
      shape: [10_000, 10_000],
      data_type: 'uint16',
      chunk_grid: { name: 'regular', configuration: { chunk_shape: [5_000, 5_000] } },
      codecs: [
        {
          name: 'sharding_indexed',
          configuration: { chunk_shape: [100, 100], codecs: [{ name: 'bytes' }] },
        },
      ],
    })
    expect(zarrPreviewReadBound(sharded)).toBe(100 * 100 * 2 + 50 * 50 * 16)
  })

  it('writes Zarr values as NumPy prints them', () => {
    expect(formatZarrValue(Math.fround(0.1), 'float32')).toBe('0.1')
    expect(formatZarrValue(0.1, 'float64')).toBe('0.1')
    expect(formatZarrValue(Number.NaN, 'float32')).toBe('NaN')
    expect(formatZarrValue(2n ** 40n, 'int64')).toBe('1099511627776')
    expect(formatZarrValue(true, 'bool')).toBe('True')
    expect(formatZarrValue('cell-a', 'string (variable length)')).toBe('cell-a')
    expect(
      formatZarrValue(new Uint8Array([100, 101, 255]), 'bytes (variable length)'),
    ).toBe('64:65:ff')
    expect(formatZarrValue({ a: [1, 2] }, 'object')).toBe('{"a":[1,2]}')
    expect(formatZarrValue('x'.repeat(300), 'string (variable length)')).toHaveLength(201)
    expect(
      zarrPreviewUnavailable(
        summarizeZarrArray({
          zarr_format: 2,
          shape: [3],
          chunks: [3],
          dtype: [['a', '<i4']],
        }),
      ),
    ).toMatch(/structured records/)
  })
})
