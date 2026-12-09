import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { micrometers, scaleFromZoom } from '../data/coords'
import type { DataPoint } from '../data/coords'
import type { RoiSelection } from '../data/roiSelection'
import type { OverviewViewState } from '../rendering/deckLayers'
import type { CssViewportSize } from '../rendering/morphologyCanvas'
import { pointerEventToDataPoint } from './viewerNavigation'
import {
  editRoiSelection,
  ROI_HANDLE_KEY_STEP_PX,
  ROI_HANDLE_SHIFT_KEY_STEP_PX,
  roiEditHandles,
  type RoiEdit,
  type RoiHandle,
  type RoiHandleModel,
} from './viewerRoiEditing'

interface RoiEditDrag {
  readonly pointerId: number
  readonly handle: RoiHandle
  // Where the press was, in data µm.
  readonly start: DataPoint
  readonly original: RoiSelection
  // The outline as dragged so far.
  readonly selection: RoiSelection
}

export interface RoiEditing {
  // The card's selection, or its outline while a handle is dragged.
  readonly selection: RoiSelection | null
  readonly handles: readonly RoiHandleModel[]
  readonly dragging: boolean
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void
  readonly onPointerMove: (event: PointerEvent<HTMLDivElement>) => void
  readonly onPointerUp: (event: PointerEvent<HTMLDivElement>) => void
  readonly onPointerCancel: () => void
  // The arrow keys on a handle that is a Tab stop.
  readonly onHandleKeyDown: (event: KeyboardEvent<HTMLElement>) => void
}

// Handles on the card's selection: drag one and the outline follows, and on
// release the new outline is handed on, once. Esc puts it back. The handlers
// go on a layer the size of the view, around elements with
// `data-roi-handle`, so pointer positions read against the view.
export function useRoiEditing({
  selection,
  enabled,
  viewState,
  viewport,
  onEdit,
}: {
  readonly selection: RoiSelection | null
  readonly enabled: boolean
  readonly viewState: OverviewViewState
  readonly viewport: CssViewportSize
  readonly onEdit: ((selection: RoiSelection, edit: RoiEdit) => void) | undefined
}): RoiEditing {
  const [drag, setDrag] = useState<RoiEditDrag | null>(null)
  // A drag belongs to the outline it began on, while editing stays on.
  const activeDrag = drag !== null && enabled && drag.original === selection ? drag : null
  if (drag !== null && activeDrag === null) {
    setDrag(null)
  }
  const dragging = activeDrag !== null
  const shown = activeDrag?.selection ?? selection
  const handles = useMemo(
    () =>
      enabled && shown !== null && viewport.width > 0 && viewport.height > 0
        ? roiEditHandles(shown, viewState, viewport)
        : [],
    [enabled, shown, viewState, viewport],
  )

  useEffect(() => {
    if (!dragging) return

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setDrag(null)
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [dragging])

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!enabled || selection === null || event.button !== 0) return

      const target =
        event.target instanceof Element ? event.target.closest('[data-roi-handle]') : null
      const id = target?.getAttribute('data-roi-handle')
      const model = handles.find((candidate) => candidate.id === id)
      if (target === null || model === undefined) return

      event.preventDefault()
      event.stopPropagation()
      // Captured at once: a fast flick would otherwise end on the map.
      target.setPointerCapture?.(event.pointerId)
      setDrag({
        pointerId: event.pointerId,
        handle: model.handle,
        start: pointerEventToDataPoint(event, viewState, viewport),
        original: selection,
        selection,
      })
    },
    [enabled, handles, selection, viewState, viewport],
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (activeDrag === null || event.pointerId !== activeDrag.pointerId) return

      event.preventDefault()
      event.stopPropagation()
      const point = pointerEventToDataPoint(event, viewState, viewport)
      setDrag((current) => {
        if (current === null) return null
        const next = editRoiSelection(
          current.original,
          current.handle,
          current.start,
          point,
        )
        return next === null ? current : { ...current, selection: next }
      })
    },
    [activeDrag, viewState, viewport],
  )

  const onPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (activeDrag === null || event.pointerId !== activeDrag.pointerId) return

      event.preventDefault()
      event.stopPropagation()
      const { original, handle, start } = activeDrag
      const next =
        editRoiSelection(
          original,
          handle,
          start,
          pointerEventToDataPoint(event, viewState, viewport),
        ) ?? activeDrag.selection
      setDrag(null)

      if (!sameBounds(next, original)) {
        onEdit?.(next, handle.kind)
      }
    },
    [activeDrag, onEdit, viewState, viewport],
  )

  const onPointerCancel = useCallback(() => {
    setDrag(null)
  }, [])

  // Each press moves the handle a step and hands on the new outline, as a
  // drag's release does (a11y-ui review ISS-061).
  const onHandleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const id = event.currentTarget.getAttribute('data-roi-handle')
      const model = handles.find((candidate) => candidate.id === id)
      const direction = (
        {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1],
        } as const
      )[event.key as 'ArrowLeft']
      if (
        !enabled ||
        selection === null ||
        model === undefined ||
        direction === undefined
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      const step =
        (event.shiftKey ? ROI_HANDLE_SHIFT_KEY_STEP_PX : ROI_HANDLE_KEY_STEP_PX) /
        scaleFromZoom(viewState.zoom)
      const origin = { x: micrometers(0), y: micrometers(0) }
      const next = editRoiSelection(selection, model.handle, origin, {
        x: micrometers(direction[0] * step),
        y: micrometers(direction[1] * step),
      })
      if (next !== null) onEdit?.(next, model.handle.kind)
    },
    [enabled, handles, onEdit, selection, viewState.zoom],
  )

  return {
    selection: shown,
    handles,
    dragging,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onHandleKeyDown,
  }
}

// A move shifts the bounds with the outline, so the same bounds mean the
// handle went back where it started.
function sameBounds(first: RoiSelection, second: RoiSelection): boolean {
  const a = first.bbox
  const b = second.bbox
  return a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY
}
