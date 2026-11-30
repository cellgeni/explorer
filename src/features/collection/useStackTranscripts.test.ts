import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { micrometers, type BBox } from '../../data/coords'
import type {
  TranscriptGridLevelMetadata,
  TranscriptPoint,
} from '../../data/transcriptOverlay'
import type { PreviewBounds } from './collectionPreviewData'
import { stackTranscriptShare, stackTranscriptBudgets } from './stackTranscriptsModel'
import {
  useStackTranscripts,
  type StackTranscriptLoaders,
  type StackTranscriptSupport,
} from './useStackTranscripts'

const URL = 'https://example.test/xenium'
// Four cells; the first three are in the view below.
const POSITIONS = new Float32Array([0, 0, 10, 20, 30, 40, 5000, 5000])
const VIEW: PreviewBounds = { minX: -50, maxX: 50, minY: -25, maxY: 50 }
const GENES = ['SNAP25']
const SHARE = stackTranscriptShare(1, stackTranscriptBudgets(100_000))

function point(x: number, y: number): TranscriptPoint {
  return {
    id: `${x}:${y}`,
    cellId: null,
    featureName: 'SNAP25',
    fovName: null,
    position: { x: micrometers(x), y: micrometers(y) },
    qv: 30,
  }
}

// One 100 µm tile at (0, 0) holding `count` transcripts.
function gridCounts(count: number): TranscriptGridLevelMetadata {
  return {
    level: 0,
    tileSizeMicrometers: 100,
    gridKeys: ['0,0'],
    transcriptCounts: [count],
  }
}

function loaders(
  support: StackTranscriptSupport = { available: true },
  points: readonly TranscriptPoint[] = [point(1, 2), point(3, 4)],
  hitPointLimit = false,
) {
  const release = vi.fn()
  const value = {
    transcriptSupport: vi.fn(() => Promise.resolve(support)),
    loadTranscripts: vi.fn<StackTranscriptLoaders['loadTranscripts']>(() =>
      Promise.resolve({ points, hitPointLimit }),
    ),
    retainDataset: vi.fn(() => release),
  } satisfies StackTranscriptLoaders

  return { loaders: value, release }
}

function render(
  value: StackTranscriptLoaders,
  props: Partial<Parameters<typeof useStackTranscripts>[0]> = {},
) {
  return renderHook(
    (hookProps: Parameters<typeof useStackTranscripts>[0]) =>
      useStackTranscripts(hookProps),
    {
      initialProps: {
        url: URL,
        enabled: true,
        loaders: value,
        positions: POSITIONS,
        view: VIEW,
        genes: GENES,
        share: SHARE,
        ...props,
      },
    },
  )
}

describe('useStackTranscripts', () => {
  it('reads and keeps nothing while it is off', async () => {
    const { loaders: value } = loaders()
    const { result } = render(value, { enabled: false })

    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(result.current.status).toBe('idle')
    expect(value.transcriptSupport).not.toHaveBeenCalled()
    expect(value.retainDataset).not.toHaveBeenCalled()
  })

  it('reads the genes’ transcripts for the view once the camera has rested', async () => {
    const { loaders: value, release } = loaders()
    const { result, unmount } = render(value)

    expect(result.current.status).toBe('checking')
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    expect(value.loadTranscripts).toHaveBeenCalledTimes(1)
    const [url, box, options] = value.loadTranscripts.mock.calls[0] as [
      string,
      BBox,
      { signal: AbortSignal; pointLimit: number; featureNames: string[] },
    ]
    expect(url).toBe(URL)
    expect(box).toEqual({ minX: -50, maxX: 50, minY: -25, maxY: 50 })
    // The section's share of the stack's points, for the selected genes.
    expect(options.pointLimit).toBe(100_000)
    expect(options.featureNames).toEqual(GENES)
    expect(result.current.transcripts?.count).toBe(2)
    expect(result.current.transcripts?.capped).toBe(false)
    expect(value.retainDataset).toHaveBeenCalledWith(URL)

    unmount()
    expect(release).toHaveBeenCalled()
  })

  it('says the read stopped at its share of the points', async () => {
    const { loaders: value } = loaders({ available: true }, [point(1, 2)], true)
    const { result } = render(value, {
      share: stackTranscriptShare(7, stackTranscriptBudgets(70)),
    })

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    expect(result.current.transcripts?.capped).toBe(true)
    const options = value.loadTranscripts.mock.calls[0]?.[2] as { pointLimit: number }
    expect(options.pointLimit).toBe(10)
  })

  it('reads nothing for a platform without transcripts, and says why', async () => {
    const { loaders: value } = loaders({
      available: false,
      reason: 'SpatialData datasets have no transcripts to read',
    })
    const { result } = render(value)

    await waitFor(() => {
      expect(result.current.status).toBe('unavailable')
    })
    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(result.current.reason).toBe('SpatialData datasets have no transcripts to read')
    expect(value.loadTranscripts).not.toHaveBeenCalled()
  })

  it('asks for genes before it reads', async () => {
    const { loaders: value } = loaders()
    const { result } = render(value, { genes: [] })

    await waitFor(() => {
      expect(result.current.status).toBe('genes')
    })
    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(value.loadTranscripts).not.toHaveBeenCalled()
  })

  it('reads only while the tiles in view hold few enough transcripts', async () => {
    // The view takes a quarter of the 100 µm tile.
    const view = { minX: 0, maxX: 50, minY: 0, maxY: 50 }
    const crowded = loaders({ available: true, gridCounts: gridCounts(400_000) })
    const first = render(crowded.loaders, {
      view,
      share: stackTranscriptShare(2, stackTranscriptBudgets(100_000)),
    })

    await waitFor(() => {
      expect(first.result.current.status).toBe('zoom')
    })
    // 400,000 over a quarter of a tile is 100,000, over a share of 50,000.
    expect(first.result.current.transcriptsInView).toBe(100_000)
    expect(first.result.current.cellsInView).toBe(3)
    expect(crowded.loaders.loadTranscripts).not.toHaveBeenCalled()

    // A tile with a tenth of them is within the share.
    const sparse = loaders({ available: true, gridCounts: gridCounts(40_000) })
    const second = render(sparse.loaders, {
      view,
      share: stackTranscriptShare(2, stackTranscriptBudgets(100_000)),
    })

    await waitFor(() => {
      expect(second.result.current.status).toBe('ready')
    })
    expect(second.result.current.transcriptsInView).toBe(10_000)
  })

  it('holds a platform whose tiles it cannot count to the cells in view', async () => {
    const { loaders: value } = loaders({ available: true })
    const { result } = render(value, {
      share: { points: 1000, scanned: 1000, cells: 2 },
    })

    await waitFor(() => {
      expect(result.current.status).toBe('zoom')
    })

    // Three cells are in view.
    expect(result.current.cellsInView).toBe(3)
    expect(result.current.transcriptsInView).toBeNull()
    expect(value.loadTranscripts).not.toHaveBeenCalled()
  })

  it('stops a read when the view moves on, and keeps the points until the next ones come', async () => {
    const { loaders: value } = loaders()
    const signals: AbortSignal[] = []
    let finish: (value: {
      points: TranscriptPoint[]
      hitPointLimit: boolean
    }) => void = () => {}
    value.loadTranscripts
      .mockImplementationOnce((_url, _box, options) => {
        signals.push((options as { signal: AbortSignal }).signal)
        return Promise.resolve({ points: [point(1, 2)], hitPointLimit: false })
      })
      .mockImplementationOnce(
        (_url, _box, options) =>
          new Promise((resolve) => {
            signals.push((options as { signal: AbortSignal }).signal)
            finish = resolve
          }),
      )
      .mockImplementation((_url, _box, options) => {
        signals.push((options as { signal: AbortSignal }).signal)
        return Promise.resolve({ points: [point(9, 9)], hitPointLimit: false })
      })
    const { result, rerender } = render(value)

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    const moved = { ...VIEW, minX: -40 }
    rerender({
      url: URL,
      enabled: true,
      loaders: value,
      positions: POSITIONS,
      view: moved,
      genes: GENES,
      share: SHARE,
    })
    await waitFor(() => {
      expect(result.current.status).toBe('loading')
    })
    // The points of the last read stay while the next is read.
    expect(result.current.transcripts?.count).toBe(1)

    rerender({
      url: URL,
      enabled: true,
      loaders: value,
      positions: POSITIONS,
      view: { ...VIEW, minX: -30 },
      genes: GENES,
      share: SHARE,
    })
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })

    expect(signals[1]?.aborted).toBe(true)
    expect(result.current.transcripts?.positions[0]).toBe(9)
    finish({ points: [], hitPointLimit: false })
  })

  it('reads a view only once', async () => {
    const { loaders: value } = loaders()
    const { result, rerender } = render(value)

    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
    // The same view as new objects, as each render of the stack makes.
    rerender({
      url: URL,
      enabled: true,
      loaders: value,
      positions: POSITIONS,
      view: { ...VIEW },
      genes: [...GENES],
      share: { ...SHARE },
    })
    await new Promise((resolve) => setTimeout(resolve, 300))

    expect(value.loadTranscripts).toHaveBeenCalledTimes(1)
  })

  it('draws and says nothing of a section none of which is in view', async () => {
    const { loaders: value } = loaders()
    const { result } = render(value, { view: null })

    await waitFor(() => {
      expect(value.transcriptSupport).toHaveBeenCalled()
    })
    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(result.current.status).toBe('idle')
    expect(value.loadTranscripts).not.toHaveBeenCalled()
  })

  it('says why a read failed, and reads again for the next view', async () => {
    const { loaders: value } = loaders()
    value.loadTranscripts.mockRejectedValueOnce(new Error('503 from the bucket'))
    const { result, rerender } = render(value)

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })
    expect(result.current.reason).toBe('503 from the bucket')

    rerender({
      url: URL,
      enabled: true,
      loaders: value,
      positions: POSITIONS,
      view: { ...VIEW, minX: -45 },
      genes: GENES,
      share: SHARE,
    })
    await waitFor(() => {
      expect(result.current.status).toBe('ready')
    })
  })
})
