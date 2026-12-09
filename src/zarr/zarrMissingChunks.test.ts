import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearMissingZarrChunks,
  dismissRefusedZarrChunksNotice,
  missingZarrChunks,
  missingZarrChunksNotice,
  recordMissingZarrChunk,
  showsRefusedZarrChunksNotice,
  subscribeMissingZarrChunks,
  type MissingZarrChunks,
} from './zarrMissingChunks'

const STORE = 'https://example.test/sample.sdata'

describe('missing Zarr chunks', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clearMissingZarrChunks()
  })

  afterEach(() => {
    clearMissingZarrChunks()
    vi.useRealTimers()
  })

  it('announces chunks found together once', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeMissingZarrChunks(listener)

    recordMissingZarrChunk({ store: STORE, key: 'images/he/s0/c/0/0/0', status: 404 })
    recordMissingZarrChunk({ store: STORE, key: 'images/he/s0/c/0/0/1', status: 404 })
    // A chunk read again is kept once.
    recordMissingZarrChunk({ store: STORE, key: 'images/he/s0/c/0/0/0', status: 404 })

    expect(missingZarrChunks().chunks).toEqual([])
    vi.advanceTimersByTime(250)

    expect(listener).toHaveBeenCalledTimes(1)
    expect(missingZarrChunks()).toMatchObject({ refused: 0, truncated: false })
    expect(missingZarrChunks().chunks.map((chunk) => chunk.key)).toEqual([
      'images/he/s0/c/0/0/0',
      'images/he/s0/c/0/0/1',
    ])
    unsubscribe()
  })

  it('keeps the view notice of refused chunks dismissed until cleared', () => {
    recordMissingZarrChunk({ store: STORE, key: 'X/c/0/0', status: 404 })
    vi.advanceTimersByTime(250)
    // Chunks the host does not have (404) are only listed in the notes.
    expect(showsRefusedZarrChunksNotice(missingZarrChunks())).toBe(false)

    recordMissingZarrChunk({ store: STORE, key: 'X/c/0/1', status: 403 })
    vi.advanceTimersByTime(250)
    expect(showsRefusedZarrChunksNotice(missingZarrChunks())).toBe(true)

    dismissRefusedZarrChunksNotice()
    recordMissingZarrChunk({ store: STORE, key: 'X/c/1/0', status: 403 })
    vi.advanceTimersByTime(250)
    expect(showsRefusedZarrChunksNotice(missingZarrChunks())).toBe(false)

    clearMissingZarrChunks()
    expect(missingZarrChunks().chunks).toEqual([])
    recordMissingZarrChunk({ store: STORE, key: 'X/c/0/1', status: 403 })
    vi.advanceTimersByTime(250)
    expect(showsRefusedZarrChunksNotice(missingZarrChunks())).toBe(true)
  })

  it('stops listing chunks after 1,000', () => {
    for (let index = 0; index < 1_005; index += 1) {
      recordMissingZarrChunk({ store: STORE, key: `X/c/${index}/0`, status: 404 })
    }
    vi.advanceTimersByTime(250)

    expect(missingZarrChunks().chunks).toHaveLength(1_000)
    expect(missingZarrChunks().truncated).toBe(true)
    expect(missingZarrChunksNotice(missingZarrChunks())?.message).toMatch(
      /^1,000\+ Zarr chunks the host did not return/,
    )
  })
})

describe('missing Zarr chunks notice', () => {
  it('says nothing when no chunk is missing', () => {
    expect(missingZarrChunksNotice(missing([]))).toBeNull()
  })

  it('names refused chunks and lists the first by store', () => {
    expect(
      missingZarrChunksNotice(
        missing([
          { store: STORE, key: 'tables/table/obs/_index/mask/c/0', status: 403 },
          { store: STORE, key: 'tables/table/obs/region/codes/c/0', status: 403 },
          { store: STORE, key: 'tables/table/var/Name/mask/c/0', status: 403 },
          { store: `${STORE}/images/he`, key: 's0/c/0/0/0', status: 404 },
        ]),
      ),
    ).toEqual({
      source: 'Zarr chunks',
      message:
        "4 Zarr chunks the host did not return were read as their arrays' fill value. 3 were refused with HTTP 403, which this host also answers for files it does not have.",
      action:
        'Zarr writers leave out chunks that hold only the fill value, but an interrupted upload reads the same way. Diagnose Dataset checks the store.',
      detail: `${STORE}: tables/table/obs/_index/mask/c/0, tables/table/obs/region/codes/c/0, tables/table/var/Name/mask/c/0; ${STORE}/images/he: s0/c/0/0/0`,
    })
  })

  it('counts chunks past the eighth', () => {
    const notice = missingZarrChunksNotice(
      missing(
        Array.from({ length: 10 }, (_, index) => ({
          store: STORE,
          key: `X/c/${index}`,
          status: 403 as const,
        })),
      ),
    )

    expect(notice?.message).toContain(' All were refused with HTTP 403')
    expect(notice?.detail).toBe(
      `${STORE}: X/c/0, X/c/1, X/c/2, X/c/3, X/c/4, X/c/5, X/c/6, X/c/7, and 2 more`,
    )
  })

  it('reads one chunk in the singular', () => {
    expect(
      missingZarrChunksNotice(missing([{ store: STORE, key: 'X/0', status: 403 }]))
        ?.message,
    ).toBe(
      "1 Zarr chunk the host did not return was read as its array's fill value. It was refused with HTTP 403, which this host also answers for files it does not have.",
    )
  })
})

function missing(chunks: MissingZarrChunks['chunks']): MissingZarrChunks {
  return {
    chunks,
    refused: chunks.filter((chunk) => chunk.status === 403).length,
    truncated: false,
    updatedAt: 0,
    refusedNoticeDismissed: false,
  }
}
