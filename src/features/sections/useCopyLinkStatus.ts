import { useEffect, useState } from 'react'
import type { CopyLinkResult, ShareLinkModel } from './datasetInfoModel'

const COPY_STATUS_MS = 2500
// A message with a notice after it takes longer to read.
const COPY_NOTICE_STATUS_MS = 6000

export type CopyLinkStatus = 'idle' | CopyLinkResult

interface CopyLinkState {
  readonly status: CopyLinkStatus
  // What the copied link left out of the shapes, as it was when copied.
  readonly notice: string | null
  // Each copy is a new state, so a second copy restarts the timer.
  readonly copies: number
}

// Copies the address, which holds the view (15.1-L), and says so for a
// moment. Used by the top bar's Share.
export function useCopyLinkStatus(share: ShareLinkModel) {
  const [state, setState] = useState<CopyLinkState>({
    status: 'idle',
    notice: null,
    copies: 0,
  })
  const { status, copies, notice } = state

  useEffect(() => {
    if (state.status === 'idle') return
    const timeout = window.setTimeout(
      () => {
        setState((current) => ({ ...current, status: 'idle' }))
      },
      state.notice === null ? COPY_STATUS_MS : COPY_NOTICE_STATUS_MS,
    )
    return () => {
      window.clearTimeout(timeout)
    }
  }, [state])

  const outcome =
    status === 'copied'
      ? 'Link copied'
      : status === 'copied-without-access'
        ? 'Link copied without access keys; others need their own access'
        : status === 'failed'
          ? 'Could not copy; copy the address bar instead'
          : ''

  return {
    status,
    // Changes with each copy: a key that makes the status region announce a
    // second copy whose message is the same.
    copies,
    message: outcome === '' || notice === null ? outcome : `${outcome}. ${notice}`,
    copy: () => {
      const shapesNotice = share.shapesNotice
      void share.onCopyLink().then((result) => {
        setState((current) => ({
          status: result,
          notice: result === 'failed' ? null : shapesNotice,
          copies: current.copies + 1,
        }))
      })
    },
  }
}
