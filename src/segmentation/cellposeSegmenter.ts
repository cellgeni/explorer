import type { Cellpose } from 'cellpose-js'
import { CELLPOSE_SAM_MODEL, CELLPOSE_SAM_NECK_SCALE } from './cellposeSettings'
import { scaleFloat16Initializer } from './onnxInitializer'

// Cellpose-SAM through cellpose-js (plan 45, D2, D3, D9, D10): the model is
// downloaded once from its pinned URL, checked against its SHA-256 and kept
// in cellpose-js's IndexedDB cache; each run returns the network's flows for
// the app's worker to compute masks from. cellpose-js and ONNX Runtime are
// imported only when a run starts, so they stay out of the app's bundle.

export interface CellposeFlows {
  // dy, dx and cell probability planes at the input's size.
  readonly flows: Float32Array
  readonly width: number
  readonly height: number
  // Cellpose's default iterations for the run's diameter.
  readonly niter: number
  readonly tiles: number
  readonly totalMs: number
}

export interface CellposePredictOptions {
  // Cell diameter in input pixels; null for none (no resize).
  readonly diameter: number | null
  readonly signal?: AbortSignal
  readonly onDownload?: (loaded: number, total: number | null) => void
  readonly onTile?: (done: number, total: number) => void
  readonly onStatus?: (status: string) => void
  // The model could not be kept in this browser: it downloads again next
  // time.
  readonly onCacheError?: (message: string) => void
}

export interface CellposeSegmenter {
  // Why this browser cannot run the model, or null when it can.
  unsupportedReason(): string | null
  // Why WebGPU cannot run the model in a browser that offers it: no graphics
  // adapter (Firefox, or Chromium without a GPU); null when it has one. Asked
  // before the download is offered (a11y-ui review ISS-194).
  adapterProblem(): Promise<string | null>
  // Whether the model is kept in this browser, without reading it.
  isModelKept(): Promise<boolean>
  removeModel(): Promise<void>
  // Moves `input` (three interleaved inputs, already normalised) to the model.
  predictFlows(
    input: Float32Array,
    width: number,
    height: number,
    options: CellposePredictOptions,
  ): Promise<CellposeFlows>
  dispose(): void
}

export type CellposeSegmenterFactory = () => CellposeSegmenter

export function cellposeUnsupportedReason(
  scope: { readonly navigator?: object; readonly Float16Array?: unknown } = globalThis,
): string | null {
  if (scope.navigator === undefined || !('gpu' in scope.navigator)) {
    return 'Cellpose-SAM needs WebGPU, which this browser does not offer. Chrome, Edge and Safari 26 have it.'
  }

  if (scope.Float16Array === undefined) {
    return 'Cellpose-SAM needs Float16Array, which this browser does not offer. Chrome 135 and later, and Safari 26, have it.'
  }

  return null
}

const NO_ADAPTER =
  'Cellpose-SAM needs WebGPU, and this browser found no graphics adapter for it. Turn on hardware acceleration in its settings, or use Chrome, Edge or Safari 26 on a computer with a GPU.'

// A browser can offer WebGPU and still find no adapter, where the model would
// download and then fail (plan 45, D9).
export async function cellposeAdapterProblem(
  scope: { readonly navigator?: object } = globalThis,
): Promise<string | null> {
  const gpu = (
    scope.navigator as
      { readonly gpu?: { requestAdapter(): Promise<unknown> } } | undefined
  )?.gpu

  if (gpu === undefined) return null

  try {
    return (await gpu.requestAdapter()) === null ? NO_ADAPTER : null
  } catch (cause) {
    return `${NO_ADAPTER} (${cause instanceof Error ? cause.message : String(cause)})`
  }
}

// The model's bytes as the network runs them (CELLPOSE_SAM_NECK_SCALE).
export function prepareCellposeModel(bytes: ArrayBuffer): ArrayBuffer {
  const { initializer, dims, factor } = CELLPOSE_SAM_NECK_SCALE
  scaleFloat16Initializer(new Uint8Array(bytes), initializer, dims, factor)
  return bytes
}

export const createCellposeSegmenter: CellposeSegmenterFactory = () => {
  let model: Promise<Cellpose> | null = null

  const load = async (options: CellposePredictOptions): Promise<Cellpose> => {
    const { Cellpose } = await import('cellpose-js')
    return Cellpose.fromPretrained(CELLPOSE_SAM_MODEL.url, {
      sha256: CELLPOSE_SAM_MODEL.sha256,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      onProgress: (progress) => {
        options.onDownload?.(progress.loaded, progress.total)
      },
      onCacheError: (error) => {
        options.onCacheError?.(error instanceof Error ? error.message : String(error))
      },
      ...(options.onStatus === undefined ? {} : { onStatus: options.onStatus }),
      prepareModel: prepareCellposeModel,
    })
  }

  return {
    unsupportedReason: () => cellposeUnsupportedReason(),
    adapterProblem: () => cellposeAdapterProblem(),
    isModelKept: async () => {
      const { isModelCached } = await import('cellpose-js')
      return isModelCached(CELLPOSE_SAM_MODEL.url, { sha256: CELLPOSE_SAM_MODEL.sha256 })
    },
    removeModel: async () => {
      const { clearCachedModel } = await import('cellpose-js')
      const loaded = model
      model = null
      await loaded?.then((cellpose) => cellpose.dispose()).catch(() => undefined)
      await clearCachedModel(CELLPOSE_SAM_MODEL.url, {
        sha256: CELLPOSE_SAM_MODEL.sha256,
      })
    },
    predictFlows: async (input, width, height, options) => {
      const loading = model ?? load(options)
      model = loading

      let cellpose: Cellpose
      try {
        cellpose = await loading
      } catch (error) {
        // A failed or cancelled download is tried again next time.
        model = null
        throw error
      }

      const result = await cellpose.predictFlows(
        { data: input, width, height, channels: 3 },
        {
          normalize: false,
          transferInput: true,
          ...(options.diameter === null ? {} : { diameter: options.diameter }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.onTile === undefined ? {} : { onTileProgress: options.onTile }),
        },
      )

      return {
        flows: result.flows,
        width: result.width,
        height: result.height,
        niter: result.niter,
        tiles: result.tiles.length,
        totalMs: result.totalMs,
      }
    },
    dispose: () => {
      const loaded = model
      model = null
      void loaded?.then((cellpose) => cellpose.dispose()).catch(() => undefined)
    },
  }
}
