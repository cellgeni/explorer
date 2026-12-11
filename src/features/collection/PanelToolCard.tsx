import { Button, Card } from '../../components/ui'
import type { RoiSelection } from '../../data/roiSelection'
import { MICROMETERS } from '../../data/units'
import type { OverviewCellDatum } from '../../rendering/deckLayerTypes'
import { selectionSummary } from '../cards/cardModels'
import { CellInfoPanel } from '../cells/CellInfoPanel'
import {
  IDLE_CELL_TRANSCRIPT_DISTRIBUTION_STATE,
  type CellDetailState,
} from '../cells/cellDetailModel'
import { RoiGeneStatsPanel } from '../roi/RoiPanels'
import { roiGeneStatsStatusCopy } from '../roi/roiModel'
import type { PanelSelectionState } from './usePanelTools'

// The card a panel shows inside itself for what its tools picked: the
// selection drawn in it, as the main view's Selection card shows the genes
// of its own (count and area, then genes ranked as Enriched or Most
// abundant), or the cell clicked in it, as the main view's cell card shows
// one. Areas are in the section's own unit: µm, or "units" where its lengths
// have none (plan 30). The selection exports as the main card's does.

export function PanelSelectionCard({
  label,
  selection,
  state,
  selectedGenes,
  matrixLabel,
  unitLabel = MICROMETERS,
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
  readonly onShowGene?: ((gene: string) => void) | undefined
  readonly onExportGeoJson?: (() => void) | undefined
  readonly onExportCells?: (() => void) | undefined
  readonly onClose: () => void
}) {
  const { cells, genes, reference } = state
  const subtitle =
    cells.status === 'ready'
      ? selectionSummary(
          cells.cells.length,
          { singular: 'cell', plural: 'cells' },
          cells.hitCellLimit,
          selection,
          unitLabel,
        )
      : cells.status === 'error'
        ? cells.error.title
        : 'Reading the cells inside'

  return (
    <Card
      title={`Selection in ${label}`}
      subtitle={subtitle}
      closeTitle={`Clear the selection in ${label}`}
      onClose={onClose}
      className="shell-card linked-section-card"
    >
      {cells.status === 'ready' && cells.cells.length === 0 ? (
        <p className="shell-card-hint">No cells inside the selection.</p>
      ) : (
        <RoiGeneStatsPanel
          copy={roiGeneStatsStatusCopy(genes)}
          state={genes}
          reference={reference}
          selectedGenes={selectedGenes}
          onShowGene={onShowGene}
          matrixLabel={matrixLabel}
        />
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
        transcriptDistributionState={IDLE_CELL_TRANSCRIPT_DISTRIBUTION_STATE}
        transcriptDistributionVisible={false}
        variant={observations ? 'observations' : 'default'}
        matrixLabel={matrixLabel}
      />
    </Card>
  )
}
