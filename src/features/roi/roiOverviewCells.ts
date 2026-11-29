import { micrometers, type BBox } from '../../data/coords'
import { roiCellsWithin, type RoiCells } from '../../data/roiCells'
import type { CellId } from '../../data/cellid'
import type { DatasetCell } from '../../datasets/spatialDataset'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'

// The cells whose centres are inside `bbox`, edges included, in overview
// order, up to `limit`, marked as loadDatasetRoiCells marks them. A Xenium
// overview is every row of cells.parquet in row order, so these are the cells
// readXeniumCellsInBbox reads from the file, in its order, with an index as
// the cell-feature matrix row, without waiting for the file (R4 lead 1). On
// 1.4M cells, 175 of 183 boxes gave DuckDB's list exactly; the rest differed
// only by cells exactly on an edge, where DuckDB-WASM binds a JavaScript
// number one unit in the last place off. Null for an overview without the
// file's cell IDs.
export function overviewRoiCellsInBbox(
  cells: readonly OverviewCellDatum[],
  bbox: BBox,
  limit: number,
): RoiCells | null {
  const found: DatasetCell[] = []

  for (let index = 0; index < cells.length && found.length <= limit; index += 1) {
    const cell = cells[index]

    if (cell === undefined) {
      continue
    }

    const x = cell.position[0] ?? Number.NaN
    // The overview draws y downwards as -y.
    const y = -(cell.position[1] ?? Number.NaN)

    if (!(x >= bbox.minX && x <= bbox.maxX && y >= bbox.minY && y <= bbox.maxY)) {
      continue
    }

    // overviewCellsToLayerData names a cell without an ID by its index.
    if (cell.id === `overview-cell-${index.toString()}`) {
      return null
    }

    found.push({
      id: cell.id as CellId,
      position: { x: micrometers(x), y: micrometers(y) },
      ...(cell.transcriptCount === undefined
        ? {}
        : { transcriptCount: cell.transcriptCount }),
      ...(cell.cellArea === undefined ? {} : { cellArea: cell.cellArea }),
      cellFeatureMatrixRow: index,
    })
  }

  return roiCellsWithin(found, limit)
}
