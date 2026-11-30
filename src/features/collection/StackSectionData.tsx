import { memo, useEffect, useMemo } from 'react'
import { linkedSectionOutlines, type LinkedSectionOutlines } from './linkedSectionLayers'
import type { PanelBoundaryLoaders } from './panelBoundaries'
import type { PreviewBounds, PreviewCells } from './collectionPreviewData'
import { useStackImage, type StackImageState } from './useStackImage'
import type { StackImageLevel } from './stackImageModel'
import type { StackTranscriptShare } from './stackTranscriptsModel'
import {
  useStackTranscripts,
  type StackTranscriptLoaders,
  type StackTranscriptState,
} from './useStackTranscripts'
import { usePanelBoundaries, type PanelBoundaryStatus } from './usePanelBoundaries'
import type { MainImageChannels, PanelImageLoaders } from './usePanelImage'

// What one section of the stack reads beyond its cells: its image, the
// outlines of the cells in view, and the selected genes' transcripts in view.
// A section is a component of its own because each read is a hook, and a
// stack has as many sections as it has; it draws nothing, and tells the
// stack what it has read. The stack lays that out (sectionStackLayers).

export interface StackOutlineState {
  readonly status: PanelBoundaryStatus
  readonly outlines: LinkedSectionOutlines | null
  // The cells in view when they were last counted.
  readonly visibleCellCount: number
  readonly error: string | null
}

export interface StackSectionReport {
  readonly image: StackImageState
  readonly outlines: StackOutlineState
  readonly transcripts: StackTranscriptState
}

interface StackSectionDataProps {
  readonly index: number
  readonly url: string
  readonly cells: PreviewCells | null
  // False for a section outside the range shown: nothing is read for it.
  readonly shown: boolean
  readonly images: boolean
  readonly boundaries: boolean
  readonly transcripts: boolean
  readonly imageLoaders: PanelImageLoaders | null
  readonly mainChannels: MainImageChannels | null
  // The level of the image to draw; undefined until the stack has planned.
  readonly imageLevel: StackImageLevel | null | undefined
  readonly boundaryLoaders: PanelBoundaryLoaders | null
  // The outlines this section may draw: its share of the Boundary limit.
  readonly boundaryCellLimit: number
  readonly transcriptLoaders: StackTranscriptLoaders | null
  readonly transcriptShare: StackTranscriptShare
  readonly genes: readonly string[]
  // The part of the section in view, in its coordinates; null while unknown.
  readonly footprint: PreviewBounds | null
  // The camera's zoom: pixels per micrometre at its target.
  readonly zoom: number
  readonly onReport: (index: number, report: StackSectionReport) => void
}

// Loaders for what is not offered: nothing is read, so they are never called.
const NO_IMAGE_LOADERS: PanelImageLoaders = {
  loadPanelImage: () => Promise.resolve(null),
  retainDataset: () => () => {},
  computeAutoChannelContrast: () => Promise.reject(new Error('No image.')),
}
const NO_BOUNDARY_LOADERS: PanelBoundaryLoaders = {
  hasCellBoundaries: () => Promise.resolve(false),
  loadBoundaryElements: () => Promise.resolve({ elements: [] }),
  retainDataset: () => () => {},
}
const NO_TRANSCRIPT_LOADERS: StackTranscriptLoaders = {
  transcriptSupport: () =>
    Promise.resolve({ available: false, reason: 'Transcripts are not offered.' }),
  loadTranscripts: () => Promise.resolve({ points: [], hitPointLimit: false }),
  retainDataset: () => () => {},
}

export const StackSectionData = memo(function StackSectionData({
  index,
  url,
  cells,
  shown,
  images,
  boundaries,
  transcripts,
  imageLoaders,
  mainChannels,
  imageLevel,
  boundaryLoaders,
  boundaryCellLimit,
  transcriptLoaders,
  transcriptShare,
  genes,
  footprint,
  zoom,
  onReport,
}: StackSectionDataProps) {
  const image = useStackImage({
    url,
    enabled: shown && images && imageLoaders !== null,
    loaders: imageLoaders ?? NO_IMAGE_LOADERS,
    mainChannels,
    level: imageLevel,
  })

  // The outlines are read for the part in view as a panel's are for its view:
  // the footprint as a view at the camera's zoom.
  const outlineView = useMemo(
    () =>
      footprint === null
        ? null
        : {
            view: {
              target: [
                (footprint.minX + footprint.maxX) / 2,
                -(footprint.minY + footprint.maxY) / 2,
              ] as [number, number],
              zoom,
            },
            size: {
              width: (footprint.maxX - footprint.minX) * 2 ** zoom,
              height: (footprint.maxY - footprint.minY) * 2 ** zoom,
            },
          },
    [footprint, zoom],
  )
  const outlined = shown && boundaries && boundaryLoaders !== null && cells !== null
  const boundaryState = usePanelBoundaries({
    url,
    enabled: outlined,
    loaders: boundaryLoaders ?? NO_BOUNDARY_LOADERS,
    positions: cells?.positions ?? null,
    view: outlineView?.view ?? null,
    size: outlineView?.size ?? null,
    cellLimit: boundaryCellLimit,
  })
  const boundaryElements = boundaryState.elements
  const outlines = useMemo(
    () =>
      !outlined || cells === null || boundaryElements.length === 0
        ? null
        : linkedSectionOutlines(boundaryElements, cells),
    [boundaryElements, cells, outlined],
  )

  const transcriptState = useStackTranscripts({
    url,
    enabled: shown && transcripts && transcriptLoaders !== null && cells !== null,
    loaders: transcriptLoaders ?? NO_TRANSCRIPT_LOADERS,
    positions: cells?.positions ?? null,
    view: footprint,
    genes,
    share: transcriptShare,
  })

  const outlineState = useMemo(
    (): StackOutlineState => ({
      status: boundaryState.status,
      outlines,
      visibleCellCount: boundaryState.visibleCellCount,
      error: boundaryState.error,
    }),
    [boundaryState.error, boundaryState.status, boundaryState.visibleCellCount, outlines],
  )
  const report = useMemo(
    (): StackSectionReport => ({
      image,
      outlines: outlineState,
      transcripts: transcriptState,
    }),
    [image, outlineState, transcriptState],
  )

  useEffect(() => {
    onReport(index, report)
  }, [index, onReport, report])

  return null
})
