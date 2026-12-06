/// <reference lib="webworker" />

import * as zarr from 'zarrita'
import { scanPositions, scanValues, type ChunkDecoder } from './ateraScanCore'
import type {
  AteraScanArray,
  AteraScanRequest,
  AteraScanResponse,
} from './ateraScanMessages'

// Decodes and filters runs of Atera transcript chunks (ateraScanCore.ts).
// Workers never install the app's worker codecs, so zarrita's registry holds
// its own.

const workerScope = self as DedicatedWorkerGlobalScope
const decoders = new Map<string, Promise<ChunkDecoder | null>>()

workerScope.onmessage = (event: MessageEvent<AteraScanRequest>) => {
  void handle(event.data)
}

async function handle(request: AteraScanRequest): Promise<void> {
  try {
    const decode = await decoderFor(request.array)
    const bytes = new Uint8Array(request.bytes)

    if (request.kind === 'positions') {
      const positions = await scanPositions(
        bytes,
        request.entries,
        request.array,
        request.selection,
        decode,
      )
      post({ id: request.id, ok: true, kind: 'positions', ...positions }, [
        positions.rows.buffer,
        positions.x.buffer,
        positions.y.buffer,
        positions.z.buffer,
      ])
      return
    }

    const columns = await scanValues(
      bytes,
      request.entries,
      request.array,
      request.rows,
      decode,
    )
    post(
      { id: request.id, ok: true, kind: 'values', columns },
      columns.map((column) => column.buffer),
    )
  } catch (error) {
    post(
      {
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      [],
    )
  }
}

function decoderFor(array: AteraScanArray): Promise<ChunkDecoder | null> {
  const { compressor } = array

  if (compressor === null) return Promise.resolve(null)

  const key = JSON.stringify(compressor)
  let decoder = decoders.get(key)

  if (decoder === undefined) {
    const { id, ...configuration } = compressor
    const load = zarr.registry.get(id)

    if (load === undefined) {
      return Promise.reject(new Error(`The transcript scan has no ${id} codec.`))
    }

    // zarrita's own loaders return the codec class without a promise.
    decoder = Promise.resolve(load()).then((codec) => {
      const instance = codec.fromConfig(configuration, {
        data_type: 'uint8',
        shape: [],
        codecs: [],
      } as never)
      return (bytes: Uint8Array) => instance.decode(bytes) as Promise<Uint8Array>
    })
    decoders.set(key, decoder)
  }

  return decoder
}

function post(response: AteraScanResponse, transfer: Transferable[]): void {
  workerScope.postMessage(response, transfer)
}
