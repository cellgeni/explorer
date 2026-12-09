import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RoiSelection } from '../../data/roiSelection'
import type { TranscriptScan, TranscriptScanState } from '../../data/transcriptScan'
import { isAbortError } from '../../utils/abort'

// The scan of every gene in the view's selection (Atera's Read All Genes):
// opened with the selection, so the view can say what it costs, and run only
// when asked. Closing the view or choosing another selection cancels it; the
// dataset keeps what it read, so the scan goes on from there when asked again.

export type RegionScanOpener = (
  url: string,
  selection: RoiSelection,
) => Promise<TranscriptScan>

export type RegionScanView =
  | { readonly status: 'none' }
  | { readonly status: 'opening' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready'
      readonly scan: TranscriptScan
      readonly state: TranscriptScanState
    }

export interface RegionScanControls {
  readonly view: RegionScanView
  readonly start: () => void
  readonly cancel: () => void
}

// Rows arrive every few hundred milliseconds; the view draws them again at
// most this often.
const UPDATE_INTERVAL_MS = 1_000

type Keyed =
  | {
      readonly key: string
      readonly scan: TranscriptScan
      readonly state: TranscriptScanState
    }
  | { readonly key: string; readonly error: string }

export function useRegionScan(
  open: RegionScanOpener | null,
  url: string,
  selection: RoiSelection,
  enabled: boolean,
): RegionScanControls {
  const key = open === null || !enabled ? null : JSON.stringify([url, selection])
  const [opened, setOpened] = useState<Keyed | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // App makes a new opener when settings its loaders use change; that must
  // not cancel a scan, so the scan follows the selection only.
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(() => {
    const opener = openRef.current
    if (key === null || opener === null) return undefined

    let current = true
    opener(url, selection).then(
      (scan) => {
        if (current) setOpened({ key, scan, state: scan.state() })
      },
      (error: unknown) => {
        if (current && !isAbortError(error)) {
          setOpened({
            key,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    )

    return () => {
      current = false
      controllerRef.current?.abort()
      controllerRef.current = null
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      timerRef.current = null
    }
    // The key holds the url and the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const shown = opened?.key === key ? opened : null
  const scan = shown !== null && 'scan' in shown ? shown.scan : null

  const start = useCallback(() => {
    if (scan === null || key === null || scan.state().running) return

    const controller = new AbortController()
    controllerRef.current = controller
    // The first update is drawn at once, however soon after the page opened.
    let lastUpdate = Number.NEGATIVE_INFINITY
    // A scan cancelled by a change of selection says so last, after the next
    // selection's scan may have opened.
    const publish = () => {
      timerRef.current = null
      lastUpdate = performance.now()
      setOpened((previous) =>
        previous !== null && previous.key !== key
          ? previous
          : { key, scan, state: scan.state() },
      )
    }

    void scan
      .run(controller.signal, () => {
        if (!scan.state().running) {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
          publish()
          return
        }
        if (timerRef.current !== null) return
        timerRef.current = setTimeout(
          publish,
          Math.max(0, UPDATE_INTERVAL_MS - (performance.now() - lastUpdate)),
        )
      })
      .catch(() => undefined)
  }, [key, scan])

  const cancel = useCallback(() => {
    controllerRef.current?.abort()
    controllerRef.current = null
  }, [])

  const view = useMemo(
    (): RegionScanView =>
      key === null
        ? { status: 'none' }
        : shown === null
          ? { status: 'opening' }
          : 'error' in shown
            ? { status: 'error', message: shown.error }
            : { status: 'ready', scan: shown.scan, state: shown.state },
    [key, shown],
  )

  return { view, start, cancel }
}
