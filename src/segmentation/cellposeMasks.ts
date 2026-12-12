// The steps of Cellpose's mask computation that cellpose-js leaves out,
// ported from Cellpose 4.2.1.1 (`cellpose/dynamics.py`, `cellpose/utils.py`;
// plan 45, D3): the flow-error check (`remove_bad_flow_masks`, with
// `masks_to_flows_gpu` and `flow_error`) and `fill_holes_and_remove_small_masks`.
// Masks are row-major label arrays, 0 for background.

// Labels in order of first appearance, from 1, as `fastremap.renumber` does
// (0 stays 0). Returns the number of labels.
export function renumberMasks(masks: Uint32Array): number {
  const remap = new Map<number, number>()
  let next = 1

  for (let index = 0; index < masks.length; index += 1) {
    const label = masks[index] ?? 0

    if (label === 0) {
      continue
    }

    let renumbered = remap.get(label)

    if (renumbered === undefined) {
      renumbered = next
      next += 1
      remap.set(label, renumbered)
    }

    masks[index] = renumbered
  }

  return next - 1
}

// Bounding boxes of labels 1..count, as `scipy.ndimage.find_objects` gives
// them: rows [y0, y1) and columns [x0, x1). A label with no pixel has y1 = 0.
export interface MaskBoxes {
  readonly y0: Int32Array
  readonly y1: Int32Array
  readonly x0: Int32Array
  readonly x1: Int32Array
}

export function maskBoxes(
  masks: Uint32Array,
  width: number,
  height: number,
  count: number,
): MaskBoxes {
  const y0 = new Int32Array(count).fill(height)
  const y1 = new Int32Array(count)
  const x0 = new Int32Array(count).fill(width)
  const x1 = new Int32Array(count)

  for (let y = 0; y < height; y += 1) {
    const row = y * width

    for (let x = 0; x < width; x += 1) {
      const label = masks[row + x] ?? 0

      if (label === 0 || label > count) {
        continue
      }

      const slot = label - 1

      if (y < (y0[slot] ?? 0)) y0[slot] = y
      if (y + 1 > (y1[slot] ?? 0)) y1[slot] = y + 1
      if (x < (x0[slot] ?? 0)) x0[slot] = x
      if (x + 1 > (x1[slot] ?? 0)) x1[slot] = x + 1
    }
  }

  return { y0, y1, x0, x1 }
}

// NumPy's `np.round`: halves to even.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value)
  const fraction = value - floor

  if (fraction > 0.5) return floor + 1
  if (fraction < 0.5) return floor
  return floor % 2 === 0 ? floor : floor + 1
}

// `get_centers`: each label's centre is the rounded mean of its pixels or,
// when that is not one of them, its pixel nearest the mean (the first in row
// order at the same distance). Also `ext`, the box height + width + 2.
function maskCenters(
  masks: Uint32Array,
  width: number,
  boxes: MaskBoxes,
  count: number,
): {
  readonly centerY: Int32Array
  readonly centerX: Int32Array
  readonly maxExt: number
} {
  const centerY = new Int32Array(count)
  const centerX = new Int32Array(count)
  let maxExt = 0

  for (let slot = 0; slot < count; slot += 1) {
    const label = slot + 1
    const y0 = boxes.y0[slot] ?? 0
    const y1 = boxes.y1[slot] ?? 0
    const x0 = boxes.x0[slot] ?? 0
    const x1 = boxes.x1[slot] ?? 0

    if (y1 <= y0) {
      continue
    }

    maxExt = Math.max(maxExt, y1 - y0 + (x1 - x0) + 2)
    let sumY = 0
    let sumX = 0
    let n = 0

    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        if (masks[y * width + x] === label) {
          sumY += y - y0
          sumX += x - x0
          n += 1
        }
      }
    }

    const meanY = roundHalfEven(sumY / n)
    const meanX = roundHalfEven(sumX / n)
    let cy = meanY
    let cx = meanX

    if (masks[(cy + y0) * width + cx + x0] !== label) {
      let best = Infinity

      // The pixel of the label closest to the mean, the first in raster
      // order of those as close.
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          if (masks[y * width + x] === label) {
            const distance = (x - x0 - meanX) ** 2 + (y - y0 - meanY) ** 2

            if (distance < best) {
              best = distance
              cy = y - y0
              cx = x - x0
            }
          }
        }
      }
    }

    centerY[slot] = cy + y0
    centerX[slot] = cx + x0
  }

  return { centerY, centerX, maxExt }
}

// Neighbour offsets of `masks_to_flows_gpu` (dy, dx), the pixel itself first.
const NEIGHBOUR_DY = [0, -1, 1, 0, 0, -1, -1, 1, 1] as const
const NEIGHBOUR_DX = [0, 0, 0, -1, 1, -1, 1, -1, 1] as const

// `masks_to_flows_gpu` for labels 1..count: heat diffused from each label's
// centre for 2 × the largest box extent iterations, in float64, and its
// gradient normalised to unit length. Returns the flows (dy, dx planes) at
// the mask pixels; 0 elsewhere.
export function masksToFlows(
  masks: Uint32Array,
  width: number,
  height: number,
  count: number,
  boxes: MaskBoxes = maskBoxes(masks, width, height, count),
): Float64Array {
  const flows = new Float64Array(2 * width * height)

  if (count === 0) {
    return flows
  }

  const { centerY, centerX, maxExt } = maskCenters(masks, width, boxes, count)
  const iterations = 2 * maxExt
  // Heat over the image padded by one pixel; background stays 0.
  const paddedWidth = width + 2
  const heat = new Float64Array(paddedWidth * (height + 2))

  // Each label diffuses on its own: a pixel averages only neighbours of its
  // label (over 9 always), so labels never exchange heat.
  for (let slot = 0; slot < count; slot += 1) {
    const label = slot + 1
    const y0 = boxes.y0[slot] ?? 0
    const y1 = boxes.y1[slot] ?? 0
    const x0 = boxes.x0[slot] ?? 0
    const x1 = boxes.x1[slot] ?? 0

    if (y1 <= y0) {
      continue
    }

    const pixels: number[] = []

    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        if (masks[y * width + x] === label) {
          pixels.push((y + 1) * paddedWidth + x + 1)
        }
      }
    }

    // A neighbour of another label (or background) reads the padded corner,
    // which is always 0.
    const neighbours = new Int32Array(pixels.length * 9)

    for (let index = 0; index < pixels.length; index += 1) {
      const padded = pixels[index] ?? 0
      const py = Math.floor(padded / paddedWidth)
      const px = padded - py * paddedWidth

      for (let k = 0; k < 9; k += 1) {
        const ny = py + (NEIGHBOUR_DY[k] ?? 0)
        const nx = px + (NEIGHBOUR_DX[k] ?? 0)
        const inside = ny >= 1 && ny <= height && nx >= 1 && nx <= width
        const same = inside && masks[(ny - 1) * width + (nx - 1)] === label
        neighbours[index * 9 + k] = same ? ny * paddedWidth + nx : 0
      }
    }

    const center = ((centerY[slot] ?? 0) + 1) * paddedWidth + (centerX[slot] ?? 0) + 1
    const next = new Float64Array(pixels.length)

    for (let iteration = 0; iteration < iterations; iteration += 1) {
      heat[center] = (heat[center] ?? 0) + 1

      for (let index = 0; index < pixels.length; index += 1) {
        const base = index * 9
        let sum = 0

        for (let k = 0; k < 9; k += 1) {
          sum += heat[neighbours[base + k] ?? 0] ?? 0
        }

        next[index] = sum / 9
      }

      for (let index = 0; index < pixels.length; index += 1) {
        heat[pixels[index] ?? 0] = next[index] ?? 0
      }
    }
  }

  const plane = width * height

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((masks[y * width + x] ?? 0) === 0) {
        continue
      }

      const padded = (y + 1) * paddedWidth + x + 1
      const dy = (heat[padded + paddedWidth] ?? 0) - (heat[padded - paddedWidth] ?? 0)
      const dx = (heat[padded + 1] ?? 0) - (heat[padded - 1] ?? 0)
      const norm = 1e-60 + Math.sqrt(dy * dy + dx * dx)
      flows[y * width + x] = dy / norm
      flows[plane + y * width + x] = dx / norm
    }
  }

  return flows
}

// `flow_error`: per label, the mean squared difference between the flows of
// its mask and the network's flows divided by 5. `networkFlows` holds the dy
// and dx planes (float32 values, as the network gives them).
export function flowErrors(
  masks: Uint32Array,
  width: number,
  height: number,
  count: number,
  networkFlows: Float32Array,
): Float64Array {
  const boxes = maskBoxes(masks, width, height, count)
  const maskFlows = masksToFlows(masks, width, height, count, boxes)
  const plane = width * height
  const sums = new Float64Array(count)
  const pixels = new Float64Array(count)

  for (let index = 0; index < plane; index += 1) {
    const label = masks[index] ?? 0

    if (label === 0) {
      continue
    }

    // NumPy divides the float32 array by 5 in float32.
    const netY = Math.fround((networkFlows[index] ?? 0) / 5)
    const netX = Math.fround((networkFlows[plane + index] ?? 0) / 5)
    const errorY = (maskFlows[index] ?? 0) - netY
    const errorX = (maskFlows[plane + index] ?? 0) - netX
    sums[label - 1] = (sums[label - 1] ?? 0) + errorY * errorY + errorX * errorX
    pixels[label - 1] = (pixels[label - 1] ?? 0) + 1
  }

  return sums.map((sum, slot) => sum / (pixels[slot] ?? 1))
}

// `remove_bad_flow_masks`'s last step: labels whose flow error is above
// `threshold` set to 0, then renumbered. Returns the number of labels left.
export function removeBadFlowMasks(
  masks: Uint32Array,
  errors: Float64Array,
  threshold: number,
): number {
  for (let index = 0; index < masks.length; index += 1) {
    const label = masks[index] ?? 0

    if (label !== 0 && (errors[label - 1] ?? 0) > threshold) {
      masks[index] = 0
    }
  }

  return renumberMasks(masks)
}

// Labels with fewer than `minSize` pixels set to 0, then renumbered.
function removeSmallMasks(masks: Uint32Array, minSize: number): number {
  const counts = new Map<number, number>()

  for (const label of masks) {
    if (label !== 0) {
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }

  for (let index = 0; index < masks.length; index += 1) {
    const label = masks[index] ?? 0

    if (label !== 0 && (counts.get(label) ?? 0) < minSize) {
      masks[index] = 0
    }
  }

  return renumberMasks(masks)
}

// `fill_voids.fill` on one label inside its box: background not reached from
// the box's border through 4-connected background is a hole.
function fillLabelHoles(
  masks: Uint32Array,
  width: number,
  label: number,
  y0: number,
  y1: number,
  x0: number,
  x1: number,
  newLabel: number,
): void {
  const boxWidth = x1 - x0
  const boxHeight = y1 - y0
  // 0: not the label, not reached; 1: the label; 2: reached from the border.
  const state = new Uint8Array(boxWidth * boxHeight)
  const stack: number[] = []

  for (let y = 0; y < boxHeight; y += 1) {
    for (let x = 0; x < boxWidth; x += 1) {
      if (masks[(y + y0) * width + x + x0] === label) {
        state[y * boxWidth + x] = 1
      }
    }
  }

  const reach = (index: number) => {
    if (state[index] === 0) {
      state[index] = 2
      stack.push(index)
    }
  }

  for (let x = 0; x < boxWidth; x += 1) {
    reach(x)
    reach((boxHeight - 1) * boxWidth + x)
  }

  for (let y = 0; y < boxHeight; y += 1) {
    reach(y * boxWidth)
    reach(y * boxWidth + boxWidth - 1)
  }

  while (stack.length > 0) {
    const index = stack.pop() ?? 0
    const y = Math.floor(index / boxWidth)
    const x = index - y * boxWidth

    if (x > 0) reach(index - 1)
    if (x < boxWidth - 1) reach(index + 1)
    if (y > 0) reach(index - boxWidth)
    if (y < boxHeight - 1) reach(index + boxWidth)
  }

  for (let y = 0; y < boxHeight; y += 1) {
    for (let x = 0; x < boxWidth; x += 1) {
      if (state[y * boxWidth + x] !== 2) {
        masks[(y + y0) * width + x + x0] = newLabel
      }
    }
  }
}

// `fill_holes_and_remove_small_masks`: small labels removed, each label's
// holes filled in label order (a hole may hold another label, which it
// takes over), and small labels removed again. `minSize` 0 or less only
// fills holes, and, as in Cellpose, leaves a gap in the numbering where a
// label was taken over. Returns the highest label.
export function fillHolesAndRemoveSmallMasks(
  masks: Uint32Array,
  width: number,
  height: number,
  minSize: number,
): number {
  const labels = minSize > 0 ? removeSmallMasks(masks, minSize) : highestLabel(masks)
  const boxes = maskBoxes(masks, width, height, labels)
  let next = 0

  for (let slot = 0; slot < labels; slot += 1) {
    const y0 = boxes.y0[slot] ?? 0
    const y1 = boxes.y1[slot] ?? 0

    if (y1 <= y0) {
      continue
    }

    next += 1
    fillLabelHoles(
      masks,
      width,
      slot + 1,
      y0,
      y1,
      boxes.x0[slot] ?? 0,
      boxes.x1[slot] ?? 0,
      next,
    )
  }

  return minSize > 0 ? removeSmallMasks(masks, minSize) : next
}

function highestLabel(masks: Uint32Array): number {
  let highest = 0

  for (const label of masks) {
    if (label > highest) highest = label
  }

  return highest
}
