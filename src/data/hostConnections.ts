// A browser sends at most 6 HTTP/1.1 requests to one host at a time, each on
// a connection of its own, and opens a connection only when a request needs
// one. A file whose header is read first and whose tiles are then read many
// at a time waits for connections twice: once for the header's, then again
// for the others, which open only when the tiles are asked for. Each wait is
// a TLS handshake, and the BioImage Archive's (ftp.ebi.ac.uk, HTTP/1.1 only)
// took 2–12 s at busy times in 2026-12, so a cold QPTIFF waited about as long
// again for its tiles as for its header. Warming the host sends a one-byte
// read on each of the other connections alongside the header's read, so that
// their handshakes run while the header's does.

import { isPrivateS3Address } from './s3Access'

// Connections Chromium, Firefox and Safari open to one host.
const HOST_CONNECTIONS = 6
// A host warmed this recently keeps its connections; the BioImage Archive
// closes one after 10–15 s idle.
const WARM_HOST_MS = 10_000
// The warming reads skip the HTTP cache, which the caller's read goes through
// first, so sent at once they can reach an open idle connection before it.
// Sent this much later they find it taken: the caller's read waits for no
// handshake, and theirs still run alongside its own (seconds at a slow host).
const WARM_AFTER_MS = 50

let warmingEnabled = true
// When each origin was last warmed.
const warmedOrigins = new Map<string, number>()

// Sends the one-byte reads that open `url`'s host's other connections, unless
// the host was warmed in the last WARM_HOST_MS. Call it after sending the
// read the caller waits for, so that read is first in line for a connection;
// the warming reads are sent at low priority, so a later read goes before
// them too. Nothing is reported: a failed warming read leaves its connection
// to open when a tile needs it, as without warming.
export function warmHostConnections(url: string, now = Date.now()): void {
  const origin = httpOrigin(url)

  // A private bucket's reads are presigned one by one; unsigned warming
  // reads would only be refused.
  if (!warmingEnabled || origin === undefined || isPrivateS3Address(url)) {
    return
  }

  const warmedAt = warmedOrigins.get(origin)

  if (warmedAt !== undefined && now - warmedAt < WARM_HOST_MS) {
    return
  }

  warmedOrigins.set(origin, now)

  setTimeout(() => {
    for (let index = 1; index < HOST_CONNECTIONS; index += 1) {
      // Past the HTTP cache: Chromium lets one request at a time use a URL's
      // cache entry, so these would wait for the header's read.
      void fetch(url, {
        headers: { Range: 'bytes=0-0' },
        cache: 'no-store',
        priority: 'low',
      })
        .then(async (response) => {
          // A host that ignored the range would send the whole file.
          if (response.status === 206) {
            await response.arrayBuffer()
          } else {
            await response.body?.cancel()
          }
        })
        .catch(() => undefined)
    }
  }, WARM_AFTER_MS)
}

// Turns warming on or off for every later call, and forgets which hosts were
// warmed; returns a function that puts the setting back. Tests turn it off,
// so that opening a file sends only the reads the test answers.
export function configureHostWarming(enabled: boolean): () => void {
  const previous = warmingEnabled

  warmingEnabled = enabled
  warmedOrigins.clear()
  return () => {
    warmingEnabled = previous
    warmedOrigins.clear()
  }
}

function httpOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url)

    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.origin
      : undefined
  } catch {
    return undefined
  }
}
