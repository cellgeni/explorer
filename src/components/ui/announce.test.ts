import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANNOUNCE_DELAY_MS, announce } from './announce'

afterEach(() => {
  vi.useRealTimers()
})

describe('announce', () => {
  it('puts one empty status line in the page, then sets its text', () => {
    vi.useFakeTimers()
    announce('Saved cells.csv.')
    const region = document.getElementById('app-announcer')

    expect(region).toHaveAttribute('role', 'status')
    expect(region).toHaveTextContent(/^$/)
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS)
    expect(region).toHaveTextContent('Saved cells.csv.')

    // The same text again is cleared first, so it is said again.
    announce('Saved cells.csv.')
    expect(document.querySelectorAll('#app-announcer')).toHaveLength(1)
    expect(region).toHaveTextContent(/^$/)
    vi.advanceTimersByTime(ANNOUNCE_DELAY_MS)
    expect(region).toHaveTextContent('Saved cells.csv.')
  })
})
