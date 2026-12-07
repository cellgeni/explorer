import { useEffect, useRef, useState } from 'react'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { DistinctColoring } from './distinctColors'
import { colourCellsApartInWorker, type ColourCellsApart } from './distinctColorsWorker'

// The Distinct colours of the overview's cells (plan 43): coloured in a worker
// while Cell color is Distinct, once for each set of cells. The colours are
// kept when another mode is chosen, so choosing Distinct again shows them at
// once; new cells, such as another dataset's, are coloured again. A run in
// flight stops when the cells change or another mode is chosen.

export type DistinctColorsState =
  | { readonly status: 'idle' }
  | { readonly status: 'colouring' }
  | { readonly status: 'ready'; readonly coloring: DistinctColoring }
  | { readonly status: 'error'; readonly message: string }

export interface DistinctCellColorsInput {
  readonly enabled: boolean
  readonly cells: readonly OverviewCellDatum[]
  readonly unitLabel: string
  readonly appendDebugEvent: AppendDebugEvent
  readonly colourCellsApart?: ColourCellsApart
}

type Outcome =
  | { readonly cells: readonly OverviewCellDatum[]; readonly coloring: DistinctColoring }
  | { readonly cells: readonly OverviewCellDatum[]; readonly message: string }

const IDLE: DistinctColorsState = { status: 'idle' }
const COLOURING: DistinctColorsState = { status: 'colouring' }

export function useDistinctCellColors({
  enabled,
  cells,
  unitLabel,
  appendDebugEvent,
  colourCellsApart = colourCellsApartInWorker,
}: DistinctCellColorsInput): DistinctColorsState {
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const latestRef = useRef({ unitLabel, appendDebugEvent, colourCellsApart })
  useEffect(() => {
    latestRef.current = { unitLabel, appendDebugEvent, colourCellsApart }
  })

  // A failure stands for its cells: the same cells fail the same way.
  const settledCells = outcome?.cells ?? null
  useEffect(() => {
    if (!enabled || cells.length === 0 || settledCells === cells) return

    const controller = new AbortController()
    const xs = new Float64Array(cells.length)
    const ys = new Float64Array(cells.length)
    cells.forEach((cell, row) => {
      xs[row] = cell.position[0]
      ys[row] = cell.position[1]
    })
    const startedAt = performance.now()
    latestRef.current.colourCellsApart({ xs, ys }, controller.signal).then(
      (coloring) => {
        if (controller.signal.aborted) return
        setOutcome({ cells, coloring })
        const { appendDebugEvent: log, unitLabel: unit } = latestRef.current
        const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)
        log(
          `Distinct colours: ${distinctColoringSummary(coloring, cells.length, unit)} (${seconds} s)`,
        )
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        const message = error instanceof Error ? error.message : String(error)
        setOutcome({ cells, message })
        latestRef.current.appendDebugEvent(`Distinct colours failed: ${message}`)
      },
    )

    return () => {
      controller.abort()
    }
  }, [cells, enabled, settledCells])

  if (!enabled || cells.length === 0) return IDLE
  if (outcome === null || outcome.cells !== cells) return COLOURING
  return 'coloring' in outcome
    ? { status: 'ready', coloring: outcome.coloring }
    : { status: 'error', message: outcome.message }
}

// The line under Cell color while it is Distinct: what the colours promise.
export function distinctColorsCopy(
  state: DistinctColorsState,
  unitLabel: string,
): string {
  switch (state.status) {
    case 'idle':
      return ''
    case 'colouring':
      return 'Finding each cell’s neighbours…'
    case 'error':
      return `Distinct colours failed: ${state.message}`
    case 'ready': {
      const { coloring } = state
      if (!Number.isFinite(coloring.radius)) {
        return 'Too few cells apart to tell neighbours.'
      }
      const radius = `${formatRadius(coloring.radius)} ${unitLabel}`
      if (coloring.overPairLimit) {
        return `Too many cells within ${radius} of each other to compare: neighbours may share colours.`
      }
      const crowded =
        coloring.crowded === 0
          ? ''
          : ` Where every colour is that near, ${coloring.crowded.toLocaleString()} ${coloring.crowded === 1 ? 'cell takes' : 'cells take'} the one farthest away.`
      return `Cells within ${radius} of each other have different colours.${crowded}`
    }
  }
}

// "1,414,155 cells; neighbours within 13.8 µm differ", and what was given up.
export function distinctColoringSummary(
  coloring: DistinctColoring,
  cellCount: number,
  unitLabel: string,
): string {
  const cells = `${cellCount.toLocaleString()} ${cellCount === 1 ? 'cell' : 'cells'}`
  if (!Number.isFinite(coloring.radius)) return `${cells}; too few apart to compare`
  const radius = `${formatRadius(coloring.radius)} ${unitLabel}`
  if (coloring.overPairLimit) {
    return `${cells}; over the neighbour pairs held within ${radius}, so neighbours may share colours`
  }
  const crowded =
    coloring.crowded === 0
      ? ''
      : `; ${coloring.crowded.toLocaleString()} crowded ${coloring.crowded === 1 ? 'cell takes' : 'cells take'} the colour farthest away`
  return `${cells}; neighbours within ${radius} differ${crowded}`
}

function formatRadius(radius: number): string {
  return radius >= 100 ? Math.round(radius).toLocaleString() : radius.toPrecision(3)
}
