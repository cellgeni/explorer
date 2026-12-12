import { useEffect, useState } from 'react'
import { roiCellsStoppedAtLimit } from '../../data/roiCells'
import type { RoiSelection } from '../../data/roiSelection'
import type { DatasetCell, Platform } from '../../datasets/spatialDataset'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import { isAbortError } from '../../utils/abort'
import { createStructuredLoadError } from '../errors/loadErrorModel'
import {
  CELL_GENE_EXPRESSION_LIMIT,
  IDLE_CELL_DETAIL_STATE,
  cellDetailFailed,
  cellDetailLoading,
  cellDetailReady,
  cellExpressionSummaryFromStats,
  loadSelectedCellBoundary,
  summarizeCellShape,
  type CellBoundaryElementsLoader,
  type CellDetailState,
} from '../cells/cellDetailModel'
import {
  IDLE_MAGIC_LENS_STATE,
  MAGIC_LENS_CELL_LIMIT,
  MAGIC_LENS_GENE_STATS_LIMIT,
  filterCellsForCircle,
  magicLensFailed,
  magicLensLoadStarted,
  magicLensReady,
  summarizeMagicLensCells,
  type MagicLensScope,
  type MagicLensState,
} from '../roi/magicLensModel'
import {
  ALL_GENES,
  IDLE_ROI_REFERENCE_STATE,
  referenceOutsideSelection,
  roiReferenceFailed,
  roiReferenceLoading,
  roiReferenceReady,
  roiReferenceUnavailable,
  type RoiReferenceState,
} from '../roi/roiEnrichmentModel'
import {
  IDLE_ROI_GENE_STATS_STATE,
  ROI_GENE_STATS_PREVIEW_CELL_LIMIT,
  emptyRoiGeneStats,
  roiFailed,
  roiGeneStatsFailed,
  roiGeneStatsLoading,
  roiGeneStatsReady,
  roiLoading,
  roiReady,
  type RoiGeneStatsState,
  type RoiState,
} from '../roi/roiModel'
import type { PanelCellPick, PanelLensQuery, PanelToolLoaders } from './panelTools'

// What a panel's tools read, as the main view's workflows read the open
// dataset's (useRoiWorkflow, useMagicLensWorkflow, useCellDetailWorkflow),
// from the panel's section. Each read stops when what asked for it changes.

// The section's platform once its dataset is open; null until then, or
// without loaders.
export function usePanelPlatform(
  url: string,
  loaders: PanelToolLoaders | null,
  enabled: boolean,
): Platform | null {
  return usePanelRead(url, loaders, enabled, 'platform')
}

// The unit of the section's lengths and areas once its dataset is open
// (plan 30); null until then, or without loaders.
export function usePanelUnitLabel(
  url: string,
  loaders: PanelToolLoaders | null,
  enabled: boolean,
): string | null {
  return usePanelRead(url, loaders, enabled, 'unitLabel')
}

function usePanelRead<K extends 'platform' | 'unitLabel'>(
  url: string,
  loaders: PanelToolLoaders | null,
  enabled: boolean,
  key: K,
): Awaited<ReturnType<PanelToolLoaders[K]>> | null {
  type Value = Awaited<ReturnType<PanelToolLoaders[K]>>
  const [read, setRead] = useState<{ url: string; value: Value } | null>(null)

  useEffect(() => {
    if (!enabled || loaders === null) return undefined

    const controller = new AbortController()
    const load = loaders[key] as (url: string, signal: AbortSignal) => Promise<Value>
    load(url, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setRead({ url, value })
      })
      .catch(() => {
        // A section that cannot be opened has no cells for the tools either.
      })

    return () => {
      controller.abort()
    }
  }, [enabled, key, loaders, url])

  return read?.url === url ? read.value : null
}

export interface PanelSelectionState {
  readonly cells: RoiState
  readonly genes: RoiGeneStatsState
  readonly reference: RoiReferenceState
}

const IDLE_SELECTION: PanelSelectionState = {
  cells: { status: 'idle' },
  genes: IDLE_ROI_GENE_STATS_STATE,
  reference: IDLE_ROI_REFERENCE_STATE,
}

// The cells in a selection, in the section's coordinates, and their genes:
// a first look at a few cells, then the comparison with the reference cells
// outside it (for Enriched), then up to the main view's sample of the cells
// inside, as the main view's Selection card reads them.
export function usePanelSelection({
  url,
  loaders,
  selection,
  reference,
}: {
  readonly url: string
  readonly loaders: PanelToolLoaders | null
  readonly selection: RoiSelection | null
  readonly reference: readonly DatasetCell[]
}): PanelSelectionState {
  const [read, setRead] = useState<{
    readonly url: string
    readonly selection: RoiSelection
    readonly state: PanelSelectionState
  } | null>(null)

  useEffect(() => {
    if (selection === null || loaders === null) return undefined

    const controller = new AbortController()
    const { signal } = controller
    let state: PanelSelectionState = {
      ...IDLE_SELECTION,
      cells: roiLoading(url, selection.bbox, selection),
    }
    const update = (patch: Partial<PanelSelectionState>) => {
      if (signal.aborted) return
      state = { ...state, ...patch }
      setRead({ url, selection, state })
    }
    const failure = (error: unknown, source: 'ROI cells' | 'ROI genes') =>
      signal.aborted || isAbortError(error)
        ? null
        : createStructuredLoadError(source, error)

    void (async () => {
      let cells: Awaited<ReturnType<PanelToolLoaders['loadRoiCells']>>
      try {
        cells = await loaders.loadRoiCells(url, selection, { signal })
      } catch (error) {
        const reason = failure(error, 'ROI cells')
        if (reason !== null) {
          update({ cells: roiFailed(url, selection.bbox, selection, reason) })
        }
        return
      }
      if (signal.aborted) return

      const ready = roiReady(
        url,
        selection.bbox,
        selection,
        cells,
        roiCellsStoppedAtLimit(cells),
      )
      if (cells.length === 0) {
        update({ cells: ready, genes: roiGeneStatsReady(url, emptyRoiGeneStats()) })
        return
      }
      update({ cells: ready, genes: roiGeneStatsLoading(url, cells.length) })

      try {
        update({
          genes: roiGeneStatsReady(
            url,
            await loaders.loadRoiGeneStats(url, cells, {
              signal,
              cellLimit: ROI_GENE_STATS_PREVIEW_CELL_LIMIT,
              sampleStrategy: 'head',
              geneLimit: ALL_GENES,
            }),
          ),
        })
      } catch (error) {
        const reason = failure(error, 'ROI genes')
        if (reason !== null) update({ genes: roiGeneStatsFailed(url, reason) })
        return
      }

      const outside = referenceOutsideSelection(
        reference,
        selection,
        (cell) => cell.position,
      )
      if (outside.length === 0) {
        update({ reference: roiReferenceUnavailable(url) })
      } else {
        update({ reference: roiReferenceLoading(url, outside.length) })
        try {
          update({
            reference: roiReferenceReady(
              url,
              await loaders.loadRoiGeneStats(url, outside, {
                signal,
                cellLimit: outside.length,
                sampleStrategy: 'head',
                geneLimit: ALL_GENES,
              }),
            ),
          })
        } catch (error) {
          const reason = failure(error, 'ROI genes')
          if (reason === null) return
          update({ reference: roiReferenceFailed(url, reason) })
        }
      }

      if (cells.length <= ROI_GENE_STATS_PREVIEW_CELL_LIMIT) return

      // The rest of the sample; the first look stays if it fails, as in the
      // main view.
      try {
        update({
          genes: roiGeneStatsReady(
            url,
            await loaders.loadRoiGeneStats(url, cells, { signal, geneLimit: ALL_GENES }),
          ),
        })
      } catch {
        // Kept: the first look.
      }
    })()

    return () => {
      controller.abort()
    }
    // The reference sample changes with the section's cells, which a new
    // selection is drawn over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaders, selection, url])

  if (selection === null) return IDLE_SELECTION
  if (read !== null && read.url === url && read.selection === selection) return read.state

  return { ...IDLE_SELECTION, cells: roiLoading(url, selection.bbox, selection) }
}

// The main view's lens waits this long after the cursor stops.
export const PANEL_LENS_DELAY_MS = 320

// The cells under the lens and their genes, read once the cursor rests, as
// the main view's cursor lens reads them, or, for the selection, at once,
// as its Selection card's Transcripts or Expression tab summarises it; idle
// without a query.
export function usePanelLens({
  url,
  loaders,
  query,
  genes,
  elementPlural,
  scope = 'cursor',
}: {
  readonly url: string
  readonly loaders: PanelToolLoaders | null
  readonly query: PanelLensQuery | null
  readonly genes: readonly string[]
  // What the section's platform calls its cells, plural (Visium spots).
  readonly elementPlural?: string | undefined
  readonly scope?: MagicLensScope
}): MagicLensState {
  const key =
    query === null ? null : JSON.stringify([url, query, genes, elementPlural, scope])
  const [read, setRead] = useState<{ key: string; state: MagicLensState } | null>(null)

  useEffect(() => {
    if (key === null || query === null || loaders === null) return undefined

    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      () => {
        void (async () => {
          const cells = await loaders.loadRoiCells(url, query.selection, {
            signal,
            limit: MAGIC_LENS_CELL_LIMIT,
          })
          const hitLimit = cells.length >= MAGIC_LENS_CELL_LIMIT
          const lensCells =
            query.filter === null ? cells : filterCellsForCircle(cells, query.filter)
          const stats =
            lensCells.length === 0
              ? emptyRoiGeneStats()
              : await loaders.loadRoiGeneStats(url, lensCells, {
                  signal,
                  cellLimit: MAGIC_LENS_CELL_LIMIT,
                  geneLimit: MAGIC_LENS_GENE_STATS_LIMIT,
                })
          if (signal.aborted) return

          setRead({
            key,
            state: magicLensReady(
              url,
              scope,
              summarizeMagicLensCells(lensCells, stats, genes, {
                hitLimit: hitLimit || stats.hitCellLimit,
                ...(elementPlural === undefined ? {} : { elementPlural }),
              }),
            ),
          })
        })().catch((error: unknown) => {
          if (signal.aborted || isAbortError(error)) return
          setRead({
            key,
            state: magicLensFailed(
              url,
              scope,
              createStructuredLoadError('Magic lens', error),
            ),
          })
        })
      },
      scope === 'cursor' ? PANEL_LENS_DELAY_MS : 0,
    )

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
    // `query`, `genes`, `elementPlural` and `scope` are named by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loaders])

  if (key === null) return IDLE_MAGIC_LENS_STATE
  if (read?.key === key) return read.state

  return magicLensLoadStarted(url, scope)
}

export interface PanelCellState {
  // The cell as the card shows it: where the panel drew it until its row is
  // read.
  readonly cell: OverviewCellDatum | null
  readonly detail: CellDetailState
}

const NO_CELL: PanelCellState = { cell: null, detail: IDLE_CELL_DETAIL_STATE }

// A cell clicked in a panel, read as the main view reads its selected cell:
// its row (observations, for an AnnData table), its genes, and its outline
// around it, for the outline's shape metrics, where the section has
// outlines to read.
export function usePanelCell({
  url,
  loaders,
  pick,
  loadBoundaryElements = null,
}: {
  readonly url: string
  readonly loaders: PanelToolLoaders | null
  readonly pick: PanelCellPick | null
  // Reads the section's cell outlines in a box; null where it has none.
  readonly loadBoundaryElements?: CellBoundaryElementsLoader | null
}): PanelCellState {
  const [read, setRead] = useState<{
    readonly url: string
    readonly pick: PanelCellPick
    readonly state: PanelCellState
  } | null>(null)

  useEffect(() => {
    if (pick === null || loaders === null) return undefined

    const controller = new AbortController()
    const { signal } = controller
    let cell = pickedCellDatum(pick)
    const show = (detail: CellDetailState) => {
      if (!signal.aborted) setRead({ url, pick, state: { cell, detail } })
    }

    void (async () => {
      const [row, stats, boundary] = await Promise.all([
        loaders.loadCell(url, pick, signal),
        loaders.loadRoiGeneStats(
          url,
          [{ id: pick.id as never, position: pick.position }],
          {
            signal,
            cellLimit: 1,
            geneLimit: CELL_GENE_EXPRESSION_LIMIT,
            sampleStrategy: 'head',
          },
        ),
        // As the main view reads it: around where the cell was drawn, an
        // outline that cannot be read leaving its shape to the row's area.
        loadBoundaryElements === null
          ? null
          : loadSelectedCellBoundary(url, cell, loadBoundaryElements, signal),
      ])
      cell = row ?? cell
      show(
        cellDetailReady({
          url,
          cellId: pick.id,
          expression: cellExpressionSummaryFromStats(stats),
          shape: summarizeCellShape(cell, boundary),
          boundary,
        }),
      )
    })().catch((error: unknown) => {
      if (signal.aborted || isAbortError(error)) return
      show(
        cellDetailFailed(url, pick.id, createStructuredLoadError('Cell details', error)),
      )
    })

    return () => {
      controller.abort()
    }
  }, [loadBoundaryElements, loaders, pick, url])

  if (pick === null) return NO_CELL
  if (read !== null && read.url === url && read.pick === pick) return read.state

  return { cell: pickedCellDatum(pick), detail: cellDetailLoading(url, pick.id) }
}

function pickedCellDatum(pick: PanelCellPick): OverviewCellDatum {
  return {
    id: pick.id,
    position: [pick.position.x, -pick.position.y],
    radiusPixels: 0,
    fillColor: [0, 0, 0, 0],
  }
}
