import type { CellsOverviewColumns } from '../data/hyparquetCells'
import type { WorkerErrorFields } from './workerError'

// A cells overview worker reads one cells.parquet overview and exits: it
// fetches and decodes the columns with hyparquet and sends them back as
// `CellsOverviewColumns`.

export interface CellsOverviewWorkerRequest {
  readonly url: string
  readonly includeCellIds: boolean
  readonly limit?: number
}

export type CellsOverviewWorkerAnswer =
  | { readonly ok: true; readonly columns: CellsOverviewColumns }
  | ({ readonly ok: false } & WorkerErrorFields)

export type CellsOverviewWorkerResponse =
  | CellsOverviewWorkerAnswer
  // Cells decoded so far, a few times a second, before the answer.
  | { readonly progress: true; readonly rowsRead: number; readonly rows: number }
