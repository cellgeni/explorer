import type { LabelLevelGeometry } from './spatialDataLabels'
import type { PackedLabelIds } from './spatialDataLabelIds'

// The centroids of a labels element's labels, for a table that annotates the
// labels without obsm coordinates: one pass over a whole level, chunk by
// chunk, averaging each label's pixel centres. The level is the finest whose
// pixels fit LABEL_CENTROID_MAX_PIXELS; a coarser level's pyramid sampling
// moves centroids by a few level-0 pixels and can drop the smallest labels,
// whose rows are then left unplaced.

// A 5,120² level: 400 chunks of 256², about 13 MB for the 78,890-cell
// SE_ISS mouse store.
export const LABEL_CENTROID_MAX_PIXELS = 32_000_000

const CHUNKS_IN_FLIGHT = 6

export interface LabelCentroidSource {
  readonly levels: readonly LabelLevelGeometry[]
  ids(
    level: number,
    col: number,
    row: number,
    options: { readonly signal?: AbortSignal },
  ): Promise<PackedLabelIds & { readonly x0: number; readonly y0: number }>
}

export interface LabelCentroids {
  readonly level: number
  readonly chunks: number
  // Label -> index into `xy`.
  readonly indexOf: ReadonlyMap<number, number>
  // x, y per label, in element (level-0) coordinates.
  readonly xy: Float64Array
}

// The finest level whose pixels fit `maxPixels`, else the coarsest.
export function labelCentroidLevel(
  levels: readonly LabelLevelGeometry[],
  maxPixels = LABEL_CENTROID_MAX_PIXELS,
): number {
  const fits = levels.findIndex((level) => level.width * level.height <= maxPixels)
  return fits >= 0 ? fits : Math.max(0, levels.length - 1)
}

export async function readLabelCentroids(
  source: LabelCentroidSource,
  options: {
    readonly signal?: AbortSignal
    readonly maxPixels?: number
  } = {},
): Promise<LabelCentroids> {
  const level = labelCentroidLevel(source.levels, options.maxPixels)
  const meta = source.levels[level]

  if (meta === undefined) {
    throw new Error('SpatialData labels have no levels.')
  }

  const cols = Math.ceil(meta.width / meta.chunkWidth)
  const rows = Math.ceil(meta.height / meta.chunkHeight)
  const indexOf = new Map<number, number>()
  let counts: Float64Array = new Float64Array(1024)
  let sumX: Float64Array = new Float64Array(1024)
  let sumY: Float64Array = new Float64Array(1024)

  const add = (chunk: PackedLabelIds & { readonly x0: number; readonly y0: number }) => {
    // Sums per slot first: a chunk holds few labels, met in runs.
    const slotCount = chunk.labels.length + 1
    const slotPixels = new Float64Array(slotCount)
    const slotX = new Float64Array(slotCount)
    const slotY = new Float64Array(slotCount)

    for (let y = 0; y < chunk.height; y += 1) {
      const offset = y * chunk.width

      for (let x = 0; x < chunk.width; x += 1) {
        const slot = chunk.slots[offset + x] ?? 0

        if (slot !== 0) {
          slotPixels[slot] = (slotPixels[slot] ?? 0) + 1
          slotX[slot] = (slotX[slot] ?? 0) + x
          slotY[slot] = (slotY[slot] ?? 0) + y
        }
      }
    }

    for (let slot = 1; slot < slotCount; slot += 1) {
      const pixels = slotPixels[slot] ?? 0

      if (pixels === 0) {
        continue
      }

      const label = chunk.labels[slot - 1] ?? 0
      let index = indexOf.get(label)

      if (index === undefined) {
        index = indexOf.size
        indexOf.set(label, index)

        if (index >= counts.length) {
          counts = grown(counts)
          sumX = grown(sumX)
          sumY = grown(sumY)
        }
      }

      counts[index] = (counts[index] ?? 0) + pixels
      // Pixel centres: column + 0.5 in the level.
      sumX[index] = (sumX[index] ?? 0) + (slotX[slot] ?? 0) + pixels * (chunk.x0 + 0.5)
      sumY[index] = (sumY[index] ?? 0) + (slotY[slot] ?? 0) + pixels * (chunk.y0 + 0.5)
    }
  }

  let next = 0
  const lane = async () => {
    while (next < cols * rows) {
      const chunk = next
      next += 1
      options.signal?.throwIfAborted()
      add(
        await source.ids(
          level,
          chunk % cols,
          Math.floor(chunk / cols),
          options.signal === undefined ? {} : { signal: options.signal },
        ),
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHUNKS_IN_FLIGHT, cols * rows) }, lane))

  const xy = new Float64Array(indexOf.size * 2)

  for (let index = 0; index < indexOf.size; index += 1) {
    const pixels = counts[index] ?? 0
    xy[index * 2] = ((sumX[index] ?? 0) / pixels) * meta.scaleX
    xy[index * 2 + 1] = ((sumY[index] ?? 0) / pixels) * meta.scaleY
  }

  return { level, chunks: cols * rows, indexOf, xy }
}

export function labelCentroid(
  centroids: LabelCentroids,
  label: number,
): { readonly x: number; readonly y: number } | undefined {
  const index = centroids.indexOf.get(label)

  return index === undefined
    ? undefined
    : {
        x: centroids.xy[index * 2] ?? Number.NaN,
        y: centroids.xy[index * 2 + 1] ?? Number.NaN,
      }
}

function grown(values: Float64Array): Float64Array {
  const next = new Float64Array(values.length * 2)
  next.set(values)
  return next
}
