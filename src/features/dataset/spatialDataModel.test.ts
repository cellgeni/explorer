import { describe, expect, it } from 'vitest'
import type { SpatialDataSummary } from '../../datasets/spatialDataDataset'
import {
  IDLE_SPATIALDATA_CONTROL_STATE,
  spatialDataControlLoading,
  spatialDataControlReady,
  spatialDataSelectionFromShareable,
  spatialDataSelectionToShareable,
  spatialDataViewLogLine,
} from './spatialDataModel'

const SUMMARY: SpatialDataSummary = {
  coordinateSystem: 'global',
  coordinateSystems: ['global', 'aligned'],
  image: 'morphology_focus',
  images: ['morphology_focus', 'he_image'],
  imageLayers: [
    { name: 'he_image', url: 'https://example.test/store.zarr/images/he_image' },
  ],
  table: 'table',
  tables: ['table', 'table_nuclei'],
  regions: ['cell_boundaries'],
  cellLabels: [],
  cellShapesOptions: [],
  boundaries: 'cell_boundaries',
  skippedElements: ['points'],
  units: { micrometersPerUnit: 0.2125, source: 'declared', detail: 'axes in micrometer' },
}

describe('spatialDataModel', () => {
  it('builds the ready state from the summary fields the controls show', () => {
    const selection = { coordinateSystem: 'global', micrometersPerUnit: 0.5 }

    expect(spatialDataControlReady(SUMMARY, selection)).toEqual({
      status: 'ready',
      table: 'table',
      tables: ['table', 'table_nuclei'],
      coordinateSystem: 'global',
      coordinateSystems: ['global', 'aligned'],
      image: 'morphology_focus',
      images: ['morphology_focus', 'he_image'],
      imageLayers: [
        { name: 'he_image', url: 'https://example.test/store.zarr/images/he_image' },
      ],
      cellLabels: [],
      cellShapesOptions: [],
      units: SUMMARY.units,
      selection,
    })
  })

  it('carries the labels a table annotates and the shapes that can place its cells', () => {
    expect(
      spatialDataControlReady(
        {
          ...SUMMARY,
          regions: ['cell_shapes_expanded'],
          cellLabels: ['cell_labels'],
          cellShapesOptions: ['cell_shapes', 'cell_shapes_expanded'],
          cellShapes: 'cell_shapes_expanded',
        },
        { cellShapes: 'cell_shapes_expanded' },
      ),
    ).toMatchObject({
      cellLabels: ['cell_labels'],
      cellShapesOptions: ['cell_shapes', 'cell_shapes_expanded'],
      cellShapes: 'cell_shapes_expanded',
    })
    expect(spatialDataControlReady(SUMMARY, {})).not.toHaveProperty('cellShapes')
  })

  it('leaves the image and table out when the summary has none', () => {
    const state = spatialDataControlReady(
      {
        coordinateSystem: 'global',
        coordinateSystems: ['global'],
        images: [],
        imageLayers: [],
        tables: [],
        regions: ['cell_boundaries'],
        cellLabels: [],
        cellShapesOptions: [],
        skippedElements: [],
        units: SUMMARY.units,
      },
      {},
    )

    expect(state).not.toHaveProperty('image')
    expect(state).not.toHaveProperty('table')
    expect(state).toMatchObject({ status: 'ready', images: [], tables: [] })
  })

  describe('the activity log line for the view', () => {
    it('names the coordinate system, image, table and what is not shown', () => {
      expect(spatialDataViewLogLine(SUMMARY)).toBe(
        'SpatialData view: coordinate system global; image morphology_focus; table table; not shown points',
      )
      expect(
        spatialDataViewLogLine({
          coordinateSystem: 'global',
          coordinateSystems: ['global'],
          images: [],
          imageLayers: [],
          tables: [],
          regions: [],
          cellLabels: [],
          cellShapesOptions: [],
          skippedElements: [],
          units: SUMMARY.units,
        }),
      ).toBe('SpatialData view: coordinate system global; image none; table none')
      expect(
        spatialDataViewLogLine({
          ...SUMMARY,
          cellShapes: 'cell_shapes_expanded',
          skippedElements: ['labels/cell_labels'],
        }),
      ).toBe(
        'SpatialData view: coordinate system global; image morphology_focus; table table; cells from shapes cell_shapes_expanded; not shown labels/cell_labels',
      )
    })

    it('says how far a rotated or sheared image is turned', () => {
      expect(
        spatialDataViewLogLine({
          ...SUMMARY,
          skippedElements: [],
          imageTurn: { rotationDegrees: 36.87, shearDegrees: 0.02, mirrored: false },
        }),
      ).toBe(
        'SpatialData view: coordinate system global; image morphology_focus (rotated 36.9° clockwise, drawn in place); table table',
      )
      expect(
        spatialDataViewLogLine({
          ...SUMMARY,
          skippedElements: [],
          imageTurn: { rotationDegrees: -10, shearDegrees: 4.5, mirrored: true },
        }),
      ).toContain(
        'image morphology_focus (rotated 10° counter-clockwise, sheared 4.5°, mirrored, drawn in place)',
      )
    })
  })

  it('marks a ready state as loading with the new selection', () => {
    const ready = spatialDataControlReady(SUMMARY, { coordinateSystem: 'global' })
    const loading = spatialDataControlLoading(ready, { coordinateSystem: 'aligned' })

    expect(loading).toEqual({
      ...ready,
      status: 'loading',
      selection: { coordinateSystem: 'aligned' },
    })
  })

  it('keeps the idle state idle while loading', () => {
    expect(
      spatialDataControlLoading(IDLE_SPATIALDATA_CONTROL_STATE, { image: 'he_image' }),
    ).toBe(IDLE_SPATIALDATA_CONTROL_STATE)
  })

  it('reads a selection from shareable fields, leaving out the unset ones', () => {
    expect(
      spatialDataSelectionFromShareable({
        spatialDataTable: 'table_nuclei',
        spatialDataCoordinateSystem: 'aligned',
        spatialDataImage: 'he_image',
        spatialDataMicrometersPerUnit: 0.5,
      }),
    ).toEqual({
      table: 'table_nuclei',
      coordinateSystem: 'aligned',
      image: 'he_image',
      micrometersPerUnit: 0.5,
    })

    const partial = spatialDataSelectionFromShareable({ spatialDataImage: 'he_image' })
    expect(partial).toEqual({ image: 'he_image' })
    expect(Object.keys(partial)).toEqual(['image'])
    expect(spatialDataSelectionFromShareable({})).toEqual({})
  })

  it('writes nothing to share for the idle state', () => {
    expect(spatialDataSelectionToShareable(IDLE_SPATIALDATA_CONTROL_STATE)).toEqual({})
  })

  it('shares only the selection, not the summary defaults', () => {
    const state = spatialDataControlReady(SUMMARY, { image: 'he_image' })

    expect(spatialDataSelectionToShareable(state)).toEqual({
      spatialDataImage: 'he_image',
    })
  })

  it.each([
    {},
    { spatialDataCoordinateSystem: 'aligned' },
    { spatialDataMicrometersPerUnit: 0 },
    { spatialDataTable: 'table_nuclei' },
    {
      spatialDataTable: 'table',
      spatialDataCoordinateSystem: 'global',
      spatialDataImage: 'morphology_focus',
      spatialDataMicrometersPerUnit: 1.5,
      spatialDataCellShapes: 'cell_shapes_expanded',
    },
  ])('round-trips shareable fields %o through a loading state', (shareable) => {
    const ready = spatialDataControlReady(SUMMARY, {})
    const loading = spatialDataControlLoading(
      ready,
      spatialDataSelectionFromShareable(shareable),
    )

    expect(spatialDataSelectionToShareable(loading)).toEqual(shareable)
  })
})
