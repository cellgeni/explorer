import type { RoiSelection } from '../../data/roiSelection'
import { MICROMETERS } from '../../data/units'
import type { DatasetCell } from '../../datasets/spatialDataset'
import { urlWithoutCredentials } from '../../utils/urlCredentials'
import { roiCellsToCsv, roiExportFileName, roiSelectionToGeoJson } from '../roi/roiModel'

// The files a panel's selection exports (plan 30), as the main view's
// Selection card exports its own: the cells inside as CSV and the selection
// as GeoJSON, in the section's own coordinates and unit, named after the
// section's dataset and the panel.

export interface PanelSelectionExportInput {
  readonly url: string
  readonly label: string
  // In the section's coordinates, as read.
  readonly selection: RoiSelection
  readonly cells: readonly DatasetCell[]
  readonly hitCellLimit: boolean
  // The section's length unit: µm, or "units" where its lengths have none.
  readonly unitLabel: string
}

export interface PanelExportFile {
  readonly fileName: string
  readonly text: string
  readonly mimeType: string
}

export function panelSelectionName(label: string): string {
  return `Selection in ${label}`
}

export function panelSelectionCellsFile(
  input: PanelSelectionExportInput,
): PanelExportFile {
  return {
    fileName: roiExportFileName(
      input.url,
      panelSelectionName(input.label),
      'cells',
      'csv',
    ),
    text: roiCellsToCsv(input.cells, { micrometres: input.unitLabel === MICROMETERS }),
    mimeType: 'text/csv;charset=utf-8',
  }
}

export function panelSelectionGeoJsonFile(
  input: PanelSelectionExportInput,
  exportedAt: Date = new Date(),
): PanelExportFile {
  const name = panelSelectionName(input.label)

  return {
    fileName: roiExportFileName(input.url, name, 'roi', 'geojson'),
    text: roiSelectionToGeoJson(
      input.selection,
      {
        roi_name: name,
        exported_at: exportedAt.toISOString(),
        // Without a presigned URL's signature, as the main view's export.
        dataset_url: urlWithoutCredentials(input.url).url,
        selected_cell_count: input.cells.length,
        hit_cell_limit: input.hitCellLimit,
      },
      { micrometres: input.unitLabel === MICROMETERS },
    ),
    mimeType: 'application/geo+json;charset=utf-8',
  }
}
