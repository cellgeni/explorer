import { geneValuesRowIdAt, type GeneValues, type GeneValuesRowIds } from './geneValues'

// A matrix's rows joined to the overview's by cell ID, and a gene's stored
// values placed on the overview's rows: for the Python console's
// `cells.gene` (plan 29) and Cell Query's gene columns (plan 35), which
// joins them in its worker.

export interface GeneRowJoin {
  // Each matrix row's overview row, or -1 for a cell not on the overview.
  readonly overviewRowByMatrixRow: Int32Array
  // Each overview row before any values: 0 for a cell the matrix lists, NaN
  // for one it does not.
  readonly empty: Float32Array
}

// The matrix's rows joined to the overview's by cell ID. An ID listed twice
// joins its first row on each side.
export function joinGeneRowsToOverview(
  rowIds: GeneValuesRowIds,
  overviewIds: readonly string[],
): GeneRowJoin {
  const overviewRowById = new Map<string, number>()

  overviewIds.forEach((id, row) => {
    if (!overviewRowById.has(id)) overviewRowById.set(id, row)
  })

  const { count, idAt } = geneValuesRowIdAt(rowIds)
  const overviewRowByMatrixRow = new Int32Array(count)
  const empty = new Float32Array(overviewIds.length).fill(Number.NaN)

  for (let row = 0; row < count; row += 1) {
    const overviewRow = overviewRowById.get(idAt(row)) ?? -1

    // A later matrix row for the same cell is left out.
    if (overviewRow >= 0 && empty[overviewRow] === 0) {
      overviewRowByMatrixRow[row] = -1
      continue
    }

    overviewRowByMatrixRow[row] = overviewRow
    if (overviewRow >= 0) empty[overviewRow] = 0
  }

  return { overviewRowByMatrixRow, empty }
}

// A gene's stored values placed on the overview's rows.
export function overviewGeneValues(
  join: GeneRowJoin,
  column: Pick<GeneValues, 'rows' | 'values'>,
): Float32Array {
  const values = join.empty.slice()
  const { overviewRowByMatrixRow } = join

  column.rows.forEach((row, index) => {
    const overviewRow = overviewRowByMatrixRow[row] ?? -1
    if (overviewRow >= 0) values[overviewRow] = column.values[index] ?? 0
  })

  return values
}
