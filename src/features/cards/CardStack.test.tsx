import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ViewerTranscriptHoverDetail } from '../../components/ViewerCore'
import type { OverviewCellDatum } from '../../rendering/deckLayers'
import type {
  CardStackModel,
  CellCardModel,
  MagicLensCardModel,
  RegionSelectionCardModel,
} from './cardModels'
import { CardStack } from './CardStack'

const NO_CARDS: CardStackModel = {
  selection: null,
  cell: null,
  transcript: null,
  magicLens: null,
}

function selection(
  overrides: Partial<RegionSelectionCardModel> = {},
): RegionSelectionCardModel {
  return {
    variant: 'cells',
    onGoTo: vi.fn(),
    name: 'ROI 1',
    nameLabel: 'Selection name',
    onNameChange: vi.fn(),
    nameDisabled: false,
    status: '2 cells',
    loading: false,
    closeTitle: 'Close selection',
    onClose: vi.fn(),
    summary: '2 cells · 5,000 µm²',
    elementsLabel: 'Cells',
    stats: [{ label: 'Cells', value: '2' }],
    genes: {
      copy: '',
      state: {
        status: 'ready',
        url: 'https://example.test',
        stats: {
          genes: [
            {
              gene: 'Actb',
              count: 4,
              percentTotal: 80,
              percentCells: 100,
              meanPerCell: 2,
            },
          ],
          cellCount: 2,
          sampledCellCount: 2,
          totalCount: 5,
          hitCellLimit: false,
        },
      } as never,
      reference: { status: 'idle' },
      selectedGenes: [],
      onShowGene: vi.fn(),
      title: 'Top genes in selection',
      elementSingular: 'cell',
      elementPlural: 'cells',
      emptyMessage: null,
    },
    ready: true,
    onSave: vi.fn(),
    onDelete: vi.fn(),
    exports: [
      {
        label: 'Export GeoJSON',
        title: 'Export ROI as GeoJSON',
        busy: false,
        onExport: vi.fn(),
      },
      {
        label: 'Export Transcripts',
        title: 'Export ROI transcripts',
        busy: true,
        busyLabel: 'Exporting…',
        onExport: vi.fn(),
      },
    ],
    lens: {
      label: 'Transcripts',
      state: { status: 'idle' },
      canRun: true,
      onRun: vi.fn(),
    },
    ...overrides,
  }
}

function cellCard(id: string): CellCardModel {
  return {
    kind: 'cell',
    title: 'Cell',
    status: 'Selected',
    loading: false,
    onGoTo: vi.fn(),
    onClose: vi.fn(),
    cell: { id, position: [0, 0], transcriptCount: 8 } as unknown as OverviewCellDatum,
    nuclei: [],
    annotationLabels: [],
    state: { status: 'idle' },
    distributionState: { status: 'idle' },
    distributionVisible: false,
    variant: 'default',
  }
}

function box(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  }
}

// The canvas (the stack's parent) at 100, 50 in the page, 1000 by 800 px;
// a card in the stack at its top left inset, a moved one where it is drawn.
function stubCanvas(canvas: HTMLElement) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: Element,
  ) {
    if (this === canvas) return box(100, 50, 1000, 800)
    if (this instanceof HTMLElement && this.classList.contains('shell-card-slot')) {
      return this.classList.contains('is-floating')
        ? box(
            Number.parseFloat(this.style.left),
            Number.parseFloat(this.style.top),
            360,
            0,
          )
        : box(112, 62, 360, 0)
    }
    return box(0, 0, 0, 0)
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('CardStack', () => {
  it('renders nothing without cards', () => {
    const { container } = render(<CardStack cards={NO_CARDS} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows a selection with its genes, counts and Magic Lens tabs', () => {
    const card = selection()
    render(<CardStack cards={{ ...NO_CARDS, selection: card }} />)

    const region = screen.getByRole('region', { name: 'ROI 1' })
    expect(within(region).getByText('2 cells · 5,000 µm²')).toBeInTheDocument()
    expect(
      within(region)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Genes', 'Cells', 'Transcripts'])
    expect(within(region).getByRole('tabpanel')).toHaveTextContent('Actb')

    fireEvent.keyDown(within(region).getByRole('tab', { name: 'Genes' }), {
      key: 'ArrowRight',
    })
    expect(within(region).getByRole('tab', { name: 'Cells' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(within(region).getByRole('tab', { name: 'Cells' })).toHaveFocus()
    expect(within(region).getByLabelText('ROI summary')).toHaveTextContent('Cells2')
    // Home and End go to the first and last tab (15.5-D).
    fireEvent.keyDown(within(region).getByRole('tab', { name: 'Cells' }), { key: 'End' })
    expect(within(region).getByRole('tab', { name: 'Transcripts' })).toHaveFocus()
    fireEvent.keyDown(within(region).getByRole('tab', { name: 'Transcripts' }), {
      key: 'Home',
    })
    expect(within(region).getByRole('tab', { name: 'Genes' })).toHaveFocus()
    fireEvent.keyDown(within(region).getByRole('tab', { name: 'Genes' }), {
      key: 'ArrowRight',
    })

    fireEvent.click(within(region).getByRole('tab', { name: 'Transcripts' }))
    fireEvent.click(within(region).getByRole('button', { name: 'Summarise Transcripts' }))
    expect(card.lens?.onRun).toHaveBeenCalledTimes(1)
  })

  it('offers Redraw, pressed while it waits for the shape, where the card has it', () => {
    const onRedraw = vi.fn()
    const { rerender } = render(
      <CardStack cards={{ ...NO_CARDS, selection: selection() }} />,
    )
    expect(screen.queryByRole('button', { name: 'Redraw' })).toBeNull()

    rerender(
      <CardStack
        cards={{
          ...NO_CARDS,
          selection: selection({ redraw: { pressed: false, onRedraw } }),
        }}
      />,
    )
    const redraw = screen.getByRole('button', { name: 'Redraw' })
    expect(redraw).toHaveAttribute('aria-pressed', 'false')
    expect(redraw).toHaveAttribute(
      'title',
      'Draw the selection again, keeping its name and colour',
    )
    fireEvent.click(redraw)
    expect(onRedraw).toHaveBeenCalledTimes(1)

    rerender(
      <CardStack
        cards={{
          ...NO_CARDS,
          selection: selection({ redraw: { pressed: true, onRedraw } }),
        }}
      />,
    )
    expect(screen.getByRole('button', { name: 'Redraw' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('renames, saves, exports, goes to, deletes and closes a selection', () => {
    const card = selection()
    render(<CardStack cards={{ ...NO_CARDS, selection: card }} />)

    fireEvent.change(screen.getByLabelText('Selection name'), {
      target: { value: 'Cortex' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Selection' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export GeoJSON' }))
    fireEvent.click(screen.getByRole('button', { name: 'Go To' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close selection' }))

    expect(card.onGoTo).toHaveBeenCalledTimes(1)
    expect(card.onDelete).toHaveBeenCalledTimes(1)
    expect(card.onNameChange).toHaveBeenCalledWith('Cortex')
    expect(card.onSave).toHaveBeenCalledTimes(1)
    expect(card.exports[0]?.onExport).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Exporting…' })).toBeDisabled()
    expect(card.onClose).toHaveBeenCalledTimes(1)
  })

  it("opens the selection's transcripts in 3D where the platform has them (plan 36)", () => {
    const onView3d = vi.fn()
    const { rerender } = render(
      <CardStack cards={{ ...NO_CARDS, selection: { ...selection(), onView3d } }} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'View in 3D' }))
    expect(onView3d).toHaveBeenCalledTimes(1)

    rerender(<CardStack cards={{ ...NO_CARDS, selection: selection() }} />)
    expect(screen.queryByRole('button', { name: 'View in 3D' })).toBeNull()
  })

  it('names the next shape while drawing on an image', () => {
    const onClose = vi.fn()
    render(
      <CardStack
        cards={{
          ...NO_CARDS,
          selection: {
            variant: 'geometry',
            name: 'Shape 1',
            nameLabel: 'Shape name',
            onNameChange: vi.fn(),
            nameDisabled: false,
            status: 'Drawing box · 0 shapes',
            loading: false,
            closeTitle: 'Stop drawing',
            onClose,
          },
        }}
      />,
    )

    expect(screen.getByLabelText('Shape name')).toHaveValue('Shape 1')
    fireEvent.click(screen.getByRole('button', { name: 'Stop drawing' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows the selected cell, goes to it and clears it', () => {
    const onClose = vi.fn()
    const onGoTo = vi.fn()
    render(
      <CardStack
        cards={{
          ...NO_CARDS,
          cell: {
            kind: 'cell',
            title: 'Cell',
            status: 'Selected',
            loading: false,
            onGoTo,
            onClose,
            cell: {
              id: 'cell-1',
              position: [0, 0],
              transcriptCount: 8,
            } as unknown as OverviewCellDatum,
            nuclei: [],
            annotationLabels: ['T cells'],
            state: { status: 'idle' },
            distributionState: { status: 'idle' },
            distributionVisible: false,
            variant: 'default',
          },
        }}
      />,
    )

    const card = screen.getByRole('region', { name: 'Cell' })
    expect(within(card).getByText('cell-1')).toBeInTheDocument()
    expect(within(card).getByText('T cells')).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Go To' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Clear selected cell' }))
    expect(onGoTo).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('hands focus to the next card, or the canvas, when a focused card closes (15.5-D)', async () => {
    const canvas = document.createElement('div')
    canvas.className = 'viewport-frame'
    canvas.tabIndex = 0
    document.body.append(canvas)
    const cards = {
      ...NO_CARDS,
      selection: selection(),
      cell: {
        kind: 'cell' as const,
        title: 'Cell',
        status: 'Selected',
        loading: false,
        onGoTo: vi.fn(),
        onClose: vi.fn(),
        cell: {
          id: 'cell-1',
          position: [0, 0],
          transcriptCount: 8,
        } as unknown as OverviewCellDatum,
        nuclei: [],
        annotationLabels: [],
        state: { status: 'idle' as const },
        distributionState: { status: 'idle' as const },
        distributionVisible: false,
        variant: 'default' as const,
      },
    }
    const { rerender } = render(<CardStack cards={cards} />)

    screen.getByRole('button', { name: 'Close selection' }).focus()
    rerender(<CardStack cards={{ ...cards, selection: null }} />)
    await Promise.resolve()
    expect(
      within(screen.getByRole('region', { name: 'Cell' })).getByRole('button', {
        name: 'Go To',
      }),
    ).toHaveFocus()

    rerender(<CardStack cards={NO_CARDS} />)
    await Promise.resolve()
    expect(canvas).toHaveFocus()
    canvas.remove()
  })

  it('shows the pinned transcript', () => {
    const onClose = vi.fn()
    render(
      <CardStack
        cards={{
          ...NO_CARDS,
          transcript: {
            title: 'Transcript',
            detail: {
              transcript: {
                id: 't1',
                featureName: 'SNAP25',
                fovName: 'fov_1',
                cellId: null,
                cellAssignment: 'unassigned',
                qv: 31,
                position: [10, -20],
              },
            } as unknown as ViewerTranscriptHoverDetail,
            showFov: true,
            onGoTo: vi.fn(),
            onClose,
          },
        }}
      />,
    )

    const card = screen.getByRole('region', { name: 'Transcript' })
    expect(within(card).getByText('SNAP25')).toBeInTheDocument()
    expect(within(card).getByText('fov_1')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Clear pinned transcript' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('prompts for the cursor lens and shows a result', () => {
    const lens: MagicLensCardModel = {
      status: 'Move cursor',
      loading: false,
      scope: 'cursor',
      state: { status: 'idle' },
      onClose: vi.fn(),
    }
    const { rerender } = render(<CardStack cards={{ ...NO_CARDS, magicLens: lens }} />)

    expect(screen.getByText(/Move the cursor over the tissue/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off Magic Lens' }))
    expect(lens.onClose).toHaveBeenCalledTimes(1)

    rerender(
      <CardStack
        cards={{
          ...NO_CARDS,
          magicLens: {
            ...lens,
            status: '10 transcripts',
            scope: 'viewport',
            state: {
              status: 'ready',
              url: '',
              scope: 'viewport',
              summary: {
                transcriptCount: 10,
                cellCount: 2,
                geneCount: 1,
                selectedGeneTranscriptCount: 0,
                topGenes: [
                  { gene: 'Actb', count: 10, percentTotal: 100, selected: false },
                ],
                hitLimit: false,
              },
            },
          },
        }}
      />,
    )

    expect(screen.getByLabelText('Magic lens results')).toHaveTextContent('Viewport')
    expect(screen.getByRole('button', { name: 'Clear Magic Lens' })).toBeInTheDocument()
  })

  it('folds the Selection and Cell cards to their header, keeping their tab', () => {
    const cards = { ...NO_CARDS, selection: selection(), cell: cellCard('cell-1') }
    const { rerender } = render(<CardStack cards={cards} />)
    const region = screen.getByRole('region', { name: 'ROI 1' })
    fireEvent.click(within(region).getByRole('tab', { name: 'Cells' }))

    const collapse = within(region).getByRole('button', { name: 'ROI 1 details' })
    expect(collapse).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(collapse)
    expect(within(region).getByRole('button', { name: 'ROI 1 details' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(within(region).queryByRole('tabpanel')).not.toBeInTheDocument()
    expect(within(region).getByText('2 cells · 5,000 µm²')).toBeVisible()

    // Another cell keeps the Cell card's fold.
    fireEvent.click(screen.getByRole('button', { name: 'Cell details' }))
    rerender(<CardStack cards={{ ...cards, cell: cellCard('cell-2') }} />)
    expect(screen.getByRole('button', { name: 'Cell details' })).toBeInTheDocument()
    expect(screen.queryByText('cell-2')).not.toBeVisible()

    fireEvent.click(within(region).getByRole('button', { name: 'ROI 1 details' }))
    expect(within(region).getByRole('tab', { name: 'Cells' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('folds and moves the Transcript and Magic Lens cards too', () => {
    const transcript = (id: string) => ({
      title: 'Transcript',
      detail: {
        transcript: {
          id,
          featureName: 'SNAP25',
          fovName: 'fov_1',
          cellId: null,
          cellAssignment: 'unassigned',
          qv: 31,
          position: [10, -20],
        },
      } as unknown as ViewerTranscriptHoverDetail,
      showFov: true,
      onGoTo: vi.fn(),
      onClose: vi.fn(),
    })
    const magicLens: MagicLensCardModel = {
      scope: 'cursor',
      status: 'Move cursor',
      loading: false,
      state: { status: 'idle' },
      onClose: vi.fn(),
    }
    const { container, rerender } = render(
      <CardStack cards={{ ...NO_CARDS, transcript: transcript('t1'), magicLens }} />,
    )
    stubCanvas(container)

    fireEvent.click(screen.getByRole('button', { name: 'Magic Lens details' }))
    expect(screen.getByText(/^Move the cursor over the tissue/)).not.toBeVisible()
    expect(screen.getByRole('button', { name: 'Magic Lens details' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    const transcriptGrip = screen.getByRole('button', {
      name: 'Move the transcript card',
    })
    fireEvent.keyDown(transcriptGrip, { key: 'ArrowRight' })
    expect(transcriptGrip).toHaveAccessibleDescription(
      '12 px from the top, 32 px from the left',
    )

    const lensTitle = screen.getByRole('heading', { name: 'Magic Lens' })
    fireEvent.pointerDown(lensTitle, { clientX: 200, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(lensTitle, { clientX: 300, clientY: 150, pointerId: 1 })
    fireEvent.pointerUp(lensTitle, { pointerId: 1 })
    expect(
      screen.getByRole('button', { name: 'Move the Magic Lens card' }),
    ).toHaveAccessibleDescription('62 px from the top, 112 px from the left')

    // Another pinned transcript stays where the card was left.
    rerender(
      <CardStack cards={{ ...NO_CARDS, transcript: transcript('t2'), magicLens }} />,
    )
    expect(
      screen.getByRole('button', { name: 'Move the transcript card' }),
    ).toHaveAccessibleDescription('12 px from the top, 32 px from the left')
    expect(container.querySelectorAll('.shell-card-slot.is-floating')).toHaveLength(2)
  })

  it('moves a card out of the stack by its title bar, and back with a double-click', () => {
    const { container, rerender } = render(
      <CardStack cards={{ ...NO_CARDS, cell: cellCard('cell-1') }} />,
    )
    stubCanvas(container)
    const heading = screen.getByRole('heading', { name: 'Cell' })
    const grip = screen.getByRole('button', { name: 'Move the cell card' })
    expect(grip).toHaveAccessibleDescription('In the card stack')

    // Under the threshold, a press only brings the card forward.
    fireEvent.pointerDown(heading, { clientX: 200, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(heading, { clientX: 201, clientY: 101, pointerId: 1 })
    expect(grip).toHaveAccessibleDescription('In the card stack')
    fireEvent.pointerMove(heading, { clientX: 260, clientY: 140, pointerId: 1 })
    fireEvent.pointerUp(heading, { clientX: 260, clientY: 140, pointerId: 1 })

    const slot = container.querySelector<HTMLElement>('.shell-card-slot')
    expect(slot).toHaveClass('is-floating')
    expect(slot?.style.left).toBe(`${100 + 12 + 60}px`)
    expect(slot?.style.top).toBe(`${50 + 12 + 40}px`)
    expect(slot?.style.maxHeight).toBe(`${800 - 52 - 12}px`)
    expect(grip).toHaveAccessibleDescription('52 px from the top, 72 px from the left')

    // Past the canvas's edge it stops at the inset.
    fireEvent.pointerDown(heading, { clientX: 200, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(heading, { clientX: 2000, clientY: 100, pointerId: 1 })
    fireEvent.pointerUp(heading, { pointerId: 1 })
    expect(grip).toHaveAccessibleDescription('52 px from the top, 628 px from the left')

    // The next cell opens where the card was left.
    rerender(<CardStack cards={{ ...NO_CARDS, cell: cellCard('cell-2') }} />)
    expect(container.querySelector('.shell-card-slot')).toHaveClass('is-floating')
    expect(
      screen.getByRole('button', { name: 'Move the cell card' }),
    ).toHaveAccessibleDescription('52 px from the top, 628 px from the left')

    // Buttons in the title bar do not drag it.
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Go To' }), {
      clientX: 200,
      clientY: 100,
      pointerId: 1,
    })
    fireEvent.pointerMove(screen.getByRole('heading', { name: 'Cell' }), {
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    })
    expect(
      screen.getByRole('button', { name: 'Move the cell card' }),
    ).toHaveAccessibleDescription('52 px from the top, 628 px from the left')

    // A double-click puts it back after two still presses on the title bar:
    // not in the body, nor after drags (a quick second drag from where the
    // first ended counts as a double-click). The press captures the
    // pointer, so the double-click reaches the slot.
    const slotAfter = container.querySelector<HTMLElement>('.shell-card-slot')
    if (slotAfter === null) throw new Error('No slot')
    const title = screen.getByRole('heading', { name: 'Cell' })
    function press(target: HTMLElement, moveBy = 0) {
      fireEvent.pointerDown(target, { clientX: 200, clientY: 100, pointerId: 1 })
      fireEvent.pointerMove(target, { clientX: 200 - moveBy, clientY: 100, pointerId: 1 })
      fireEvent.pointerUp(target, { pointerId: 1 })
    }
    press(screen.getByText('cell-2'))
    press(screen.getByText('cell-2'))
    fireEvent.doubleClick(slotAfter)
    expect(slotAfter).toHaveClass('is-floating')
    press(title, 40)
    press(title, 40)
    fireEvent.doubleClick(slotAfter)
    expect(slotAfter).toHaveClass('is-floating')
    expect(
      screen.getByRole('button', { name: 'Move the cell card' }),
    ).toHaveAccessibleDescription('52 px from the top, 548 px from the left')
    press(title)
    press(title)
    fireEvent.doubleClick(slotAfter)
    expect(container.querySelector('.shell-card-slot')).not.toHaveClass('is-floating')
    expect(
      screen.getByRole('button', { name: 'Move the cell card' }),
    ).toHaveAccessibleDescription('In the card stack')
  })

  it('moves a card by arrow keys on its Move button, and back with Home', () => {
    const { container } = render(
      <CardStack
        cards={{ ...NO_CARDS, selection: selection(), cell: cellCard('cell-1') }}
      />,
    )
    stubCanvas(container)
    const grip = screen.getByRole('button', { name: 'Move the selection card' })
    grip.focus()

    fireEvent.keyDown(grip, { key: 'ArrowRight' })
    fireEvent.keyDown(grip, { key: 'ArrowDown' })
    expect(grip).toHaveAccessibleDescription('32 px from the top, 32 px from the left')
    expect(grip).toHaveFocus()
    // Only the moved card leaves the stack.
    const [moved, docked] = container.querySelectorAll('.shell-card-slot')
    expect(moved).toHaveClass('is-floating')
    expect(docked).not.toHaveClass('is-floating')

    // The moved card last pressed is drawn over the other.
    fireEvent.pointerDown(screen.getByRole('heading', { name: 'Cell' }))
    expect(moved).not.toHaveClass('is-front')
    fireEvent.pointerDown(screen.getByRole('heading', { name: 'ROI 1' }))
    expect(moved).toHaveClass('is-front')

    fireEvent.keyDown(grip, { key: 'Home' })
    expect(grip).toHaveAccessibleDescription('In the card stack')
    expect(moved).not.toHaveClass('is-floating')
  })

  it('keeps the cards in the stack where they cannot move (under 860 px)', () => {
    const { container } = render(
      <CardStack cards={{ ...NO_CARDS, cell: cellCard('cell-1') }} movable={false} />,
    )
    stubCanvas(container)
    expect(
      screen.queryByRole('button', { name: 'Move the cell card' }),
    ).not.toBeInTheDocument()
    fireEvent.pointerDown(screen.getByRole('heading', { name: 'Cell' }), {
      clientX: 200,
      clientY: 100,
      pointerId: 1,
    })
    fireEvent.pointerMove(screen.getByRole('heading', { name: 'Cell' }), {
      clientX: 300,
      clientY: 200,
      pointerId: 1,
    })
    expect(container.querySelector('.shell-card-slot')).not.toHaveClass('is-floating')
    // It still folds.
    expect(screen.getByRole('button', { name: 'Cell details' })).toBeInTheDocument()
  })
})
