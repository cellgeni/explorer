import { useMemo } from 'react'
import { useCellPointColors } from '../../components/useCellPointColors'
import type { VolumeOverlay } from '../../components/volumeOverlayPicking'
import type { ImagePyramidVolumeLevel } from '../../data/imagePyramid'
import type { MorphologyImage } from '../../data/morphologyImage'
import { DEFAULT_OVERVIEW_RENDER_CELL_LIMIT } from '../../rendering/cellAggregation'
import { annotationMembership } from '../../rendering/cellStyling'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import {
  packVolumeCells,
  packVolumeTranscripts,
  volumeCellsNote,
  volumeOverlayFrame,
  volumeTranscriptsNote,
} from '../../rendering/volumeOverlay'
import { volumeTranscriptStatus, type VolumeOverlaySources } from './volumeOverlaySources'

const NO_CELLS: readonly OverviewCellDatum[] = []

// The cells and transcripts the 3D view draws with the volume, from what the
// main view holds (volumeOverlaySources.ts). Nothing here is read: a colour
// change, a gene selection or a new plane only repacks what is in memory.
// Null when there is nothing to draw and nothing to say.
export function useVolumeOverlay({
  image,
  level,
  sources,
}: {
  readonly image: MorphologyImage | null
  // The level the volume was read at, which fixes its size in the 3D view.
  readonly level: ImagePyramidVolumeLevel | null
  readonly sources: VolumeOverlaySources
}): VolumeOverlay | null {
  const {
    annotationStyleColors,
    cellFillOpacity,
    cellMetadataTrack,
    cellPointScale,
    cellRenderLimit,
    cells: allCells,
    cellsVisible,
    expressionElements,
    geneExpressionActive,
    hoverTooltips,
    observationColorMode,
    onCellClick,
    onTranscriptClick,
    onTranscriptHover,
    pythonOverlay,
    sourceLabel,
    transcriptLayerState,
    transcriptMinQv,
    transcriptOpacity,
    transcriptPointSize,
    transcriptPoints,
    transcriptsVisible,
    trueSizePoints,
    unitLabel,
  } = sources
  const frame = useMemo(() => volumeOverlayFrame(level, image), [image, level])
  // Hidden cells cost the colouring nothing.
  const cells = cellsVisible ? allCells : NO_CELLS
  const { cellPointColors, cellPointStyler, pythonLayers } = useCellPointColors({
    cells,
    observationColorMode,
    annotationStyleColors,
    cellMetadataTrack,
    expressionElements: cellsVisible ? expressionElements : NO_CELLS,
    geneExpressionActive,
    pythonOverlay,
  })
  const limit =
    cellRenderLimit === null
      ? null
      : (cellRenderLimit ?? DEFAULT_OVERVIEW_RENDER_CELL_LIMIT)
  const cellPoints = useMemo(
    () =>
      frame === null || cells.length === 0
        ? null
        : packVolumeCells({
            cells,
            colors: cellPointColors,
            hidden: pythonLayers.hidden,
            frame,
            fillOpacity: cellFillOpacity,
            limit,
          }),
    [cellFillOpacity, cellPointColors, cells, frame, limit, pythonLayers.hidden],
  )
  const transcriptStatus = useMemo(
    () => (transcriptsVisible ? volumeTranscriptStatus(transcriptLayerState) : null),
    [transcriptLayerState, transcriptsVisible],
  )
  const transcripts = useMemo(
    () =>
      frame === null || !transcriptsVisible
        ? null
        : packVolumeTranscripts({
            points: transcriptPoints,
            frame,
            opacity: transcriptOpacity,
          }),
    [frame, transcriptOpacity, transcriptPoints, transcriptsVisible],
  )
  const notes = useMemo(() => {
    const lines: string[] = []

    if (frame === null) {
      // A level was chosen, so the image is shown; only its placement in the
      // dataset could not be undone.
      if (level !== null && image !== null && (cells.length > 0 || transcriptsVisible)) {
        lines.push(
          "Cells and transcripts are not drawn: this image's placement in the dataset cannot be undone.",
        )
      }

      return lines
    }

    const cellsNote = cellPoints === null ? null : volumeCellsNote(cellPoints, frame)

    if (cellsNote !== null) {
      lines.push(cellsNote)
    }

    if (transcripts !== null && transcriptStatus !== null) {
      lines.push(
        volumeTranscriptsNote(transcripts, transcriptStatus, frame, transcriptMinQv),
      )
    }

    return lines
  }, [
    cellPoints,
    cells.length,
    frame,
    image,
    level,
    transcriptMinQv,
    transcriptStatus,
    transcripts,
    transcriptsVisible,
  ])
  const annotationClasses = useMemo(
    () => annotationMembership(annotationStyleColors),
    [annotationStyleColors],
  )
  const interaction = useMemo(
    () => ({
      hoverTooltips,
      sourceLabel,
      unitLabel,
      cellAt: (index: number) => cells[index],
      styledCell: cellPointStyler.styledCell,
      annotationLabels: annotationClasses.labelsOf,
      onCellClick,
      onTranscriptHover,
      onTranscriptClick,
    }),
    [
      annotationClasses,
      cellPointStyler,
      cells,
      hoverTooltips,
      onCellClick,
      onTranscriptClick,
      onTranscriptHover,
      sourceLabel,
      unitLabel,
    ],
  )
  const style = useMemo(
    () => ({
      cellRadiusScale: cellPointScale,
      trueSizeCells: trueSizePoints,
      transcriptPointSize,
    }),
    [cellPointScale, transcriptPointSize, trueSizePoints],
  )

  return useMemo(
    () =>
      cellPoints === null && transcripts === null && notes.length === 0
        ? null
        : { layers: { cells: cellPoints, transcripts, style }, notes, interaction },
    [cellPoints, interaction, notes, style, transcripts],
  )
}
