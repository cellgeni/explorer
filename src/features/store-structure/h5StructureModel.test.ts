import { describe, expect, it } from 'vitest'
import { H5_ZIPPED_ENTRY_MAX_BYTES, type H5Structure } from '../../data/h5Structure'
import {
  H5T_CLASS,
  type H5DatasetInfo,
  type H5Dtype,
  type H5StructureNode,
} from '../../data/h5StructureTypes'
import { withListedFolder } from '../../zarr/zarrStoreFiles'
import {
  structureFromFlatNodes,
  type ZarrStructure,
  type ZarrStructureNode,
} from '../../zarr/zarrStructure'
import {
  formatH5Value,
  h5Conventions,
  h5DtypeLabel,
  h5FileKey,
  h5FileOf,
  h5FilterLabel,
  h5MaxShapeLabel,
  h5NodeRole,
  h5PreviewReadBound,
  h5PreviewUnavailable,
  h5ZipEntryNote,
  isH5Url,
  sameH5File,
} from './h5StructureModel'
import { findNode } from './structureTree'

const dtype = (overrides: Partial<H5Dtype>): H5Dtype => ({
  typeClass: H5T_CLASS.INTEGER,
  size: 4,
  signed: true,
  littleEndian: true,
  vlen: false,
  ...overrides,
})

const BOOL = dtype({
  typeClass: H5T_CLASS.ENUM,
  size: 1,
  enumMembers: [
    ['FALSE', 0],
    ['TRUE', 1],
  ],
})

const dataset = (overrides: Partial<H5DatasetInfo>): H5DatasetInfo => ({
  shape: [1000],
  maxShape: [1000],
  chunks: null,
  dtype: dtype({ typeClass: H5T_CLASS.FLOAT }),
  filters: [],
  ...overrides,
})

const node = (overrides: Partial<H5StructureNode>): H5StructureNode => ({
  path: 'a',
  name: 'a',
  kind: 'group',
  attributes: {},
  skippedAttributes: [],
  children: [],
  ...overrides,
})

describe('isH5Url', () => {
  it('matches HDF5 file names', () => {
    expect(isH5Url('https://bucket.test/run/sample.h5ad')).toBe(true)
    expect(isH5Url(' https://bucket.test/outs/cell_feature_matrix.h5?x=1 ')).toBe(true)
    expect(isH5Url('https://bucket.test/a.loom')).toBe(true)
    expect(isH5Url('https://bucket.test/a.h5ad.icechunk')).toBe(false)
    expect(isH5Url('https://bucket.test/a.zarr')).toBe(false)
    expect(isH5Url('sample.h5ad')).toBe(false)
  })
})

describe('h5DtypeLabel', () => {
  it('names types as numpy does', () => {
    expect(h5DtypeLabel(dtype({}))).toBe('int32')
    expect(h5DtypeLabel(dtype({ signed: false, size: 8 }))).toBe('uint64')
    expect(h5DtypeLabel(dtype({ typeClass: H5T_CLASS.FLOAT, size: 8 }))).toBe('float64')
    expect(h5DtypeLabel(BOOL)).toBe('bool')
    expect(
      h5DtypeLabel(dtype({ typeClass: H5T_CLASS.STRING, vlen: true, cset: 1 })),
    ).toBe('string (UTF-8, variable length)')
    expect(h5DtypeLabel(dtype({ typeClass: H5T_CLASS.STRING, size: 12, cset: 0 }))).toBe(
      'string (ASCII, 12 bytes)',
    )
    expect(
      h5DtypeLabel(
        dtype({
          typeClass: H5T_CLASS.COMPOUND,
          members: [
            { name: 'x', dtype: dtype({}) },
            { name: 'y', dtype: dtype({ typeClass: H5T_CLASS.FLOAT, size: 8 }) },
          ],
        }),
      ),
    ).toBe('compound {x: int32, y: float64}')
    expect(
      h5DtypeLabel(
        dtype({
          typeClass: H5T_CLASS.ARRAY,
          base: dtype({ typeClass: H5T_CLASS.FLOAT }),
          arrayShape: [3, 3],
        }),
      ),
    ).toBe('float32[3 × 3]')
    expect(
      h5DtypeLabel(dtype({ typeClass: H5T_CLASS.REFERENCE, refType: 'object' })),
    ).toBe('object reference')
  })
})

describe('h5FilterLabel', () => {
  it('names built-in filters and marks plugins', () => {
    expect(h5FilterLabel({ id: 1, name: 'deflate', values: [4] })).toBe('gzip (level 4)')
    expect(h5FilterLabel({ id: 2, name: 'shuffle', values: [] })).toBe('shuffle')
    expect(h5FilterLabel({ id: 32000, name: 'lzf', values: [] })).toBe(
      'LZF (plugin 32000)',
    )
    expect(h5FilterLabel({ id: 40000, name: '', values: [] })).toBe(
      'filter 40000 (plugin 40000)',
    )
  })
})

describe('h5MaxShapeLabel', () => {
  it('shows a max shape only when it differs', () => {
    expect(h5MaxShapeLabel(dataset({}))).toBeNull()
    expect(h5MaxShapeLabel(dataset({ maxShape: [null] }))).toBe('unlimited')
  })
})

describe('h5PreviewReadBound', () => {
  it('counts the chunks a preview touches', () => {
    // 100 rows of 4 bytes fall in the first chunk of 256.
    expect(h5PreviewReadBound(dataset({ chunks: [256] }))).toBe(1024)
    // A 2D block of 100 × 20 touches 2 × 1 chunks of 64 × 64.
    expect(
      h5PreviewReadBound(
        dataset({ shape: [1000, 1000], maxShape: [1000, 1000], chunks: [64, 64] }),
      ),
    ).toBe(2 * 64 * 64 * 4)
  })

  it('spans a contiguous dataset from its start to the block’s last element', () => {
    expect(h5PreviewReadBound(dataset({}))).toBe(400)
    // Rows 0 to 99, columns 0 to 19, of rows 30,000 wide.
    expect(
      h5PreviewReadBound(dataset({ shape: [1000, 30_000], maxShape: [1000, 30_000] })),
    ).toBe((99 * 30_000 + 20) * 4)
  })

  // A ragged dataset is read whole, its parts from the global heap, so a
  // block's heap IDs (1.6 KB) said nothing of the 15.7 MB it fetched
  // (EXP-259). Unknown, it waits for Read Values.
  it('gives no bound for variable-length types other than strings', () => {
    const ragged = dtype({ typeClass: H5T_CLASS.VLEN, vlen: true, base: dtype({}) })
    expect(h5PreviewReadBound(dataset({ dtype: ragged }))).toBeNull()
    expect(
      h5PreviewReadBound(
        dataset({
          dtype: dtype({
            typeClass: H5T_CLASS.COMPOUND,
            size: 24,
            members: [
              { name: 'id', dtype: dtype({}) },
              { name: 'parts', dtype: ragged },
            ],
          }),
        }),
      ),
    ).toBeNull()
    // Strings are read by hyperslab, block by block.
    expect(
      h5PreviewReadBound(
        dataset({ dtype: dtype({ typeClass: H5T_CLASS.STRING, vlen: true, size: 8 }) }),
      ),
    ).toBe(100 * 16)
  })
})

describe('h5PreviewUnavailable', () => {
  it('explains datasets whose values cannot be read here', () => {
    expect(h5PreviewUnavailable(dataset({}))).toBeNull()
    expect(h5PreviewUnavailable(dataset({ shape: null }))).toMatch(/no dataspace/)
    // Blosc's plugin is installed when its values are read; filter 40000 has
    // none.
    expect(
      h5PreviewUnavailable(
        dataset({ filters: [{ id: 32001, name: 'blosc', values: [] }] }),
      ),
    ).toBeNull()
    expect(
      h5PreviewUnavailable(
        dataset({ filters: [{ id: 40000, name: 'mine', values: [] }] }),
      ),
    ).toMatch(/mine \(plugin 40000\), an HDF5 plugin/)
    expect(
      h5PreviewUnavailable(
        dataset({ dtype: dtype({ typeClass: H5T_CLASS.STRING, vlen: true }) }),
      ),
    ).toBeNull()
    expect(
      h5PreviewUnavailable(
        dataset({
          shape: [20_000],
          dtype: dtype({ typeClass: H5T_CLASS.VLEN, vlen: true, base: dtype({}) }),
        }),
      ),
    ).toMatch(/too large/)
  })
})

describe('formatH5Value', () => {
  it('shows booleans, enums, compounds and big integers', () => {
    expect(formatH5Value(1, BOOL)).toBe('True')
    expect(
      formatH5Value(
        2,
        dtype({
          typeClass: H5T_CLASS.ENUM,
          enumMembers: [
            ['a', 1],
            ['b', 2],
          ],
        }),
      ),
    ).toBe('b')
    expect(
      formatH5Value(
        [1, 2.5],
        dtype({
          typeClass: H5T_CLASS.COMPOUND,
          members: [
            { name: 'x', dtype: dtype({}) },
            { name: 'y', dtype: dtype({ typeClass: H5T_CLASS.FLOAT }) },
          ],
        }),
      ),
    ).toBe('{x: 1, y: 2.5}')
    const float32 = dtype({ typeClass: H5T_CLASS.FLOAT })
    expect(formatH5Value(Math.fround(0.98354566), float32)).toBe('0.98354566')
    expect(formatH5Value(Math.fround(0.1), float32)).toBe('0.1')
    expect(formatH5Value(0.1, dtype({ typeClass: H5T_CLASS.FLOAT, size: 8 }))).toBe('0.1')
    expect(formatH5Value(12345678901234567890n, dtype({ size: 8 }))).toBe(
      '12345678901234567890',
    )
    expect(
      formatH5Value('x'.repeat(300), dtype({ typeClass: H5T_CLASS.STRING })),
    ).toHaveLength(201)
  })
})

describe('HDF5 files in a store', () => {
  const tree = (
    flat: Parameters<typeof structureFromFlatNodes>[0]['flat'],
    overrides: Partial<Parameters<typeof structureFromFlatNodes>[0]> = {},
  ): ZarrStructure =>
    structureFromFlatNodes({
      url: 'https://bucket.test/run',
      source: 'walked',
      zarrFormat: 2,
      listing: 'S3 listing',
      truncated: false,
      flat,
      ...overrides,
    })
  const of = (structure: ZarrStructure, path: string) => {
    const found = findNode(structure.root, path)
    return found === undefined ? undefined : h5FileOf(structure, found)
  }

  it('finds an HDF5 file in a listed folder, by its name and address', () => {
    const walked = tree([
      { path: '', kind: 'group' },
      { path: 'cell_feature_matrix.h5', kind: 'file' },
      { path: 'analysis/Sample 1.H5AD', kind: 'file' },
      { path: 'cells.parquet', kind: 'file' },
      { path: 'notes.txt', kind: 'file' },
      { path: 'matrix.h5/chunk', kind: 'file' },
    ])

    expect(of(walked, 'cell_feature_matrix.h5')).toEqual({
      url: 'https://bucket.test/run/cell_feature_matrix.h5',
    })
    // Encoded as an address, and found whatever the case of its extension.
    expect(of(walked, 'analysis/Sample 1.H5AD')).toEqual({
      url: 'https://bucket.test/run/analysis/Sample%201.H5AD',
    })
    // Not HDF5 by name, or not a file.
    expect(of(walked, 'cells.parquet')).toBeNull()
    expect(of(walked, 'notes.txt')).toBeNull()
    expect(of(walked, 'matrix.h5')).toBeNull()
    expect(of(walked, '')).toBeNull()
  })

  it('names an entry of a zip by its path in the zip, from the zip top', () => {
    const flat = [
      { path: '', kind: 'group' },
      { path: 'outs/cell_feature_matrix.h5', kind: 'file' },
    ] as const
    const zipUrl = 'https://bucket.test/Xenium_outs.zip'

    // A run folder zipped whole: paths are the zip's own.
    expect(
      of(
        tree([...flat], { source: 'zip', url: zipUrl, zarrFormat: null }),
        'outs/cell_feature_matrix.h5',
      ),
    ).toEqual({ url: zipUrl, zipPath: 'outs/cell_feature_matrix.h5' })

    // A zipped Zarr store, whose root is a folder in the zip: its node paths
    // start at the root, the entry's name at the top.
    expect(
      of(
        {
          ...tree([...flat], { source: 'zip', url: zipUrl }),
          zip: { fileCount: 2, root: 'sample.zarr/', bytes: 10 },
        },
        'outs/cell_feature_matrix.h5',
      ),
    ).toEqual({ url: zipUrl, zipPath: 'sample.zarr/outs/cell_feature_matrix.h5' })
  })

  it('finds an HDF5 file that a consolidated store’s listing found', () => {
    const consolidated = tree([{ path: '', kind: 'group' }], { source: 'consolidated' })
    const listed = withListedFolder(consolidated, '', {
      kind: 'S3 listing',
      entries: {
        folders: [],
        files: [{ name: 'cell_feature_matrix.h5', size: 433_000_000 }, { name: 'a.txt' }],
      },
    })

    // The metadata names no files, so there is none to open until it is listed.
    expect(of(consolidated, 'cell_feature_matrix.h5')).toBeUndefined()
    expect(of(listed, 'cell_feature_matrix.h5')).toEqual({
      url: 'https://bucket.test/run/cell_feature_matrix.h5',
    })
    expect(of(listed, 'a.txt')).toBeNull()
  })

  it('has no file to open where the store lists none', () => {
    const flat = [
      { path: '', kind: 'group' },
      { path: 'a.h5', kind: 'file' },
    ] as const

    expect(of(tree([...flat], { source: 'icechunk' }), 'a.h5')).toBeNull()
  })

  it('tells a file from the same file only by its address, zip path or picked File', () => {
    const picked = new File(['x'], 'a.h5')

    expect(
      sameH5File({ url: 'https://a.test/x.h5' }, { url: 'https://a.test/x.h5' }),
    ).toBe(true)
    expect(
      sameH5File(
        { url: 'https://a.test/x.zip', zipPath: 'a.h5' },
        { url: 'https://a.test/x.zip' },
      ),
    ).toBe(false)
    expect(sameH5File({ file: picked }, { file: picked })).toBe(true)
    // Picked again, it is read again.
    expect(sameH5File({ file: picked }, { file: new File(['x'], 'a.h5') })).toBe(false)
    expect(sameH5File({ file: picked }, { url: 'https://a.test/a.h5' })).toBe(false)
    expect(h5FileKey({ file: picked })).not.toBe(
      h5FileKey({ file: new File(['xy'], 'a.h5') }),
    )
  })

  it('says what a zip does to browsing a compressed file', () => {
    const entry = (overrides: Partial<ZarrStructureNode>): ZarrStructureNode => ({
      path: 'outs/m.h5',
      name: 'm.h5',
      kind: 'file',
      attributes: {},
      children: [],
      ...overrides,
    })

    // Stored: browsed in place, so nothing to say.
    expect(h5ZipEntryNote(entry({ storedBytes: 5_000_000_000 }))).toBeNull()
    expect(h5ZipEntryNote(entry({ deflated: true }))).toBeNull()
    expect(h5ZipEntryNote(entry({ deflated: true, storedBytes: 200_000_000 }))).toEqual({
      text: 'The zip compresses this file, so browsing it means downloading all of it (200 MB uncompressed).',
      blocked: false,
    })
    // Over the limit: not offered, with why and what to do.
    expect(
      h5ZipEntryNote(
        entry({ deflated: true, storedBytes: H5_ZIPPED_ENTRY_MAX_BYTES + 1 }),
      ),
    ).toEqual({
      text: expect.stringMatching(
        /^The zip compresses this file, and at 315 MB uncompressed it is over the 315 MB limit for reading a compressed file whole, so it cannot be browsed\. Zip the folder without compression \(zip -0 -r\), or host the file unzipped/,
      ),
      blocked: true,
    })
    // At the limit it is still read.
    expect(
      h5ZipEntryNote(entry({ deflated: true, storedBytes: H5_ZIPPED_ENTRY_MAX_BYTES }))
        ?.blocked,
    ).toBe(false)
  })
})

describe('h5NodeRole and h5Conventions', () => {
  it('recognises AnnData, 10x and Loom files', () => {
    expect(h5NodeRole(node({ attributes: { 'encoding-type': 'csr_matrix' } }))).toBe(
      'CSR matrix',
    )
    expect(h5NodeRole(node({ attributes: { h5sparse_format: 'csc' } }))).toBe(
      'CSC matrix',
    )

    const matrix = node({
      path: 'matrix',
      name: 'matrix',
      children: ['barcodes', 'data', 'indices', 'indptr'].map((name) =>
        node({ path: `matrix/${name}`, name, kind: 'dataset' }),
      ),
    })
    expect(h5NodeRole(matrix)).toBe('10x matrix')

    const structureOf = (root: H5StructureNode) => ({ root }) as unknown as H5Structure
    expect(
      h5Conventions(
        structureOf(
          node({
            path: '',
            attributes: { 'encoding-type': 'anndata', 'encoding-version': '0.1.0' },
          }),
        ),
      ),
    ).toEqual(['AnnData (encoding 0.1.0)'])
    expect(
      h5Conventions(
        structureOf(
          node({
            path: '',
            attributes: { software_version: 'xenium-3.0' },
            children: [matrix],
          }),
        ),
      ),
    ).toEqual(['10x feature-barcode matrix (xenium-3.0)'])
    expect(
      h5Conventions(
        structureOf(
          node({
            path: '',
            children: [
              node({ path: 'matrix', name: 'matrix', kind: 'dataset' }),
              node({ path: 'row_attrs', name: 'row_attrs' }),
              node({ path: 'col_attrs', name: 'col_attrs' }),
            ],
          }),
        ),
      ),
    ).toEqual(['Loom'])
  })
})
