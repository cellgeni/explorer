import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import {
  genePanelLoadReady,
  type ExpressionMatrixGenes,
  type GenePanelState,
} from './geneControlsModel'
import { useExpressionMatrix, type ExpressionGenesLoader } from './useExpressionMatrix'

const URL = 'https://example.test/matrices.h5ad'
const MATRICES = ['/X', '/layers/counts', '/raw/X']

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function renderMatrix(loadExpressionGenes: ExpressionGenesLoader) {
  const appendDebugEvent = vi.fn()
  const onMatrixChange = vi.fn()
  const hook = renderHook(() => {
    const [genePanelState, setGenePanelState] = useState<
      GenePanelState<StructuredLoadError>
    >(genePanelLoadReady(URL, ['Actb', 'Gad1'], undefined, undefined, MATRICES))
    const change = useExpressionMatrix({
      appendDebugEvent,
      genePanelState,
      loadExpressionGenes,
      setGenePanelState,
      onMatrixChange,
    })
    return { change, genePanelState, setGenePanelState }
  })
  return { ...hook, appendDebugEvent, onMatrixChange }
}

describe('useExpressionMatrix', () => {
  it('selects a matrix once its genes are read, and only the last one picked', async () => {
    const reads = new Map<string, ReturnType<typeof deferred<ExpressionMatrixGenes>>>()
    const signals = new Map<string, AbortSignal | undefined>()
    const load = vi.fn<ExpressionGenesLoader>((_url, matrix, options) => {
      const read = deferred<ExpressionMatrixGenes>()
      reads.set(matrix, read)
      signals.set(matrix, options?.signal)
      return read.promise
    })
    const { result, onMatrixChange, appendDebugEvent } = renderMatrix(load)

    act(() => {
      result.current.change('/raw/X')
    })
    act(() => {
      result.current.change('/layers/counts')
    })

    expect(signals.get('/raw/X')?.aborted).toBe(true)
    // Until it is read the matrix in use, and its genes, stay.
    expect(result.current.genePanelState).toMatchObject({
      genes: ['Actb', 'Gad1'],
      matrices: { selected: '/X', pending: '/layers/counts' },
    })
    expect(onMatrixChange).not.toHaveBeenCalled()

    await act(async () => {
      reads.get('/raw/X')?.resolve({ genes: ['Sst'], aliases: new Map() })
      reads.get('/layers/counts')?.resolve({
        genes: ['Actb', 'Gad1'],
        aliases: new Map(),
      })
      await Promise.resolve()
    })

    expect(result.current.genePanelState).toMatchObject({
      genes: ['Actb', 'Gad1'],
      matrices: { selected: '/layers/counts' },
    })
    // What was read from the last matrix is dropped, once.
    expect(onMatrixChange).toHaveBeenCalledTimes(1)
    expect(appendDebugEvent).toHaveBeenCalledWith(
      'Expression matrix /layers/counts: 2 genes',
    )
  })

  it("lists raw/X's genes once it is selected", async () => {
    const { result } = renderMatrix(() =>
      Promise.resolve({ genes: ['Sst', 'Actb'], aliases: new Map() }),
    )

    await act(async () => {
      result.current.change('/raw/X')
      await Promise.resolve()
    })

    expect(result.current.genePanelState).toMatchObject({
      genes: ['Actb', 'Sst'],
      matrices: { selected: '/raw/X' },
    })
  })

  it('keeps the matrix in use when a read fails, and says why', async () => {
    const { result, appendDebugEvent, onMatrixChange } = renderMatrix(() =>
      Promise.reject(new Error('The table has no /raw/X.')),
    )

    await act(async () => {
      result.current.change('/raw/X')
      await Promise.resolve()
    })

    expect(result.current.genePanelState).toMatchObject({
      genes: ['Actb', 'Gad1'],
      matrices: {
        selected: '/X',
        error: 'Could not read /raw/X: The table has no /raw/X.',
      },
    })
    expect(result.current.genePanelState).not.toHaveProperty('matrices.pending')
    expect(onMatrixChange).not.toHaveBeenCalled()
    expect(appendDebugEvent).toHaveBeenCalledWith(
      'Expression matrix failed: /raw/X: The table has no /raw/X.',
    )
  })

  it('reads nothing when the matrix in use is picked, and drops a read under way', () => {
    let signal: AbortSignal | undefined
    const load = vi.fn<ExpressionGenesLoader>((_url, _matrix, options) => {
      signal = options?.signal
      return new Promise(() => undefined)
    })
    const { result } = renderMatrix(load)

    act(() => {
      result.current.change('/X')
    })
    expect(load).not.toHaveBeenCalled()

    act(() => {
      result.current.change('/raw/X')
    })
    act(() => {
      result.current.change('/X')
    })
    expect(signal?.aborted).toBe(true)
    expect(result.current.genePanelState).not.toHaveProperty('matrices.pending')
  })

  it('stops the read when another panel loads', () => {
    let signal: AbortSignal | undefined
    const { result } = renderMatrix((_url, _matrix, options) => {
      signal = options?.signal
      return new Promise(() => undefined)
    })

    act(() => {
      result.current.change('/raw/X')
    })
    act(() => {
      result.current.setGenePanelState({ status: 'loading', url: URL })
    })

    expect(signal?.aborted).toBe(true)
  })
})
