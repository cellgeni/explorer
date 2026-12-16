/// <reference lib="webworker" />

import * as ort from 'onnxruntime-web/wasm'
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import ortModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url'
import { defaultModelStore } from '../segmentation/modelStore'
import { STARDIST_MODEL } from '../segmentation/stardistSettings'
import { stardistHandler } from './stardistCore'
import type { StardistWorkerRequest, StardistWorkerResponse } from './stardistMessages'

// StarDist on ONNX Runtime Web's WebAssembly backend (plan 46, D5): its
// files ship with the build, and it runs on several threads only where the
// page is cross-origin isolated.

const workerScope = self as DedicatedWorkerGlobalScope

ort.env.wasm.wasmPaths = { wasm: ortWasmUrl, mjs: ortModuleUrl }
ort.env.wasm.numThreads = workerScope.crossOriginIsolated
  ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1))
  : 1

const handle = stardistHandler(
  (response: StardistWorkerResponse, transfer: Transferable[] = []) => {
    workerScope.postMessage(response, transfer)
  },
  {
    store: defaultModelStore(),
    runtime: {
      createSession: async (model) => {
        const session = await ort.InferenceSession.create(new Uint8Array(model), {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        })

        return {
          run: async (tile, height, width) => {
            const output = await session.run({
              [STARDIST_MODEL.input]: new ort.Tensor('float32', tile, [
                1,
                height,
                width,
                1,
              ]),
            })
            const prob = output.prob?.data
            const dist = output.dist?.data

            if (!(prob instanceof Float32Array) || !(dist instanceof Float32Array)) {
              throw new Error('The StarDist model gave no prob and dist outputs.')
            }

            return { prob, dist }
          },
        }
      },
    },
  },
)

workerScope.onmessage = (event: MessageEvent<StardistWorkerRequest>) => {
  void handle(event.data)
}
