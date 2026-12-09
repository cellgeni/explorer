import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { asCellId } from '../../data/cellid'
import { testAnnotationsSectionModel } from '../../test/sectionModels'
import type { AnnotationSetsModel } from './annotationsSectionModel'
import {
  AnnotationLabelLists,
  AnnotationSetControls,
  GeometricShapesPanel,
  MetadataTracksPanel,
} from './AnnotationsSectionBlocks'
import type { Annotation } from '../../data/annotation'

// 30 classes of one set, the largest first.
const ANNOTATIONS: readonly Annotation[] = Array.from({ length: 30 }, (_, index) => ({
  id: `analysis:class-${index}`,
  label: `fine_celltype: Class ${index}`,
  cellIds: Array.from({ length: 30 - index }, (_, cell) =>
    asCellId(`aaaaaaaa-${index * 100 + cell}`),
  ),
}))
const IDS = ANNOTATIONS.map((annotation) => annotation.id)

function renderLists(overrides: Partial<AnnotationSetsModel> = {}) {
  const { sets } = testAnnotationsSectionModel({
    sets: {
      state: { status: 'ready', url: 'https://example.test', annotations: ANNOTATIONS },
      ...overrides,
    },
  })
  render(<AnnotationLabelLists sets={sets} />)
  return sets
}

describe('AnnotationSetControls', () => {
  it('shows a failed import as an alert beside the controls, keeping the labels', () => {
    const { sets } = testAnnotationsSectionModel({
      sets: {
        state: { status: 'ready', url: 'https://example.test', annotations: ANNOTATIONS },
        importError: 'Unexpected load error: Annotation URL returned HTTP 404.',
      },
    })
    render(<AnnotationSetControls sets={sets} />)

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Annotation URL returned HTTP 404.',
    )
    expect(screen.getByRole('button', { name: 'Export Annotations' })).toBeEnabled()
  })

  it('opens the sections of a table in place, and keeps the link for a new tab', () => {
    const { sets } = testAnnotationsSectionModel({
      sets: {
        sectionSplit: {
          href: '/?collection=https%3A%2F%2Fexample.test%2Faligned.h5ad%23obs.section',
          collectionUrl: 'https://example.test/aligned.h5ad#obs.section',
          column: 'section',
          sectionCount: 14,
        },
      },
    })
    render(<AnnotationSetControls sets={sets} />)
    const link = screen.getByRole('link', { name: 'Open 14 Sections' })

    expect(link).toHaveAttribute('href', sets.sectionSplit?.href)

    // A modified or middle click is left to the browser (a new tab).
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true)
    expect(fireEvent.click(link, { button: 1 })).toBe(true)
    expect(sets.onOpenSections).not.toHaveBeenCalled()

    expect(fireEvent.click(link)).toBe(false)
    expect(sets.onOpenSections).toHaveBeenCalledExactlyOnceWith(
      'https://example.test/aligned.h5ad#obs.section',
    )
  })
})

describe('GeometricShapesPanel', () => {
  it('exports saved selections when no shapes are loaded', () => {
    const { shapes } = testAnnotationsSectionModel()
    const { rerender } = render(<GeometricShapesPanel shapes={shapes} />)

    expect(screen.getByRole('button', { name: 'Export GeoJSON' })).toBeDisabled()

    rerender(<GeometricShapesPanel shapes={{ ...shapes, exportedSelectionCount: 2 }} />)
    const exportButton = screen.getByRole('button', { name: 'Export GeoJSON' })
    fireEvent.click(exportButton)

    expect(exportButton).toHaveAttribute(
      'title',
      'Export saved selections and shapes as GeoJSON',
    )
    expect(shapes.onExport).toHaveBeenCalledWith('micrometer')
    // Clear GeoJSON is for loaded shapes only.
    expect(screen.getByRole('button', { name: 'Clear GeoJSON' })).toBeDisabled()
  })

  it('says what the share link leaves out of the shapes, apart from an import message', () => {
    const { shapes } = testAnnotationsSectionModel({
      shapes: {
        importMessage: { tone: 'error', text: 'Could not import a.geojson.' },
        linkNotice: '3 shapes are too large for the link; export them as GeoJSON.',
      },
    })
    const { rerender } = render(<GeometricShapesPanel shapes={shapes} />)

    expect(screen.getByRole('alert')).toHaveTextContent('Could not import a.geojson.')
    expect(screen.getByText(/^3 shapes are too large for the link/)).toHaveAttribute(
      'role',
      'status',
    )

    rerender(<GeometricShapesPanel shapes={{ ...shapes, linkNotice: null }} />)

    expect(screen.queryByText(/too large for the link/)).toBeNull()
  })
})

describe('AnnotationLabelLists', () => {
  it('counts the cells of overlapping classes once, and shares of them', () => {
    const cell = (index: number) => asCellId(`aaaaaaaa-${index}`)
    const { sets } = testAnnotationsSectionModel({
      sets: {
        state: {
          status: 'ready',
          url: 'https://example.test',
          annotations: [
            { id: 'query:1:cd3', label: 'CD3+', cellIds: [cell(1), cell(2), cell(3)] },
            { id: 'query:2:cd4', label: 'CD4+', cellIds: [cell(1), cell(2)] },
          ],
        },
      },
    })
    render(<AnnotationLabelLists sets={sets} />)
    const set = screen.getByRole('region', { name: 'Queries labels' })

    expect(
      within(set).getByRole('heading', { name: 'Queries' }).parentElement,
    ).toHaveTextContent('3 cells')
    expect(within(set).getByTitle('CD3+').closest('li')).toHaveTextContent('100%')
  })

  it('lists every class of a set', () => {
    renderLists()
    const set = screen.getByRole('region', { name: 'fine_celltype labels' })

    expect(within(set).getAllByRole('listitem')).toHaveLength(30)
    expect(within(set).getByLabelText('fine_celltype: Class 29 visible')).toBeChecked()
  })

  it('checks and unchecks all classes from the heading', () => {
    const sets = renderLists({ hiddenIds: [IDS[3] ?? ''] })
    const all = screen.getByLabelText<HTMLInputElement>('All fine_celltype classes')

    expect(all).not.toBeChecked()
    expect(all.indeterminate).toBe(true)
    fireEvent.click(all)
    expect(sets.onManyVisibilityChange).toHaveBeenCalledWith(IDS, true)
  })

  it('unchecks every class when all are shown', () => {
    const sets = renderLists()
    const all = screen.getByLabelText<HTMLInputElement>('All fine_celltype classes')

    expect(all).toBeChecked()
    expect(all.indeterminate).toBe(false)
    fireEvent.click(all)
    expect(sets.onManyVisibilityChange).toHaveBeenCalledWith(IDS, false)
  })

  it('shows none checked when every class is hidden', () => {
    renderLists({ hiddenIds: IDS })
    const all = screen.getByLabelText<HTMLInputElement>('All fine_celltype classes')

    expect(all).not.toBeChecked()
    expect(all.indeterminate).toBe(false)
  })

  it('searches the classes, and checks or unchecks only the matches', () => {
    const sets = renderLists({ hiddenIds: [IDS[2] ?? ''] })
    const set = screen.getByRole('region', { name: 'fine_celltype labels' })

    fireEvent.change(screen.getByLabelText('Search fine_celltype classes'), {
      target: { value: 'class 2' },
    })
    // Class 2 and Class 20 to 29.
    expect(within(set).getAllByRole('listitem')).toHaveLength(11)
    expect(screen.getByRole('status')).toHaveTextContent('11 of 30')

    const all = screen.getByLabelText<HTMLInputElement>('All fine_celltype classes')
    expect(all.indeterminate).toBe(true)
    fireEvent.click(all)
    expect(sets.onManyVisibilityChange).toHaveBeenCalledWith(
      [2, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29].map((index) => IDS[index]),
      true,
    )
  })

  it('says when no class matches, and clears the search with Escape', () => {
    renderLists()
    const search = screen.getByLabelText('Search fine_celltype classes')
    const set = screen.getByRole('region', { name: 'fine_celltype labels' })

    fireEvent.change(search, { target: { value: 'microglia' } })
    expect(screen.getByRole('status')).toHaveTextContent('No classes match')
    expect(within(set).queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByLabelText('All fine_celltype classes')).toBeDisabled()

    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search).toHaveValue('')
    expect(within(set).getAllByRole('listitem')).toHaveLength(30)
  })

  it('leaves the search out of short sets', () => {
    const { sets } = testAnnotationsSectionModel({
      sets: {
        state: {
          status: 'ready',
          url: 'https://example.test',
          annotations: ANNOTATIONS.slice(0, 8),
        },
      },
    })
    render(<AnnotationLabelLists sets={sets} />)

    expect(screen.queryByLabelText('Search fine_celltype classes')).toBeNull()
  })

  it('hides and shows the whole set with its eye, keeping the classes', () => {
    const sets = renderLists()
    const eye = screen.getByRole('button', { name: 'fine_celltype visible' })

    expect(eye).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(eye)
    expect(sets.onSetVisibilityChange).toHaveBeenCalledWith(
      'analysis:fine-celltype',
      false,
    )
    expect(sets.onManyVisibilityChange).not.toHaveBeenCalled()
  })

  it('shows only one class with Enter or Shift-click', () => {
    const sets = renderLists()
    const class3 = screen.getByLabelText('fine_celltype: Class 3 visible')

    expect(class3).toHaveAttribute(
      'title',
      'fine_celltype: Class 3 visible (Alt- or Shift-click, or Enter: show only this)',
    )
    // Enter on a checkbox does nothing else, so it is the keyboard's route.
    expect(fireEvent.keyDown(class3, { key: 'Enter' })).toBe(false)
    expect(sets.onVisibilityChange).toHaveBeenLastCalledWith(
      'analysis:class-3',
      true,
      true,
    )
    fireEvent.click(screen.getByLabelText('fine_celltype: Class 4 visible'), {
      shiftKey: true,
    })
    expect(sets.onVisibilityChange).toHaveBeenLastCalledWith(
      'analysis:class-4',
      true,
      true,
    )
  })

  it('counts in the dataset’s own noun', () => {
    renderLists({ elementNoun: 'spots' })
    const set = screen.getByRole('region', { name: 'fine_celltype labels' })

    // 30 + 29 + ... + 1 assignments.
    expect(within(set).getByText('465 spots')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'fine_celltype visible' }),
    ).toHaveAccessibleDescription(
      'Hide fine_celltype: draw the spots without its colours, keeping the classes checked below',
    )
  })
})

describe('MetadataTracksPanel', () => {
  it('lists every track, past the old 9-row window', () => {
    const tracks = Array.from({ length: 40 }, (_, index) => ({
      id: `h5ad:track-${index}`,
      label: `Track ${index}`,
      values: null,
      cellCount: 100,
      min: 0,
      max: index,
    }))
    const { metadataTracks } = testAnnotationsSectionModel({ metadataTracks: { tracks } })
    render(<MetadataTracksPanel metadataTracks={metadataTracks} />)
    const list = screen.getByRole('list', { name: 'Loaded metadata tracks' })

    expect(within(list).getAllByRole('listitem')).toHaveLength(40)
    expect(within(list).getByText('Track 39')).toBeInTheDocument()
    // No inline sizing: the list is as tall as its rows.
    expect(list).not.toHaveAttribute('style')

    fireEvent.click(screen.getByRole('button', { name: 'Remove Track 39' }))
    expect(metadataTracks.onRemove).toHaveBeenCalledWith('h5ad:track-39')
  })
  it('counts in the dataset’s own noun', () => {
    const { metadataTracks } = testAnnotationsSectionModel({
      metadataTracks: {
        elementNoun: 'spots',
        tracks: [
          { id: 'h5ad:a', label: 'A', values: null, cellCount: 370, min: 0, max: 2 },
          { id: 'h5ad:b', label: 'B', values: null, cellCount: 1, min: 1, max: 1 },
        ],
      },
    })
    render(<MetadataTracksPanel metadataTracks={metadataTracks} />)

    expect(screen.getByText('370 spots | 0-2')).toBeInTheDocument()
    expect(screen.getByText('1 spot | 1-1')).toBeInTheDocument()
  })

  it('writes ranges past 1,000 without exponent notation', () => {
    const { metadataTracks } = testAnnotationsSectionModel({
      metadataTracks: {
        tracks: [
          {
            id: 'h5ad:total_counts',
            label: 'total_counts',
            values: null,
            cellCount: 3,
            min: 502.5,
            max: 12_345.5,
          },
        ],
      },
    })
    render(<MetadataTracksPanel metadataTracks={metadataTracks} />)

    expect(screen.getByText('3 cells | 503-12,346')).toBeInTheDocument()
  })
})

// Controls that take themselves away hand focus on rather than drop it to
// the page (EXP-316).
describe('focus kept in the Clusters controls', () => {
  const clusters = (
    <h4 data-layer-anchor="clusters" tabIndex={-1}>
      Clusters
    </h4>
  )
  const classes = (labels: readonly string[]): readonly Annotation[] =>
    labels.map((label, index) => ({
      id: `analysis:${label}`,
      label: `cluster: ${label}`,
      cellIds: Array.from({ length: 10 - index }, (_, cell) =>
        asCellId(`aaaaaaaa-${index * 100 + cell}`),
      ),
    }))

  function press(name: string) {
    const button = screen.getByRole('button', { name })
    button.focus()
    fireEvent.click(button)
  }

  it('moves from a removed class to the next one, then to the Clusters heading', () => {
    const lists = (labels: readonly string[]) => {
      const { sets } = testAnnotationsSectionModel({
        sets: {
          state: {
            status: 'ready',
            url: 'https://example.test',
            annotations: classes(labels),
          },
        },
      })
      return (
        <>
          {clusters}
          <AnnotationLabelLists sets={sets} />
        </>
      )
    }
    const { rerender } = render(lists(['A', 'B', 'C']))

    press('Remove cluster: B')
    rerender(lists(['A', 'C']))
    expect(screen.getByRole('button', { name: 'Remove cluster: C' })).toHaveFocus()

    press('Remove cluster: C')
    rerender(lists(['A']))
    expect(screen.getByRole('button', { name: 'Remove cluster: A' })).toHaveFocus()

    press('Remove cluster: A')
    rerender(lists([]))
    expect(screen.getByRole('heading', { name: 'Clusters' })).toHaveFocus()
  })

  it('moves from a removed metadata track to the next one, then to the Clusters heading', () => {
    const panel = (labels: readonly string[]) => {
      const { metadataTracks } = testAnnotationsSectionModel({
        metadataTracks: {
          tracks: labels.map((label) => ({
            id: `h5ad:${label}`,
            label,
            values: null,
            cellCount: 10,
            min: 0,
            max: 1,
          })),
        },
      })
      return (
        <>
          {clusters}
          <MetadataTracksPanel metadataTracks={metadataTracks} />
        </>
      )
    }
    const { rerender } = render(panel(['n_genes', 'n_counts']))

    press('Remove n_genes')
    rerender(panel(['n_counts']))
    expect(screen.getByRole('button', { name: 'Remove n_counts' })).toHaveFocus()

    press('Remove n_counts')
    rerender(panel([]))
    expect(screen.getByRole('heading', { name: 'Clusters' })).toHaveFocus()
  })

  it('moves from Load Annotations, off while loading, to the set choice', () => {
    const controls = (status: 'idle' | 'loading') => {
      const { sets } = testAnnotationsSectionModel({
        sets: {
          selectedGroupId: 'analysis:cluster',
          groupOptions: [
            {
              id: 'analysis:cluster',
              label: 'cluster',
              groupingName: 'cluster',
              groupCount: 3,
            },
          ],
          state:
            status === 'idle'
              ? { status: 'idle' }
              : { status: 'loading', url: 'https://example.test' },
        },
      })
      return <AnnotationSetControls sets={sets} />
    }
    const { rerender } = render(controls('idle'))

    press('Load Annotations')
    rerender(controls('loading'))
    expect(screen.getByRole('button', { name: 'Loading…' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Annotation set' })).toHaveFocus()
  })
})
