import { act, render } from '@testing-library/react'
import * as React from 'react'
import { describe, expect, it } from 'vitest'
import type { ImagePyramidPlane } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import { stackMorphologyImage } from '../../test/stackImageFixtures'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import {
  createCustomMorphologyLayer,
  customMorphologyLayerLoadStarted,
  type CustomMorphologyLayer,
  type CustomMorphologyLayerLoadState,
} from './customMorphologyLayers'
import { useCustomLayerPlaneWorkflow } from './useCustomLayerPlaneWorkflow'

interface Snapshot {
  readonly api: ReturnType<typeof useCustomLayerPlaneWorkflow>
  readonly layers: readonly CustomMorphologyLayer[]
  readonly loadState: CustomMorphologyLayerLoadState<StructuredLoadError>
  readonly messages: readonly string[]
}

let snapshot: Snapshot

function Probe({
  initialLayers,
  initialLoadState,
  loadRequestIdRef,
}: {
  readonly initialLayers: readonly CustomMorphologyLayer[]
  readonly initialLoadState: CustomMorphologyLayerLoadState<StructuredLoadError>
  readonly loadRequestIdRef: { current: number }
}) {
  const [layers, setCustomLayers] = React.useState(initialLayers)
  const [loadState, setCustomLayerLoadState] = React.useState(initialLoadState)
  const messagesRef = React.useRef<string[]>([])
  const api = useCustomLayerPlaneWorkflow({
    callbacks: {
      appendDebugEvent: (message) => {
        messagesRef.current.push(message)
      },
    },
    data: { customLayers: layers },
    refs: { loadRequestIdRef },
    setters: { setCustomLayers, setCustomLayerLoadState },
  })

  React.useEffect(() => {
    snapshot = { api, layers, loadState, messages: messagesRef.current }
  })

  return null
}

interface Deferred {
  readonly plane: ImagePyramidPlane
  readonly signal: AbortSignal | undefined
  readonly resolve: (image: MorphologyImage) => void
  readonly reject: (error: unknown) => void
}

// A layer whose planes open when the test says so.
async function deferredLayer(
  id: string,
  url: string,
  extra: Partial<Pick<MorphologyImage, 'timeSeries'>> = {},
) {
  const image = { ...(await stackMorphologyImage({ url })), ...extra }
  const requests: Deferred[] = []
  const openPlane: NonNullable<MorphologyImage['openPlane']> = (plane, signal) =>
    new Promise<MorphologyImage>((resolve, reject) => {
      requests.push({ plane, signal, resolve, reject })
    })

  return {
    layer: createCustomMorphologyLayer(id, { ...image, openPlane }),
    image,
    requests,
  }
}

async function renderProbe(
  options: {
    readonly loadState?: CustomMorphologyLayerLoadState<StructuredLoadError>
    readonly timeSeries?: MorphologyImage['timeSeries']
  } = {},
) {
  const first = await deferredLayer(
    'custom-layer:1',
    'https://example.test/a.ome.tif',
    options.timeSeries === undefined ? {} : { timeSeries: options.timeSeries },
  )
  const second = await deferredLayer('custom-layer:2', 'https://example.test/b.ome.tif')
  const loadRequestIdRef = { current: 1 }

  render(
    <Probe
      initialLayers={[first.layer, second.layer]}
      initialLoadState={options.loadState ?? { status: 'idle' }}
      loadRequestIdRef={loadRequestIdRef}
    />,
  )

  return { first, second, loadRequestIdRef }
}

function layerById(id: string): CustomMorphologyLayer {
  const layer = snapshot.layers.find((candidate) => candidate.id === id)

  if (layer === undefined) {
    throw new Error(`No layer ${id}.`)
  }

  return layer
}

describe('useCustomLayerPlaneWorkflow', () => {
  it('opens the layer’s own plane and leaves the other layers alone', async () => {
    const { first, second } = await renderProbe()
    const before = layerById('custom-layer:1')

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })

    expect(first.requests.map((request) => request.plane)).toEqual([{ z: 4 }])
    expect(second.requests).toEqual([])
    expect(snapshot.api.requestedZPlanes).toEqual({ 'custom-layer:1': 4 })

    const moved = await stackMorphologyImage({
      url: 'https://example.test/a.ome.tif',
      zPlane: 4,
    })
    await act(async () => {
      first.requests[0]?.resolve(moved)
    })

    const after = layerById('custom-layer:1')

    expect(after.image.zStack?.zPlane).toBe(4)
    expect(snapshot.api.requestedZPlanes).toEqual({})
    // The channels carry their IDs, so their settings do, but read the new
    // plane's loaders, which cache their tiles under their own URLs.
    expect(after.channels.map((channel) => channel.info.id)).toEqual(
      before.channels.map((channel) => channel.info.id),
    )
    expect(after.channels.map((channel) => channel.loader.url)).toEqual([
      'https://example.test/a.ome.tif#ifd=8',
      'https://example.test/a.ome.tif#ifd=9',
    ])
    expect(before.channels.map((channel) => channel.loader.url)).toEqual([
      'https://example.test/a.ome.tif#ifd=4',
      'https://example.test/a.ome.tif#ifd=5',
    ])
    expect(layerById('custom-layer:2')).toBe(second.layer)
    expect(snapshot.messages).toEqual(['a.ome.tif: Z plane 5 of 5'])
  })

  it('keeps the latest request for a layer, and each layer’s request apart', async () => {
    const { first, second } = await renderProbe()

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 3)
      snapshot.api.selectCustomLayerZPlane('custom-layer:2', 0)
    })
    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })

    expect(first.requests[0]?.signal?.aborted).toBe(true)
    expect(first.requests[1]?.signal?.aborted).toBe(false)
    expect(second.requests[0]?.signal?.aborted).toBe(false)
    expect(snapshot.api.requestedZPlanes).toEqual({
      'custom-layer:1': 4,
      'custom-layer:2': 0,
    })

    await act(async () => {
      first.requests[0]?.resolve(
        await stackMorphologyImage({ url: 'https://example.test/a.ome.tif', zPlane: 3 }),
      )
      first.requests[1]?.resolve(
        await stackMorphologyImage({ url: 'https://example.test/a.ome.tif', zPlane: 4 }),
      )
      second.requests[0]?.resolve(
        await stackMorphologyImage({ url: 'https://example.test/b.ome.tif', zPlane: 0 }),
      )
    })

    expect(layerById('custom-layer:1').image.zStack?.zPlane).toBe(4)
    expect(layerById('custom-layer:2').image.zStack?.zPlane).toBe(0)
  })

  it('drops a request back to the plane the layer shows', async () => {
    const { first } = await renderProbe()

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })
    expect(snapshot.api.requestedZPlanes).toEqual({ 'custom-layer:1': 4 })

    // Back to the plane it is on: nothing to open.
    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 2)
    })
    expect(first.requests[0]?.signal?.aborted).toBe(true)
    expect(first.requests).toHaveLength(1)
    expect(snapshot.api.requestedZPlanes).toEqual({})
  })

  it('names the layer and keeps its plane when the plane fails to open', async () => {
    const { first } = await renderProbe()

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })
    await act(async () => {
      first.requests[0]?.reject(new Error('HTTP 500'))
    })

    expect(snapshot.loadState).toMatchObject({
      status: 'error',
      url: 'https://example.test/a.ome.tif',
    })
    expect(layerById('custom-layer:1').image.zStack?.zPlane).toBe(2)
    expect(snapshot.api.requestedZPlanes).toEqual({})
    expect(snapshot.messages).toEqual(['a.ome.tif: Z plane 5 of 5 failed'])

    // The next plane that opens clears that layer's error.
    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 3)
    })
    await act(async () => {
      first.requests[1]?.resolve(
        await stackMorphologyImage({ url: 'https://example.test/a.ome.tif', zPlane: 3 }),
      )
    })
    expect(snapshot.loadState).toEqual({ status: 'idle' })
  })

  it('leaves another layer’s load alone when a plane opens', async () => {
    const { first } = await renderProbe({
      loadState: customMorphologyLayerLoadStarted('https://example.test/c.ome.tif'),
    })

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })
    await act(async () => {
      first.requests[0]?.resolve(
        await stackMorphologyImage({ url: 'https://example.test/a.ome.tif', zPlane: 4 }),
      )
    })

    expect(snapshot.loadState).toMatchObject({
      status: 'loading',
      url: 'https://example.test/c.ome.tif',
    })
  })

  it('ignores a plane that opens after another dataset’s load committed', async () => {
    const { first, loadRequestIdRef } = await renderProbe()

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })
    loadRequestIdRef.current += 1
    await act(async () => {
      first.requests[0]?.resolve(
        await stackMorphologyImage({ url: 'https://example.test/a.ome.tif', zPlane: 4 }),
      )
    })

    expect(layerById('custom-layer:1').image.zStack?.zPlane).toBe(2)
    expect(snapshot.api.requestedZPlanes).toEqual({})
  })

  it('opens a layer’s time point, keeping a z plane still opening (plan 28)', async () => {
    const { first } = await renderProbe({ timeSeries: { sizeT: 4, timePoint: 0 } })

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:1', 4)
    })
    act(() => {
      snapshot.api.selectCustomLayerTimePoint('custom-layer:1', 2)
    })

    expect(first.requests.map((request) => request.plane)).toEqual([
      { z: 4 },
      { z: 4, t: 2 },
    ])
    expect(first.requests[0]?.signal?.aborted).toBe(true)
    expect(snapshot.api.requestedZPlanes).toEqual({ 'custom-layer:1': 4 })
    expect(snapshot.api.requestedTimePoints).toEqual({ 'custom-layer:1': 2 })

    await act(async () => {
      first.requests[1]?.resolve({
        ...(await stackMorphologyImage({
          url: 'https://example.test/a.ome.tif',
          zPlane: 4,
        })),
        timeSeries: { sizeT: 4, timePoint: 2 },
      })
    })

    expect(layerById('custom-layer:1').image.timeSeries?.timePoint).toBe(2)
    expect(snapshot.api.requestedTimePoints).toEqual({})
    expect(snapshot.messages).toEqual(['a.ome.tif: Z plane 5 of 5, Time point 3 of 4'])

    // Back to the time point it shows: nothing to open.
    act(() => {
      snapshot.api.selectCustomLayerTimePoint('custom-layer:1', 2)
    })
    expect(first.requests).toHaveLength(2)
  })

  it('does nothing for a layer without planes to open', async () => {
    await renderProbe()

    act(() => {
      snapshot.api.selectCustomLayerZPlane('custom-layer:9', 1)
    })

    expect(snapshot.api.requestedZPlanes).toEqual({})
  })
})
