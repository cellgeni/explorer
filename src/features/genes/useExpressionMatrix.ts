import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { isAbortError } from '../../utils/abort'
import type { AppendDebugEvent } from '../app-shell/appRuntimeModel'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import {
  genePanelMatrixFailed,
  genePanelMatrixReady,
  genePanelMatrixStarted,
  type ExpressionMatrixGenes,
  type GenePanelState,
} from './geneControlsModel'

// The genes of an expression matrix of the dataset at `baseUrl`, by path.
export type ExpressionGenesLoader = (
  baseUrl: string,
  matrix: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<ExpressionMatrixGenes>

interface UseExpressionMatrixOptions {
  readonly appendDebugEvent: AppendDebugEvent
  readonly genePanelState: GenePanelState<StructuredLoadError>
  readonly loadExpressionGenes: ExpressionGenesLoader
  readonly setGenePanelState: Dispatch<
    SetStateAction<GenePanelState<StructuredLoadError>>
  >
  // Called when another matrix has been read and is about to be the one the
  // gene numbers come from, so what was read from the last one is dropped.
  readonly onMatrixChange: () => void
}

// Changes the matrix the gene colours, Plots and gene numbers are read from
// (a path as the table lists them). The matrix is opened and its genes read
// first, and the last one stays selected until then; one picked while another
// is read replaces it, and a new gene panel stops the read.
export function useExpressionMatrix({
  appendDebugEvent,
  genePanelState,
  loadExpressionGenes,
  setGenePanelState,
  onMatrixChange,
}: UseExpressionMatrixOptions): (matrix: string) => void {
  const readRef = useRef<AbortController | null>(null)
  const url = genePanelState.status === 'ready' ? genePanelState.url : null
  const selected =
    genePanelState.status === 'ready' ? genePanelState.matrices?.selected : undefined

  useEffect(
    () => () => {
      readRef.current?.abort()
      readRef.current = null
    },
    [url],
  )

  return useCallback(
    (matrix: string) => {
      if (url === null) {
        return
      }

      readRef.current?.abort()
      readRef.current = null
      setGenePanelState((current) => genePanelMatrixStarted(current, url, matrix))

      if (matrix === selected) {
        return
      }

      const read = new AbortController()
      readRef.current = read
      appendDebugEvent(`Reading expression matrix ${matrix}`)
      void loadExpressionGenes(url, matrix, { signal: read.signal })
        .then((genes) => {
          if (read.signal.aborted) return

          readRef.current = null
          onMatrixChange()
          setGenePanelState((current) =>
            genePanelMatrixReady(current, url, matrix, genes),
          )
          appendDebugEvent(
            `Expression matrix ${matrix}: ${genes.genes.length.toLocaleString()} genes`,
          )
        })
        .catch((error: unknown) => {
          if (read.signal.aborted || isAbortError(error)) return

          const message = error instanceof Error ? error.message : String(error)
          readRef.current = null
          setGenePanelState((current) =>
            genePanelMatrixFailed(
              current,
              url,
              matrix,
              `Could not read ${matrix}: ${message}`,
            ),
          )
          appendDebugEvent(`Expression matrix failed: ${matrix}: ${message}`)
        })
    },
    [
      appendDebugEvent,
      loadExpressionGenes,
      onMatrixChange,
      selected,
      setGenePanelState,
      url,
    ],
  )
}
