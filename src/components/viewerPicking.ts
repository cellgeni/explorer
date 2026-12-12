import { boundaryContains } from '../rendering/boundaryRings'
import {
  NUCLEUS_BOUNDARY_LAYER_ID,
  SEGMENTATION_PREVIEW_LAYER_ID,
  type CellBoundaryDatum,
  type GridCellDatum,
  type OverviewCellDatum,
  type TranscriptAggregateDatum,
  type TranscriptPointDatum,
} from '../rendering/deckLayers'
import type { ViewerNucleusOrdinal } from './viewerCoreTypes'

export function isOverviewCellDatum(value: unknown): value is OverviewCellDatum {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<OverviewCellDatum>

  return (
    typeof candidate.id === 'string' &&
    Array.isArray(candidate.position) &&
    typeof candidate.radiusPixels === 'number'
  )
}

export function isCellBoundaryDatum(value: unknown): value is CellBoundaryDatum {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<CellBoundaryDatum>

  return typeof candidate.id === 'string' && Array.isArray(candidate.polygon)
}

// A segmentation preview's cell (plan 45, D12), told apart by its layer.
export function pickedSegmentationPreview(info: {
  readonly layer?: { readonly id: string } | null
  readonly object?: unknown
}): CellBoundaryDatum | null {
  return info.layer?.id === SEGMENTATION_PREVIEW_LAYER_ID &&
    isCellBoundaryDatum(info.object)
    ? info.object
    : null
}

// Nucleus and cell outlines share a datum shape, so a nucleus is told apart by
// its layer.
export function pickedNucleusBoundary(info: {
  readonly layer?: { readonly id: string } | null
  readonly object?: unknown
}): CellBoundaryDatum | null {
  return info.layer?.id === NUCLEUS_BOUNDARY_LAYER_ID && isCellBoundaryDatum(info.object)
    ? info.object
    : null
}

// The nuclei drawn for each cell, in layer order.
export function nucleusIdsByCellId(
  nuclei: readonly CellBoundaryDatum[],
): ReadonlyMap<string, readonly string[]> {
  const idsByCell = new Map<string, string[]>()

  for (const nucleus of nuclei) {
    if (nucleus.cellId === undefined) {
      continue
    }

    const ids = idsByCell.get(nucleus.cellId)

    if (ids === undefined) {
      idsByCell.set(nucleus.cellId, [nucleus.id])
    } else {
      ids.push(nucleus.id)
    }
  }

  return idsByCell
}

export function nucleusOrdinal(
  nucleus: CellBoundaryDatum,
  idsByCell: ReadonlyMap<string, readonly string[]>,
): ViewerNucleusOrdinal {
  const ids = nucleus.cellId === undefined ? undefined : idsByCell.get(nucleus.cellId)
  const index = ids?.indexOf(nucleus.id) ?? -1

  return ids === undefined || index < 0 ? {} : { ordinal: index + 1, count: ids.length }
}

export function isGridCellDatum(value: unknown): value is GridCellDatum {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<GridCellDatum>

  return (
    typeof candidate.id === 'string' &&
    typeof candidate.gridId === 'string' &&
    typeof candidate.row === 'number' &&
    typeof candidate.col === 'number' &&
    Array.isArray(candidate.polygon)
  )
}

export function isTranscriptPointDatum(value: unknown): value is TranscriptPointDatum {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<TranscriptPointDatum>

  return (
    typeof candidate.id === 'string' &&
    Array.isArray(candidate.position) &&
    typeof candidate.featureName === 'string' &&
    typeof candidate.qv === 'number'
  )
}

export function isTranscriptAggregateDatum(
  value: unknown,
): value is TranscriptAggregateDatum {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<TranscriptAggregateDatum>

  return (
    typeof candidate.id === 'string' &&
    Array.isArray(candidate.position) &&
    typeof candidate.count === 'number' &&
    typeof candidate.radiusMicrometers === 'number'
  )
}

export function cellForDeckCoordinate(
  coordinate: readonly number[] | undefined,
  boundaries: readonly CellBoundaryDatum[],
  cells: readonly OverviewCellDatum[],
  cellById: { get(id: string): OverviewCellDatum | undefined },
): OverviewCellDatum | null {
  const x = coordinate?.[0]
  const y = coordinate?.[1]

  if (x === undefined || y === undefined) {
    return null
  }

  for (let index = boundaries.length - 1; index >= 0; index -= 1) {
    const boundary = boundaries[index]

    if (boundary === undefined || !boundaryContains(boundary, x, y)) {
      continue
    }

    return cellById.get(boundary.id) ?? null
  }

  for (const cell of cells) {
    const [cellX = 0, cellY = 0] = cell.position
    const radius = Math.max(0, cell.radiusMicrometers ?? cell.radiusPixels)
    const dx = x - cellX
    const dy = y - cellY

    if (dx * dx + dy * dy <= radius * radius) {
      return cell
    }
  }

  return null
}
