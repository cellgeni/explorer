import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  byteProgressText,
  rowProgressText,
  throttleByteProgress,
  throttleRowProgress,
} from './loadProgress'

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

describe('throttleByteProgress', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('passes the first report, one twice a second, and the last byte', () => {
    vi.useFakeTimers()
    const reports: [number, number | undefined][] = []
    const report = throttleByteProgress((received, total) => {
      reports.push([received, total])
    })

    report(65_536, 4_000_000)
    report(131_072, 4_000_000)
    vi.advanceTimersByTime(500)
    report(196_608, 4_000_000)
    report(4_000_000, 4_000_000)
    report(65_536, undefined)

    expect(reports).toEqual([
      [65_536, 4_000_000],
      [196_608, 4_000_000],
      [4_000_000, 4_000_000],
    ])
  })
})

describe('byteProgressText', () => {
  it('gives the whole percent of the size, or the bytes read without one', () => {
    expect(byteProgressText(0, 12_345_678)).toBe('0% of 12.3 MB')
    expect(byteProgressText(6_172_839, 12_345_678)).toBe('50% of 12.3 MB')
    expect(byteProgressText(12_345_678, 12_345_678)).toBe('100% of 12.3 MB')
    expect(byteProgressText(2_500_000, undefined)).toBe('2.5 MB')
    expect(byteProgressText(1_234_567_890, undefined)).toBe('1,234.6 MB')
  })
})
