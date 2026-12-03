import { afterEach, describe, expect, it, vi } from 'vitest'
import { rowProgressText, throttleRowProgress } from './loadProgress'

describe('throttleRowProgress', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('passes the first report, a new whole percent twice a second, and the last row', () => {
    vi.useFakeTimers()
    const reports: [number, number][] = []
    const report = throttleRowProgress((rowsRead, rows) => {
      reports.push([rowsRead, rows])
    })

    report(0, 1_000)
    report(100, 1_000)
    vi.advanceTimersByTime(499)
    report(200, 1_000)
    vi.advanceTimersByTime(1)
    report(201, 1_000)
    // The same whole percent.
    vi.advanceTimersByTime(500)
    report(209, 1_000)
    report(1_000, 1_000)

    expect(reports).toEqual([
      [0, 1_000],
      [201, 1_000],
      [1_000, 1_000],
    ])
  })
})

describe('rowProgressText', () => {
  it('gives the whole percent, rounded down, of the rows', () => {
    expect(rowProgressText(0, 1_414_155)).toBe('0% of 1,414,155')
    expect(rowProgressText(1_414_154, 1_414_155)).toBe('99% of 1,414,155')
    expect(rowProgressText(1_414_155, 1_414_155)).toBe('100% of 1,414,155')
    expect(rowProgressText(0, 0)).toBe('100% of 0')
  })
})
