// The slabs an OME-Zarr z-stack's volume is read in (`loadVolume`): each a
// slice of planes along z read with one zarr.get, one chunk deep so that each
// chunk is decoded once, or a shard deep where whole shards are read. With a
// plane stride only the chunks that hold a plane to read are read.

// Planes `start`, `start + step`… before `stop`.
export interface VolumeSlab {
  readonly start: number
  readonly stop: number
  readonly step: number
}

// A request costs about as long as reading this many more bytes: a host
// answering in ~150 ms, six requests at a time, at ~20 MB/s.
const REQUEST_BYTES = 512 * 1024

export function volumeSlabs(options: {
  // Planes in the level.
  readonly depth: number
  // Every so many planes are read, from the first.
  readonly planeStride: number
  // Planes in a chunk (an inner chunk, for a sharded level).
  readonly chunkDepth: number
  // Set when the level's shards can be read whole, one request each.
  readonly shards?: {
    readonly depth: number
    // A shard's bytes in one plane, and its chunks in one plane.
    readonly planeBytes: number
    readonly planeChunks: number
  }
}): VolumeSlab[] {
  const { depth, planeStride, chunkDepth, shards } = options
  const slabs: VolumeSlab[] = []

  if (shards === undefined) {
    for (let start = 0; start < depth; start += chunkDepth) {
      slabs.push(...chunkSlab(start, Math.min(depth, start + chunkDepth), planeStride))
    }

    return slabs
  }

  for (let start = 0; start < depth; start += shards.depth) {
    const stop = Math.min(depth, start + shards.depth)
    const chunked: VolumeSlab[] = []

    for (let chunk = start; chunk < stop; chunk += chunkDepth) {
      chunked.push(...chunkSlab(chunk, Math.min(stop, chunk + chunkDepth), planeStride))
    }

    if (chunked.length === 0) {
      continue
    }

    // Read chunk by chunk, a shard is a request for its index and one for
    // each chunk (and zarrita's HEAD for its length); whole, it is one
    // request, with the planes of the chunks that hold none to read.
    const unread = Math.max(0, stop - start - chunked.length * chunkDepth)
    const requests = chunked.length * shards.planeChunks + 2

    if (unread * shards.planeBytes <= (requests - 1) * REQUEST_BYTES) {
      slabs.push({ start, stop, step: 1 })
    } else {
      slabs.push(...chunked)
    }
  }

  return slabs
}

// The planes to read of the chunk [start, stop), as a slab; none when the
// stride skips it.
function chunkSlab(start: number, stop: number, planeStride: number): VolumeSlab[] {
  const first = Math.ceil(start / planeStride) * planeStride

  if (first >= stop) {
    return []
  }

  const last = first + Math.floor((stop - 1 - first) / planeStride) * planeStride
  return [{ start: first, stop: last + 1, step: planeStride }]
}

// The planes a slab reads.
export function slabPlanes(slab: VolumeSlab): number {
  return Math.ceil((slab.stop - slab.start) / slab.step)
}
