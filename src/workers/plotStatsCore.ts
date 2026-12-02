import { PlotStatsStore } from '../features/plots/plotStats'
import type { PlotStatsWorkerRequest, PlotStatsWorkerResponse } from './plotStatsMessages'

// Handles one plot worker's messages against a store of its own.
export function plotStatsHandler(
  respond: (response: PlotStatsWorkerResponse, transfer?: Transferable[]) => void,
  store = new PlotStatsStore(),
): (request: PlotStatsWorkerRequest) => void {
  const respondTo = (
    request: Exclude<PlotStatsWorkerRequest, { readonly type: 'rows' | 'gene' }>,
  ) => {
    switch (request.type) {
      case 'groups':
        respond({
          type: 'groups',
          id: request.id,
          summary: store.setGroups(request.groups),
        })
        return
      case 'stats':
        respond({ type: 'stats', id: request.id, result: store.stats(request.genes) })
        return
      case 'scatter': {
        const outcome = store.scatter(request.request)
        respond(
          { type: 'scatter', id: request.id, outcome },
          outcome.kind === 'result'
            ? [outcome.result.counts.buffer, outcome.result.colours.buffer]
            : [],
        )
        return
      }
      case 'gate':
        respond({ type: 'gate', id: request.id, outcome: store.gate(request.request) })
        return
      case 'gate-cells':
        respond({
          type: 'gate-cells',
          id: request.id,
          outcome: store.gateCellIds(request.request),
        })
    }
  }

  return (request) => {
    switch (request.type) {
      case 'rows':
        store.setRows(request.rowIds)
        return
      case 'gene':
        store.addGene(request.values)
        return
      case 'groups':
      case 'stats':
      case 'scatter':
      case 'gate':
      case 'gate-cells':
        try {
          respondTo(request)
        } catch (cause) {
          respond({
            type: 'error',
            id: request.id,
            error: cause instanceof Error ? cause.message : String(cause),
          })
        }
    }
  }
}
