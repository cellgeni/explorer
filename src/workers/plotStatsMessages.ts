import type { GeneValues, GeneValuesRowIds } from '../data/geneValues'
import type {
  PlotGateCellsOutcome,
  PlotGateOutcome,
  PlotGroupsInput,
  PlotGroupsSummary,
  PlotScatterOutcome,
  PlotStatsResult,
} from '../features/plots/plotStats'
import type { PlotGateRequest, PlotScatterRequest } from '../features/plots/plotScatter'

// A plot worker holds one dataset's rows, the groups being plotted and the
// genes read (plan 22-D6). Messages are handled in order, so stats asked
// for after `groups` use those groups. Gene values are transferred.

export type PlotStatsWorkerRequest =
  | { readonly type: 'rows'; readonly rowIds: GeneValuesRowIds }
  | { readonly type: 'groups'; readonly id: number; readonly groups: PlotGroupsInput }
  | { readonly type: 'gene'; readonly values: GeneValues }
  | { readonly type: 'stats'; readonly id: number; readonly genes: readonly string[] }
  // Gene against gene and its gate (plan 35).
  | {
      readonly type: 'scatter'
      readonly id: number
      readonly request: PlotScatterRequest
    }
  | { readonly type: 'gate'; readonly id: number; readonly request: PlotGateRequest }
  | {
      readonly type: 'gate-cells'
      readonly id: number
      readonly request: PlotGateRequest
    }

export type PlotStatsWorkerResponse =
  | { readonly type: 'groups'; readonly id: number; readonly summary: PlotGroupsSummary }
  | { readonly type: 'stats'; readonly id: number; readonly result: PlotStatsResult }
  | {
      readonly type: 'scatter'
      readonly id: number
      readonly outcome: PlotScatterOutcome
    }
  | { readonly type: 'gate'; readonly id: number; readonly outcome: PlotGateOutcome }
  | {
      readonly type: 'gate-cells'
      readonly id: number
      readonly outcome: PlotGateCellsOutcome
    }
  | { readonly type: 'error'; readonly id: number; readonly error: string }
