import { useState } from 'react'
import { Button, Card } from '../../components/ui'
import type { RoiSelection } from '../../data/roiSelection'
import { MICROMETERS } from '../../data/units'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import { SelectionLens, SelectionStatsList, Tabs } from '../cards/CardStack'
import {
  selectionStats,
  selectionSummary,
  type SelectionLensModel,
} from '../cards/cardModels'
import { CellInfoPanel } from '../cells/CellInfoPanel'
import {
  IDLE_CELL_TRANSCRIPT_DISTRIBUTION_STATE,
  type CellDetailState,
  type CellTranscriptDistributionState,
} from '../cells/cellDetailModel'
import { RoiGeneStatsPanel } from '../roi/RoiPanels'
import { roiGeneStatsStatusCopy, summarizeRoiCells } from '../roi/roiModel'
import type { PanelSelectionState } from './usePanelTools'

// The card a panel shows inside itself for what its tools picked: the
// selection drawn in it, as the main view's Selection card shows the genes
// of its own (count and area, then genes ranked as Enriched or Most
// abundant), or the cell clicked in it, as the main view's cell card shows
// one, with its z-axis histogram where the section's platform has one. Areas
// are in the section's own unit: µm, or "units" where its lengths have none
// (plan 30). The selection has the main card's tabs, Genes, then its cells'
// count and means, then the Magic Lens's summary of it where the section's
// platform has a Magic Lens, and exports as the main card's does.

type PanelSelectionTab = 'genes' | 'elements' | 'lens'

const CELLS = { singular: 'cell', plural: 'cells' } as const

export function PanelSelectionCard({
  label,
  selection,
  state,
  selectedGenes,
  matrixLabel,
  unitLabel = MICROMETERS,
  elementNoun = CELLS,
  lens = null,
  onShowGene,
  onExportGeoJson,
  onExportCells,
  onClose,
}: {
  readonly label: string
  // As read, in the section's coordinates: its area is the section's own.
  readonly selection: RoiSelection
  readonly state: PanelSelectionState
  readonly selectedGenes: readonly string[]
  readonly matrixLabel?: string | undefined
  readonly unitLabel?: string | undefined
  // What the section's platform calls its cells (Visium spots).
  readonly elementNoun?: { readonly singular: string; readonly plural: string }
  // The Magic Lens's summary of the selection; null where the section's
  // platform has no Magic Lens.
  readonly lens?: SelectionLensModel | null
  readonly onShowGene?: ((gene: string) => void) | undefined
  readonly onExportGeoJson?: (() => void) | undefined
  readonly onExportCells?: (() => void) | undefined
  readonly onClose: () => void
}) {
  const [tab, setTab] = useState<PanelSelectionTab>('genes')
  const { cells, genes, reference } = state
  const status =
    cells.status === 'ready'
      ? selectionSummary(
          cells.cells.length,
          elementNoun,
          cells.hitCellLimit,
          selection,
          unitLabel,
        )
      : cells.status === 'error'
        ? cells.error.title
        : `Reading the ${elementNoun.plural} inside`
  const elementsLabel =
    elementNoun.plural.charAt(0).toUpperCase() + elementNoun.plural.slice(1)
  const tabs: readonly { readonly id: PanelSelectionTab; readonly label: string }[] = [
    { id: 'genes', label: 'Genes' },
    { id: 'elements', label: elementsLabel },
    ...(lens === null ? [] : [{ id: 'lens' as const, label: lens.label }]),
  ]
  const activeTab = tabs.some((candidate) => candidate.id === tab) ? tab : 'genes'
  const stats =
    cells.status === 'ready'
      ? selectionStats(
          summarizeRoiCells(cells.cells),
          elementsLabel,
          cells.hitCellLimit,
          unitLabel,
        )
      : []

  return (
    <Card
      title={`Selection in ${label}`}
      subtitle={status}
      closeTitle={`Clear the selection in ${label}`}
      onClose={onClose}
      className="shell-card linked-section-card"
    >
      {cells.status === 'ready' && cells.cells.length === 0 ? (
        <p className="shell-card-hint">No {elementNoun.plural} inside the selection.</p>
      ) : (
        <Tabs
          label={`Selection details in ${label}`}
          tabs={tabs}
          active={activeTab}
          onChange={setTab}
        >
          {activeTab === 'genes' ? (
            <RoiGeneStatsPanel
              copy={roiGeneStatsStatusCopy(genes)}
              state={genes}
              reference={reference}
              selectedGenes={selectedGenes}
              onShowGene={onShowGene}
              matrixLabel={matrixLabel}
            />
          ) : activeTab === 'elements' ? (
            <SelectionStatsList stats={stats} status={status} />
          ) : lens === null ? null : (
            <SelectionLens lens={lens} />
          )}
        </Tabs>
      )}
      {onExportGeoJson === undefined && onExportCells === undefined ? null : (
        <div className="shell-card-actions">
          {onExportGeoJson === undefined ? null : (
            <Button
              title={`Export the selection in ${label} as GeoJSON, in its own coordinates`}
              disabled={cells.status !== 'ready'}
              onClick={onExportGeoJson}
            >
              Export GeoJSON
            </Button>
          )}
          {onExportCells === undefined ? null : (
            <Button
              title={`Export the cells inside the selection in ${label} as CSV`}
              disabled={cells.status !== 'ready'}
              onClick={onExportCells}
            >
              Export Cells
            </Button>
          )}
        </div>
      )}
    </Card>
  )
}

export function PanelCellCard({
  label,
  cell,
  detail,
  annotationLabels,
  observations,
  matrixLabel,
  unitLabel = MICROMETERS,
  transcripts = null,
  onClose,
}: {
  readonly label: string
  readonly cell: OverviewCellDatum
  readonly detail: CellDetailState
  readonly annotationLabels: readonly string[]
  // An AnnData table's cell, shown by its observations.
  readonly observations: boolean
  readonly matrixLabel?: string | undefined
  readonly unitLabel?: string | undefined
  // The cell's transcripts by depth, as the main view's z-axis histogram
  // draws them; null where the section's platform has none (Xenium and
  // Atera have).
  readonly transcripts?: CellTranscriptDistributionState | null
  readonly onClose: () => void
}) {
  return (
    <Card
      title={`Cell in ${label}`}
      subtitle={detail.status === 'error' ? detail.error.title : undefined}
      closeTitle={`Clear the selected cell in ${label}`}
      onClose={onClose}
      className="shell-card linked-section-card"
    >
      <CellInfoPanel
        cell={cell}
        annotationLabels={annotationLabels}
        unitLabel={unitLabel}
        state={detail}
        transcriptDistributionState={
          transcripts ?? IDLE_CELL_TRANSCRIPT_DISTRIBUTION_STATE
        }
        transcriptDistributionVisible={transcripts !== null}
        variant={observations ? 'observations' : 'default'}
        matrixLabel={matrixLabel}
      />
    </Card>
  )
}
