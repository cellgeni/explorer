import type { VisiumHdBarcodeMapping } from '../datasets/visiumHdBarcodeMappings'
import type { VisiumHdBarcodeMappingRangesRequest } from '../datasets/visiumHdBarcodeMappings'
import type { VisiumHdSquareBarcodeColumns } from '../datasets/visiumHdBarcodes'
import type {
  VisiumHdBinSizeMicrometers,
  VisiumHdFileHead,
} from '../datasets/visiumHdDataset'
import type { VisiumHdTissuePositions } from '../datasets/visiumHdOverview'
import type { WorkerErrorFields } from './workerError'

// A Visium HD tables worker reads one table and exits: a tier's tissue
// positions, the bins' rows of barcode_mappings.parquet, or the 2 µm tier's
// filtered barcodes. Arrays of numbers are transferred back.

export type VisiumHdTablesWorkerRequest =
  | {
      readonly type: 'positions'
      readonly url: string
      readonly limit?: number
      readonly head?: VisiumHdFileHead
    }
  | {
      readonly type: 'mapping-ranges'
      readonly request: VisiumHdBarcodeMappingRangesRequest
    }
  | {
      readonly type: 'filtered-barcodes'
      readonly url: string
      readonly binSizeMicrometers: VisiumHdBinSizeMicrometers
      readonly maxBarcodeCount?: number
    }

export type VisiumHdTablesWorkerResponse =
  | { readonly type: 'positions'; readonly positions: VisiumHdTissuePositions }
  // Bins decoded so far, a few times a second, before the positions.
  | { readonly type: 'progress'; readonly rowsRead: number; readonly rows: number }
  | {
      readonly type: 'mappings'
      readonly mappings: readonly VisiumHdBarcodeMapping[]
    }
  | {
      readonly type: 'filtered-barcodes'
      readonly barcodes: VisiumHdSquareBarcodeColumns
    }
  | ({ readonly type: 'error' } & WorkerErrorFields)
