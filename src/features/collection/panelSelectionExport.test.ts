import { describe, expect, it } from 'vitest'
import type { CellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import type { DatasetCell } from '../../datasets/spatialDataset'
import {
  panelSelectionCellsFile,
  panelSelectionGeoJsonFile,
  type PanelSelectionExportInput,
} from './panelSelectionExport'

const CELLS: DatasetCell[] = [
  {
    id: 'c1' as CellId,
    position: { x: micrometers(12), y: micrometers(30) },
  } as DatasetCell,
  {
    id: 'c2' as CellId,
    position: { x: micrometers(14), y: micrometers(31) },
  } as DatasetCell,
]

const INPUT: PanelSelectionExportInput = {
  url: 'https://example.test/runs/SPCOX_04.h5ad?X-Amz-Signature=secret',
  label: 'Section 04',
  selection: {
    kind: 'box',
    bbox: {
      minX: micrometers(10),
      minY: micrometers(20),
      maxX: micrometers(40),
      maxY: micrometers(50),
    },
  },
  cells: CELLS,
  hitCellLimit: false,
  unitLabel: 'µm',
}

describe('panel selection exports', () => {
  it('exports the cells as CSV in µm, named after the section’s dataset and panel', () => {
    const file = panelSelectionCellsFile(INPUT)

    expect(file.fileName).toBe('spcox-04-selection-in-section-04-cells.csv')
    expect(file.mimeType).toBe('text/csv;charset=utf-8')
    expect(file.text.split('\n').slice(0, 3)).toEqual([
      'cell_id,x_centroid_um,y_centroid_um',
      'c1,12,30',
      'c2,14,31',
    ])
  })

  it('names no unit for a section whose lengths have none', () => {
    expect(
      panelSelectionCellsFile({ ...INPUT, unitLabel: 'units' }).text.split('\n')[0],
    ).toBe('cell_id,x_centroid,y_centroid')
  })

  it('exports the selection as GeoJSON in the section’s coordinates, without a signature', () => {
    const file = panelSelectionGeoJsonFile(INPUT, new Date('2026-12-11T12:00:00Z'))
    const collection = JSON.parse(file.text) as {
      readonly bbox: readonly number[]
      readonly features: readonly { readonly properties: Record<string, unknown> }[]
    }

    expect(file.fileName).toBe('spcox-04-selection-in-section-04-roi.geojson')
    expect(file.mimeType).toBe('application/geo+json;charset=utf-8')
    expect(collection.bbox).toEqual([10, 20, 40, 50])
    expect(collection.features[0]?.properties).toMatchObject({
      coordinate_unit: 'micrometer',
      roi_name: 'Selection in Section 04',
      exported_at: '2026-12-11T12:00:00.000Z',
      dataset_url: 'https://example.test/runs/SPCOX_04.h5ad',
      selected_cell_count: 2,
      hit_cell_limit: false,
    })
  })
})
