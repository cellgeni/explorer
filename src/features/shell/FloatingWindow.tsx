import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { CloseIcon, GripIcon, IconButton } from '../../components/ui'
import { classNames } from '../../components/ui/classNames'
import { useFocusReturn } from '../../components/ui/useFocusReturn'
import { focusFromKeyboard } from '../../components/ui/focusFromKeyboard'
import { fieldTakesEscape } from '../../components/ui/textEntry'

export interface FloatingWindowSize {
  readonly width: number
  readonly height: number
}

// Where a window sits: its distance from the canvas's right and top edges,
// so it stays put as the grip at its bottom left resizes it.
interface FloatingWindowPosition {
  readonly right: number
  readonly top: number
}

// The CSS insets from the canvas's right and top edges (--space-3), also kept
// clear at its left and bottom.
const RIGHT_INSET = 12
const TOP_INSET = 12
const KEY_STEP = 20
// What a docked window leaves of the canvas for the view beside it.
const DOCKED_VIEW_MIN_WIDTH = 320
// How far the pointer travels before the title bar moves the window, so a
// click that only brings a window to the front leaves it where it is.
const MOVE_THRESHOLD = 3

function clampWindowSize(
  size: FloatingWindowSize,
  minSize: FloatingWindowSize,
  maxSize: FloatingWindowSize,
): FloatingWindowSize {
  return {
    width: Math.round(
      Math.max(
        minSize.width,
        Math.min(Math.max(minSize.width, maxSize.width), size.width),
      ),
    ),
    height: Math.round(
      Math.max(
        minSize.height,
        Math.min(Math.max(minSize.height, maxSize.height), size.height),
      ),
    ),
  }
}

function elementSize(element: HTMLElement | null | undefined): FloatingWindowSize | null {
  return element === null || element === undefined || element.clientWidth === 0
    ? null
    : { width: element.clientWidth, height: element.clientHeight }
}

// Keeps a window inside the canvas at its full size where the canvas has
// room, as .shell-floating does with the same numbers: a window with no room
// in its place slides toward the canvas's left or top edge.
function clampWindowPosition(
  position: FloatingWindowPosition,
  size: FloatingWindowSize,
  canvas: FloatingWindowSize | null,
): FloatingWindowPosition {
  const right =
    canvas === null
      ? position.right
      : Math.min(position.right, canvas.width - size.width - RIGHT_INSET)
  const top =
    canvas === null
      ? position.top
      : Math.min(position.top, canvas.height - size.height - TOP_INSET)
  return {
    right: Math.round(Math.max(RIGHT_INSET, right)),
    top: Math.round(Math.max(TOP_INSET, top)),
  }
}

export interface FloatingWindowProps {
  // The heading, which also names the region.
  readonly title: string
  // The line under the heading, a polite live region so counts and results
  // are read without moving focus (a11y-ui review ISS-056). A window whose
  // body has its own live log turns it off.
  readonly status: string
  readonly liveStatus?: boolean | undefined
  readonly loading?: boolean | undefined
  readonly closeTitle: string
  // Names the window in the move and resize controls' titles, such as
  // "embedding window".
  readonly controlName: string
  readonly className: string
  readonly bodyClassName: string
  readonly defaultSize: FloatingWindowSize
  readonly minSize: FloatingWindowSize
  readonly open: boolean
  readonly onClose: () => void
  // Narrow screens (15.2-I): the canvas's width, less a margin.
  readonly fullWidth?: boolean | undefined
  // How far from the canvas's right edge it sits, in pixels; the CSS inset
  // by default. A second window opens to the left of the first (22-D8), or,
  // without room there, as far left as it fits, over the first.
  readonly rightOffset?: number | undefined
  readonly onSizeChange?: ((size: FloatingWindowSize) => void) | undefined
  // Drawn over the other windows: the one last clicked or focused.
  readonly front?: boolean | undefined
  // Pressed or focused, so it can come to the front.
  readonly onActivate?: (() => void) | undefined
  // Open with the page, from a shared link: the first opening leaves focus
  // at the top of the page (a11y-ui review ISS-047).
  readonly skipFirstFocus?: boolean | undefined
  // A column at the canvas's right edge, the view narrowed beside it, rather
  // than floating over the view: it does not move, and only its width
  // changes.
  readonly docked?: boolean | undefined
  // Buttons before the Move and Close buttons in its title bar.
  readonly headerActions?: ReactNode
  // The height its content asks for, which it takes, within the canvas,
  // until it is resized (a11y-ui review ISS-059).
  readonly fitHeight?: number | null | undefined
  readonly children: ReactNode
}

// A window over the canvas (plan 15.2-G, 22-D): anchored at the top right,
// moved by dragging its title bar or from its grip button by arrow keys, and
// resized from the grip at its bottom left by pointer or arrow keys; each
// grip says the new place or size. It stays mounted while closed, so it
// keeps its size and place. Opening moves focus to its Close button; closing
// returns focus to what opened it (15.5-D); Escape closes it.
export function FloatingWindow({
  title,
  status,
  liveStatus = true,
  loading = false,
  closeTitle,
  controlName,
  className,
  bodyClassName,
  defaultSize,
  minSize,
  open,
  onClose,
  fullWidth = false,
  rightOffset,
  onSizeChange,
  front = false,
  onActivate,
  skipFirstFocus = false,
  docked = false,
  headerActions = null,
  fitHeight = null,
  children,
}: FloatingWindowProps) {
  const headingId = useId()
  const sizeId = useId()
  const positionId = useId()
  const panelRef = useRef<HTMLElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const dragRef = useRef<{ x: number; y: number; size: FloatingWindowSize } | null>(null)
  const moveRef = useRef<{
    x: number
    y: number
    position: FloatingWindowPosition
    moving: boolean
  } | null>(null)
  const [chosenSize, setSize] = useState<FloatingWindowSize>(defaultSize)
  // Resized by its grip, it keeps the size chosen, not the content's.
  const [resized, setResized] = useState(false)
  // Null until moved: until then it keeps the place the shell gives it.
  const [position, setPosition] = useState<FloatingWindowPosition | null>(null)
  useFocusReturn(open, panelRef, returnFocusRef, closeRef, skipFirstFocus)
  const offset = fullWidth ? undefined : rightOffset
  // Docked, it is a column at the canvas's right edge, as wide as it is set;
  // full width ignores docking.
  const isDocked = docked && !fullWidth
  // Under 860 px the window spans the canvas and stays at the top.
  const moved = fullWidth || isDocked ? null : position
  const placed = moved ?? { right: offset ?? RIGHT_INSET, top: TOP_INSET }

  // The canvas's size while open, so the move grip can say where the window
  // is drawn. The handlers read it afresh.
  const [canvasBox, setCanvasBox] = useState<FloatingWindowSize | null>(null)
  const size =
    fitHeight === null || resized || isDocked
      ? chosenSize
      : {
          width: chosenSize.width,
          height: Math.max(
            minSize.height,
            Math.min(
              fitHeight,
              canvasBox === null ? fitHeight : canvasBox.height - placed.top - TOP_INSET,
            ),
          ),
        }
  const drawn = clampWindowPosition(placed, size, canvasBox)

  const { width, height } = size
  useEffect(() => {
    onSizeChange?.({ width, height })
  }, [onSizeChange, width, height])

  useEffect(() => {
    const canvas = panelRef.current?.parentElement
    if (
      !open ||
      canvas === null ||
      canvas === undefined ||
      typeof ResizeObserver === 'undefined'
    ) {
      return
    }

    const observer = new ResizeObserver(() => {
      setCanvasBox(elementSize(canvas))
    })
    observer.observe(canvas)
    return () => {
      observer.disconnect()
    }
  }, [open])

  function canvasSize(): FloatingWindowSize | null {
    return elementSize(panelRef.current?.parentElement)
  }

  // Where the window is drawn now, within the canvas.
  function currentPosition(): FloatingWindowPosition {
    return clampWindowPosition(placed, size, canvasSize())
  }

  // Resizing keeps the top right corner where it is drawn. A window the
  // canvas holds away from its place, as one with no room beside the others,
  // is first pinned there, or its right edge would move instead of the grip.
  function pinPlace() {
    if (fullWidth) return
    const current = currentPosition()
    if (current.right !== placed.right || current.top !== placed.top) {
      setPosition(current)
    }
  }

  function maxSize(): FloatingWindowSize {
    const canvas = canvasSize()
    if (canvas === null) {
      return { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY }
    }
    if (isDocked) {
      return {
        width: canvas.width - DOCKED_VIEW_MIN_WIDTH,
        height: Number.POSITIVE_INFINITY,
      }
    }
    // Up to the canvas's left and bottom insets, from where it sits.
    const { right, top } = currentPosition()
    return {
      width: canvas.width - right - RIGHT_INSET,
      height: canvas.height - top - TOP_INSET,
    }
  }

  function resize(next: (current: FloatingWindowSize) => FloatingWindowSize) {
    const max = maxSize()
    // From the size it is drawn at, which may be its content's.
    const from = size
    setResized(true)
    setSize(clampWindowSize(next(from), minSize, max))
  }

  function move(next: FloatingWindowPosition) {
    setPosition(clampWindowPosition(next, size, canvasSize()))
  }

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture?.(event.pointerId)
    pinPlace()
    dragRef.current = { x: event.clientX, y: event.clientY, size }
  }

  function handlePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current
    if (drag === null) return

    // The window is anchored top right, so dragging the grip left widens it.
    // A full-width window keeps the width it has on wide screens (EXP-302).
    resize(() => ({
      width: fullWidth ? drag.size.width : drag.size.width + (drag.x - event.clientX),
      height: isDocked ? drag.size.height : drag.size.height + (event.clientY - drag.y),
    }))
  }

  function handlePointerUp(event: PointerEvent<HTMLButtonElement>) {
    dragRef.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const delta: Readonly<Record<string, FloatingWindowSize>> = {
      ArrowLeft: { width: KEY_STEP, height: 0 },
      ArrowRight: { width: -KEY_STEP, height: 0 },
      ArrowDown: { width: 0, height: KEY_STEP },
      ArrowUp: { width: 0, height: -KEY_STEP },
    }
    const step = delta[event.key]
    // Full width, only the height changes, and docked only the width; the
    // other keys are left alone.
    if (
      step === undefined ||
      (fullWidth && step.width !== 0) ||
      (isDocked && step.height !== 0)
    ) {
      return
    }

    event.preventDefault()
    pinPlace()
    resize((current) => ({
      width: current.width + step.width,
      height: current.height + step.height,
    }))
  }

  // The title bar moves the window, but its Close button does not.
  function handleTitlePointerDown(event: PointerEvent<HTMLElement>) {
    if (fullWidth || isDocked || event.button !== 0) return
    if (
      event.target instanceof Element &&
      event.target.closest('button:not(.shell-floating-move)') !== null
    ) {
      return
    }

    event.currentTarget.setPointerCapture?.(event.pointerId)
    moveRef.current = {
      x: event.clientX,
      y: event.clientY,
      position: currentPosition(),
      moving: false,
    }
  }

  function handleTitlePointerMove(event: PointerEvent<HTMLElement>) {
    const drag = moveRef.current
    if (drag === null) return

    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moving && Math.hypot(dx, dy) < MOVE_THRESHOLD) return

    drag.moving = true
    // Anchored at the right, so dragging right brings it nearer that edge.
    move({ right: drag.position.right - dx, top: drag.position.top + dy })
  }

  function handleTitlePointerUp(event: PointerEvent<HTMLElement>) {
    moveRef.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  function handleMoveKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const delta: Readonly<Record<string, FloatingWindowPosition>> = {
      ArrowLeft: { right: KEY_STEP, top: 0 },
      ArrowRight: { right: -KEY_STEP, top: 0 },
      ArrowDown: { right: 0, top: KEY_STEP },
      ArrowUp: { right: 0, top: -KEY_STEP },
    }
    const step = delta[event.key]
    if (step === undefined) return

    event.preventDefault()
    const current = currentPosition()
    move({ right: current.right + step.right, top: current.top + step.top })
  }

  function windowStyle(): CSSProperties {
    if (fullWidth) return { height: size.height }
    // Docked, .shell-floating.is-docked gives it the canvas's height.
    if (isDocked) return { width: size.width }
    // .shell-floating keeps it inside the canvas from these.
    return {
      width: size.width,
      height: size.height,
      '--floating-right': `${placed.right}px`,
      '--floating-top': `${placed.top}px`,
      '--floating-width': `${size.width}px`,
      '--floating-height': `${size.height}px`,
    } as CSSProperties
  }

  return (
    <section
      ref={panelRef}
      className={classNames(
        'shell-floating',
        className,
        fullWidth && 'is-full-width',
        isDocked && 'is-docked',
        front && 'is-front',
      )}
      aria-labelledby={headingId}
      hidden={!open}
      style={windowStyle()}
      onPointerDownCapture={onActivate}
      onFocus={onActivate}
      // Focusable, so Esc in a field can leave it for the window.
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        // Esc in a text field leaves the field, as in the Dataset info
        // drawer and popovers (a11y-ui review ISS-031); a second Esc closes
        // the window.
        if (fieldTakesEscape(event.target)) {
          if (panelRef.current !== null) focusFromKeyboard(panelRef.current)
          return
        }
        onClose()
      }}
    >
      <header
        className={classNames(
          'ui-card-header',
          !fullWidth && !isDocked && 'shell-floating-title',
        )}
        onPointerDown={handleTitlePointerDown}
        onPointerMove={handleTitlePointerMove}
        onPointerUp={handleTitlePointerUp}
        onPointerCancel={handleTitlePointerUp}
      >
        <div className="ui-card-heading">
          <h2 id={headingId}>{title}</h2>
          <p
            className={loading ? 'shell-card-status is-loading' : undefined}
            role={liveStatus ? 'status' : undefined}
          >
            {status}
          </p>
        </div>
        {headerActions}
        {fullWidth || isDocked ? null : (
          <IconButton
            className="shell-floating-move"
            title={`Move the ${controlName}: drag its title bar, or use the arrow keys`}
            aria-label={`Move the ${controlName}`}
            aria-describedby={positionId}
            icon={<GripIcon />}
            onKeyDown={handleMoveKeyDown}
          />
        )}
        <IconButton
          ref={closeRef}
          title={closeTitle}
          icon={<CloseIcon />}
          onClick={onClose}
        />
      </header>
      <div className={classNames('shell-floating-body', bodyClassName)}>{children}</div>
      <button
        type="button"
        className="shell-floating-resize"
        title={
          fullWidth
            ? `Resize the ${controlName}'s height: drag, or use the up and down arrow keys`
            : isDocked
              ? `Resize the ${controlName}'s width: drag, or use the left and right arrow keys`
              : `Resize the ${controlName}: drag, or use the arrow keys`
        }
        aria-label={`Resize the ${controlName}`}
        aria-describedby={sizeId}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <path d="M1 3l8 8M1 7l4 4" />
        </svg>
      </button>
      {/* The grips' values: read with them, and again after each change. */}
      <span id={sizeId} className="visually-hidden" aria-live="polite">
        {fullWidth
          ? `${size.height} px high`
          : isDocked
            ? `${size.width} px wide`
            : `${size.width} by ${size.height} px`}
      </span>
      {fullWidth || isDocked ? null : (
        <span id={positionId} className="visually-hidden" aria-live="polite">
          {`${drawn.top} px from the top, ${drawn.right} px from the right`}
        </span>
      )}
    </section>
  )
}
