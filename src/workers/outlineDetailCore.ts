import { simplifiedOutlineRings, type OutlineRings } from '../rendering/outlineDetail'
import type {
  OutlineDetailWorkerRequest,
  OutlineDetailWorkerResponse,
} from './outlineDetailMessages'

// Handles one outline detail worker's messages: rings by key, kept until
// released.
export function outlineDetailHandler(
  respond: (response: OutlineDetailWorkerResponse, transfer: Transferable[]) => void,
): (request: OutlineDetailWorkerRequest) => void {
  const ringsByKey = new Map<number, OutlineRings>()

  return (request) => {
    switch (request.type) {
      case 'rings':
        ringsByKey.set(request.key, {
          positions: request.positions,
          startIndices: request.startIndices,
          ...(request.groups === undefined ? {} : { groups: request.groups }),
        })
        return
      case 'release':
        ringsByKey.delete(request.key)
        return
      case 'simplify': {
        const rings = ringsByKey.get(request.key)

        if (rings === undefined) {
          respond({ type: 'error', id: request.id, error: 'Outlines released.' }, [])
          return
        }

        try {
          const simplified = simplifiedOutlineRings(rings, request.tolerance)
          respond({ type: 'simplified', id: request.id, ...simplified }, [
            simplified.positions.buffer,
            simplified.startIndices.buffer,
            simplified.indices.buffer,
          ])
        } catch (cause) {
          respond(
            {
              type: 'error',
              id: request.id,
              error: cause instanceof Error ? cause.message : String(cause),
            },
            [],
          )
        }
      }
    }
  }
}
