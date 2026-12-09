import { useEffect, useState } from 'react'
import type { CopyLinkResult, ShareLinkModel } from './datasetInfoModel'
import { listPhrase } from './shareLinkContents'

export type CopyLinkStatus = 'idle' | CopyLinkResult

interface CopyLinkState {
  readonly status: CopyLinkStatus
  // What the copied link holds and leaves out, as it was when copied.
  readonly contents: readonly string[]
  readonly leavesOutContrast: boolean
  readonly notice: string | null
  // Each copy is a new state, so a second copy is said again.
  readonly copies: number
}

// Copies the address, which holds the view (15.1-L), and says so, with what
// the link holds, until the next click or key press: a message that went in
// 2.5 s was gone before it could be read (a11y-ui review ISS-174). Used by
// the top bar's Share.
export function useCopyLinkStatus(share: ShareLinkModel) {
  const [state, setState] = useState<CopyLinkState>({
    status: 'idle',
    contents: [],
    leavesOutContrast: false,
    notice: null,
    copies: 0,
  })
  const { status, copies } = state

  useEffect(() => {
    if (state.status === 'idle') return
    function hide() {
      setState((current) => ({ ...current, status: 'idle' }))
    }
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('keydown', hide, true)
    return () => {
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('keydown', hide, true)
    }
  }, [state])

  return {
    status,
    // Changes with each copy: a key that makes the status region announce a
    // second copy whose message is the same.
    copies,
    message: copyLinkMessage(state),
    copy: () => {
      const { shapesNotice, leavesOutContrast } = share
      const contents = share.contents()
      void share.onCopyLink().then((result) => {
        const copied = result !== 'failed'
        setState((current) => ({
          status: result,
          contents: copied ? contents : [],
          leavesOutContrast: copied && leavesOutContrast,
          notice: copied ? shapesNotice : null,
          copies: current.copies + 1,
        }))
      })
    },
  }
}

// "Link copied: view, genes and 1 panel beside. Contrast windows are not in
// links."
function copyLinkMessage(state: CopyLinkState): string {
  const holds = listPhrase(state.contents)
  const outcome =
    state.status === 'copied'
      ? holds === ''
        ? 'Link copied'
        : `Link copied: ${holds}`
      : state.status === 'copied-without-access'
        ? `Link copied without access keys; others need their own access${
            holds === '' ? '' : `. It holds ${holds}`
          }`
        : state.status === 'failed'
          ? 'Could not copy; copy the address bar instead'
          : ''
  if (outcome === '') return ''

  return [
    outcome,
    state.leavesOutContrast ? 'Contrast windows are not in links' : null,
    state.notice,
  ]
    .filter((part) => part !== null)
    .join('. ')
}
