import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Button, Card, GripIcon, IconButton } from '../../components/ui'
import { classNames } from '../../components/ui/classNames'
import { focusFirst } from '../../components/ui/useDismiss'
import { BoundaryCellInfoPanel } from '../cells/BoundaryCellInfoPanel'
import { CellInfoPanel } from '../cells/CellInfoPanel'
import { GridCellInfoPanel } from '../cells/GridCellInfoPanel'
import { MagicLensPanel, RoiGeneStatsPanel } from '../roi/RoiPanels'
import { TranscriptInspectionPanel } from '../transcripts/TranscriptStatusPanel'
import type {
  CardStackModel,
  CellCardModel,
  MagicLensCardModel,
  RegionSelectionCardModel,
  SelectionCardModel,
  SelectionLensModel,
  SelectionStat,
  TranscriptCardModel,
} from './cardModels'
import {
  CARD_INSET,
  CARD_MOVE_THRESHOLD,
  cardKeyStep,
  cardPlaceDescription,
  cardWidth,
  clampCardPlace,
  type CardCanvasBox,
  type CardPlace,
  type CardSize,
} from './cardPlaceModel'

// The cards, each of which moves and folds like a window.
type MovableCard = 'selection' | 'cell' | 'transcript' | 'magicLens'

interface CardWindow {
  // Null until moved: until then it stays in the stack.
  readonly place: CardPlace | null
  readonly collapsed: boolean
}

const IN_STACK: CardWindow = { place: null, collapsed: false }

// How a slot moves and folds its card.
interface CardPlacement {
  // Names the card in the Move button's title, such as "cell card".
  readonly name: string
  readonly place: CardPlace | null
  readonly collapsed: boolean
  // Under 860 px the cards dock at the bottom and do not move.
  readonly movable: boolean
  readonly canvas: CardCanvasBox | null
  // Drawn over the other moved cards: the one last pressed or focused.
  readonly front: boolean
  readonly onActivate: () => void
  readonly onPlace: (place: CardPlace | null) => void
  readonly onCollapsedChange: (collapsed: boolean) => void
}

// What a slot gives its card: the collapse state, and the Move button for
// its header.
interface CardFrame {
  readonly collapsed: boolean
  readonly onCollapsedChange: (collapsed: boolean) => void
  readonly controls: ReactNode
}

// The cards (plan 15.2-D), top left over the canvas: Selection,
// Cell (Spot, Bin), Transcript and Magic Lens. onCardShown is told when a
// card appears, or shows another cell, so the shell can bring it forward.
// Each also folds to its header and moves like a window: one dragged by
// its title bar leaves the stack for the place it is dropped, and keeps
// that place and fold for the next selection, cell or transcript until put
// back.
export function CardStack({
  cards,
  onCardShown,
  movable = true,
}: {
  readonly cards: CardStackModel
  readonly onCardShown?: (() => void) | undefined
  readonly movable?: boolean | undefined
}) {
  const { selection, cell, transcript, magicLens, unitLabel } = cards
  const stackRef = useRef<HTMLDivElement>(null)
  const [windows, setWindows] = useState<Readonly<Record<MovableCard, CardWindow>>>({
    selection: IN_STACK,
    cell: IN_STACK,
    transcript: IN_STACK,
    magicLens: IN_STACK,
  })
  const [front, setFront] = useState<MovableCard | null>(null)
  const open =
    selection !== null || cell !== null || transcript !== null || magicLens !== null
  const moved =
    movable && open && Object.values(windows).some((card) => card.place !== null)
  const canvas = useCanvasBox(stackRef, moved)

  if (!open) return null

  function placement(kind: MovableCard, name: string): CardPlacement {
    const current = windows[kind]
    const update = (next: Partial<CardWindow>) => {
      setWindows((all) => ({ ...all, [kind]: { ...all[kind], ...next } }))
    }
    return {
      name,
      place: movable ? current.place : null,
      collapsed: current.collapsed,
      movable,
      canvas,
      front: front === kind,
      onActivate: () => {
        setFront(kind)
      },
      onPlace: (place) => {
        update({ place })
      },
      onCollapsedChange: (collapsed) => {
        update({ collapsed })
      },
    }
  }

  return (
    <div ref={stackRef} className="shell-card-stack">
      {selection === null ? null : (
        <CardSlot
          key={`selection:${selection.variant}`}
          onShown={onCardShown}
          placement={placement('selection', 'selection card')}
        >
          {(frame) => <SelectionCard card={selection} frame={frame} />}
        </CardSlot>
      )}
      {cell === null ? null : (
        <CardSlot
          key={cellKey(cell)}
          onShown={onCardShown}
          placement={placement('cell', `${cell.title.toLowerCase()} card`)}
        >
          {(frame) => <CellCard card={cell} unitLabel={unitLabel} frame={frame} />}
        </CardSlot>
      )}
      {transcript === null ? null : (
        <CardSlot
          key="transcript"
          onShown={onCardShown}
          placement={placement('transcript', `${transcript.title.toLowerCase()} card`)}
        >
          {(frame) => <TranscriptCard card={transcript} frame={frame} />}
        </CardSlot>
      )}
      {magicLens === null ? null : (
        <CardSlot
          key="magic-lens"
          onShown={onCardShown}
          placement={placement('magicLens', 'Magic Lens card')}
        >
          {(frame) => <MagicLensCard card={magicLens} frame={frame} />}
        </CardSlot>
      )}
    </div>
  )
}

// The canvas's box in the page while a card is moved: a moved card is drawn
// fixed over it, so the stack's scrolling box does not clip it. Null until
// measured, or where the canvas has no size.
function useCanvasBox(
  stackRef: RefObject<HTMLElement | null>,
  active: boolean,
): CardCanvasBox | null {
  const [box, setBox] = useState<CardCanvasBox | null>(null)

  useLayoutEffect(() => {
    const canvas = stackRef.current?.parentElement
    if (!active || canvas === null || canvas === undefined) return

    const update = () => {
      const bounds = canvas.getBoundingClientRect()
      setBox((current) =>
        bounds.width === 0
          ? null
          : current !== null &&
              current.left === bounds.left &&
              current.top === bounds.top &&
              current.width === bounds.width &&
              current.height === bounds.height
            ? current
            : {
                left: bounds.left,
                top: bounds.top,
                width: bounds.width,
                height: bounds.height,
              },
      )
    }
    update()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(canvas)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [active, stackRef])

  return active ? box : null
}

// A card that appears, or a new cell, scrolls into view if the stack has
// grown past the canvas, and says so. A card that closes while it holds
// focus hands focus to the card now in its place, or else to the canvas
// (15.5-D). The card folds, and moves by its title bar or by the arrow keys
// on its Move button; Home on that button, or a double-click on the title
// bar, puts it back in the stack.
function CardSlot({
  children,
  onShown,
  placement,
}: {
  readonly children: (frame: CardFrame) => ReactNode
  readonly onShown?: (() => void) | undefined
  readonly placement: CardPlacement
}) {
  const ref = useRef<HTMLDivElement>(null)
  const positionId = useId()
  const dragRef = useRef<{
    x: number
    y: number
    place: CardPlace
    size: CardSize
    canvas: CardSize
    moving: boolean
  } | null>(null)
  // Whether each of the last two presses was on the title bar and left the
  // card where it was. A double-click puts the card back only after two such
  // presses: a press captures the pointer, so the double-click arrives at
  // the slot rather than where it was made, and a quick second drag from
  // where the first ended counts as a double-click too.
  const stillPressesRef = useRef<readonly boolean[]>([])
  // The card's own height while moved, which may be more than the room
  // below its place: it then slides up, as far as the canvas's top.
  const [cardHeight, setCardHeight] = useState(0)
  const { canvas, place, movable } = placement
  const floating = place !== null && canvas !== null
  const width = cardWidth(canvas)
  const drawn =
    place === null || canvas === null
      ? null
      : clampCardPlace(place, { width, height: cardHeight }, canvas)

  const shown = useEffectEvent(() => {
    if (!floating) ref.current?.scrollIntoView?.({ block: 'nearest' })
    onShown?.()
  })

  useEffect(() => {
    shown()
  }, [])

  useLayoutEffect(() => {
    const card = ref.current?.firstElementChild
    if (!floating || !(card instanceof HTMLElement)) return

    const update = () => {
      setCardHeight(card.offsetHeight)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(card)
    return () => {
      observer.disconnect()
    }
  }, [floating])

  // A layout cleanup runs while the card is still in the page.
  useLayoutEffect(() => {
    const slot = ref.current
    return () => {
      const stack = slot?.parentElement
      if (slot === null || stack === null || stack === undefined) return
      if (!slot.contains(document.activeElement)) return

      const index = [...stack.children].indexOf(slot)
      queueMicrotask(() => {
        const active = document.activeElement
        if (active !== null && active !== document.body) return

        const slots = stack.isConnected
          ? stack.querySelectorAll<HTMLElement>(':scope > .shell-card-slot')
          : []
        const next = slots[Math.min(index, slots.length - 1)]
        if (next !== undefined) {
          focusFirst(next)
          return
        }
        document.querySelector<HTMLElement>('.viewport-frame')?.focus()
      })
    }
  }, [])

  // Where the card is drawn in the canvas now, in the stack or moved, and
  // its size there.
  function measure(): {
    place: CardPlace
    size: CardSize
    canvas: CardSize
  } | null {
    const slot = ref.current
    const canvasElement = slot?.parentElement?.parentElement
    if (slot === null || canvasElement === null || canvasElement === undefined) {
      return null
    }
    const bounds = canvasElement.getBoundingClientRect()
    if (bounds.width === 0) return null
    const box = slot.getBoundingClientRect()
    const card = slot.firstElementChild
    const canvasSize = { width: bounds.width, height: bounds.height }
    return {
      place: { left: box.left - bounds.left, top: box.top - bounds.top },
      size: {
        width: cardWidth(canvasSize),
        height: card instanceof HTMLElement ? card.offsetHeight : box.height,
      },
      canvas: canvasSize,
    }
  }

  // The card's own title bar, less its buttons other than Move.
  function isTitleBar(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false
    const header = target.closest('.ui-card-header')
    if (header === null || header.parentElement !== ref.current?.firstElementChild) {
      return false
    }
    return target.closest('button:not(.shell-card-move), input, select, a[href]') === null
  }

  function recordPress(still: boolean) {
    stillPressesRef.current = [...stillPressesRef.current.slice(-1), still]
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!movable || event.button !== 0 || !isTitleBar(event.target)) {
      recordPress(false)
      return
    }
    const start = measure()
    if (start === null) return

    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = { x: event.clientX, y: event.clientY, ...start, moving: false }
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (drag === null) return

    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moving && Math.hypot(dx, dy) < CARD_MOVE_THRESHOLD) return

    drag.moving = true
    placement.onPlace(
      clampCardPlace(
        { left: drag.place.left + dx, top: drag.place.top + dy },
        drag.size,
        drag.canvas,
      ),
    )
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (drag === null) return
    dragRef.current = null
    recordPress(!drag.moving)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  function handleMoveKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Home') {
      event.preventDefault()
      placement.onPlace(null)
      return
    }

    const step = cardKeyStep(event.key)
    const start = step === undefined ? null : measure()
    if (step === undefined || start === null) return

    event.preventDefault()
    placement.onPlace(
      clampCardPlace(
        { left: start.place.left + step.left, top: start.place.top + step.top },
        start.size,
        start.canvas,
      ),
    )
  }

  const frame: CardFrame = {
    collapsed: placement.collapsed,
    onCollapsedChange: placement.onCollapsedChange,
    controls: movable ? (
      <IconButton
        className="shell-card-move"
        title={`Move the ${placement.name}: drag its title bar, or use the arrow keys. Home, or a double-click on the title bar, puts it back in the stack`}
        aria-label={`Move the ${placement.name}`}
        aria-describedby={positionId}
        icon={<GripIcon />}
        onKeyDown={handleMoveKeyDown}
      />
    ) : null,
  }

  const style: CSSProperties | undefined =
    !floating || drawn === null
      ? undefined
      : {
          left: canvas.left + drawn.left,
          top: canvas.top + drawn.top,
          width,
          maxHeight: Math.max(0, canvas.height - drawn.top - CARD_INSET),
        }

  return (
    <div
      ref={ref}
      className={classNames(
        'shell-card-slot',
        movable && 'is-movable',
        floating && 'is-floating',
        floating && placement.front && 'is-front',
      )}
      style={style}
      onPointerDownCapture={placement.onActivate}
      onFocus={placement.onActivate}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={() => {
        const presses = stillPressesRef.current
        if (!movable || place === null || presses.length < 2 || !presses.every(Boolean)) {
          return
        }
        placement.onPlace(null)
      }}
    >
      {children(frame)}
      {movable ? (
        <span id={positionId} className="visually-hidden" aria-live="polite">
          {cardPlaceDescription(floating ? drawn : null)}
        </span>
      ) : null}
    </div>
  )
}

function cellKey(card: CellCardModel): string {
  return `${card.kind}:${card.cell.id}`
}

function SelectionName({ card }: { readonly card: SelectionCardModel }) {
  const id = useId()

  return (
    <div className="shell-card-name">
      <label htmlFor={id}>{card.nameLabel}</label>
      <input
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={card.name}
        disabled={card.nameDisabled}
        title={card.nameLabel}
        onChange={(event) => {
          card.onNameChange(event.currentTarget.value)
        }}
      />
    </div>
  )
}

export function SelectionCard({
  card,
  frame,
}: {
  readonly card: SelectionCardModel
  readonly frame?: CardFrame | undefined
}) {
  if (card.variant === 'geometry') {
    return (
      <Card
        title="New shape"
        subtitle={card.status}
        closeTitle={card.closeTitle}
        onClose={card.onClose}
        className="shell-card"
        {...frame}
      >
        <SelectionName card={card} />
        <p className="shell-card-hint">
          Drag on the canvas to draw. The shape joins Annotations.
        </p>
      </Card>
    )
  }

  return <RegionSelectionCard card={card} frame={frame} />
}

type SelectionTab = 'genes' | 'elements' | 'lens'

function RegionSelectionCard({
  card,
  frame,
}: {
  readonly card: RegionSelectionCardModel
  readonly frame?: CardFrame | undefined
}) {
  const [tab, setTab] = useState<SelectionTab>('genes')
  const tabs: readonly { readonly id: SelectionTab; readonly label: string }[] = [
    { id: 'genes', label: 'Genes' },
    { id: 'elements', label: card.elementsLabel },
    ...(card.lens === null ? [] : [{ id: 'lens' as const, label: card.lens.label }]),
  ]
  const activeTab = tabs.some((candidate) => candidate.id === tab) ? tab : 'genes'

  return (
    <Card
      title={card.name.trim() === '' ? 'Selection' : card.name}
      subtitle={
        <span className={card.loading ? 'shell-card-status is-loading' : undefined}>
          {card.loading || card.summary === null ? card.status : card.summary}
        </span>
      }
      actions={<GoToButton title="Go to the selection" onGoTo={card.onGoTo} />}
      closeTitle={card.closeTitle}
      onClose={card.onClose}
      className="shell-card"
      {...frame}
    >
      <div className="shell-card-name-row">
        <SelectionName card={card} />
        {card.onSave === null ? null : (
          <Button
            title="Save the selection as a class"
            disabled={!card.ready}
            onClick={card.onSave}
          >
            Save Selection
          </Button>
        )}
      </div>
      <Tabs label="Selection details" tabs={tabs} active={activeTab} onChange={setTab}>
        {activeTab === 'genes' ? (
          <>
            <RoiGeneStatsPanel
              copy={card.genes.copy}
              elementPlural={card.genes.elementPlural}
              elementSingular={card.genes.elementSingular}
              state={card.genes.state}
              title={card.genes.title}
              reference={card.genes.reference}
              selectedGenes={card.genes.selectedGenes}
              onShowGene={card.genes.onShowGene}
              matrixLabel={card.genes.matrixLabel}
            />
            {card.genes.state.status === 'idle' ? (
              <p className="roi-gene-status" aria-live="polite">
                {card.genes.emptyMessage ?? card.status}
              </p>
            ) : null}
          </>
        ) : activeTab === 'elements' ? (
          <SelectionStatsList stats={card.stats} status={card.status} />
        ) : card.lens === null ? null : (
          <SelectionLens lens={card.lens} />
        )}
      </Tabs>
      {/* Secondary buttons, as in Cell Query and Plots (a11y-ui review
          ISS-158). */}
      <div className="shell-card-actions">
        {card.onView3d === undefined || card.onView3d === null ? null : (
          <Button
            title="Show the selection's transcripts at their depth, with the cells' outlines, in 3D"
            onClick={card.onView3d}
          >
            View in 3D
          </Button>
        )}
        {card.exports.map((action) => (
          <Button
            key={action.label}
            title={action.title}
            disabled={!card.ready || action.busy}
            onClick={action.onExport}
          >
            {action.busy ? (action.busyLabel ?? action.label) : action.label}
          </Button>
        ))}
        {card.redraw === undefined || card.redraw === null ? null : (
          <Button
            title="Draw the selection again, keeping its name and colour"
            aria-pressed={card.redraw.pressed}
            onClick={card.redraw.onRedraw}
          >
            Redraw
          </Button>
        )}
        <Button title="Delete selection" variant="danger" onClick={card.onDelete}>
          Delete
        </Button>
      </div>
    </Card>
  )
}

// A selection's cells tab, here and in a side-by-side panel's Selection card
// (plan 30): its stats, or its status until they are known.
export function SelectionStatsList({
  stats,
  status,
}: {
  readonly stats: readonly SelectionStat[]
  readonly status: string
}) {
  return stats.length === 0 ? (
    <p className="roi-gene-status">{status}</p>
  ) : (
    <dl className="roi-summary-list" aria-label="ROI summary">
      {stats.map((stat) => (
        <div key={stat.label}>
          <dt>{stat.label}</dt>
          <dd>{stat.value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function SelectionLens({ lens }: { readonly lens: SelectionLensModel }) {
  return (
    <div className="shell-card-lens">
      <Button
        title={`Summarise ${lens.label.toLowerCase()} in the selection with Magic Lens`}
        disabled={!lens.canRun}
        onClick={lens.onRun}
      >
        {lens.state.status === 'loading' ? 'Scanning…' : `Summarise ${lens.label}`}
      </Button>
      <MagicLensPanel state={lens.state} />
    </div>
  )
}

// Tabs with arrow-key movement between them; only the active panel renders.
export function Tabs<T extends string>({
  label,
  tabs,
  active,
  onChange,
  children,
}: {
  readonly label: string
  readonly tabs: readonly { readonly id: T; readonly label: string }[]
  readonly active: T
  readonly onChange: (tab: T) => void
  readonly children: ReactNode
}) {
  const baseId = useId()
  const tabRefs = useRef(new Map<T, HTMLButtonElement>())

  // Arrows move to the next or previous tab, Home and End to the first or
  // last, as the ARIA tabs pattern has it.
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((tab) => tab.id === active)
    const nextIndex =
      event.key === 'ArrowRight'
        ? index + 1
        : event.key === 'ArrowLeft'
          ? index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : undefined
    if (nextIndex === undefined) return

    const next = tabs[(nextIndex + tabs.length) % tabs.length]
    if (next === undefined) return

    event.preventDefault()
    onChange(next.id)
    tabRefs.current.get(next.id)?.focus()
  }

  return (
    <div className="shell-card-tabs">
      <div role="tablist" aria-label={label} onKeyDown={handleKeyDown}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            ref={(element) => {
              if (element === null) tabRefs.current.delete(tab.id)
              else tabRefs.current.set(tab.id, element)
            }}
            id={`${baseId}-${tab.id}-tab`}
            type="button"
            role="tab"
            title={`Show ${tab.label.toLowerCase()}`}
            aria-selected={tab.id === active}
            aria-controls={`${baseId}-panel`}
            tabIndex={tab.id === active ? 0 : -1}
            onClick={() => {
              onChange(tab.id)
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-${active}-tab`}
        className="shell-card-tab-panel"
      >
        {children}
      </div>
    </div>
  )
}

// Shows what the card is about (zoomToBbox, 15.2-E).
function GoToButton({
  title,
  onGoTo,
}: {
  readonly title: string
  readonly onGoTo: () => void
}) {
  return (
    <Button title={title} variant="ghost" className="shell-card-go-to" onClick={onGoTo}>
      Go To
    </Button>
  )
}

export function CellCard({
  card,
  unitLabel,
  frame,
}: {
  readonly card: CellCardModel
  readonly unitLabel?: string | undefined
  readonly frame?: CardFrame | undefined
}) {
  return (
    <Card
      title={card.title}
      subtitle={
        <span className={card.loading ? 'shell-card-status is-loading' : undefined}>
          {card.status}
        </span>
      }
      actions={
        <GoToButton
          title={`Go to the selected ${card.title.toLowerCase()}`}
          onGoTo={card.onGoTo}
        />
      }
      closeTitle={`Clear selected ${card.title.toLowerCase()}`}
      onClose={card.onClose}
      className="shell-card"
      {...frame}
    >
      {card.kind === 'boundary' ? (
        <BoundaryCellInfoPanel
          cell={card.cell}
          nuclei={card.nuclei}
          unitLabel={unitLabel}
          expressionStatus={card.expressionStatus}
          expressionProfileState={card.profileState}
          onLoadExpressionProfile={card.onLoadProfile}
        />
      ) : card.kind === 'bin' ? (
        <GridCellInfoPanel
          cell={card.cell}
          assignmentState={card.assignmentState}
          expressionStatus={card.expressionStatus}
          expressionProfileState={card.profileState}
          onLoadExpressionProfile={card.onLoadProfile}
        />
      ) : (
        <CellInfoPanel
          cell={card.cell}
          nuclei={card.nuclei}
          unitLabel={unitLabel}
          annotationLabels={card.annotationLabels}
          state={card.state}
          transcriptDistributionState={card.distributionState}
          transcriptDistributionVisible={card.distributionVisible}
          variant={card.variant}
          matrixLabel={card.matrixLabel}
        />
      )}
    </Card>
  )
}

export function TranscriptCard({
  card,
  frame,
}: {
  readonly card: TranscriptCardModel
  readonly frame?: CardFrame | undefined
}) {
  return (
    <Card
      title={card.title}
      actions={
        <GoToButton
          title={`Go to the pinned ${card.title.toLowerCase()}`}
          onGoTo={card.onGoTo}
        />
      }
      closeTitle="Clear pinned transcript"
      onClose={card.onClose}
      className="shell-card"
      {...frame}
    >
      <TranscriptInspectionPanel detail={card.detail} showFov={card.showFov} />
    </Card>
  )
}

export function MagicLensCard({
  card,
  frame,
}: {
  readonly card: MagicLensCardModel
  readonly frame?: CardFrame | undefined
}) {
  return (
    <Card
      title="Magic Lens"
      subtitle={
        <span className={card.loading ? 'shell-card-status is-loading' : undefined}>
          {card.status}
        </span>
      }
      closeTitle={card.scope === 'cursor' ? 'Turn off Magic Lens' : 'Clear Magic Lens'}
      onClose={card.onClose}
      className="shell-card"
      {...frame}
    >
      {card.state.status === 'idle' ? (
        <p className="shell-card-hint">
          Move the cursor over the tissue to summarise what is under the lens.
        </p>
      ) : (
        <MagicLensPanel state={card.state} />
      )}
    </Card>
  )
}
