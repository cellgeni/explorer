import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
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
  // The z plane each layer is opening, by layer ID, while it opens.
  readonly requestedZPlanes: Readonly<Record<string, number>>
  readonly selectCustomLayerZPlane: (layerId: string, zPlane: number) => void
}

interface PlaneRequest {
  readonly image: CustomMorphologyLayer['image']
  readonly zPlane: number
}

// Opens a custom layer's channels at another z plane, as the dataset image's
// slider does (useMorphologyPlaneWorkflow), for each layer on its own: the
// latest request for a layer wins and aborts its earlier one still opening,
// and other layers are not touched. The layer keeps its channel IDs, so
// colours, windows and opacity carry over to the new plane, whose tiles are
// read and cached under the plane's own loader URLs.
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

  const selectCustomLayerZPlane = useCallback(
    (layerId: string, zPlane: number) => {
      const layer = customLayers.find((candidate) => candidate.id === layerId)
      const openPlane = layer?.image.openPlane

      if (layer === undefined || openPlane === undefined) {
        return
      }

      const { image } = layer
      const setRequest = (next: PlaneRequest | null) => {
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

      if (zPlane === image.zStack?.zPlane) {
        setRequest(null)
        return
      }

      const controller = new AbortController()
      const requestId = loadRequestIdRef.current
      const isCurrent = () =>
        !controller.signal.aborted && loadRequestIdRef.current === requestId
      abortsRef.current.set(layerId, controller)
      setRequest({ image, zPlane })

      openPlane({ z: zPlane }, controller.signal)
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
          appendDebugEvent(
            `${layer.label}: ${planeDescription(next.zStack, next.zStack?.zPlane ?? zPlane)}`,
            { coalesceKey: `custom-layer-plane:${layerId}` },
          )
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
          appendDebugEvent(
            `${layer.label}: ${planeDescription(image.zStack, zPlane)} failed`,
          )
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
  // A request made for an image that has since been replaced is stale.
  const requestedZPlanes: Record<string, number> = {}

  for (const layer of customLayers) {
    const request = requests[layer.id]

    if (request?.image === layer.image) {
      requestedZPlanes[layer.id] = request.zPlane
    }
  }

  return { requestedZPlanes, selectCustomLayerZPlane }
}

// "Z plane 3 of 15".
function planeDescription(
  zStack: CustomMorphologyLayer['image']['zStack'],
  zPlane: number,
): string {
  const size = zStack === undefined ? '' : ` of ${zStack.sizeZ.toString()}`

  return `Z plane ${(zPlane + 1).toString()}${size}`
}
