import { useEffect, useState } from 'react'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { PlotGate, PlotGateCount, PlotScatterResult } from './plotScatter'
import type { PlotScale } from './plotStats'
import { colourNumber, SCATTER_BINS, SCATTER_OTHER_COLOUR } from './scatterPlot'
import type { PlotsWorkflow } from './usePlotsWorkflow'

// Gene against gene (plan 35-D6 to D8): asks the Plots worker for the bins
// once the two genes and the groups are held, and for the gate's counts as
// the gate changes. Each answer is kept with what it was asked for, so one
// for genes, scale, classes or a gate since changed is never shown.

export interface ScatterPlotInput {
  readonly workflow: Pick<PlotsWorkflow, 'scatter' | 'gate' | 'reread'>
  readonly x: string | null
  readonly y: string | null
  readonly scale: PlotScale
  // The groups the session holds, once both genes are read for them; null
  // until then, or while the scatter is not shown.
  readonly groupsKey: string | null
  // Each class's colour, `#rrggbb`, in the groups' order.
  readonly classColours: readonly string[]
  readonly gate: PlotGate | null
  readonly appendDebugEvent: AppendDebugEvent
}

export interface ScatterPlotState {
  readonly result: PlotScatterResult | null
  readonly gateCount: PlotGateCount | null
  readonly error: string | null
}

interface Answer<T> {
  readonly key: string
  readonly value: T | null
  readonly error: string | null
}

export function useScatterPlot({
  workflow,
  x,
  y,
  scale,
  groupsKey,
  classColours,
  gate,
  appendDebugEvent,
}: ScatterPlotInput): ScatterPlotState {
  const coloursKey = classColours.join(',')
  const key =
    x === null || y === null || groupsKey === null
      ? null
      : [x, y, scale, groupsKey, coloursKey].join('\u0000')
  const gateKey =
    key === null || gate === null
      ? null
      : [key, gate.xMin, gate.xMax, gate.yMin, gate.yMax].map(String).join('\u0000')
  const [scatter, setScatter] = useState<Answer<PlotScatterResult> | null>(null)
  const [count, setCount] = useState<Answer<PlotGateCount> | null>(null)
  const { scatter: requestScatter, gate: requestGate, reread } = workflow

  useEffect(() => {
    if (key === null || x === null || y === null) return
    let current = true
    const startedAt = performance.now()
    requestScatter({
      x,
      y,
      scale,
      columns: SCATTER_BINS,
      rows: SCATTER_BINS,
      classColours: coloursKey === '' ? [] : coloursKey.split(',').map(colourNumber),
      otherColour: colourNumber(SCATTER_OTHER_COLOUR),
    }).then(
      (outcome) => {
        if (!current) return
        if (outcome.kind === 'missing') {
          reread(outcome.genes)
          return
        }
        setScatter({ key, value: outcome.result, error: null })
        appendDebugEvent(
          `Plots: ${y} against ${x}, ${outcome.result.cells.toLocaleString()} cells in ${Math.round(performance.now() - startedAt).toLocaleString()} ms`,
          { coalesceKey: 'plots-scatter' },
        )
      },
      (error: unknown) => {
        if (!current || isAbort(error)) return
        setScatter({ key, value: null, error: errorMessage(error) })
      },
    )
    return () => {
      current = false
    }
  }, [appendDebugEvent, coloursKey, key, requestScatter, reread, scale, x, y])

  useEffect(() => {
    if (gateKey === null || gate === null || x === null || y === null) return
    let current = true
    requestGate({ x, y, gate }).then(
      (outcome) => {
        if (!current) return
        if (outcome.kind === 'missing') {
          reread(outcome.genes)
          return
        }
        setCount({ key: gateKey, value: outcome.count, error: null })
      },
      (error: unknown) => {
        if (!current || isAbort(error)) return
        setCount({ key: gateKey, value: null, error: errorMessage(error) })
      },
    )
    return () => {
      current = false
    }
  }, [gate, gateKey, requestGate, reread, x, y])

  const currentScatter = scatter !== null && scatter.key === key ? scatter : null
  const currentCount = count !== null && count.key === gateKey ? count : null
  return {
    result: currentScatter?.value ?? null,
    gateCount: currentCount?.value ?? null,
    error: currentScatter?.error ?? currentCount?.error ?? null,
  }
}

function isAbort(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    error.name === 'AbortError'
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
