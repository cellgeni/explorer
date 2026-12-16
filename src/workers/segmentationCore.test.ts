import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CELLPOSE_MASK_SETTINGS } from '../segmentation/cellposeSettings'
import { STARDIST_CANDIDATE_FLOOR } from '../segmentation/stardistSettings'
import { stardistFixture, stardistFixtureCandidates } from '../test/stardistFixtures'
import { KeptCandidates, KeptFlows, keptMasks, traceOutlines } from './segmentationCore'

// Flows and Python Cellpose 4.2.1.1's masks from them
// (src/test/fixtures/cellpose/make_fixtures.py).
const FIXTURES = join(__dirname, '..', 'test', 'fixtures', 'cellpose')

function fixture(name: string): ArrayBuffer {
  return new Uint8Array(readFileSync(join(FIXTURES, name))).buffer
}

const SETTINGS = JSON.parse(readFileSync(join(FIXTURES, 'settings.json'), 'utf8')) as {
  readonly width: number
  readonly height: number
  readonly niter: number
  readonly cellprob_threshold: number
  readonly flow_threshold: number
  readonly min_size: number
}

const MASK_SETTINGS = {
  flowThreshold: SETTINGS.flow_threshold,
  cellprobThreshold: SETTINGS.cellprob_threshold,
  minSize: SETTINGS.min_size,
  niter: SETTINGS.niter,
}

function keptFlows(): KeptFlows {
  return new KeptFlows(
    new Float32Array(fixture('flows.f32')),
    SETTINGS.width,
    SETTINGS.height,
    SETTINGS.niter,
  )
}

describe('KeptFlows', () => {
  it("gives Python Cellpose's masks from the same flows, pixel for pixel", () => {
    const kept = keptFlows()
    const outlines = kept.masks(MASK_SETTINGS, null)
    const { mask, width, height } = kept.labelMask()
    const expected = new Uint16Array(fixture('masks.u16'))

    // Of six drawn cells, the turned one fails the flow check and the 9-pixel
    // one gives no mask; another's hole is filled.
    expect(outlines.count).toBe(4)
    expect([width, height]).toEqual([SETTINGS.width, SETTINGS.height])
    expect([...mask]).toEqual([...expected])
  })

  it("gives Python Cellpose's counts for other thresholds", () => {
    const kept = keptFlows()
    const count = (flowThreshold: number, minSize: number) =>
      kept.masks({ ...MASK_SETTINGS, flowThreshold, minSize }, null).maskCount

    // Without the flow check the turned cell is five pieces, two under 50 px.
    expect(count(0, 0)).toBe(9)
    expect(count(0, 50)).toBe(7)
    expect(count(0.4, 0)).toBe(4)
    expect(count(0.4, 400)).toBe(2)
  })

  it("leaves cells outside the region's shape out of the outlines and the mask", () => {
    const kept = keptFlows()
    // The left half of the image.
    const half = Float64Array.from([0, 0, 48, 0, 48, 72, 0, 72])
    const outlines = kept.masks(MASK_SETTINGS, [half])
    const { mask } = kept.labelMask()
    const left = new Set([...outlines.labels])

    expect(outlines.maskCount).toBe(4)
    expect(outlines.count).toBe(2)
    expect(new Set([...mask].filter((label) => label > 0))).toEqual(left)
  })

  it('matches each mask with the run’s outlines once it has them', () => {
    const kept = keptFlows()
    const outlines = kept.masks(MASK_SETTINGS, null)

    expect(outlines.agreement).toBeUndefined()

    // The preview's own rings as the run's outlines: filled through the
    // pixel centres they give the same cells back.
    const agreement = kept.setReference(
      'run-1:cells',
      {
        ringOffsets: outlines.ringOffsets.slice(),
        ringCells: Uint32Array.from(
          { length: outlines.count },
          (_unused, index) => index,
        ),
        coords: outlines.rings.slice(),
      },
      null,
    )

    expect(agreement).toEqual({
      key: 'run-1:cells',
      agreement: {
        previewCells: 4,
        referenceCells: 4,
        matched: 4,
        f1: 1,
        medianIou: 1,
        split: 0,
        merged: 0,
      },
    })
    // A new threshold is matched with the same outlines.
    expect(kept.masks({ ...MASK_SETTINGS, minSize: 400 }, null).agreement).toEqual({
      key: 'run-1:cells',
      agreement: expect.objectContaining({
        previewCells: 2,
        referenceCells: 4,
        matched: 2,
      }) as unknown,
    })
  })

  it('asks for masks before giving one', () => {
    expect(() => keptFlows().labelMask()).toThrow('Compute masks before asking for them.')
  })
})

// plan 46, D7: candidates kept at the floor give Python StarDist's labels
// for each pair of thresholds.
describe('KeptCandidates', () => {
  const fixture = stardistFixture()
  const kept = () =>
    new KeptCandidates(
      stardistFixtureCandidates(fixture, STARDIST_CANDIDATE_FLOOR),
      fixture.width,
      fixture.height,
    )

  it("gives Python StarDist's labels for each pair of thresholds", () => {
    const candidates = kept()

    for (const expected of fixture.labels) {
      const outlines = candidates.masks(
        { probThreshold: expected.probThreshold, nmsThreshold: expected.nmsThreshold },
        null,
      )
      const { mask, width, height } = candidates.labelMask()

      expect([width, height]).toEqual([fixture.width, fixture.height])
      expect(outlines.maskCount).toBe(expected.count)
      expect([...mask]).toEqual([...expected.labels])
    }
  })

  it("leaves nuclei outside the region's shape out", () => {
    const candidates = kept()
    const { probThreshold, nmsThreshold } = fixture.labels[0]!
    const half = Float64Array.from([0, 0, 56, 0, 56, 96, 0, 96])
    const outlines = candidates.masks({ probThreshold, nmsThreshold }, [half])

    expect(outlines.count).toBeLessThan(outlines.maskCount)
    for (let cell = 0; cell < outlines.count; cell += 1) {
      expect(outlines.centroids[2 * cell]).toBeLessThan(56)
    }
  })

  it('refuses candidates of the wrong shape, and the other model’s thresholds', () => {
    expect(
      () =>
        new KeptCandidates(
          {
            prob: new Float32Array(2),
            dist: new Float32Array(32),
            points: new Int32Array(4),
          },
          8,
          8,
        ),
    ).toThrow('The 2 candidates have the wrong shape.')
    expect(() =>
      keptMasks(
        kept(),
        { model: 'cellpose-sam', ...DEFAULT_CELLPOSE_MASK_SETTINGS },
        null,
      ),
    ).toThrow("The kept output is StarDist's: run Cellpose-SAM first.")
    expect(() =>
      keptMasks(
        keptFlows(),
        { model: 'stardist', probThreshold: 0.5, nmsThreshold: 0.3 },
        null,
      ),
    ).toThrow("The kept output is Cellpose-SAM's: run StarDist first.")
  })
})

describe('traceOutlines', () => {
  it("gives each cell's ring, centroid and pixel count", () => {
    // Two cells: a 2 x 2 square and a 1 x 3 bar.
    const masks = Uint32Array.from([1, 1, 0, 2, 1, 1, 0, 2, 0, 0, 0, 2])
    const outlines = traceOutlines(masks, 4, 3, 2, null)

    expect(outlines.count).toBe(2)
    expect([...outlines.labels]).toEqual([1, 2])
    expect([...outlines.pixelCounts]).toEqual([4, 3])
    expect([...outlines.centroids]).toEqual([1, 1, 3.5, 1.5])
    const first = outlines.rings.subarray(
      outlines.ringOffsets[0],
      outlines.ringOffsets[1],
    )
    const xs = [...first].filter((_, index) => index % 2 === 0)
    const ys = [...first].filter((_, index) => index % 2 === 1)
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([
      0, 2, 0, 2,
    ])
  })
})
