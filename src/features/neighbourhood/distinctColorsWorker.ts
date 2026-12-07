import { runWorkerOnce, type OneShotWorker } from '../../workers/runWorkerOnce'
import type {
  DistinctColorsWorkerRequest,
  DistinctColorsWorkerResponse,
} from '../../workers/distinctColorsMessages'
import { distinctColoring, type DistinctColoring } from './distinctColors'
import type { CellPositions } from './neighbourSearch'

// Colours cells apart (plan 43) in a worker of its own, which exits once it
// has answered; an abort terminates it. A million cells take about a second.

export type DistinctColorsWorkerLike = OneShotWorker<
  DistinctColorsWorkerRequest,
  DistinctColorsWorkerResponse
>

export type ColourCellsApart = (
  positions: CellPositions,
  signal?: AbortSignal,
) => Promise<DistinctColoring>

// Colours on this thread where there is no Worker (Vitest's jsdom), and when
// the worker fails to run.
export function distinctColorsWorkerRunner(
  workerFactory: (() => DistinctColorsWorkerLike) | null = typeof Worker === 'undefined'
    ? null
    : createDefaultDistinctColorsWorker,
): ColourCellsApart {
  return (positions, signal) => {
    const onThisThread = () => Promise.resolve(distinctColoring(positions))
    return workerFactory === null
      ? onThisThread()
      : runWorkerOnce(
          workerFactory(),
          { type: 'colour', xs: positions.xs, ys: positions.ys },
          {
            signal,
            fallback: onThisThread,
            errorName: 'DistinctColorsWorkerError',
            onMessage: (response) =>
              response.type === 'done' ? { value: response.coloring } : response,
          },
        )
  }
}

export const colourCellsApartInWorker = distinctColorsWorkerRunner()

function createDefaultDistinctColorsWorker(): DistinctColorsWorkerLike {
  return new Worker(new URL('../../workers/distinctColors.worker.ts', import.meta.url), {
    type: 'module',
  })
}
