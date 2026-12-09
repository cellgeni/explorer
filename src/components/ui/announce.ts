// A polite status line for messages no control on screen shows, such as an
// export saved or a collection reordered (a11y-ui review ISS-093, ISS-102).
// The line is put in the page empty and its text set a moment later, so the
// text is announced, and the same text twice is announced twice.

const ANNOUNCER_ID = 'app-announcer'
export const ANNOUNCE_DELAY_MS = 100

let pending: number | undefined

export function announce(text: string): void {
  if (typeof document === 'undefined') return

  let region = document.getElementById(ANNOUNCER_ID)
  if (region === null) {
    region = document.createElement('p')
    region.id = ANNOUNCER_ID
    region.className = 'visually-hidden'
    region.setAttribute('role', 'status')
    document.body.append(region)
  }

  region.textContent = ''
  window.clearTimeout(pending)
  const target = region
  pending = window.setTimeout(() => {
    target.textContent = text
  }, ANNOUNCE_DELAY_MS)
}

// For tests: one test's message must not be read by the next.
export function clearAnnouncer(): void {
  window.clearTimeout(pending)
  pending = undefined
  document.getElementById(ANNOUNCER_ID)?.remove()
}
