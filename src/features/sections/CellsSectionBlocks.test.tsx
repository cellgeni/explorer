import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  genePanelLoadReady,
  genePanelMatrixFailed,
  genePanelMatrixReady,
  genePanelMatrixStarted,
  genePanelSearchColumnFailed,
  genePanelSearchColumnStarted,
  genePanelWithMatrix,
  type GenePanelState,
  type SavedGeneSet,
} from '../genes/geneControlsModel'
import type { StructuredLoadError } from '../errors/loadErrorModel'
import { testCellsSectionModel } from '../../test/sectionModels'
import { AUTO_GENE_SCALE_RANGE } from '../genes/geneScaleRange'
import type { CellColourModel, GeneSelectionModel } from './cellsSectionModel'
import type { LabelRasterControlModel } from './labelRasterModel'
import {
  CellBoundaryDrawControl,
  CellColorControls,
  GeneExpressionControls,
  GenePicker,
} from './CellsSectionBlocks'

function renderScale(overrides: Partial<CellColourModel> = {}) {
  const { colour } = testCellsSectionModel({
    colour: {
      scaleMin: 0,
      scaleMax: 92,
      autoScaleMax: 92,
      highestScore: 140,
      ...overrides,
    },
  })
  render(<GeneExpressionControls colour={colour} />)
  return colour
}

function setField(label: string, value: string) {
  const field = screen.getByLabelText(label)
  fireEvent.change(field, { target: { value } })
  fireEvent.keyDown(field, { key: 'Enter' })
}

describe('Gene scale range', () => {
  it('shows the ends as fields under the gradient, with no Reset on Auto', () => {
    renderScale()

    expect(screen.getByLabelText('Gene scale minimum')).toHaveValue(0)
    const max = screen.getByLabelText('Gene scale maximum')
    expect(max).toHaveValue(92)
    expect(max).toHaveAttribute(
      'title',
      "Score at the top of the scale: Auto, the 99th percentile of the selected genes' scores above 0, 92 (highest 140). Cells at or above it get the last colour. Type a score and press Enter to fix it",
    )
    expect(screen.getByLabelText('Gene scale range')).toHaveTextContent('23')
    expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Edit the Gene scale range' }),
    ).not.toBeInTheDocument()
  })

  it('marks a set end and offers Reset', () => {
    renderScale({ scaleRange: { min: null, max: 40 }, scaleMax: 40 })

    expect(screen.getByLabelText('Gene scale maximum')).toHaveValue(40)
    expect(
      screen.getByLabelText('Gene scale maximum').closest('.gene-scale-end'),
    ).toHaveClass('is-set')
    expect(
      screen.getByLabelText('Gene scale minimum').closest('.gene-scale-end'),
    ).not.toHaveClass('is-set')
    expect(screen.getByLabelText('Gene scale range')).toHaveTextContent('10')
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument()
  })

  it('hands focus from Reset to the Gene scale select as Reset goes (ISS-078)', () => {
    const { colour } = testCellsSectionModel({
      colour: {
        scaleMin: 0,
        scaleMax: 40,
        autoScaleMax: 92,
        highestScore: 140,
        scaleRange: { min: null, max: 40 },
      },
    })
    const { rerender } = render(<GeneExpressionControls colour={colour} />)
    const reset = screen.getByRole('button', { name: 'Reset' })
    reset.focus()
    fireEvent.click(reset)

    rerender(
      <GeneExpressionControls
        colour={{ ...colour, scaleRange: AUTO_GENE_SCALE_RANGE }}
      />,
    )

    expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Gene scale')).toHaveFocus()
  })

  it('names a percentile top from a link or manifest', () => {
    renderScale({
      scaleRange: { min: null, max: { percentile: 95 } },
      autoScaleMax: 30,
      scaleMax: 30,
    })

    const max = screen.getByLabelText('Gene scale maximum')
    expect(max).toHaveValue(30)
    expect(max.closest('.gene-scale-end')).toHaveClass('is-set')
    expect(max).toHaveAttribute(
      'title',
      "Score at the top of the scale: set to the 95th percentile of the selected genes' scores above 0, 30 (highest 140). Cells at or above it get the last colour. Type a score and press Enter to change it",
    )
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument()
  })

  it('sets each end on its own, keeping the other', () => {
    const colour = renderScale({ scaleRange: { min: null, max: 40 }, scaleMax: 40 })

    setField('Gene scale minimum', '5')
    expect(colour.onScaleRangeChange).toHaveBeenLastCalledWith({ min: 5, max: 40 })

    setField('Gene scale maximum', '60')
    expect(colour.onScaleRangeChange).toHaveBeenLastCalledWith({ min: null, max: 60 })
  })

  it('refuses an end that crosses the other, and says why', () => {
    const colour = renderScale()
    const minimum = screen.getByLabelText('Gene scale minimum')

    setField('Gene scale minimum', '92')
    expect(colour.onScaleRangeChange).not.toHaveBeenCalled()
    // The typed text stays, marked invalid, with the reason it points to
    // (a11y-ui review ISS-076).
    expect(minimum).toHaveValue(92)
    expect(minimum).toHaveAttribute('aria-invalid', 'true')
    expect(minimum).toHaveAccessibleDescription(
      'The minimum must be below the maximum, 92',
    )
    // Escape puts the scale's bottom back and clears it.
    fireEvent.keyDown(minimum, { key: 'Escape' })
    expect(minimum).toHaveValue(0)
    expect(minimum).not.toHaveAttribute('aria-invalid')

    setField('Gene scale maximum', '-1')
    expect(colour.onScaleRangeChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Gene scale maximum')).toHaveAccessibleDescription(
      'The maximum must be above the minimum, 0',
    )
  })

  it('says when a kept bottom is not below this top', () => {
    // Set to 3 on another gene; this one tops out at 1.5, so the scale runs
    // from 0.
    renderScale({
      scaleRange: { min: 3, max: null },
      scaleMin: 0,
      scaleMax: 1.5,
      autoScaleMax: 1.5,
    })

    const min = screen.getByLabelText('Gene scale minimum')
    expect(min).toHaveValue(0)
    expect(min.closest('.gene-scale-end')).not.toHaveClass('is-set')
    expect(min).toHaveAttribute(
      'title',
      'Score at the bottom of the scale: 0, as the bottom set, 3, is not below the top. Cells at or below it get the first colour. Type a score and press Enter to change it',
    )
  })

  it('shows small ends to two significant digits', () => {
    renderScale({ scaleMax: 0.0048, autoScaleMax: 0.0048, highestScore: 0.0123 })

    expect(screen.getByLabelText('Gene scale maximum')).toHaveValue(0.0048)
    expect(screen.getByLabelText('Gene scale range')).toHaveTextContent('0.0012')
  })

  it('resets both ends to Auto', () => {
    const colour = renderScale({
      scaleRange: { min: 2, max: 20 },
      scaleMin: 2,
      scaleMax: 20,
    })
    const reset = screen.getByRole('button', { name: 'Reset' })

    expect(reset).toHaveAttribute(
      'title',
      "Back to Auto: 0 to the 99th percentile of the selected genes' scores above 0",
    )
    fireEvent.click(reset)
    expect(colour.onScaleRangeChange).toHaveBeenCalledWith({ min: null, max: null })
  })
})

describe('Saved gene sets', () => {
  const caf = {
    id: 'gene-set:cafs',
    name: 'CAFs',
    genes: ['COL1A2', 'POSTN'],
    scoreMode: 'mean' as const,
  }
  const apocrine = {
    id: 'gene-set:apocrine',
    name: 'Apocrine',
    genes: ['PIP'],
    scoreMode: 'sum' as const,
  }

  it('adds a set’s genes to the selection, sorted, keeping the score mode', () => {
    const { genes } = testCellsSectionModel({
      genes: { selected: ['AGR3', 'POSTN'], savedSets: [caf, apocrine] },
    })
    render(<GenePicker genes={genes} />)

    fireEvent.click(screen.getByRole('button', { name: 'Add CAFs' }))

    expect(genes.onApply).toHaveBeenCalledWith(['AGR3', 'COL1A2', 'POSTN'])
    expect(genes.log).toHaveBeenCalledWith('Added gene set CAFs: 1 gene')
  })

  it('disables Add when the set’s genes are all selected', () => {
    const { genes } = testCellsSectionModel({
      genes: { selected: ['PIP'], savedSets: [caf, apocrine] },
    })
    render(<GenePicker genes={genes} />)

    expect(screen.getByRole('button', { name: 'Add Apocrine' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add Apocrine' })).toHaveAttribute(
      'title',
      "Apocrine's genes are all selected",
    )
    expect(screen.getByRole('button', { name: 'Add CAFs' })).toBeEnabled()
  })

  it('names the chips and the saved sets as groups', () => {
    const { genes } = testCellsSectionModel({
      genes: { selected: ['PIP'], savedSets: [caf] },
    })
    render(<GenePicker genes={genes} />)

    expect(screen.getByRole('group', { name: 'Selected genes' })).toHaveTextContent('PIP')
    expect(screen.getByRole('group', { name: 'Saved gene sets' })).toHaveTextContent(
      'CAFs',
    )
  })
})

const PANEL = ['ACTB', 'GAPDH', 'GFAP', 'MBP', 'SNAP25', 'TOP2A']

// A picker whose selection and saved sets change, as App's do.
function StatefulPicker({
  options = PANEL,
  onApply,
}: {
  readonly options?: readonly string[]
  readonly onApply?: (genes: readonly string[]) => void
}) {
  const [selected, setSelected] = useState<readonly string[]>([])
  const [savedSets, setSavedSets] = useState<readonly SavedGeneSet[]>([])
  const { genes } = testCellsSectionModel({
    genes: {
      panelState: genePanelLoadReady('https://example.test/d', options),
      options,
      selected,
      savedSets,
      onToggle: (gene) => {
        setSelected((current) =>
          current.includes(gene)
            ? current.filter((name) => name !== gene)
            : [...current, gene].sort(),
        )
      },
      onApply: (next) => {
        onApply?.(next)
        setSelected(next)
      },
      onSavedSetsChange: setSavedSets,
    } satisfies Partial<GeneSelectionModel>,
  })

  return <GenePicker genes={genes} />
}

describe('Apply Symbols', () => {
  it('names the symbols that match no gene', () => {
    render(<StatefulPicker />)

    fireEvent.change(screen.getByLabelText('Gene set symbols'), {
      target: { value: 'actb, GAPDH, NOTAGENE, foo1, notagene' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply Symbols' }))

    expect(screen.getByLabelText('Selected genes')).toHaveTextContent('ACTBGAPDH')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Applied 2 genes. No gene in this dataset matches NOTAGENE or foo1.',
    )

    // Editing the symbols clears it.
    fireEvent.change(screen.getByLabelText('Gene set symbols'), {
      target: { value: 'MBP' },
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps the selection and says so when no symbol matches', () => {
    const applied: (readonly string[])[] = []
    render(<StatefulPicker onApply={(genes) => applied.push(genes)} />)

    fireEvent.change(screen.getByLabelText('Gene set symbols'), {
      target: { value: 'NOTAGENE' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply Symbols' }))

    expect(applied).toEqual([])
    expect(screen.getByRole('status')).toHaveTextContent(
      'No gene in this dataset matches NOTAGENE. The selection is unchanged.',
    )
  })
})

describe('Save Set', () => {
  it('says what it saved in a polite live region that is always there', () => {
    const { container } = render(<StatefulPicker options={['CCNB1', 'CDK1', 'MKI67']} />)
    // Present and empty before any save, so the first message is read
    // (a11y-ui review ISS-057).
    const live = container.querySelector('.visually-hidden[aria-live="polite"]')
    expect(live).toBeInTheDocument()
    expect(live).toHaveTextContent(/^$/)

    fireEvent.change(screen.getByLabelText('Gene set symbols'), {
      target: { value: 'CCNB1 CDK1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply Symbols' }))
    fireEvent.change(screen.getByLabelText('Set name'), { target: { value: 'G2M' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))

    expect(live).toHaveTextContent('Saved set G2M: 2 genes')
  })
})

describe('Save Set without a name', () => {
  it('keeps a saved set of other genes that has the default name', () => {
    render(<StatefulPicker options={['CCNB1', 'CDK1', 'MKI67', 'PCNA', 'TOP2A']} />)
    const symbols = screen.getByLabelText('Gene set symbols')
    const apply = screen.getByRole('button', { name: 'Apply Symbols' })

    fireEvent.change(symbols, { target: { value: 'CCNB1 CDK1 MKI67 TOP2A' } })
    fireEvent.click(apply)
    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))
    fireEvent.change(symbols, { target: { value: 'CCNB1 CDK1 MKI67 PCNA' } })
    fireEvent.click(apply)

    // The name it will take, shown in the empty name field.
    expect(screen.getByLabelText('Set name')).toHaveAttribute(
      'placeholder',
      'CCNB1, CDK1, MKI67 +1 (2)',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save Set' }))

    expect(
      screen.getByRole('button', { name: 'Apply CCNB1, CDK1, MKI67 +1 sum' }),
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Apply CCNB1, CDK1, MKI67 +1 (2) sum' }),
    ).toBeVisible()
  })
})

describe('Gene picker focus', () => {
  it('moves to the next gene when one is picked from the list with the keyboard', () => {
    render(<StatefulPicker />)
    const gfap = screen.getByRole('button', { name: 'GFAP' })
    gfap.focus()

    // Enter on a button clicks it with no click count.
    fireEvent.click(gfap, { detail: 0 })

    expect(screen.getByLabelText('Selected genes')).toHaveTextContent('GFAP')
    expect(screen.getByRole('button', { name: 'MBP' })).toHaveFocus()
  })

  it('goes back to the cleared search after a gene found by searching', () => {
    render(<StatefulPicker />)
    const search = screen.getByLabelText('Gene selection')

    fireEvent.change(search, { target: { value: 'snap' } })
    const snap25 = screen.getByRole('button', { name: 'SNAP25' })
    snap25.focus()
    fireEvent.click(snap25, { detail: 0 })

    expect(screen.getByLabelText('Selected genes')).toHaveTextContent('SNAP25')
    expect(search).toHaveFocus()
    expect(search).toHaveValue('')
  })
  it('moves from a removed gene to the next one, then to the search (EXP-316)', () => {
    render(<StatefulPicker />)
    for (const gene of ['GFAP', 'MBP']) {
      fireEvent.click(screen.getByRole('button', { name: gene }), { detail: 0 })
    }
    const remove = (gene: string) => {
      const button = screen.getByRole('button', { name: `Remove ${gene}` })
      button.focus()
      fireEvent.click(button)
    }

    remove('GFAP')
    expect(screen.getByRole('button', { name: 'Remove MBP' })).toHaveFocus()

    remove('MBP')
    expect(screen.queryByLabelText('Selected genes')).toBeNull()
    expect(screen.getByLabelText('Gene selection')).toHaveFocus()
  })
})

describe('Gene search results', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('announces what a search found once typing pauses (ISS-075)', () => {
    vi.useFakeTimers()
    render(<StatefulPicker />)
    const search = screen.getByLabelText('Gene selection')

    fireEvent.change(search, { target: { value: 'snap' } })
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('')
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(status).toHaveTextContent(/^\d+ genes?$/)

    fireEvent.change(search, { target: { value: 'zzz9' } })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.getByRole('status')).toHaveTextContent('No gene named zzz9.')
  })
})

describe('Also search', () => {
  const url = 'https://example.test/cellxgene.h5ad'
  const options = ['MYH7', 'TTN']
  const ready = genePanelLoadReady(url, options, new Map([['MYH7', 'ENSG00000092054']]), {
    columns: [
      { key: '_index', index: true },
      { key: 'feature_biotype', index: false },
    ],
    column: '_index',
  })

  function renderPicker(
    panelState: GenePanelState<StructuredLoadError>,
    onSearchColumnChange = vi.fn(),
  ) {
    const { genes } = testCellsSectionModel({
      genes: { panelState, options, onSearchColumnChange },
    })
    return render(<GenePicker genes={genes} />)
  }

  it('lists the var columns and picks the one the search matches', () => {
    const onSearchColumnChange = vi.fn()
    renderPicker(ready, onSearchColumnChange)
    const select = screen.getByLabelText('Also search')

    expect(select).toHaveValue('_index')
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['None', 'Index', 'feature_biotype'])

    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'ENSG00000092054' },
    })
    // Found by its id, which the option shows (ISS-087).
    expect(
      screen.getByRole('button', { name: 'MYH7 ENSG00000092054' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'TTN' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Gene selection'), {
      target: { value: 'myh' },
    })
    expect(screen.getByRole('button', { name: 'MYH7' })).toBeInTheDocument()

    fireEvent.change(select, { target: { value: 'feature_biotype' } })
    expect(onSearchColumnChange).toHaveBeenLastCalledWith('feature_biotype')
    fireEvent.change(select, { target: { value: '' } })
    expect(onSearchColumnChange).toHaveBeenLastCalledWith(null)
  })

  it('shows the column being read, then why it could not be', () => {
    const pending = genePanelSearchColumnStarted(ready, url, 'feature_biotype')
    const { rerender } = renderPicker(pending)

    expect(screen.getByLabelText('Also search')).toHaveValue('feature_biotype')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Reading feature_biotype from the gene table',
    )

    const { genes } = testCellsSectionModel({
      genes: {
        panelState: genePanelSearchColumnFailed(
          pending,
          url,
          'feature_biotype',
          'Could not read feature_biotype: Failed to fetch',
        ),
        options,
      },
    })
    rerender(<GenePicker genes={genes} />)

    expect(screen.getByLabelText('Also search')).toHaveValue('_index')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Could not read feature_biotype: Failed to fetch',
    )
  })

  it('is left out for a gene panel without var columns', () => {
    renderPicker(genePanelLoadReady(url, options))

    expect(screen.queryByLabelText('Also search')).toBeNull()
  })
})

describe('Matrix', () => {
  const url = 'https://example.test/matrices.h5ad'
  const matrices = ['/X', '/layers/counts', '/raw/X']
  const ready = genePanelLoadReady(url, ['Actb', 'Gad1'], undefined, undefined, matrices)

  function renderPicker(
    panelState: GenePanelState<StructuredLoadError>,
    overrides: Partial<GeneSelectionModel> = {},
  ) {
    const { genes } = testCellsSectionModel({
      genes: { panelState, options: ['Actb', 'Gad1'], ...overrides },
    })
    return render(<GenePicker genes={genes} />)
  }

  it('lists /X, each layer and raw/X by path, and picks the one the numbers come from', () => {
    const onMatrixChange = vi.fn()
    renderPicker(ready, { onMatrixChange })
    const select = screen.getByLabelText('Matrix')

    expect(select).toHaveValue('/X')
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['/X', '/layers/counts', '/raw/X'])

    fireEvent.change(select, { target: { value: '/raw/X' } })
    expect(onMatrixChange).toHaveBeenLastCalledWith('/raw/X')
  })

  it('is left out for a table with /X alone', () => {
    renderPicker(genePanelLoadReady(url, ['Actb', 'Gad1']))
    expect(screen.queryByLabelText('Matrix')).toBeNull()

    cleanup()
    renderPicker(genePanelLoadReady(url, ['Actb', 'Gad1'], undefined, undefined, ['/X']))
    expect(screen.queryByLabelText('Matrix')).toBeNull()
  })

  it('shows the matrix being read, then why it could not be', () => {
    const pending = genePanelMatrixStarted(ready, url, '/raw/X')
    const { rerender } = renderPicker(pending)

    expect(screen.getByLabelText('Matrix')).toHaveValue('/raw/X')
    expect(screen.getByRole('status')).toHaveTextContent('Reading /raw/X')

    const { genes } = testCellsSectionModel({
      genes: {
        panelState: genePanelMatrixFailed(
          pending,
          url,
          '/raw/X',
          'Could not read /raw/X: Failed to fetch',
        ),
        options: ['Actb', 'Gad1'],
      },
    })
    rerender(<GenePicker genes={genes} />)

    expect(screen.getByLabelText('Matrix')).toHaveValue('/X')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Could not read /raw/X: Failed to fetch',
    )
  })

  it('says which selected genes the matrix lacks, rather than reading them as zeros', () => {
    const raw = genePanelMatrixReady(
      genePanelMatrixStarted(ready, url, '/layers/counts'),
      url,
      '/layers/counts',
      { genes: ['Actb', 'Gad1'], aliases: new Map() },
    )
    renderPicker(
      genePanelWithMatrix(raw, '/raw/X', { genes: ['Actb', 'Sst'], aliases: new Map() }),
      {
        selected: ['Actb', 'Gad1'],
      },
    )

    expect(screen.getByRole('status')).toHaveTextContent(
      'Not in /raw/X, so not read: Gad1',
    )
    expect(screen.getByText('Gad1', { selector: '.ui-chip-label' })).toHaveAttribute(
      'title',
      'Gad1 is not in /raw/X',
    )
    expect(screen.getByText('Actb', { selector: '.ui-chip-label' })).toHaveAttribute(
      'title',
      'Actb',
    )
  })

  it('says nothing of genes a table without a choice of matrices lacks', () => {
    renderPicker(genePanelLoadReady(url, ['Actb']), { selected: ['Gad1'] })

    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('Cell color options', () => {
  function modes(
    fields: Parameters<typeof CellColorControls>[0]['colour']['cellFieldsWithValues'],
    overrides: Partial<CellColourModel> = {},
  ): string[] {
    const { colour } = testCellsSectionModel({ colour: overrides })
    render(
      <CellColorControls
        colour={{
          ...colour,
          ...(fields === undefined ? {} : { cellFieldsWithValues: fields }),
        }}
      />,
    )
    return within(screen.getByLabelText('Cell color'))
      .getAllByRole('option')
      .map((option) => option.textContent ?? '')
  }

  it('offers Transcript count and Cell area where the cells have values', () => {
    expect(modes(new Set(['transcriptCount', 'cellArea']))).toEqual([
      'Transcript count',
      'Cell area',
    ])
  })

  it('leaves out the modes whose values the cells lack, as Cell Query does', () => {
    // An AnnData table: every transcript count is 0, and no cell has an area.
    expect(modes(new Set(), { mode: 'annotations', hasAnnotationColors: true })).toEqual([
      'Annotations',
    ])
    cleanup()
    expect(modes(new Set(['cellArea']), { mode: 'cell-area' })).toEqual(['Cell area'])
  })

  it('keeps the mode in use listed, so the select shows it', () => {
    expect(modes(new Set(), { mode: 'transcript-count' })).toEqual(['Transcript count'])
  })

  it('offers both until the cells are read', () => {
    expect(modes(undefined)).toEqual(['Transcript count', 'Cell area'])
  })

  it('offers Distinct for cells with places, saying what its colours promise', () => {
    expect(modes(undefined, { offersDistinct: true })).toEqual([
      'Transcript count',
      'Cell area',
      'Distinct',
    ])
    expect(screen.queryByText(/different colours/)).toBeNull()
    cleanup()

    modes(new Set(), {
      mode: 'distinct',
      distinctCopy: 'Cells within 13.8 µm of each other have different colours.',
    })
    expect(screen.getByLabelText('Cell color')).toHaveValue('distinct')
    expect(
      screen.getByText('Cells within 13.8 µm of each other have different colours.'),
    ).toHaveAttribute('aria-live', 'polite')
  })
})

describe('CellBoundaryDrawControl', () => {
  const draw = (
    labelRaster: LabelRasterControlModel | null | undefined,
    extra: { readonly showCellBoundaries?: boolean; readonly available?: boolean } = {},
  ) => {
    const { appearance } = testCellsSectionModel({
      appearance: { ...(labelRaster === undefined ? {} : { labelRaster }), ...extra },
    })
    render(<CellBoundaryDrawControl appearance={appearance} />)
  }

  it('offers outlines, a raster or both, with the current one pressed', () => {
    const onDrawChange = vi.fn()
    draw({ draw: 'raster', onDrawChange, status: null })

    const group = screen.getByRole('group', { name: 'Cell boundaries drawn as' })
    expect(within(group).getByRole('button', { name: 'Raster' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(group).getByRole('button', { name: 'Outlines' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )

    fireEvent.click(within(group).getByRole('button', { name: 'Both' }))
    expect(onDrawChange).toHaveBeenCalledWith('both')
  })

  it('is left out for cells with no labels raster, hidden boundaries or no cells', () => {
    draw(undefined)
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    cleanup()
    draw(null)
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    cleanup()
    draw(
      { draw: 'outlines', onDrawChange: vi.fn(), status: null },
      { showCellBoundaries: false },
    )
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    cleanup()
    draw({ draw: 'outlines', onDrawChange: vi.fn(), status: null }, { available: false })
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })

  it('says to zoom in when the labels have no level that fits the view', () => {
    draw({ draw: 'raster', onDrawChange: vi.fn(), status: 'zoom-in' })

    expect(screen.getByRole('status')).toHaveTextContent(
      'Zoom in to draw the label raster',
    )
  })

  it('says nothing while the raster is loading or drawn', () => {
    draw({ draw: 'raster', onDrawChange: vi.fn(), status: 'loading' })

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
