import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ANNDATA_INDEX_CHECK_MAX_ROWS,
  ANNDATA_OPEN_WARN_REQUESTS,
  H5AD_WALK_WARN_BYTES,
  H5AD_WALK_WARN_REQUESTS,
  analyzeAnnDataSchema,
  indexProblems,
  type AnnDataBackend,
  type AnnDataDiagnosticRow,
  type AnnDataNode,
  type AnnDataReaderRules,
  type AnnDataTree,
  type AnnDataWalk,
} from './annDataDiagnostics'
import { annDataReaderRules } from './annDataSchemaSources'

// A table described as plain nodes, to check what the analysis says of shapes
// and sizes no fixture holds.

type Spec = GroupSpec | ArraySpec

interface GroupSpec {
  readonly kind: 'group'
  readonly attrs: Readonly<Record<string, unknown>>
  readonly children: Readonly<Record<string, Spec>>
}

interface ArraySpec {
  readonly kind: 'array'
  readonly attrs: Readonly<Record<string, unknown>>
  readonly shape: readonly number[]
  readonly chunks: readonly number[] | null
  readonly dtype: string | null
  readonly itemSize: number | null
}

const MIB = 1024 * 1024

function group(
  children: Record<string, Spec> = {},
  attrs: Record<string, unknown> = {},
): GroupSpec {
  return { kind: 'group', attrs, children }
}

function array(
  shape: readonly number[],
  options: {
    readonly dtype?: string | null
    readonly chunks?: readonly number[] | null
    readonly itemSize?: number | null
    readonly attrs?: Record<string, unknown>
  } = {},
): ArraySpec {
  const dtype = options.dtype === undefined ? 'float32' : options.dtype

  return {
    kind: 'array',
    attrs: options.attrs ?? {},
    shape,
    chunks: options.chunks ?? null,
    dtype,
    itemSize:
      options.itemSize === undefined ? (dtype === null ? null : 4) : options.itemSize,
  }
}

function dataframe(rows: number, columns: readonly string[] = []): GroupSpec {
  return group(
    {
      _index: array([rows], { dtype: 'v2:object', itemSize: 8 }),
      ...Object.fromEntries(columns.map((name) => [name, array([rows])])),
    },
    { _index: '_index', 'column-order': [...columns], 'encoding-type': 'dataframe' },
  )
}

function csr(
  rows: number,
  cols: number,
  storedValues: number,
  encoding: 'csr_matrix' | 'csc_matrix' = 'csr_matrix',
  itemSize = 4,
): GroupSpec {
  const pointers = (encoding === 'csr_matrix' ? rows : cols) + 1

  return group(
    {
      data: array([storedValues], { itemSize }),
      indices: array([storedValues], { dtype: 'int32', itemSize: 4 }),
      indptr: array([pointers], { dtype: 'int64', itemSize: 8 }),
    },
    { 'encoding-type': encoding, shape: [rows, cols] },
  )
}

interface TableOptions {
  readonly obs?: number
  readonly vars?: number
  // Replace the dataframes, or leave one out with null.
  readonly obsFrame?: Spec | null
  readonly varFrame?: Spec | null
  readonly x?: Spec | null
  readonly obsm?: Record<string, Spec>
  readonly extra?: Record<string, Spec>
  readonly rootAttrs?: Record<string, unknown>
}

function table(options: TableOptions = {}): GroupSpec {
  const obs = options.obs ?? 6
  const vars = options.vars ?? 4

  return group(
    {
      ...(options.x === null ? {} : { X: options.x ?? array([obs, vars]) }),
      ...(options.obsFrame === null
        ? {}
        : { obs: options.obsFrame ?? dataframe(obs, ['cluster']) }),
      ...(options.varFrame === null ? {} : { var: options.varFrame ?? dataframe(vars) }),
      obsm: group(options.obsm ?? { spatial: array([obs, 2], { dtype: 'float64' }) }),
      ...options.extra,
    },
    options.rootAttrs ?? { 'encoding-type': 'anndata', 'encoding-version': '0.1.0' },
  )
}

function treeOf(
  root: Spec,
  options: {
    readonly unlisted?: readonly string[]
    readonly strings?: Readonly<Record<string, readonly string[]>>
    readonly probe?: (path: string, shape: readonly number[]) => Promise<string | null>
  } = {},
): AnnDataTree {
  const lookup = (path: string): Spec | undefined => {
    let current: Spec | undefined = root

    for (const part of path.split('/').filter((name) => name !== '')) {
      current = current?.kind === 'group' ? current.children[part] : undefined
    }

    return current
  }

  return {
    node(path) {
      const spec = lookup(path)

      if (spec === undefined) {
        return Promise.resolve(undefined)
      }

      const node: AnnDataNode =
        spec.kind === 'group'
          ? { kind: 'group', attrs: spec.attrs, array: undefined }
          : {
              kind: 'array',
              attrs: spec.attrs,
              array: {
                shape: spec.shape,
                chunks: spec.chunks,
                dtype: spec.dtype,
                itemSize: spec.itemSize,
              },
            }

      return Promise.resolve(node)
    },
    children(path) {
      const spec = lookup(path)
      return spec?.kind === 'group' ? Object.keys(spec.children) : []
    },
    listsAll: (path) => !(options.unlisted ?? []).includes(path),
    ...(options.probe === undefined ? {} : { probeDtype: options.probe }),
    strings(path) {
      const names = options.strings?.[path]
      return names === undefined
        ? Promise.reject(new Error(`no names at ${path}`))
        : Promise.resolve(names)
    },
    chunkCounts(include) {
      const counts = new Map<string, number>()
      const visit = (spec: Spec, path: string) => {
        if (spec.kind === 'array') {
          if (include(path)) {
            counts.set(
              path,
              spec.shape.reduce(
                (product, size, axis) =>
                  product * Math.ceil(size / (spec.chunks?.[axis] ?? size)),
                1,
              ),
            )
          }

          return
        }

        for (const [name, child] of Object.entries(spec.children)) {
          visit(child, path === '' ? name : `${path}/${name}`)
        }
      }

      visit(root, '')
      return Promise.resolve(counts)
    },
  }
}

const ZARR_WALK: AnnDataWalk = {
  kind: 'zarr',
  metadata: 'consolidated',
  listing: null,
  nodes: 10,
  open: { requests: 3, bytes: 4_096 },
  extra: null,
}

let rules: AnnDataReaderRules

beforeAll(async () => {
  rules = await annDataReaderRules()
})

async function analyze(
  root: Spec,
  options: {
    readonly backend?: AnnDataBackend
    readonly walk?: AnnDataWalk
    readonly coordinateKey?: string
    readonly unlisted?: readonly string[]
    readonly strings?: Readonly<Record<string, readonly string[]>>
    readonly probe?: (path: string, shape: readonly number[]) => Promise<string | null>
  } = {},
): Promise<ReadonlyMap<string, AnnDataDiagnosticRow>> {
  const rows = await analyzeAnnDataSchema({
    backend: options.backend ?? { kind: 'zarr', zarrFormat: 2 },
    tree: treeOf(root, options),
    rules,
    coordinateKey: options.coordinateKey,
    walk: options.walk ?? ZARR_WALK,
  })

  return new Map(rows.map((row) => [row.id, row]))
}

describe('the reader rules the analysis states', () => {
  it('come from the reader', () => {
    expect(rules).toMatchObject({
      coordinateKeys: expect.arrayContaining(['X_spatial', 'spatial', 'X_umap']),
      treePaths: [
        'X',
        'obs',
        'var',
        'obsm',
        'uns/spatial',
        'uns/spatialdata_attrs',
        'uns/*_colors',
      ],
      fileMaxBytes: 300 * MIB,
      rangeMinFileBytes: 64 * MIB,
      rangeMatrixMaxBytes: 300 * MIB,
      denseCellProfileMaxBytes: 256 * MIB,
    })
    expect(rules.isEmbedding('X_umap', [10, 2], 10)).toBe(true)
    expect(rules.isEmbedding('X_umap', [9, 2], 10)).toBe(false)
    expect(rules.isEmbedding('counts', [10, 2], 10)).toBe(false)
    expect(rules.dataTypeByteSize('float32')).toBe(4)
  })
})

describe('the expression matrix', () => {
  // The hindlimb atlas: 125,955 cells x 12,963 genes, written by `write_zarr`
  // with chunks of every cell by 10 genes, so one cell's genes are in all
  // 1,297 chunks: 6.1 GiB.
  it('warns when one cell is in more dense chunk bytes than the viewer reads', async () => {
    const rows = await analyze(
      table({
        obs: 125_955,
        vars: 12_963,
        x: array([125_955, 12_963], {
          chunks: [125_955, 10],
          attrs: { 'encoding-type': 'array' },
        }),
      }),
    )

    expect(rows.get('anndata-matrix')).toMatchObject({
      status: 'warning',
      required: true,
      message: expect.stringContaining(
        "/X is dense (array), 125,955 × 12,963, float32, in chunks of 125,955 cells × 10 genes (chunked by gene). One cell's profile would read 1,297 chunks holding 6.1 GiB of values, over the 256 MiB limit, so the viewer refuses selected-cell profiles and ROI gene statistics for it.",
      ),
    })
    expect(rows.get('anndata-matrix')?.message).toContain('chunks=(1000, adata.n_vars)')
  })

  it('passes a dense Zarr matrix chunked by cell', async () => {
    const rows = await analyze(
      table({
        obs: 125_955,
        vars: 12_963,
        x: array([125_955, 12_963], {
          chunks: [1_000, 12_963],
          attrs: { 'encoding-type': 'array' },
        }),
      }),
    )

    // Each chunk holds every gene of 1,000 cells, so one cell is in one chunk.
    expect(rows.get('anndata-matrix')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        "in chunks of 1,000 cells × 12,963 genes; one cell's profile reads 1 chunk (49.4 MiB), within the 256 MiB limit.",
      ),
    })
  })

  it('counts the bytes as the reader does: at the limit is within it', async () => {
    // One chunk of 8,192 cells x 8,192 genes of float32 is exactly 256 MiB.
    const rows = await analyze(
      table({
        obs: 8_192,
        vars: 8_192,
        x: array([8_192, 8_192], { chunks: [8_192, 8_192] }),
      }),
    )
    const over = await analyze(
      table({
        obs: 8_193,
        vars: 8_192,
        x: array([8_193, 8_192], { chunks: [8_193, 8_192] }),
      }),
    )

    expect(rows.get('anndata-matrix')?.status).toBe('pass')
    expect(over.get('anndata-matrix')?.status).toBe('warning')
  })

  it('describes a sparse matrix with its stored values', async () => {
    const rows = await analyze(table({ obs: 100, vars: 50, x: csr(100, 50, 1_000) }))

    expect(rows.get('anndata-matrix')).toMatchObject({
      status: 'pass',
      message:
        '/X is CSR sparse (csr_matrix), 100 × 50, float32, 1,000 stored values (20.0 % of the matrix). It is read in slices per request (7.8 KiB decoded).',
    })
  })

  it('warns that a CSC matrix read in slices cannot give a cell its genes', async () => {
    const rows = await analyze(
      table({ obs: 100, vars: 50, x: csr(100, 50, 1_000, 'csc_matrix') }),
    )

    expect(rows.get('anndata-matrix')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'selected-cell profiles and ROI gene statistics need every gene of a cell, which a CSC matrix read in slices cannot give',
      ),
    })
  })

  it('reads a CSC .h5ad whole unless the file and matrix are over the limits', async () => {
    const small = await analyze(
      table({ obs: 100, vars: 50, x: csr(100, 50, 1_000, 'csc_matrix') }),
      { backend: { kind: 'h5ad', fileBytes: 100 * MIB } },
    )
    // 80 million stored values of float32 and int32 indices: 610 MiB.
    const big = table({
      obs: 1_000_000,
      vars: 20_000,
      x: csr(1_000_000, 20_000, 80_000_000, 'csc_matrix'),
    })
    const lazy = await analyze(big, { backend: { kind: 'h5ad', fileBytes: 400 * MIB } })
    // Under the file limit it is read whole whatever its size.
    const whole = await analyze(big, { backend: { kind: 'h5ad', fileBytes: 250 * MIB } })

    expect(small.get('anndata-matrix')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining('It is read whole at load'),
    })
    expect(lazy.get('anndata-matrix')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'It is read in slices per request (610.4 MiB decoded)',
      ),
    })
    expect(whole.get('anndata-matrix')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining('It is read whole at load (610.4 MiB decoded)'),
    })
  })

  it('says a small file is downloaded whole', async () => {
    const rows = await analyze(table(), {
      backend: { kind: 'h5ad', fileBytes: 10 * MIB },
    })

    expect(rows.get('anndata-matrix')?.message).toContain(
      'The file is downloaded whole, being no more than 64 MiB.',
    )
  })

  it('fails for a matrix the viewer cannot read', async () => {
    const missing = await analyze(table({ x: null }))
    const noShape = await analyze(
      table({
        x: group({
          data: array([3]),
          indices: array([3]),
          indptr: array([7]),
        }),
      }),
    )
    const legacy = await analyze(
      table({ x: group({}, { h5sparse_format: 'csr', h5sparse_shape: [6, 4] }) }),
    )
    const noPointers = await analyze(
      table({
        x: group({ data: array([3]), indices: array([3]) }, { shape: [6, 4] }),
      }),
    )
    const badPointers = await analyze(
      table({
        x: group(
          { data: array([3]), indices: array([3]), indptr: array([5]) },
          { 'encoding-type': 'csr_matrix', shape: [6, 4] },
        ),
      }),
    )
    const cube = await analyze(table({ x: array([6, 4, 2]) }))

    expect(missing.get('anndata-matrix')).toMatchObject({
      status: 'fail',
      required: true,
      message: '/X is missing.',
    })
    expect(noShape.get('anndata-matrix')?.message).toBe(
      '/X is a group with no shape attribute, which the viewer needs to read a sparse matrix.',
    )
    expect(legacy.get('anndata-matrix')?.message).toContain(
      'legacy h5sparse layout (h5sparse_format csr)',
    )
    expect(noPointers.get('anndata-matrix')?.message).toBe(
      '/X/indptr is missing, so the matrix cannot be read.',
    )
    expect(badPointers.get('anndata-matrix')?.message).toBe(
      '/X/indptr has 5 entries, but a CSR matrix of 6 rows and 4 columns needs 7.',
    )
    expect(cube.get('anndata-matrix')?.message).toBe(
      '/X is a 3-dimensional array, not a matrix.',
    )
  })

  it('reads a sparse group with no encoding-type as CSR, and says so', async () => {
    const rows = await analyze(
      table({
        x: group(
          {
            data: array([3]),
            indices: array([3]),
            indptr: array([7]),
          },
          { shape: [6, 4] },
        ),
      }),
    )

    expect(rows.get('anndata-matrix')?.message).toContain(
      '/X is CSR sparse, 6 × 4, float32, 3 stored values (12.5 % of the matrix) (no encoding-type, so read as CSR).',
    )
  })

  it('reports an HDF5 dataset whose element type is not read by its size', async () => {
    const rows = await analyze(
      table({ x: array([6, 4], { dtype: null, itemSize: 2 }) }),
      {
        backend: { kind: 'h5ad', fileBytes: null },
      },
    )

    expect(rows.get('anndata-matrix')?.message).toContain('dense, 6 × 4, 2-byte values')
  })

  // An HDF5 tree has no element types, so the first value is read for one.
  it('reads the first value of an HDF5 matrix for its element type', async () => {
    const probe = vi.fn(async () => 'int32')
    const dense = await analyze(table({ x: array([6, 4], { dtype: null }) }), {
      backend: { kind: 'h5ad', fileBytes: null },
      probe,
    })
    const sparse = await analyze(
      table({
        x: group(
          {
            data: array([12], { dtype: null }),
            indices: array([12], { dtype: null }),
            indptr: array([7], { dtype: null }),
          },
          { 'encoding-type': 'csr_matrix', shape: [6, 4] },
        ),
      }),
      { backend: { kind: 'h5ad', fileBytes: null }, probe },
    )

    expect(probe.mock.calls).toEqual([
      ['X', [6, 4]],
      ['X/data', [12]],
    ])
    expect(dense.get('anndata-matrix')?.message).toContain('/X is dense, 6 × 4, int32.')
    expect(sparse.get('anndata-matrix')?.message).toContain(
      '/X is CSR sparse (csr_matrix), 6 × 4, int32, 12 stored values',
    )
  })

  it('does not read a chunk of a dense matrix the viewer slices per request', async () => {
    const probe = vi.fn(async () => 'float32')
    // 400 MiB of float32 in one HDF5 dataset, whose chunks are not known.
    const rows = await analyze(
      table({
        obs: 10_000,
        vars: 10_000,
        x: array([10_000, 10_000], { dtype: null, itemSize: 4 }),
      }),
      { backend: { kind: 'h5ad', fileBytes: 500 * MIB }, probe },
    )

    expect(probe).not.toHaveBeenCalled()
    expect(rows.get('anndata-matrix')?.message).toContain(
      'dense, 10,000 × 10,000, 4-byte values',
    )
  })

  it('warns when the first value of a matrix cannot be read', async () => {
    const rows = await analyze(table({ x: array([6, 4], { dtype: null }) }), {
      backend: { kind: 'h5ad', fileBytes: null },
      probe: () => Promise.reject(new Error('Filter not available')),
    })

    expect(rows.get('anndata-matrix')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'Its first values could not be read: Filter not available.',
      ),
    })
  })
})

describe('the obs and var counts', () => {
  it('fails when /X is not observations × variables', async () => {
    const rows = await analyze(table({ obs: 6, vars: 4, x: array([7, 4]) }))

    expect(rows.get('anndata-dimensions')).toMatchObject({
      status: 'fail',
      required: true,
      message:
        '/X is 7 × 4 but /obs has 6 rows and /var has 4 rows; the viewer refuses a matrix whose shape is not observations × variables.',
    })
  })

  it('counts rows and columns, and finds a nullable index', async () => {
    const nullable = group(
      {
        values: array([6], { dtype: 'v2:object', itemSize: 8 }),
        mask: array([6], { dtype: 'bool', itemSize: 1 }),
      },
      { 'encoding-type': 'nullable-string-array' },
    )
    const obs = group(
      { _index: nullable, a: array([6]), b: array([6]) },
      { _index: '_index', 'column-order': ['a', 'b'] },
    )
    const rows = await analyze(table({ obsFrame: obs }))

    expect(rows.get('anndata-dimensions')).toMatchObject({
      status: 'pass',
      message:
        '/obs has 6 rows and 2 columns (index _index); /var has 4 rows and 0 columns (index _index); both match /X (6 × 4).',
    })
  })

  it('finds the index the reader finds', async () => {
    const withCellId = group(
      { cell_id: array([6], { dtype: 'v2:object' }), a: array([6]) },
      { 'encoding-type': 'dataframe' },
    )
    const rows = await analyze(table({ obsFrame: withCellId }))

    // No `_index` attribute: cell_id is found, and the unlisted column counts.
    expect(rows.get('anndata-dimensions')?.message).toContain(
      '/obs has 6 rows and 1 column (index cell_id)',
    )
  })

  it('fails when a dataframe has no index', async () => {
    const rows = await analyze(table({ varFrame: group({ gene: array([4]) }) }))

    expect(rows.get('anndata-dimensions')).toMatchObject({
      status: 'fail',
      message: '/var dataframe does not expose a readable index column.',
    })
    // The viewer's coordinates still read the obs index.
    expect(rows.get('anndata-coordinates')?.status).toBe('pass')
  })

  it('fails when obs is missing', async () => {
    const rows = await analyze(table({ obsFrame: null }))

    expect(rows.get('anndata-dimensions')?.message).toBe(
      '/obs is missing, so the table has no observations.',
    )
    expect(rows.get('anndata-coordinates')?.status).toBe('fail')
  })
})

describe('the obs and var names', () => {
  it('reads a small index and says when the names are unique', async () => {
    const rows = await analyze(table(), {
      strings: {
        'obs/_index': ['a', 'b', 'c', 'd', 'e', 'f'],
        'var/_index': ['g', 'h', 'i', 'j'],
      },
    })

    expect(rows.get('anndata-index')).toMatchObject({
      status: 'pass',
      required: false,
      message: 'obs: 6 names, all unique; var: 4 names, all unique.',
    })
  })

  it('warns about names the viewer renames', async () => {
    const rows = await analyze(table(), {
      strings: {
        'obs/_index': ['a', 'b', 'a', 'a', ' ', 'f'],
        'var/_index': ['g', 'g', 'i', 'j'],
      },
    })

    expect(rows.get('anndata-index')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'obs: of 6 names, 2 repeat an earlier name and 1 are empty; var: of 4 names, 1 repeat an earlier name.',
      ),
    })
    expect(rows.get('anndata-index')?.message).toContain(
      'so the IDs it shows differ from the file',
    )
  })

  // The reader's `uniqueNames` trims a name, and gives an empty one a fallback
  // that can collide with a name the file has.
  it('counts repeats as the reader renames them', () => {
    expect(indexProblems(['a', ' a', 'b'], 'obs')).toEqual({ repeated: 1, empty: 0 })
    expect(indexProblems(['obs-1', '', 'c'], 'obs')).toEqual({ repeated: 1, empty: 1 })
    expect(indexProblems(['x', 'y'], 'var')).toEqual({ repeated: 0, empty: 0 })
  })

  it('does not read an index of many rows, and says so', async () => {
    const rows = await analyze(
      table({
        obs: ANNDATA_INDEX_CHECK_MAX_ROWS + 1,
        vars: 4,
        x: array([ANNDATA_INDEX_CHECK_MAX_ROWS + 1, 4]),
      }),
      { strings: { 'var/_index': ['g', 'h', 'i', 'j'] } },
    )

    expect(rows.get('anndata-index')).toMatchObject({
      status: 'pass',
      message:
        'obs: not checked, as 20,001 names is over the 20,000 read here; var: 4 names, all unique.',
    })
  })

  it('says when the names could not be read', async () => {
    const rows = await analyze(table(), {
      strings: { 'var/_index': ['g', 'h', 'i', 'j'] },
    })

    expect(rows.get('anndata-index')).toMatchObject({
      status: 'pass',
      message: 'obs: not checked (no names at obs/_index); var: 4 names, all unique.',
    })
  })
})

describe('raw and layers', () => {
  it('says when there is neither', async () => {
    const rows = await analyze(table())

    expect(rows.get('anndata-raw')?.message).toBe('No /raw/X.')
    expect(rows.get('anndata-layers')?.message).toBe('No layers.')
  })

  it('reports raw with its own var count', async () => {
    const rows = await analyze(
      table({
        extra: {
          raw: group({
            X: csr(6, 20, 30),
            var: dataframe(20),
          }),
        },
      }),
    )

    expect(rows.get('anndata-raw')).toMatchObject({
      status: 'pass',
      message:
        '/raw/X is CSR sparse (csr_matrix), 6 × 20, float32. Its var count is 20, against 4 in /var.',
    })
  })

  it('warns when raw does not fit the table, or its genes', async () => {
    const rows = await analyze(
      table({
        extra: { raw: group({ X: csr(5, 20, 30), var: dataframe(19) }) },
      }),
    )
    const noVar = await analyze(table({ extra: { raw: group({ X: csr(6, 20, 30) }) } }))
    const sameGenes = await analyze(
      table({ extra: { raw: group({ X: array([6, 4]) }) } }),
    )

    expect(rows.get('anndata-raw')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'it has 5 rows but the table has 6 observations, so the viewer cannot read it; /raw/var has 19 rows but /raw/X has 20 columns',
      ),
    })
    expect(noVar.get('anndata-raw')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        "there is no readable /raw/var to name its 20 columns, and the table's 4 gene names do not fit",
      ),
    })
    // Without /raw/var the table's own gene names name raw's columns.
    expect(sameGenes.get('anndata-raw')?.status).toBe('pass')
  })

  it('lists each layer, and leaves out what is not a matrix', async () => {
    const rows = await analyze(
      table({
        extra: {
          layers: group({
            counts: csr(6, 4, 12),
            lognorm: array([6, 4]),
            weights: array([4]),
          }),
        },
      }),
    )

    expect(rows.get('anndata-layers')).toMatchObject({
      status: 'pass',
      message:
        '2 layers: counts (CSR sparse, 6 × 4, float32), lognorm (dense, 6 × 4, float32).',
    })
  })

  it('warns about a layer that is not the table’s shape', async () => {
    const rows = await analyze(
      table({
        extra: { layers: group({ counts: csr(6, 5, 12), lognorm: array([6, 4]) }) },
      }),
    )

    expect(rows.get('anndata-layers')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'layer "counts" is 6 × 5, not 6 × 4, so the viewer cannot read it.',
      ),
    })
  })

  it('names the first layers of many', async () => {
    const layers = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [`l${index}`, array([6, 4])]),
    )
    const rows = await analyze(table({ extra: { layers: group(layers) } }))

    expect(rows.get('anndata-layers')?.message).toMatch(
      /^12 layers: l0 \(dense, 6 × 4, float32\).*l9 \(dense, 6 × 4, float32\), and 2 more\.$/,
    )
  })

  it('does not claim there are no layers when the host cannot list them', async () => {
    const rows = await analyze(table(), { unlisted: ['layers'] })

    expect(rows.get('anndata-layers')?.message).toBe(
      'Not checked: a store without consolidated metadata names its layers only in a folder listing, and this host has none.',
    )
  })
})

describe('the spatial coordinates', () => {
  it('places cells by the first coordinate key the table has', async () => {
    const rows = await analyze(
      table({
        obsm: {
          X_umap: array([6, 2]),
          spatial: array([6, 3], { dtype: 'float64' }),
          X_pca: array([6, 50]),
        },
      }),
    )

    expect(rows.get('anndata-coordinates')).toMatchObject({
      status: 'pass',
      required: true,
      message:
        'Cells are placed by /obsm/spatial (6 × 3, float64). Its third column is read as depth (z) unless it is constant. Other embeddings: X_umap (6 × 2, float32), X_pca (6 × 50, float32).',
    })
  })

  it('says cells are placed by an embedding when there is no spatial matrix', async () => {
    const rows = await analyze(
      table({ obsm: { X_pca: array([6, 50]), X_umap: array([6, 2]) } }),
    )

    expect(rows.get('anndata-coordinates')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        'There is no obsm spatial or X_spatial, so cells are placed by /obsm/X_umap (6 × 2, float32), an embedding rather than tissue coordinates.',
      ),
    })
  })

  it('fails when no matrix can place the cells', async () => {
    const rows = await analyze(
      table({
        obsm: { counts: array([6, 3]), X_umap: array([5, 2]), spatial: array([6]) },
      }),
    )

    expect(rows.get('anndata-coordinates')).toMatchObject({
      status: 'fail',
      required: true,
      message: expect.stringContaining(
        'The viewer needs a 2D coordinate matrix with 6 rows at one of /obsm/X_spatial, /obsm/spatial',
      ),
    })
    // A matrix named like an embedding but with another row count is skipped,
    // which is why the viewer finds none: it says so.
    expect(rows.get('anndata-coordinates')?.message).toContain(
      'Skipped for their shape (an embedding needs 6 rows and at least 2 columns): X_umap (5 × 2, float32), spatial (6, float32).',
    )
  })

  it('follows the key a dataset manifest names', async () => {
    const rows = await analyze(
      table({ obsm: { spatial: array([6, 2]), centroids: array([6, 3]) } }),
      { coordinateKey: 'centroids' },
    )

    expect(rows.get('anndata-coordinates')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        'Cells are placed by /obsm/centroids (6 × 3, float32), the key the dataset manifest names. Its third column is read as depth (z) unless it is constant. Other obsm matrices: spatial (6 × 2, float32).',
      ),
    })
  })

  it('fails when the manifest names a key the table cannot use', async () => {
    const missing = await analyze(table(), { coordinateKey: 'xy' })
    const wrongRows = await analyze(table({ obsm: { xy: array([5, 2]) } }), {
      coordinateKey: 'xy',
    })

    expect(missing.get('anndata-coordinates')).toMatchObject({
      status: 'fail',
      message: expect.stringContaining(
        'The dataset manifest names /obsm/xy as the coordinates, but there is no matrix there. obsm holds spatial (6 × 2, float64).',
      ),
    })
    expect(wrongRows.get('anndata-coordinates')?.message).toBe(
      'The dataset manifest names /obsm/xy as the coordinates, but it is 5 × 2; it needs 6 rows (one per observation) and at least 2 columns.',
    )
  })

  it('says when the host could not list obsm', async () => {
    const rows = await analyze(table(), { unlisted: ['obsm'] })

    expect(rows.get('anndata-coordinates')?.message).toContain(
      'The host has no folder listing, so only the obsm names the viewer looks for',
    )
  })
})

describe('the Visium layout', () => {
  function visium(libraries: Record<string, Spec>): Record<string, Spec> {
    return { uns: group({ spatial: group(libraries) }) }
  }

  const scalefactors = group({
    tissue_hires_scalef: array([], { dtype: 'float64' }),
    tissue_lowres_scalef: array([], { dtype: 'float64' }),
    spot_diameter_fullres: array([], { dtype: 'float64' }),
  })
  const images = group({
    hires: array([20, 20, 3], { dtype: 'uint8', itemSize: 1 }),
    lowres: array([10, 10, 3], { dtype: 'uint8', itemSize: 1 }),
  })

  it('has no row for a table without uns/spatial', async () => {
    const rows = await analyze(table())

    expect(rows.has('anndata-visium')).toBe(false)
  })

  it('describes the libraries, their images and scale factors', async () => {
    const rows = await analyze(
      table({
        extra: {
          ...visium({ slide1: group({ scalefactors, images }) }),
          obs: dataframe(6, ['in_tissue', 'array_row', 'array_col']),
        },
      }),
    )

    expect(rows.get('anndata-visium')).toMatchObject({
      status: 'pass',
      required: false,
      message: expect.stringContaining(
        '1 library. slide1: images hires (20 × 20 × 3), lowres (10 × 10 × 3); scale factors tissue_hires_scalef, tissue_lowres_scalef, spot_diameter_fullres. obs has in_tissue, array_row, array_col.',
      ),
    })
    expect(rows.get('anndata-visium')?.message).toContain(
      'else fitted to the array_row and array_col lattice',
    )
  })

  it('warns about an image the viewer cannot place', async () => {
    const rows = await analyze(
      table({
        extra: visium({
          slide1: group({
            scalefactors: group({ tissue_lowres_scalef: array([]) }),
            images,
          }),
        }),
      }),
    )

    expect(rows.get('anndata-visium')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'slide1: the hires image has no tissue_hires_scalef, so it is not drawn.',
      ),
    })
  })

  it('warns when several libraries have no column to tell their spots apart', async () => {
    const rows = await analyze(
      table({
        extra: visium({
          a: group({ scalefactors, images }),
          b: group({ scalefactors, images }),
        }),
      }),
    )

    expect(rows.get('anndata-visium')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        '2 libraries but no obs column named library_id, library, sample',
      ),
    })
  })

  it('warns when the coordinates are not the spatial ones', async () => {
    const rows = await analyze(
      table({
        obsm: { X_umap: array([6, 2]) },
        extra: visium({ slide1: group({ scalefactors, images }) }),
      }),
    )

    expect(rows.get('anndata-visium')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        "the viewer reads uns/spatial only for coordinates in obsm spatial or X_spatial, and this table's come from X_umap",
      ),
    })
  })

  it('passes a uns/spatial that holds no library', async () => {
    const rows = await analyze(table({ extra: visium({ note: group({}) }) }))

    expect(rows.get('anndata-visium')).toMatchObject({
      status: 'pass',
      message:
        'uns/spatial has no library with scalefactors or images, so the table is not placed as Visium.',
    })
  })

  it('does not say there are no libraries when the host cannot list them', async () => {
    const rows = await analyze(table({ extra: visium({}) }), {
      unlisted: ['uns/spatial'],
    })

    expect(rows.get('anndata-visium')?.message).toBe(
      'Not checked: the libraries under uns/spatial are named only by a folder listing, and this host has none.',
    )
  })
})

describe('the schema', () => {
  it('names the encoding and where it was read', async () => {
    const rows = await analyze(table(), { backend: { kind: 'icechunk' } })

    expect(rows.get('anndata-schema')).toMatchObject({
      status: 'pass',
      message:
        'Icechunk repository (Zarr v3), root encoding-type anndata, encoding-version 0.1.0.',
    })
  })

  it('accepts a root with no encoding-type, as anndata before 0.8 wrote it', async () => {
    const rows = await analyze(table({ rootAttrs: {} }), {
      backend: { kind: 'h5ad', fileBytes: null },
    })

    expect(rows.get('anndata-schema')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        'H5AD file with no root encoding-type, as anndata before 0.8 wrote it',
      ),
    })
  })

  it('warns about a root that is encoded as something else', async () => {
    const rows = await analyze(table({ rootAttrs: { 'encoding-type': 'raw' } }))

    expect(rows.get('anndata-schema')).toMatchObject({
      status: 'warning',
      message: expect.stringContaining(
        'whose root encoding-type is "raw", not "anndata"',
      ),
    })
  })

  it('reports a check that could not run as not checked, not as a failure', async () => {
    const tree = treeOf(table())
    const rows = await analyzeAnnDataSchema({
      backend: { kind: 'zarr', zarrFormat: 2 },
      tree: {
        ...tree,
        node: (path) =>
          path === 'raw/X'
            ? Promise.reject(new Error('the metadata is unreadable'))
            : tree.node(path),
      },
      rules,
      walk: ZARR_WALK,
    })
    const raw = rows.find((row) => row.id === 'anndata-raw')

    expect(raw).toMatchObject({
      status: 'warning',
      required: false,
      message: 'Not checked: the metadata is unreadable',
    })
    expect(rows.find((row) => row.id === 'anndata-matrix')?.status).toBe('pass')
  })

  it('lets an abort through', async () => {
    const tree = treeOf(table())
    const aborted = analyzeAnnDataSchema({
      backend: { kind: 'zarr', zarrFormat: 2 },
      tree: {
        ...tree,
        node: () =>
          Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
      },
      rules,
      walk: ZARR_WALK,
    })

    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('the open walk', () => {
  const h5Backend: AnnDataBackend = { kind: 'h5ad', fileBytes: 226 * MIB }
  const h5Walk = (open: { requests: number; bytes: number } | null): AnnDataWalk => ({
    kind: 'h5ad',
    groups: 13,
    datasets: 24,
    open,
    extra: { requests: 4, bytes: 300 * 1024 },
  })

  // The 226 MB Visium heart: 23 requests for everything it reads.
  it('passes a walk like the ones measured', async () => {
    const rows = await analyze(table(), {
      backend: h5Backend,
      walk: h5Walk({ requests: 17, bytes: 4.1 * MIB }),
    })

    expect(rows.get('anndata-walk')).toMatchObject({
      status: 'pass',
      required: false,
      message:
        'Walked 13 groups and 24 datasets (X, obs, var, obsm, uns/spatial, uns/spatialdata_attrs, uns/*_colors) in 17 range requests (4.1 MiB) of a 226 MiB file. Looking for layers and raw took 4 more requests (300 KiB).',
    })
  })

  it('warns above the request or byte threshold', async () => {
    const manyRequests = await analyze(table(), {
      backend: h5Backend,
      walk: h5Walk({ requests: H5AD_WALK_WARN_REQUESTS + 1, bytes: MIB }),
    })
    const manyBytes = await analyze(table(), {
      backend: h5Backend,
      walk: h5Walk({ requests: 10, bytes: H5AD_WALK_WARN_BYTES + 1 }),
    })
    const atRequests = await analyze(table(), {
      backend: h5Backend,
      walk: h5Walk({ requests: H5AD_WALK_WARN_REQUESTS, bytes: H5AD_WALK_WARN_BYTES }),
    })

    for (const rows of [manyRequests, manyBytes]) {
      expect(rows.get('anndata-walk')).toMatchObject({
        status: 'warning',
        message: expect.stringContaining(
          'That is over the 50 requests or 32 MiB a walk takes in the files measured (14 to 23 requests)',
        ),
      })
    }

    expect(atRequests.get('anndata-walk')?.status).toBe('pass')
  })

  it('says what a range read of a file the viewer downloads would take', async () => {
    const rows = await analyze(table(), {
      backend: { kind: 'h5ad', fileBytes: 48 * MIB },
      walk: h5Walk({ requests: 14, bytes: 3 * MIB }),
    })

    expect(rows.get('anndata-walk')?.message).toContain(
      'The viewer downloads a file of up to 64 MiB whole, so this is what reading it by range would take.',
    )
  })

  it('says a file read in the first request needed no walk', async () => {
    const rows = await analyze(table(), {
      backend: { kind: 'h5ad', fileBytes: 49_208 },
      walk: h5Walk(null),
    })

    expect(rows.get('anndata-walk')?.message).toBe(
      'Walked 13 groups and 24 datasets (X, obs, var, obsm, uns/spatial, uns/spatialdata_attrs, uns/*_colors), with the whole file (48.1 KiB) read in the first request.',
    )
  })

  it('says a Zarr store was opened from consolidated metadata, and how much it then reads', async () => {
    const rows = await analyze(
      table({
        obs: 100,
        x: array([100, 4]),
        obsm: { spatial: array([100, 2], { dtype: 'float64' }) },
        extra: { uns: group({}) },
      }),
    )

    expect(rows.get('anndata-walk')).toMatchObject({
      status: 'pass',
      message:
        'Opened from consolidated metadata: 10 groups and arrays in 3 requests (4 KiB), with no request for the nodes themselves. Opening then reads about 4 arrays (4 chunks) of obs, var, /obsm/spatial, /X/indptr and the Visium scale factors.',
    })
  })

  it('counts the chunks of the arrays an open reads', async () => {
    const columns = Array.from({ length: 30 }, (_, index) => `c${index}`)
    const obs = group(
      Object.fromEntries([
        ['_index', array([1_000], { chunks: [100] })],
        ...columns.map((name) => [name, array([1_000], { chunks: [500] })] as const),
      ]),
      { _index: '_index', 'column-order': columns },
    )
    const rows = await analyze(
      table({
        obs: 1_000,
        obsFrame: obs,
        x: array([1_000, 4]),
        obsm: { spatial: array([1_000, 2], { dtype: 'float64', chunks: [250, 2] }) },
      }),
    )

    // 31 obs arrays: the index in 10 chunks, 30 columns in 2 each; and
    // /obsm/spatial in 4.
    expect(rows.get('anndata-walk')?.message).toContain(
      'Opening then reads about 33 arrays (75 chunks)',
    )
  })

  it('warns when the open makes more requests than the limit', async () => {
    const walked: AnnDataWalk = {
      kind: 'zarr',
      metadata: 'walked',
      listing: 'S3 listing',
      nodes: 400,
      open: { requests: ANNDATA_OPEN_WARN_REQUESTS - 4, bytes: 2 * MIB },
      extra: { requests: 20, bytes: 1_000 },
    }
    const within = await analyze(table({ obs: 1_000, x: array([1_000, 4]) }), {
      walk: walked,
    })
    // The limit's requests alone, and the 4 chunks the open reads.
    const over = await analyze(table({ obs: 1_000, x: array([1_000, 4]) }), {
      walk: { ...walked, open: { requests: ANNDATA_OPEN_WARN_REQUESTS, bytes: 2 * MIB } },
    })

    // 496 requests and the 4 chunks the open reads are the limit, not over it.
    expect(within.get('anndata-walk')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        'No consolidated metadata, so the store was walked: 400 groups and arrays in 496 requests (2 MiB), with obsm and uns/spatial named by the S3 listing.',
      ),
    })
    expect(over.get('anndata-walk')?.status).toBe('warning')
    expect(over.get('anndata-walk')?.message).toContain(
      'That is about 504 requests, over 500 (the 110-node hindlimb store took about 230 and opened in 1.2 to 1.8 s)',
    )
    expect(over.get('anndata-walk')?.message).toContain(
      'Consolidated metadata would replace the metadata requests with one.',
    )
    expect(over.get('anndata-walk')?.message).toContain(
      'Looking for layers and raw took 20 more requests.',
    )
  })

  it('passes a small walked store, naming the names it probed for when there is no listing', async () => {
    const rows = await analyze(table(), {
      walk: {
        kind: 'zarr',
        metadata: 'walked',
        listing: null,
        nodes: 25,
        open: { requests: 68, bytes: 6_650 },
        extra: null,
      },
    })

    expect(rows.get('anndata-walk')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        'the store was walked: 25 groups and arrays in 68 requests (6.5 KiB), with no folder listing, so only the obsm names the viewer looks for',
      ),
    })
  })

  it('counts an Icechunk open by the manifests and chunks of the arrays it reads', async () => {
    const rows = await analyze(table(), {
      backend: { kind: 'icechunk' },
      walk: { kind: 'icechunk', nodes: 20 },
    })

    expect(rows.get('anndata-walk')).toMatchObject({
      status: 'pass',
      message: expect.stringContaining(
        "The repository's snapshot lists 20 groups and arrays, so the walk makes no metadata requests.",
      ),
    })
    expect(rows.get('anndata-walk')?.message).toContain(
      'each array through a chunk manifest',
    )
  })
})
