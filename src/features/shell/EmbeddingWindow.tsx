import { useEffect, useRef } from 'react'
import { IconButton, SideBySideIcon } from '../../components/ui'
import { EmbeddingControls, EmbeddingPlot } from '../sections/EmbeddingBlocks'
import type { EmbeddingModel } from '../sections/embeddingModel'
import { FloatingWindow, type FloatingWindowSize } from './FloatingWindow'
import { EMBEDDING_WINDOW_MIN_SIZE, EMBEDDING_WINDOW_SIZE } from './floatingWindowModel'

// The embedding beside the tissue (plan 15.2-G, F23): a window at the top
// right of the canvas, opened from the top bar's Embedding toggle, or docked
// as a column at its right edge, the view narrowed beside it. Closing
// returns focus to the toggle (15.5-D).
export function EmbeddingWindow({
  embedding,
  open,
  onClose,
  fullWidth = false,
  onSizeChange,
  front = false,
  onActivate,
  skipFirstFocus,
  docked = false,
  onDockedChange,
}: {
  readonly embedding: EmbeddingModel
  readonly open: boolean
  readonly onClose: () => void
  // Narrow screens (15.2-I): the canvas's width, less a margin.
  readonly fullWidth?: boolean | undefined
  // The Plots window opens to the left of this one (22-D8).
  readonly onSizeChange?: ((size: FloatingWindowSize) => void) | undefined
  // Drawn over the other windows; pressed or focused, it asks to be.
  readonly front?: boolean | undefined
  readonly onActivate?: (() => void) | undefined
  readonly skipFirstFocus?: boolean | undefined
  // Docked beside the view rather than over it; without onDockedChange (and
  // full width) it cannot be docked.
  readonly docked?: boolean | undefined
  readonly onDockedChange?: ((docked: boolean) => void) | undefined
}) {
  // The first time the window opens on a dataset that lists embeddings, the
  // first is loaded, so the plot shows without Load Embeddings; later opens
  // load nothing (a11y-ui review ISS-160, as the person chose).
  const loadedOnOpenRef = useRef<string | null>(null)
  const { loadOnOpen, datasetUrl, onLoad } = embedding
  useEffect(() => {
    if (!open || !loadOnOpen || datasetUrl === null) return
    if (loadedOnOpenRef.current === datasetUrl) return
    loadedOnOpenRef.current = datasetUrl
    onLoad()
  }, [datasetUrl, loadOnOpen, onLoad, open])

  return (
    <FloatingWindow
      title="Embedding"
      status={embedding.copy}
      loading={embedding.loading}
      closeTitle="Close embedding"
      controlName="embedding window"
      className="shell-embedding"
      bodyClassName="shell-embedding-body"
      defaultSize={EMBEDDING_WINDOW_SIZE}
      minSize={EMBEDDING_WINDOW_MIN_SIZE}
      open={open}
      onClose={onClose}
      fullWidth={fullWidth}
      onSizeChange={onSizeChange}
      front={front}
      onActivate={onActivate}
      skipFirstFocus={skipFirstFocus}
      docked={docked}
      headerActions={
        onDockedChange === undefined || fullWidth ? null : (
          <IconButton
            title={
              docked
                ? 'Float the embedding over the view'
                : 'Dock the embedding beside the view, which narrows to make room'
            }
            aria-label="Dock the embedding beside the view"
            aria-pressed={docked}
            icon={<SideBySideIcon />}
            onClick={() => {
              onDockedChange(!docked)
            }}
          />
        )
      }
    >
      <EmbeddingControls embedding={embedding} />
      <EmbeddingPlot embedding={embedding} />
    </FloatingWindow>
  )
}
