import { useMemo } from 'react'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import {
  countOverviewCellsInBbox,
  overviewCellIndexFor,
} from '../../rendering/overviewCellIndex'
import type { BoundaryElementsLoader } from '../app-shell/appDependencies'
import type { RunOutlineKind, RunSegmentation } from './segmentComparisonModel'

// The open Xenium or Atera run's own outlines, for matching a Segment Region
// preview with (plan 45, D21), read through the reads the view uses.

export interface RunSegmentationInput {
  // The run's address once it is ready; null for an image source, or while
  // a dataset loads.
  readonly datasetUrl: string | null
  // The run has nucleus outlines.
  readonly nuclei: boolean
  // The boundary limit.
  readonly limit: number
  // The run's cell centres, which count the cells in a region before its
  // outlines are read.
  readonly cells: readonly OverviewCellDatum[]
  readonly loadCells: BoundaryElementsLoader
  readonly loadNuclei: BoundaryElementsLoader
}

const CELLS: readonly RunOutlineKind[] = ['cells']
const CELLS_AND_NUCLEI: readonly RunOutlineKind[] = ['cells', 'nuclei']

export function useRunSegmentation({
  datasetUrl,
  nuclei,
  limit,
  cells,
  loadCells,
  loadNuclei,
}: RunSegmentationInput): RunSegmentation | null {
  return useMemo(() => {
    if (datasetUrl === null) return null

    return {
      kinds: nuclei ? CELLS_AND_NUCLEI : CELLS,
      limit,
      load: (kind, bbox, signal) => {
        const count = countOverviewCellsInBbox(overviewCellIndexFor(cells), bbox)

        if (count > limit) return Promise.resolve({ elements: [], overLimit: { count } })

        return (kind === 'cells' ? loadCells : loadNuclei)(datasetUrl, bbox, { signal })
      },
    }
  }, [cells, datasetUrl, limit, loadCells, loadNuclei, nuclei])
}
