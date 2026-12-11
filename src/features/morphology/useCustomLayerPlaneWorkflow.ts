import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import type { ImagePyramidPlane } from '../../data/imagePyramid'
import { isAbortError, type DebugLogAppendOptions } from '../app-shell/appRuntimeModel'
import {
  createStructuredLoadError,
  type StructuredLoadError,
} from '../errors/loadErrorModel'
import {
  IDLE_CUSTOM_MORPHOLOGY_LAYER_LOAD_STATE,
  customMorphologyLayerAtPlane,
  customMorphologyLayerLoadFailed,
  type CustomMorphologyLayer,
  type CustomMorphologyLayerLoadState,
} from './customMorphologyLayers'

interface MutableRef<T> {
  current: T
}

interface UseCustomLayerPlaneWorkflowOptions {
  readonly callbacks: {
    readonly appendDebugEvent: (message: string, options?: DebugLogAppendOptions) => void
  }
  readonly data: {
    readonly customLayers: readonly CustomMorphologyLayer[]
  }
  readonly refs: {
    readonly loadRequestIdRef: MutableRef<number>
  }
  readonly setters: {
    readonly setCustomLayers: Dispatch<SetStateAction<readonly CustomMorphologyLayer[]>>
    readonly setCustomLayerLoadState: Dispatch<
      SetStateAction<CustomMorphologyLayerLoadState<StructuredLoadError>>
    >
  }
}

interface UseCustomLayerPlaneWorkflowResult {
  // The z plane and time point each layer is opening, by layer ID, while it
  // opens.
  readonly requestedZPlanes: Readonly<Record<string, number>>
  readonly requestedTimePoints: Readonly<Record<string, number>>
  readonly selectCustomLayerZPlane: (layerId: string, zPlane: number) => void
  readonly selectCustomLayerTimePoint: (layerId: string, timePoint: number) => void
}

interface PlaneRequest {
  readonly image: CustomMorphologyLayer['image']
  readonly zPlane: number | undefined
  readonly timePoint: number | undefined
}

// Opens a custom layer's channels at another z plane or time point, as the
// dataset image's sliders do (useMorphologyPlaneWorkflow), for each layer on
// its own: the latest request for a layer wins and aborts its earlier one
// still opening, taking that one's other axis with it, and other layers are
// not touched. The layer keeps its channel IDs, so colours, windows and
// opacity carry over to the new plane, whose tiles are read and cached under
// the plane's own loader URLs.
export function useCustomLayerPlaneWorkflow({
  callbacks,
  data,
  refs,
  setters,
}: UseCustomLayerPlaneWorkflowOptions): UseCustomLayerPlaneWorkflowResult {
  const { appendDebugEvent } = callbacks
  const { customLayers } = data
  const { loadRequestIdRef } = refs
  const { setCustomLayers, setCustomLayerLoadState } = setters
  const abortsRef = useRef(new Map<string, AbortController>())
  const [requests, setRequests] = useState<Readonly<Record<string, PlaneRequest>>>({})
  // The requests still opening, read at once by the next: two slider moves
  // in one event see each other.
  const openingRef = useRef(new Map<string, PlaneRequest>())

  // The layers' requests still opening stop with the page.
  useEffect(() => {
    const aborts = abortsRef.current

    return () => {
      for (const controller of aborts.values()) {
        controller.abort()
      }

      aborts.clear()
    }
  }, [])

  const selectCustomLayerPlane = useCallback(
    (layerId: string, plane: ImagePyramidPlane) => {
      const layer = customLayers.find((candidate) => candidate.id === layerId)
      const openPlane = layer?.image.openPlane

      if (layer === undefined || openPlane === undefined) {
        return
      }

      const { image } = layer
      const opening = openingRef.current.get(layerId)
      const earlier = opening?.image === image ? opening : undefined
      const zPlane = plane.z ?? earlier?.zPlane
      const timePoint = plane.t ?? earlier?.timePoint
      const setRequest = (next: PlaneRequest | null) => {
        if (next === null) {
          openingRef.current.delete(layerId)
        } else {
          openingRef.current.set(layerId, next)
        }

        setRequests((current) => {
          const updated = { ...current }

          if (next === null) {
            delete updated[layerId]
          } else {
            updated[layerId] = next
          }

          return updated
        })
      }

      abortsRef.current.get(layerId)?.abort()
      abortsRef.current.delete(layerId)

      const target: ImagePyramidPlane = {
        ...(zPlane === undefined || zPlane === image.zStack?.zPlane ? {} : { z: zPlane }),
        ...(timePoint === undefined || timePoint === image.timeSeries?.timePoint
          ? {}
          : { t: timePoint }),
      }

      if (target.z === undefined && target.t === undefined) {
        setRequest(null)
        return
      }

      const controller = new AbortController()
      const requestId = loadRequestIdRef.current
      const isCurrent = () =>
        !controller.signal.aborted && loadRequestIdRef.current === requestId
      const description = planeDescription(image, target)
      abortsRef.current.set(layerId, controller)
      setRequest({ image, zPlane: target.z, timePoint: target.t })

      openPlane(target, controller.signal)
        .then((next) => {
          if (!isCurrent()) {
            return
          }

          // A layer removed or replaced meanwhile is left as it is.
          setCustomLayers((current) =>
            current.map((candidate) =>
              candidate.id === layerId && candidate.image === image
                ? customMorphologyLayerAtPlane(candidate, next)
                : candidate,
            ),
          )
          setCustomLayerLoadState((current) =>
            current.status === 'error' && current.url === image.url
              ? IDLE_CUSTOM_MORPHOLOGY_LAYER_LOAD_STATE
              : current,
          )
          appendDebugEvent(`${layer.label}: ${planeDescription(next, target)}`, {
            coalesceKey: `custom-layer-plane:${layerId}`,
          })
        })
        .catch((error: unknown) => {
          if (isAbortError(error) || !isCurrent()) {
            return
          }

          setCustomLayerLoadState(
            customMorphologyLayerLoadFailed(
              image.url,
              createStructuredLoadError('Morphology image', error, { url: image.url }),
            ),
          )
          appendDebugEvent(`${layer.label}: ${description} failed`)
        })
        .finally(() => {
          if (abortsRef.current.get(layerId) === controller) {
            abortsRef.current.delete(layerId)
            setRequest(null)
          }
        })
    },
    [
      appendDebugEvent,
      customLayers,
      loadRequestIdRef,
      setCustomLayerLoadState,
      setCustomLayers,
    ],
  )
  const selectCustomLayerZPlane = useCallback(
    (layerId: string, zPlane: number) => {
      selectCustomLayerPlane(layerId, { z: zPlane })
    },
    [selectCustomLayerPlane],
  )
  const selectCustomLayerTimePoint = useCallback(
    (layerId: string, timePoint: number) => {
      selectCustomLayerPlane(layerId, { t: timePoint })
    },
    [selectCustomLayerPlane],
  )
  // A request made for an image that has since been replaced is stale.
  const requestedZPlanes: Record<string, number> = {}
  const requestedTimePoints: Record<string, number> = {}

  for (const layer of customLayers) {
    const request = requests[layer.id]

    if (request?.image !== layer.image) {
      continue
    }

    if (request.zPlane !== undefined) {
      requestedZPlanes[layer.id] = request.zPlane
    }

    if (request.timePoint !== undefined) {
      requestedTimePoints[layer.id] = request.timePoint
    }
  }

  return {
    requestedZPlanes,
    requestedTimePoints,
    selectCustomLayerZPlane,
    selectCustomLayerTimePoint,
  }
}

// "Z plane 3 of 15", "Time point 2 of 40" or both, of the axes asked for.
function planeDescription(
  image: CustomMorphologyLayer['image'],
  plane: ImagePyramidPlane,
): string {
  const of = (size: number | undefined) =>
    size === undefined ? '' : ` of ${size.toString()}`

  return [
    ...(plane.z === undefined
      ? []
      : [`Z plane ${(plane.z + 1).toString()}${of(image.zStack?.sizeZ)}`]),
    ...(plane.t === undefined
      ? []
      : [`Time point ${(plane.t + 1).toString()}${of(image.timeSeries?.sizeT)}`]),
  ].join(', ')
}
