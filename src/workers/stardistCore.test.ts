import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { ModelStore, PinnedModel } from '../segmentation/modelStore'
import { STARDIST_MODEL } from '../segmentation/stardistSettings'
import { stardistHandler, type StardistRuntime } from './stardistCore'
import type { StardistWorkerResponse } from './stardistMessages'

// The StarDist worker's core (plan 46, D5, D7) with a stand-in network: the
// model read once, the network run tile by tile, and only the candidates
// above the floor returned.

const WEIGHTS_BYTES = Uint8Array.from({ length: 64 }, (_unused, index) => index)
const WEIGHTS: PinnedModel = {
  name: 'StarDist',
  url: 'https://models.test/stardist.onnx',
  bytes: WEIGHTS_BYTES.length,
  sha256: createHash('sha256').update(WEIGHTS_BYTES).digest('hex'),
}

// A network that finds one nucleus where the input is brightest: a
// probability of 0.9 at that grid pixel, 0.05 elsewhere, rays of 3.
function runtime(): StardistRuntime & {
  readonly createSession: ReturnType<typeof vi.fn>
} {
  return {
    createSession: vi.fn(() =>
      Promise.resolve({
        run: (tile: Float32Array, height: number, width: number) => {
          const gridWidth = width / 2
          const cells = (height / 2) * gridWidth
          let brightest = 0
          tile.forEach((value, index) => {
            if (value > (tile[brightest] ?? 0)) brightest = index
          })
          const prob = new Float32Array(cells).fill(0.05)
          const y = Math.floor(Math.floor(brightest / width) / 2)
          const x = Math.floor((brightest % width) / 2)
          prob[y * gridWidth + x] = 0.9
          return Promise.resolve({
            prob,
            dist: new Float32Array(cells * STARDIST_MODEL.nRays).fill(3),
          })
        },
      }),
    ),
  }
}

function emptyStore(): ModelStore {
  return {
    read: () => Promise.resolve(null),
    write: vi.fn(() => Promise.resolve()),
    has: () => Promise.resolve(false),
    remove: () => Promise.resolve(),
  }
}

function image(width: number, height: number, bright: [number, number]): Float32Array {
  const pixels = new Float32Array(width * height)
  pixels[bright[0] * width + bright[1]] = 1
  return pixels
}

function setup(fetcher: typeof fetch) {
  const posted: StardistWorkerResponse[] = []
  const network = runtime()
  const handle = stardistHandler(
    (response) => {
      posted.push(response)
    },
    { runtime: network, store: emptyStore(), weights: WEIGHTS, fetcher, now: () => 0 },
  )
  const predict = (id: number, bright: [number, number]) =>
    handle({
      type: 'predict',
      id,
      image: image(40, 36, bright),
      width: 40,
      height: 36,
      nTiles: [1, 1],
      floor: 0.1,
    })

  return { posted, network, predict }
}

describe('stardistHandler', () => {
  it('downloads the model once and returns the candidates above the floor', async () => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(WEIGHTS_BYTES.slice())),
    )
    const { posted, network, predict } = setup(fetcher)

    await predict(1, [10, 20])
    await predict(2, [30, 6])

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(network.createSession).toHaveBeenCalledTimes(1)
    expect(
      posted.map((response) => `${response.type}:${response.id.toString()}`),
    ).toEqual([
      'download:1',
      'status:1',
      'tile:1',
      'candidates:1',
      'tile:2',
      'candidates:2',
    ])

    const candidates = posted.filter((response) => response.type === 'candidates')
    // One candidate each, at the grid pixel of the bright pixel, in the
    // image's pixels (the input is padded to 48 × 48).
    expect(candidates.map((response) => [...response.points])).toEqual([
      [10, 20],
      [30, 6],
    ])
    expect(candidates.map((response) => [...response.prob])).toEqual([
      [Math.fround(0.9)],
      [Math.fround(0.9)],
    ])
    expect(candidates[0]?.dist).toHaveLength(STARDIST_MODEL.nRays)
  })

  it('says why a download failed, and tries again with the next prediction', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 503, statusText: '' }))
      .mockResolvedValue(new Response(WEIGHTS_BYTES.slice()))
    const { posted, predict } = setup(fetcher)

    await predict(1, [10, 20])
    expect(posted.at(-1)).toEqual({
      type: 'error',
      id: 1,
      message: 'StarDist could not be downloaded: models.test answered 503.',
    })

    await predict(2, [10, 20])
    expect(posted.at(-1)?.type).toBe('candidates')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
