/// <reference lib="webworker" />

import {
  buildInputs,
  KeptCandidates,
  KeptFlows,
  keptMasks,
  normaliseSamples,
  type KeptOutput,
} from './segmentationCore'
import type {
  PreviewOutlines,
  SegmentationWorkerRequest,
  SegmentationWorkerResponse,
} from './segmentationMessages'

const workerScope = self as DedicatedWorkerGlobalScope
const post = (response: SegmentationWorkerResponse, transfer: Transferable[] = []) => {
  workerScope.postMessage(response, transfer)
}

let kept: KeptOutput | null = null

function outlineBuffers(outlines: PreviewOutlines): Transferable[] {
  return [
    outlines.labels.buffer,
    outlines.ringOffsets.buffer,
    outlines.rings.buffer,
    outlines.centroids.buffer,
    outlines.pixelCounts.buffer,
  ]
}

workerScope.onmessage = (event: MessageEvent<SegmentationWorkerRequest>) => {
  const request = event.data

  try {
    switch (request.type) {
      case 'normalise':
        post({
          type: 'normalised',
          id: request.id,
          normalisation: normaliseSamples(request.samples, request.low, request.high),
        })
        return
      case 'inputs': {
        const input = buildInputs(
          request.channels,
          request.inputs,
          request.normalisation,
          request.pixelCount,
          request.channelCount,
        )
        post({ type: 'inputs', id: request.id, input }, [input.buffer])
        return
      }
      case 'keep-flows':
        kept = new KeptFlows(request.flows, request.width, request.height, request.niter)
        post({ type: 'kept', id: request.id })
        return
      case 'keep-candidates':
        kept = new KeptCandidates(
          { prob: request.prob, dist: request.dist, points: request.points },
          request.width,
          request.height,
        )
        post({ type: 'kept', id: request.id })
        return
      case 'masks': {
        if (kept === null) {
          throw new Error('Run the model before computing masks.')
        }

        const outlines = keptMasks(kept, request.settings, request.shapes)
        post({ type: 'masks', id: request.id, outlines }, outlineBuffers(outlines))
        return
      }
      case 'label-mask': {
        if (kept === null) {
          throw new Error('Run the model before asking for its mask.')
        }

        const { mask, width, height } = kept.labelMask()
        post({ type: 'label-mask', id: request.id, mask, width, height }, [mask.buffer])
        return
      }
      case 'reference': {
        if (kept === null) {
          throw new Error('Run the model before matching its masks.')
        }

        post({
          type: 'agreement',
          id: request.id,
          agreement: kept.setReference(request.key, request.outlines, request.shapes),
        })
        return
      }
    }
  } catch (error) {
    post({
      type: 'error',
      id: request.id,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
