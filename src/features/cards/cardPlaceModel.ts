// Where a moved card sits: its distance from the canvas's left and top
// edges. A card not moved has no place and stays in the stack.
export interface CardPlace {
  readonly left: number
  readonly top: number
}

export interface CardSize {
  readonly width: number
  readonly height: number
}

// The canvas in the page, which a moved card is drawn over.
export interface CardCanvasBox extends CardSize {
  readonly left: number
  readonly top: number
}

// The stack's inset from the canvas's edges (--space-3), which a moved card
// also keeps clear.
export const CARD_INSET = 12
// The stack's card width (.shell-card-stack).
export const CARD_WIDTH = 360
// How far an arrow key on the Move button moves a card.
export const CARD_KEY_STEP = 20
// How far the pointer travels before the title bar moves a card, so a click
// that only brings a card forward leaves it where it is.
export const CARD_MOVE_THRESHOLD = 3

// Keeps a card inside the canvas at its full size where the canvas has room,
// as the floating windows do: a card with no room in its place slides toward
// the canvas's left or top edge, and one taller than the canvas sits at the
// top and scrolls.
export function clampCardPlace(
  place: CardPlace,
  size: CardSize,
  canvas: CardSize | null,
): CardPlace {
  const left =
    canvas === null
      ? place.left
      : Math.min(place.left, canvas.width - size.width - CARD_INSET)
  const top =
    canvas === null
      ? place.top
      : Math.min(place.top, canvas.height - size.height - CARD_INSET)
  return {
    left: Math.round(Math.max(CARD_INSET, left)),
    top: Math.round(Math.max(CARD_INSET, top)),
  }
}

// A moved card is as wide as the stack's cards, less the insets on a
// narrower canvas.
export function cardWidth(canvas: CardSize | null): number {
  return canvas === null
    ? CARD_WIDTH
    : Math.max(0, Math.min(CARD_WIDTH, canvas.width - 2 * CARD_INSET))
}

// How an arrow key on the Move button moves a card; undefined for other
// keys.
export function cardKeyStep(key: string): CardPlace | undefined {
  switch (key) {
    case 'ArrowLeft':
      return { left: -CARD_KEY_STEP, top: 0 }
    case 'ArrowRight':
      return { left: CARD_KEY_STEP, top: 0 }
    case 'ArrowUp':
      return { left: 0, top: -CARD_KEY_STEP }
    case 'ArrowDown':
      return { left: 0, top: CARD_KEY_STEP }
    default:
      return undefined
  }
}

// What the Move button reads: where the card is drawn, or that it is in the
// stack.
export function cardPlaceDescription(place: CardPlace | null): string {
  return place === null
    ? 'In the card stack'
    : `${place.top} px from the top, ${place.left} px from the left`
}
