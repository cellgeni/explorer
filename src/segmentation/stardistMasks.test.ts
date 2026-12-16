import { describe, expect, it } from 'vitest'
import { descendingOrder, stardistLabels, suppress } from './stardistMasks'
import { stardistFixture, stardistFixtureCandidates } from '../test/stardistFixtures'

// Python StarDist 0.9.1's labels from the same network output
// (src/test/fixtures/stardist/make_fixtures.py).

describe('stardistLabels', () => {
  const fixture = stardistFixture()

  it.each(
    fixture.labels.map((entry) => [entry.probThreshold, entry.nmsThreshold, entry]),
  )(
    "draws Python StarDist's labels at probability %s and overlap %s, from candidates kept at the floor",
    (_prob, _nms, entry) => {
      const candidates = stardistFixtureCandidates(fixture, fixture.floor)
      const result = stardistLabels(
        candidates,
        entry.probThreshold,
        entry.nmsThreshold,
        fixture.nRays,
        fixture.height,
        fixture.width,
      )

      expect(result.candidates).toBe(entry.candidates)
      expect(Math.max(...result.labels)).toBe(entry.count)
      expect(Array.from(result.labels)).toEqual(Array.from(entry.labels))
    },
  )

  it('gives the same labels from candidates kept at the threshold itself', () => {
    const entry = fixture.labels[0]

    if (entry === undefined) throw new Error('No fixture.')

    const atThreshold = stardistLabels(
      stardistFixtureCandidates(fixture, entry.probThreshold),
      entry.probThreshold,
      entry.nmsThreshold,
      fixture.nRays,
      fixture.height,
      fixture.width,
    )

    expect(Array.from(atThreshold.labels)).toEqual(Array.from(entry.labels))
  })
})

describe('descendingOrder', () => {
  it('orders by probability descending, equal ones by index descending', () => {
    expect(descendingOrder([0.2, 0.9, 0.2, 0.5])).toEqual([1, 3, 2, 0])
  })
})

describe('suppress', () => {
  const square = (radius: number) => new Float32Array(4).fill(radius)

  it('suppresses a polygon that overlaps a more probable one past the threshold', () => {
    const dist = new Float32Array([...square(10), ...square(10), ...square(10)])
    // The second overlaps the first nearly whole; the third is apart.
    const points = new Int32Array([50, 50, 51, 52, 50, 120])

    expect(suppress(dist, points, 4, 0.3)).toEqual([0, 2])
    expect(suppress(dist, points, 4, 0.99)).toEqual([0, 1, 2])
  })
})
