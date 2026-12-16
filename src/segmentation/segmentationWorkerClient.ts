import type { KeptOutput, LabelMask } from '../workers/segmentationCore'
import type {
  KeyedSegmentAgreement,
  PreviewOutlines,
  SegmentationWorkerRequest,
  SegmentationWorkerResponse,
} from '../workers/segmentationMessages'
import type { ChannelNormalisation } from './cellposeSettings'
import type { ReferenceOutlines } from './segmentAgreement'
import type { SegmentInputSpec, SegmentMaskSettings } from './segmentModels'
import type { StardistCandidates } from './stardistTiling'

// The segmentation worker's client (plan 45, D9): one worker while a preview
// is open, which keeps the network's output for the last run (plan 45, D11;
// plan 46, D7). Where
// there is no Worker (Vitest's jsdom) the same work runs on this thread.

export interface SegmentationWorkerClient {
  normalise(
    samples: ReadonlyMap<string, Float32Array>,
    low: number,
    high: number,
  ): Promise<Readonly<Record<string, ChannelNormalisation | null>>>
  // Moves the channels' arrays to the worker.
  buildInputs(
    channels: ReadonlyMap<string, Float32Array>,
    inputs: readonly SegmentInputSpec[],
    normalisation: Readonly<Record<string, ChannelNormalisation>>,
    pixelCount: number,
    // Inputs to a pixel: three for Cellpose-SAM, one for StarDist.
    channelCount: number,
  ): Promise<Float32Array>
  // Moves the flows to the worker, replacing the last run's.
  keepFlows(
    flows: Float32Array,
    width: number,
    height: number,
    niter: number,
  ): Promise<void>
  // Moves StarDist's candidates to the worker, replacing the last run's.
  keepCandidates(
    candidates: StardistCandidates,
    width: number,
    height: number,
  ): Promise<void>
  masks(
    settings: SegmentMaskSettings,
    shapes: readonly Float64Array[] | null,
  ): Promise<PreviewOutlines>
  // The label mask behind the last masks' outlines.
  labelMask(): Promise<LabelMask>
  // Moves the run's outlines to the worker, which matches each later mask
  // with them (plan 45, D21); how the last mask matches them.
  reference(
    key: string,
    outlines: ReferenceOutlines,
    shapes: readonly Float64Array[] | null,
  ): Promise<KeyedSegmentAgreement | null>
  terminate(): void
}

type Request = SegmentationWorkerRequest extends infer R
  ? R extends { readonly id: number }
    ? Omit<R, 'id'>
    : never
  : never

export interface SegmentationWorkerLike {
  postMessage(message: SegmentationWorkerRequest, transfer: Transferable[]): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<SegmentationWorkerResponse>) => void,
  ): void
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void
  terminate(): void
}

export function createSegmentationWorkerClient(
  workerFactory: (() => SegmentationWorkerLike) | null = typeof Worker === 'undefined'
    ? null
    : createDefaultSegmentationWorker,
): SegmentationWorkerClient {
  return workerFactory === null
    ? new SameThreadClient()
    : new WorkerClient(workerFactory())
}

class WorkerClient implements SegmentationWorkerClient {
  private nextId = 1
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (response: SegmentationWorkerResponse) => void
      readonly reject: (error: Error) => void
    }
  >()

  constructor(private readonly worker: SegmentationWorkerLike) {
    worker.addEventListener(
      'message',
      (event: MessageEvent<SegmentationWorkerResponse>) => {
        const response = event.data
        const pending = this.pending.get(response.id)

        if (pending === undefined) return
        this.pending.delete(response.id)

        if (response.type === 'error') {
          pending.reject(new Error(response.message))
        } else {
          pending.resolve(response)
        }
      },
    )
    worker.addEventListener('error', (event: ErrorEvent) => {
      this.rejectAll(new Error(event.message || 'The segmentation worker failed.'))
    })
  }

  async normalise(
    samples: ReadonlyMap<string, Float32Array>,
    low: number,
    high: number,
  ): Promise<Readonly<Record<string, ChannelNormalisation | null>>> {
    const record = Object.fromEntries(samples)
    const response = await this.request(
      { type: 'normalise', samples: record, low, high },
      [...samples.values()].map((values) => values.buffer),
    )
    return response.type === 'normalised' ? response.normalisation : {}
  }

  async buildInputs(
    channels: ReadonlyMap<string, Float32Array>,
    inputs: readonly SegmentInputSpec[],
    normalisation: Readonly<Record<string, ChannelNormalisation>>,
    pixelCount: number,
    channelCount: number,
  ): Promise<Float32Array> {
    const response = await this.request(
      {
        type: 'inputs',
        channels: Object.fromEntries(channels),
        inputs,
        normalisation,
        pixelCount,
        channelCount,
      },
      [...channels.values()].map((values) => values.buffer),
    )

    if (response.type !== 'inputs')
      throw new Error('The segmentation worker gave no inputs.')
    return response.input
  }

  async keepFlows(flows: Float32Array, width: number, height: number, niter: number) {
    await this.request({ type: 'keep-flows', flows, width, height, niter }, [
      flows.buffer,
    ])
  }

  async keepCandidates(candidates: StardistCandidates, width: number, height: number) {
    const { prob, dist, points } = candidates
    await this.request({ type: 'keep-candidates', prob, dist, points, width, height }, [
      prob.buffer,
      dist.buffer,
      points.buffer,
    ])
  }

  async masks(
    settings: SegmentMaskSettings,
    shapes: readonly Float64Array[] | null,
  ): Promise<PreviewOutlines> {
    const response = await this.request({ type: 'masks', settings, shapes }, [])

    if (response.type !== 'masks')
      throw new Error('The segmentation worker gave no masks.')
    return response.outlines
  }

  async labelMask(): Promise<LabelMask> {
    const response = await this.request({ type: 'label-mask' }, [])

    if (response.type !== 'label-mask')
      throw new Error('The segmentation worker gave no mask.')
    return { mask: response.mask, width: response.width, height: response.height }
  }

  async reference(
    key: string,
    outlines: ReferenceOutlines,
    shapes: readonly Float64Array[] | null,
  ): Promise<KeyedSegmentAgreement | null> {
    const response = await this.request({ type: 'reference', key, outlines, shapes }, [
      outlines.ringOffsets.buffer,
      outlines.ringCells.buffer,
      outlines.coords.buffer,
    ])

    if (response.type !== 'agreement')
      throw new Error('The segmentation worker gave no agreement.')
    return response.agreement
  }

  terminate(): void {
    this.worker.terminate()
    this.rejectAll(new DOMException('The segmentation worker was stopped.', 'AbortError'))
  }

  private request(
    message: Request,
    transfer: Transferable[],
  ): Promise<SegmentationWorkerResponse> {
    const id = this.nextId
    this.nextId += 1

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.worker.postMessage({ ...message, id } as SegmentationWorkerRequest, transfer)
    })
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error)
    }

    this.pending.clear()
  }
}

// The worker's work on this thread, loaded when first used, so the main
// bundle does not carry it.
class SameThreadClient implements SegmentationWorkerClient {
  private kept: KeptOutput | null = null

  async normalise(samples: ReadonlyMap<string, Float32Array>, low: number, high: number) {
    const { normaliseSamples } = await import('../workers/segmentationCore')
    return normaliseSamples(Object.fromEntries(samples), low, high)
  }

  async buildInputs(
    channels: ReadonlyMap<string, Float32Array>,
    inputs: readonly SegmentInputSpec[],
    normalisation: Readonly<Record<string, ChannelNormalisation>>,
    pixelCount: number,
    channelCount: number,
  ) {
    const { buildInputs } = await import('../workers/segmentationCore')
    return buildInputs(
      Object.fromEntries(channels),
      inputs,
      normalisation,
      pixelCount,
      channelCount,
    )
  }

  async keepFlows(flows: Float32Array, width: number, height: number, niter: number) {
    const { KeptFlows } = await import('../workers/segmentationCore')
    this.kept = new KeptFlows(flows, width, height, niter)
  }

  async keepCandidates(candidates: StardistCandidates, width: number, height: number) {
    const { KeptCandidates } = await import('../workers/segmentationCore')
    this.kept = new KeptCandidates(candidates, width, height)
  }

  async masks(settings: SegmentMaskSettings, shapes: readonly Float64Array[] | null) {
    if (this.kept === null) {
      throw new Error('Run the model before computing masks.')
    }

    const { keptMasks } = await import('../workers/segmentationCore')
    return keptMasks(this.kept, settings, shapes)
  }

  labelMask() {
    if (this.kept === null) {
      return Promise.reject(new Error('Run the model before asking for its mask.'))
    }

    return Promise.resolve(this.kept.labelMask())
  }

  reference(
    key: string,
    outlines: ReferenceOutlines,
    shapes: readonly Float64Array[] | null,
  ) {
    if (this.kept === null) {
      return Promise.reject(new Error('Run the model before matching its masks.'))
    }

    return Promise.resolve(this.kept.setReference(key, outlines, shapes))
  }

  terminate(): void {
    this.kept = null
  }
}

function createDefaultSegmentationWorker(): SegmentationWorkerLike {
  return new Worker(new URL('../workers/segmentation.worker.ts', import.meta.url), {
    type: 'module',
  }) as SegmentationWorkerLike
}
