import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CellId } from '../../data/cellid'
import { micrometers } from '../../data/coords'
import type { RoiSelection } from '../../data/roiSelection'
import type { DatasetCell } from '../../datasets/spatialDataset'
import { IDLE_ROI_REFERENCE_STATE } from '../roi/roiEnrichmentModel'
import { IDLE_ROI_GENE_STATS_STATE } from '../roi/roiModel'
import type { SelectionLensModel } from '../cards/cardModels'
import { PanelSelectionCard } from './PanelToolCard'
import type { PanelSelectionState } from './usePanelTools'

const SELECTION: RoiSelection = {
  kind: 'box',
  bbox: {
    minX: micrometers(0),
    minY: micrometers(0),
    maxX: micrometers(10),
    maxY: micrometers(10),
  },
}

function state(cells: PanelSelectionState['cells']): PanelSelectionState {
  return {
    cells,
    genes: IDLE_ROI_GENE_STATS_STATE,
    reference: IDLE_ROI_REFERENCE_STATE,
  }
}

const READY = state({
  status: 'ready',
  url: 'https://example.test/s2.h5ad',
  bbox: SELECTION.bbox,
  selection: SELECTION,
  cells: [
    { id: 'c1' as CellId, position: { x: micrometers(1), y: micrometers(2) } },
  ] as DatasetCell[],
  hitCellLimit: false,
})

afterEach(() => {
  cleanup()
})

describe('PanelSelectionCard', () => {
  it('exports the selection and its cells once they are read', () => {
    const onExportGeoJson = vi.fn()
    const onExportCells = vi.fn()
    render(
      <PanelSelectionCard
        label="s2"
        selection={SELECTION}
        state={READY}
        selectedGenes={[]}
        onExportGeoJson={onExportGeoJson}
        onExportCells={onExportCells}
        onClose={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Export GeoJSON' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export Cells' }))
    expect(onExportGeoJson).toHaveBeenCalledTimes(1)
    expect(onExportCells).toHaveBeenCalledTimes(1)
  })

  it('waits for the cells before it exports', () => {
    render(
      <PanelSelectionCard
        label="s2"
        selection={SELECTION}
        state={state({
          status: 'loading',
          url: 'https://example.test/s2.h5ad',
          bbox: SELECTION.bbox,
          selection: SELECTION,
        })}
        selectedGenes={[]}
        onExportGeoJson={vi.fn()}
        onExportCells={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Export GeoJSON' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Export Cells' })).toBeDisabled()
  })

  it('lists its cells’ count and means on its cells tab, named as the platform names them', () => {
    render(
      <PanelSelectionCard
        label="s2"
        selection={SELECTION}
        state={state({
          ...(READY.cells as Extract<PanelSelectionState['cells'], { status: 'ready' }>),
          cells: [
            {
              id: 'c1' as CellId,
              position: { x: micrometers(1), y: micrometers(2) },
              transcriptCount: 10,
              cellArea: 30,
            },
            {
              id: 'c2' as CellId,
              position: { x: micrometers(3), y: micrometers(4) },
              transcriptCount: 20,
              cellArea: 50,
            },
          ] as DatasetCell[],
          hitCellLimit: true,
        })}
        selectedGenes={[]}
        unitLabel="units"
        elementNoun={{ singular: 'spot', plural: 'spots' }}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText(/^2\+ spots/)).toBeInTheDocument()
    // No Magic Lens, no third tab.
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Genes',
      'Spots',
    ])
    fireEvent.click(screen.getByRole('tab', { name: 'Spots' }))
    const list = screen.getByLabelText('ROI summary')
    expect(list).toHaveTextContent('Spots2+')
    expect(list).toHaveTextContent('Mean transcripts15')
    expect(list).toHaveTextContent('Mean area40 units²')
  })

  it('summarises the selection with the Magic Lens from its own tab', () => {
    const onRun = vi.fn()
    const lens: SelectionLensModel = {
      label: 'Transcripts',
      state: { status: 'idle' },
      canRun: true,
      onRun,
    }
    render(
      <PanelSelectionCard
        label="s2"
        selection={SELECTION}
        state={READY}
        selectedGenes={[]}
        lens={lens}
        onClose={vi.fn()}
      />,
    )

    expect(
      screen.getByRole('tablist', { name: 'Selection details in s2' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Transcripts' }))
    fireEvent.click(screen.getByRole('button', { name: 'Summarise Transcripts' }))
    expect(onRun).toHaveBeenCalledTimes(1)
  })
})
