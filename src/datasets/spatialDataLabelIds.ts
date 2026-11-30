// Label rasters kept as ids for drawing, not as outlines: the distinct labels
// of a window and, for each pixel, which of them it holds. A pixel costs two
// bytes (four past 65,535 labels in one window), against the eight a decoded
// float window costs, and colouring one is a lookup into a palette made per
// label, so a new colour reads no chunk again.

export interface PackedLabelIds {
  // The distinct non-zero ids in the window, in order of first appearance.
  // Float64 holds every id exactly up to 2^53, as the tables that name them
  // do.
  readonly labels: Float64Array
  // Pixel i (row by row) holds `labels[slots[i] - 1]`; 0 is background.
  readonly slots: Uint16Array | Uint32Array
  readonly width: number
  readonly height: number
}

const MAX_NARROW_SLOTS = 0xffff

// Packs a window of label values, row by row, as read by `labelWindow`.
export function packLabelIds(
  window: ArrayLike<number>,
  width: number,
  height: number,
): PackedLabelIds {
  const pixels = width * height
  let slots: Uint16Array | Uint32Array = new Uint16Array(pixels)
  const slotOfLabel = new Map<number, number>()
  const labels: number[] = []
  // Labels come in runs, so the last one answers most pixels without a lookup.
  let runLabel = 0
  let runSlot = 0

  for (let index = 0; index < pixels; index += 1) {
    const label = window[index] ?? 0

    if (label === 0) {
      continue
    }

    if (label !== runLabel) {
      let slot = slotOfLabel.get(label)

      if (slot === undefined) {
        labels.push(label)
        slot = labels.length
        slotOfLabel.set(label, slot)

        if (slot > MAX_NARROW_SLOTS && slots instanceof Uint16Array) {
          slots = Uint32Array.from(slots)
        }
      }

      runLabel = label
      runSlot = slot
    }

    slots[index] = runSlot
  }

  return { labels: Float64Array.from(labels), slots, width, height }
}

// The label at a pixel of the window, 0 for background.
export function labelIdAt(ids: PackedLabelIds, x: number, y: number): number {
  const slot = ids.slots[y * ids.width + x] ?? 0
  return slot === 0 ? 0 : (ids.labels[slot - 1] ?? 0)
}
