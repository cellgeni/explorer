import { micrometers } from '../../data/coords'
import { roiSelectionContains } from '../../data/roiSelection'
import type { CellId } from '../../data/cellid'
import type { DatasetCell } from '../../datasets/spatialDataset'
import type { XeniumOverviewCells } from '../../datasets/xeniumDatasetReaders'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import {
  overviewCellIndexFor,
  overviewCellIndicesInBbox,
} from '../../rendering/overviewCellIndex'

// A Xenium overview is every row of cells.parquet in row order, so a cell's
// index is its row in the file and in the cell-feature matrix, as cell
// outlines assume too. Selections, the Magic Lens and the gene overlay take
// their cells from it, with the viewer's bucket index, rather than from
// DuckDB (B3): the cells readXeniumCellsInBbox reads, in its order. On 1.4M
// cells, 175 of 183 boxes gave DuckDB's list exactly; the rest differed only
// by cells exactly on an edge, where DuckDB-WASM binds a JavaScript number
// one unit in the last place off (R4 lead 1). A lasso is tested with
// roiSelectionContains, by the even-odd rule. Null for an overview without
// the file's cell IDs.
export function xeniumOverviewCells(
  cells: readonly OverviewCellDatum[],
): XeniumOverviewCells | null {
  // overviewCellsToLayerData names a cell without an ID by its index.
  if (cells[0]?.id === 'overview-cell-0') {
    return null
  }

  return {
    rowsInSelection: (selection, limit) =>
      overviewCellIndicesInBbox(overviewCellIndexFor(cells), selection.bbox, {
        limit,
        ...(selection.kind === 'lasso'
          ? {
              contains: (x: number, y: number) =>
                roiSelectionContains(selection, {
                  x: micrometers(x),
                  y: micrometers(y),
                }),
            }
          : {}),
      }),
    cellAtRow: (row) => overviewDatasetCell(cells[row], row),
  }
}

function overviewDatasetCell(
  cell: OverviewCellDatum | undefined,
  row: number,
): DatasetCell {
  return {
    id: (cell?.id ?? '') as CellId,
    position: {
      x: micrometers(cell?.position[0] ?? Number.NaN),
      // The overview draws y downwards as -y.
      y: micrometers(-(cell?.position[1] ?? Number.NaN)),
    },
    ...(cell?.transcriptCount === undefined
      ? {}
      : { transcriptCount: cell.transcriptCount }),
    ...(cell?.cellArea === undefined ? {} : { cellArea: cell.cellArea }),
    cellFeatureMatrixRow: row,
  }
}
