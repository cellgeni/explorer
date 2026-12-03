import { describe, expect, it, vi } from 'vitest'
import {
  isSpatialDataRootMetadata,
  openSpatialDataStore,
  readSpatialDataCatalog,
  selectSpatialDataView,
  SpatialDataConsolidatedMetadataError,
  type SpatialDataCatalog,
  type SpatialDataElement,
} from './spatialDataCatalog'
import { ICECHUNK_FIXTURE_ORIGIN, icechunkFixtureFetcher } from '../test/icechunkFixtures'

describe('SpatialData catalog', () => {
  it('reads a SpatialData store in an Icechunk repository', async () => {
    const { store, zarrFormat } = await openSpatialDataStore(
      `${ICECHUNK_FIXTURE_ORIGIN}/spatialdata.icechunk`,
      { fetcher: icechunkFixtureFetcher() },
    )
    const catalog = await readSpatialDataCatalog(store, zarrFormat)

    expect(zarrFormat).toBe(3)
    expect(catalog.elements.map((element) => `${element.kind}/${element.name}`)).toEqual([
      'images/image',
      'tables/table',
    ])
    expect(catalog.tables).toEqual([
      {
        name: 'table',
        path: 'tables/table',
        regions: ['image'],
        regionKey: 'region',
        instanceKey: 'cell_id',
      },
    ])
  })

  it('recognizes root attributes but not element attributes', () => {
    expect(isSpatialDataRootMetadata({ spatialdata_attrs: { version: '0.1' } })).toBe(
      true,
    )
    expect(
      isSpatialDataRootMetadata({
        zarr_format: 3,
        node_type: 'group',
        attributes: { spatialdata_attrs: { version: '0.2' } },
      }),
    ).toBe(true)
    expect(
      isSpatialDataRootMetadata({
        spatialdata_attrs: { version: '0.1' },
        multiscales: [],
      }),
    ).toBe(false)
    expect(isSpatialDataRootMetadata({ multiscales: [] })).toBe(false)
  })

  it('prefers the coordinate system holding table regions and an image', () => {
    const catalog = catalogFixture([
      element('images', 'hires', [
        ['global', { a: 10, e: 10 }],
        ['hires', {}],
      ]),
      element('images', 'full', [['global', {}]]),
      element('shapes', 'spots', [
        ['global', {}],
        ['hires', { a: 0.1, e: 0.1 }],
      ]),
      element('shapes', 'cell_boundaries', [['global', {}]]),
      element('points', 'transcripts', [['global', {}]]),
    ])
    const view = selectSpatialDataView(catalog)

    expect(view.coordinateSystem).toBe('global')
    expect(view.coordinateSystems).toEqual(['global', 'hires'])
    expect(view.image?.element.name).toBe('full')
    expect(view.table?.name).toBe('table')
    expect(view.regionShapes.map((entry) => entry.element.name)).toEqual(['spots'])
    expect(view.boundaryCandidates.map((entry) => entry.element.name)).toEqual([
      'cell_boundaries',
    ])
    // The points element is shown as transcripts.
    expect(view.points?.element.name).toBe('transcripts')
    expect(view.skippedElements.map((entry) => entry.name)).toEqual(['hires'])
  })

  it('shows the first points element placed in the coordinate system', () => {
    const catalog = catalogFixture([
      element('points', 'aligned', [['aligned', {}]]),
      element('points', 'transcripts', [['global', {}]]),
      element('points', 'z_transcripts', [['global', {}]]),
      element('shapes', 'spots', [['global', {}]]),
    ])

    const view = selectSpatialDataView(catalog)
    expect(view.points?.element.name).toBe('transcripts')
    expect(view.skippedElements.map((entry) => entry.name)).toEqual([
      'aligned',
      'z_transcripts',
    ])
    expect(
      selectSpatialDataView(catalog, { coordinateSystem: 'aligned' }).points?.element
        .name,
    ).toBe('aligned')
  })

  it('draws nucleus shapes that are not a region as the nucleus layer', () => {
    const catalog = catalogFixture([
      element('shapes', 'spots', [['global', {}]]),
      element('shapes', 'cell_boundaries', [['global', {}]]),
      element('shapes', 'nucleus_boundaries', [['global', {}]]),
      element('shapes', 'he_patches', [['global', {}]]),
    ])
    const view = selectSpatialDataView(catalog)

    expect(view.nucleusCandidates.map((entry) => entry.element.name)).toEqual([
      'nucleus_boundaries',
    ])
    expect(view.skippedElements.map((entry) => entry.name)).toEqual(['he_patches'])

    // A table that annotates the nuclei draws them as its cells instead.
    const nucleiTable = selectSpatialDataView({
      ...catalog,
      tables: [
        {
          name: 'table_nuclei',
          path: 'tables/table_nuclei',
          regions: ['nucleus_boundaries'],
        },
      ],
    })
    expect(nucleiTable.regionShapes.map((entry) => entry.element.name)).toEqual([
      'nucleus_boundaries',
    ])
    expect(nucleiTable.nucleusCandidates).toEqual([])
  })

  it('finds nucleus labels by their element name, when they are not a region', () => {
    const catalog = catalogFixture([
      element('shapes', 'spots', [['global', {}]]),
      element('labels', 'nucleus_labels', [['global', {}]]),
      element('labels', 'cell_labels', [['global', {}]]),
      element('labels', 'nuclei_mask', [['global', {}]]),
    ])
    const view = selectSpatialDataView(catalog)

    expect(view.nucleusLabelCandidates.map((entry) => entry.element.name)).toEqual([
      'nucleus_labels',
      'nuclei_mask',
    ])
    // The first is the nucleus layer; the others and the unnamed labels are
    // skipped.
    expect(view.skippedElements.map((entry) => entry.name)).toEqual([
      'cell_labels',
      'nuclei_mask',
    ])

    // Labels the table annotates are its cells, whatever they are named.
    const annotated = selectSpatialDataView({
      ...catalog,
      tables: [{ name: 'table', path: 'tables/table', regions: ['nucleus_labels'] }],
    })
    expect(annotated.regionLabels.map((entry) => entry.element.name)).toEqual([
      'nucleus_labels',
    ])
    expect(annotated.nucleusLabelCandidates.map((entry) => entry.element.name)).toEqual([
      'nuclei_mask',
    ])
  })

  it('offers shapes elements to place a labels table rows, and uses the chosen one in place of the labels', () => {
    // As in SE_ISS mouse.sdata: the table annotates labels, and polygons of
    // the same cells sit beside them.
    const catalog: SpatialDataCatalog = {
      ...catalogFixture([
        element('images', 'raw_image', [['global', {}]]),
        element('labels', 'cell_labels', [['global', {}]]),
        element('shapes', 'cell_shapes', [['global', {}]]),
        element('shapes', 'cell_shapes_expanded', [['global', {}]]),
        element('shapes', 'elsewhere', [['other', {}]]),
      ]),
      tables: [
        {
          name: 'table',
          path: 'tables/table',
          regions: ['cell_labels'],
          regionKey: 'region',
          instanceKey: 'instance_id',
        },
      ],
    }
    const names = (entries: readonly { readonly element: SpatialDataElement }[]) =>
      entries.map((entry) => entry.element.name)

    // Labels first.
    const labels = selectSpatialDataView(catalog)
    expect(names(labels.regionLabels)).toEqual(['cell_labels'])
    expect(names(labels.regionShapes)).toEqual([])
    expect(names(labels.annotatedLabels)).toEqual(['cell_labels'])
    // Shapes placed in another coordinate system are not offered.
    expect(names(labels.cellShapesCandidates)).toEqual([
      'cell_shapes',
      'cell_shapes_expanded',
    ])
    expect(labels.cellShapes).toBeUndefined()
    expect(labels.shapesForRegion.size).toBe(0)

    const shapes = selectSpatialDataView(catalog, { cellShapes: 'cell_shapes_expanded' })
    expect(names(shapes.regionShapes)).toEqual(['cell_shapes_expanded'])
    expect(shapes.regionLabels).toEqual([])
    expect(names(shapes.annotatedLabels)).toEqual(['cell_labels'])
    expect(shapes.cellShapes?.element.name).toBe('cell_shapes_expanded')
    expect(shapes.shapesForRegion).toEqual(
      new Map([['cell_labels', 'cell_shapes_expanded']]),
    )
    // The coordinate system is still chosen by the table's regions.
    expect(shapes.coordinateSystem).toBe('global')
    expect(shapes.skippedElements.map((entry) => entry.name)).toEqual([
      'cell_labels',
      'cell_shapes',
      'elsewhere',
    ])

    // A name that is not a candidate keeps the labels.
    for (const cellShapes of ['gone', 'elsewhere', 'cell_labels']) {
      expect(names(selectSpatialDataView(catalog, { cellShapes }).regionLabels)).toEqual([
        'cell_labels',
      ])
    }
  })

  it('offers no shapes in place of a table that annotates shapes', () => {
    const view = selectSpatialDataView(
      catalogFixture([
        element('shapes', 'spots', [['global', {}]]),
        element('shapes', 'cell_boundaries', [['global', {}]]),
      ]),
      { cellShapes: 'cell_boundaries' },
    )

    expect(view.cellShapesCandidates).toEqual([])
    expect(view.cellShapes).toBeUndefined()
    expect(view.regionShapes.map((entry) => entry.element.name)).toEqual(['spots'])
    expect(view.boundaryCandidates.map((entry) => entry.element.name)).toEqual([
      'cell_boundaries',
    ])
  })

  it('keeps nucleus shapes as the nucleus layer over nucleus labels', () => {
    const view = selectSpatialDataView(
      catalogFixture([
        element('shapes', 'spots', [['global', {}]]),
        element('shapes', 'nucleus_boundaries', [['global', {}]]),
        element('labels', 'nucleus_labels', [['global', {}]]),
      ]),
    )

    expect(view.nucleusCandidates.map((entry) => entry.element.name)).toEqual([
      'nucleus_boundaries',
    ])
    expect(view.skippedElements.map((entry) => entry.name)).toEqual(['nucleus_labels'])
  })

  it('keeps flipped, axis-swapped and rotated images, finest first, and skips ones that collapse', () => {
    const placedImage = (
      name: string,
      affine: { a: number; b: number; d: number; e: number },
    ): SpatialDataElement => ({
      kind: 'images',
      name,
      path: `images/${name}`,
      attrs: {},
      transforms: [{ coordinateSystem: 'global', affine: { ...affine, c: 0, f: 0 } }],
    })
    const catalog = catalogFixture([
      placedImage('he', { a: 0, b: 1.3, d: -1.3, e: 1e-6 }),
      placedImage('rotated', { a: 1.2, b: -0.9, d: 0.9, e: 1.2 }),
      placedImage('flat', { a: 1, b: 2, d: 2, e: 4 }),
      placedImage('morpho', { a: 1, b: 0, d: 0, e: 1 }),
      element('shapes', 'spots', [['global', {}]]),
    ])
    const view = selectSpatialDataView(catalog)

    // By pixel size: 1, 1.3, and the rotated image's 1.5.
    expect(view.images.map((entry) => entry.element.name)).toEqual([
      'morpho',
      'he',
      'rotated',
    ])
    // The negligible term of the swap is dropped, and the rotation is kept
    // whole.
    expect(view.images[1]?.affine).toEqual({ a: 0, b: 1.3, c: 0, d: -1.3, e: 0, f: 0 })
    expect(view.images[2]?.affine).toEqual({
      a: 1.2,
      b: -0.9,
      c: 0,
      d: 0.9,
      e: 1.2,
      f: 0,
    })
    expect(view.image?.element.name).toBe('morpho')
    // Images other than the one shown are listed as skipped, as is one whose
    // affine collapses the plane and cannot be placed.
    expect(view.skippedElements.map((entry) => entry.name)).toEqual([
      'he',
      'rotated',
      'flat',
    ])
    expect(selectSpatialDataView(catalog, { image: 'he' }).image?.element.name).toBe('he')
    expect(selectSpatialDataView(catalog, { image: 'rotated' }).image?.affine).toEqual({
      a: 1.2,
      b: -0.9,
      c: 0,
      d: 0.9,
      e: 1.2,
      f: 0,
    })
  })

  it('honours an explicit coordinate system', () => {
    const catalog = catalogFixture([
      element('images', 'hires', [['hires', {}]]),
      element('shapes', 'spots', [
        ['global', {}],
        ['hires', { a: 0.1, e: 0.1 }],
      ]),
    ])
    const view = selectSpatialDataView(catalog, { coordinateSystem: 'hires' })

    expect(view.coordinateSystem).toBe('hires')
    expect(view.image?.element.name).toBe('hires')
    expect(view.regionShapes[0]?.affine).toMatchObject({ a: 0.1, e: 0.1 })
  })

  it('opens Visium HD stores on the coarsest bins and honours an explicit table', () => {
    const bins = ['002', '008', '016']
    const catalog: SpatialDataCatalog = {
      zarrFormat: 3,
      nodes: [],
      elements: [
        ...bins.map((bin) =>
          element('shapes', `sample_square_${bin}um`, [['global', {}]]),
        ),
        ...bins.map((bin) => element('tables', `square_${bin}um`, [])),
      ],
      tables: bins.map((bin) => ({
        name: `square_${bin}um`,
        path: `tables/square_${bin}um`,
        regions: [`sample_square_${bin}um`],
      })),
    }
    const regions = (view: ReturnType<typeof selectSpatialDataView>) =>
      view.regionShapes.map((entry) => entry.element.name)

    const coarsest = selectSpatialDataView(catalog)
    expect(coarsest.table?.name).toBe('square_016um')
    expect(coarsest.tables.map((table) => table.name)).toEqual([
      'square_002um',
      'square_008um',
      'square_016um',
    ])
    expect(regions(coarsest)).toEqual(['sample_square_016um'])
    expect(
      coarsest.skippedElements.map((entry) => `${entry.kind}/${entry.name}`),
    ).toEqual([
      'shapes/sample_square_002um',
      'shapes/sample_square_008um',
      'tables/square_002um',
      'tables/square_008um',
    ])

    const chosen = selectSpatialDataView(catalog, { table: 'square_008um' })
    expect(chosen.table?.name).toBe('square_008um')
    expect(regions(chosen)).toEqual(['sample_square_008um'])

    // A table that is not in the store (an old link) falls back to the default.
    expect(selectSpatialDataView(catalog, { table: 'gone' }).table?.name).toBe(
      'square_016um',
    )
  })

  it('keeps the first table by name when no table holds Visium HD bins', () => {
    // As in the STHELAR stores; readSpatialDataCatalog sorts tables by name.
    const catalog: SpatialDataCatalog = {
      ...catalogFixture([element('shapes', 'cell_boundaries', [['global', {}]])]),
      tables: ['table_cells', 'table_nuclei', 'table_scvi'].map((name) => ({
        name,
        path: `tables/${name}`,
        regions: ['cell_boundaries'],
      })),
    }

    expect(selectSpatialDataView(catalog).table?.name).toBe('table_cells')
  })

  it('opens a store whose table has no placed element, under the default system', () => {
    // Only a table, or elements whose transforms cannot be read: the table
    // places its rows from obsm.
    const tableOnly = catalogFixture([])
    const unplaced = catalogFixture([element('shapes', 'spots', [])])

    for (const catalog of [tableOnly, unplaced]) {
      const view = selectSpatialDataView(catalog)

      expect(view).toMatchObject({
        coordinateSystem: 'global',
        coordinateSystems: [],
        table: { name: 'table' },
        regionShapes: [],
        regionLabels: [],
      })
    }

    expect(() => selectSpatialDataView({ ...tableOnly, tables: [] })).toThrow(
      'does not declare any coordinate systems',
    )
  })

  it('serves consolidated metadata without probing missing metadata keys', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input))

      if (url.pathname === '/store.zarr/zmetadata') {
        return Response.json({
          zarr_consolidated_format: 1,
          metadata: {
            '.zgroup': { zarr_format: 2 },
            '.zattrs': { spatialdata_attrs: { version: '0.1' } },
            'shapes/.zgroup': { zarr_format: 2 },
            'shapes/spots/.zgroup': { zarr_format: 2 },
            'shapes/spots/.zattrs': {
              coordinateTransformations: [
                {
                  type: 'identity',
                  input: { name: 'xy', axes: ['x', 'y'] },
                  output: { name: 'global' },
                },
              ],
            },
          },
        })
      }

      return new Response('Forbidden', { status: 403 })
    }) as unknown as typeof fetch
    const { store, zarrFormat } = await openSpatialDataStore(
      'https://example.test/store.zarr',
      { fetcher },
    )
    const catalog = await readSpatialDataCatalog(store, zarrFormat)

    expect(zarrFormat).toBe(2)
    expect(catalog.elements.map((entry) => entry.path)).toEqual(['shapes/spots'])
    expect(await store.get('/shapes/spots/geometry/.zattrs')).toBeUndefined()
    // Only the three consolidated-metadata layouts, probed in parallel.
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('reports stores without consolidated metadata', async () => {
    const fetcher = vi.fn(
      async () => new Response(null, { status: 404 }),
    ) as unknown as typeof fetch

    await expect(
      openSpatialDataStore('https://example.test/store.zarr', { fetcher }),
    ).rejects.toBeInstanceOf(SpatialDataConsolidatedMetadataError)
  })
})

function catalogFixture(elements: readonly SpatialDataElement[]): SpatialDataCatalog {
  return {
    zarrFormat: 2,
    nodes: [],
    elements,
    tables: [
      {
        name: 'table',
        path: 'tables/table',
        regions: ['spots'],
        regionKey: 'region',
        instanceKey: 'spot_id',
      },
    ],
  }
}

function element(
  kind: SpatialDataElement['kind'],
  name: string,
  transforms: readonly [string, { readonly a?: number; readonly e?: number }][],
): SpatialDataElement {
  return {
    kind,
    name,
    path: `${kind}/${name}`,
    attrs: {},
    transforms: transforms.map(([coordinateSystem, scale]) => ({
      coordinateSystem,
      affine: { a: scale.a ?? 1, b: 0, c: 0, d: 0, e: scale.e ?? 1, f: 0 },
    })),
  }
}
