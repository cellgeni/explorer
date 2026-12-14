import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'
import { afterEach } from 'vitest'
import { clearAnnouncer } from '../components/ui/announce'
import { clearFetchActivity, configureFetchRetry } from '../data/fetchRetry'
import { configureHostWarming } from '../data/hostConnections'
import { clearHostResponses } from '../data/hostResponses'

// Reads tried again after a failed fetch go at once; the back-off is real
// time that tests of failures would wait out. Test files in other threads
// must not hear of each other's bytes.
configureFetchRetry({ retryDelayMs: () => 0, shareActivity: false })
// Opening a remote file sends only the reads a test answers, not the reads
// that open its host's other connections.
configureHostWarming(false)
// fetchWithRetry notes how each origin answered and when it last sent bytes;
// one test's answers must not change how the next reads a failed fetch or
// waits.
afterEach(() => {
  clearHostResponses()
  clearFetchActivity()
  // The page's status line (announce.ts) outlives a test's render.
  if (typeof document !== 'undefined') clearAnnouncer()
})

// Longer waitFor/findBy timeouts for coverage runs (vitest.config.ts).
const asyncTimeoutMs = Number(process.env.TESTING_LIBRARY_ASYNC_TIMEOUT_MS)
if (Number.isFinite(asyncTimeoutMs) && asyncTimeoutMs > 0) {
  configure({ asyncUtilTimeout: asyncTimeoutMs })
}

// jsdom reports the host's CPU count, and detectPerformanceBudget() picks the compact
// profile at <= 4 cores (e.g. GitHub's 4-vCPU runners). Pin it so the default budget
// does not depend on the machine running the tests.
if (typeof window !== 'undefined') {
  Object.defineProperty(window.navigator, 'hardwareConcurrency', {
    configurable: true,
    value: 8,
  })
}

// jsdom (31 and later) throws NotFoundError from setPointerCapture for the
// pointer of an event a test fires, which a browser's own events never do, and
// sets no capture for its own pointer either, as no button of it is pressed.
// Capture here does nothing and throws nothing, as before jsdom had it.
if (typeof Element !== 'undefined') {
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.hasPointerCapture = () => false
}
