import { lazy } from 'react'
import { LazyPanel } from '../../components/LazyPanel'
import type { CellQueryModel } from '../query/useCellQueryModel'
import { FloatingWindow, type FloatingWindowSize } from './FloatingWindow'
import { QUERY_WINDOW_MIN_SIZE, QUERY_WINDOW_SIZE } from './floatingWindowModel'

// The conditions and table load with the window, not with the app (O21).
const CellQueryPanel = lazy(async () => {
  const module = await import('../query/CellQueryPanel')
  return { default: module.CellQueryPanel }
})

// Cell Query (plan 23-D9): conditions on the cells' columns and a table of
// the cells that match, opened from the top bar's Query toggle, to the left
// of the other open windows.
export function QueryWindow({
  query,
  open,
  onClose,
  fullWidth = false,
  rightOffset,
  onSizeChange,
  front = false,
  onActivate,
  skipFirstFocus,
}: {
  readonly query: CellQueryModel
  readonly open: boolean
  readonly onClose: () => void
  readonly fullWidth?: boolean | undefined
  readonly rightOffset?: number | undefined
  readonly onSizeChange?: ((size: FloatingWindowSize) => void) | undefined
  // Drawn over the other windows; pressed or focused, it asks to be.
  readonly front?: boolean | undefined
  readonly onActivate?: (() => void) | undefined
  readonly skipFirstFocus?: boolean | undefined
}) {
  return (
    <FloatingWindow
      title="Cell Query"
      status={query.status}
      loading={query.loading}
      closeTitle="Close cell query"
      controlName="cell query window"
      className="shell-query"
      bodyClassName="shell-query-body"
      defaultSize={QUERY_WINDOW_SIZE}
      minSize={QUERY_WINDOW_MIN_SIZE}
      open={open}
      onClose={onClose}
      fullWidth={fullWidth}
      rightOffset={rightOffset}
      onSizeChange={onSizeChange}
      front={front}
      onActivate={onActivate}
      skipFirstFocus={skipFirstFocus}
    >
      {/* Drawn only while open: App renders often while a dataset loads,
          and the conditions and table are not needed until then. The window
          stays mounted, so it keeps its size. */}
      {open ? (
        <LazyPanel label="Cell Query">
          <CellQueryPanel query={query} />
        </LazyPanel>
      ) : null}
    </FloatingWindow>
  )
}
